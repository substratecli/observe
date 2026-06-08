// Package api implements the Substrate Observe "thin proxy" layer. The frontend
// NEVER talks to Prometheus directly; every request flows through these handlers,
// which translate friendly metric names into actual LiteLLM PromQL expressions.
package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/substrate-observe/backend/internal/cache"
	"github.com/substrate-observe/backend/internal/db"
	"github.com/substrate-observe/backend/internal/litellm"
)

// metricKind distinguishes how a friendly metric maps onto PromQL (counters get
// wrapped in rate()/increase(); histograms expose _bucket/_count/_sum series).
type metricKind int

const (
	kindCounter metricKind = iota
	kindHistogram
)

type metricDef struct {
	prom string
	kind metricKind
}

// metricMap is the single source of truth for friendly -> LiteLLM metric names.
// Names verified against actual Prometheus scrape data from BerriAI/litellm.
// Note: Go prometheus client auto-appends _total to all Counter metrics, so we must use that suffix.
var metricMap = map[string]metricDef{
	"total_requests":  {"litellm_proxy_total_requests_metric_total", kindCounter},
	"failed_requests": {"litellm_llm_api_failed_requests_metric_total", kindCounter},
	"total_tokens":    {"litellm_total_tokens_metric_total", kindCounter},
	"input_tokens":    {"litellm_input_tokens_metric_total", kindCounter},
	"output_tokens":   {"litellm_output_tokens_metric_total", kindCounter},
	"total_latency":   {"litellm_request_total_latency_metric", kindHistogram},
	"api_latency":     {"litellm_llm_api_latency_metric", kindHistogram},
	"ttft":            {"litellm_llm_api_time_to_first_token_metric", kindHistogram},
	"spend":           {"litellm_spend_metric_total", kindCounter},
}

// Handler bundles the dependencies for the API layer.
type Handler struct {
	prom         *PrometheusClient
	store        *db.Store
	litellmClient *litellm.Client
	dbPool       *pgxpool.Pool
	fxCache      *cache.FXRateCache
	pricingCache *cache.PricingCache
}

// NewHandler builds the API handler with a Prometheus client for promURL. The
// config store is optional and wired separately via SetStore so that the
// metrics-proxy handlers remain usable without a database. Caches are initialized
// with default 24-hour TTLs.
func NewHandler(promURL string) *Handler {
	client := http.Client{Timeout: 30 * time.Second}
	return &Handler{
		prom:         NewPrometheusClient(promURL),
		fxCache:      cache.NewFXRateCache(24*time.Hour, &client),
		pricingCache: cache.NewPricingCache(24*time.Hour, &client),
	}
}

// SetStore attaches a PostgreSQL store for config-persistence endpoints. A nil
// or disabled store causes those endpoints to return 503; the proxy is unaffected.
func (h *Handler) SetStore(store *db.Store) {
	h.store = store
}

// SetLitellmClient attaches a LiteLLM client for model-discovery and callback endpoints.
func (h *Handler) SetLitellmClient(c *litellm.Client) {
	h.litellmClient = c
}

// SetDBPool exposes the pgxpool to handlers that need direct SQL queries
// (e.g., multi-source model discovery from PostgreSQL request_logs).
func (h *Handler) SetDBPool(pool *pgxpool.Pool) {
	h.dbPool = pool
}

// RegisterRoutes wires every endpoint onto mux. Method-specific patterns require
// Go 1.22+ (go.mod targets 1.23).
func (h *Handler) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/metrics", h.handleMetrics)
	mux.HandleFunc("GET /api/metrics/instant", h.handleInstant)
	mux.HandleFunc("GET /api/summary", h.handleSummary)
	mux.HandleFunc("GET /api/tps", h.handleTPS)
	mux.HandleFunc("GET /api/overview/trends", h.handleOverviewTrends)
	mux.HandleFunc("GET /api/models", h.handleModels)
	mux.HandleFunc("GET /api/models/rollup", h.handleModelsRollup)
	mux.HandleFunc("GET /api/models/timeseries", h.handleModelsTimeseries)
	mux.HandleFunc("GET /api/costs/summary", h.handleCostsSummary)
	mux.HandleFunc("GET /api/requests", h.handleRequests)
	mux.HandleFunc("GET /api/histogram", h.handleHistogram)
	mux.HandleFunc("GET /api/heatmap", h.handleHeatmap)
	mux.HandleFunc("GET /api/health/connections", h.handleConnections)
	// Tool usage analytics (Phase 5)
	mux.HandleFunc("GET /api/tools", h.handleGetTools)
	mux.HandleFunc("POST /api/litellm/callback/tool-events", h.handlePostToolEvents)

	// Session history
	mux.HandleFunc("GET /api/sessions", h.handleGetSessions)
	mux.HandleFunc("GET /api/sessions/{id}/jobs", h.handleGetSessionJobs)
	mux.HandleFunc("GET /api/sessions/{id}/turns", h.handleGetSessionTurns)
	mux.HandleFunc("GET /api/sessions/{sessionID}/turns/{groupKey}", h.handleGetTurnEvents)

	// Hardware catalog (bundled static JSON, embedded at compile time).
	mux.HandleFunc("GET /api/hardware/catalog", h.handleHardwareCatalog)

	// Costs & consumption (Phase A deliverables 6-7).
	mux.HandleFunc("GET /api/costs/consumption", h.handleConsumption)
	mux.HandleFunc("GET /api/fx/rates", h.handleFxRates)
	mux.HandleFunc("GET /api/fx/rates/list", h.handleFxRatesList)
	mux.HandleFunc("GET /api/pricing/models", h.handlePricingModels)

	// PostgreSQL-backed config persistence (tolerant of a nil/disabled store).
	h.registerConfigRoutes(mux)
}

// ---- Prometheus client ----------------------------------------------------

type PrometheusClient struct {
	baseURL string
	http    *http.Client
}

func NewPrometheusClient(baseURL string) *PrometheusClient {
	return &PrometheusClient{
		baseURL: strings.TrimRight(baseURL, "/"),
		http:    &http.Client{Timeout: 30 * time.Second},
	}
}

// get performs a GET against the Prometheus HTTP API and returns the raw body.
func (c *PrometheusClient) get(ctx context.Context, path string, params url.Values) (int, []byte, error) {
	u := c.baseURL + path
	if len(params) > 0 {
		u += "?" + params.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return 0, nil, err
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, body, nil
}

// promResult models the relevant subset of a Prometheus query response.
type promResult struct {
	Status string `json:"status"`
	Data   struct {
		ResultType string       `json:"resultType"`
		Result     []promSeries `json:"result"`
	} `json:"data"`
	ErrorType string `json:"errorType"`
	Error     string `json:"error"`
}

type promSeries struct {
	Metric map[string]string `json:"metric"`
	Value  []interface{}     `json:"value"`  // instant: [ts, "value"]
	Values [][]interface{}   `json:"values"` // range:   [[ts, "value"], ...]
}

func (c *PrometheusClient) queryInstant(ctx context.Context, query, ts string) (*promResult, error) {
	params := url.Values{}
	params.Set("query", query)
	if ts != "" {
		params.Set("time", ts)
	}
	status, body, err := c.get(ctx, "/api/v1/query", params)
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("prometheus returned status %d", status)
	}
	var pr promResult
	if err := json.Unmarshal(body, &pr); err != nil {
		return nil, err
	}
	if pr.Status != "success" {
		return nil, fmt.Errorf("prometheus error: %s", pr.Error)
	}
	return &pr, nil
}

func (c *PrometheusClient) queryRangeParsed(ctx context.Context, query, start, end, step string) (*promResult, error) {
	params := url.Values{}
	params.Set("query", query)
	params.Set("start", start)
	params.Set("end", end)
	params.Set("step", step)
	status, body, err := c.get(ctx, "/api/v1/query_range", params)
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("prometheus returned status %d", status)
	}
	var pr promResult
	if err := json.Unmarshal(body, &pr); err != nil {
		return nil, err
	}
	if pr.Status != "success" {
		return nil, fmt.Errorf("prometheus error: %s", pr.Error)
	}
	return &pr, nil
}

// instantScalar sums an instant-vector result into a single scalar.
func (c *PrometheusClient) instantScalar(ctx context.Context, query, ts string) (float64, error) {
	pr, err := c.queryInstant(ctx, query, ts)
	if err != nil {
		return 0, err
	}
	return sumVector(pr.Data.Result), nil
}

func sumVector(results []promSeries) float64 {
	var total float64
	for _, s := range results {
		if len(s.Value) == 2 {
			if v, ok := s.Value[1].(string); ok {
				if f, err := strconv.ParseFloat(v, 64); err == nil {
					total += f
				}
			}
		}
	}
	return total
}

// ---- query construction ---------------------------------------------------

// parseLabels converts "k=v,k2=v2" into a PromQL label-selector body.
func parseLabels(s string) (string, error) {
	if strings.TrimSpace(s) == "" {
		return "", nil
	}
	parts := strings.Split(s, ",")
	sel := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		kv := strings.SplitN(p, "=", 2)
		if len(kv) != 2 || strings.TrimSpace(kv[0]) == "" {
			return "", fmt.Errorf("invalid label filter %q", p)
		}
		// %q yields a properly double-quoted, escaped PromQL string literal.
		sel = append(sel, fmt.Sprintf("%s=%q", strings.TrimSpace(kv[0]), strings.TrimSpace(kv[1])))
	}
	return strings.Join(sel, ","), nil
}

func selector(metric, sel string) string {
	if sel == "" {
		return metric
	}
	return metric + "{" + sel + "}"
}

// buildQuery produces the PromQL for a range/instant series. Counters are wrapped
// in rate() over the step window unless raw is set. Histograms use the _count
// series (observation throughput) for line/area style queries.
func buildQuery(def metricDef, sel, step string, raw bool) string {
	base := def.prom
	if def.kind == kindHistogram {
		base += "_count"
	}
	s := selector(base, sel)
	if raw {
		return s
	}
	return fmt.Sprintf("rate(%s[%ss])", s, step)
}

// ---- handlers -------------------------------------------------------------

// handleMetrics proxies a range query to Prometheus /api/v1/query_range.
func (h *Handler) handleMetrics(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	def, ok := metricMap[q.Get("metric")]
	if !ok {
		writeErr(w, http.StatusBadRequest, "unknown metric: "+q.Get("metric"))
		return
	}
	start, end := q.Get("start"), q.Get("end")
	if start == "" || end == "" {
		writeErr(w, http.StatusBadRequest, "start and end (unix seconds) are required")
		return
	}
	step := q.Get("step")
	if step == "" {
		step = "60"
	}
	if _, err := strconv.Atoi(step); err != nil {
		writeErr(w, http.StatusBadRequest, "step must be an integer number of seconds")
		return
	}
	sel, err := parseLabels(q.Get("labels"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	promQL := buildQuery(def, sel, step, q.Get("raw") == "1")
	// agg=sum collapses per-label series into one aggregate line (used by area
	// charts that want a single summed series rather than one path per model).
	if q.Get("agg") == "sum" {
		promQL = "sum(" + promQL + ")"
	}

	params := url.Values{}
	params.Set("query", promQL)
	params.Set("start", start)
	params.Set("end", end)
	params.Set("step", step)

	status, body, err := h.prom.get(r.Context(), "/api/v1/query_range", params)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "prometheus request failed: "+err.Error())
		return
	}
	passthrough(w, status, body)
}

// handleInstant proxies an instant query to Prometheus /api/v1/query.
func (h *Handler) handleInstant(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	def, ok := metricMap[q.Get("metric")]
	if !ok {
		writeErr(w, http.StatusBadRequest, "unknown metric: "+q.Get("metric"))
		return
	}
	sel, err := parseLabels(q.Get("labels"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	step := q.Get("step")
	if step == "" {
		step = "300" // default rate window for instant queries
	}
	if _, err := strconv.Atoi(step); err != nil {
		writeErr(w, http.StatusBadRequest, "step must be an integer number of seconds")
		return
	}
	promQL := buildQuery(def, sel, step, q.Get("raw") == "1")

	params := url.Values{}
	params.Set("query", promQL)
	if t := q.Get("time"); t != "" {
		params.Set("time", t)
	}

	status, body, err := h.prom.get(r.Context(), "/api/v1/query", params)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "prometheus request failed: "+err.Error())
		return
	}
	passthrough(w, status, body)
}

// ---- shared response helpers ----------------------------------------------

func writeJSON(w http.ResponseWriter, status int, v interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// passthrough forwards a Prometheus response body verbatim with our content type.
func passthrough(w http.ResponseWriter, status int, body []byte) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}
