package api

import (
	"fmt"
	"net/http"
	"strconv"
)

// summaryResponse is the KPI rollup returned by GET /api/summary.
type summaryResponse struct {
	TokensIn    float64 `json:"tokensIn"`
	TokensOut   float64 `json:"tokensOut"`
	TokensTotal float64 `json:"tokensTotal"`
	Requests    float64 `json:"requests"`
	ErrRate     float64 `json:"errRate"` // fraction 0..1 (failed / total)
	TTFT        float64 `json:"ttft"`    // mean time-to-first-token, seconds
	Spend       float64 `json:"spend"`   // USD
	TPS         float64 `json:"tps"`     // output tokens per second over the selected window
}

// handleSummary computes KPI rollups over the [start,end] window.
//
// Approximation notes:
//   - Counter totals use increase(metric[<window>s]) evaluated at `end`. This is a
//     single instant query rather than integrating the range, which is the standard
//     pragmatic way to get a windowed total and is accurate to Prometheus extrapolation.
//   - errRate = failed / total (0 when there is no traffic).
//   - TTFT is the mean over the window: increase(sum) / increase(count).
//   - TPS (decode speed) = output tokens / time spent decoding, where decode
//     time = total request latency − time-to-first-token. This isolates the
//     token-generation phase (excluding prompt processing + queueing) so the
//     figure matches the model server's reported decode rate (e.g. LM Studio's
//     `tg` n_decoded/eval_time, typically 80–100 t/s).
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
	win := strconv.FormatInt(int64(endF-startF), 10) + "s"
	ctx := r.Context()

	// scalar evaluates a single instant query, treating errors as 0 (pragmatic:
	// a missing series simply means no data for that KPI in the window).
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

	// Decode speed (tokens/sec): output tokens divided by the time the model
	// actually spent generating them. We approximate decode time as
	// (total request latency − time-to-first-token): total latency includes
	// prompt processing + queueing, and TTFT captures everything up to the first
	// generated token, so the difference isolates the decode phase. This matches
	// the model server's reported decode rate (LM Studio `tg`, ~80–100 t/s).
	// Falls back to total latency when TTFT is unavailable, and to 0 with no data.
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
	})
}
