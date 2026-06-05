package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestMetricMapTranslation(t *testing.T) {
	want := map[string]string{
		"total_requests":  "litellm_proxy_total_requests_metric_total",
		"failed_requests": "litellm_llm_api_failed_requests_metric_total",
		"total_tokens":    "litellm_total_tokens_metric_total",
		"input_tokens":    "litellm_input_tokens_metric_total",
		"output_tokens":   "litellm_output_tokens_metric_total",
		"total_latency":   "litellm_request_total_latency_metric",
		"api_latency":     "litellm_llm_api_latency_metric",
		"ttft":            "litellm_llm_api_time_to_first_token_metric",
		"spend":           "litellm_spend_metric_total",
	}
	if len(metricMap) != len(want) {
		t.Fatalf("metricMap has %d entries, want %d", len(metricMap), len(want))
	}
	for friendly, prom := range want {
		got, ok := metricMap[friendly]
		if !ok {
			t.Errorf("missing friendly metric %q", friendly)
			continue
		}
		if got.prom != prom {
			t.Errorf("%q -> %q, want %q", friendly, got.prom, prom)
		}
	}
}

func TestBuildQuery(t *testing.T) {
	counter := metricMap["total_requests"]
	if got := buildQuery(counter, "", "60", false); got != "rate(litellm_proxy_total_requests_metric_total[60s])" {
		t.Errorf("counter rate = %q", got)
	}
	if got := buildQuery(counter, "", "60", true); got != "litellm_proxy_total_requests_metric_total" {
		t.Errorf("counter raw = %q", got)
	}
	if got := buildQuery(counter, `model="gpt-4o"`, "30", false); got != `rate(litellm_proxy_total_requests_metric_total{model="gpt-4o"}[30s])` {
		t.Errorf("counter labeled = %q", got)
	}
	hist := metricMap["ttft"]
	if got := buildQuery(hist, "", "60", false); got != "rate(litellm_llm_api_time_to_first_token_metric_count[60s])" {
		t.Errorf("histogram rate = %q", got)
	}
}

func TestParseLabels(t *testing.T) {
	if got, err := parseLabels(""); err != nil || got != "" {
		t.Errorf("empty: got %q err %v", got, err)
	}
	if got, err := parseLabels("model=gpt-4o,end_user=alice"); err != nil || got != `model="gpt-4o",end_user="alice"` {
		t.Errorf("two labels: got %q err %v", got, err)
	}
	if _, err := parseLabels("badpair"); err == nil {
		t.Error("expected error for malformed label")
	}
}

func TestHandleMetricsMockedProm(t *testing.T) {
	var gotPath, gotQuery, gotStep string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotQuery = r.URL.Query().Get("query")
		gotStep = r.URL.Query().Get("step")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"matrix","result":[]}}`))
	}))
	defer srv.Close()

	h := NewHandler(srv.URL)
	req := httptest.NewRequest(http.MethodGet,
		"/api/metrics?metric=total_requests&start=1000&end=2000&step=60", nil)
	rec := httptest.NewRecorder()
	h.handleMetrics(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if gotPath != "/api/v1/query_range" {
		t.Errorf("prometheus path = %q", gotPath)
	}
	if want := "rate(litellm_proxy_total_requests_metric_total[60s])"; gotQuery != want {
		t.Errorf("query = %q, want %q", gotQuery, want)
	}
	if gotStep != "60" {
		t.Errorf("step = %q, want 60", gotStep)
	}
}

func TestHandleMetricsUnknownMetric(t *testing.T) {
	h := NewHandler("http://localhost:9090")
	req := httptest.NewRequest(http.MethodGet, "/api/metrics?metric=nope&start=1&end=2", nil)
	rec := httptest.NewRecorder()
	h.handleMetrics(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
	var body map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("invalid error JSON: %v", err)
	}
	if _, ok := body["error"]; !ok {
		t.Errorf("expected error field, got %v", body)
	}
}

func TestHandleModelsMockedProm(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/label/model/values" {
			t.Errorf("unexpected path %q", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"success","data":["gpt-4o","claude-sonnet"]}`))
	}))
	defer srv.Close()

	h := NewHandler(srv.URL)
	req := httptest.NewRequest(http.MethodGet, "/api/models?sources=prometheus", nil)
	rec := httptest.NewRecorder()
	h.handleModels(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var body map[string][]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("invalid JSON: %v", err)
	}
	got := body["models"]
	if len(got) != 2 || got[0] != "claude-sonnet" || got[1] != "gpt-4o" {
		t.Errorf("expected sorted [claude-sonnet, gpt-4o], got = %v", got)
	}
}
