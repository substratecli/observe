package api

import (
	"context"
	"net/http"
	"time"
)

// connectionsResponse reports the health of every upstream dependency. It is the
// backbone of the onboarding flow: the frontend uses it to decide whether to show
// the "connect your LiteLLM proxy" guidance, and to distinguish "Prometheus is
// down" from "Prometheus is up but no LiteLLM traffic yet".
type connectionsResponse struct {
	Prometheus prometheusHealth `json:"prometheus"`
	LiteLLM    litellmHealth    `json:"litellm"`
	Database   databaseHealth   `json:"database"`
	CheckedAt  int64            `json:"checkedAt"` // unix seconds
}

type prometheusHealth struct {
	Reachable bool   `json:"reachable"`
	Error     string `json:"error,omitempty"`
}

type litellmHealth struct {
	// MetricsPresent is true once Prometheus has scraped at least one
	// litellm_* series — i.e. the proxy is wired up and emitting metrics.
	MetricsPresent bool    `json:"metricsPresent"`
	MetricCount    float64 `json:"metricCount"`
}

type databaseHealth struct {
	Enabled bool `json:"enabled"`
}

// handleConnections probes Prometheus reachability and whether any LiteLLM
// metrics have been scraped, plus reports config-store availability. It never
// fails: every dependency degrades to a false flag with an optional message.
func (h *Handler) handleConnections(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()

	resp := connectionsResponse{
		Database:  databaseHealth{Enabled: h.store.Enabled()},
		CheckedAt: time.Now().Unix(),
	}

	// 1. Reachability: a trivial query that always succeeds when Prometheus is up.
	if _, err := h.prom.queryInstant(ctx, "vector(1)", ""); err != nil {
		resp.Prometheus.Reachable = false
		resp.Prometheus.Error = err.Error()
		writeJSON(w, http.StatusOK, resp)
		return
	}
	resp.Prometheus.Reachable = true

	// 2. LiteLLM presence: count any scraped litellm_* series. A non-error,
	//    positive count means the proxy's Prometheus callback is wired up.
	count, err := h.prom.instantScalar(ctx, `count({__name__=~"litellm_.+"})`, "")
	if err == nil && count > 0 {
		resp.LiteLLM.MetricsPresent = true
		resp.LiteLLM.MetricCount = count
	}

	writeJSON(w, http.StatusOK, resp)
}
