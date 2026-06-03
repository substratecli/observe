package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// modelVector emits a Prometheus instant-vector with one sample per model.
func modelVector(pairs map[string]string) string {
	parts := make([]string, 0, len(pairs))
	for model, v := range pairs {
		parts = append(parts, `{"metric":{"model":"`+model+`"},"value":[1000,"`+v+`"]}`)
	}
	return `{"status":"success","data":{"resultType":"vector","result":[` + strings.Join(parts, ",") + `]}}`
}

func TestHandleModelsRollup(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		q := r.URL.Query().Get("query")
		switch {
		case strings.Contains(q, "time_to_first_token") && strings.Contains(q, "_count"):
			_, _ = w.Write([]byte(modelVector(map[string]string{"gpt": "100", "claude": "50"})))
		case strings.Contains(q, "time_to_first_token"):
			_, _ = w.Write([]byte(modelVector(map[string]string{"gpt": "5", "claude": "2"})))
		case strings.Contains(q, "total_latency"):
			_, _ = w.Write([]byte(modelVector(map[string]string{"gpt": "20", "claude": "10"})))
		case strings.Contains(q, "output_tokens"):
			_, _ = w.Write([]byte(modelVector(map[string]string{"gpt": "2000", "claude": "800"})))
		case strings.Contains(q, "input_tokens"):
			_, _ = w.Write([]byte(modelVector(map[string]string{"gpt": "1000", "claude": "500"})))
		case strings.Contains(q, "failed_requests"):
			_, _ = w.Write([]byte(modelVector(map[string]string{"gpt": "1"})))
		case strings.Contains(q, "total_requests"):
			_, _ = w.Write([]byte(modelVector(map[string]string{"gpt": "100", "claude": "50"})))
		case strings.Contains(q, "spend"):
			_, _ = w.Write([]byte(modelVector(map[string]string{"gpt": "0.5", "claude": "0.2"})))
		default:
			_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[]}}`))
		}
	}))
	defer srv.Close()

	h := NewHandler(srv.URL)
	req := httptest.NewRequest(http.MethodGet, "/api/models/rollup?start=1000&end=2000", nil)
	rec := httptest.NewRecorder()
	h.handleModelsRollup(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Models []modelRollup `json:"models"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("invalid JSON: %v", err)
	}
	if len(resp.Models) != 2 {
		t.Fatalf("models len = %d, want 2", len(resp.Models))
	}
	// Sorted by requests desc -> gpt first.
	gpt := resp.Models[0]
	if gpt.Model != "gpt" {
		t.Fatalf("first model = %q, want gpt", gpt.Model)
	}
	if gpt.Requests != 100 || gpt.TokensOut != 2000 {
		t.Errorf("gpt requests/out = %v/%v", gpt.Requests, gpt.TokensOut)
	}
	// decode = 20 - 5 = 15; genTokens = 2000 - 100 req = 1900; tps = 1900/15 = 126.7
	if gpt.TPS < 125 || gpt.TPS > 128 {
		t.Errorf("gpt tps = %v, want ~126.7", gpt.TPS)
	}
	// ttft = 5/100 = 0.05s
	if gpt.TTFT < 0.049 || gpt.TTFT > 0.051 {
		t.Errorf("gpt ttft = %v, want ~0.05", gpt.TTFT)
	}
	// errRate = 1/100 = 0.01
	if gpt.ErrRate < 0.009 || gpt.ErrRate > 0.011 {
		t.Errorf("gpt errRate = %v, want ~0.01", gpt.ErrRate)
	}
}

func TestHandleModelsRollupValidation(t *testing.T) {
	h := NewHandler("http://localhost:9090")
	req := httptest.NewRequest(http.MethodGet, "/api/models/rollup?start=1&end=1", nil)
	rec := httptest.NewRecorder()
	h.handleModelsRollup(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
}
