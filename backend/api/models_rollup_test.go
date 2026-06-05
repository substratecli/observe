package api

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHandleModelsRollupNilStore503(t *testing.T) {
	// No store attached — handler must return 503.
	h := NewHandler("http://localhost:9090")
	req := httptest.NewRequest(http.MethodGet, "/api/models/rollup?start=1000&end=2000", nil)
	rec := httptest.NewRecorder()
	h.handleModelsRollup(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503 (db unavailable)", rec.Code)
	}
}

func TestHandleModelsRollupValidation(t *testing.T) {
	h := NewHandler("http://localhost:9090")
	for _, tc := range []struct {
		url    string
		status int
	}{
		{"/api/models/rollup", http.StatusBadRequest},
		{"/api/models/rollup?start=1&end=1", http.StatusBadRequest},
		{"/api/models/rollup?start=abc&end=2000", http.StatusBadRequest},
	} {
		req := httptest.NewRequest(http.MethodGet, tc.url, nil)
		rec := httptest.NewRecorder()
		h.handleModelsRollup(rec, req)
		if rec.Code != tc.status {
			t.Errorf("url=%s: status=%d, want %d", tc.url, rec.Code, tc.status)
		}
	}
}
