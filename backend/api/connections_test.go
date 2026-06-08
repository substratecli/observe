package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// connTestServer returns an httptest Prometheus that answers the two queries the
// connections probe issues: vector(1) for reachability and the litellm_* count.
func connTestServer(t *testing.T, count string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query().Get("query")
		w.Header().Set("Content-Type", "application/json")
		switch {
		case q == "vector(1)":
			_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[{"metric":{},"value":[1,"1"]}]}}`))
		case strings.HasPrefix(q, "count("):
			_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[{"metric":{},"value":[1,"` + count + `"]}]}}`))
		default:
			t.Errorf("unexpected query %q", q)
			_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[]}}`))
		}
	}))
}

func TestHandleConnectionsLiteLLMPresent(t *testing.T) {
	srv := connTestServer(t, "42")
	defer srv.Close()

	h := NewHandler(srv.URL)
	rec := httptest.NewRecorder()
	h.handleConnections(rec, httptest.NewRequest(http.MethodGet, "/api/health/connections", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var resp connectionsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("invalid JSON: %v", err)
	}
	if !resp.Prometheus.Reachable {
		t.Error("expected prometheus reachable")
	}
	if !resp.LiteLLM.MetricsPresent || resp.LiteLLM.MetricCount != 42 {
		t.Errorf("litellm = %+v, want present with count 42", resp.LiteLLM)
	}
	if resp.Database.Enabled {
		t.Error("expected database disabled (no store wired)")
	}
}

func TestHandleConnectionsNoLiteLLMMetrics(t *testing.T) {
	srv := connTestServer(t, "0")
	defer srv.Close()

	h := NewHandler(srv.URL)
	rec := httptest.NewRecorder()
	h.handleConnections(rec, httptest.NewRequest(http.MethodGet, "/api/health/connections", nil))

	var resp connectionsResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &resp)
	if !resp.Prometheus.Reachable {
		t.Error("expected prometheus reachable")
	}
	if resp.LiteLLM.MetricsPresent {
		t.Error("expected litellm metrics absent when count is 0")
	}
}

func TestHandleConnectionsPrometheusDown(t *testing.T) {
	// Point at a closed server so every request fails.
	h := NewHandler("http://127.0.0.1:1") // unroutable port
	rec := httptest.NewRecorder()
	h.handleConnections(rec, httptest.NewRequest(http.MethodGet, "/api/health/connections", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (probe never errors)", rec.Code)
	}
	var resp connectionsResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &resp)
	if resp.Prometheus.Reachable {
		t.Error("expected prometheus unreachable")
	}
	if resp.Prometheus.Error == "" {
		t.Error("expected an error message when prometheus is down")
	}
	if resp.LiteLLM.MetricsPresent {
		t.Error("litellm cannot be present when prometheus is down")
	}
}
