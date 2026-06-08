package api

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// handleFxRates handles GET /api/fx/rates?from=&to=&date=
func (h *Handler) handleFxRates(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	from := q.Get("from")
	to := q.Get("to")
	date := q.Get("date")

	if from == "" || to == "" {
		writeErr(w, http.StatusBadRequest, "from and to currencies are required")
		return
	}

	rate, err := h.fxCache.GetRate(from, to, date)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to get FX rate: "+err.Error())
		return
	}

	resp := map[string]interface{}{
		"base":      from,
		"rates":     map[string]float64{to: rate},
		"timestamp": time.Now().UTC().Format(time.RFC3339),
	}

	if date != "" {
		resp["date"] = date
	}

	writeJSON(w, http.StatusOK, resp)
}

// handleFxRatesList handles GET /api/fx/rates?from=USD - returns all available rates for a base currency.
func (h *Handler) handleFxRatesList(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	from := q.Get("from")
	if from == "" {
		writeErr(w, http.StatusBadRequest, "base currency is required")
		return
	}

	ratesMap := make(map[string]float64)
	currencies := []string{"EUR", "GBP", "JPY", "CNY", "INR", "KRW", "BRL", "AUD", "CAD", "CHF"}

	for _, to := range currencies {
		if to == from {
			continue
		}
		rate, err := h.fxCache.GetRate(from, to, "")
		if err != nil {
			continue
		}
		ratesMap[to] = rate
	}

	resp := map[string]interface{}{
		"base":      from,
		"rates":     ratesMap,
		"timestamp": time.Now().UTC().Format(time.RFC3339),
	}

	writeJSON(w, http.StatusOK, resp)
}

// handlePricingModels handles GET /api/pricing/models?metric=spend|tokens&model_filter=
func (h *Handler) handlePricingModels(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	metric := q.Get("metric")
	modelFilter := q.Get("model_filter")

	data, cached := h.pricingCache.GetData()
	if !cached {
		if err := h.pricingCache.FetchData(); err != nil {
			writeErr(w, http.StatusBadGateway, "failed to fetch model pricing: "+err.Error())
			return
		}
		data, _ = h.pricingCache.GetData()
	}

	resp := buildPricingResponse(data, metric, modelFilter)
	writeJSON(w, http.StatusOK, resp)
}

// openRouterModel is the shape of one entry from OpenRouter's /api/v1/models response.
type openRouterModel struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Pricing struct {
		Prompt     string `json:"prompt"`     // per-token cost as a string, e.g. "0.0000025"
		Completion string `json:"completion"` // per-token cost as a string
	} `json:"pricing"`
}

// buildPricingResponse parses raw OpenRouter JSON and returns the API response.
// Only models with non-zero prompt+completion pricing are included (free/:free models
// have "0" for both and are excluded from the comparison UI).
func buildPricingResponse(data []byte, metric, filter string) map[string]interface{} {
	var orResp struct {
		Data []openRouterModel `json:"data"`
	}
	_ = json.Unmarshal(data, &orResp) // safe to ignore — empty orResp.Data on error

	type modelEntry struct {
		ModelName    string  `json:"model_name"`
		DisplayName  string  `json:"display_name"`
		Provider     string  `json:"provider"` // "openai", "anthropic", etc.
		InputPerTok  float64 `json:"input_cost_per_token"`
		OutputPerTok float64 `json:"output_cost_per_token"`
	}

	// Frontier providers get priority ordering in the response.
	const frontierOrder = "openai|anthropic"
	isFrontier := func(p string) bool {
		return strings.Contains(frontierOrder, strings.ToLower(p))
	}

	var frontier, others []modelEntry

	for _, m := range orResp.Data {
		if filter != "" && !strings.Contains(strings.ToLower(m.ID), strings.ToLower(filter)) &&
			!strings.Contains(strings.ToLower(m.Name), strings.ToLower(filter)) {
			continue
		}

		inputPerTok, err1 := strconv.ParseFloat(m.Pricing.Prompt, 64)
		outputPerTok, err2 := strconv.ParseFloat(m.Pricing.Completion, 64)
		if err1 != nil || err2 != nil {
			continue
		}
		if inputPerTok == 0 && outputPerTok == 0 {
			continue // skip free models
		}

		provider := ""
		if idx := strings.Index(m.ID, "/"); idx > 0 {
			provider = m.ID[:idx]
		}

		entry := modelEntry{
			ModelName:   m.ID,
			DisplayName: m.Name,
			Provider:    provider,
			InputPerTok: inputPerTok,
			OutputPerTok: outputPerTok,
		}
		if isFrontier(provider) {
			frontier = append(frontier, entry)
		} else {
			others = append(others, entry)
		}
	}

	// Build response list: frontier first, then the rest.
	all := append(frontier, others...)
	modelsList := make([]interface{}, 0, len(all))
	for _, e := range all {
		modelsList = append(modelsList, map[string]interface{}{
			"model_name":            e.ModelName,
			"display_name":          e.DisplayName,
			"provider":              e.Provider,
			"input_cost_per_token":  e.InputPerTok,
			"output_cost_per_token": e.OutputPerTok,
		})
	}

	return map[string]interface{}{
		"base":         "USD",
		"models":       modelsList,
		"total_models": len(modelsList),
		"last_fetched": time.Now().UTC().Format(time.RFC3339),
		"metric":       metric,
	}
}

func toFloat64(v interface{}) float64 {
	switch val := v.(type) {
	case float64:
		return val
	case json.Number:
		if f, err := val.Float64(); err == nil {
			return f
		}
		return 0
	default:
		return 0
	}
}


