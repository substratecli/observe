package api

import (
	"net/http"
	"strconv"
	"time"
)

// handleCostsSummary returns total spend, per-model breakdown, and an hourly
// time series from PostgreSQL request_logs over [start, end).
func (h *Handler) handleCostsSummary(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	start, end := q.Get("start"), q.Get("end")
	if start == "" || end == "" {
		writeErr(w, http.StatusBadRequest, "start and end required")
		return
	}
	startF, err1 := strconv.ParseFloat(start, 64)
	endF, err2 := strconv.ParseFloat(end, 64)
	if err1 != nil || err2 != nil || endF <= startF {
		writeErr(w, http.StatusBadRequest, "start/end must be unix seconds with end > start")
		return
	}
	if h.store == nil || !h.store.Enabled() {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}

	startT := time.Unix(int64(startF), 0).UTC()
	endT := time.Unix(int64(endF), 0).UTC()

	summary, err := h.store.ListCostSummary(r.Context(), startT, endT)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	// Marshal into JSON-friendly structs with camelCase keys.
	type modelRow struct {
		Model     string  `json:"model"`
		Spend     float64 `json:"spend"`
		Requests  int64   `json:"requests"`
		TokensIn  int64   `json:"tokensIn"`
		TokensOut int64   `json:"tokensOut"`
	}
	type timePoint struct {
		T     int64   `json:"t"`
		Spend float64 `json:"spend"`
	}

	models := make([]modelRow, len(summary.Models))
	for i, m := range summary.Models {
		models[i] = modelRow{m.Model, m.Spend, m.Requests, m.TokensIn, m.TokensOut}
	}
	ts := make([]timePoint, len(summary.TimeSeries))
	for i, p := range summary.TimeSeries {
		ts[i] = timePoint{p.T, p.Spend}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"totalSpend": summary.TotalSpend,
		"totalReqs":  summary.TotalReqs,
		"tokensIn":   summary.TokensIn,
		"tokensOut":  summary.TokensOut,
		"models":     models,
		"timeSeries": ts,
	})
}
