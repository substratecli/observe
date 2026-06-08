package api

import (
	"fmt"
	"math"
	"net/http"
	"sort"
	"strconv"
	"time"
)

// histBucket is one bar of a histogram distribution. Hi is nil for the +Inf bucket.
type histBucket struct {
	Lo    float64  `json:"lo"`
	Hi    *float64 `json:"hi"`
	Count float64  `json:"count"`
}

// handleHistogram returns the distribution of a histogram metric (e.g. ttft) over
// the [start,end] window, derived from its native _bucket series. The optional
// &buckets= param is accepted but ignored: bucket boundaries come from the
// histogram's own `le` values, which is the only correct source.
func (h *Handler) handleHistogram(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	def, ok := metricMap[q.Get("metric")]
	if !ok || def.kind != kindHistogram {
		writeErr(w, http.StatusBadRequest, "metric must be a histogram (ttft, total_latency, api_latency)")
		return
	}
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
	sel, err := parseLabels(q.Get("labels"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	// ---- PostgreSQL path for ttft (preferred when store is available) --------
	if q.Get("metric") == "ttft" && h.store != nil && h.store.Enabled() {
		startT := time.Unix(int64(startF), 0).UTC()
		endT := time.Unix(int64(endF), 0).UTC()
		buckets, err := h.store.ListTTFTHistogram(r.Context(), startT, endT)
		if err == nil {
			out := make([]histBucket, len(buckets))
			for i, b := range buckets {
				out[i] = histBucket{Lo: b.Lo, Hi: b.Hi, Count: float64(b.Count)}
			}
			writeJSON(w, http.StatusOK, out)
			return
		}
		// Fall through to Prometheus on DB error.
	}

	// ---- Prometheus path ----------------------------------------------------
	win := strconv.FormatInt(int64(endF-startF), 10) + "s"
	bucketSel := selector(def.prom+"_bucket", sel)
	query := fmt.Sprintf("sum by (le) (increase(%s[%s]))", bucketSel, win)

	pr, err := h.prom.queryInstant(r.Context(), query, end)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "prometheus request failed: "+err.Error())
		return
	}

	type leCount struct {
		le    float64
		count float64
	}
	cumulative := make([]leCount, 0, len(pr.Data.Result))
	for _, s := range pr.Data.Result {
		leStr := s.Metric["le"]
		var le float64
		if leStr == "+Inf" {
			le = math.Inf(1)
		} else {
			f, perr := strconv.ParseFloat(leStr, 64)
			if perr != nil {
				continue
			}
			le = f
		}
		if len(s.Value) == 2 {
			if v, ok := s.Value[1].(string); ok {
				if c, perr := strconv.ParseFloat(v, 64); perr == nil {
					cumulative = append(cumulative, leCount{le: le, count: c})
				}
			}
		}
	}
	sort.Slice(cumulative, func(i, j int) bool { return cumulative[i].le < cumulative[j].le })

	out := make([]histBucket, 0, len(cumulative))
	prevLe, prevCum := 0.0, 0.0
	for _, b := range cumulative {
		count := b.count - prevCum // cumulative -> per-bucket
		if count < 0 {
			count = 0
		}
		hb := histBucket{Lo: prevLe, Count: count}
		if !math.IsInf(b.le, 1) {
			hi := b.le
			hb.Hi = &hi
			prevLe = b.le
		}
		out = append(out, hb)
		prevCum = b.count
	}

	writeJSON(w, http.StatusOK, out)
}
