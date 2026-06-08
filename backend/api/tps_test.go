package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// vector emits a Prometheus instant-vector JSON body for a single scalar value.
func vector(value string) string {
	return `{"status":"success","data":{"resultType":"vector","result":[{"metric":{},"value":[1000,"` + value + `"]}]}}`
}

func TestHandleTPSSeriesAndAvg(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		query := r.URL.Query().Get("query")
		switch r.URL.Path {
		case "/api/v1/query_range":
			// Per-bucket component rates: branch by metric so decodeRate gets a
			// realistic decode window (~100 t/s).
			var vals string
			switch {
			case strings.Contains(query, "litellm_output_tokens_metric_total"):
				vals = `[[1000,"100"],[1060,"120"]]`
			case strings.Contains(query, "litellm_request_total_latency_metric_sum"):
				vals = `[[1000,"1.2"],[1060,"1.4"]]`
			case strings.Contains(query, "litellm_llm_api_time_to_first_token_metric_sum"):
				vals = `[[1000,"0.2"],[1060,"0.2"]]`
			default: // total_requests rate
				vals = `[[1000,"1"],[1060,"1"]]`
			}
			_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"matrix","result":[{"metric":{},"values":` + vals + `}]}}`))
		case "/api/v1/query":
			switch {
			case strings.Contains(query, "litellm_output_tokens_metric_total"):
				_, _ = w.Write([]byte(vector("600")))
			case strings.Contains(query, "litellm_request_total_latency_metric_sum"):
				_, _ = w.Write([]byte(vector("10")))
			case strings.Contains(query, "litellm_llm_api_time_to_first_token_metric_sum"):
				_, _ = w.Write([]byte(vector("3")))
			default:
				_, _ = w.Write([]byte(vector("0")))
			}
		default:
			t.Errorf("unexpected path %q", r.URL.Path)
		}
	}))
	defer srv.Close()

	h := NewHandler(srv.URL)
	req := httptest.NewRequest(http.MethodGet, "/api/tps?start=1000&end=2000&step=60", nil)
	rec := httptest.NewRecorder()
	h.handleTPS(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var resp tpsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("invalid JSON: %v", err)
	}
	if len(resp.Series) != 2 {
		t.Fatalf("series len = %d, want 2", len(resp.Series))
	}
	// bucket0: (100-1) / (1.2-0.2) = 99 t/s
	if resp.Series[0].T != 1000*1000 || resp.Series[0].TPS < 95 || resp.Series[0].TPS > 105 {
		t.Errorf("point0 = %+v, want t=1000000 tps~99", resp.Series[0])
	}
	// avg = (600-0) / (10 - 3) = 85.71...
	if resp.Avg < 85.0 || resp.Avg > 86.0 {
		t.Errorf("avg = %v, want ~85.7", resp.Avg)
	}
}

func TestHandleTPSValidation(t *testing.T) {
	h := NewHandler("http://localhost:9090")
	req := httptest.NewRequest(http.MethodGet, "/api/tps?start=2000&end=1000", nil)
	rec := httptest.NewRecorder()
	h.handleTPS(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
}

func TestDecodeTPSFallback(t *testing.T) {
	// decode time positive -> uses decode time.
	scalar := func(q string) float64 {
		if strings.Contains(q, "total_latency") {
			return 10
		}
		if strings.Contains(q, "time_to_first_token") {
			return 3
		}
		return 0
	}
	if got := decodeTPS(scalar, "60s", 700); got < 99 || got > 101 {
		t.Errorf("decode tps = %v, want ~100", got)
	}

	// No TTFT (decode == latency) -> falls back to total latency.
	scalar2 := func(q string) float64 {
		if strings.Contains(q, "total_latency") {
			return 10
		}
		return 0
	}
	if got := decodeTPS(scalar2, "60s", 500); got < 49 || got > 51 {
		t.Errorf("fallback tps = %v, want ~50", got)
	}

	// No data -> 0.
	if got := decodeTPS(func(string) float64 { return 0 }, "60s", 0); got != 0 {
		t.Errorf("no-data tps = %v, want 0", got)
	}
}
