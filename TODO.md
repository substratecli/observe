# Substrate Observe — TODO

## Todo Item Format

All items follow this standard format:

```
- [ ] **ID** — Title / Priority (MUST/HIGH/MEDIUM/LOW)
  - **Type:** Feature | Task | Bug | Design | Research | Validation
  - **Description:** Clear explanation of what needs to be done
  - **Acceptance Criteria:** Specific conditions that must be met for completion
  - **Dependencies:** Related items or blockers
  - **Status:** Not Started | In Progress | Review | Done
```

---

## Active Items

### Onboarding & Configuration Experience (MUST)

- [ ] **ONBOARD-CONFIG** — Design onboarding workflow from UI / MUST
  - **Type:** Feature | Research | Design
  - **Description:** Users need a guided onboarding flow to configure the dashboard. The workflow should cover:
    1. **API Key Setup** — How users obtain and enter their LiteLLM API credentials (if required by their proxy configuration)
    2. **LiteLLM Gateway Connection** — Enter the base URL of their self-hosted LiteLLM instance so the dashboard can scrape Prometheus metrics from `/metrics` endpoint
    3. **Validation & Testing** — Confirm connectivity to LiteLLM before completing onboarding (test scrape, verify metric availability)
    4. **Dashboard Ready State** — First view of actual metrics after successful configuration
  - **Acceptance Criteria:**
    - Clear step-by-step UI flow for first-time setup
    - Input fields for LiteLLM endpoint URL and optional API key
    - Connection validation before proceeding to dashboard
    - Configuration persisted to PostgreSQL on success
  - **Dependencies:** AccountScreen needs robust form handling, API routes for config CRUD in backend
  - **Status:** Not Started

### Phase 2: LiteLLM Metrics Integration (HIGH)

- [ ] **P2-METRICS** — Implement metric query proxy layer / HIGH
  - **Type:** Task
  - **Description:** Wire up Go backend `/api/metrics` route to actually query Prometheus and return results. Map friendly metric names from LiteLLM Prometheus metrics (`litellm_proxy_total_requests_metric`, `litellm_input_tokens_metric`, etc.) to real PromQL queries via frontend promql-builder.ts.
  - **Acceptance Criteria:** All Phase 2 chart types render with real data when a LiteLLM instance is connected.
  - **Dependencies:** None (Phase 1 complete)
  - **Status:** Not Started

- [ ] **P2-TIMERANGE** — Time range selector component / HIGH
  - **Type:** Task
  - **Description:** Build TimeRangeSelector.tsx with presets: Real-time, Last 24h, Last 7d, Custom date range picker. Affects all chart queries via adjusted Prometheus timestamps.
  - **Acceptance Criteria:** Selector updates all charts to show data for chosen time window.
  - **Dependencies:** None (Phase 1 complete)
  - **Status:** Not Started

- [ ] **P2-CHARTS** — Implement dashboard charts with Recharts / HIGH
  - **Type:** Task
  - **Description:** Build LineChart.tsx, StackedArea.tsx for token usage trends, MetricCard components. All use cyan accent color on dark background per design system.
  - **Acceptance Criteria:** Charts render correctly in MonitorScreen and AnalyzeScreen with real metric data.
  - **Dependencies:** P2-METRICS (query layer)
  - **Status:** Not Started

### Phase 3: Model Context & Polish (HIGH)

- [ ] **P3-MODELS** — Dynamic model filtering from Prometheus label values / HIGH
  - **Type:** Task
  - **Description:** GET /api/models route to fetch available `litellm_model` label values from Prometheus. Populate model dropdown on AnalyzeScreen with dynamic list. Filtering applies across all dashboard charts.
  - **Acceptance Criteria:** Model dropdown populated dynamically; selecting a model filters all data views.
  - **Dependencies:** None (Phase 1 API stubs exist)
  - **Status:** Not Started

- [ ] **P3-PERSIST** — Persist dashboard config and saved queries / HIGH
  - **Type:** Task
  - **Description:** Connect AccountScreen settings to PostgreSQL-backed CRUD endpoints. Save/load filter presets, model preferences, time range defaults. Use JSONB column for dynamic label filters.
  - **Acceptance Criteria:** Settings persist across page reloads. Saved queries appear in dropdown with correct metric and filter context.
  - **Dependencies:** None (PostgreSQL init.sql already created)
  - **Status:** Not Started

### Code Quality & Testing (MEDIUM)

- [ ] **TEST-BACKEND** — Write Go backend tests / MEDIUM
  - **Type:** Task
  - **Description:** Unit tests for Prometheus proxy layer, API route handlers. Integration tests via Docker Compose approach to test full stack interaction.
  - **Acceptance Criteria:** All API routes have corresponding tests with mocked Prometheus responses.
  - **Dependencies:** Phase 2 complete (routes implemented)
  - **Status:** Not Started

- [ ] **TEST-FRONTEND** — Write React component tests / MEDIUM
  - **Type:** Task
  - **Description:** Vitest + Testing Library for NavSidebar, MetricCard, TimeRangeSelector components. Mock API responses to test UI interactions.
  - **Acceptance Criteria:** Core components have at least one passing test each.
  - **Dependencies:** Phase 2 complete (components implemented)
  - **Status:** Not Started

### Prototype Parity — Placeholders (HIGH)

> The production frontend faithfully reproduces the working prototype
> (`docs/reference/prototype/`). Several widgets have **no real LiteLLM/Prometheus data source**
> yet, so they ship rendered with mock data behind an explicit `isPlaceholder` flag (visible
> "mock data" affordance in the UI). Each item below tracks the gap and the work needed to make it
> real. See the Data-Source Mapping table in `docs/implementation-plan.md` for the full REAL-vs-
> PLACEHOLDER breakdown.

- [x] **PH-VRAM** — VRAM in use / footprint / gauge / timeline / 25 GB total / Cost-screen NA / LOW
  - **Type:** Feature | Implementation
  - **Description:** LiveScreen "vram utilization" `ArcGauge` + "vram timeline" `Sparkline` wired to real GPU data via independent background poller (`backend/internal/gpu/poller.go`) and live endpoint (`GET /api/gpu/live`). Backend: nvidia-smi/rocm-smi query on each request, 30s polling upsert to PostgreSQL. Frontend: LiveScreen polls `/api/gpu/live` every 2s when streaming active; ArcGauge shows real `usage_pct`, sparkline powered by historical snapshot buffer (60 samples).
  - **Acceptance Criteria:** LiveScreen displays actual GPU VRAM utilization from CLI tools — no mock data. Badge shows "Live from {vendor}" when connected, error message when not. Background poller populates PostgreSQL for historical reporting. TypeScript compiles cleanly.
  - **Dependencies:** nvidia-smi or rocm-smi on PATH (graceful degradation via 503 if missing).
  - **Status:** Done — LiveScreen wired, backend endpoint built, background poller active.

- [ ] **PH-TPS** — Generation speed (tokens/sec) throughput / MEDIUM
  - **Type:** Feature
  - **Description:** Overview "throughput" KPI + "§ 01 generation speed" panel and Models "throughput over time" / "speed percentiles" remain mock. **Live "live throughput" is now real** — derived as `output_tokens / window` from a short-window `/api/summary` poll. True generation t/s is still not a first-class LiteLLM metric.
  - **Acceptance Criteria:** Overview/Models t/s derived server-side from `output_tokens / latency` (or `litellm_deployment_latency_per_output_token`) and surfaced via `/api/summary`; placeholder flag removed.
  - **Dependencies:** `/api/summary` token+latency rollups (real).
  - **Status:** Partial (Live throughput real; Overview/Models panels still mock)

- [x] **PH-TOOLS** — Tool calls KPI + entire Tool usage screen / MEDIUM
  - **Type:** Feature | Research
  - **Description:** Overview "tool calls" KPI and the full Tool usage screen (invocation ranking, success %, latency, trend). LiteLLM Prometheus has no per-tool-call instrumentation.
  - **Acceptance Criteria:** Backed by a tool-call data source (LiteLLM logging callback / spend-logs DB) and exposed via a new endpoint; placeholder flag removed.
  - **Dependencies:** LiteLLM logging callback or spend-logs DB.
  - **Status:** Done — Phase 5 complete: JSONB migration (tools INTEGER→JSONB + tool_call_count + GIN index), backend API (`GET /api/tools` analytics, `POST /callback/tool-events` webhook), poller enrichment (extracts tool metadata from SpendLogs.ToolCalls via extractToolMetadata()), frontend wiring (ToolsScreen fetches real data with error handling and mock fallback). LiteLLM callback module (`substrate_callback.py`) + README documentation for fire-and-forget webhook integration. TypeScript compiles clean; Go backend builds clean.

- [ ] **PH-JOBS** — Recent jobs / Job history screen / JobDrawer / HIGH
  - **Type:** Feature | Research
  - **Description:** Overview "recent jobs" table, the Job history screen (filterable per-request log), and the `JobDrawer` (request waterfall, raw request). Prometheus is aggregate-only; per-request rows require a request-log store.
  - **Acceptance Criteria:** Backed by LiteLLM spend-logs DB (or a logging callback writing to our PostgreSQL); list + drawer populated from real requests; placeholder flag removed.
  - **Dependencies:** LiteLLM spend-logs DB / logging callback; backend read API.
  - **Status:** Not Started (placeholder rendered with mock data)

- [ ] **PH-LIVE** — Live stream feed + resident/evicted models / MEDIUM
  - **Type:** Feature | Research
  - **Description:** Live stream screen's incoming-requests feed and "loaded models" (resident/evicted) panel remain mock + `MOCK`-badged. (The throughput / TTFT / requests KPI panels are now real, polled from `/api/summary`.) The feed needs a streaming/event source and an LM Studio / runtime model-state API.
  - **Acceptance Criteria:** Feed driven by a real event stream (SSE/websocket over LiteLLM logs); model residency from runtime API; placeholder flag removed.
  - **Dependencies:** Streaming source + LM Studio / runtime API.
  - **Status:** Not Started (placeholder rendered with mock data)

- [ ] **PH-CTX** — Avg context used / LOW
  - **Type:** Feature
  - **Description:** Overview/Models "avg context" stat. Not a LiteLLM metric.
  - **Acceptance Criteria:** Derived from input-token distribution vs model ctx window, or removed; placeholder flag removed.
  - **Dependencies:** Token rollups (real) + per-model ctx config.
  - **Status:** Not Started (placeholder rendered with mock data)

- [ ] **PH-ENERGY** — Costs: energy (kWh), gpu-hours, savings, projected/mo / LOW
  - **Type:** Feature | Research
  - **Description:** Costs screen "energy" KPI, "projected / mo", and the savings callout (local vs hosted vs avoided spend). These are derived assumptions, not measured metrics.
  - **Acceptance Criteria:** Computed from documented assumptions (GPU TDP × gpu-hours, hosted-API price book) surfaced clearly as estimates; placeholder flag removed.
  - **Dependencies:** PH-VRAM (gpu-hours) + spend metric (real) + a pricing config.
  - **Status:** Not Started (placeholder rendered with mock data)

- [ ] **PH-RUNTIME** — Config & changes: runtime params + change history / MEDIUM
  - **Type:** Feature
  - **Description:** Config & changes screen — "active parameters" form (default model, context length, gpu layers, flash attention, quantization), config snapshot (TOML), and change-history timeline. Runtime params are local-inference (llama.cpp/LM Studio) config, not LiteLLM.
  - **Acceptance Criteria:** Change history backed by a new PostgreSQL `config_changes` table (real, write on Apply); runtime params either wired to a runtime API or clearly marked local-only; placeholder flag removed where backed.
  - **Dependencies:** Backend `config_changes` migration + CRUD (`be-config`); runtime API for live params.
  - **Status:** Not Started (change-log can be made real; runtime params remain placeholder)

### Documentation (LOW)

- [ ] **DOCS-README** — Update README with setup instructions / LOW
  - **Type:** Task
  - **Description:** Document full setup process: cloning repo, configuring LiteLLM endpoint in prometheus.yml, running docker compose up, accessing dashboard at localhost:8080. Include onboarding workflow explanation.
  - **Acceptance Criteria:** README covers prerequisites, configuration steps, and troubleshooting common issues.
  - **Dependencies:** Phase 2 complete (onboarding flow documented)
  - **Status:** Not Started

---

## Completed Items

| # | Item | Date |
|---|------|------|
| 1 | ✅ AI Agent Harness — Custom agent profiles + /fleet setup | 2026-06-02 |
| 2 | ✅ Implementation Plan cleanup (SQLite → PostgreSQL, .jsx → .tsx) | 2026-06-02 |
| 3 | ✅ Phase 1 Foundation — Docker Compose + Go Backend + React Shell | 2026-06-02 |
| 4 | ✅ Phase 1 Hardening — fixed Docker build context, SPA `/` 404, brand asset resolution, invalid Prometheus target, screen/layout wiring (verified: frontend build, go build/vet, runtime route smoke tests) | 2026-06-03 |
| 5 | ✅ Prototype port — 7 screens (Overview/Live/Models/Jobs/Tools/Costs/Settings) + shared shell + 8 visx chart primitives + seeded mock data, ported faithfully to Vite/TS; react-router + AppContext (range/live/drill); placeholders documented in TODO (`PH-*`) | 2026-06-03 |
| 6 | ✅ Backend metrics proxy (`/api/metrics,instant,summary,models,histogram,heatmap`, stdlib-only) + pgx/v5 config persistence (3 tables, graceful nil-store) + frontend api client (`promql-builder.ts`, `api.ts`); 20/20 vitest, go build/vet/test, runtime smoke all green | 2026-06-03 |
| 7 | ✅ Real-data wiring (Phase 3–5) — `/api/health/connections` discriminator + onboarding banner; frontend data contract (`useAsync`, `DataState`, `MockBadge`, `ConnectionProvider`); Overview KPIs + token-throughput + TTFT histogram + request heatmap on real Prometheus; Live throughput/TTFT/requests polled from short-window summary; `agg=sum` metrics option; heatmap Mon-first day fix; NaN coercion; `docs/setup.md` LM Studio→LiteLLM→Prometheus walkthrough. 20/20 vitest, go build/vet/test green | 2026-06-03 |
