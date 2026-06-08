package api

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strconv"
	"time"
)

// maxPlausibleTPS caps decode-rate spikes. Local model servers top out well
// under this; larger values indicate Prometheus rate extrapolation artefacts (a
// near-zero denominator), which we clamp rather than display.
const maxPlausibleTPS = 5000.0

// decodeTPS computes the windowed decode rate using the supplied instant-scalar
// evaluator (counter totals over `win`).
func decodeTPS(scalar func(string) float64, win string, tokensOut float64) float64 {
	latencySecs := scalar(fmt.Sprintf("sum(increase(%s_sum[%s]))", metricMap["total_latency"].prom, win))
	ttftSecs := scalar(fmt.Sprintf("sum(increase(%s_sum[%s]))", metricMap["ttft"].prom, win))
	requests := scalar(fmt.Sprintf("sum(increase(%s[%s]))", metricMap["total_requests"].prom, win))
	return decodeRate(tokensOut, requests, latencySecs, ttftSecs)
}

// decodeRate isolates token-generation throughput (tokens/sec) to match the
// model server's reported decode rate (e.g. LM Studio `tg` = n_decoded/eval).
//
// TTFT covers prompt processing + the first generated token, so the decode
// window (total latency − TTFT) accounts for the *remaining* tokens — hence the
// numerator is (tokensOut − requests): one token per request is attributed to
// TTFT. Inputs may be windowed totals OR per-second rates; the ratio is
// dimensionally tokens/sec either way.
//
// Guards: use the decode denominator only when it is meaningfully positive;
// otherwise fall back to total latency (still a sane tokens/sec); otherwise 0.
// The result is clamped to [0, maxPlausibleTPS].
func decodeRate(tokensOut, requests, latencySecs, ttftSecs float64) float64 {
	decodeSecs := latencySecs - ttftSecs

	// Tokens generated after the first (the first is counted within TTFT).
	genTokens := tokensOut - requests
	if genTokens <= 0 {
		genTokens = tokensOut
	}

	var tps float64
	switch {
	case decodeSecs > 0.001:
		tps = genTokens / decodeSecs
	case latencySecs > 0:
		tps = tokensOut / latencySecs
	default:
		return 0
	}

	if math.IsNaN(tps) || math.IsInf(tps, 0) || tps < 0 {
		return 0
	}
	if tps > maxPlausibleTPS {
		return maxPlausibleTPS
	}
	return tps
}

// tpsResponse is the decode-rate time series returned by GET /api/tps. `avg` is
// the single windowed decode rate (identical to summary.tps) so the headline
// number and the chart are always derived from the same definition.
type tpsResponse struct {
	Avg    float64    `json:"avg"`
	Series []tpsPoint `json:"series"`
}

type tpsPoint struct {
	T   int64   `json:"t"`   // unix milliseconds (chart-friendly)
	TPS float64 `json:"tps"` // decode tokens/sec at this bucket
}

// handleTPS returns the decode tokens/sec over [start,end] at `step` resolution,
// plus the windowed average. The per-bucket series and the average use the same
// decode definition as /api/summary, eliminating the headline-vs-chart mismatch.
func (h *Handler) handleTPS(w http.ResponseWriter, r *http.Request) {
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
	step := q.Get("step")
	if step == "" {
		step = "60"
	}
	stepN, err := strconv.Atoi(step)
	if err != nil || stepN <= 0 {
		writeErr(w, http.StatusBadRequest, "step must be a positive integer number of seconds")
		return
	}

	// ---- PostgreSQL path (preferred) ----------------------------------------
	if h.store != nil && h.store.Enabled() {
		startT := time.Unix(int64(startF), 0).UTC()
		endT := time.Unix(int64(endF), 0).UTC()
		buckets, err := h.store.ListTPSSeries(r.Context(), startT, endT, stepN)
		if err == nil {
			points := make([]tpsPoint, 0, len(buckets))
			var totalOut, totalReqs int64
			var totalLatMs, totalTTFTMs float64
			for _, b := range buckets {
				tps := decodeRate(float64(b.TokensOut), float64(b.Requests), b.LatencyMs/1000.0, b.TTFTMs/1000.0)
				points = append(points, tpsPoint{T: b.T * 1000, TPS: tps})
				totalOut += b.TokensOut
				totalReqs += b.Requests
				totalLatMs += b.LatencyMs
				totalTTFTMs += b.TTFTMs
			}
			avg := decodeRate(float64(totalOut), float64(totalReqs), totalLatMs/1000.0, totalTTFTMs/1000.0)
			writeJSON(w, http.StatusOK, tpsResponse{Avg: avg, Series: points})
			return
		}
		// Fall through to Prometheus on DB error.
	}

	// ---- Prometheus fallback -------------------------------------------------
	// The rate window must span at least two scrapes (scrape_interval = 5s) so
	// rate() can compute; clamp it up to a sane floor otherwise.
	rateWin := stepN
	if rateWin < 30 {
		rateWin = 30
	}
	ctx := r.Context()

	latency := metricMap["total_latency"].prom
	ttft := metricMap["ttft"].prom
	out := metricMap["output_tokens"].prom
	reqs := metricMap["total_requests"].prom

	// Fetch the four component rates separately and combine them PER BUCKET in
	// Go using the same guarded decodeRate logic as the average. Doing the
	// division in Go (rather than a single clamp_min PromQL expression) avoids
	// manufacturing huge spikes when the denominator is briefly near zero.
	outRate := h.rangeMap(ctx, fmt.Sprintf("sum(rate(%s[%ds]))", out, rateWin), start, end, step)
	latRate := h.rangeMap(ctx, fmt.Sprintf("sum(rate(%s_sum[%ds]))", latency, rateWin), start, end, step)
	ttftRate := h.rangeMap(ctx, fmt.Sprintf("sum(rate(%s_sum[%ds]))", ttft, rateWin), start, end, step)
	reqRate := h.rangeMap(ctx, fmt.Sprintf("sum(rate(%s[%ds]))", reqs, rateWin), start, end, step)

	// Union of timestamps across the rate series, sorted ascending, so the chart
	// line stays continuous (idle buckets resolve to 0 tps).
	tsSet := map[int64]struct{}{}
	for _, m := range []map[int64]float64{outRate, latRate, ttftRate, reqRate} {
		for ts := range m {
			tsSet[ts] = struct{}{}
		}
	}
	tsList := make([]int64, 0, len(tsSet))
	for ts := range tsSet {
		tsList = append(tsList, ts)
	}
	sort.Slice(tsList, func(i, j int) bool { return tsList[i] < tsList[j] })

	points := make([]tpsPoint, 0, len(tsList))
	for _, ts := range tsList {
		tps := decodeRate(outRate[ts], reqRate[ts], latRate[ts], ttftRate[ts])
		points = append(points, tpsPoint{T: ts * 1000, TPS: tps})
	}

	// The headline average reuses the exact summary definition.
	win := strconv.FormatInt(int64(endF-startF), 10) + "s"
	scalar := func(query string) float64 {
		v, err := h.prom.instantScalar(ctx, query, end)
		if err != nil {
			return 0
		}
		return v
	}
	tokensOut := scalar(fmt.Sprintf("sum(increase(%s[%s]))", out, win))
	avg := decodeTPS(scalar, win, tokensOut)

	writeJSON(w, http.StatusOK, tpsResponse{Avg: avg, Series: points})
}

// rangeMap runs a range query and returns a timestamp(seconds)->value map for
// the first result series. Errors and missing data degrade to an empty map.
func (h *Handler) rangeMap(ctx context.Context, query, start, end, step string) map[int64]float64 {
	pr, err := h.prom.queryRangeParsed(ctx, query, start, end, step)
	if err != nil || len(pr.Data.Result) == 0 {
		return map[int64]float64{}
	}
	out := make(map[int64]float64, len(pr.Data.Result[0].Values))
	for _, pair := range pr.Data.Result[0].Values {
		if len(pair) != 2 {
			continue
		}
		tsF, ok := toFloat(pair[0])
		if !ok {
			continue
		}
		valS, ok := pair[1].(string)
		if !ok {
			continue
		}
		v, err := strconv.ParseFloat(valS, 64)
		if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
			continue
		}
		out[int64(tsF)] = v
	}
	return out
}

// toFloat coerces a Prometheus JSON value (number or numeric string) to float64.
func toFloat(v interface{}) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case string:
		f, err := strconv.ParseFloat(n, 64)
		return f, err == nil
	default:
		return 0, false
	}
}
