package costing

import "sort"

// ComputeSumDurations implements Method B — simple sum of all request durations.
// This method overcounts concurrency because it treats every request's duration
// as drawing power independently, even when requests overlap on the same GPU.
//
// Algorithm:
//  1. busySeconds = Σ(duration_ms) / 1000 across all requests.
//  2. busyHours = busySeconds / 3600.
//  3. energyKWh = P_kW × busyHours; powerCost = energyKWh × tariffPerKWh.
//  4. Per-model: each request owns its full duration (trivial allocation).
func ComputeSumDurations(cfg Config, rows []RuntimeRow) (*ConsumptionResult, error) {
	if len(rows) == 0 {
		return emptyResult(cfg.Method), nil
	}

	powerW := effectivePower(cfg)
	if powerW <= 0 {
		return emptyResult(cfg.Method), nil
	}
	powerKW := float64(powerW) / 1000.0

	var busySeconds float64
	for _, r := range rows {
		busySeconds += float64(r.DurationMs) / 1000.0
	}

	busyHours := busySeconds / 3600.0
	tariff := cfg.TariffPerKWh
	if tariff <= 0 {
		tariff = 0.28 // default $/kWh if unconfigured
	}

	energyKWh := powerKW * busyHours
	powerCostUSD := energyKWh * tariff

	// Per-model: each request owns its full duration — group by model.
	modelMap := make(map[string]*ModelAllocation)
	for _, r := range rows {
		reqEnergy := float64(r.DurationMs) / 1000.0 / 3600.0 * powerKW
		reqCost := reqEnergy * tariff

		existing, ok := modelMap[r.Model]
		if !ok {
			existing = &ModelAllocation{Model: r.Model}
			modelMap[r.Model] = existing
		}
		existing.TokensIn += r.TokensIn
		existing.TokensOut += r.TokensOut
		existing.PowerCost += reqCost
		existing.EnergyKwh += reqEnergy
	}

	models := make([]ModelAllocation, 0, len(modelMap))
	for _, ma := range modelMap {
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
