package api

import (
	"fmt"
	"net/http"
	"strconv"
	"time"
)

// handleHeatmap returns a 7x24 grid (day-of-week x hour, UTC) of request volume
// over [start,end]. PostgreSQL-primary when store is available; Prometheus fallback.
func (h *Handler) handleHeatmap(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	start, end := q.Get("start"), q.Get("end")
	if start == "" || end == "" {
		writeErr(w, http.StatusBadRequest, "start and end (unix seconds) are required")
		return
	}
	startF, err1 := strconv.ParseFloat(start, 64)
	endF, err2 := strconv.ParseFloat(end, 64)
	if err1 != nil {
		writeErr(w, http.StatusBadRequest, "start must be unix seconds")
		return
	}
	if err2 != nil {
		writeErr(w, http.StatusBadRequest, "end must be unix seconds")
		return
	}
	if endF <= startF {
		writeErr(w, http.StatusBadRequest, "end must be greater than start")
		return
	}

	// ---- PostgreSQL path (preferred) ----------------------------------------
	if h.store != nil && h.store.Enabled() {
		startT := time.Unix(int64(startF), 0).UTC()
		endT := time.Unix(int64(endF), 0).UTC()
		grid, err := h.store.ListHeatmap(r.Context(), startT, endT)
		if err == nil {
			out := make([][]float64, 7)
			for d := 0; d < 7; d++ {
				row := make([]float64, 24)
				copy(row, grid[d][:])
				out[d] = row
			}
			writeJSON(w, http.StatusOK, map[string][][]float64{"grid": out})
			return
		}
		// Fall through to Prometheus on DB error.
	}

	// ---- Prometheus fallback -------------------------------------------------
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
			day := (int(t.Weekday()) + 6) % 7
			grid[day][t.Hour()] += v * stepF
		}
	}

	out := make([][]float64, 7)
	for d := 0; d < 7; d++ {
		row := make([]float64, 24)
		copy(row, grid[d][:])
		out[d] = row
	}
	writeJSON(w, http.StatusOK, map[string][][]float64{"grid": out})
}

