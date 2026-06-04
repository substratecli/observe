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

// migrationStatements ensures the three tables exist. Idempotent.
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
		id               TEXT PRIMARY KEY,
		ts               TIMESTAMPTZ NOT NULL,
		client           TEXT NOT NULL DEFAULT '',
		model            TEXT NOT NULL DEFAULT '',
		call_type        TEXT NOT NULL DEFAULT '',
		tokens_in        BIGINT NOT NULL DEFAULT 0,
		tokens_out       BIGINT NOT NULL DEFAULT 0,
		ttft_ms          DOUBLE PRECISION NOT NULL DEFAULT 0,
		tools            INTEGER NOT NULL DEFAULT 0,
		status           TEXT NOT NULL DEFAULT 'ok',
		spend            DOUBLE PRECISION NOT NULL DEFAULT 0,
		duration_ms      DOUBLE PRECISION NOT NULL DEFAULT 0,
		vram_gb          DOUBLE PRECISION NOT NULL DEFAULT 0,
		context_length   INTEGER NOT NULL DEFAULT 0,
		vram_source      TEXT NOT NULL DEFAULT ''
	)`,
	`CREATE INDEX IF NOT EXISTS idx_request_logs_ts ON request_logs (ts DESC)`,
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
// database rather than hitting LiteLLM on every page load. VRAM enrichment is
// optional — if no native GPU tool was found during poller execution, vram_gb
// will be 0 and vram_source empty.
type RequestLog struct {
	ID             string
	Ts             time.Time
	Client         string
	Model          string
	CallType       string
	TokensIn       int64
	TokensOut      int64
	TTFTMs         float64
	Tools          int
	Status         string
	Spend          float64
	DurationMs     float64
	VRAMGB         float64
	ContextLength  int
	VRAMSource     string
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
			(id, ts, client, model, call_type, tokens_in, tokens_out, ttft_ms, tools, status, spend, duration_ms, vram_gb, context_length, vram_source)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
		ON CONFLICT (id) DO UPDATE SET
			ts = EXCLUDED.ts, client = EXCLUDED.client, model = EXCLUDED.model,
			call_type = EXCLUDED.call_type, tokens_in = EXCLUDED.tokens_in,
			tokens_out = EXCLUDED.tokens_out, ttft_ms = EXCLUDED.ttft_ms,
			tools = EXCLUDED.tools, status = EXCLUDED.status,
			spend = EXCLUDED.spend, duration_ms = EXCLUDED.duration_ms,
			vram_gb = EXCLUDED.vram_gb, context_length = EXCLUDED.context_length,
			vram_source = EXCLUDED.vram_source`
	for _, l := range logs {
		batch.Queue(stmt, l.ID, l.Ts, l.Client, l.Model, l.CallType,
			l.TokensIn, l.TokensOut, l.TTFTMs, l.Tools, l.Status, l.Spend, l.DurationMs,
			l.VRAMGB, l.ContextLength, l.VRAMSource)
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
		       ttft_ms, tools, status, spend, duration_ms, vram_gb, context_length, vram_source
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
			&l.TokensIn, &l.TokensOut, &l.TTFTMs, &l.Tools, &l.Status, &l.Spend, &l.DurationMs,
			&l.VRAMGB, &l.ContextLength, &l.VRAMSource); err != nil {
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
