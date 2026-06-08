package costing

// Package costing implements the three power-cost calculation methodologies
// defined in the Costs & Consumption design document (§4). All computation is
// server-side so the frontend remains presentation-only.

import "time"

// Config holds the user-configured inputs that drive cost estimation.
type Config struct {
	Devices  []Device      `json:"devices"`
	Custom   []CustomDevice `json:"custom,omitempty"`
	PowerBasis string     `json:"power_basis"` // "typicalLoad", "tdp", or "measured"
	TariffPerKWh float64   `json:"tariff_per_kwh"`
	Method     string       `json:"method"` // "mergedIntervals", "sumDurations", or "tokenBased"

	// EnergyPerTokenWh is used only by the tokenBased method. If zero, a
	// back-solved default is applied (see defaultEnergyPerTokenWh constant).
	EnergyPerTokenWh float64 `json:"energy_per_token_wh,omitempty"`

	// IdleWatts and IncludeIdleBaseline are optional energy-tab settings.
	IdleWatts          float64 `json:"idle_watts,omitempty"`
	IncludeIdleBaseline bool    `json:"include_idle_baseline,omitempty"`
}

// Device represents a GPU/accelerator from the hardware catalog.
type Device struct {
	ID           string `json:"id"`
	Vendor       string `json:"vendor"`
	Name         string `json:"name"`
	TdpW         int    `json:"tdp_w"`
	TypicalLoadW int    `json:"typical_load_w"`
	VendorClass  string `json:"vendor_class"`

	// Qty is how many of this device the user has (default 1).
	Qty int `json:"qty,omitempty"`
}

// CustomDevice represents a user-defined GPU not in the catalog.
type CustomDevice struct {
	Name   string `json:"name"`
	Watts  int    `json:"watts"`
}

// RuntimeRow is returned by ListRequestRuntimes — one row per request in the window.
type RuntimeRow struct {
	Model      string    `json:"model"`
	Ts         time.Time `json:"ts"`
	DurationMs int64     `json:"duration_ms"`
	TokensIn   int64     `json:"tokens_in"`
	TokensOut  int64     `json:"tokens_out"`
}

// Interval represents a merged time window during which the GPU is active.
type Interval struct {
	StartMs int64 // Unix ms
	EndMs   int64 // Unix ms
}

// ModelAllocation holds per-model cost breakdown for the consumption response.
type ModelAllocation struct {
	Model         string  `json:"model"`
	TokensIn      int64   `json:"tokens_in"`
	TokensOut     int64   `json:"tokens_out"`
	PowerCost     float64 `json:"power_cost_usd"`
	EnergyKwh     float64 `json:"energy_kwh"`
	ReferenceCost float64 `json:"reference_cost_usd,omitempty"` // equivalent_hosted cost from reference model pricing
	AvoidanceUsd  float64 `json:"avoided_spend_usd,omitempty"`  // savings vs hosted API
	AvoidancePct  float64 `json:"avoided_spend_pct,omitempty"`  // percentage saved
	RefModel      string  `json:"reference_model,omitempty"`    // reference model name for this allocation
}

// ConsumptionResult is the full response structure for GET /api/costs/consumption.
type ConsumptionResult struct {
	ConsumptionPowerUsd  float64           `json:"consumption_power_usd"`
	EnergyKwh            float64           `json:"energy_kwh"`
	BlendedCostPerM      float64           `json:"blended_cost_per_m"`
	ProjectedMonthlyUsd  float64           `json:"projected_monthly_usd"`
	LocalPowerCostUsd    float64           `json:"local_power_cost_usd"`
	EquivalentHostedUsd  float64           `json:"equivalent_hosted_usd"`
	AvoidedSpendUsd      float64           `json:"avoided_spend_usd"`
	AvoidedSpendPercent  float64           `json:"avoided_spend_percent"`
	Method               string            `json:"method"`
	Models               []ModelAllocation `json:"models,omitempty"`
	TimeSeries           []TimePoint       `json:"time_series,omitempty"`
}

// TimePoint is a single data point in the power-cost time series.
type TimePoint struct {
	T        int64   `json:"t"` // Unix timestamp (seconds)
	PowerUsd float64 `json:"power_usd"`
	EnergyKwh float64 `json:"energy_kwh"`
}

// totalTokens returns the sum of tokens_in + tokens_out across all allocations.
func (r *ConsumptionResult) TotalTokens() int64 {
	var total int64
	for _, m := range r.Models {
		total += m.TokensIn + m.TokensOut
	}
	return total
}

// AvoidanceMapping holds per-model reference model mapping for avoided-spend calculation.
type AvoidanceMapping struct {
	Mappings       map[string]string `json:"mappings"`  // localModel -> referenceModel
	DefaultRef     string            `json:"defaultReference"` // fallback when no explicit mapping exists
}

// PricingEntry holds the $/M pricing for a single reference model.
type PricingEntry struct {
	InputPerM   float64 `json:"input_per_m"`   // $ per million input tokens
	OutputPerM  float64 `json:"output_per_m"`  // $ per million output tokens
}

// emptyResult returns a zero-value ConsumptionResult with the given method.
func emptyResult(method string) *ConsumptionResult {
	return &ConsumptionResult{Method: method}
}
