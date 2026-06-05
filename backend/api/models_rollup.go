package api

import (
	"net/http"
	"sort"
	"strconv"
	"time"
)

// modelRollup is one row returned by GET /api/models/rollup.
// ttft is seconds; errRate is a 0..1 fraction.
type modelRollup struct {
	Model       string  `json:"model"`
	Requests    float64 `json:"requests"`
	TokensIn    float64 `json:"tokensIn"`
	TokensOut   float64 `json:"tokensOut"`
	TPS         float64 `json:"tps"`
	TTFT        float64 `json:"ttft"`        // seconds
	ErrRate     float64 `json:"errRate"`     // 0..1
	Spend       float64 `json:"spend"`
	LoadPercent float64 `json:"loadPercent"` // % of total token volume
}

// handleModelsRollup returns per-model KPI rollups over [start,end] backed by
// PostgreSQL request_logs. Returns 503 when the database is unavailable.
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
	if h.store == nil || !h.store.Enabled() {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable")
		return
	}

	startT := time.Unix(int64(startF), 0).UTC()
	endT := time.Unix(int64(endF), 0).UTC()

	dbRows, err := h.store.ListModelRollup(r.Context(), startT, endT)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "rollup query failed: "+err.Error())
		return
	}

	rows := make([]modelRollup, 0, len(dbRows))
	var grandTotalTokens float64
	for _, dr := range dbRows {
		// decodeRate expects seconds; request_logs stores ms.
		tps := decodeRate(
			float64(dr.TokensOut),
			float64(dr.Requests),
			dr.DurationSumMs/1000,
			dr.TTFTSumMs/1000,
		)
		rows = append(rows, modelRollup{
			Model:     dr.Model,
			Requests:  float64(dr.Requests),
			TokensIn:  float64(dr.TokensIn),
			TokensOut: float64(dr.TokensOut),
			TPS:       tps,
			TTFT:      dr.AvgTTFTMs / 1000, // ms → seconds
			ErrRate:   dr.ErrRate,
			Spend:     dr.Spend,
		})
		grandTotalTokens += float64(dr.TokensIn + dr.TokensOut)
	}

	if grandTotalTokens > 0 {
		for i := range rows {
			rows[i].LoadPercent = (rows[i].TokensIn + rows[i].TokensOut) / grandTotalTokens * 100
		}
	}

	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].LoadPercent != rows[j].LoadPercent {
			return rows[i].LoadPercent > rows[j].LoadPercent
		}
		return rows[i].Model < rows[j].Model
	})

	writeJSON(w, http.StatusOK, map[string][]modelRollup{"models": rows})
}
