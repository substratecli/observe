package api

import (
	"net/http"
	"strconv"
	"time"
)

// handleModelsTimeseries returns bucketed request counts and output token counts
// for one model (or all models when model param is empty).
// Query params: start, end (unix seconds), model (optional), step (seconds, auto if omitted).
func (h *Handler) handleModelsTimeseries(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	start, end := q.Get("start"), q.Get("end")
	if start == "" || end == "" {
		writeErr(w, http.StatusBadRequest, "start and end required")
		return
	}
	startF, err1 := strconv.ParseFloat(start, 64)
	endF, err2 := strconv.ParseFloat(end, 64)
	if err1 != nil || err2 != nil || endF <= startF {
		writeErr(w, http.StatusBadRequest, "start/end must be valid unix seconds with end > start")
		return
	}
	if h.store == nil || !h.store.Enabled() {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}
	model := q.Get("model")

	// Adaptive step targeting ~60 data points; rounded to clean intervals.
	rangeSec := int(endF - startF)
	stepSec := rangeSec / 60
	switch {
	case stepSec >= 21600:
		stepSec = 21600 // 6h
	case stepSec >= 3600:
		stepSec = 3600 // 1h
	case stepSec >= 1800:
		stepSec = 1800 // 30m
	case stepSec >= 300:
		stepSec = 300 // 5m
	default:
		stepSec = 60 // 1m
	}
	if s := q.Get("step"); s != "" {
		if sv, err := strconv.Atoi(s); err == nil && sv > 0 {
			stepSec = sv
		}
	}

	startT := time.Unix(int64(startF), 0).UTC()
	endT := time.Unix(int64(endF), 0).UTC()

	pts, err := h.store.ListModelTimeseries(r.Context(), model, startT, endT, stepSec)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	// Convert to JSON-serialisable slice.
	type point struct {
		T         int64 `json:"t"`
		Requests  int64 `json:"requests"`
		TokensIn  int64 `json:"tokensIn"`
		TokensOut int64 `json:"tokensOut"`
	}
	out := make([]point, len(pts))
	for i, p := range pts {
		out[i] = point{T: p.T, Requests: p.Requests, TokensIn: p.TokensIn, TokensOut: p.TokensOut}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"model":  model,
		"step":   stepSec,
		"points": out,
	})
}
