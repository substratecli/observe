# PostgreSQL Architecture — Historical Layer for Substrate Observe (MVP)

## Scope of this document

This is the **MVP release** cut of the historical-data strategy. It deliberately ships the smallest design that delivers correct, durable historical reporting and a compelling demo narrative, while deferring everything that adds surface area without proportional value. Deferred items are listed in §8 so nothing is lost — they are sequenced, not discarded.

**MVP delivers:** one additive hourly rollup table, an explicit History/Reporting view backed by PostgreSQL, a **cost-avoided** KPI, and the existing live Prometheus dashboard — unchanged.

**Deferred to post-MVP (§8):** raw per-scrape table, daily table, transparent dual-source router, per-request events table, historical percentiles, GPU/VRAM history, tool-call history, alerting, anomaly detection.

---

## Design Rationale

Substrate Observe sits between **Prometheus** (real-time, short-lived time-series) and the user's need for **persistent historical analysis**. Prometheus retention is typically 15–30 days; usage and (notional) cost trends need to survive for months. PostgreSQL provides durable storage for long-term trends without trying to be a metrics engine.

Two layers, split cleanly by **time horizon**, not hidden behind a router:

- **Layer 1 (Prometheus):** live dashboard, LiveScreen, recent troubleshooting, percentiles. Everything inside the retention window.
- **Layer 2 (PostgreSQL):** durable historical record for the History/Reporting view. Everything beyond, plus long-range trends and cost-avoided totals.

The frontend chooses the layer explicitly by *which screen you're on* — live screens call Prometheus, the History/Reporting screen calls Postgres. This is the single most important simplification versus earlier drafts: **no transparent retention-boundary routing, no format masquerading.** Each store is queried directly by the views that need it, which removes the most bug-prone code path from the release.

---

## Architecture Overview

```
┌──────────────┐   scrape    ┌─────────────┐
│  LiteLLM     │ ──────────► │ Prometheus   │  ◄─── live screens query directly
│  Proxy       │             │ (retention   │       (Overview, LiveScreen)
│              │             │  15–30 days) │
└──────────────┘             └──────┬──────┘
                                    │ hourly rollup query (increase() over the hour)
                                    ▼
                             ┌─────────────┐
                             │ Go Backend   │
                             │ (rollup job) │
                             └──────┬──────┘
                                    │ hourly UPSERT (additive sums)
                                    ▼
                             ┌─────────────┐   query   ┌────────────────────┐
                             │ PostgreSQL   │ ◄──────── │ History / Reporting │
                             │ metrics_hourly│          │ screen (frontend)  │
                             └─────────────┘           └────────────────────┘
```

### Data Flow Summary

| Direction | Source → Destination | Mechanism | Frequency |
|-----------|---------------------|-----------|-----------|
| Rollup | Prometheus → PostgreSQL | Hourly job: `increase()` over the closed hour → `UPSERT` into `metrics_hourly` | Every hour, on the hour |
| Live query | Frontend (live screens) → Go Backend → Prometheus | `GET /api/metrics` (existing) | On-demand, polling |
| History query | Frontend (reporting screen) → Go Backend → PostgreSQL | `GET /api/history` (new) | On-demand |

There is no raw-scrape table and no daily table in the MVP. Prometheus already holds high-resolution data within its retention window, so duplicating it into Postgres adds storage and a cleanup job for no new value. Hourly buckets are additive, so daily/weekly/monthly views roll up correctly at query time without a separate daily table.

---

## 1. Schema Design

### 1.1 The core principle: store additive quantities, derive ratios at read time

This is the rule that makes every historical number correct and consistent with the live dashboard:

> **Store sums and counts. Never store pre-computed averages, rates, or percentiles.**

You cannot average an average, you cannot roll up a rate, and you cannot aggregate a percentile. But sums are associative — so if you store the additive *components* (token totals, summed durations, request counts), you can re-derive throughput, mean latency, error rate, and cache efficiency at any granularity (hour → day → month), and they will always match the live KPI math exactly.

Concretely, the live throughput KPI is `Σ output_tokens / Σ generation_seconds`. For the historical view to produce the *same number*, the rollup table must store `output_tokens` and `gen_seconds` as sums — which earlier drafts did not, making historical throughput impossible to compute. The schema below fixes that.

### 1.2 Hourly Rollup Table (`metrics_hourly`)

The single new table for the MVP. One row per (hour, model). Every column is additive.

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

    -- notional / cost-avoided (see §4)
    cost_usd        NUMERIC(14,6) NOT NULL DEFAULT 0,

    CONSTRAINT chk_hourly_cost CHECK (cost_usd >= 0),
    PRIMARY KEY (bucket, model_name)
);

CREATE INDEX idx_hourly_bucket ON metrics_hourly (bucket DESC);
```

**What changed from earlier drafts and why:**

- Removed `avg_latency_ms`, `avg_spend_usd`, `avg_tokens_per_request` → replaced with the sums and `request_count` they should have been derived from.
- Removed `p95_latency_ms` entirely. Percentiles are not aggregatable without the raw histogram, so a stored hourly p95 cannot be rolled up to a day or a week. **Percentiles stay a Prometheus-only feature for the recent window**; the historical view shows means. This limitation is intentional and called out in the UI (§5).
- Added `gen_seconds`, `prefill_seconds`, `ttft_ms_sum` so the historical layer can reproduce the live throughput and latency KPIs exactly.
- `(bucket, model_name)` primary key makes the hourly UPSERT idempotent.

### 1.3 Existing tables (untouched)

The MVP adds exactly one table. The existing config tables are unchanged:

1. `dashboard_config` — user settings
2. `saved_queries` — named metric queries
3. `config_changes` — config audit log

Migration is fully additive and idempotent via `CREATE TABLE IF NOT EXISTS`.

### 1.4 Retention

| Table | Retention | Storage | Cleanup |
|-------|-----------|---------|---------|
| `metrics_hourly` | Indefinite (MVP) | ~24 rows/model/day ≈ negligible (well under 10 MB/model/year) | None needed for MVP |

Hourly rows are tiny enough to keep forever, so the MVP ships with no cleanup job at all — one less moving part. A retention/partitioning policy is a post-MVP optimization (§8), not a release blocker.

---

## 2. Hourly Rollup Job

### 2.1 Responsibility

A single background goroutine in the Go backend runs once per hour, queries Prometheus for the additive totals over the just-closed hour, and UPSERTs one row per model into `metrics_hourly`. This is the only Prometheus → Postgres pipeline.

### 2.2 Configuration

```yaml
ROLLUP_ENABLED=true          # toggle the hourly rollup (default: true)
ROLLUP_INTERVAL=3600         # seconds between rollups (1 hour)
ROLLUP_BACKFILL_HOURS=48     # on startup, backfill any missing hours up to this many back
```

### 2.3 Rollup Flow (Go contract)

```go
// rollup.go — backend/internal/rollup/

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
    //   cached_tokens   = increase(litellm_cache_read_input_tokens_metric[1h])   // if present
    //   prefill_seconds = increase(litellm_llm_api_time_to_first_token_metric_sum[1h])
    //   gen_seconds     = increase(litellm_llm_api_latency_metric_sum[1h]) - prefill_seconds
    //   latency_ms_sum  = increase(litellm_request_total_latency_metric_sum[1h]) * 1000
    //   ttft_ms_sum     = prefill_seconds * 1000
    //   request_count   = increase(litellm_llm_api_latency_metric_count[1h])
    //   errors          = increase(litellm_llm_api_failed_requests_metric[1h])
    //   cost_usd        = increase(litellm_spend_metric[1h])   // notional, see §4
    //
    // Then UPSERT (idempotent on re-run / backfill):
    //   INSERT ... ON CONFLICT (bucket, model_name) DO UPDATE SET ...
}
```

### 2.4 Key Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Pipeline | **Poll Prometheus hourly** | No LiteLLM changes; single Go binary; only external caller |
| Resolution stored | **Hourly only** | Prometheus already holds high-res recent data; hourly rolls up to any coarser range |
| Idempotency | **`ON CONFLICT (bucket, model_name) DO UPDATE`** | Re-runs and backfills never double-count |
| Gap handling | **Startup backfill of missing buckets** | Survives backend downtime without losing history |
| Duration split | **`gen = api_latency − ttft`** | Reproduces the live throughput math; consistent numbers across layers |

---

## 3. Derived Metrics (computed at query time)

All KPIs are derived from the additive columns. These are the canonical formulas — identical to the live dashboard, so the History view and the Overview never disagree:

```
gen_tps          = Σ output_tokens / Σ gen_seconds
prefill_tps      = (Σ input_tokens − Σ cached_tokens) / Σ prefill_seconds
mean_latency_ms  = Σ latency_ms_sum / Σ request_count
mean_ttft_ms     = Σ ttft_ms_sum / Σ request_count
error_rate       = Σ errors / Σ request_count
cache_efficiency = Σ cached_tokens / Σ input_tokens
cost_avoided     = Σ cost_usd                       (see §4)
```

Because every numerator and denominator is additive, these hold at **any** grouping — per hour, per day, per month — by simply choosing the `GROUP BY`.

Example: generation throughput and cost avoided, per day, over the last 90 days:

```sql
SELECT date_trunc('day', bucket)                         AS day,
       sum(output_tokens) / nullif(sum(gen_seconds), 0)  AS gen_tps,
       sum(cost_usd)                                     AS cost_avoided
FROM metrics_hourly
WHERE bucket >= now() - interval '90 days'
GROUP BY 1
ORDER BY 1;
```

---

## 4. Cost-Avoided KPI (headline metric for the release)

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

The existing spend plumbing then flows unchanged: LiteLLM emits `litellm_spend_metric` → the hourly rollup stores it as `cost_usd` → the History view reports it as **"$X avoided this period."** Label it clearly in the UI as *cost avoided vs. cloud-equivalent pricing* so it is never mistaken for real spend. This is a config + labelling change, not engineering, which makes it ideal MVP value.

---

## 5. History / Reporting API

A new, explicit endpoint set for the reporting screen — separate from the live `/api/metrics` Prometheus path. No transparent routing.

```typescript
// New — backed by PostgreSQL metrics_hourly
GET /api/history?from=&to=&group=hour|day|week|month&model=

// Existing — backed by Prometheus, unchanged
GET /api/metrics?metric=...&start=&end=&step=     // live screens
GET /api/summary?window=1h                        // live KPIs
```

The history handler runs the §3 formulas over `metrics_hourly` with the requested `GROUP BY`, and returns a simple reporting shape (it does **not** masquerade as a Prometheus `query_range` response — the reporting screen has its own renderer):

```json
{
  "group": "day",
  "series": [
    { "t": "2026-06-01", "model": "local-copilot",
      "gen_tps": 96.4, "mean_ttft_ms": 1820, "requests": 412,
      "error_rate": 0.0, "cost_avoided": 18.74 }
  ]
}
```

**UI note:** the reporting screen shows means and totals. Where a percentile (e.g. p95 latency) is requested, the UI displays it only for the in-retention window and routes that to Prometheus, with a tooltip that historical percentiles are not available (they require the raw histogram, which Prometheus drops after retention). This is an intentional MVP boundary, not a bug.

---

## 6. Operational Considerations

### 6.1 Graceful Degradation

| Scenario | Behavior | Recovery |
|----------|----------|----------|
| PostgreSQL unreachable | Rollup pauses; live screens (Prometheus) work normally; History screen shows "history unavailable" | Automatic on next tick; backfill fills the gap |
| Prometheus unreachable | Live screens show staleness; rollup skips the hour (logged) | Automatic; missed hour backfilled when Prometheus returns |
| Both unavailable | Frontend shows "data unavailable" toast | Automatic recovery |

### 6.2 Performance Budget

| Component | CPU | Memory | Network |
|-----------|-----|--------|---------|
| Hourly rollup | Negligible (one burst/hour) | < 20 MB (per-model query buffer) | A handful of Prometheus range queries + one small UPSERT batch/hour |
| Postgres growth | N/A | ~Negligible (hourly rows) | Internal docker network |

### 6.3 Docker Compose Integration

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

### 6.4 Migration

Append to the existing `migrationStatements` slice in `backend/internal/db/postgres.go`:

```sql
CREATE TABLE IF NOT EXISTS metrics_hourly ( ... );
CREATE INDEX IF NOT EXISTS idx_hourly_bucket ON metrics_hourly (bucket DESC);
```

Existing tables (`dashboard_config`, `saved_queries`, `config_changes`) are untouched. Additive and idempotent.

### 6.5 Rollup Health Endpoint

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
```

---

## 7. Implementation Phases (MVP)

### Phase A — Schema + Migration

**Files:** `postgres/init.sql`, `backend/internal/db/postgres.go`
Add `metrics_hourly` DDL + index to migration statements; verify the table exists post-migration.

### Phase B — Hourly Rollup

**File:** `backend/internal/rollup/rollup.go` (new)
Prometheus range queries for the additive components (§2.3); idempotent UPSERT; startup backfill of missing buckets; unit tests for the `gen = api_latency − ttft` derivation and UPSERT idempotency.

### Phase C — History API

**File:** `backend/api/history.go` (new)
`GET /api/history` with `group` rollup; §3 formulas in SQL; simple reporting JSON shape.

### Phase D — Cost-Avoided Config

**File:** `config.yaml`
Add notional `input_cost_per_token` / `output_cost_per_token` per model; verify `litellm_spend_metric` accrues; confirm it flows into `cost_usd`.

### Phase E — Reporting Screen

**File:** `frontend/src/screens/HistoryScreen.tsx` (new)
Renders the History API; charts for tokens, throughput (gen_tps), mean latency/TTFT, error rate, and the cost-avoided headline; percentile widgets are recent-only with the tooltip from §5.

### Phase F — Docker + Health

**Files:** `docker-compose.yml`, `.env.example`
Rollup env vars; persistent Postgres volume; `GET /api/rollup/status` health check.

---

## 8. Deferred (Post-MVP)

Sequenced, not dropped. Each is a clean addition on top of the MVP schema.

| Feature | Why deferred | Dependency / note |
|---------|-------------|-------------------|
| **GPU / VRAM history** | Exporter not yet stood up | Add `nvidia_gpu_exporter`, scrape into a `gpu_hourly` rollup (VRAM, util, temp, power). High value for a *local* dashboard — prioritize first post-MVP. |
| **Tool-call history** | Tracker not yet stood up | Add the LiteLLM custom-callback counter (`substrate_tool_calls_total`), roll up per-tool counts. |
| **Per-request events table** | Cannot be populated from scraping | Requires a per-request LiteLLM success callback (same infra as tool-call tracking). Adds debug/audit + true per-request ground truth. |
| **Raw per-scrape table** | Duplicates Prometheus within retention | Only needed if sub-hourly historical resolution beyond retention is required. |
| **Daily table / partitioning** | Hourly rolls up at query time | Storage/perf optimization once `metrics_hourly` grows large or many models exist. |
| **Transparent dual-source router** | Highest-risk, lowest-MVP-value | Optional later convenience; explicit screens are clearer and safer. |
| **Historical percentiles** | Not aggregatable from rollups | Requires storing histogram buckets per hour (or a TSDB like VictoriaMetrics/Mimir with downsampling). |
| **Alerting** | Not release-critical | Threshold evaluation over `metrics_hourly` on a cron. |
| **Anomaly detection** | Needs historical baseline | Statistical outlier detection once enough history exists. |
| **Multi-tenant** | No auth layer yet | Add `project_id` column + row-level filtering. |
| **TimescaleDB continuous aggregates** | Plain Postgres + rollup job is sufficient at MVP scale | Drop-in replacement for the hand-rolled rollup if scale grows. |

---

## Appendix A: Table Reference (after MVP migration)

PostgreSQL contains **4 tables**:

1. `dashboard_config` — user settings (existing)
2. `saved_queries` — named metric queries (existing)
3. `config_changes` — config audit log (existing)
4. `metrics_hourly` — additive hourly rollup, indefinite retention (new)

---

## Appendix B: Decision Log

| Decision | Choice | Rationale |
|----------|--------|-----------|
| What Postgres stores | **Additive sums + counts only** | Averages/rates/percentiles can't be rolled up; sums can. Keeps history consistent with the live KPI math. |
| Resolution | **Hourly only (no raw, no daily)** | Prometheus holds recent high-res; hourly rolls up to any range; tiny storage. |
| Source/route | **Explicit: live → Prometheus, history → Postgres** | Removes the fragile transparent router; no retention-boundary edge cases. |
| Throughput denominator | **`gen_seconds = api_latency − ttft`** | Reproduces the live active-time TPS exactly. |
| Percentiles | **Recent-only (Prometheus)** | Not aggregatable from rollups; honest UI boundary. |
| Cost | **Notional cloud pricing → "cost avoided"** | Turns $0 local spend into the headline value metric, config-only. |
| Pipeline | **Hourly poll + idempotent UPSERT + backfill** | Single goroutine, survives downtime, no double-counting. |

---

*Revised for the MVP release: trimmed to one additive rollup table, an explicit history view, and a cost-avoided KPI; GPU and tool-call history sequenced for post-MVP once their exporters/callbacks are stood up.*
