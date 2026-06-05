package api

import (
	"context"
	"fmt"
	"net/http"
	"sort"
	"strconv"
)

// modelRollup is one row of the per-model breakdown returned by
// GET /api/models/rollup. ttft is seconds; errRate is a 0..1 fraction.
type modelRollup struct {
	Model       string  `json:"model"`
	Requests    float64 `json:"requests"`
	TokensIn    float64 `json:"tokensIn"`
	TokensOut   float64 `json:"tokensOut"`
	TPS         float64 `json:"tps"`     // decode tokens/sec (same definition as summary)
	TTFT        float64 `json:"ttft"`    // mean time-to-first-token, seconds
	ErrRate     float64 `json:"errRate"` // failed / total, 0..1
	Spend       float64 `json:"spend"`   // USD
	LoadPercent float64 `json:"loadPercent"` // % of total token volume (0-100)
}

// handleModelsRollup returns per-model KPI rollups over [start,end]. Every value
// is grouped by the `model` label in a single PromQL query per metric, then
// stitched together in Go. Decode TPS uses the same (latency − ttft) definition
// as /api/summary so per-model and global figures stay consistent.
func (h *Handler) handleModelsRollup(w http.ResponseWriter, r *http.Request) {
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

	// byLabel runs `sum by (model)(increase(<expr>[win]))`-style queries and maps
	// model -> value. Errors degrade to an empty map (no data for that metric).
	byLabel := func(expr string) map[string]float64 {
		m, err := h.instantByLabel(ctx, expr, "model", end)
		if err != nil {
			return map[string]float64{}
		}
		return m
	}

	inc := func(friendly string) string {
		return fmt.Sprintf("sum by (model)(increase(%s[%s]))", metricMap[friendly].prom, win)
	}
	incSuffix := func(friendly, suffix string) string {
		return fmt.Sprintf("sum by (model)(increase(%s%s[%s]))", metricMap[friendly].prom, suffix, win)
	}

	requests := byLabel(inc("total_requests"))
	failed := byLabel(inc("failed_requests"))
	tokensIn := byLabel(inc("input_tokens"))
	tokensOut := byLabel(inc("output_tokens"))
	spend := byLabel(inc("spend"))
	latencySum := byLabel(incSuffix("total_latency", "_sum"))
	ttftSum := byLabel(incSuffix("ttft", "_sum"))
	ttftCount := byLabel(incSuffix("ttft", "_count"))

	// Union of every model seen across any metric.
	seen := map[string]struct{}{}
	for _, m := range []map[string]float64{requests, failed, tokensIn, tokensOut, spend, latencySum, ttftSum, ttftCount} {
		for k := range m {
			seen[k] = struct{}{}
		}
	}

	rows := make([]modelRollup, 0, len(seen))
	for model := range seen {
		out := tokensOut[model]
		tps := decodeRate(out, requests[model], latencySum[model], ttftSum[model])

		ttft := 0.0
		if c := ttftCount[model]; c > 0 {
			ttft = ttftSum[model] / c
		}

		errRate := 0.0
		if req := requests[model]; req > 0 {
			errRate = failed[model] / req
		}

		rows = append(rows, modelRollup{
			Model:     model,
			Requests:  requests[model],
			TokensIn:  tokensIn[model],
			TokensOut: out,
			TPS:       tps,
			TTFT:      ttft,
			ErrRate:   errRate,
			Spend:     spend[model],
		})
	}

	// Compute token volume for each model and calculate load percentages.
	var grandTotalTokens float64
	for i := range rows {
		rows[i].LoadPercent = 0 // will be calculated
		grandTotalTokens += rows[i].TokensIn + rows[i].TokensOut
	}

	// Calculate percentage share per model based on token volume.
	if grandTotalTokens > 0 {
		for i := range rows {
			modelTokens := rows[i].TokensIn + rows[i].TokensOut
			rows[i].LoadPercent = modelTokens / grandTotalTokens * 100
		}
	}

	// Busiest models first by load percentage; stable tiebreak on name for deterministic output.
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].LoadPercent != rows[j].LoadPercent {
			return rows[i].LoadPercent > rows[j].LoadPercent
		}
		return rows[i].Model < rows[j].Model
	})

	writeJSON(w, http.StatusOK, map[string][]modelRollup{"models": rows})
}

// instantByLabel runs an instant query and returns a map of label-value -> value.
// Series missing the requested label are skipped.
func (h *Handler) instantByLabel(ctx context.Context, query, label, ts string) (map[string]float64, error) {
	pr, err := h.prom.queryInstant(ctx, query, ts)
	if err != nil {
		return nil, err
	}
	out := make(map[string]float64, len(pr.Data.Result))
	for _, s := range pr.Data.Result {
		key, ok := s.Metric[label]
		if !ok || key == "" {
			continue
		}
		if len(s.Value) == 2 {
			if v, ok := s.Value[1].(string); ok {
				if f, err := strconv.ParseFloat(v, 64); err == nil {
					out[key] += f
				}
			}
		}
	}
	return out, nil
}
