# PostgreSQL Architecture — Hybrid Historical Layer for Substrate Observe

## Scope of this document

This is the **hybrid architecture** cut of the historical-data strategy. It ships two complementary pipelines instead of one:

- **Pipeline A (Prometheus → metrics_hourly):** Hourly rollup job that queries Prometheus every hour, computes additive sums, UPSERTs into `metrics_hourly` for long-range historical reporting.
- **Pipeline B (LiteLLM spend-logs → request_logs enhanced):** Per-request enrichment of the existing `request_logs` table with tool-call details (JSONB), VRAM estimates, and context metadata — populated by the LiteLLM poller every 30s plus optional custom callbacks.

The hybrid approach solves a single architectural tension: **hourly rollups lose per-request granularity**, while **per-request capture without rollups lacks efficient long-range aggregation**. This design keeps both.

**What this version delivers:**
1. Hourly `metrics_hourly` table — additive sums for historical reporting (same as the previous MVP design, unchanged in spirit).
2. Enhanced `request_logs` table — per-request detail with JSONB tool calls, VRAM estimates, context length, and system prompt tokens.
3. Dual-source history API (`GET /api/history`) that explicitly routes: recent window → Prometheus via Go proxy; beyond retention → PostgreSQL rollups; drill-down → `request_logs`.

**Deferred to post-MVP (§8):** GPU/VRAM from nvidia_gpu_exporter, historical percentiles, alerting, anomaly detection, partitioning.

---

## Design Rationale

Substrate Observe sits between **Prometheus** (real-time, short-lived time-series) and the user's need for **persistent historical analysis**. Prometheus retention is typically 15–30 days; usage trends need to survive for months. PostgreSQL provides durable storage for long-term trends without trying to be a metrics engine.

### Why two pipelines instead of one?

| Concern | Rollup-only (Pipeline A) | Per-request-only (Pipeline B) | Hybrid (A + B) |
|---------|--------------------------|-------------------------------|----------------|
| Historical reporting efficiency | ✅ Excellent — one row/hour/model | ❌ Poor — millions of rows to aggregate | ✅ Both: rollups for charts, per-request for drill-down |
| Per-request detail (job history) | ❌ Impossible — aggregates only | ✅ Complete — every request preserved | ✅ `request_logs` provides it; rollups don't interfere |
| Tool-call tracking | ❌ Not expressible in hourly bucket | ✅ JSONB column captures full tool arrays | ✅ Both: per-tool breakdowns from logs, aggregate counts from rollups |
| VRAM statistics | ❌ No model-level VRAM data source | ✅ Estimate at request time (model + context) | ✅ Same; rollups get daily averages derived from per-request estimates |
| Storage efficiency | ✅ Tiny — ~24 rows/model/day | ⚠️ Moderate — N requests/day, but Postgres handles millions fine | ✅ Best: rollups stay tiny; logs grow linearly with request volume (acceptable) |
| Graceful degradation | ✅ Prometheus down → rollup pauses; history still works | ✅ LiteLLM down → poller skips; existing rows serve dashboards | ✅ Both degrade independently |

### The core principle: store additive quantities, derive ratio at read time

> **Store sums and counts. Never store pre-computed averages, rates, or percentiles.**

You cannot average an average, you cannot roll up a rate, and you cannot aggregate a percentile. But sums are associative — so if you store the additive *components* (token totals, summed durations, request counts), you can re-derive throughput, mean latency, error rate, and cache efficiency at any granularity (hour → day → month), and they will always match the live KPI math exactly.

---

## Architecture Overview

```
┌──────────────┐   scrape    ┌─────────────┐     poll hourly    ┌──────────────┐
│  LiteLLM     │ ──────────► │ Prometheus   │ ─────────────────► │ metrics_hourly│
│  Proxy       │             │ (real-time)  │                    │ (rollup only) │
│              │             │ retention    │                    └──────────────┘
│ spend-logs   │             │ ~30 days     │  query for rollup  ▲
└──────┬───────┘             └──────┬──────┘                   (additive sums)
       │                           │
       │ poll /spend/logs          │
       ▼                           │
┌─────────────┐                    │
│ PostgreSQL   │◄─────────────────┘
│ request_logs │  per-request detail
│ (enhanced)   │  + JSONB tool calls
│              │  + VRAM estimates
└─────────────┘

Query routing:
  Recent window (≤ retention) → Prometheus via /api/metrics, /api/summary
  Historical (> retention)    → metrics_hourly via /api/history
  Drill-down (any time)       → request_logs via /api/requests
```

### Data Flow Summary

| Direction | Source → Destination | Mechanism | Frequency |
|-----------|---------------------|-----------|-----------|
| **Rollup** | Prometheus → PostgreSQL `metrics_hourly` | Hourly job: `increase()` over closed hour → UPSERT | Every hour, on the hour |
| **Per-request** | LiteLLM `/spend/logs` → PostgreSQL `request_logs` (enhanced) | Poller every 30s; maps SpendLog → RequestLog with enrichment | Every 30 seconds |
| **Live query** | Frontend (live screens) → Go Backend → Prometheus | `GET /api/metrics`, `GET /api/summary` (existing) | On-demand, polling |
| **History query** | Frontend (reporting screen) → Go Backend → PostgreSQL | `GET /api/history` (new) — queries `metrics_hourly` | On-demand |
| **Drill-down** | Frontend (job history/JobDrawer) → Go Backend → PostgreSQL | `GET /api/requests` (existing, enhanced schema) | On-demand |

### Layered Query Routing

The frontend chooses the data layer explicitly by *which screen you're on* — no transparent retention-boundary routing:

| Screen | Primary Source | Reason |
|--------|---------------|--------|
| Overview KPIs | Prometheus (`/api/summary`) | Real-time, within retention |
| Live Stream | Prometheus (`/api/summary` polled 5s) | Must be live |
| Models Breakdown | Prometheus (`/api/models/rollup`) + `metrics_hourly` for history | Both sources: recent from Prometheus, historical from rollups |
| Job History | PostgreSQL `request_logs` (via `/api/requests`) | Needs per-request granularity — Prometheus can't provide this |
| Tool Usage | PostgreSQL `request_logs` JSONB tools column (`/api/tools`) | Needs tool-call detail — only in per-request logs |
| VRAM Stats | PostgreSQL `request_logs` estimated_vram_gb + `metrics_hourly` daily averages (new `/api/vram`) | Estimate at request time; rollup for trends |
| Costs & Consumption | Prometheus (`/api/summary` spend) + `metrics_hourly` cost_usd | Both: live from Prometheus, historical from rollups |

There is **no transparent retention-boundary router**. Each store is queried directly by the views that need it. This removes the most bug-prone code path (format masquerading at boundary conditions).

---

## 1. Schema Design

### 1.1 The core principle: store additive quantities, derive ratio at read time

(See §Design Rationale above — this rule applies to both tables.)

### 1.2 Hourly Rollup Table (`metrics_hourly`) — Pipeline A

The single table for historical reporting. One row per (hour, model). Every column is additive.

```sql
CREATE TABLE IF NOT EXISTS metrics_hourly (
    bucket          TIMESTAMPTZ NOT NULL,   -- start of the hour (UTC)
    model_name      TEXT        NOT NULL,

    -- additive token counts
    input_tokens    BIGINT NOT NULL DEFAULT 0,
    output_tokens   BIGINT NOT NULL DEFAULT 0,
    cached_tokens   BIGINT NOT NULL DEFAULT 0,

    -- additive durations (the denominators for derived rates)
    gen_seconds     DOUBLE PRECISION NOT NULL DEFAULT 0,  -- Σ generation time (api_latency − ttft)
    prefill_seconds DOUBLE PRECISION NOT NULL DEFAULT 0,  -- Σ prefill time (≈ ttft)
    latency_ms_sum  DOUBLE PRECISION NOT NULL DEFAULT 0,  -- Σ total request latency (for mean)
    ttft_ms_sum     DOUBLE PRECISION NOT NULL DEFAULT 0,  -- Σ TTFT (for mean)

    -- additive counts
    request_count   BIGINT NOT NULL DEFAULT 0,
    errors          BIGINT NOT NULL DEFAULT 0,

    -- notional / cost-avoided
    cost_usd        NUMERIC(14,6) NOT NULL DEFAULT 0,

    CONSTRAINT chk_hourly_cost CHECK (cost_usd >= 0),
    PRIMARY KEY (bucket, model_name)
);

CREATE INDEX IF NOT EXISTS idx_hourly_bucket ON metrics_hourly (bucket DESC);
```

**What changed from the previous design:** Schema is unchanged. The hybrid approach keeps `metrics_hourly` exactly as designed in the MVP — additive sums only, no ratios, no percentiles.

### 1.3 Enhanced Per-Request Table (`request_logs`) — Pipeline B (Enhanced)

The existing `request_logs` table is **enhanced** with richer per-request telemetry. This was already partially implemented; this design specifies the full schema:

```sql
CREATE TABLE IF NOT EXISTS request_logs (
    id                  TEXT PRIMARY KEY,           -- LiteLLM request_id (unique)
    ts                  TIMESTAMPTZ NOT NULL,       -- request start time
    client              TEXT NOT NULL DEFAULT '',   -- end_user / user / api_key
    model               TEXT NOT NULL DEFAULT '',   -- model name
    call_type           TEXT NOT NULL DEFAULT '',   -- chat | completion | embed
    tokens_in           BIGINT NOT NULL DEFAULT 0,  -- prompt tokens
    tokens_out          BIGINT NOT NULL DEFAULT 0,  -- completion tokens
    system_prompt_tokens BIGINT NOT NULL DEFAULT 0, -- [NEW] prompt tokens reserved for system message
    ttft_ms             DOUBLE PRECISION NOT NULL DEFAULT 0,  -- time to first token (from live telemetry, not spend logs)
    duration_ms         DOUBLE PRECISION NOT NULL DEFAULT 0,  -- total request duration

    -- [NEW] Tool-call details as JSONB array
    tools               JSONB NOT NULL DEFAULT '[]',   -- [{"name":"search_code","calls":3,"avg_latency_ms":450}, ...]
    tool_call_count     INTEGER NOT NULL DEFAULT 0,    -- total invocations across all tools

    -- [NEW] VRAM estimate (computed at insert time from model metadata)
    estimated_vram_gb   DOUBLE PRECISION NOT NULL DEFAULT 0,  -- estimated GPU memory used
    context_length      INTEGER NOT NULL DEFAULT 0,           -- actual context window length sent to model

    status              TEXT NOT NULL DEFAULT 'ok',   -- ok | error | timeout
    spend               DOUBLE PRECISION NOT NULL DEFAULT 0,  -- USD (from LiteLLM)
    feedback            JSONB NOT NULL DEFAULT 'null',  -- [FUTURE] user feedback / ratings

    INDEX idx_request_logs_ts DESC ON request_logs (ts DESC),
    INDEX idx_request_logs_model ON request_logs (model),
    INDEX idx_request_logs_client ON request_logs (client)
);
```

**Key differences from the existing schema:**

| Field | Old Type | New Type | Rationale |
|-------|----------|----------|-----------|
| `tools` | `INTEGER` (count only) | `JSONB NOT NULL DEFAULT '[]'` | Full tool-call detail: name, invocation count, latency per tool. JSONB enables Postgres-native query operators for filtering by specific tools. |
| `tool_call_count` | N/A | `INTEGER NOT NULL DEFAULT 0` | Denormalized total for fast aggregation (avoid SUM(jsonb_array_length) on large scans). |
| `system_prompt_tokens` | N/A | `BIGINT NOT NULL DEFAULT 0` | Separated from `tokens_in` to compute effective prompt ratio — useful cost analysis since system prompts are cached differently. |
| `estimated_vram_gb` | N/A | `DOUBLE PRECISION NOT NULL DEFAULT 0` | VRAM estimate computed at insert time (see §7 for formula). Enables per-request VRAM drill-down and daily averages in rollups. |
| `context_length` | N/A | `INTEGER NOT NULL DEFAULT 0` | Actual context sent to model. Needed for VRAM correlation (larger context = more KV cache = more VRAM). |

### 1.4 Existing tables (unchanged)

The MVP adds exactly zero new config tables and enhances one existing table:

1. `dashboard_config` — user settings (unchanged)
2. `saved_queries` — named metric queries with JSONB filters (unchanged)
3. `config_changes` — config audit log (unchanged)
4. ~~request_logs~~ → **enhanced** `request_logs` (new columns added; existing columns unchanged, additive migration only)

Migration is fully additive and idempotent via `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`. No data loss.

### 1.5 Retention

| Table | Retention | Storage Growth | Cleanup |
|-------|-----------|----------------|---------|
| `metrics_hourly` | Indefinite (MVP) | ~24 rows/model/day ≈ negligible (< 10 MB/model/year) | None needed for MVP |
| `request_logs` | Indefinite (MVP) | N requests/day × row size. At 10K req/hr across 5 models ≈ 1.2M rows/month ≈ ~500MB with JSONB tools. Acceptable for MVP. | Post-MVP: consider partitioning by month on `ts` or retention policy after 90 days based on storage budget |

---

## 2. Pipeline A — Hourly Rollup Job

### 2.1 Responsibility

A single background goroutine in the Go backend runs once per hour, queries Prometheus for additive totals over the just-closed hour, and UPSERTs one row per model into `metrics_hourly`. This is the only Prometheus → Postgres pipeline.

**The rollup also enriches from `request_logs`:** When computing `request_count` and `errors`, it takes the max of (Prometheus count, request_logs count) to handle cases where Prometheus scraped data but LiteLLM spend-logs may have additional requests not yet exposed via `/spend/logs`.

### 2.2 Configuration

```yaml
ROLLUP_ENABLED=true          # toggle the hourly rollup (default: true)
ROLLUP_INTERVAL=3600         # seconds between rollups (1 hour)
ROLLUP_BACKFILL_HOURS=48     # on startup, backfill any missing hours up to this many back
```

### 2.3 Rollup Flow (Go contract)

```go
// backend/internal/rollup/rollup.go

type Rollup struct {
    prom  *PrometheusClient   // existing client from api/prometheus.go
    store *db.Store           // existing PostgreSQL store
    tick  *time.Ticker        // hourly
}

func (r *Rollup) Run(ctx context.Context) {
    r.backfill(ctx)                 // fill gaps since last stored bucket (idempotent)
    for {
        select {
        case <-ctx.Done():
            return
        case <-r.tick.C:
            r.rollupHour(ctx, previousClosedHour())
        }
    }
}

func (r *Rollup) rollupHour(ctx context.Context, bucket time.Time) {
    // For each model_name, query Prometheus for the additive totals over [bucket, bucket+1h):
    //   input_tokens    = increase(litellm_input_tokens_metric[1h])
    //   output_tokens   = increase(litellm_output_tokens_metric[1h])
    //   cached_tokens   = increase(litellm_cache_read_input_tokens_metric[1h])
    //   prefill_seconds = increase(litellm_llm_api_time_to_first_token_metric_sum[1h])
    //   gen_seconds     = increase(litellm_llm_api_latency_metric_sum[1h]) - prefill_seconds
    //   latency_ms_sum  = increase(litellm_request_total_latency_metric_sum[1h]) * 1000
    //   ttft_ms_sum     = prefill_seconds * 1000
    //   request_count   = max(increase(litellm_llm_api_latency_metric_count[1h]), 
    //                         count(request_logs WHERE model=... AND ts IN [bucket, bucket+1h]))
    //   errors          = increase(litellm_llm_api_failed_requests_metric[1h])
    //   cost_usd        = increase(litellm_spend_metric[1h])

    // Then UPSERT (idempotent on re-run / backfill):
    //   INSERT ... ON CONFLICT (bucket, model_name) DO UPDATE SET ...
}
```

### 2.4 Key Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Pipeline | **Poll Prometheus hourly + cross-check request_logs** | No LiteLLM changes needed for rollup; request_logs provides ground truth for request counts |
| Resolution stored | **Hourly only (no raw, no daily)** | Prometheus already holds high-res recent data; hourly rolls up to any coarser range |
| Idempotency | **`ON CONFLICT (bucket, model_name) DO UPDATE`** | Re-runs and backfills never double-count |
| Gap handling | **Startup backfill of missing buckets** | Survives backend downtime without losing history |
| Duration split | **`gen = api_latency − ttft`** | Reproduces the live throughput math; consistent numbers across layers |
| Percentiles | **Recent-only (Prometheus)** | Not aggregatable from rollups; honest UI boundary. Tooltip on reporting screen: "p95 available only within retention window" |

---

## 3. Pipeline B — Per-Request Enrichment (Enhanced Poller)

### 3.1 Current State

The existing poller (`backend/internal/litellm`) fetches LiteLLM `/spend/logs` every 30s and upserts into `request_logs`. It captures: id, ts, client, model, tokens_in/out, spend, status, duration_ms. **Missing:** tool-call details, VRAM estimate, context_length, system_prompt_tokens.

### 3.2 Enrichment Strategy

The poller is enhanced in two ways:

#### A) LiteLLM Custom Callback (preferred, requires config change)

LiteLLM supports custom success callbacks that fire per-request with full request/response data including tool calls. Configuration in `config.yaml`:

```yaml
litellm_settings:
  success_callback:
    - "database"           # existing spend-logs (already working)
    - "custom_substrate"   # NEW: our custom callback module

custom_callback_settings:
  substrate_callback:
    collection: "substrate_request_events"  # optional: if using LiteLLM's built-in storage
    # Or use our own poller that also reads from /chat/completions telemetry endpoint
```

**Alternative (simpler, no custom callback):** The poller enriches existing spend-logs rows by cross-referencing with the Prometheus `litellm_proxy_failed_requests_metric` and model metadata:
- Tool calls: infer from response format (e.g., if `tools` field present in LiteLLM's internal state)
- VRAM: computed at insert time using formula (§7)
- Context length: inferred from `tokens_in + tokens_out`

#### B) Model-Based Enrichment (always available, no config change needed)

Regardless of callback availability, the poller enriches every request with:

1. **VRAM estimate** — computed from model name using a lookup table (see §7):
   ```go
   func EstimateVRAMGB(model string, contextLength int) float64 {
       params := ModelParameterCount[model] // e.g., "llama3-70b" → 70.0
       fpBits := 16.0                       // FP16 for most local models
       modelSizeGB := (params * 2.0) / 1000.0  // GB for weights

       // KV cache grows with context: ~2 bytes per token per layer
       layers := ModelLayers[model] // e.g., 80 layers for llama3-70b
       kvCacheGB := (float64(contextLength) * float64(layers) * 2.0 * fpBits) / (1024.0 * 1024.0)

       return modelSizeGB + kvCacheGB
   }
   ```

2. **Context length** — use `tokens_in + tokens_out` as a proxy if not available from LiteLLM's response metadata.

3. **System prompt tokens** — estimate as 5–15% of `tokens_in` (configurable via dashboard settings). This is an approximation; actual system prompt token count requires the model provider's response which spend-logs don't include.

### 3.3 Enhanced Poller Contract

```go
// backend/internal/litellm/litellm.go — enhanced ToRequestLog

func ToRequestLog(s SpendLog, enricher *Enricher) db.RequestLog {
    rl := baseRequestLog(s) // existing mapping (id, ts, client, model, tokens, spend, etc.)

    // Enrichment:
    rl.ContextLength = int64(s.PromptTokens + s.CompletionTokens)  // proxy for context
    rl.EstimatedVRAMGB = enricher.VRAMEstimate(rl.Model, rl.ContextLength)
    rl.SystemPromptTokens = int64(float64(s.PromptTokens) * enricher.SystemPromptRatio())

    // Tool calls: from custom callback data OR from response metadata if available
    if s.ToolCalls != nil {
        rl.Tools = serializeToolCalls(s.ToolCalls)  // JSONB array
        rl.ToolCallCount = countToolInvocations(s.ToolCalls)
    } else {
        rl.Tools = json.RawMessage("[]")
        rl.ToolCallCount = 0
    }

    return rl
}
```

### 3.4 Key Design Decisions for Pipeline B

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Source of tool data | **LiteLLM custom callback preferred, enriched fallback** | Custom callback gives ground truth; enrichment provides reasonable estimates without config changes |
| VRAM source | **Model metadata + context length (computed at insert)** | No native LiteLLM/Prometheus metric for VRAM; model-based estimate is the only practical approach without nvidia_gpu_exporter |
| Schema control | **Our `request_logs` table, not LiteLLM's ORM** | We define the schema; LiteLLM provides data. This preserves our abstraction layer and avoids coupling to LiteLLM's internal tables |
| Idempotency | **`ON CONFLICT (id) DO UPDATE`** — same as existing poller | No change needed; the existing upsert pattern is correct |

---

## 4. Derived Metrics (computed at query time)

### 4.1 From `metrics_hourly` (historical reporting)

All KPIs are derived from the additive columns. These are the canonical formulas — identical to the live dashboard:

```
gen_tps          = Σ output_tokens / Σ gen_seconds
prefill_tps      = (Σ input_tokens − Σ cached_tokens) / Σ prefill_seconds
mean_latency_ms  = Σ latency_ms_sum / Σ request_count
mean_ttft_ms     = Σ ttft_ms_sum / Σ request_count
error_rate       = Σ errors / Σ request_count
cache_efficiency = Σ cached_tokens / Σ input_tokens
cost_avoided     = Σ cost_usd
```

### 4.2 From `request_logs` (per-request drill-down)

```
tool_usage_by_name   = SELECT tool->>'name' as name, sum(tool->>'calls')::int as calls
                       FROM request_logs, jsonb_array_elements(tools) AS tool
                       WHERE ts > now() - interval '7 days'
                       GROUP BY 1 ORDER BY 2 DESC

avg_vram_by_model    = AVG(estimated_vram_gb) FROM request_logs WHERE model = $1 GROUP BY model
context_efficiency   = Σ tokens_out / Σ context_length  -- how much of the context window is used for output
```

### 4.3 Cross-source metrics (combined rollup + logs)

```
total_requests_verified = GREATEST(
    (SELECT sum(request_count) FROM metrics_hourly WHERE bucket >= $1 AND bucket <= $2),
    (SELECT count(*) FROM request_logs WHERE ts >= $1 AND ts <= $2)
)
-- If the two diverge significantly, it indicates a scrape gap or spend-logs delay.
```

---

## 5. History / Reporting API

### 5.1 New Endpoints

```typescript
// Historical reporting — backed by metrics_hourly
GET /api/history?from=&to=&group=hour|day|week|month&model=

// Per-request drill-down — backed by request_logs (enhanced)
GET /api/requests?id=&model=&client=&status=&tool=&from=&to=&limit=&offset=
  // tool filter uses JSONB: ?tool=search_code returns rows where tools contains tool named "search_code"

// Tool usage analytics — derived from request_logs JSONB
GET /api/tools?from=&to=&model=
  → { "tools": [{ name, calls, volume, success_rate, avg_latency_ms, trend[] }], ... }

// VRAM statistics — derived from request_logs estimated_vram_gb + metrics_hourly daily averages
GET /api/vram?from=&to=&group=day|week&model=
  → { "series": [{ t, model, avg_vram_gb, max_vram_gb, requests }], ... }

// Existing — backed by Prometheus, unchanged
GET /api/metrics?metric=...&start=&end=&step=     // live screens
GET /api/summary?window=1h                        // live KPIs
GET /api/models?metric=...                         // label values + rollup
```

### 5.2 Tool Usage API Response Shape

```json
{
  "from": "2026-06-03T00:00:00Z",
  "to": "2026-06-04T00:00:00Z",
  "tools": [
    {
      "name": "search_code",
      "calls": 1247,
      "volume_bar": 0.85,
      "success_rate": 98.2,
      "avg_latency_ms": 340,
      "trend": [120, 135, 142, 150, 168, 175, 157]  // hourly sparkline data
    },
    {
      "name": "read_file",
      "calls": 892,
      "volume_bar": 0.61,
      "success_rate": 99.1,
      "avg_latency_ms": 45,
      "trend": [95, 102, 110, 118, 125, 130, 112]
    }
  ],
  "totals": {
    "total_calls": 2891,
    "distinct_tools": 7,
    "overall_success_rate": 98.6,
    "failed_calls": 41
  }
}
```

### 5.3 VRAM API Response Shape

```json
{
  "group": "day",
  "series": [
    {
      "t": "2026-06-01",
      "model": "local-copilot",
      "avg_vram_gb": 14.2,
      "max_vram_gb": 18.5,
      "requests": 412,
      "avg_context_length": 3200
    }
  ]
}
```

---

## 6. Cost-Avoided KPI (headline metric for the release)

Running locally means LiteLLM reports `$0` real spend, which makes a "consumption" KPI anticlimactic. The MVP flips this into the most compelling number on the dashboard: **how much you avoided by not using a cloud API.**

No schema or pipeline change is required — only LiteLLM config. Set **notional** cloud pricing per model so `litellm_spend_metric` accrues "what this would have cost on a frontier API":

```yaml
# config.yaml — per-model notional pricing (cloud-equivalent rates)
model_list:
  - model_name: local-copilot
    litellm_params:
      model: openai/local-copilot
      api_base: http://localhost:1234/v1
      api_key: "lm-studio"
      input_cost_per_token:  0.000003   # e.g. cloud frontier input rate
      output_cost_per_token: 0.000015   # e.g. cloud frontier output rate
```

The existing spend plumbing then flows unchanged: LiteLLM emits `litellm_spend_metric` → the hourly rollup stores it as `cost_usd` → the History view reports it as **"$X avoided this period."** Label it clearly in the UI as *cost avoided vs. cloud-equivalent pricing* so it is never mistaken for real spend.

---

## 7. VRAM Statistics Design (standalone reference)

### 7.1 The Problem

LiteLLM does not expose GPU/VRAM metrics. Prometheus scrape of LiteLLM proxy yields token counts, latency, cost — but zero GPU telemetry. To show VRAM utilization trends on the dashboard, we must **estimate**.

### 7.2 Estimation Formula

VRAM usage for a local LLM consists of two components:

```
estimated_vram_gb = model_weights_gb + kv_cache_gb + overhead_gb

model_weights_gb = (parameter_count × bytes_per_parameter) / (1024³)
kv_cache_gb      = (context_length × num_layers × hidden_size × bytes_per_param × attention_heads) / (1024³ × head_dim)
overhead_gb       = 1.5  // GPU driver, CUDA context, framework overhead (typical constant)
```

Simplified for practical use:

```go
// Model metadata lookup table (extensible via config)
var ModelMetadata = map[string]struct {
    ParamsGB   float64  // model weights in GB
    Layers     int
    HeadDim    int
    NumHeads   int
}{
    "llama3-8b":   {28.0, 32, 4096, 32},
    "llama3-70b":  {140.0, 80, 8192, 64},
    "mistral-7b":  {14.0, 32, 4096, 32},
    // ... extensible via dashboard config
}

func EstimateVRAMGB(model string, contextLength int) float64 {
    meta := ModelMetadata[model]
    if meta.ParamsGB == 0 {
        return 0  // unknown model — no estimate
    }

    // KV cache: ~2 bytes per token per attention head dimension
    kvCacheBytes := float64(contextLength) * float64(meta.Layers) * 
                    float64(meta.HeadDim) * 2.0 * float64(meta.NumHeads)
    kvCacheGB := kvCacheBytes / (1024.0 * 1024.0 * 1024.0)

    return meta.ParamsGB + kvCacheGB + 1.5
}
```

### 7.3 Storage and Querying

**Per-request:** `estimated_vram_gb` stored in `request_logs`. Enables drill-down: "what was the VRAM usage for this specific request?"

**Daily averages:** Derived from `request_logs`:
```sql
SELECT date_trunc('day', ts) AS day,
       model,
       AVG(estimated_vram_gb) AS avg_vram,
       MAX(estimated_vram_gb) AS max_vram,
       COUNT(*) AS requests
FROM request_logs
WHERE ts >= now() - interval '30 days'
GROUP BY 1, 2
ORDER BY 1 DESC;
```

**Hourly rollup (optional post-MVP):** Add `vram_gb_sum` and `vram_requests` columns to `metrics_hourly`:
```sql
INSERT INTO metrics_hourly (...)
VALUES (... , vram_gb_sum := SUM(estimated_vram_gb) FROM request_logs IN THIS HOUR, ...)
ON CONFLICT ... DO UPDATE SET vram_gb_sum = EXCLUDED.vram_gb_sum;
```

### 7.4 Accuracy Caveats (UI Communication)

The VRAM values are **estimates**, not measurements. The UI must communicate this:

1. **Label every VRAM metric as "estimated"** — e.g., "Estimated VRAM: 14.2 GB"
2. **Tooltip on hover:** "VRAM estimated from model parameters + context length using FP16 assumptions. Actual usage may vary based on quantization, batch size, and GPU driver overhead."
3. **No p95 VRAM** — same reasoning as percentiles: not aggregatable from rollups without per-request data (which we have, but daily averages lose the distribution).

### 7.5 Future: Actual GPU Metrics (Post-MVP)

If `nvidia_gpu_exporter` is deployed:
- Scrape into Prometheus at node level (`node_gpu_vram_used_bytes`, `node_gpu_util_percent`)
- Correlate timestamps with LiteLLM requests via JOIN on time window + model metadata
- Replace estimates with actual measurements for the retention window
- This is a clean upgrade path — no schema change needed, only query logic swap

---

## 8. Tool Usage Design (standalone reference)

### 8.1 The Problem

LiteLLM does not natively track or export tool-call metrics. Claude Code, Cursor, and other agentic frameworks use tools internally but don't surface counts to LiteLLM's Prometheus endpoint. To show tool usage on the dashboard, we must **capture** tool data at request time.

### 8.2 Capture Strategy: JSONB in request_logs

Each `request_logs` row includes a `tools` JSONB column storing structured tool-call information:

```json
[
  {
    "name": "search_code",
    "calls": 3,
    "avg_latency_ms": 450.5,
    "total_tokens_used": 12500,
    "errors": 0
  },
  {
    "name": "read_file",
    "calls": 7,
    "avg_latency_ms": 35.2,
    "total_tokens_used": 8900,
    "errors": 1
  }
]
```

### 8.3 Data Source Options (in priority order)

#### Option A: LiteLLM Custom Success Callbacks (preferred)

LiteLLM supports pluggable success callbacks that receive the full request/response including tool calls when using function-calling models:

```python
# substrate_callback.py — custom LiteLLM callback module
import litellm

class SubstrateCallback(litellm.SuccessCallback):
    def success(self, stream_event, cache_kwargs, llm_object, kwargs):
        # Extract tool calls from response
        tool_calls = []
        if hasattr(kwargs.get('response'), 'choices'):
            for choice in kwargs['response'].choices:
                if choice.message.tool_calls:
                    for tc in choice.message.tool_calls:
                        tool_calls.append({
                            "name": tc.function.name,
                            "arguments": tc.function.arguments,
                            "call_id": tc.id
                        })
        
        # Send to our backend via webhook or store directly
        send_to_substrate(kwargs['request_id'], tool_calls)

litellm.success_callback = ["substrate"]
```

**Requirements:** One-time config in `config.yaml` under `litellm_settings.success_callback`. No code changes needed on the LiteLLM side — just register our callback module.

#### Option B: Agent-Side Instrumentation (alternative/complementary)

For frameworks like Claude Code or Cursor that operate outside LiteLLM's function-calling path, we can instrument at the agent level:
- Claude Code: wrap tool execution in a telemetry hook
- Cursor: use extension API to log tool invocations
- This produces data but requires per-agent instrumentation (higher effort, higher fidelity)

#### Option C: Heuristic Inference (fallback, no config change)

If neither A nor B is available, infer tool usage from response patterns:
- If `tool_calls` field exists in LiteLLM's internal request state → extract it
- If no tool data at all → `tools: []`, `tool_call_count: 0`
- **Accuracy:** Poor for non-function-calling agents. Clearly label as "estimated" or "unavailable".

### 8.4 Querying Tools from PostgreSQL

Postgres JSONB operators enable powerful queries without application-level parsing:

```sql
-- Most-used tools this week
SELECT 
    tool->>'name' AS tool_name,
    SUM((tool->>'calls')::int) AS total_calls,
    AVG((tool->>'avg_latency_ms')::float) AS avg_latency_ms,
    SUM((tool->>'errors')::int) AS total_errors
FROM request_logs,
     jsonb_array_elements(tools) AS tool
WHERE ts > now() - interval '7 days'
GROUP BY 1
ORDER BY 2 DESC;

-- Filter requests that used a specific tool
SELECT id, model, ts, tools
FROM request_logs
WHERE tools @> '[{"name": "search_code"}]'::jsonb
ORDER BY ts DESC LIMIT 20;

-- Tool success rate per model
SELECT 
    model,
    tool->>'name' AS tool_name,
    ROUND(AVG((tool->>'success_rate')::float), 1) AS success_pct
FROM request_logs,
     jsonb_array_elements(tools) AS tool
WHERE ts > now() - interval '30 days'
GROUP BY 1, 2
ORDER BY 1, 3 DESC;
```

### 8.5 API Contract for ToolsScreen

```json
GET /api/tools?from=2026-06-03T00:00:00Z&to=2026-06-04T00:00:00Z&model=local-copilot

Response shape:
{
  "tools": [
    {
      "name": "search_code()",
      "calls": 1247,
      "volume_bar": 0.85,           // normalized bar width (0–1) for rendering
      "success_rate": 98.2,          // percentage
      "avg_latency_ms": 340,         // milliseconds
      "spark": [120, 135, 142, ...], // hourly sparkline data points (7–24 depending on range)
      "error_count": 19              // absolute error count for this tool
    }
  ],
  "totals": {
    "total_calls": 2891,
    "distinct_tools": 7,
    "overall_success_rate": 98.6,
    "failed_calls": 41
  }
}
```

### 8.6 Schema Migration Notes

The existing `tools INTEGER` column is replaced with `tools JSONB NOT NULL DEFAULT '[]'`. Migration:

```sql
ALTER TABLE request_logs ALTER COLUMN tools TYPE JSONB USING '[]'::jsonb;
-- The tool_call_count denormalized column helps avoid jsonb_array_length scans on large tables.
ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS tool_call_count INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_request_logs_tools ON request_logs USING GIN (tools);
```

The GIN index enables `@>` containment queries and `jsonb_array_elements` performance on the tools column.

### 8.7 Accuracy Caveats (UI Communication)

1. **Label tool counts as "captured" vs "estimated"** — if data comes from custom callback (Option A), label is accurate; if heuristic (Option C), show "tool usage unavailable" or "estimated".
2. **No tool-call history screen** — we show aggregated rankings and trends, not per-request tool breakdowns (that's the JobDrawer waterfalls for). The ToolsScreen is an analytics view, not a debug view.

---

## 9. Operational Considerations

### 9.1 Graceful Degradation

| Scenario | Behavior | Recovery |
|----------|----------|----------|
| PostgreSQL unreachable | Rollup pauses; live screens (Prometheus) work normally; History/Tools/VRAM show "history unavailable" | Automatic on next tick; backfill fills the gap |
| Prometheus unreachable | Live screens show staleness; rollup skips the hour (logged); History falls back to `request_logs` for recent data if available | Automatic; missed hour backfilled when Prometheus returns |
| LiteLLM unreachable | Poller skips cycle (logged); existing `request_logs` rows serve Job History; Tool/VRAM stats based on what's stored | Automatic; gap appears in trends until poller resumes |
| All unavailable | Frontend shows "data unavailable" toast via ConnectionProvider | Automatic recovery per component as services return |

### 9.2 Performance Budget

| Component | CPU | Memory | Network |
|-----------|-----|--------|---------|
| Hourly rollup | Negligible (one burst/hour) | < 20 MB (per-model query buffer) | A handful of Prometheus range queries + one small UPSERT batch/hour |
| LiteLLM poller | Low (every 30s, short-lived) | < 5 MB per fetch cycle | One HTTP request to LiteLLM /spend/logs (~few KB response); one batch UPSERT to Postgres |
| `request_logs` growth | N/A | ~500MB/month at 10K req/hr (with JSONB tools). Acceptable for MVP. | Internal docker network |
| JSONB queries | Moderate (GIN index required) | N/A | N/A — local Postgres query |

### 9.3 Docker Compose Integration

```yaml
services:
  substrate-observe:
    environment:
      ROLLUP_ENABLED: "true"
      ROLLUP_INTERVAL: "3600"
      ROLLUP_BACKFILL_HOURS: "48"

  postgres:
    volumes:
      - ./postgres/init.sql:/docker-entrypoint-initdb.d/01-schema.sql
      - pg_data:/var/lib/postgresql/data
```

### 9.4 Migration (Additive Only)

Append to the existing `migrationStatements` slice in `backend/internal/db/postgres.go`:

```sql
-- New table: metrics_hourly
CREATE TABLE IF NOT EXISTS metrics_hourly ( ... );
CREATE INDEX IF NOT EXISTS idx_hourly_bucket ON metrics_hourly (bucket DESC);

-- Enhance existing request_logs
ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS system_prompt_tokens BIGINT NOT NULL DEFAULT 0;
ALTER TABLE request_logs ALTER COLUMN tools TYPE JSONB USING '[]'::jsonb;
ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS tool_call_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS estimated_vram_gb DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS context_length INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_request_logs_tools ON request_logs USING GIN (tools);
```

Existing tables (`dashboard_config`, `saved_queries`, `config_changes`) are untouched. Migration is fully additive and idempotent. **No data loss, no schema breakage.**

### 9.5 Rollup + Poller Health Endpoints

```json
// GET /api/rollup/status
{
  "enabled": true,
  "last_bucket": "2026-06-03T13:00:00Z",
  "next_run": "2026-06-03T15:00:00Z",
  "models": 1,
  "backfilled_on_start": 0,
  "errors_last_24h": 0
}

// GET /api/poller/status
{
  "enabled": true,
  "last_poll": "2026-06-03T14:29:00Z",
  "next_poll": "2026-06-03T14:59:00Z",
  "latest_request_ts": "2026-06-03T14:28:45Z",
  "total_requests_stored": 48291,
  "errors_last_24h": 0
}

// GET /api/health/connections (existing — enhanced)
{
  "prometheus": "ok",
  "litellm": "ok",
  "postgres": "ok"
}
```

---

## 10. Implementation Phases (Hybrid MVP)

### Phase A — Schema Migration + Rollup Table

**Files:** `backend/internal/db/postgres.go` (migration statements), `postgres/init.sql`
- Add `metrics_hourly` DDL + index to migration statements
- Enhance `request_logs` with new columns (ALTER TABLE ADD COLUMN IF NOT EXISTS)
- GIN index on `tools` JSONB column
- Verify all tables exist post-migration

### Phase B — Hourly Rollup Job

**File:** `backend/internal/rollup/rollup.go` (new package)
- Prometheus range queries for the additive components (§2.3)
- Cross-check with `request_logs` for request_count validation
- Idempotent UPSERT; startup backfill of missing buckets
- Unit tests for `gen = api_latency − ttft` derivation and UPSERT idempotency

### Phase C — Enhanced Poller (Pipeline B)

**File:** `backend/internal/litellm/litellm.go` (enhance existing)
- Extend `SpendLog` struct to include tool_call fields (if available from LiteLLM)
- Add enrichment logic: VRAM estimate, context_length, system_prompt_tokens
- Update `ToRequestLog` mapper with new fields
- Verify upsert of JSONB tools column works correctly

### Phase D — History + Tools + VRAM APIs

**Files:** 
- `backend/api/history.go` (new) — `GET /api/history` from `metrics_hourly`
- `backend/api/tools.go` (new) — `GET /api/tools` derived from `request_logs` JSONB
- `backend/api/vram.go` (new) — `GET /api/vram` derived from `request_logs` estimated_vram_gb
- Enhance existing `GET /api/requests` to support tool filter (`?tool=search_code`)

### Phase E — Cost-Avoided Config

**File:** `config.yaml` (LiteLLM config)
- Add notional `input_cost_per_token` / `output_cost_per_token` per model
- Verify `litellm_spend_metric` accrues; confirm it flows into `cost_usd` in rollups

### Phase F — Reporting Screens (Frontend)

**Files:** 
- `frontend/src/screens/HistoryScreen.tsx` (new or repurpose from existing plan)
  - Renders History API; charts for tokens, throughput, latency, error rate, cost-avoided
- Enhance `ToolsScreen.tsx` — wire to real `/api/tools` endpoint
- Enhance `ModelsScreen.tsx` — add VRAM cards wired to `/api/vram`
- Add percentile widgets: recent-only with tooltip from §2.4

### Phase G — Docker + Health + Onboarding

**Files:** `docker-compose.yml`, `.env.example`, `README.md`
- Rollup env vars; persistent Postgres volume
- Health endpoints (`/api/rollup/status`, `/api/poller/status`)
- Document LiteLLM custom callback setup for tool-call capture (optional but recommended)

### Phase H — Validation + Polish

- Live LiteLLM integration test: verify end-to-end data flow
- Responsive breakpoints, a11y improvements
- Error-state handling for all new screens
- Performance testing of JSONB queries on realistic dataset sizes

---

## 11. Deferred (Post-MVP)

Sequenced, not dropped. Each is a clean addition on top of the hybrid schema.

| Feature | Why deferred | Dependency / note |
|---------|-------------|-------------------|
| **nvidia_gpu_exporter** — actual VRAM measurements | Requires separate exporter deployment and Prometheus scrape config | Replace estimation formula with real metrics. High priority post-MVP for local GPU dashboards |
| **Historical percentiles** (p95, p99) | Not aggregatable from rollups without storing histogram buckets per hour | Requires a TSDB like VictoriaMetrics/Mimir with downsampling, or storing hourly histogram bucket counts |
| **Per-request tool-call history screen** | ToolsScreen shows aggregates; a debug screen showing tools per-request needs JobDrawer enhancement | Uses existing JSONB data — just needs new frontend view |
| **Raw per-scrape table** | Duplicates Prometheus within retention | Only needed if sub-hourly historical resolution beyond retention is required |
| **Daily table / partitioning** | Hourly rolls up at query time; request_logs manageable without partitioning at MVP scale | Storage/perf optimization once `metrics_hourly` grows large or many models exist (> 100 models, > 6 months) |
| **Transparent dual-source router** | Highest-risk, lowest-MVP-value. Explicit screens are clearer and safer. | Optional later convenience; not needed for MVP |
| **Alerting** | Not release-critical | Threshold evaluation over `metrics_hourly` or `request_logs` on a cron |
| **Anomaly detection** | Needs historical baseline | Statistical outlier detection once enough history exists (30+ days minimum) |
| **Multi-tenant / project_id filtering** | No auth layer yet | Add `project_id` column + row-level filtering to all tables |
| **User feedback collection** (`feedback` JSONB in request_logs) | Requires UX for rating requests | Post-MVP feature if user satisfaction tracking is needed |

---

## Appendix A: Table Reference (after hybrid migration)

PostgreSQL contains **5 tables** (4 existing, 1 new):

1. `dashboard_config` — user settings (existing, unchanged)
2. `saved_queries` — named metric queries with JSONB filters (existing, unchanged)
3. `config_changes` — config audit log (existing, unchanged)
4. ~~request_logs~~ → **enhanced** `request_logs` — per-request detail with JSONB tools, VRAM estimates, context metadata (new columns added)
5. `metrics_hourly` — additive hourly rollup for historical reporting (new table)

---

## Appendix B: Decision Log

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Two pipelines instead of one | **Hybrid: rollup + per-request** | Rollups handle efficient aggregation; per-request handles drill-down. Neither alone is sufficient. |
| What Postgres stores in `metrics_hourly` | **Additive sums + counts only** | Averages/rates/percentiles can't be rolled up; sums can. Keeps history consistent with live KPI math. |
| Schema control | **Our tables, not LiteLLM's ORM** | We define and evolve our schema independently. LiteLLM provides data via its APIs/callbacks. Preserves abstraction boundary. |
| Tool capture strategy | **JSONB in request_logs + custom callback preferred** | JSONB enables Postgres-native queries; custom callbacks give ground truth without inference. |
| VRAM estimation approach | **Model metadata + context length at insert time** | No native LiteLLM/Prometheus metric. Model-based estimate is the only practical approach without GPU exporter. |
| Resolution stored in rollup | **Hourly only (no raw, no daily)** | Prometheus holds recent high-res; hourly rolls up to any range; tiny storage footprint. |
| Source/route | **Explicit: live → Prometheus, history → Postgres rollups, drill-down → request_logs** | Removes the fragile transparent router; no retention-boundary edge cases. |
| Throughput denominator | **`gen_seconds = api_latency − ttft`** | Reproduces the live active-time TPS exactly. |
| Percentiles | **Recent-only (Prometheus)** | Not aggregatable from rollups; honest UI boundary with tooltip explanation. |
| Cost | **Notional cloud pricing → "cost avoided"** | Turns $0 local spend into headline value metric, config-only change. |
| Pipeline A rollup source | **Prometheus + cross-check request_logs** | Prometheus for token/latency metrics; request_logs validates request_count independently. |
| Pipeline B enrichment | **Model-based formula (always) + custom callback (when available)** | No config dependency for VRAM/context estimates; tool calls improve with callback config. |
| JSONB index | **GIN index on tools column** | Enables efficient containment queries and array element scans without full table scans. |

---

*Hybrid architecture: keeps metrics_hourly rollup for historical reporting, enhances request_logs for per-request granularity with JSONB tool calls, VRAM estimates from model metadata, and context length tracking. Schema control preserved — we define our tables, LiteLLM provides data.*
