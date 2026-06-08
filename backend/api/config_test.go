package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// newNilStoreHandler returns a Handler whose store is nil (never wired). All
// config endpoints must degrade to 503 without touching a real database.
func newNilStoreHandler() *Handler {
	return NewHandler("http://localhost:9090") // store left nil
}

func assert503WithError(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503; body = %s", rec.Code, rec.Body.String())
	}
	var body map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("invalid error JSON: %v", err)
	}
	if _, ok := body["error"]; !ok {
		t.Errorf("expected error field, got %v", body)
	}
}

func TestConfigHandlersNilStore503(t *testing.T) {
	h := newNilStoreHandler()

	cases := []struct {
		name    string
		handler http.HandlerFunc
		req     *http.Request
	}{
		{
			"GET /api/config",
			h.handleGetConfig,
			httptest.NewRequest(http.MethodGet, "/api/config", nil),
		},
		{
			"PUT /api/config",
			h.handlePutConfig,
			httptest.NewRequest(http.MethodPut, "/api/config", strings.NewReader(`{"theme":"dark"}`)),
		},
		{
			"GET /api/saved-queries",
			h.handleListSavedQueries,
			httptest.NewRequest(http.MethodGet, "/api/saved-queries", nil),
		},
		{
			"POST /api/saved-queries",
			h.handleCreateSavedQuery,
			httptest.NewRequest(http.MethodPost, "/api/saved-queries", strings.NewReader(`{"name":"x","metric":"total_requests"}`)),
		},
		{
			"GET /api/config/changes",
			h.handleListConfigChanges,
			httptest.NewRequest(http.MethodGet, "/api/config/changes", nil),
		},
		{
			"POST /api/config/changes",
			h.handleCreateConfigChange,
			httptest.NewRequest(http.MethodPost, "/api/config/changes", strings.NewReader(`{"field":"retention"}`)),
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			tc.handler(rec, tc.req)
			assert503WithError(t, rec)
		})
	}
}

func TestDeleteSavedQueryNilStore503(t *testing.T) {
	h := newNilStoreHandler()

	// Route through a mux so PathValue("id") is populated like in production.
	mux := http.NewServeMux()
	mux.HandleFunc("DELETE /api/saved-queries/{id}", h.handleDeleteSavedQuery)

	req := httptest.NewRequest(http.MethodDelete, "/api/saved-queries/42", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	assert503WithError(t, rec)
}
