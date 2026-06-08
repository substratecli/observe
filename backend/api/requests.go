package api

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/substrate-observe/backend/internal/db"
)

// requestRow is one Job History row. ttft and duration are milliseconds; ts is
// unix seconds; tps is the per-request decode rate.
type requestRow struct {
	ID         string  `json:"id"`
	Ts         int64   `json:"ts"` // unix seconds
	Client     string  `json:"client"`
	Model      string  `json:"model"`
	Type       string  `json:"type"`
	TokensIn   int64   `json:"tokensIn"`
	TokensOut  int64   `json:"tokensOut"`
	TPS        float64 `json:"tps"`
	TTFT       float64 `json:"ttft"` // ms
	Tools      int     `json:"tools"`
	Status     string  `json:"status"` // ok | error | timeout
	Spend      float64 `json:"spend"`
	DurationMs float64 `json:"durationMs"`
}

type requestsResponse struct {
	Requests []requestRow `json:"requests"`
	Total    int          `json:"total"`
}

// handleRequests serves paginated, filtered request-log rows from PostgreSQL
// (populated by the LiteLLM /spend/logs poller). Returns 503 when the store is
// disabled so the frontend can fall back to its mock dataset.
func (h *Handler) handleRequests(w http.ResponseWriter, r *http.Request) {
	if h.store == nil || !h.store.Enabled() {
		writeErr(w, http.StatusServiceUnavailable, "request log store is not configured")
		return
	}
	q := r.URL.Query()

	filter := db.RequestLogFilter{
		Status: normaliseStatus(q.Get("status")),
		Model:  q.Get("model"),
		Q:      q.Get("q"),
	}
	if v := q.Get("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			if n > 500 {
				n = 500
			}
			filter.Limit = n
		}
	}
	if v := q.Get("offset"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n >= 0 {
			filter.Offset = n
		}
	}
	if v := q.Get("start"); v != "" {
		if f, err := strconv.ParseFloat(v, 64); err == nil {
			t := time.Unix(int64(f), 0).UTC()
			filter.Start = &t
		}
	}
	if v := q.Get("end"); v != "" {
		if f, err := strconv.ParseFloat(v, 64); err == nil {
			t := time.Unix(int64(f), 0).UTC()
			filter.End = &t
		}
	}

	logs, total, err := h.store.ListRequestLogs(r.Context(), filter)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "failed to read request logs: "+err.Error())
		return
	}

	rows := make([]requestRow, 0, len(logs))
	for _, l := range logs {
		rows = append(rows, requestRow{
			ID:         l.ID,
			Ts:         l.Ts.Unix(),
			Client:     l.Client,
			Model:      l.Model,
			Type:       l.CallType,
			TokensIn:   l.TokensIn,
			TokensOut:  l.TokensOut,
			TPS:        perRequestTPS(l),
			TTFT:       l.TTFTMs,
			Tools:      l.ToolCallCount,
			Status:     l.Status,
			Spend:      l.Spend,
			DurationMs: l.DurationMs,
		})
	}

	writeJSON(w, http.StatusOK, requestsResponse{Requests: rows, Total: total})
}

// perRequestTPS derives the decode rate for one request: output tokens divided
// by decode time (duration − ttft). Falls back to total duration, then 0.
func perRequestTPS(l db.RequestLog) float64 {
	if l.TokensOut <= 0 {
		return 0
	}
	decodeMs := l.DurationMs - l.TTFTMs
	switch {
	case decodeMs > 1:
		return float64(l.TokensOut) / (decodeMs / 1000.0)
	case l.DurationMs > 1:
		return float64(l.TokensOut) / (l.DurationMs / 1000.0)
	default:
		return 0
	}
}

// normaliseStatus constrains the status filter to the known set; anything else
// (including empty) means "no status filter".
func normaliseStatus(s string) string {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "ok", "error", "timeout":
		return strings.ToLower(s)
	default:
		return ""
	}
}
