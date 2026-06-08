package costing

import (
	"encoding/json"
	"math"
	"sort"
	"strconv"
)

// ComputeAvoidedSpend calculates avoided spend for all models using reference model pricing.
// Formula per design doc §3:
//   referenceCost = (tokensIn/1e6) * refInputPerM + (tokensOut/1e6) * refOutputPerM
//   avoided       = referenceCost - localPowerCost
//   reductionPct  = avoided / referenceCost * 100
func ComputeAvoidedSpend(rows []RuntimeRow, modelAllocs []ModelAllocation, mapping AvoidanceMapping, pricing map[string]PricingEntry) (*ConsumptionResult, error) {
	if len(modelAllocs) == 0 || len(pricing) == 0 {
		return nil, nil // No data for avoided spend calculation
	}

	totalReferenceCost := 0.0
	totalAvoidanceUsd := 0.0
	totalTokensIn := int64(0)
	totalTokensOut := int64(0)

	mappedModels := make(map[string]bool)
	for _, alloc := range modelAllocs {
		refModel := resolveRefModel(alloc.Model, mapping)
		p, ok := pricing[refModel]
		if !ok {
			continue // No pricing for this reference model — skip
		}

		totalTokensIn += alloc.TokensIn
		totalTokensOut += alloc.TokensOut

		refCost := (float64(alloc.TokensIn) / 1e6) * p.InputPerM +
			(float64(alloc.TokensOut) / 1e6) * p.OutputPerM

		avoidance := math.Max(refCost-alloc.PowerCost, 0) // Never negative

		// Update the allocation with avoided-spend data
		for i := range modelAllocs {
			if modelAllocs[i].Model == alloc.Model {
				modelAllocs[i].ReferenceCost += refCost
				modelAllocs[i].AvoidanceUsd += avoidance
				modelAllocs[i].RefModel = refModel
				mappedModels[alloc.Model] = true
			}
		}

		totalReferenceCost += refCost
		totalAvoidanceUsd += avoidance
	}

	result := &ConsumptionResult{
		EquivalentHostedUsd: totalReferenceCost,
		AvoidedSpendUsd:     totalAvoidanceUsd,
		Method:              "", // caller sets this
		Models:              modelAllocs,
	}

	if totalTokensIn+totalTokensOut > 0 && totalReferenceCost > 0 {
		result.AvoidedSpendPercent = totalAvoidanceUsd / totalReferenceCost * 100
	}

	return result, nil
}

// resolveRefModel returns the reference model name for a local model using the mapping.
func resolveRefModel(localModel string, mapping AvoidanceMapping) string {
	if ref, ok := mapping.Mappings[localModel]; ok {
		return ref
	}
	if mapping.DefaultRef != "" {
		return mapping.DefaultRef
	}
	return localModel // Fallback: treat local model as its own reference (zero avoided spend)
}

// BuildAvoidanceMapping reads the avoidedSpendMap config from dashboard_config JSONB.
func BuildAvoidanceMapping(rawConfig []byte, allConfig map[string]json.RawMessage) AvoidanceMapping {
	if rawConfig == nil || len(allConfig) == 0 {
		return AvoidanceMapping{DefaultRef: "openai/gpt-4o"} // Default fallback
	}

	var mapping AvoidanceMapping
	if err := json.Unmarshal(rawConfig, &mapping); err != nil {
		return AvoidanceMapping{DefaultRef: "openai/gpt-4o"}
	}

	if mapping.DefaultRef == "" {
		mapping.DefaultRef = "openai/gpt-4o"
	}
	if mapping.Mappings == nil {
		mapping.Mappings = make(map[string]string)
	}

	return mapping
}

// FetchPricingFromCache retrieves reference model pricing from the OpenRouter pricing cache.
// OpenRouter format: {"data":[{"id":"openai/gpt-4o","pricing":{"prompt":"0.0000025","completion":"0.00001"}}]}
func FetchPricingFromCache(pricingData []byte, allConfig map[string]json.RawMessage) (map[string]PricingEntry, error) {
	pricing := make(map[string]PricingEntry)

	// Read manual overrides first (these win over fetched data).
	var modelPricing ConfigModelPricing
	if rawMp, ok := allConfig["modelPricing"]; ok {
		if err := json.Unmarshal(rawMp, &modelPricing); err == nil && len(modelPricing.Overrides) > 0 {
			for model, override := range modelPricing.Overrides {
				pricing[model] = PricingEntry{
					InputPerM:  override.InputPerM,
					OutputPerM: override.OutputPerM,
				}
			}
		}
	}

	// Parse OpenRouter response format.
	var orResp struct {
		Data []OpenRouterPricingEntry `json:"data"`
	}
	if err := json.Unmarshal(pricingData, &orResp); err != nil {
		return pricing, nil // Return overrides only on parse failure
	}

	for _, m := range orResp.Data {
		if _, exists := pricing[m.ID]; exists {
			continue // Manual override already set — keep it
		}
		inputPerToken, err1 := strconv.ParseFloat(m.Pricing.Prompt, 64)
		outputPerToken, err2 := strconv.ParseFloat(m.Pricing.Completion, 64)
		if err1 != nil || err2 != nil || (inputPerToken == 0 && outputPerToken == 0) {
			continue // Skip unparseable or free models
		}
		pricing[m.ID] = PricingEntry{
			InputPerM:  inputPerToken * 1e6, // per-token → $/M tokens
			OutputPerM: outputPerToken * 1e6,
		}
	}

	return pricing, nil
}

// OpenRouterPricingEntry is one model from OpenRouter's /api/v1/models response.
type OpenRouterPricingEntry struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Pricing struct {
		Prompt     string `json:"prompt"`     // cost per token, as decimal string
		Completion string `json:"completion"` // cost per token, as decimal string
	} `json:"pricing"`
}

// ConfigModelPricing represents the modelPricing config namespace from dashboard_config.
type ConfigModelPricing struct {
	Source     string            `json:"source"`      // "litellm" | "manual"
	Overrides  map[string]struct{ InputPerM, OutputPerM float64 } `json:"overrides"`
	LastFetched string          `json:"lastFetched"`
}

// NormalizeAvoidanceMappings ensures all local models in rows have mappings.
func NormalizeAvoidanceMappings(rows []RuntimeRow, mapping AvoidanceMapping) {
	if mapping.Mappings == nil {
		mapping.Mappings = make(map[string]string)
		return
	}

	seen := make(map[string]bool)
	for _, row := range rows {
		if !seen[row.Model] {
			seen[row.Model] = true
			if _, hasMapping := mapping.Mappings[row.Model]; !hasMapping && mapping.DefaultRef != "" {
				mapping.Mappings[row.Model] = mapping.DefaultRef
			}
		}
	}
}

// SortModelAllocationsByAvoidance sorts model allocations by avoided spend descending.
func SortModelAllocationsByAvoidance(allocs []ModelAllocation) {
	sort.Slice(allocs, func(i, j int) bool {
		return allocs[i].AvoidanceUsd > allocs[j].AvoidanceUsd
	})
}
