package api

import (
	"net/http"
	"strconv"
	"time"

	"github.com/substrate-observe/backend/internal/db"
)

// overviewSeriesPoint is one time bucket of the Overview KPI sparklines.
type overviewSeriesPoint struct {
	T           int64   `json:"t"`           // unix milliseconds (chart-friendly)
	TokensTotal float64 `json:"tokensTotal"` // tokens_in + tokens_out
	Requests    float64 `json:"requests"`
	TPS         float64 `json:"tps"`     // decode tokens/sec
	TTFT        float64 `json:"ttft"`    // mean time-to-first-token, ms
	ErrRate     float64 `json:"errRate"` // fraction 0..1
	ToolCalls   float64 `json:"toolCalls"`
	Spend       float64 `json:"spend"` // USD
}

// overviewDeltas is the relative change of each KPI vs the immediately preceding
// window of equal length. Each value is a signed fraction (0.12 = +12%).
type overviewDeltas struct {
	TokensTotal float64 `json:"tokensTotal"`
	Requests    float64 `json:"requests"`
	TPS         float64 `json:"tps"`
	TTFT        float64 `json:"ttft"`
	ErrRate     float64 `json:"errRate"`
	ToolCalls   float64 `json:"toolCalls"`
	Spend       float64 `json:"spend"`
}

// overviewTrendsResponse pairs the per-bucket sparkline series with the
// window-over-window deltas used by the KPI trend indicators.
type overviewTrendsResponse struct {
	Series []overviewSeriesPoint `json:"series"`
	Deltas overviewDeltas        `json:"deltas"`
}

// relDelta is the signed relative change (cur-prev)/prev, guarded so a zero
// previous value (no prior data) yields 0 rather than +Inf.
func relDelta(cur, prev float64) float64 {
	if prev <= 0 {
		return 0
	}
	return (cur - prev) / prev
}

// summaryScalars projects a SummaryRow onto the seven Overview KPI scalars.
func summaryScalars(row db.SummaryRow) overviewDeltas {
	errRate := 0.0
	if row.Requests > 0 {
		errRate = float64(row.Errors) / float64(row.Requests)
	}
	return overviewDeltas{
		TokensTotal: float64(row.TokensIn + row.TokensOut),
		Requests:    float64(row.Requests),
		TPS:         decodeRate(float64(row.TokensOut), float64(row.Requests), row.LatencySumMs/1000.0, row.TTFTSumMs/1000.0),
		TTFT:        row.AvgTTFTMs,
		ErrRate:     errRate,
		ToolCalls:   float64(row.ToolCalls),
		Spend:       row.Spend,
	}
}

// handleOverviewTrends returns per-bucket KPI sparklines plus window-over-window
// deltas. It is PostgreSQL-only: the per-request aggregates (errors, spend, tool
// calls) are not reconstructable from the Prometheus fallback path.
func (h *Handler) handleOverviewTrends(w http.ResponseWriter, r *http.Request) {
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
	stepN := 60
	if s := q.Get("step"); s != "" {
		n, err := strconv.Atoi(s)
		if err != nil || n <= 0 {
			writeErr(w, http.StatusBadRequest, "step must be a positive integer number of seconds")
			return
		}
		stepN = n
	}

	if h.store == nil || !h.store.Enabled() {
		writeErr(w, http.StatusServiceUnavailable, "overview trends require the PostgreSQL store")
		return
	}

	ctx := r.Context()
	startT := time.Unix(int64(startF), 0).UTC()
	endT := time.Unix(int64(endF), 0).UTC()

	buckets, err := h.store.ListOverviewSeries(ctx, startT, endT, stepN)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to load overview series")
		return
	}

	points := make([]overviewSeriesPoint, 0, len(buckets))
	for _, b := range buckets {
		errRate := 0.0
		if b.Requests > 0 {
			errRate = float64(b.Errors) / float64(b.Requests)
		}
		ttft := 0.0
		if b.TTFTCount > 0 {
			ttft = b.TTFTSumMs / float64(b.TTFTCount)
		}
		points = append(points, overviewSeriesPoint{
			T:           b.T * 1000,
			TokensTotal: float64(b.TokensIn + b.TokensOut),
			Requests:    float64(b.Requests),
			TPS:         decodeRate(float64(b.TokensOut), float64(b.Requests), b.LatencyMs/1000.0, b.TTFTSumMs/1000.0),
			TTFT:        ttft,
			ErrRate:     errRate,
			ToolCalls:   float64(b.ToolCalls),
			Spend:       b.Spend,
		})
	}

	// Window-over-window deltas: compare the current window against the
	// immediately preceding window of equal length.
	span := endT.Sub(startT)
	prevStart := startT.Add(-span)
	cur, errCur := h.store.ListSummary(ctx, startT, endT)
	prev, errPrev := h.store.ListSummary(ctx, prevStart, startT)

	var deltas overviewDeltas
	if errCur == nil && errPrev == nil {
		c := summaryScalars(cur)
		p := summaryScalars(prev)
		deltas = overviewDeltas{
			TokensTotal: relDelta(c.TokensTotal, p.TokensTotal),
			Requests:    relDelta(c.Requests, p.Requests),
			TPS:         relDelta(c.TPS, p.TPS),
			TTFT:        relDelta(c.TTFT, p.TTFT),
			ErrRate:     relDelta(c.ErrRate, p.ErrRate),
			ToolCalls:   relDelta(c.ToolCalls, p.ToolCalls),
			Spend:       relDelta(c.Spend, p.Spend),
		}
	}

	writeJSON(w, http.StatusOK, overviewTrendsResponse{Series: points, Deltas: deltas})
}
