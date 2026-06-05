// Package litellm polls a LiteLLM proxy's /spend/logs endpoint and persists each
// request into our PostgreSQL request_logs table, so the Job History screen is
// served from our own store rather than hitting LiteLLM on every page load.
package litellm

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/substrate-observe/backend/internal/db"
)

// Client talks to a LiteLLM proxy's management API.
type Client struct {
	baseURL string
	apiKey  string
	http    *http.Client
}

// ModelInfo represents a model from LiteLLM's /v1/models endpoint.
type ModelInfo struct {
	ID      string `json:"id"`
	Object  string `json:"object"`
	Created int64  `json:"created"`
	OwnedBy string `json:"owned_by"`
}

// ListModels fetches registered models from the LiteLLM proxy's /v1/models endpoint.
func (c *Client) ListModels(ctx context.Context) ([]string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/v1/models", nil)
	if err != nil {
		return nil, err
	}
	if c.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.apiKey)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	var listResp struct{ Data []ModelInfo `json:"data"` }
	if err := json.NewDecoder(resp.Body).Decode(&listResp); err != nil {
		return nil, fmt.Errorf("decode models: %w", err)
	}

	seen := map[string]bool{}
	var ids []string
	for _, m := range listResp.Data {
		id := strings.TrimSpace(m.ID)
		if id != "" && !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	return ids, nil
}

// NewClient builds a LiteLLM client. apiKey (the proxy master key) may be empty
// if the proxy does not require auth.
func NewClient(baseURL, apiKey string) *Client {
	return &Client{
		baseURL: strings.TrimRight(baseURL, "/"),
		apiKey:  apiKey,
		http:    &http.Client{Timeout: 30 * time.Second},
	}
}

// SpendLog is the subset of a LiteLLM /spend/logs record we care about. LiteLLM
// returns timestamps as strings and is loose about numeric types, so several
// fields are decoded leniently. tool_extra captures any additional fields returned
// by LiteLLM (e.g., tool_calls for OpenAI-format responses) that we can extract.
type SpendLog struct {
	RequestID        string      `json:"request_id"`
	CallType         string      `json:"call_type"`
	APIKey           string      `json:"api_key"`
	Spend            float64     `json:"spend"`
	TotalTokens      json.Number `json:"total_tokens"`
	PromptTokens     json.Number `json:"prompt_tokens"`
	CompletionTokens json.Number `json:"completion_tokens"`
	StartTime        string      `json:"startTime"`
	EndTime          string      `json:"endTime"`
	Model            string      `json:"model"`
	User             string      `json:"user"`
	EndUser          string      `json:"end_user"`
	Status           string      `json:"status"`
	// tool_calls captures OpenAI-format tool call arrays from LiteLLM responses.
	ToolCalls json.RawMessage `json:"tool_calls,omitempty"`
}

// FetchSpendLogs returns spend logs in [start,end]. LiteLLM expects YYYY-MM-DD
// date bounds (inclusive).
func (c *Client) FetchSpendLogs(ctx context.Context, start, end time.Time) ([]SpendLog, error) {
	params := url.Values{}
	params.Set("start_date", start.UTC().Format("2006-01-02"))
	params.Set("end_date", end.UTC().Format("2006-01-02"))

	u := c.baseURL + "/spend/logs?" + params.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	if c.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.apiKey)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("litellm /spend/logs returned status %d", resp.StatusCode)
	}
	var logs []SpendLog
	if err := json.Unmarshal(body, &logs); err != nil {
		return nil, fmt.Errorf("decode spend logs: %w", err)
	}
	return logs, nil
}

// ToRequestLog maps a LiteLLM SpendLog onto our db.RequestLog. Returns ok=false
// when the record lacks a usable id (we key on request_id for idempotency).
// When tool call data is present in SpendLog.ToolCalls, it extracts metadata and
// serializes to JSONB for the tools column.
func ToRequestLog(s SpendLog) (db.RequestLog, bool) {
	if strings.TrimSpace(s.RequestID) == "" {
		return db.RequestLog{}, false
	}
	startT := parseTime(s.StartTime)
	endT := parseTime(s.EndTime)
	durationMs := 0.0
	if !startT.IsZero() && !endT.IsZero() && endT.After(startT) {
		durationMs = float64(endT.Sub(startT).Milliseconds())
	}

	client := firstNonEmpty(s.EndUser, s.User, s.APIKey)

	// Extract tool call metadata from LiteLLM tool_calls field.
	var toolsJSON json.RawMessage
	var toolCallCount int
	if len(s.ToolCalls) > 0 {
		toolCallCount, toolsJSON = extractToolMetadata(s.ToolCalls)
	}

	return db.RequestLog{
		ID:          s.RequestID,
		Ts:          startT,
		Client:      client,
		Model:       s.Model,
		CallType:    s.CallType,
		TokensIn:    toInt(s.PromptTokens),
		TokensOut:   toInt(s.CompletionTokens),
		TTFTMs:      0, // spend logs do not expose TTFT
		Tools:       toolsJSON,
		ToolCallCount: toolCallCount,
		Status:      normaliseStatus(s.Status),
		Spend:       s.Spend,
		DurationMs:  durationMs,
	}, true
}

// extractToolMetadata parses a LiteLLM tool_calls JSON array and produces an
// aggregated JSONB payload compatible with the design-doc schema. Returns the
// total call count and the serialized JSONB value (empty "[]" when input is nil).
func extractToolMetadata(raw json.RawMessage) (int, json.RawMessage) {
	if len(raw) == 0 || raw[0] != '[' {
		return 0, []byte("[]")
	}

	type callMeta struct {
		Name         string      `json:"name"`
		InputTok     json.Number `json:"input_tokens,omitempty"`
		OutputTok    json.Number `json:"output_tokens,omitempty"`
		DurationMs   json.Number `json:"duration_ms,omitempty"`
		Success      bool        `json:"success"`
		ErrorMessage string      `json:"error_message,omitempty"`
	}

	var rawCalls []callMeta
	if err := json.Unmarshal(raw, &rawCalls); err != nil {
		// Fallback: treat as generic JSON array of maps (lenient extraction)
		return extractToolMetadataLenient(raw)
	}

	type agg struct {
		name     string
		calls    int
		inputTok int64
		outputTok int64
		minDur   float64
		maxDur   float64
		sumDur   float64
		errors   int
	}

	m := make(map[string]*agg)
	var totalCalls int

	for _, c := range rawCalls {
		name := sanitizeToolName(c.Name)
		if name == "" {
			continue
		}
		totalCalls++

		a, ok := m[name]
		if !ok {
			a = &agg{name: name, minDur: 1e9, maxDur: -1}
			m[name] = a
		}
		a.calls++

		inputTok := toInt(c.InputTok)
		outputTok := toInt(c.OutputTok)
		a.inputTok += inputTok
		a.outputTok += outputTok

		durMs := 0.0
		if c.DurationMs != "" {
			durMs = float64(toInt(c.DurationMs))
		}
		if durMs < a.minDur {
			a.minDur = durMs
		}
		if durMs > a.maxDur {
			a.maxDur = durMs
		}
		a.sumDur += durMs

		if !c.Success || len(c.ErrorMessage) > 0 {
			a.errors++
		}
	}

	type toolEntry struct {
		Name         string   `json:"name"`
		CallCount    int      `json:"call_count"`
		AvgInputTok  int64    `json:"avg_input_tok"`
		AvgOutputTok int64    `json:"avg_output_tok"`
		AvgLatencyMs float64  `json:"avg_latency_ms"`
		MinLatencyMs float64  `json:"min_latency_ms"`
		MaxLatencyMs float64  `json:"max_latency_ms"`
		Errors       int      `json:"errors"`
	}

	if len(m) == 0 {
		return totalCalls, []byte("[]")
	}

	entries := make([]toolEntry, 0, len(m))
	for _, a := range m {
		e := toolEntry{
			Name:         a.name,
			CallCount:    a.calls,
			AvgInputTok:  a.inputTok / int64(a.calls),
			AvgOutputTok: a.outputTok / int64(a.calls),
			AvgLatencyMs: math.Round(a.sumDur/float64(a.calls)*100) / 100,
			MinLatencyMs: a.minDur,
			MaxLatencyMs: a.maxDur,
			Errors:       a.errors,
		}
		entries = append(entries, e)
	}

	data, err := json.Marshal(entries)
	if err != nil {
		return totalCalls, []byte("[]")
	}
	return totalCalls, data
}

// extractToolMetadataLenient handles tool_calls JSON that doesn't match the typed struct.
func extractToolMetadataLenient(raw json.RawMessage) (int, json.RawMessage) {
	var arr []map[string]interface{}
	if err := json.Unmarshal(raw, &arr); err != nil {
		return 0, []byte("[]")
	}

	type agg struct {
		name     string
		calls    int
		inputTok int64
		outputTok int64
		minDur   float64
		maxDur   float64
		sumDur   float64
		errors   int
	}

	m := make(map[string]*agg)
	var totalCalls int

	for _, item := range arr {
		name, _ := item["name"].(string)
		if name == "" {
			continue
		}
		totalCalls++

		a, ok := m[name]
		if !ok {
			a = &agg{name: name, minDur: 1e9, maxDur: -1}
			m[name] = a
		}
		a.calls++

		if t, ok := item["input_tokens"].(float64); ok {
			a.inputTok += int64(t)
		}
		if t, ok := item["output_tokens"].(float64); ok {
			a.outputTok += int64(t)
		}

		durMs := 0.0
		if d, ok := item["duration_ms"].(float64); ok {
			durMs = d
		}
		if durMs < a.minDur {
			a.minDur = durMs
		}
		if durMs > a.maxDur {
			a.maxDur = durMs
		}
		a.sumDur += durMs

		if status, ok := item["status"].(string); ok && (status == "error" || status == "failed") {
			a.errors++
		}
	}

	type toolEntry struct {
		Name         string   `json:"name"`
		CallCount    int      `json:"call_count"`
		AvgInputTok  int64    `json:"avg_input_tok"`
		AvgOutputTok int64    `json:"avg_output_tok"`
		AvgLatencyMs float64  `json:"avg_latency_ms"`
		MinLatencyMs float64  `json:"min_latency_ms"`
		MaxLatencyMs float64  `json:"max_latency_ms"`
		Errors       int      `json:"errors"`
	}

	if len(m) == 0 {
		return totalCalls, []byte("[]")
	}

	entries := make([]toolEntry, 0, len(m))
	for _, a := range m {
		e := toolEntry{
			Name:         a.name,
			CallCount:    a.calls,
			AvgInputTok:  a.inputTok / int64(a.calls),
			AvgOutputTok: a.outputTok / int64(a.calls),
			AvgLatencyMs: math.Round(a.sumDur/float64(a.calls)*100) / 100,
			MinLatencyMs: a.minDur,
			MaxLatencyMs: a.maxDur,
			Errors:       a.errors,
		}
		entries = append(entries, e)
	}

	data, err := json.Marshal(entries)
	if err != nil {
		return totalCalls, []byte("[]")
	}
	return totalCalls, data
}

// sanitizeToolName ensures the tool name is safe for JSON keys and DB storage.
func sanitizeToolName(name string) string {
	name = strings.TrimSpace(name)
	// Strip any leading @ or namespace prefix (e.g., "@langchain/..." → "langchain/...")
	for len(name) > 0 && name[0] == '@' {
		if i := strings.IndexByte(name, '/'); i >= 1 {
			name = name[i+1:] // skip the @ and keep namespace
		} else {
			name = ""
		}
	}
	return name
}

// ---- helpers --------------------------------------------------------------
// spend logs and upserts them. It runs until ctx is cancelled. A nil/disabled
// store causes it to log and return without starting.
func StartPoller(ctx context.Context, c *Client, store *db.Store, interval time.Duration) {
	if store == nil || !store.Enabled() {
		log.Println("LiteLLM poller: store disabled; not starting")
		return
	}
	if interval <= 0 {
		interval = 30 * time.Second
	}
	go func() {
		log.Printf("LiteLLM poller: started (every %s) against %s", interval, c.baseURL)
		// Prime immediately, then on each tick.
		c.pollOnce(ctx, store)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				log.Println("LiteLLM poller: stopped")
				return
			case <-ticker.C:
				c.pollOnce(ctx, store)
			}
		}
	}()
}

func (c *Client) pollOnce(ctx context.Context, store *db.Store) {
	end := time.Now().UTC()
	start := end.Add(-24 * time.Hour)
	if latest, err := store.LatestRequestLogTs(ctx); err == nil && !latest.IsZero() {
		// Re-fetch from an hour before the latest stored row to capture
		// same-record updates, but never widen the default 24h window.
		if d := latest.Add(-1 * time.Hour); !d.Before(start) {
			start = d
		}
	}

	logs, err := c.FetchSpendLogs(ctx, start, end)
	if err != nil {
		log.Printf("LiteLLM poller: fetch failed: %v", err)
		return
	}
	log.Printf("LiteLLM poller: fetched %d spend logs (%s to %s)", len(logs), start.Format("2006-01-02"), end.Format("2006-01-02"))

	out := make([]db.RequestLog, 0, len(logs))
	for _, l := range logs {
		if rl, ok := ToRequestLog(l); ok {
			out = append(out, rl)
		} else {
			log.Printf("LiteLLM poller: skipped SpendLog request_id=%q model=%q startTime=%q", l.RequestID, l.Model, l.StartTime)
		}
	}
	if len(out) == 0 {
		log.Printf("LiteLLM poller: no valid logs to upsert (fetched %d)", len(logs))
		return
	}
	if err := store.UpsertRequestLogs(ctx, out); err != nil {
		log.Printf("LiteLLM poller: upsert failed: %v", err)
		return
	}
	log.Printf("LiteLLM poller: upserted %d request log(s)", len(out))
}

// ---- helpers --------------------------------------------------------------

func parseTime(s string) time.Time {
	s = strings.TrimSpace(s)
	if s == "" {
		return time.Time{}
	}
	layouts := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02T15:04:05.999999",
		"2006-01-02T15:04:05",
		"2006-01-02 15:04:05.999999",
		"2006-01-02 15:04:05",
	}
	for _, l := range layouts {
		if t, err := time.Parse(l, s); err == nil {
			return t.UTC()
		}
	}
	return time.Time{}
}

func toInt(n json.Number) int64 {
	if n == "" {
		return 0
	}
	if i, err := n.Int64(); err == nil {
		return i
	}
	if f, err := strconv.ParseFloat(n.String(), 64); err == nil {
		return int64(f)
	}
	return 0
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func normaliseStatus(s string) string {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "failure", "failed", "error":
		return "error"
	case "timeout":
		return "timeout"
	default:
		return "ok"
	}
}
