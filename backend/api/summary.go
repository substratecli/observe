package api

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// summaryResponse is the KPI rollup returned by GET /api/summary.
type summaryResponse struct {
	TokensIn    float64 `json:"tokensIn"`
	TokensOut   float64 `json:"tokensOut"`
	TokensTotal float64 `json:"tokensTotal"`
	Requests    float64 `json:"requests"`
	ErrRate     float64 `json:"errRate"`             // fraction 0..1 (failed / total)
	TTFT        float64 `json:"ttft"`                // mean time-to-first-token, seconds
	Spend       float64 `json:"spend"`               // USD
	TPS         float64 `json:"tps"`                 // output tokens per second over the selected window
	ToolCalls   *int64  `json:"toolCalls,omitempty"` // nil when Prometheus-only path
}

// handleSummary computes KPI rollups over the [start,end] window.
// When the PostgreSQL store is available it queries request_logs directly,
// which gives accurate per-request totals and the tool_call_count field.
// When the store is unavailable it falls back to Prometheus instant queries.
func (h *Handler) handleSummary(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	start, end := q.Get("start"), q.Get("end")
	if start == "" || end == "" {
		writeErr(w, http.StatusBadRequest, "start and end (unix seconds) are required")
		return
	}
	startF, err1 := strconv.ParseFloat(start, 64)
	endF, err2 := strconv.ParseFloat(end, 64)
	if err1 != nil || err2 != nil || endF <= startF {
		writeErr(w, http.StatusBadRequest, "start/end must be unix seconds with end > start")
		return
	}

	// Optional source override. The Live Stream screen requests
	// ?source=prometheus so its headline throughput / TTFT / requests reflect
	// near-real-time scrapes (~5s) instead of the lagging spend-logs poller.
	// Any other value (or empty) keeps the default PostgreSQL-preferred path.
	source := strings.ToLower(strings.TrimSpace(q.Get("source")))

	// ---- PostgreSQL path (preferred unless source=prometheus) ----------------
	if source != "prometheus" && h.store != nil && h.store.Enabled() {
		startT := time.Unix(int64(startF), 0).UTC()
		endT := time.Unix(int64(endF), 0).UTC()
		row, err := h.store.ListSummary(r.Context(), startT, endT)
		if err == nil {
			errRate := 0.0
			if row.Requests > 0 {
				errRate = float64(row.Errors) / float64(row.Requests)
			}
			tps := decodeRate(float64(row.TokensOut), float64(row.Requests),
				row.LatencySumMs/1000.0, row.TTFTSumMs/1000.0)
			tc := row.ToolCalls
			writeJSON(w, http.StatusOK, summaryResponse{
				TokensIn:    float64(row.TokensIn),
				TokensOut:   float64(row.TokensOut),
				TokensTotal: float64(row.TokensIn + row.TokensOut),
				Requests:    float64(row.Requests),
				ErrRate:     errRate,
				TTFT:        row.AvgTTFTMs / 1000.0,
				Spend:       row.Spend,
				TPS:         tps,
				ToolCalls:   &tc,
			})
			return
		}
		// Fall through to Prometheus on DB error.
	}

	// ---- Prometheus fallback -------------------------------------------------
	win := strconv.FormatInt(int64(endF-startF), 10) + "s"
	ctx := r.Context()

	scalar := func(query string) float64 {
		v, err := h.prom.instantScalar(ctx, query, end)
		if err != nil {
			return 0
		}
		return v
	}

	tokensIn := scalar(fmt.Sprintf("sum(increase(%s[%s]))", metricMap["input_tokens"].prom, win))
	tokensOut := scalar(fmt.Sprintf("sum(increase(%s[%s]))", metricMap["output_tokens"].prom, win))
	requests := scalar(fmt.Sprintf("sum(increase(%s[%s]))", metricMap["total_requests"].prom, win))
	failed := scalar(fmt.Sprintf("sum(increase(%s[%s]))", metricMap["failed_requests"].prom, win))
	spend := scalar(fmt.Sprintf("sum(increase(%s[%s]))", metricMap["spend"].prom, win))

	ttftBase := metricMap["ttft"].prom
	ttft := scalar(fmt.Sprintf(
		"sum(increase(%s_sum[%s])) / clamp_min(sum(increase(%s_count[%s])), 1)",
		ttftBase, win, ttftBase, win))

	errRate := 0.0
	if requests > 0 {
		errRate = failed / requests
	}

	tps := decodeTPS(scalar, win, tokensOut)

	writeJSON(w, http.StatusOK, summaryResponse{
		TokensIn:    tokensIn,
		TokensOut:   tokensOut,
		TokensTotal: tokensIn + tokensOut,
		Requests:    requests,
		ErrRate:     errRate,
		TTFT:        ttft,
		Spend:       spend,
		TPS:         tps,
		// ToolCalls omitted (nil) on Prometheus path — no per-request data
	})
}
