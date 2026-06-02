package api

import (
	"fmt"
	"net/http"
	"strconv"
	"time"
)

// handleHeatmap returns a 7x24 grid (day-of-week x hour, UTC) of request volume
// over [start,end]. We range-query the request rate at hourly resolution and
// approximate per-cell counts as rate * step seconds.
func (h *Handler) handleHeatmap(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	start, end := q.Get("start"), q.Get("end")
	if start == "" || end == "" {
		writeErr(w, http.StatusBadRequest, "start and end (unix seconds) are required")
		return
	}
	if _, err := strconv.ParseFloat(start, 64); err != nil {
		writeErr(w, http.StatusBadRequest, "start must be unix seconds")
		return
	}
	if _, err := strconv.ParseFloat(end, 64); err != nil {
		writeErr(w, http.StatusBadRequest, "end must be unix seconds")
		return
	}
	step := q.Get("step")
	if step == "" {
		step = "3600" // hourly buckets
	}
	stepInt, err := strconv.Atoi(step)
	if err != nil || stepInt <= 0 {
		writeErr(w, http.StatusBadRequest, "step must be a positive integer number of seconds")
		return
	}
	stepF := float64(stepInt)

	query := fmt.Sprintf("sum(rate(%s[%ss]))", metricMap["total_requests"].prom, step)
	pr, err := h.prom.queryRangeParsed(r.Context(), query, start, end, step)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "prometheus request failed: "+err.Error())
		return
	}

	var grid [7][24]float64
	for _, s := range pr.Data.Result {
		for _, pair := range s.Values {
			if len(pair) != 2 {
				continue
			}
			tsF, ok := pair[0].(float64)
			if !ok {
				continue
			}
			valStr, ok := pair[1].(string)
			if !ok {
				continue
			}
			v, perr := strconv.ParseFloat(valStr, 64)
			if perr != nil {
				continue
			}
			t := time.Unix(int64(tsF), 0).UTC()
			// Frontend labels rows Mon..Sun, but Go's Weekday() is Sunday=0;
			// shift so Monday maps to row 0.
			day := (int(t.Weekday()) + 6) % 7
			grid[day][t.Hour()] += v * stepF // rate -> approx count
		}
	}

	// Convert fixed arrays to slices so JSON is always [[...],...] (never null).
	out := make([][]float64, 7)
	for d := 0; d < 7; d++ {
		row := make([]float64, 24)
		copy(row, grid[d][:])
		out[d] = row
	}
	writeJSON(w, http.StatusOK, map[string][][]float64{"grid": out})
}
