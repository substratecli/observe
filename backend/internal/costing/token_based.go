package costing

import (
	"sort"
)

// defaultEnergyPerTokenWh is the default energy per output token in Wh when
// energyPerTokenWh is not explicitly configured.
// Derived from: ~350 W GPU ÷ ~350 tok/s ≈ 1 W·s/token ≈ 0.000278 Wh/token.
// Using 0.001 Wh/token as a conservative estimate for typical local inference.
const defaultEnergyPerTokenWh = 0.001 // 1 mWh per output token

// ComputeTokenBased implements Method C — a hardware-light approach that ignores
// runtime entirely and estimates energy from total output tokens. This is useful
// when runtime data is unreliable or unavailable.
//
// Algorithm:
//  1. totalOutputTokens = Σ(tokens_out) across all requests.
//  2. energyKWh = totalOutputTokens × energyPerTokenWh / 1_000_000 (per-M scaling).
//     Default energyPerTokenWh is back-solved if not configured.
//  3. powerCost = energyKWh × tariffPerKWh.
func ComputeTokenBased(cfg Config, rows []RuntimeRow) (*ConsumptionResult, error) {
	if len(rows) == 0 {
		return emptyResult(cfg.Method), nil
	}

	var totalTokensOut int64
	modelMap := make(map[string]*ModelAllocation)

	for _, r := range rows {
		totalTokensOut += r.TokensOut

		existing, ok := modelMap[r.Model]
		if !ok {
			existing = &ModelAllocation{Model: r.Model}
			modelMap[r.Model] = existing
		}
		existing.TokensIn += r.TokensIn
		existing.TokensOut += r.TokensOut
	}

	tariff := cfg.TariffPerKWh
	if tariff <= 0 {
		tariff = 0.28 // default $/kWh if unconfigured
	}

	energyPerTokenWh := cfg.EnergyPerTokenWh
	if energyPerTokenWh <= 0 {
		energyPerTokenWh = defaultEnergyPerTokenWh
	}

	// energyKWh = tokens × energyPerTokenWh (Wh) ÷ 1000 (Wh → kWh).
	energyKWh := float64(totalTokensOut) * energyPerTokenWh / 1_000.0
	powerCostUSD := energyKWh * tariff

	models := make([]ModelAllocation, 0, len(modelMap))
	for _, ma := range modelMap {
		if totalTokensOut > 0 {
			ma.PowerCost = powerCostUSD * float64(ma.TokensOut) / float64(totalTokensOut)
			ma.EnergyKwh = energyKWh * float64(ma.TokensOut) / float64(totalTokensOut)
		}
		models = append(models, *ma)
	}
	sort.Slice(models, func(i, j int) bool { return models[i].Model < models[j].Model })

	return &ConsumptionResult{
		LocalPowerCostUsd: powerCostUSD,
		EnergyKwh:         energyKWh,
		Method:            cfg.Method,
		Models:            models,
		TimeSeries:        buildTimeSeriesFromRows(rows, energyKWh, tariff, chooseBuckets(rows)),
	}, nil
}

// max returns the larger of a or b (inline to avoid importing math).
func max(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}
