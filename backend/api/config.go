package api

import (
	"encoding/json"
	"net/http"
	"strconv"

	"github.com/substrate-observe/backend/internal/db"
)

// registerConfigRoutes wires the PostgreSQL-backed config endpoints. It is
// called from RegisterRoutes so the registration style stays in one place.
// Every handler tolerates a nil / disabled store and returns 503.
func (h *Handler) registerConfigRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/config", h.handleGetConfig)
	mux.HandleFunc("PUT /api/config", h.handlePutConfig)

	mux.HandleFunc("GET /api/saved-queries", h.handleListSavedQueries)
	mux.HandleFunc("POST /api/saved-queries", h.handleCreateSavedQuery)
	mux.HandleFunc("DELETE /api/saved-queries/{id}", h.handleDeleteSavedQuery)

	mux.HandleFunc("GET /api/config/changes", h.handleListConfigChanges)
	mux.HandleFunc("POST /api/config/changes", h.handleCreateConfigChange)
}

// dbUnavailable writes a structured 503 when the store is nil or disabled.
func dbUnavailable(w http.ResponseWriter) {
	writeErr(w, http.StatusServiceUnavailable, "database unavailable: config persistence is disabled")
}

// ---- dashboard_config -----------------------------------------------------

func (h *Handler) handleGetConfig(w http.ResponseWriter, r *http.Request) {
	if !h.store.Enabled() {
		dbUnavailable(w)
		return
	}
	cfg, err := h.store.GetConfig(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to load config: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, cfg)
}

func (h *Handler) handlePutConfig(w http.ResponseWriter, r *http.Request) {
	if !h.store.Enabled() {
		dbUnavailable(w)
		return
	}
	var body map[string]json.RawMessage
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON body: "+err.Error())
		return
	}
	if len(body) == 0 {
		writeErr(w, http.StatusBadRequest, "request body must be a non-empty object of key/value pairs")
		return
	}
	for key, value := range body {
		if err := h.store.SetConfig(r.Context(), key, value); err != nil {
			writeErr(w, http.StatusInternalServerError, "failed to persist config: "+err.Error())
			return
		}
	}
	cfg, err := h.store.GetConfig(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to reload config: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, cfg)
}

// ---- saved_queries --------------------------------------------------------

func (h *Handler) handleListSavedQueries(w http.ResponseWriter, r *http.Request) {
	if !h.store.Enabled() {
		dbUnavailable(w)
		return
	}
	queries, err := h.store.ListSavedQueries(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to list saved queries: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"saved_queries": queries})
}

func (h *Handler) handleCreateSavedQuery(w http.ResponseWriter, r *http.Request) {
	if !h.store.Enabled() {
		dbUnavailable(w)
		return
	}
	var q db.SavedQuery
	if err := json.NewDecoder(r.Body).Decode(&q); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON body: "+err.Error())
		return
	}
	if q.Name == "" || q.Metric == "" {
		writeErr(w, http.StatusBadRequest, "name and metric are required")
		return
	}
	created, err := h.store.CreateSavedQuery(r.Context(), q)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to create saved query: "+err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func (h *Handler) handleDeleteSavedQuery(w http.ResponseWriter, r *http.Request) {
	if !h.store.Enabled() {
		dbUnavailable(w)
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "id must be an integer")
		return
	}
	deleted, err := h.store.DeleteSavedQuery(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to delete saved query: "+err.Error())
		return
	}
	if !deleted {
		writeErr(w, http.StatusNotFound, "saved query not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"deleted": id})
}

// ---- config_changes -------------------------------------------------------

func (h *Handler) handleListConfigChanges(w http.ResponseWriter, r *http.Request) {
	if !h.store.Enabled() {
		dbUnavailable(w)
		return
	}
	limit := 100
	if l := r.URL.Query().Get("limit"); l != "" {
		parsed, err := strconv.Atoi(l)
		if err != nil || parsed <= 0 {
			writeErr(w, http.StatusBadRequest, "limit must be a positive integer")
			return
		}
		limit = parsed
	}
	changes, err := h.store.ListConfigChanges(r.Context(), limit)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to list config changes: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"changes": changes})
}

func (h *Handler) handleCreateConfigChange(w http.ResponseWriter, r *http.Request) {
	if !h.store.Enabled() {
		dbUnavailable(w)
		return
	}
	var c db.ConfigChange
	if err := json.NewDecoder(r.Body).Decode(&c); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON body: "+err.Error())
		return
	}
	if c.Field == "" {
		writeErr(w, http.StatusBadRequest, "field is required")
		return
	}
	created, err := h.store.InsertConfigChange(r.Context(), c)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to record config change: "+err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, created)
}
