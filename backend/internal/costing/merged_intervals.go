package costing

import (
	"sort"
)

// ComputeMergedIntervals implements Method A — merge overlapping request windows
// into a union duration. This is the most accurate method for concurrency because
// it treats concurrent requests as drawing power once from the same GPU.
//
// Algorithm:
//  1. Sort all requests by start time (ts_ms).
//  2. Merge overlapping [start, end) intervals into a set of non-overlapping windows.
//  3. activeSeconds = Σ(merged_end - merged_start) / 1000.
//  4. activeHours = activeSeconds / 3600.
//  5. energyKWh = P_kW × activeHours; powerCost = energyKWh × tariffPerKWh.
//  6. Per-model allocation: split each merged interval's energy across requests
//     weighted by their share of duration_ms within that interval.
func ComputeMergedIntervals(cfg Config, rows []RuntimeRow) (*ConsumptionResult, error) {
	if len(rows) == 0 {
		return emptyResult(cfg.Method), nil
	}

	powerW := effectivePower(cfg) // watts
	if powerW <= 0 {
		return emptyResult(cfg.Method), nil
	}
	powerKW := float64(powerW) / 1000.0

	// Build intervals from requests.
	intervals := make([]Interval, 0, len(rows))
	for _, r := range rows {
		startMs := r.Ts.UnixMilli()
		endMs := startMs + int64(r.DurationMs)
		if endMs > startMs { // guard against zero/negative duration
			intervals = append(intervals, Interval{StartMs: startMs, EndMs: endMs})
		}
	}

	// Sort by start time, then by end time descending (merge longer first).
	sort.Slice(intervals, func(i, j int) bool {
		if intervals[i].StartMs != intervals[j].StartMs {
			return intervals[i].StartMs < intervals[j].StartMs
		}
		return intervals[i].EndMs > intervals[j].EndMs
	})

	// Merge overlapping intervals.
	merged := mergeIntervals(intervals)
	totalActiveSeconds := float64(0)
	for _, m := range merged {
		totalActiveSeconds += float64(m.EndMs-m.StartMs) / 1000.0
	}

	activeHours := totalActiveSeconds / 3600.0
	energyKWh := powerKW * activeHours
	tariff := cfg.TariffPerKWh
	if tariff <= 0 {
		tariff = 0.28 // default $/kWh if unconfigured
	}
	powerCostUSD := energyKWh * tariff

	// Per-model allocation: walk merged intervals and attribute energy to each
	// request proportional to its duration_ms within the interval it belongs to.
	modelAllocations := allocateMerged(merged, rows, powerKW, tariff)

	// Aggregate per model.
	modelMap := make(map[string]*ModelAllocation)
	for _, ma := range modelAllocations {
		existing, ok := modelMap[ma.Model]
		if !ok {
			existing = &ModelAllocation{Model: ma.Model}
			modelMap[ma.Model] = existing
		}
		existing.PowerCost += ma.PowerCost
		existing.EnergyKwh += ma.EnergyKwh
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
		TimeSeries:        buildTimeSeriesFromIntervals(merged, energyKWh, tariff, chooseBuckets(rows)),
	}, nil
}

// mergeIntervals takes a sorted slice of intervals and returns non-overlapping
// merged intervals (union). Based on the classic interval-merging algorithm.
func mergeIntervals(intervals []Interval) []Interval {
	if len(intervals) == 0 {
		return nil
	}

	result := []Interval{intervals[0]}
	for i := 1; i < len(intervals); i++ {
		last := &result[len(result)-1]
		curr := intervals[i]

		// Overlapping or adjacent — extend the last interval.
		if curr.StartMs <= last.EndMs {
			if curr.EndMs > last.EndMs {
				last.EndMs = curr.EndMs
			}
		} else {
			result = append(result, curr)
		}
	}
	return result
}

// allocateMerged distributes energy cost across requests based on their share of
// duration_ms within each merged interval. This prevents double-charging concurrent
// requests because the merged interval's energy is split among all active requests.
func allocateMerged(merged []Interval, rows []RuntimeRow, powerKW float64, tariffPerKWh float64) []ModelAllocation {
	allocations := make([]ModelAllocation, 0, len(rows))

	for _, m := range merged {
		if m.EndMs <= m.StartMs {
			continue
		}

		// Find requests active in this interval.
		var totalDuration int64
		var activeRequests []RuntimeRow
		for _, r := range rows {
			reqStart := r.Ts.UnixMilli()
			reqEnd := reqStart + int64(r.DurationMs)
			if reqStart < m.EndMs && reqEnd > m.StartMs {
				activeRequests = append(activeRequests, r)
				totalDuration += r.DurationMs
			}
		}

		if totalDuration == 0 || len(activeRequests) == 0 {
			continue
		}

		intervalHours := float64(m.EndMs-m.StartMs) / 3_600_000.0 // ms → h
		intervalEnergyKWh := powerKW * intervalHours
		intervalCostUSD := intervalEnergyKWh * tariffPerKWh

		for _, r := range activeRequests {
			share := float64(r.DurationMs) / float64(totalDuration)
			allocations = append(allocations, ModelAllocation{
				Model:     r.Model,
				TokensIn:  r.TokensIn,
				TokensOut: r.TokensOut,
				PowerCost: intervalCostUSD * share,
				EnergyKwh: intervalEnergyKWh * share,
			})
		}
	}

	return allocations
}

// effectivePower returns the effective power draw in watts from config.
func effectivePower(cfg Config) int {
	powerW := 0
	for _, d := range cfg.Devices {
		watts := d.TypicalLoadW
		if cfg.PowerBasis == "tdp" {
			watts = d.TdpW
		} else if cfg.PowerBasis == "measured" && d.TypicalLoadW > 0 {
			// Measured falls back to typical load if no separate measured value is stored.
			watts = d.TypicalLoadW
		}
		qty := d.Qty
		if qty <= 0 {
			qty = 1
		}
		powerW += watts * qty
	}

	for _, c := range cfg.Custom {
		powerW += c.Watts
	}

	return powerW
}
