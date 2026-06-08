package api

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"strconv"

	"github.com/substrate-observe/backend/internal/costing"
)

// handleConsumption handles GET /api/costs/consumption?start=&end=
func (h *Handler) handleConsumption(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	startStr := q.Get("start")
	endStr := q.Get("end")

	if startStr == "" || endStr == "" {
		writeErr(w, http.StatusBadRequest, "start and end (unix milliseconds) are required")
		return
	}

	startMs, err := strconv.ParseInt(startStr, 10, 64)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid start parameter: "+err.Error())
		return
	}

	endMs, err := strconv.ParseInt(endStr, 10, 64)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid end parameter: "+err.Error())
		return
	}

	// Build costing config from dashboard_config (includes methodology + hardware)
	config, err := h.buildCostingConfig(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to build costing config: "+err.Error())
		return
	}

	// Query PostgreSQL for request runtimes
	if !h.store.Enabled() {
		writeErr(w, http.StatusServiceUnavailable, "database unavailable — cannot calculate consumption")
		return
	}

	runtimes, err := h.store.ListRequestRuntimes(r.Context(), startMs, endMs)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to query request runtimes: "+err.Error())
		return
	}

	// Calculate consumption using the costing engine based on config.Method
	var result *costing.ConsumptionResult
	switch config.Method {
	case "sumDurations":
		result, err = costing.ComputeSumDurations(*config, runtimes)
	case "tokenBased":
		result, err = costing.ComputeTokenBased(*config, runtimes)
	default: // mergedIntervals is the default and most accurate method
		result, err = costing.ComputeMergedIntervals(*config, runtimes)
	}

	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to calculate consumption: "+err.Error())
		return
	}

	// ---- Read avoidancedSpendMap config & pricing for avoided-spend calculation ----
	allConfig, _ := h.store.GetConfig(r.Context())
	
	var avoidanceMapping costing.AvoidanceMapping
	if rawAvoidance, ok := allConfig["avoidedSpendMap"]; ok {
		avoidanceMapping = costing.BuildAvoidanceMapping(rawAvoidance, allConfig)
	}

	// Normalize mappings for all local models seen in runtimes
	costing.NormalizeAvoidanceMappings(runtimes, avoidanceMapping)

	// Fetch reference model pricing from cache
	pricingData, _ := h.pricingCache.GetData()
	pricing, errPricing := costing.FetchPricingFromCache(pricingData, allConfig)
	if errPricing != nil {
		// Pricing unavailable — proceed without avoided-spend (fields stay zero)
		pricing = make(map[string]costing.PricingEntry)
	}

	// ---- Compute avoided spend across model allocations ----
	avoidanceResult, _ := costing.ComputeAvoidedSpend(runtimes, result.Models, avoidanceMapping, pricing)

	// Build final response — always populate core fields regardless of avoidance availability
	powerCostUsd := result.EnergyKwh * config.TariffPerKWh
	finalResult := &costing.ConsumptionResult{
		Method:              result.Method,
		ConsumptionPowerUsd: powerCostUsd, // headline KPI the frontend reads
		LocalPowerCostUsd:   powerCostUsd,
		EnergyKwh:           result.EnergyKwh,
		Models:              result.Models,
	}

	// Project monthly based on selected window size (independent of avoidance)
	windowHours := float64(endMs-startMs) / 3600000.0
	if windowHours > 0 {
		hoursInMonth := 720.0 // ~30 days
		finalResult.ProjectedMonthlyUsd = math.Round(powerCostUsd*(hoursInMonth/windowHours)*100) / 100
	}

	// Blended $/M tokens (independent of avoidance)
	totalTokens := result.TotalTokens()
	if totalTokens > 0 {
		finalResult.BlendedCostPerM = powerCostUsd / (float64(totalTokens) / 1e6)
	}

	if avoidanceResult != nil {
		finalResult.Models = avoidanceResult.Models // enriched with avoided-spend per model
		finalResult.AvoidedSpendUsd = math.Round(avoidanceResult.AvoidedSpendUsd*100) / 100
		finalResult.AvoidedSpendPercent = math.Round(avoidanceResult.AvoidedSpendPercent*100) / 100
		finalResult.EquivalentHostedUsd = math.Round(avoidanceResult.EquivalentHostedUsd*100) / 100
	}

	for _, tp := range result.TimeSeries {
		tsPoint := costing.TimePoint{
			T:         tp.T,
			PowerUsd:  tp.PowerUsd,
			EnergyKwh: tp.EnergyKwh,
		}
		finalResult.TimeSeries = append(finalResult.TimeSeries, tsPoint)
	}

	writeJSON(w, http.StatusOK, finalResult)
}

// buildCostingConfig reads costing configuration from dashboard_config JSONB and
// returns a costing.Config ready for the consumption engine.
//
// Config keys consumed:
//
//	energy.tariffPerKWh        – float64  electricity tariff in $/kWh
//	energy.idleWatts           – float64  idle baseline power in watts
//	energy.includeIdleBaseline – bool     add idle watts to active-draw total
//	hardware                   – object   { devices, custom, powerBasis }
//	estimation.powerMethod     – string   methodology (primary key)
//	costing.methodology        – string   methodology (legacy fallback)
func (h *Handler) buildCostingConfig(ctx context.Context) (*costing.Config, error) {
	cfg := &costing.Config{
		TariffPerKWh: 0.15, // default $0.15/kWh
		Method:       "mergedIntervals",
		PowerBasis:   "typicalLoad",
	}

	if !h.store.Enabled() {
		return cfg, nil
	}

	allConfig, err := h.store.GetConfig(ctx)
	if err != nil {
		return cfg, nil // return defaults if config read fails
	}

	// ── Tariff ────────────────────────────────────────────────────────────────
	// Key is energy.tariffPerKwh (lowercase h) matching the frontend EnergyTab.
	if rawTariff, ok := allConfig["energy.tariffPerKwh"]; ok {
		var val float64
		if err := json.Unmarshal(rawTariff, &val); err == nil && val > 0 {
			cfg.TariffPerKWh = val
		}
	}

	// ── Hardware devices (Bug 1 fix) ──────────────────────────────────────────
	// The frontend stores the full hardware config as a single JSON object under
	// the "hardware" key using camelCase field names (tdpW, typicalLoadW,
	// vendorClass, powerBasis).  costing.Device uses snake_case JSON tags so we
	// unmarshal via hwConfigJSON/hwDeviceJSON intermediates and copy field-by-field.
	if rawHW, ok := allConfig["hardware"]; ok {
		var hw hwConfigJSON
		if err := json.Unmarshal(rawHW, &hw); err == nil {
			for _, d := range hw.Devices {
				qty := d.Qty
				if qty <= 0 {
					qty = 1
				}
				cfg.Devices = append(cfg.Devices, costing.Device{
					ID:           d.ID,
					Vendor:       d.Vendor,
					Name:         d.Name,
					TdpW:         d.TdpW,
					TypicalLoadW: d.TypicalLoadW,
					VendorClass:  d.VendorClass,
					Qty:          qty,
				})
			}
			cfg.Custom = hw.Custom
			if hw.PowerBasis != "" {
				cfg.PowerBasis = hw.PowerBasis
			}
		}
	}

	// ── Idle-power baseline ───────────────────────────────────────────────────
	if rawIdle, ok := allConfig["energy.idleWatts"]; ok {
		var val float64
		if err := json.Unmarshal(rawIdle, &val); err == nil && val >= 0 {
			cfg.IdleWatts = val
		}
	}
	if rawBaseline, ok := allConfig["energy.includeIdleBaseline"]; ok {
		var val bool
		if err := json.Unmarshal(rawBaseline, &val); err == nil {
			cfg.IncludeIdleBaseline = val
		}
	}

	// ── Methodology (Bug 2 fix) ───────────────────────────────────────────────
	// estimation.powerMethod is the primary key (written by EstimationTab).
	// costing.methodology is kept as a legacy fallback.
	method := ""
	if rawMethod, ok := allConfig["estimation.powerMethod"]; ok {
		_ = json.Unmarshal(rawMethod, &method)
	}
	if method == "" {
		if rawMethod, ok := allConfig["costing.methodology"]; ok {
			_ = json.Unmarshal(rawMethod, &method)
		}
	}
	if method != "" {
		cfg.Method = method
	}

	// ── Energy per output token (tokenBased method) ────────────────────────
	if rawEpt, ok := allConfig["estimation.energyPerTokenWh"]; ok {
		var val float64
		if err := json.Unmarshal(rawEpt, &val); err == nil && val > 0 {
			cfg.EnergyPerTokenWh = val
		}
	}

	// ── Auto-fallback: no hardware → tokenBased with a default energy estimate ──
	// If no GPU devices are configured, mergedIntervals/sumDurations produce zero
	// energy (they need wattage). Switch to tokenBased with a sensible default so
	// the tariff still produces a meaningful estimate even without hardware config.
	// 0.0001 Wh/token ≈ 200 W GPU at ~2000 tok/s — typical LLM inference.
	if len(cfg.Devices) == 0 && len(cfg.Custom) == 0 {
		if cfg.Method == "mergedIntervals" || cfg.Method == "sumDurations" {
			cfg.Method = "tokenBased"
		}
		if cfg.EnergyPerTokenWh == 0 {
			cfg.EnergyPerTokenWh = 0.001 // 1 mWh/token — typical local inference estimate
		}
	}

	return cfg, nil
}

// hwConfigJSON is an intermediate unmarshal target for the "hardware" config key.
// Uses camelCase JSON tags matching the frontend Settings → Hardware tab output.
type hwConfigJSON struct {
	Devices    []hwDeviceJSON         `json:"devices"`
	Custom     []costing.CustomDevice `json:"custom"`
	PowerBasis string                 `json:"powerBasis"`
}

// hwDeviceJSON mirrors one GPU catalog entry as stored by the frontend.
// Field names are camelCase (tdpW, typicalLoadW, vendorClass) matching the
// frontend JSON; we copy into costing.Device (snake_case tags) field-by-field.
type hwDeviceJSON struct {
	ID           string `json:"id"`
	Vendor       string `json:"vendor"`
	Name         string `json:"name"`
	TdpW         int    `json:"tdpW"`
	TypicalLoadW int    `json:"typicalLoadW"`
	VendorClass  string `json:"vendorClass"`
	Qty          int    `json:"qty"`
}

// getConfigValue reads a value from dashboard_config or returns the default.
func (h *Handler) getConfigValue(key string, ctx context.Context, defaultVal string) string {
	if h.store == nil || !h.store.Enabled() {
		return defaultVal
	}

	allConfig, err := h.store.GetConfig(ctx)
	if err != nil {
		return defaultVal
	}

	raw, ok := allConfig[key]
	if !ok {
		return defaultVal
	}

	var val string
	if err := json.Unmarshal(raw, &val); err == nil {
		return val
	}

	var num float64
	if err := json.Unmarshal(raw, &num); err == nil {
		return strconv.FormatFloat(num, 'f', -1, 64)
	}

	return defaultVal
}
