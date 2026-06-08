package api

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"time"

	"github.com/substrate-observe/backend/internal/db"
)

// toolAnalyticsResponse matches the frontend contract from the design doc.
type toolAnalyticsResponse struct {
	From      time.Time                    `json:"from"`
	To        time.Time                    `json:"to"`
	DataSource string                       `json:"data_source"` // "captured" | "estimated" | "unavailable"
	Tools     []db.ToolAnalyticsEntry      `json:"tools"`
	Totals    toolTotals                   `json:"totals"`
}

type toolTotals struct {
	CallCount int         `json:"call_count"`
	AvgLatency float64    `json:"avg_latency_ms"`
	TotalTokens int64     `json:"total_tokens_used"`
	ErrorRate  float64    `json:"error_rate"`
}

// handleGetTools is the GET /api/tools endpoint. Returns aggregated tool usage analytics.
func (h *Handler) handleGetTools(w http.ResponseWriter, r *http.Request) {
	if !h.store.Enabled() {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"data_source": "unavailable",
			"error":       "database unavailable",
		})
		return
	}

	fromStr := r.URL.Query().Get("from")
	toStr := r.URL.Query().Get("to")
	if fromStr == "" || toStr == "" {
		writeErr(w, http.StatusBadRequest, "missing required query params: from, to")
		return
	}

	from, err := time.Parse(time.RFC3339, fromStr)
	if err != nil {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("invalid 'from' timestamp: %v", err))
		return
	}

	to, err := time.Parse(time.RFC3339, toStr)
	if err != nil {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("invalid 'to' timestamp: %v", err))
		return
	}

	modelFilter := r.URL.Query().Get("model")

	entries, err := 	h.store.ListToolAnalytics(r.Context(), from, to, modelFilter)
	if err != nil {
			writeErr(w, http.StatusInternalServerError, fmt.Sprintf("failed to fetch tool analytics: %v", err))
		return
	}

	// Attach a real per-tool call-count sparkline series (bucketed across the
	// window). Best-effort: a trend failure must not fail the whole endpoint, so
	// on error the entries simply carry no trend and the UI renders a flat line.
	const trendBuckets = 14
	if trends, terr := h.store.ListToolTrends(r.Context(), from, to, trendBuckets); terr == nil {
		for i := range entries {
			if series, ok := trends[entries[i].Name]; ok {
				entries[i].Trend = series
			} else {
				entries[i].Trend = make([]int, trendBuckets)
			}
		}
	}

	totals := computeToolTotals(entries)

	resp := toolAnalyticsResponse{
		From:       from,
		To:         to,
		DataSource: "captured", // data comes directly from request_logs JSONB
		Tools:      entries,
		Totals:     totals,
	}

	writeJSON(w, http.StatusOK, resp)
}

func computeToolTotals(entries []db.ToolAnalyticsEntry) toolTotals {
	var t toolTotals
	var totalErrors int
	for _, e := range entries {
		t.CallCount += e.CallCount
		t.TotalTokens += e.TotalTokensUsed
		totalErrors += e.Errors
		t.AvgLatency += e.AvgLatencyMs * float64(e.CallCount)
	}
	if t.CallCount > 0 {
		t.AvgLatency /= float64(t.CallCount)
		t.ErrorRate = float64(totalErrors) / float64(t.CallCount)
	}
	return t
}

// toolEventRequest matches the webhook contract from the design doc.
type toolEventRequest struct {
	RequestID string                        `json:"request_id"`
	Model     string                        `json:"model"`
	Timestamp string                      `json:"timestamp"`
	ToolCalls []map[string]interface{}    `json:"tool_calls"`
}

// handlePostToolEvents is the POST /api/litellm/callback/tool-events webhook handler.
// Accepts tool call data from LiteLLM custom callbacks or agent instrumentation.
func (h *Handler) handlePostToolEvents(w http.ResponseWriter, r *http.Request) {
	if !h.store.Enabled() {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}

	var evt toolEventRequest
	if err := json.NewDecoder(r.Body).Decode(&evt); err != nil {
			writeErr(w, http.StatusBadRequest, fmt.Sprintf("invalid JSON: %v", err))
		return
	}

	log.Printf("tool-events webhook: request_id=%q model=%q tool_calls=%d",
		evt.RequestID, evt.Model, len(evt.ToolCalls))

	if evt.RequestID == "" || len(evt.ToolCalls) == 0 {
		writeErr(w, http.StatusBadRequest, "missing request_id or tool_calls")
		return
	}

	ts, err := time.Parse(time.RFC3339, evt.Timestamp)
	if err != nil {
		ts = time.Now() // fallback to now if timestamp is invalid
	}

	err = 	h.store.UpsertToolData(r.Context(), evt.RequestID, evt.Model, ts, evt.ToolCalls)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, fmt.Sprintf("failed to upsert tool data: %v", err))
		return
	}

	w.WriteHeader(http.StatusNoContent)
}
