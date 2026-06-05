# Models Screen — Design Specification

## Overview

The Models screen (`/models`) displays per-model usage analytics and load distribution across all LLM models managed by LiteLLM. This document covers the data sources, merge strategy, API contracts, and frontend integration.

---

## 1. Model Discovery — Multi-Source Union

Models are discovered from three independent sources. All sets are unioned, deduplicated, sorted alphabetically, and returned as a flat list. No source is required — if one fails or returns empty, data from other sources still populates the UI.

| Source | Method | Endpoint / Query | What It Provides |
|--------|--------|-----------------|-----------------|
| **Prometheus** (live) | Label values API | `GET /api/v1/label/model/values` | Distinct `model` label values seen in metric scrapes. Models only appear after they've produced at least one metric sample. |
| **LiteLLM Proxy** (configured) | HTTP GET | `GET {LITELLM_URL}/v1/models` → extract `"id"` from each `"data"` entry | All models registered in LiteLLM config (even if never queried yet). Response shape: `{"object":"list","data":[{"id":"gpt-4",...},...]}`. |
| **PostgreSQL** (historical) | SQL query | `SELECT DISTINCT model FROM request_logs WHERE model IS NOT NULL AND model != '' LIMIT 500` | Historical model names captured by the LiteLLM spend-log poller. Provides coverage for periods when Prometheus may not have scraped yet. |

### Merge Strategy

```
1. Fetch all three sources concurrently (context timeout: 5s each).
2. Collect into a set<string> (deduplication key = exact model name string).
3. Sort alphabetically ascending.
4. Return as {"models": ["model-a", "model-b", ...]}.
```

If any source fails, log the error but continue with data from remaining sources. The frontend should never see an empty list if at least one source is reachable.

### Error Degradation

| Source | Failure Behavior |
|--------|-----------------|
| Prometheus unavailable | Continue with LiteLLM + PostgreSQL models only |
| LiteLLM /v1/models unreachable (e.g., proxy down) | Continue with Prometheus + PostgreSQL models only |
| PostgreSQL disconnected | Continue with Prometheus + LiteLLM models only |
| All three fail | Return `503 {"error": "no model source available"}` |

---

## 2. Per-Model Load Distribution — Percentage Calculation

The **model load distribution** visualizes each model's share of total compute workload as a percentage of tokens processed.

### Why Tokens (Not Requests)

Some models handle many small requests while others handle few large ones. Token volume better reflects actual computational work:
- Model A: 100 requests × 500 input + 100 output = 51,000 total tokens
- Model B: 2 requests × 20,000 input + 5,000 output = 50,000 total tokens

Model A would appear "busier" by request count (100 vs 2) but both models processed roughly equal token volume. Using **total tokens** normalizes the comparison.

### Formula

```
For each model M:
  M.totalTokens = M.tokensIn + M.tokensOut
  totalAllModels = Σ(M.totalTokens for all M)
  M.loadPercent = (M.totalTokens / totalAllModels) × 100
```

If `totalAllModels == 0` (no data), set all `loadPercent` values to `0`.

### Backend Implementation (`/api/models/rollup`)

The existing `handleModelsRollup()` in `backend/api/models_rollup.go` already computes per-model metrics from Prometheus. Enrich it with a post-processing step:

1. Collect all rows (current logic).
2. Compute `grandTotalTokens = sum of (tokensIn + tokensOut) across all models`.
3. For each row, add `%share`:
   ```go
   if grandTotalTokens > 0 {
       row.LoadPercent = float64(row.TokensIn+row.TokensOut) / grandTotalTokens * 100
   }
   ```
4. Sort by `LoadPercent` descending (busiest share first).
5. Return the enriched rows.

### Response Shape

```json
{
  "models": [
    {
      "model": "gpt-4",
      "requests": 1250,
      "tokensIn": 62500000,
      "tokensOut": 8750000,
      "tps": 12.3,
      "ttft": 0.45,
      "errRate": 0.02,
      "spend": 12.50,
      "loadPercent": 87.3   // NEW: percentage of total tokens processed
    },
    {
      "model": "lm-studio/local-copilot",
      "requests": 45,
      "tokensIn": 9000000,
      "tokensOut": 1200000,
      "tps": 8.7,
      "ttft": 0.12,
      "errRate": 0.0,
      "spend": 0.00,
      "loadPercent": 12.7
    }
  ]
}
```

---

## 3. API Contracts

### `GET /api/models` — Model Name List

Returns all distinct model names from the three sources (union).

**Request:**
```
GET /api/models?sources=prometheus,litellm,postgres
```

Query parameter `sources` is optional — comma-separated subset of `prometheus`, `litellm`, `postgres`. Default = all three.

**Response:**
```json
{
  "models": ["claude-sonnet-4-20250514", "gpt-4", "lm-studio/local-copilot"]
}
```

### `GET /api/models/rollup?start=<unix>&end=<unix>` — Per-Model Analytics

Returns per-model KPI rollups with load distribution percentages.

**Request:**
```
GET /api/models/rollup?start=1749081600&end=1749168000
```

**Response:**
```json
{
  "models": [
    {
      "model": "...",
      "requests": <float>,
      "tokensIn": <float>,
      "tokensOut": <float>,
      "tps": <float>,
      "ttft": <float>,     // mean TTFT in seconds
      "errRate": <float>,   // 0..1 fraction of failed requests
      "spend": <float>,     // USD
      "loadPercent": <float>  // NEW: % of total token volume (0-100)
    }
  ]
}
```

---

## 4. Frontend Integration

### ModelsScreen (`frontend/src/screens/ModelsScreen.tsx`)

The screen currently renders mock data when `!modelsError && modelNames.length > 0` is false. With multi-source discovery, this condition will be true much more often — the screen automatically switches to real mode.

#### Model Picker Chips (top bar)
- Populated from `GET /api/models`.
- Each chip shows: colored dot + model name + short stats (requests count).
- Active filter passes selected model as label selector to rollup query.

#### Model Load Distribution Panel
- Fetches `GET /api/models/rollup` with current time range.
- Renders each model as a horizontal bar (`BarRow`) with:
  - Model name + colored dot (left)
  - Bar fill proportional to `loadPercent` of total width
  - Percentage label on the right (e.g., "87.3%")
  - Tooltip showing raw tokensIn/tokensOut/requests
- Sorted descending by `loadPercent`.

#### Per-Model Breakdown Table
- Uses rollup data rows directly (no mock fallback needed).
- Columns: Model, Requests, Tokens In/Out, TPS, TTFT, Error %, Spend.
- Sortable by any column.

---

## 5. Implementation Notes

### Backend Changes Required

| File | Change |
|------|--------|
| `backend/internal/litellm/litellm.go` | Add `ListModels(ctx) ([]string, error)` method that calls `/v1/models` and extracts `"id"` fields. |
| `backend/api/prometheus.go` | Add `litellm *Client` + `dbStore *sql.DB` to Handler struct. Add setter methods. Update `RegisterRoutes`. |
| `backend/api/models.go` | Rewrite `handleModels()` to fetch from all three sources concurrently, merge sets, return sorted list. |
| `backend/api/models_rollup.go` | Post-process rows: compute `loadPercent = (tokensIn+tokensOut) / grandTotal * 100`, sort by loadPercent desc. |
| `backend/main.go` | Pass LiteLLM URL and DB store to API handler during construction. |

### Frontend Changes Required

| File | Change |
|------|--------|
| `frontend/src/screens/ModelsScreen.tsx` | Wire to real rollup data from `/api/models/rollup`. Render load distribution bars using `loadPercent`. Keep mock fallback for error states. |
| `frontend/src/lib/api.ts` | Add `fetchModelRollup(range)` helper function calling the rollup endpoint. |

### Testing Approach

1. **Unit tests:** Test merge logic in isolation (empty sources, partial failures, deduplication).
2. **Integration test:** Verify `/api/models` returns non-empty list when LiteLLM is registered.
3. **E2E test:** Models screen renders real chips/bars instead of mock data markers.

---

## 6. Edge Cases & Considerations

### Model Name Normalization
- Prometheus labels, LiteLLM model IDs, and PostgreSQL stored names may differ slightly (e.g., `gpt-4` vs `gpt-4-turbo`). These are treated as distinct models — no fuzzy matching.
- Empty strings from any source are filtered out during merge.

### Performance
- All three sources fetched concurrently with 5s context timeout each.
- PostgreSQL query has `LIMIT 500` to prevent unbounded results on very active instances.
- Final sort is O(n log n) where n ≤ total unique models (typically <100).

### Future Extensibility
- The `sources` query parameter on `/api/models` allows clients to opt out of specific sources if needed.
- Model metadata (display names, pricing tiers, provider info) can be added later via config or enrichment from LiteLLM's model card data.

---

## Appendix: Prometheus Label vs LiteLLM /v1/models Comparison

| Aspect | Prometheus Labels | LiteLLM /v1/models |
|--------|------------------|-------------------|
| **Data freshness** | Current scrape window only | Always current (config-based) |
| **Models included** | Only those that have produced metrics | All registered models, including never-queried |
| **Metadata available** | None (just the label string) | `id`, `object`, `created`, `owned_by` |
| **Reliability** | Depends on Prometheus scrape health | Depends on LiteLLM proxy availability |
| **Use case** | Live metrics for models that are actually in use | Complete inventory of configured models |

This complementary relationship is why both sources (plus PostgreSQL history) are needed for a complete model picture.
