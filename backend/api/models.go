package api

import (
	"encoding/json"
	"net/http"
	"strconv"
)

// handleModels returns the distinct values of the `model` label so the frontend
// can populate filter dropdowns. Uses Prometheus /api/v1/label/model/values.
func (h *Handler) handleModels(w http.ResponseWriter, r *http.Request) {
	status, body, err := h.prom.get(r.Context(), "/api/v1/label/model/values", nil)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "prometheus request failed: "+err.Error())
		return
	}
	if status != http.StatusOK {
		writeErr(w, http.StatusBadGateway, "prometheus returned status "+strconv.Itoa(status))
		return
	}

	var lr struct {
		Status string   `json:"status"`
		Data   []string `json:"data"`
	}
	if err := json.Unmarshal(body, &lr); err != nil {
		writeErr(w, http.StatusBadGateway, "invalid prometheus label response")
		return
	}
	if lr.Status != "success" {
		writeErr(w, http.StatusBadGateway, "prometheus label query failed")
		return
	}
	if lr.Data == nil {
		lr.Data = []string{}
	}
	writeJSON(w, http.StatusOK, map[string][]string{"models": lr.Data})
}
