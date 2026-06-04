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
// fields are decoded leniently.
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

	return db.RequestLog{
		ID:         s.RequestID,
		Ts:         startT,
		Client:     client,
		Model:      s.Model,
		CallType:   s.CallType,
		TokensIn:   toInt(s.PromptTokens),
		TokensOut:  toInt(s.CompletionTokens),
		TTFTMs:     0, // spend logs do not expose TTFT
		Tools:      0,
		Status:     normaliseStatus(s.Status),
		Spend:      s.Spend,
		DurationMs: durationMs,
	}, true
}

// ToRequestLogWithEnrichment maps a SpendLog to db.RequestLog and enriches it
// with VRAM data via the provided enricher. It calculates context_length from
// prompt_tokens + completion_tokens. Returns ok=false when the record lacks a
// usable id. On VRAM detection failure the enricher fields are set to zero
// values (graceful degradation).
func ToRequestLogWithEnrichment(s SpendLog, enricher *VRAMEnricher) (db.RequestLog, bool) {
	if strings.TrimSpace(s.RequestID) == "" {
		return db.RequestLog{}, false
	}

	var vramGB float64
	var vramSource string
	if enricher != nil {
		vram, err := enricher.DetectVRAM()
		if err == nil && vram > 0 {
			vramGB = vram
			vramSource = "native"
		}
	}

	contextLength := int(toInt(s.PromptTokens)) + int(toInt(s.CompletionTokens))

	startT := parseTime(s.StartTime)
	endT := parseTime(s.EndTime)
	durationMs := 0.0
	if !startT.IsZero() && !endT.IsZero() && endT.After(startT) {
		durationMs = float64(endT.Sub(startT).Milliseconds())
	}

	client := firstNonEmpty(s.EndUser, s.User, s.APIKey)

	return db.RequestLog{
		ID:            s.RequestID,
		Ts:            startT,
		Client:        client,
		Model:         s.Model,
		CallType:      s.CallType,
		TokensIn:      toInt(s.PromptTokens),
		TokensOut:     toInt(s.CompletionTokens),
		TTFTMs:        0, // spend logs do not expose TTFT
		Tools:         0,
		Status:        normaliseStatus(s.Status),
		Spend:         s.Spend,
		DurationMs:    durationMs,
		VRAMGB:        vramGB,
		ContextLength: contextLength,
		VRAMSource:    vramSource,
	}, true
}

// StartPoller launches a background goroutine that periodically fetches new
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

	enricher := NewVRAMEnricher()

	out := make([]db.RequestLog, 0, len(logs))
	for _, l := range logs {
		if rl, ok := ToRequestLogWithEnrichment(l, enricher); ok {
			out = append(out, rl)
		}
	}
	if len(out) == 0 {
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
