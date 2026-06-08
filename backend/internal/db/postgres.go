// Package db provides PostgreSQL-backed persistence for Substrate Observe using
// the pgx/v5 driver (NOT database/sql + lib/pq). The store degrades gracefully:
// if the database is unreachable at startup the metrics-proxy endpoints keep
// working and config endpoints report 503. JSONB is used for dynamic fields.
package db

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/substrate-observe/backend/internal/costing"
)

// defaultDSN is used when DATABASE_URL is not set (local dev / docker-compose).
const defaultDSN = "postgres://postgres:postgres@localhost:5432/observe?sslmode=disable"

// ErrUnavailable is returned by helpers when the store has no live pool.
var ErrUnavailable = errors.New("database unavailable")

// Store wraps a pgx connection pool. A Store with a nil pool (or a nil *Store)
// is valid and reports Enabled() == false so callers can degrade gracefully.
type Store struct {
	pool *pgxpool.Pool
}

// New connects to PostgreSQL using DATABASE_URL (or defaultDSN), pings it, and
// runs migrations. It NEVER returns an error for connectivity problems: instead
// it logs a warning and returns a nil-capable Store so the proxy keeps working.
func New(ctx context.Context) *Store {
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		dsn = defaultDSN
	}

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		log.Printf("WARN: database pool init failed (%v); config persistence disabled", err)
		return &Store{}
	}

	pingCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := pool.Ping(pingCtx); err != nil {
		log.Printf("WARN: database unreachable (%v); config persistence disabled", err)
		pool.Close()
		return &Store{}
	}

	migCtx, cancelMig := context.WithTimeout(ctx, 15*time.Second)
	defer cancelMig()
	if err := migrate(migCtx, pool); err != nil {
		log.Printf("WARN: database migration failed (%v); config persistence disabled", err)
		pool.Close()
		return &Store{}
	}

	log.Println("Database connected; config persistence enabled")
	return &Store{pool: pool}
}

// Enabled reports whether the store has a live connection pool. Safe on a nil
// receiver so callers can write `if !store.Enabled()`.
func (s *Store) Enabled() bool {
	return s != nil && s.pool != nil
}

// Close releases the pool if present. Safe on a nil receiver / nil pool.
func (s *Store) Close() {
	if s != nil && s.pool != nil {
		s.pool.Close()
	}
}

// Pool returns the underlying pgxpool.Pool for direct SQL queries.
func (s *Store) Pool() *pgxpool.Pool {
	return s.pool
}

// migrationStatements ensures the three tables exist and tools column is JSONB.
// Idempotent — safe to run on every startup.
var migrationStatements = []string{
	`CREATE TABLE IF NOT EXISTS dashboard_config (
		key        TEXT PRIMARY KEY,
		value      JSONB NOT NULL DEFAULT '{}'::jsonb,
		updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
	)`,
	`CREATE TABLE IF NOT EXISTS saved_queries (
		id         BIGSERIAL PRIMARY KEY,
		name       TEXT NOT NULL,
		metric     TEXT NOT NULL,
		filters    JSONB NOT NULL DEFAULT '{}'::jsonb,
		created_at TIMESTAMPTZ NOT NULL DEFAULT now()
	)`,
	`CREATE TABLE IF NOT EXISTS config_changes (
		id         BIGSERIAL PRIMARY KEY,
		field      TEXT NOT NULL,
		model      TEXT,
		from_value TEXT,
		to_value   TEXT,
		changed_by TEXT,
		kind       TEXT,
		created_at TIMESTAMPTZ NOT NULL DEFAULT now()
	)`,
	`CREATE INDEX IF NOT EXISTS idx_config_changes_created_at ON config_changes (created_at DESC)`,
	`CREATE TABLE IF NOT EXISTS request_logs (
		id              TEXT PRIMARY KEY,
		ts              TIMESTAMPTZ NOT NULL,
		client          TEXT NOT NULL DEFAULT '',
		model           TEXT NOT NULL DEFAULT '',
		call_type       TEXT NOT NULL DEFAULT '',
		tokens_in       BIGINT NOT NULL DEFAULT 0,
		tokens_out      BIGINT NOT NULL DEFAULT 0,
		ttft_ms         DOUBLE PRECISION NOT NULL DEFAULT 0,
		tools           JSONB NOT NULL DEFAULT '[]'::jsonb,
		tool_call_count INTEGER NOT NULL DEFAULT 0,
		status          TEXT NOT NULL DEFAULT 'ok',
		spend           DOUBLE PRECISION NOT NULL DEFAULT 0,
		duration_ms     DOUBLE PRECISION NOT NULL DEFAULT 0
	)`,
	`CREATE INDEX IF NOT EXISTS idx_request_logs_ts ON request_logs (ts DESC)`,
	`CREATE INDEX IF NOT EXISTS idx_request_logs_tools ON request_logs USING GIN (tools)`,
	// Idempotent column upgrades — run AFTER CREATE TABLE so they are safe on
	// a fresh database (the table is guaranteed to exist by this point).
	`DO $$ BEGIN
		IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='request_logs' AND column_name='tools' AND data_type!='jsonb') THEN
			ALTER TABLE request_logs ALTER COLUMN tools DROP DEFAULT;
			ALTER TABLE request_logs ALTER COLUMN tools TYPE JSONB USING '[]'::jsonb;
			ALTER TABLE request_logs ALTER COLUMN tools SET DEFAULT '[]'::jsonb;
		END IF;
		IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='request_logs' AND column_name='tool_call_count') THEN
			ALTER TABLE request_logs ADD COLUMN tool_call_count INTEGER NOT NULL DEFAULT 0;
		END IF;
	END $$`,
	// Durable poll cursor: one row per poller key tracks the last successfully
	// ingested window end. Replaces the fragile max(ts) heuristic so restarts
	// and gaps > 24h are handled correctly.
	`CREATE TABLE IF NOT EXISTS litellm_poll_state (
		key        TEXT PRIMARY KEY,
		last_end   TIMESTAMPTZ NOT NULL
	)`,
	// session_id column + index for Session History feature.
	`DO $$ BEGIN
		IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='request_logs' AND column_name='session_id') THEN
			ALTER TABLE request_logs ADD COLUMN session_id TEXT;
		END IF;
	END $$`,
	`CREATE INDEX IF NOT EXISTS idx_request_logs_session_id ON request_logs (session_id) WHERE session_id IS NOT NULL`,
	// prompt_messages JSONB — populated when STORE_PROMPTS_IN_SPEND_LOGS=true.
	`DO $$ BEGIN
		IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='request_logs' AND column_name='prompt_messages') THEN
			ALTER TABLE request_logs ADD COLUMN prompt_messages JSONB;
		END IF;
	END $$`,
	// response_text TEXT — first choice content from the completion response.
	`DO $$ BEGIN
		IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='request_logs' AND column_name='response_text') THEN
			ALTER TABLE request_logs ADD COLUMN response_text TEXT;
		END IF;
	END $$`,
	// synthetic_session_id — assigned by the session grouper using time-gap
	// heuristic partitioned by (client, model). Replaces per-request UUIDs.
	`DO $$ BEGIN
		IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='request_logs' AND column_name='synthetic_session_id') THEN
			ALTER TABLE request_logs ADD COLUMN synthetic_session_id TEXT;
		END IF;
	END $$`,
	// Index for session lookups (ListSessions, GetSessionJobs).
	`CREATE INDEX IF NOT EXISTS idx_request_logs_syn_session ON request_logs (synthetic_session_id) WHERE synthetic_session_id IS NOT NULL`,
	// Partial index for the grouper's unassigned-row scan.
	`CREATE INDEX IF NOT EXISTS idx_request_logs_ungrouped ON request_logs (client, model, ts, id) WHERE synthetic_session_id IS NULL`,
	// turn_group_key — hash-based grouping key assigned by TurnAssigner background job.
	`DO $$ BEGIN
		IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='request_logs' AND column_name='turn_group_key') THEN
			ALTER TABLE request_logs ADD COLUMN turn_group_key TEXT;
		END IF;
	END $$`,
	// Index for grouped-turn aggregation queries.
	`CREATE INDEX IF NOT EXISTS idx_request_logs_turn_group ON request_logs(turn_group_key)`,
}

func migrate(ctx context.Context, pool *pgxpool.Pool) error {
	for _, stmt := range migrationStatements {
		if _, err := pool.Exec(ctx, stmt); err != nil {
			return err
		}
	}
	return nil
}

// ---- dashboard_config helpers ---------------------------------------------

// GetConfig returns every config key/value pair as a map. An empty (non-nil)
// map is returned when there are no rows.
func (s *Store) GetConfig(ctx context.Context) (map[string]json.RawMessage, error) {
	if !s.Enabled() {
		return nil, ErrUnavailable
	}
	rows, err := s.pool.Query(ctx, `SELECT key, value FROM dashboard_config ORDER BY key`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make(map[string]json.RawMessage)
	for rows.Next() {
		var key string
		var value []byte
		if err := rows.Scan(&key, &value); err != nil {
			return nil, err
		}
		out[key] = json.RawMessage(value)
	}
	return out, rows.Err()
}

// SetConfig upserts a single config key with a JSONB value.
func (s *Store) SetConfig(ctx context.Context, key string, value json.RawMessage) error {
	if !s.Enabled() {
		return ErrUnavailable
	}
	if len(value) == 0 {
		value = json.RawMessage("{}")
	}
	_, err := s.pool.Exec(ctx, `
		INSERT INTO dashboard_config (key, value, updated_at)
		VALUES ($1, $2::jsonb, now())
		ON CONFLICT (key) DO UPDATE
			SET value = EXCLUDED.value, updated_at = now()`,
		key, string(value))
	return err
}

// ---- saved_queries helpers ------------------------------------------------

// SavedQuery is a persisted, named metric query with JSONB label filters.
type SavedQuery struct {
	ID        int64           `json:"id"`
	Name      string          `json:"name"`
	Metric    string          `json:"metric"`
	Filters   json.RawMessage `json:"filters"`
	CreatedAt time.Time       `json:"created_at"`
}

// ListSavedQueries returns all saved queries, newest first.
func (s *Store) ListSavedQueries(ctx context.Context) ([]SavedQuery, error) {
	if !s.Enabled() {
		return nil, ErrUnavailable
	}
	rows, err := s.pool.Query(ctx, `
		SELECT id, name, metric, filters, created_at
		FROM saved_queries
		ORDER BY created_at DESC, id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]SavedQuery, 0)
	for rows.Next() {
		var q SavedQuery
		var filters []byte
		if err := rows.Scan(&q.ID, &q.Name, &q.Metric, &filters, &q.CreatedAt); err != nil {
			return nil, err
		}
		q.Filters = json.RawMessage(filters)
		out = append(out, q)
	}
	return out, rows.Err()
}

// CreateSavedQuery inserts a saved query and returns it with id/created_at set.
func (s *Store) CreateSavedQuery(ctx context.Context, q SavedQuery) (SavedQuery, error) {
	if !s.Enabled() {
		return SavedQuery{}, ErrUnavailable
	}
	if len(q.Filters) == 0 {
		q.Filters = json.RawMessage("{}")
	}
	err := s.pool.QueryRow(ctx, `
		INSERT INTO saved_queries (name, metric, filters)
		VALUES ($1, $2, $3::jsonb)
		RETURNING id, created_at`,
		q.Name, q.Metric, string(q.Filters)).Scan(&q.ID, &q.CreatedAt)
	if err != nil {
		return SavedQuery{}, err
	}
	return q, nil
}

// DeleteSavedQuery removes a saved query by id. Returns true if a row was
// deleted, false if no row matched.
func (s *Store) DeleteSavedQuery(ctx context.Context, id int64) (bool, error) {
	if !s.Enabled() {
		return false, ErrUnavailable
	}
	tag, err := s.pool.Exec(ctx, `DELETE FROM saved_queries WHERE id = $1`, id)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// ---- config_changes helpers -----------------------------------------------

// ConfigChange is a single entry in the change-history log shown on the
// Config & changes screen. Model is nullable (global changes have no model).
type ConfigChange struct {
	ID        int64     `json:"id"`
	Field     string    `json:"field"`
	Model     *string   `json:"model,omitempty"`
	FromValue string    `json:"from_value"`
	ToValue   string    `json:"to_value"`
	ChangedBy string    `json:"changed_by"`
	Kind      string    `json:"kind"`
	CreatedAt time.Time `json:"created_at"`
}

// ListConfigChanges returns the most recent change-log entries (newest first).
// A non-positive limit defaults to 100.
func (s *Store) ListConfigChanges(ctx context.Context, limit int) ([]ConfigChange, error) {
	if !s.Enabled() {
		return nil, ErrUnavailable
	}
	if limit <= 0 {
		limit = 100
	}
	rows, err := s.pool.Query(ctx, `
		SELECT id, field, model, from_value, to_value, changed_by, kind, created_at
		FROM config_changes
		ORDER BY created_at DESC, id DESC
		LIMIT $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]ConfigChange, 0)
	for rows.Next() {
		var c ConfigChange
		if err := rows.Scan(&c.ID, &c.Field, &c.Model, &c.FromValue,
			&c.ToValue, &c.ChangedBy, &c.Kind, &c.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// InsertConfigChange appends a change-log entry and returns it with id/created_at.
func (s *Store) InsertConfigChange(ctx context.Context, c ConfigChange) (ConfigChange, error) {
	if !s.Enabled() {
		return ConfigChange{}, ErrUnavailable
	}
	err := s.pool.QueryRow(ctx, `
		INSERT INTO config_changes (field, model, from_value, to_value, changed_by, kind)
		VALUES ($1, $2, $3, $4, $5, $6)
		RETURNING id, created_at`,
		c.Field, c.Model, c.FromValue, c.ToValue, c.ChangedBy, c.Kind).
		Scan(&c.ID, &c.CreatedAt)
	if err != nil {
		return ConfigChange{}, err
	}
	return c, nil
}

// ---- request_logs helpers -------------------------------------------------

// RequestLog is a single LiteLLM request, sourced from the proxy's /spend/logs
// endpoint and persisted so the Job History screen can be served from our own
// database rather than hitting LiteLLM on every page load.
type RequestLog struct {
	ID             string
	Ts             time.Time
	Client         string
	Model          string
	CallType       string
	TokensIn       int64
	TokensOut      int64
	TTFTMs         float64
	Tools          json.RawMessage
	ToolCallCount  int
	Status         string
	Spend          float64
	DurationMs     float64
	SessionID      string          // nullable — empty string when not set
	PromptMessages json.RawMessage // nullable JSONB
	ResponseText   string          // nullable TEXT
	TurnGroupKey   string          // NEW: hash-based grouping key for conversation turns (nullable)
}

// ToolAnalyticsEntry is an aggregated tool usage entry returned by ListToolAnalytics.
type ToolAnalyticsEntry struct {
	Name            string  `json:"name"`
	CallCount       int     `json:"call_count"`
	AvgLatencyMs    float64 `json:"avg_latency_ms"`
	MinLatencyMs    float64 `json:"min_latency_ms"`
	MaxLatencyMs    float64 `json:"max_latency_ms"`
	TotalTokensUsed int64   `json:"total_tokens_used"`
	Errors          int     `json:"errors"`
	SuccessRate     float64 `json:"success_rate"`
	// Trend is a per-tool call-count time series bucketed evenly across the
	// query window (length == requested bucket count). Populated by the API
	// handler via ListToolTrends; nil on the DB-aggregation path itself.
	Trend []int `json:"trend,omitempty"`
}

// ToolTrendPoint is an hourly data point for tool usage trend/sparkline.
type ToolTrendPoint struct {
	Hour      time.Time `json:"hour"`
	ToolCalls int       `json:"tool_calls"`
	TokensIn  int64     `json:"tokens_in"`
	TokensOut int64     `json:"tokens_out"`
}

// RequestLogFilter narrows ListRequestLogs. Zero-value fields are ignored; a
// non-positive Limit defaults to 50.
type RequestLogFilter struct {
	Limit  int
	Offset int
	Status string // ok | error | timeout
	Model  string
	Q      string     // case-insensitive search over id/model/client
	Start  *time.Time // inclusive lower bound on ts
	End    *time.Time // inclusive upper bound on ts
}

// UpsertRequestLogs inserts or updates a batch of request logs by id. Idempotent
// so the poller can re-fetch overlapping windows without creating duplicates.
func (s *Store) UpsertRequestLogs(ctx context.Context, logs []RequestLog) error {
	if !s.Enabled() {
		return ErrUnavailable
	}
	if len(logs) == 0 {
		return nil
	}
	batch := &pgx.Batch{}
	const stmt = `
		INSERT INTO request_logs
			(id, ts, client, model, call_type, tokens_in, tokens_out, ttft_ms, tools, tool_call_count, status, spend, duration_ms, session_id, prompt_messages, response_text, turn_group_key)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15::jsonb,$16,$17)
		ON CONFLICT (id) DO UPDATE SET
			ts = EXCLUDED.ts, client = EXCLUDED.client, model = EXCLUDED.model,
			call_type = EXCLUDED.call_type, tokens_in = EXCLUDED.tokens_in,
			tokens_out = EXCLUDED.tokens_out, ttft_ms = EXCLUDED.ttft_ms,
			tools            = CASE WHEN EXCLUDED.tools != '[]'::jsonb
			                        THEN EXCLUDED.tools
			                        ELSE request_logs.tools END,
			tool_call_count  = CASE WHEN EXCLUDED.tool_call_count > 0
			                        THEN EXCLUDED.tool_call_count
			                        ELSE request_logs.tool_call_count END,
			status = EXCLUDED.status,
			spend = EXCLUDED.spend, duration_ms = EXCLUDED.duration_ms,
			session_id = COALESCE(EXCLUDED.session_id, request_logs.session_id),
			prompt_messages = COALESCE(EXCLUDED.prompt_messages, request_logs.prompt_messages),
			response_text = COALESCE(EXCLUDED.response_text, request_logs.response_text),
			turn_group_key = COALESCE(EXCLUDED.turn_group_key, request_logs.turn_group_key)`
	for _, l := range logs {
	toolsStr := "[]"
	if len(l.Tools) > 0 {
		toolsStr = string(l.Tools)
	}
	batch.Queue(stmt, l.ID, l.Ts, l.Client, l.Model, l.CallType,
		l.TokensIn, l.TokensOut, l.TTFTMs, toolsStr, l.ToolCallCount, l.Status, l.Spend, l.DurationMs,
		nullableString(l.SessionID), nullableJSON(l.PromptMessages), nullableString(l.ResponseText), nullableString(l.TurnGroupKey))
	}
	br := s.pool.SendBatch(ctx, batch)
	defer br.Close()
	for range logs {
		if _, err := br.Exec(); err != nil {
			return err
		}
	}
	return nil
}

// ListRequestLogs returns a filtered, paginated slice (newest first) plus the
// total number of rows matching the filter (ignoring limit/offset).
func (s *Store) ListRequestLogs(ctx context.Context, f RequestLogFilter) ([]RequestLog, int, error) {
	if !s.Enabled() {
		return nil, 0, ErrUnavailable
	}
	limit := f.Limit
	if limit <= 0 {
		limit = 50
	}

	conds := make([]string, 0, 5)
	args := make([]interface{}, 0, 5)
	add := func(cond string, val interface{}) {
		args = append(args, val)
		conds = append(conds, fmt.Sprintf(cond, len(args)))
	}
	if f.Status != "" {
		add("status = $%d", f.Status)
	}
	if f.Model != "" {
		add("model = $%d", f.Model)
	}
	if q := strings.TrimSpace(f.Q); q != "" {
		args = append(args, "%"+strings.ToLower(q)+"%")
		n := len(args)
		conds = append(conds, fmt.Sprintf(
			"(lower(id) LIKE $%d OR lower(model) LIKE $%d OR lower(client) LIKE $%d)", n, n, n))
	}
	if f.Start != nil {
		add("ts >= $%d", *f.Start)
	}
	if f.End != nil {
		add("ts <= $%d", *f.End)
	}
	where := ""
	if len(conds) > 0 {
		where = "WHERE " + strings.Join(conds, " AND ")
	}

	var total int
	if err := s.pool.QueryRow(ctx, "SELECT count(*) FROM request_logs "+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}

	pagedArgs := append(append([]interface{}{}, args...), limit, f.Offset)
	query := fmt.Sprintf(`
		SELECT id, ts, client, model, call_type, tokens_in, tokens_out,
		       ttft_ms, tools, tool_call_count, status, spend, duration_ms,
		       COALESCE(session_id, ''), prompt_messages, COALESCE(response_text, '')
		FROM request_logs %s
		ORDER BY ts DESC, id DESC
		LIMIT $%d OFFSET $%d`, where, len(args)+1, len(args)+2)

	rows, err := s.pool.Query(ctx, query, pagedArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	out := make([]RequestLog, 0, limit)
	for rows.Next() {
		var l RequestLog
		if err := rows.Scan(&l.ID, &l.Ts, &l.Client, &l.Model, &l.CallType,
			&l.TokensIn, &l.TokensOut, &l.TTFTMs, (*json.RawMessage)(&l.Tools), &l.ToolCallCount, &l.Status, &l.Spend, &l.DurationMs,
			&l.SessionID, (*json.RawMessage)(&l.PromptMessages), &l.ResponseText); err != nil {
			return nil, 0, err
		}
		out = append(out, l)
	}
	return out, total, rows.Err()
}

// LatestRequestLogTs returns the timestamp of the newest stored request, or the
// zero time if the table is empty. The poller uses it to fetch only new rows.
func (s *Store) LatestRequestLogTs(ctx context.Context) (time.Time, error) {
	if !s.Enabled() {
		return time.Time{}, ErrUnavailable
	}
	var ts *time.Time
	if err := s.pool.QueryRow(ctx, `SELECT max(ts) FROM request_logs`).Scan(&ts); err != nil {
		return time.Time{}, err
	}
	if ts == nil {
		return time.Time{}, nil
	}
	return *ts, nil
}

// ListToolAnalytics returns per-tool aggregated analytics for the given window.
// request_logs.tools holds a canonical []ToolCallEntry (one element per tool
// invocation). We explode with jsonb_array_elements then GROUP BY name, so each
// tool appears exactly once regardless of how many requests used it.
// Latency / token / status columns are nullable (spend-logs sources set them
// null); FILTER (WHERE ... IS NOT NULL) skips those unknowns in averages.
func (s *Store) ListToolAnalytics(ctx context.Context, from, to time.Time, modelFilter string) ([]ToolAnalyticsEntry, error) {
	if !s.Enabled() {
		return nil, ErrUnavailable
	}

	base := `
		WITH tool_events AS (
			SELECT jsonb_array_elements(tools::jsonb) AS t
			FROM request_logs
			WHERE ts >= $1 AND ts <= $2`

	if modelFilter != "" {
		base += ` AND model = $3`
	}

	base += `
		)
		SELECT
			t->>'name' AS name,
			COUNT(*) AS call_count,
			AVG((t->>'latency_ms')::double precision)
				FILTER (WHERE t->>'latency_ms' IS NOT NULL) AS avg_latency_ms,
			MIN((t->>'latency_ms')::double precision)
				FILTER (WHERE t->>'latency_ms' IS NOT NULL) AS min_latency_ms,
			MAX((t->>'latency_ms')::double precision)
				FILTER (WHERE t->>'latency_ms' IS NOT NULL) AS max_latency_ms,
			COALESCE(SUM((t->>'input_tokens')::bigint), 0)
				+ COALESCE(SUM((t->>'output_tokens')::bigint), 0) AS total_tokens_used,
			SUM(CASE WHEN t->>'status' IN ('error','failed') THEN 1 ELSE 0 END) AS errors,
			CASE WHEN COUNT(*) = 0 THEN 1.0
				ELSE 1.0 - SUM(CASE WHEN t->>'status' IN ('error','failed') THEN 1 ELSE 0 END)::double precision / COUNT(*)
			END AS success_rate
		FROM tool_events
		WHERE t->>'name' IS NOT NULL AND t->>'name' != ''
		GROUP BY t->>'name'
		ORDER BY call_count DESC`

	var rows pgx.Rows
	var err error
	if modelFilter != "" {
		rows, err = s.pool.Query(ctx, base, from, to, modelFilter)
	} else {
		rows, err = s.pool.Query(ctx, base, from, to)
	}
	if err != nil {
		return nil, fmt.Errorf("ListToolAnalytics: %w", err)
	}
	defer rows.Close()

	var result []ToolAnalyticsEntry
	for rows.Next() {
		var entry ToolAnalyticsEntry
		var avgLat, minLat, maxLat *float64 // nullable — NULL when all sources lack latency
		if err := rows.Scan(
			&entry.Name, &entry.CallCount,
			&avgLat, &minLat, &maxLat,
			&entry.TotalTokensUsed,
			&entry.Errors, &entry.SuccessRate,
		); err != nil {
			return nil, err
		}
		if avgLat != nil {
			entry.AvgLatencyMs = *avgLat
		}
		if minLat != nil {
			entry.MinLatencyMs = *minLat
		}
		if maxLat != nil {
			entry.MaxLatencyMs = *maxLat
		}
		result = append(result, entry)
	}
	return result, rows.Err()
}

// GetToolTrend returns hourly tool-usage trends for sparkline rendering.
// Groups by date_trunc('hour', ts) and aggregates tool call counts per bucket.
func (s *Store) GetToolTrend(ctx context.Context, from, to time.Time) ([]ToolTrendPoint, error) {
	if !s.Enabled() {
		return nil, ErrUnavailable
	}

	query := `
		SELECT
			date_trunc('hour', ts)::timestamptz as hour,
			COALESCE(SUM(CAST(tool_call_count AS integer)), 0) as tool_calls,
			COALESCE(SUM(tokens_in), 0) as tokens_in,
			COALESCE(SUM(tokens_out), 0) as tokens_out
		FROM request_logs
		WHERE ts >= $1 AND ts <= $2
		GROUP BY hour
		ORDER BY hour`

	rows, err := s.pool.Query(ctx, query, from, to)
	if err != nil {
		return nil, fmt.Errorf("GetToolTrend: %w", err)
	}
	defer rows.Close()

	var result []ToolTrendPoint
	for rows.Next() {
		var pt ToolTrendPoint
		if err := rows.Scan(&pt.Hour, &pt.ToolCalls, &pt.TokensIn, &pt.TokensOut); err != nil {
			return nil, err
		}
		result = append(result, pt)
	}
	return result, rows.Err()
}

// ListToolTrends returns a per-tool call-count time series for sparklines.
// The [from,to] window is split into `buckets` evenly-sized time slices; for
// each distinct tool name the result holds a slice of length `buckets` where
// element i is the number of calls to that tool in slice i. Tools absent from a
// slice are zero-filled, so every returned slice has identical length and the
// sparklines share a time axis. Returns a map keyed by tool name.
func (s *Store) ListToolTrends(ctx context.Context, from, to time.Time, buckets int) (map[string][]int, error) {
	if !s.Enabled() {
		return nil, ErrUnavailable
	}
	if buckets <= 0 {
		buckets = 14
	}

	// Expand the tools JSONB array, derive a bucket index per tool call from its
	// row timestamp, and count per (name, bucket). LEAST/GREATEST clamp the index
	// into [0, buckets-1] so a call landing exactly on `to` maps to the last
	// bucket rather than overflowing.
	query := `
		WITH bounds AS (
			SELECT $1::timestamptz AS from_ts,
			       $2::timestamptz AS to_ts,
			       $3::int          AS nbuckets
		),
		expanded AS (
			SELECT (elem->>'name') AS name, rl.ts
			FROM request_logs rl
			CROSS JOIN LATERAL jsonb_array_elements(rl.tools::jsonb) AS elem
			WHERE rl.ts >= (SELECT from_ts FROM bounds)
			  AND rl.ts <= (SELECT to_ts   FROM bounds)
			  AND jsonb_typeof(rl.tools::jsonb) = 'array'
		)
		SELECT
			e.name,
			LEAST(b.nbuckets - 1,
				GREATEST(0,
					floor(
						extract(epoch FROM (e.ts - b.from_ts))
						/ NULLIF(extract(epoch FROM (b.to_ts - b.from_ts)) / b.nbuckets, 0)
					)::int
				)
			) AS bucket_idx,
			COUNT(*) AS cnt
		FROM expanded e CROSS JOIN bounds b
		WHERE e.name IS NOT NULL AND e.name <> ''
		GROUP BY e.name, bucket_idx`

	rows, err := s.pool.Query(ctx, query, from, to, buckets)
	if err != nil {
		return nil, fmt.Errorf("ListToolTrends: %w", err)
	}
	defer rows.Close()

	out := make(map[string][]int)
	for rows.Next() {
		var name string
		var idx, cnt int
		if err := rows.Scan(&name, &idx, &cnt); err != nil {
			return nil, err
		}
		series, ok := out[name]
		if !ok {
			series = make([]int, buckets)
			out[name] = series
		}
		if idx >= 0 && idx < buckets {
			series[idx] = cnt
		}
	}
	return out, rows.Err()
}

// Each entry in toolCalls may be in OpenAI format ({id, type, function:{name, arguments}})
// or flat format ({name, tool_call_id, ...}). Both are normalised before storing.
//
// The upsert is idempotent: ON CONFLICT replaces the tools array so retries
// do not duplicate counts. The canonical per-call schema matches what the
// spend-log poller writes (ToolCallEntry from the litellm package).
func (s *Store) UpsertToolData(ctx context.Context, reqID, model string, ts time.Time, toolCalls []map[string]interface{}) error {
	if !s.Enabled() {
		return ErrUnavailable
	}

	type toolCallEntry struct {
		ToolCallID   string   `json:"tool_call_id,omitempty"`
		Name         string   `json:"name"`
		Source       string   `json:"source"`
		LatencyMs    *float64 `json:"latency_ms"`
		InputTokens  *int64   `json:"input_tokens"`
		OutputTokens *int64   `json:"output_tokens"`
		Status       *string  `json:"status"`
	}

	entries := make([]toolCallEntry, 0, len(toolCalls))
	for _, tc := range toolCalls {
		// Handle both OpenAI nested format {function:{name:...}} and flat {name:...}.
		name, _ := tc["name"].(string)
		if name == "" {
			if fn, ok := tc["function"].(map[string]interface{}); ok {
				name, _ = fn["name"].(string)
			}
		}
		name = strings.TrimSpace(name)
		if name == "" {
			continue
		}

		e := toolCallEntry{
			Name:   name,
			Source: "webhook",
		}

		// OpenAI format uses "id" at top level; internal format uses "tool_call_id".
		if id, ok := tc["id"].(string); ok && id != "" {
			e.ToolCallID = id
		} else if id, ok := tc["tool_call_id"].(string); ok && id != "" {
			e.ToolCallID = id
		}
		if lat, ok := tc["latency_ms"].(float64); ok {
			e.LatencyMs = &lat
		}
		if tok, ok := tc["input_tokens"].(float64); ok {
			v := int64(tok)
			e.InputTokens = &v
		}
		if tok, ok := tc["output_tokens"].(float64); ok {
			v := int64(tok)
			e.OutputTokens = &v
		}
		if status, ok := tc["status"].(string); ok && status != "" {
			e.Status = &status
		}

		entries = append(entries, e)
	}

	if len(entries) == 0 {
		log.Printf("UpsertToolData: no valid tool entries extracted from %d raw tool_calls for request %s", len(toolCalls), reqID)
		return nil
	}

	toolsJSON, err := json.Marshal(entries)
	if err != nil {
		return fmt.Errorf("serialize tools JSONB: %w", err)
	}

	// ON CONFLICT replaces tools and tool_call_count entirely — idempotent on retry.
	query := `
		INSERT INTO request_logs (id, ts, model, tools, tool_call_count)
		VALUES ($1, $2, $3, $4::jsonb, $5)
		ON CONFLICT (id) DO UPDATE SET
			tools = EXCLUDED.tools,
			tool_call_count = EXCLUDED.tool_call_count,
			ts = EXCLUDED.ts`

	_, err = s.pool.Exec(ctx, query, reqID, ts, model, string(toolsJSON), len(entries))
	if err != nil {
		return fmt.Errorf("UpsertToolData: %w", err)
	}
	log.Printf("UpsertToolData: stored %d tool call(s) for request %s", len(entries), reqID)
	return nil
}

// ---- session history -------------------------------------------------------

// SessionRow is a per-session aggregation returned by ListSessions.
type SessionRow struct {
	SessionID    string
	FirstTs      time.Time
	LastTs       time.Time
	Client       string
	JobCount     int
	TokensIn     int64
	TokensOut    int64
	TotalSpend   float64
	DurationMs   float64
	ActiveMs     float64 // SUM(duration_ms) — total compute time across all jobs
	ErrorCount   int
	TimeoutCount int
	ToolCalls    int
	Models       []string // distinct models used in this session
}

// SessionFilter narrows ListSessions. Zero-value fields are ignored; a
// non-positive Limit defaults to 50.
type SessionFilter struct {
	Limit  int
	Offset int
	Client string
	Model  string
	Start  *time.Time
	End    *time.Time
	Q      string // case-insensitive search over session_id/client
}

// ListSessions returns paginated session-level aggregations from request_logs.
// Only rows with a synthetic_session_id assigned by the session grouper are included.
func (s *Store) ListSessions(ctx context.Context, f SessionFilter) ([]SessionRow, int, error) {
	if !s.Enabled() {
		return nil, 0, ErrUnavailable
	}
	limit := f.Limit
	if limit <= 0 {
		limit = 50
	}

	conds := []string{"synthetic_session_id IS NOT NULL"}
	args := make([]interface{}, 0, 6)
	add := func(cond string, val interface{}) {
		args = append(args, val)
		conds = append(conds, fmt.Sprintf(cond, len(args)))
	}
	if f.Client != "" {
		add("client = $%d", f.Client)
	}
	if f.Model != "" {
		add("model = $%d", f.Model)
	}
	if f.Start != nil {
		add("ts >= $%d", *f.Start)
	}
	if f.End != nil {
		add("ts < $%d", *f.End)
	}
	if q := strings.TrimSpace(f.Q); q != "" {
		args = append(args, "%"+strings.ToLower(q)+"%")
		n := len(args)
		conds = append(conds, fmt.Sprintf("lower(client) LIKE $%d", n))
	}
	where := "WHERE " + strings.Join(conds, " AND ")

	var total int
	if err := s.pool.QueryRow(ctx,
		"SELECT COUNT(DISTINCT synthetic_session_id) FROM request_logs "+where, args...,
	).Scan(&total); err != nil {
		return nil, 0, err
	}

	pagedArgs := append(append([]interface{}{}, args...), limit, f.Offset)
	query := fmt.Sprintf(`
		SELECT
			synthetic_session_id,
			MIN(ts) AS first_ts,
			MAX(ts) AS last_ts,
			MAX(client) AS client,
			COUNT(*) AS job_count,
			COALESCE(SUM(tokens_in),  0)::bigint AS tokens_in,
			COALESCE(SUM(tokens_out), 0)::bigint AS tokens_out,
			COALESCE(SUM(spend),      0)         AS total_spend,
			EXTRACT(EPOCH FROM (MAX(ts + (duration_ms * INTERVAL '1 millisecond')) - MIN(ts))) * 1000 AS duration_ms,
			COALESCE(SUM(duration_ms), 0)         AS active_ms,
			COUNT(*) FILTER (WHERE status = 'error')   AS error_count,
			COUNT(*) FILTER (WHERE status = 'timeout') AS timeout_count,
			COALESCE(SUM(tool_call_count), 0) AS tool_calls,
			array_agg(DISTINCT model ORDER BY model) FILTER (WHERE model != '') AS models
		FROM request_logs
		%s
		GROUP BY synthetic_session_id
		ORDER BY first_ts DESC
		LIMIT $%d OFFSET $%d`, where, len(args)+1, len(args)+2)

	rows, err := s.pool.Query(ctx, query, pagedArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	out := make([]SessionRow, 0, limit)
	for rows.Next() {
		var sr SessionRow
		var models []string
		if err := rows.Scan(
			&sr.SessionID, &sr.FirstTs, &sr.LastTs, &sr.Client,
			&sr.JobCount, &sr.TokensIn, &sr.TokensOut, &sr.TotalSpend,
			&sr.DurationMs, &sr.ActiveMs, &sr.ErrorCount, &sr.TimeoutCount, &sr.ToolCalls, &models,
		); err != nil {
			return nil, 0, err
		}
		if models == nil {
			models = []string{}
		}
		sr.Models = models
		out = append(out, sr)
	}
	return out, total, rows.Err()
}

// GetSessionJobs returns all request logs for a single synthetic session ordered by ts ASC.
func (s *Store) GetSessionJobs(ctx context.Context, sessionID string) ([]RequestLog, error) {
	if !s.Enabled() {
		return nil, ErrUnavailable
	}
	rows, err := s.pool.Query(ctx, `
		SELECT id, ts, client, model, call_type, tokens_in, tokens_out,
		       ttft_ms, tools, tool_call_count, status, spend, duration_ms,
		       COALESCE(session_id, ''), prompt_messages, COALESCE(response_text, '')
		FROM request_logs
		WHERE synthetic_session_id = $1
		ORDER BY ts ASC, id ASC`, sessionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]RequestLog, 0)
	for rows.Next() {
		var l RequestLog
		if err := rows.Scan(
			&l.ID, &l.Ts, &l.Client, &l.Model, &l.CallType,
			&l.TokensIn, &l.TokensOut, &l.TTFTMs, (*json.RawMessage)(&l.Tools), &l.ToolCallCount,
			&l.Status, &l.Spend, &l.DurationMs,
			&l.SessionID, (*json.RawMessage)(&l.PromptMessages), &l.ResponseText,
		); err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

// GroupedTurnRow is the aggregation projection for grouped turns.
type GroupedTurnRow struct {
	TurnGroupKey      string
	ToolCallCount     int
	TotalTokensIn     int64
	TotalTokensOut    int64
	TotalSpend        float64
	AvgTTFT           float64
	MaxDuration       float64
	StartedAt         time.Time
	EndedAt           time.Time
	UserMessageSample string
	// TurnStatus is the terminal outcome of the turn, derived from the last event
	// (ordered by ts DESC, id DESC). Values: "ok", "error", "timeout".
	TurnStatus string
}

// GetSessionTurns returns grouped turns for a session. Grouping is computed at
// QUERY TIME by the last user message in each request's prompt_messages — NOT
// from a precomputed turn_group_key column. This is deliberate: agentic clients
// trigger many LLM API calls per user prompt (tool-calling loops), and every
// call carries the full growing conversation history. All calls within one turn
// share the same last user message, so md5(last_user_message) is a stable,
// self-healing turn key that needs no background job and has no write-ordering
// race. Rows without parseable prompt_messages fall back to their own id (each
// becomes a singleton turn) until prompt_messages is populated.
// sessionID must be a synthetic_session_id (the dashboard's session primary key).
func (s *Store) GetSessionTurns(ctx context.Context, sessionID string) ([]GroupedTurnRow, error) {
	if !s.Enabled() {
		return nil, ErrUnavailable
	}
	rows, err := s.pool.Query(ctx, `
		WITH sig AS (
			SELECT
				r.id, r.ts, r.tokens_in, r.tokens_out, r.spend, r.ttft_ms,
				r.duration_ms, r.status,
				-- Turn signature: "<user-message-count>:<last-user-message>".
				-- Within one agentic turn the tool-calling loop appends only
				-- assistant/tool messages, so both the user-message count and the
				-- last user message stay constant. A NEW user prompt increments the
				-- count, starting a new turn — even if its text repeats an earlier
				-- prompt (e.g. "continue"). Rows without parseable prompt_messages
				-- fall back to their own id (each becomes a singleton turn).
				CONCAT(
					COALESCE((
						CASE WHEN jsonb_typeof(r.prompt_messages) = 'array' THEN (
							SELECT COUNT(*)
							FROM jsonb_array_elements(r.prompt_messages) AS e(elem)
							WHERE (e.elem->>'role') = 'user'
						) END
					)::text, '0'),
					':',
					COALESCE(
						CASE WHEN jsonb_typeof(r.prompt_messages) = 'array' THEN (
							SELECT j.elem->>'content'
							FROM jsonb_array_elements(r.prompt_messages) WITH ORDINALITY AS j(elem, ord)
							WHERE (j.elem->>'role') = 'user'
							ORDER BY j.ord DESC
							LIMIT 1
						) END,
						r.id
					)
				) AS turn_sig,
				CASE WHEN jsonb_typeof(r.prompt_messages) = 'array' THEN (
					SELECT j.elem->>'content'
					FROM jsonb_array_elements(r.prompt_messages) WITH ORDINALITY AS j(elem, ord)
					WHERE (j.elem->>'role') = 'user'
					ORDER BY j.ord DESC
					LIMIT 1
				) END AS last_user_msg
			FROM request_logs r
			WHERE r.synthetic_session_id = $1
		),
		ranked AS (
			SELECT
				sig.*,
				ROW_NUMBER() OVER (
					PARTITION BY turn_sig
					ORDER BY ts DESC, id DESC
				) AS rn
			FROM sig
		)
		SELECT
			md5(turn_sig)                         AS turn_key,
			COUNT(*)                              AS event_count,
			COALESCE(SUM(tokens_in), 0)           AS total_tokens_in,
			COALESCE(SUM(tokens_out), 0)          AS total_tokens_out,
			COALESCE(SUM(spend), 0)               AS total_spend,
			COALESCE(AVG(ttft_ms), 0)             AS avg_ttft,
			COALESCE(MAX(duration_ms), 0)         AS max_duration_ms,
			MIN(ts)                               AS started_at,
			MAX(ts)                               AS ended_at,
			COALESCE(MAX(last_user_msg), '')      AS user_message_sample,
			-- Terminal outcome: status of the last event in the turn (rn = 1).
			COALESCE(MAX(CASE WHEN rn = 1 THEN status END), 'ok') AS turn_status
		FROM ranked
		GROUP BY turn_sig
		ORDER BY started_at ASC, turn_key ASC`, sessionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]GroupedTurnRow, 0)
	for rows.Next() {
		var r GroupedTurnRow
		if err := rows.Scan(
			&r.TurnGroupKey, &r.ToolCallCount,
			&r.TotalTokensIn, &r.TotalTokensOut, &r.TotalSpend,
			&r.AvgTTFT, &r.MaxDuration,
			&r.StartedAt, &r.EndedAt, &r.UserMessageSample, &r.TurnStatus,
		); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// GetTurnEvents returns individual request_log rows for a specific turn group,
// ordered by timestamp ascending (id as tiebreaker for determinism). Used to
// populate the Level-3 turn-trace view showing each system response event that
// belongs to one conversation turn.
//
// The turnGroupKey is matched at QUERY TIME against md5(last_user_message),
// using the SAME signature logic as GetSessionTurns so the two never disagree.
// Rows without parseable prompt_messages fall back to md5(id) (singleton turns).
// sessionID must be a synthetic_session_id (dashboard primary key).
func (s *Store) GetTurnEvents(ctx context.Context, sessionID string, turnGroupKey string) ([]RequestLog, error) {
	if !s.Enabled() {
		return nil, ErrUnavailable
	}
	rows, err := s.pool.Query(ctx, `
		WITH sig AS (
			SELECT
				r.*,
				md5(CONCAT(
					COALESCE((
						CASE WHEN jsonb_typeof(r.prompt_messages) = 'array' THEN (
							SELECT COUNT(*)
							FROM jsonb_array_elements(r.prompt_messages) AS e(elem)
							WHERE (e.elem->>'role') = 'user'
						) END
					)::text, '0'),
					':',
					COALESCE(
						CASE WHEN jsonb_typeof(r.prompt_messages) = 'array' THEN (
							SELECT j.elem->>'content'
							FROM jsonb_array_elements(r.prompt_messages) WITH ORDINALITY AS j(elem, ord)
							WHERE (j.elem->>'role') = 'user'
							ORDER BY j.ord DESC
							LIMIT 1
						) END,
						r.id
					)
				)) AS turn_key
			FROM request_logs r
			WHERE r.synthetic_session_id = $1
		)
		SELECT id, ts, client, model, call_type, tokens_in, tokens_out,
		       ttft_ms, tools, tool_call_count, status, spend, duration_ms,
		       COALESCE(session_id, ''), prompt_messages, COALESCE(response_text, ''),
		       COALESCE(turn_group_key, '')
		FROM sig
		WHERE turn_key = $2
		ORDER BY ts ASC, id ASC`, sessionID, turnGroupKey)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]RequestLog, 0)
	for rows.Next() {
		var l RequestLog
		if err := rows.Scan(
			&l.ID, &l.Ts, &l.Client, &l.Model, &l.CallType,
			&l.TokensIn, &l.TokensOut, &l.TTFTMs, (*json.RawMessage)(&l.Tools), &l.ToolCallCount,
			&l.Status, &l.Spend, &l.DurationMs,
			&l.SessionID, (*json.RawMessage)(&l.PromptMessages), &l.ResponseText,
			&l.TurnGroupKey,
		); err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// ---- session grouper helpers ------------------------------------------------

// UngroupedRow is a minimal projection used by the session grouper.
type UngroupedRow struct {
	ID             string
	Ts             time.Time
	Client         string
	Model          string
	PromptMessages string // raw JSON; empty string when column is NULL
}

// QueryUngroupedRows returns rows where synthetic_session_id IS NULL and
// ts < cutoff, ordered by (client, model, ts, id) so the grouper can walk
// each partition in arrival order. Up to limit rows are returned.
func (s *Store) QueryUngroupedRows(ctx context.Context, cutoff time.Time, limit int) ([]UngroupedRow, error) {
	if !s.Enabled() {
		return nil, ErrUnavailable
	}
	rows, err := s.pool.Query(ctx, `
		SELECT id, ts, client, model, COALESCE(prompt_messages::text, '')
		FROM request_logs
		WHERE synthetic_session_id IS NULL AND ts < $1
		ORDER BY client, model, ts ASC, id ASC
		LIMIT $2`, cutoff, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]UngroupedRow, 0, limit)
	for rows.Next() {
		var r UngroupedRow
		if err := rows.Scan(&r.ID, &r.Ts, &r.Client, &r.Model, &r.PromptMessages); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// GrouperContext holds the last grouped row per (client, model) partition,
// used by the grouper to extend in-progress sessions across runs.
type GrouperContext struct {
	Client string
	Model  string
	LastTs time.Time
	SynID  string
}

// QueryGrouperContext returns the most recent grouped row for every
// (client, model) partition. Used to seed the grouper on each run.
func (s *Store) QueryGrouperContext(ctx context.Context) ([]GrouperContext, error) {
	if !s.Enabled() {
		return nil, ErrUnavailable
	}
	rows, err := s.pool.Query(ctx, `
		SELECT DISTINCT ON (client, model)
			client, model, ts, synthetic_session_id
		FROM request_logs
		WHERE synthetic_session_id IS NOT NULL
		ORDER BY client, model, ts DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []GrouperContext
	for rows.Next() {
		var g GrouperContext
		if err := rows.Scan(&g.Client, &g.Model, &g.LastTs, &g.SynID); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

// BulkSetSyntheticSessionIDs sets synthetic_session_id for a batch of rows
// inside a single transaction. assignments maps request_id → synthetic_session_id.
func (s *Store) BulkSetSyntheticSessionIDs(ctx context.Context, assignments map[string]string) error {
	if !s.Enabled() {
		return ErrUnavailable
	}
	if len(assignments) == 0 {
		return nil
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck

	batch := &pgx.Batch{}
	for id, synID := range assignments {
		batch.Queue(`UPDATE request_logs SET synthetic_session_id = $1 WHERE id = $2`, synID, id)
	}
	results := tx.SendBatch(ctx, batch)
	for range assignments {
		if _, err := results.Exec(); err != nil {
			results.Close()
			return err
		}
	}
	if err := results.Close(); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// BulkSetTurnGroupKeys sets turn_group_key for a batch of rows inside a single
// transaction. keys maps request_id → turn_group_key. Rows not in the map are
// left unchanged, so this is safe to call with a partial set.
func (s *Store) BulkSetTurnGroupKeys(ctx context.Context, keys map[string]string) error {
	if !s.Enabled() {
		return ErrUnavailable
	}
	if len(keys) == 0 {
		return nil
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck

	batch := &pgx.Batch{}
	for id, key := range keys {
		batch.Queue(`UPDATE request_logs SET turn_group_key = $1 WHERE id = $2`, key, id)
	}
	results := tx.SendBatch(ctx, batch)
	for range keys {
		if _, err := results.Exec(); err != nil {
			results.Close()
			return err
		}
	}
	if err := results.Close(); err != nil {
		return err
	}
	return tx.Commit(ctx)
}





func nullableString(s string) interface{} {
	if s == "" {
		return nil
	}
	return s
}

func nullableJSON(raw json.RawMessage) interface{} {
	if len(raw) == 0 {
		return nil
	}
	return string(raw)
}

// ---- litellm_poll_state helpers -------------------------------------------

const pollStateKey = "default"

// GetPollCursor returns the last successfully committed poll end time.
// Returns the zero time when no cursor exists (first run).
func (s *Store) GetPollCursor(ctx context.Context) (time.Time, error) {
	if !s.Enabled() {
		return time.Time{}, ErrUnavailable
	}
	var t *time.Time
	err := s.pool.QueryRow(ctx,
		`SELECT last_end FROM litellm_poll_state WHERE key = $1`, pollStateKey,
	).Scan(&t)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return time.Time{}, nil
		}
		return time.Time{}, err
	}
	if t == nil {
		return time.Time{}, nil
	}
	return *t, nil
}

// SetPollCursor persists the end of the last successfully ingested window.
// Call this after a successful UpsertRequestLogs to advance the cursor.
func (s *Store) SetPollCursor(ctx context.Context, end time.Time) error {
	if !s.Enabled() {
		return ErrUnavailable
	}
	_, err := s.pool.Exec(ctx, `
		INSERT INTO litellm_poll_state (key, last_end)
		VALUES ($1, $2)
		ON CONFLICT (key) DO UPDATE SET last_end = EXCLUDED.last_end`,
		pollStateKey, end)
	return err
}

// ---- analytics queries (PostgreSQL-backed screens) -------------------------

// ModelRollupRow is one per-model aggregated KPI row from request_logs.
// DurationSumMs and TTFTSumMs are raw millisecond sums used by the caller to
// compute TPS via decodeRate; callers must divide by 1000 before passing to it.
type ModelRollupRow struct {
	Model         string
	Requests      int64
	TokensIn      int64
	TokensOut     int64
	AvgTTFTMs     float64 // filtered average (excludes 0-value rows)
	Spend         float64
	ErrRate       float64 // 0..1
	DurationSumMs float64
	TTFTSumMs     float64
}

// ListModelRollup aggregates request_logs by model over [start, end).
// Only models with at least one record in the window are returned, ordered by
// total token volume descending.
func (s *Store) ListModelRollup(ctx context.Context, start, end time.Time) ([]ModelRollupRow, error) {
	if !s.Enabled() {
		return nil, ErrUnavailable
	}
	rows, err := s.pool.Query(ctx, `
		SELECT
			model,
			COUNT(*)::bigint,
			COALESCE(SUM(tokens_in), 0)::bigint,
			COALESCE(SUM(tokens_out), 0)::bigint,
			COALESCE(AVG(ttft_ms) FILTER (WHERE ttft_ms > 0), 0),
			COALESCE(SUM(spend), 0),
			COALESCE(
				SUM(CASE WHEN status != 'ok' THEN 1 ELSE 0 END)::double precision
				/ NULLIF(COUNT(*), 0),
			0),
			COALESCE(SUM(duration_ms), 0),
			COALESCE(SUM(ttft_ms) FILTER (WHERE ttft_ms > 0), 0)
		FROM request_logs
		WHERE ts >= $1 AND ts < $2
		  AND model != ''
		GROUP BY model
		ORDER BY (COALESCE(SUM(tokens_in), 0) + COALESCE(SUM(tokens_out), 0)) DESC`,
		start, end)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []ModelRollupRow
	for rows.Next() {
		var r ModelRollupRow
		if err := rows.Scan(&r.Model, &r.Requests, &r.TokensIn, &r.TokensOut,
			&r.AvgTTFTMs, &r.Spend, &r.ErrRate, &r.DurationSumMs, &r.TTFTSumMs); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// TimeseriesPoint is one time-bucketed data point for the charts.
type TimeseriesPoint struct {
	T         int64 // unix seconds (bucket start)
	Requests  int64
	TokensIn  int64
	TokensOut int64
}

// ListModelTimeseries returns bucketed request counts and output token counts
// over [start, end). stepSec controls the bucket width; empty buckets are
// returned as zeros via generate_series so charts have no gaps.
// If model is empty, all models are summed together.
func (s *Store) ListModelTimeseries(ctx context.Context, model string, start, end time.Time, stepSec int) ([]TimeseriesPoint, error) {
	if !s.Enabled() {
		return nil, ErrUnavailable
	}
	if stepSec <= 0 {
		stepSec = 60
	}
	step := int64(stepSec)

	var query string
	var args []any
	if model == "" {
		query = `
			WITH params AS (
				SELECT $1::timestamptz AS t_start, $2::timestamptz AS t_end, $3::bigint AS step_sec
			),
			buckets AS (
				SELECT generate_series(
					(floor(extract(epoch from t_start) / step_sec) * step_sec)::bigint,
					(floor(extract(epoch from t_end)   / step_sec) * step_sec)::bigint,
					step_sec
				) AS bucket_epoch FROM params
			),
			agg AS (
				SELECT
					(floor(extract(epoch from ts) / $3) * $3)::bigint AS bucket_epoch,
					COUNT(*)::bigint AS requests,
					COALESCE(SUM(tokens_in),  0)::bigint AS tokens_in,
					COALESCE(SUM(tokens_out), 0)::bigint AS tokens_out
				FROM request_logs, params
				WHERE ts >= t_start AND ts < t_end
				GROUP BY 1
			)
			SELECT b.bucket_epoch, COALESCE(a.requests, 0), COALESCE(a.tokens_in, 0), COALESCE(a.tokens_out, 0)
			FROM buckets b LEFT JOIN agg a USING (bucket_epoch)
			ORDER BY b.bucket_epoch`
		args = []any{start, end, step}
	} else {
		query = `
			WITH params AS (
				SELECT $1::timestamptz AS t_start, $2::timestamptz AS t_end, $3::bigint AS step_sec
			),
			buckets AS (
				SELECT generate_series(
					(floor(extract(epoch from t_start) / step_sec) * step_sec)::bigint,
					(floor(extract(epoch from t_end)   / step_sec) * step_sec)::bigint,
					step_sec
				) AS bucket_epoch FROM params
			),
			agg AS (
				SELECT
					(floor(extract(epoch from ts) / $3) * $3)::bigint AS bucket_epoch,
					COUNT(*)::bigint AS requests,
					COALESCE(SUM(tokens_in),  0)::bigint AS tokens_in,
					COALESCE(SUM(tokens_out), 0)::bigint AS tokens_out
				FROM request_logs, params
				WHERE ts >= t_start AND ts < t_end AND model = $4
				GROUP BY 1
			)
			SELECT b.bucket_epoch, COALESCE(a.requests, 0), COALESCE(a.tokens_in, 0), COALESCE(a.tokens_out, 0)
			FROM buckets b LEFT JOIN agg a USING (bucket_epoch)
			ORDER BY b.bucket_epoch`
		args = []any{start, end, step, model}
	}

	rows, err := s.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []TimeseriesPoint
	for rows.Next() {
		var p TimeseriesPoint
		if err := rows.Scan(&p.T, &p.Requests, &p.TokensIn, &p.TokensOut); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// CostModelRow is per-model cost data.
type CostModelRow struct {
	Model     string
	Spend     float64
	Requests  int64
	TokensIn  int64
	TokensOut int64
}

// CostTimePoint is one bucket of spend over time.
type CostTimePoint struct {
	T     int64 // unix seconds
	Spend float64
}

// CostSummary is the full costs summary for a time range.
type CostSummary struct {
	TotalSpend float64
	TotalReqs  int64
	TokensIn   int64
	TokensOut  int64
	Models     []CostModelRow
	TimeSeries []CostTimePoint
}

// ListCostSummary returns aggregated cost data over [start, end) with per-model
// breakdown and hourly time series.
func (s *Store) ListCostSummary(ctx context.Context, start, end time.Time) (CostSummary, error) {
	if !s.Enabled() {
		return CostSummary{}, ErrUnavailable
	}

	var out CostSummary

	// Window totals.
	err := s.pool.QueryRow(ctx, `
		SELECT
			COALESCE(SUM(spend), 0),
			COUNT(*)::bigint,
			COALESCE(SUM(tokens_in), 0)::bigint,
			COALESCE(SUM(tokens_out), 0)::bigint
		FROM request_logs
		WHERE ts >= $1 AND ts < $2`, start, end).
		Scan(&out.TotalSpend, &out.TotalReqs, &out.TokensIn, &out.TokensOut)
	if err != nil {
		return CostSummary{}, err
	}

	// Per-model breakdown.
	mrows, err := s.pool.Query(ctx, `
		SELECT model,
			COALESCE(SUM(spend), 0),
			COUNT(*)::bigint,
			COALESCE(SUM(tokens_in), 0)::bigint,
			COALESCE(SUM(tokens_out), 0)::bigint
		FROM request_logs
		WHERE ts >= $1 AND ts < $2 AND model != ''
		GROUP BY model
		ORDER BY SUM(spend) DESC`, start, end)
	if err != nil {
		return CostSummary{}, err
	}
	defer mrows.Close()
	for mrows.Next() {
		var r CostModelRow
		if err := mrows.Scan(&r.Model, &r.Spend, &r.Requests, &r.TokensIn, &r.TokensOut); err != nil {
			return CostSummary{}, err
		}
		out.Models = append(out.Models, r)
	}
	if err := mrows.Err(); err != nil {
		return CostSummary{}, err
	}

	// Hourly spend time series with generate_series for empty buckets.
	const stepSec = int64(3600)
	tsrows, err := s.pool.Query(ctx, `
		WITH buckets AS (
			SELECT generate_series(
				(floor(extract(epoch from $1::timestamptz) / $3) * $3)::bigint,
				(floor(extract(epoch from $2::timestamptz) / $3) * $3)::bigint,
				$3
			) AS bucket_epoch
		),
		agg AS (
			SELECT (floor(extract(epoch from ts) / $3) * $3)::bigint AS bucket_epoch,
				   COALESCE(SUM(spend), 0) AS spend
			FROM request_logs
			WHERE ts >= $1 AND ts < $2
			GROUP BY 1
		)
		SELECT b.bucket_epoch, COALESCE(a.spend, 0)
		FROM buckets b LEFT JOIN agg a USING (bucket_epoch)
		ORDER BY b.bucket_epoch`, start, end, stepSec)
	if err != nil {
		return CostSummary{}, err
	}
	defer tsrows.Close()
	for tsrows.Next() {
		var p CostTimePoint
		if err := tsrows.Scan(&p.T, &p.Spend); err != nil {
			return CostSummary{}, err
		}
		out.TimeSeries = append(out.TimeSeries, p)
	}
	return out, tsrows.Err()
}

// ---- analytics: summary, heatmap, histogram, TPS series -------------------

// SummaryRow is the windowed KPI rollup computed from request_logs.
type SummaryRow struct {
	TokensIn     int64
	TokensOut    int64
	Requests     int64
	Errors       int64
	AvgTTFTMs    float64 // filtered average, 0 when no data
	Spend        float64
	ToolCalls    int64
	LatencySumMs float64 // SUM(duration_ms) for TPS computation
	TTFTSumMs    float64 // SUM(ttft_ms) FILTER (WHERE ttft_ms > 0) for TPS
}

// ListSummary returns windowed KPI rollups from request_logs for [start, end].
func (s *Store) ListSummary(ctx context.Context, start, end time.Time) (SummaryRow, error) {
	if !s.Enabled() {
		return SummaryRow{}, ErrUnavailable
	}
	var r SummaryRow
	err := s.pool.QueryRow(ctx, `
		SELECT
			COALESCE(SUM(tokens_in),  0)::bigint,
			COALESCE(SUM(tokens_out), 0)::bigint,
			COUNT(*)::bigint,
			COUNT(*) FILTER (WHERE status = 'error')::bigint,
			COALESCE(AVG(ttft_ms) FILTER (WHERE ttft_ms > 0), 0.0),
			COALESCE(SUM(spend), 0.0),
			COALESCE(SUM(tool_call_count), 0)::bigint,
			COALESCE(SUM(duration_ms), 0.0),
			COALESCE(SUM(ttft_ms) FILTER (WHERE ttft_ms > 0), 0.0)
		FROM request_logs
		WHERE ts >= $1 AND ts < $2`, start, end).Scan(
		&r.TokensIn, &r.TokensOut, &r.Requests, &r.Errors,
		&r.AvgTTFTMs, &r.Spend, &r.ToolCalls,
		&r.LatencySumMs, &r.TTFTSumMs,
	)
	return r, err
}

// ListHeatmap returns a 7×24 grid (day-of-week × hour, UTC) of request counts
// over [start, end]. Day 0 = Monday, day 6 = Sunday (matching the frontend).
func (s *Store) ListHeatmap(ctx context.Context, start, end time.Time) ([7][24]float64, error) {
	var grid [7][24]float64
	if !s.Enabled() {
		return grid, ErrUnavailable
	}
	rows, err := s.pool.Query(ctx, `
		SELECT
			((EXTRACT(DOW FROM ts)::int + 6) % 7) AS day,
			EXTRACT(HOUR FROM ts)::int             AS hour,
			COUNT(*)::float8                       AS cnt
		FROM request_logs
		WHERE ts >= $1 AND ts < $2
		GROUP BY day, hour`, start, end)
	if err != nil {
		return grid, err
	}
	defer rows.Close()
	for rows.Next() {
		var day, hour int
		var cnt float64
		if err := rows.Scan(&day, &hour, &cnt); err != nil {
			return grid, err
		}
		if day >= 0 && day < 7 && hour >= 0 && hour < 24 {
			grid[day][hour] = cnt
		}
	}
	return grid, rows.Err()
}

// TTFTBucket is one bar of the TTFT histogram (Lo/Hi in seconds; Hi nil = +Inf).
type TTFTBucket struct {
	Lo    float64
	Hi    *float64
	Count int64
}

// ListTTFTHistogram returns a TTFT distribution histogram from request_logs.
// Only rows with ttft_ms > 0 are counted. Fixed boundaries (ms):
// 0, 50, 100, 250, 500, 1000, 2500, 5000, 10000, +Inf.
// Returned Lo/Hi are in seconds to match the Prometheus histogram wire format.
func (s *Store) ListTTFTHistogram(ctx context.Context, start, end time.Time) ([]TTFTBucket, error) {
	if !s.Enabled() {
		return nil, ErrUnavailable
	}
	rows, err := s.pool.Query(ctx, `
		SELECT b.lo_ms, b.hi_ms, COUNT(r.id) AS cnt
		FROM (VALUES
			(0::float8,      50::float8),
			(50::float8,    100::float8),
			(100::float8,   250::float8),
			(250::float8,   500::float8),
			(500::float8,  1000::float8),
			(1000::float8, 2500::float8),
			(2500::float8, 5000::float8),
			(5000::float8, 10000::float8),
			(10000::float8, NULL::float8)
		) AS b(lo_ms, hi_ms)
		LEFT JOIN request_logs r ON (
			r.ttft_ms > 0
			AND r.ts >= $1 AND r.ts < $2
			AND r.ttft_ms >= b.lo_ms
			AND (b.hi_ms IS NULL OR r.ttft_ms < b.hi_ms)
		)
		GROUP BY b.lo_ms, b.hi_ms
		ORDER BY b.lo_ms`, start, end)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []TTFTBucket
	for rows.Next() {
		var loMs float64
		var hiMs *float64
		var cnt int64
		if err := rows.Scan(&loMs, &hiMs, &cnt); err != nil {
			return nil, err
		}
		lo := loMs / 1000.0
		var hi *float64
		if hiMs != nil {
			v := *hiMs / 1000.0
			hi = &v
		}
		out = append(out, TTFTBucket{Lo: lo, Hi: hi, Count: cnt})
	}
	return out, rows.Err()
}

// TPSBucketRow is a raw per-bucket row returned by ListTPSSeries.
// The caller (handleTPS) applies decodeRate to compute tokens/sec per bucket.
type TPSBucketRow struct {
	T         int64 // unix seconds (bucket start)
	TokensOut int64
	Requests  int64
	LatencyMs float64 // SUM(duration_ms) for this bucket
	TTFTMs    float64 // SUM(ttft_ms) FILTER (WHERE ttft_ms > 0) for this bucket
}

// ListTPSSeries returns per-bucket raw token/latency sums over [start, end)
// at stepSec resolution, with empty buckets filled to zero via generate_series.
func (s *Store) ListTPSSeries(ctx context.Context, start, end time.Time, stepSec int) ([]TPSBucketRow, error) {
	if !s.Enabled() {
		return nil, ErrUnavailable
	}
	if stepSec <= 0 {
		stepSec = 60
	}
	step := int64(stepSec)

	rows, err := s.pool.Query(ctx, `
		WITH params AS (
			SELECT $1::timestamptz AS t_start, $2::timestamptz AS t_end, $3::bigint AS step_sec
		),
		buckets AS (
			SELECT generate_series(
				(floor(extract(epoch from t_start) / step_sec) * step_sec)::bigint,
				(floor(extract(epoch from t_end)   / step_sec) * step_sec)::bigint,
				step_sec
			) AS bucket_epoch FROM params
		),
		agg AS (
			SELECT
				(floor(extract(epoch from ts) / $3) * $3)::bigint AS bucket_epoch,
				COALESCE(SUM(tokens_out), 0)::bigint              AS tokens_out,
				COUNT(*)::bigint                                   AS requests,
				COALESCE(SUM(duration_ms), 0.0)                   AS latency_sum_ms,
				COALESCE(SUM(ttft_ms) FILTER (WHERE ttft_ms > 0), 0.0) AS ttft_sum_ms
			FROM request_logs, params
			WHERE ts >= t_start AND ts < t_end
			GROUP BY 1
		)
		SELECT b.bucket_epoch,
		       COALESCE(a.tokens_out,     0),
		       COALESCE(a.requests,       0),
		       COALESCE(a.latency_sum_ms, 0),
		       COALESCE(a.ttft_sum_ms,    0)
		FROM buckets b LEFT JOIN agg a USING (bucket_epoch)
		ORDER BY b.bucket_epoch`,
		start, end, step)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []TPSBucketRow
	for rows.Next() {
		var r TPSBucketRow
		if err := rows.Scan(&r.T, &r.TokensOut, &r.Requests, &r.LatencyMs, &r.TTFTMs); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// OverviewBucketRow holds all per-bucket aggregates needed to draw the Overview
// KPI sparklines (one row per time bucket over [start, end)).
type OverviewBucketRow struct {
	T         int64   // unix seconds (bucket start)
	TokensIn  int64   // SUM(tokens_in)
	TokensOut int64   // SUM(tokens_out)
	Requests  int64   // COUNT(*)
	Errors    int64   // COUNT(*) FILTER (WHERE status = 'error')
	Spend     float64 // SUM(spend)
	ToolCalls int64   // SUM(tool_call_count)
	LatencyMs float64 // SUM(duration_ms)
	TTFTSumMs float64 // SUM(ttft_ms) FILTER (WHERE ttft_ms > 0)
	TTFTCount int64   // COUNT(*) FILTER (WHERE ttft_ms > 0)
}

// ListOverviewSeries returns zero-filled per-bucket aggregates over [start, end)
// for every Overview KPI (tokens, requests, errors, spend, tool calls, latency
// and TTFT sums). Empty buckets resolve to zeros so sparklines stay continuous.
func (s *Store) ListOverviewSeries(ctx context.Context, start, end time.Time, stepSec int) ([]OverviewBucketRow, error) {
	if !s.Enabled() {
		return nil, ErrUnavailable
	}
	if stepSec <= 0 {
		stepSec = 60
	}
	step := int64(stepSec)

	rows, err := s.pool.Query(ctx, `
		WITH params AS (
			SELECT $1::timestamptz AS t_start, $2::timestamptz AS t_end, $3::bigint AS step_sec
		),
		buckets AS (
			SELECT generate_series(
				(floor(extract(epoch from t_start) / step_sec) * step_sec)::bigint,
				(floor(extract(epoch from t_end)   / step_sec) * step_sec)::bigint,
				step_sec
			) AS bucket_epoch FROM params
		),
		agg AS (
			SELECT
				(floor(extract(epoch from ts) / $3) * $3)::bigint AS bucket_epoch,
				COALESCE(SUM(tokens_in),  0)::bigint              AS tokens_in,
				COALESCE(SUM(tokens_out), 0)::bigint              AS tokens_out,
				COUNT(*)::bigint                                  AS requests,
				COUNT(*) FILTER (WHERE status = 'error')::bigint  AS errors,
				COALESCE(SUM(spend), 0.0)                         AS spend,
				COALESCE(SUM(tool_call_count), 0)::bigint         AS tool_calls,
				COALESCE(SUM(duration_ms), 0.0)                   AS latency_sum_ms,
				COALESCE(SUM(ttft_ms) FILTER (WHERE ttft_ms > 0), 0.0) AS ttft_sum_ms,
				COUNT(*) FILTER (WHERE ttft_ms > 0)::bigint       AS ttft_count
			FROM request_logs, params
			WHERE ts >= t_start AND ts < t_end
			GROUP BY 1
		)
		SELECT b.bucket_epoch,
		       COALESCE(a.tokens_in,      0),
		       COALESCE(a.tokens_out,     0),
		       COALESCE(a.requests,       0),
		       COALESCE(a.errors,         0),
		       COALESCE(a.spend,          0),
		       COALESCE(a.tool_calls,     0),
		       COALESCE(a.latency_sum_ms, 0),
		       COALESCE(a.ttft_sum_ms,    0),
		       COALESCE(a.ttft_count,     0)
		FROM buckets b LEFT JOIN agg a USING (bucket_epoch)
		ORDER BY b.bucket_epoch`,
		start, end, step)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []OverviewBucketRow
	for rows.Next() {
		var r OverviewBucketRow
		if err := rows.Scan(&r.T, &r.TokensIn, &r.TokensOut, &r.Requests, &r.Errors,
			&r.Spend, &r.ToolCalls, &r.LatencyMs, &r.TTFTSumMs, &r.TTFTCount); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// ListRequestRuntimes returns per-request runtime data within [start, end) for cost calculation.
func (s *Store) ListRequestRuntimes(ctx context.Context, startUnixMs, endUnixMs int64) ([]costing.RuntimeRow, error) {
if !s.Enabled() {
return nil, ErrUnavailable
}

start := time.UnixMilli(startUnixMs)
end := time.UnixMilli(endUnixMs)

rows, err := s.pool.Query(ctx, `
SELECT model, ts, duration_ms, tokens_in, tokens_out
FROM request_logs
WHERE ts >= $1 AND ts < $2
ORDER BY ts
LIMIT 50000`, start, end)
if err != nil {
return nil, err
}
defer rows.Close()

var out []costing.RuntimeRow
for rows.Next() {
var r costing.RuntimeRow
if err := rows.Scan(&r.Model, &r.Ts, &r.DurationMs, &r.TokensIn, &r.TokensOut); err != nil {
return nil, err
}
out = append(out, r)
}
return out, rows.Err()
}
