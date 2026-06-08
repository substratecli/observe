# Architectural Decisions — Substrate Observe

This file serves as the shared decision log for all AI agents working on this project. Each agent should read this file before making changes to understand established decisions and append new ones using the format below.

## Decision Log Format

```markdown
### [YYYY-MM-DD] Decision Title
**Agent:** <agent-name>
**Summary:** One-line description of the decision
**Rationale:** Why this approach was chosen
**Impact:** What areas are affected by this decision
```

---

## Decisions

### [2026-06-02] Agent Harness Architecture Decision
**Agent:** principal-architect (human)
**Summary:** Use custom agent profiles + `/fleet` parallel execution instead of GitHub Squad for initial agent harness setup
**Rationale:** Custom agents integrate natively with `.github/agents/*.md`, no external npm dependency, simpler to maintain. Squad can be evaluated after 1-2 weeks of use if more sophisticated multi-agent coordination is needed.
**Impact:** All AI agents in this repository will use the custom agent profile format defined by GitHub Copilot CLI

### [2026-06-02] Drop-box Shared Memory Pattern Decision
**Agent:** principal-architect (human)
**Summary:** Agents share architectural decisions via versioned `decisions.md` file committed to the repository instead of real-time chat or vector database lookups
**Rationale:** As documented in GitHub's research on repository-native orchestration, asynchronous knowledge sharing inside the repository scales better than real-time synchronization. A markdown file as the team's shared brain provides persistence, legibility, and a perfect audit trail of every decision made.
**Impact:** All custom agents (backend-developer, frontend-developer, code-reviewer, test-writer) must read this file on initialization and append new decisions using the documented format

### [2026-06-02] Database Technology Decision
**Agent:** all-agents (project constraint)
**Summary:** PostgreSQL exclusively — no SQLite allowed in any component
**Rationale:** JSONB support needed for dynamic label filters; Docker Compose deployment with `postgresql:16-alpine` service already defined
**Impact:** All database migrations, queries, and connection code must use pgx/v5 with PostgreSQL

### [2026-06-02] Prometheus Query Pattern Decision
**Agent:** all-agents (project constraint)
**Summary:** Frontend NEVER talks directly to Prometheus — all queries go through Go backend proxy layer which translates friendly metric names to actual LiteLLM PromQL
**Rationale:** Backend provides abstraction over LiteLLM's internal metric naming; frontend should use simple `getMetrics(metricName, filters)` calls rather than constructing PromQL
**Impact:** All API endpoints in `backend/api/prometheus.go` must proxy requests to Prometheus `/api/v1/query_range`; frontend `lib/api.ts` wraps these Go endpoints

### [2026-06-02] Design System Token Usage Decision
**Agent:** all-agents (project constraint)
**Summary:** All UI components must use CSS design tokens from `docs/reference/colors_and_type.css` — no hardcoded color values in any component
**Rationale:** Consistent dark theme with cyan accent across the entire application; easier to maintain and update colors globally through token definitions
**Impact:** No hex/color values directly in TSX/TS files; all styling uses CSS custom properties from substrate.css

### [2026-06-03] Phase 1 Hardening — Docker, SPA Serving, Brand Assets
**Agent:** Copilot CLI (rubber-duck review + fixes)
**Summary:** Fixed five blocking Phase 1 defects so `docker compose up`, `/health`, and the SPA actually work end-to-end
**Rationale:** Phase 1 was marked "Done" but failed its own validation checks. Defects fixed:
1. Dockerfile used `COPY ../frontend|backend|brand` — paths outside the build context (`build: .` = repo root), which Docker forbids. Now copies `frontend/`, `backend/`, `brand` and preserves the repo's relative layout (`/app/frontend` + `/app/brand` siblings).
2. Frontend build stage was missing `index.html`, `vite.config.ts`, `tsconfig*.json` (now copies the whole `frontend/` dir after `npm ci`).
3. Brand assets now resolve via Vite `publicDir: ../brand` (served at `/logos/...`) instead of a broken `../../../brand` JS import — works identically in dev, prod, and Docker.
4. `serveSPA` returned 404 for `/` (it opened the dist directory and hit the `IsDir` branch). Now any directory/missing path falls back to `index.html`.
5. `prometheus.yml` had an invalid target `litellm-host:port`; replaced with `host.docker.internal:4000` (+ `extra_hosts` on the prometheus service for Linux) so Prometheus starts cleanly.
**Convention going forward:** Screen components (`MonitorScreen`/`AnalyzeScreen`/`AccountScreen`) render inner content only; `App.tsx` owns the `app-layout` + `<NavSidebar/>` + `<main>` shell. Do NOT re-render NavSidebar inside screens. Brand assets are referenced by absolute `/logos/dark/...` URLs (served from repo-root `brand/` via Vite publicDir), never by relative JS imports. Build artifacts (`backend/substrate-observe`, `dist/`, `*.tar.gz`) are git-ignored and must not be committed.
**Impact:** Dockerfile, docker-compose.yml, prometheus/prometheus.yml, frontend/vite.config.ts, frontend/index.html, frontend/src/App.tsx, frontend/src/components/NavSidebar.tsx, frontend/src/screens/*, backend/main.go, backend/go.mod (go 1.23), new .gitignore

---

### 2026-06-03 — Prototype port to production frontend + real-data backend (orchestrated, Copilot CLI)
**Summary:** Ported the working prototype (`docs/reference/prototype/`, 7 screens) into the real
Vite/TS app and wired the backend metrics + config layers. Executed as a parallel agent fleet.
**Decisions:**
1. **Charts = visx** (recharts removed). All chart primitives live in `frontend/src/components/charts/`; only `ArcGauge` is a custom SVG arc. The `Heatmap` ink→cyan lerp is the one place numeric RGB is computed in JS (CSS custom properties can't be interpolated inside SVG fills) — documented in-file; everywhere else colour flows through `lib/tokens.ts` (`CC.*`/`MODEL_COLORS` as `var(--token)` strings). **No hardcoded hex in any component.**
2. **Routing:** kept react-router (not the prototype's state-route). `App.tsx` owns the 236px sidebar + topbar shell and maps 7 routes (`/`, `/live`, `/models`, `/jobs`, `/tools`, `/costs`, `/settings`). Global range / live-tick (1 Hz) / drill-in / JobDrawer state lives in `src/app/AppContext.tsx` (`useApp()` hook) — screens consume context, no prop-drilling, and take no props.
3. **Data sourcing:** screens render the **faithful prototype mock** (`lib/mockData.ts`, seeded RNG ported verbatim). The real LiteLLM/Prometheus path exists end-to-end (`backend/api/*` thin proxy: `/api/metrics`, `/metrics/instant`, `/summary`, `/models`, `/histogram`, `/heatmap`; frontend `lib/promql-builder.ts` + `lib/api.ts`) but is **not yet swapped into the screens** — most prototype widgets are local-inference telemetry with no LiteLLM source. The REAL-vs-PLACEHOLDER split is documented in `docs/implementation-plan.md` and tracked in `TODO.md` (`PH-*` items). Real-data wiring is the next step, gated on a live LiteLLM instance.
4. **Backend metrics layer is stdlib-only** (no deps); friendly→LiteLLM PromQL `metricMap` is the single source of truth. KPI/summary handlers treat missing series as 0 (graceful when Prometheus is down).
5. **Config persistence (pgx/v5):** `internal/db/postgres.go` migrates 3 tables (`dashboard_config`, `saved_queries`, `config_changes`) and **degrades gracefully** — a nil store returns 503 on `/api/config*` so the metrics proxy keeps working without a DB.
**Verified:** frontend `tsc && vite build` ✓ (90 modules); `vitest run` 20/20 ✓; backend `go build/vet/test` ✓; runtime smoke (binary serving dist): `/health`→ok, `/` + `/models` SPA fallback 200, assets 200, `/api/summary` graceful zeros, `/api/config` 503 nil-store. Could NOT run `docker compose up` (no Docker daemon access) — Docker changes validated by logic only.
**Convention going forward:** New screens import primitives from `components/` barrel and charts from `components/charts/` barrel; pull global state from `useApp()`; never hardcode colours (use `CC`/`MODEL_COLORS`/`var(--token)`). When swapping a widget to real data, gate it so it falls back to mock on `ApiError` and clear its `PH-*` TODO entry.
**Impact:** frontend/src/{App.tsx, app/AppContext.tsx, screens/*, components/* (Sidebar, Topbar, JobDrawer, primitives/*, charts/*), lib/{tokens,mockData,format,promql-builder,api}.ts, styles/substrate.css, test/*, **tests**}, vitest.config.ts, package.json (visx in, recharts out); backend/{main.go, api/* (prometheus, summary, models, histogram, heatmap, config + tests), internal/db/postgres.go, go.mod (pgx/v5)}; postgres/init.sql; docs/implementation-plan.md; TODO.md

---

## Agent Invocation Reference

When delegating work, use these agent identifiers:

| Agent ID | File Path | When To Use |
|----------|-----------|-------------|
| `@backend-developer` | `.github/agents/backend-developer.md` | Go backend code, API routes, database migrations, Dockerfile changes |
| `@frontend-developer` | `.github/agents/frontend-developer.md` | React components, charts, screens, CSS/styling, TypeScript files |
| `@code-reviewer` | `.github/agents/code-reviewer.md` | Review staged/unstaged changes before committing |
| `@test-writer` | `.github/agents/test-writer.md` | Write Vitest tests for components and Go API routes |

**Built-in subagent references:**
- `/fleet` — Enable parallel task execution mode
- `@explore` (built-in) — Explore codebase structure (read-only, parallelizable)
- `@code-review` (built-in) — Review staged changes before committing
- `/rubber-duck` (built-in) — Get independent second opinion on plans/implementation

---

## How to Use This File

1. **Before making any change:** Read this file and check if the area you're working on has established decisions
2. **When making a new decision:** Append using the format above with today's date
3. **When agents work together:** Each agent should read this file at initialization via `/env` command or manual load

---

### [2026-06-03] Placeholder Strategy Decision
**Agent:** principal-architect (human)
**Summary:** All PH-* placeholder widgets remain in the codebase with visible mock data badges — nothing is removed. Placeholders are preserved as TODO markers for future implementation when real data sources become available.
**Rationale:** Mock data placeholders serve as UX preview targets and explicit work items for later phases. Removing them would lose both the visual design reference and the task tracking documentation. Each PH-* item should be clearly marked with a visible "mock data" badge so users know which widgets are not yet connected to real LiteLLM/Prometheus data.
**Impact:** All screens retain their current mock-data widgets; each gets or keeps a `MockBadge` affordance documenting its PH-* tracking ID in comments and TODO.md.

---

### [2026-06-03] Job History Data Source Decision
**Agent:** principal-architect (human)
**Summary:** Build our own `request_logs` table in PostgreSQL as the primary source, but seed it from LiteLLM's spend-logs tables where data model matches.
**Rationale:** Our own table gives us full control over schema and indexing for dashboard queries, while seeding from LiteLLM spend-logs ensures we have historical data on first connect without requiring users to wait for new requests to accumulate.
**Impact:** New `request_logs` migration in postgres/init.sql; backend read API at `/api/requests` or similar; seed script that queries LiteLLM's spend-logs during initial setup or manual sync command.

---

### [2026-06-03] Onboarding Scope Decision
**Agent:** principal-architect (human)
**Summary:** Onboarding wizard collects basics only: LiteLLM endpoint URL + optional API key. Advanced configuration (label filters, model exclusions, etc.) deferred to Settings screen post-onboarding.
**Rationale:** First-run friction should be minimal. A dedicated multi-step wizard guides users through connection validation before showing the dashboard. Complex config can be done later in the full Settings screen where there's more room for form fields and explanations.
**Impact:** New onboarding modal component; wizard steps: 1) Enter LiteLLM URL, 2) Test connection via `/api/health/connections`, 3) Persist to PostgreSQL via `PUT /api/config`, 4) Dismiss → show dashboard with live data.

---

### [2026-06-03] Time Range Refresh Mode Decision
**Agent:** principal-architect (human)
**Summary:** TimeRangeSelector defaults to auto-refresh every 5 seconds, with a "Live" toggle that switches to SSE/websocket-based near-real-time streaming.
**Rationale:** Auto-refresh at 5s is the practical default for most monitoring use cases. The Live mode should push data as close to real-time as possible via Server-Sent Events (SSE) — lighter weight than WebSockets, sufficient for dashboard data feeds.
**Impact:** TimeRangeSelector component gets a "Live" toggle; backend needs an SSE endpoint (e.g., `/api/stream/events`) that pushes metric updates; frontend switches from polling to EventSource when Live is enabled.




---

### [2026-06-03] Tokens/sec = Decode Rate (matches LM Studio `tg`)
**Agent:** Copilot CLI (Claude Opus 4.8)
**Summary:** The dashboard's headline "tokens per second" metric is defined as the **decode rate**: `(output_tokens  requests) / (total_latency_sum  ttft_sum)`, computed identically in `/api/summary`, `/api/tps`, `/api/models/rollup` and the Live screen. The old definition (`output_tokens / total_latency_sum`) under-reported because total latency includes prompt processing + queueing.
**Rationale:** Users validate the number against their local LM Studio server logs, which report `tg  80100 t/s` = `n_decoded / eval_time` (decode phase only). Subtracting summed TTFT from summed total latency isolates the generation window; subtracting `requests` from the token count attributes the first token (covered by TTFT) correctly. Guards: use decode time only when `> 0.001s`, else fall back to total latency, else 0; results clamped to [0, 5000] t/s to suppress Prometheus extrapolation spikes.
**Impact:** New `backend/api/tps.go` (`decodeRate` helper + `GET /api/tps` returning `{avg, series}`). `summary.go` and `models_rollup.go` use the same helper. The Overview "generation speed" panel is **relabelled "tokens / sec"**; its headline (avg) and chart (series) both come from `/api/tps` so they can never disagree. The per-bucket chart series is divided in Go (not a single clamp_min PromQL expression) to avoid manufactured spikes. **Known limitation:** when streaming TTFT is absent for some request classes (non-streaming, cached, errored), latency and TTFT observe different populations and the value falls back toward full-latency TPS.

---

### [2026-06-03] Job History via LiteLLM /spend/logs Poller
**Agent:** Copilot CLI (Claude Opus 4.8)
**Summary:** Implements the previously-decided `request_logs` source by polling LiteLLM's `/spend/logs` endpoint every 30s and upserting rows (keyed by `request_id`, `ON CONFLICT` idempotent) into PostgreSQL. `GET /api/requests` serves filtered/paginated rows; returns 503 when the store is disabled so the frontend falls back to mock data.
**Rationale:** Serving Job History from our own table (rather than hitting LiteLLM per page load) gives control over indexing/filtering and survives LiteLLM restarts. Poller is gated on `LITELLM_URL` env var; no-ops when unset or when the store is unavailable, preserving graceful degradation.
**Impact:** New `backend/internal/litellm` package (client + `StartPoller` + `ToRequestLog` mapper); `request_logs` migration + `UpsertRequestLogs`/`ListRequestLogs`/`LatestRequestLogTs` in `db/postgres.go`; `main.go` starts the poller under a cancellable context. **Known limitations:** (1) spend logs do not expose TTFT, so **per-request** t/s in Job History is duration-based (`tokensOut / duration`), not decode-only  distinct from the Prometheus decode TPS elsewhere; (2) `/spend/logs` is date-bounded and refetched each cycle (safe via upsert)  if LiteLLM paginates/caps results this could miss rows and would need paging.

---

### [2026-06-03] LiteLLM runs in-repo; Azure Foundry BYOK; Copilot CLI routed through the proxy
**Agent:** Copilot CLI (Claude Opus 4.8)
**Summary:** LiteLLM moved from an external host process into the repo as a 4th Docker Compose service (`litellm`, `ghcr.io/berriai/litellm:main-stable`), configured by the new `litellm/config.yaml`. The shipped config exposes an Azure AI Foundry model (`model_name: cto-foundry` → `azure_ai/Kimi-K2.6`, `api_base: https://ctofoundry.services.ai.azure.com`) with Prometheus success/failure callbacks. GitHub Copilot CLI is routed through the proxy (BYOK → `http://localhost:4000/v1`) so the dashboard observes CLI usage.
**Rationale:** A single in-repo point of model/provider config (no host `pip install`, no hard-coded `192.168.1.112` IP) makes the stack portable and reproducible. `azure_ai/` is the idiomatic LiteLLM provider for Foundry "Models" deployments; LiteLLM needs only the base host (it appends `/models/chat/completions` + api-version). Secrets stay in git-ignored `.env` (new `.env.example` template); the proxy is keyless by default to match the proven local-model BYOK flow, with optional `general_settings.master_key`.
**Impact:** New `litellm/config.yaml` + `litellm/README.md`; new `.env.example`; `docker-compose.yml` adds the `litellm` service and repoints `substrate-observe` env (`LITELLM_URL: http://litellm:4000`, `LITELLM_MASTER_KEY`) + `depends_on`; `prometheus/prometheus.yml` scrape target → `litellm:4000`; new `docs/copilot-cli-byok.md` (CLI env vars: `COPILOT_MODEL=cto-foundry`, `COPILOT_PROVIDER_BASE_URL=http://localhost:4000/v1`); `README.md`, `docs/local-setup.md`, `docs/connecting-the-dashboard.md` updated to make in-repo LiteLLM the default (host install demoted to "alternative"). **Open items:** confirm the exact Foundry deployment name (`Kimi-K2.6` assumed) and whether to enforce a proxy master key in shared environments.


### [2026-06-04] Tool Usage Pipeline Architecture — JSONB + Poller Enrichment + Callback Webhook
**Agent:** Copilot CLI (Phase 5 implementation)
**Summary:** Tool call tracking uses a **three-path capture pipeline**: (1) `GET /api/tools` analytics endpoint queries aggregated JSONB data from PostgreSQL; (2) background LiteLLM poller extracts tool metadata from SpendLogs.ToolCalls via `extractToolMetadata()` mapper and populates the `tools JSONB` + `tool_call_count INTEGER` columns in request_logs with a GIN index for containment queries; (3) optional fire-and-forget webhook callback (`POST /callback/tool-events`) accepts real-time tool events from LiteLLM's success callback. Frontend ToolsScreen calls `GET /api/tools` and falls back to mock data with visible badge when database is unavailable (503).
**Rationale:** LiteLLM does not natively expose per-tool-call metrics in its Prometheus scrape endpoint, so we built a complete capture→store→serve pipeline. JSONB column allows arbitrary tool call shapes without schema migrations; GIN index enables fast containment queries for tool name filtering (`@>` operator). The poller enriches existing spend logs (no new infrastructure needed), while the callback webhook provides real-time data for deployments that instrument LiteLLM's success_callbacks. Fire-and-forget pattern ensures callback failures never block LiteLLM proxy requests.
**Impact:** New `tools JSONB` column + `tool_call_count INTEGER` in request_logs migration; GIN index on tools column; new `GET /api/tools` and `POST /callback/tool-events` routes in backend/api/tools.go (321 lines); poller mapper enhanced with extractToolMetadata() and sanitizeToolName(); frontend api.ts adds tools() method; ToolsScreen replaces all mockData usage with real API calls + error handling. New litellm/substrate_callback.py module for fire-and-forget webhook integration. TypeScript compiles clean; Go backend builds clean.
**Known limitations:** (1) Tool data quality depends on LiteLLM SpendLogs.ToolCalls availability — not all deployments populate this field; the callback webhook provides an alternative capture path for instrumented deployments. (2) The callback extracts tool calls using three strategies (_metadata.tool_calls, message.tool_calls, token_details.tool_calls) but none are guaranteed to be present in every request shape.
**Convention going forward:** New tool analytics queries use `jsonb_array_elements(tools)` for aggregation, date_trunc('hour', ts) for trend sparklines. Frontend data fetching always handles 503 errors gracefully with mock fallback + visible badge. Callback webhook handlers never block the primary request path.

### [2026-06-04] VRAM Hybrid Architecture — Live Endpoint + PostgreSQL Poller
**Agent:** principal-architect (human, rubber-duck review session)
**Summary:** VRAM data uses a **hybrid dual-path architecture**: (1) `GET /api/gpu/live` endpoint calls nvidia-smi/rocm-smi directly on each request for real-time live screen gauges; (2) background poller enriches LiteLLM spend logs with VRAM measurements and batch-upserts to PostgreSQL, served via `GET /api/gpu/summary` for aggregated models/overview reporting. **maxVRAM comes from GPU hardware detection** (`TotalVRAMGB()`), NOT calculated from request_logs — it represents the physical VRAM ceiling of the GPU card (e.g., 16 GB RTX 4090).
**Rationale:** Open-source users have diverse GPU setups (NVIDIA, AMD, no GPU at all). The hybrid approach gives: (a) genuinely real-time live screen data without extra processes; (b) historical PostgreSQL-enriched reporting that survives LiteLLM restarts and works when poller was never configured; (c) low barrier to entry — one Go binary, no Prometheus exporters needed. Direct hardware detection for maxVRAM is more accurate than any formula estimation because it reads the actual GPU card capacity at query time.
**Impact:** New `GET /api/gpu/live` handler in Go backend; existing poller enhanced with VRAM enrichment step (every 30s); `getGPUSummary` endpoint wired to `gpu.Detect().TotalVRAMGB()` for max field instead of calculation from logs; frontend LiveScreen uses live endpoint, Models/Overview use summary from PostgreSQL. `docs/design/vram-stats.md` updated with hybrid architecture diagrams and dual-endpoint API contracts. Known limitation: nvidia-smi called on every live request — acceptable MVP tradeoff (50-200ms per call); caching moved to 3-second window in enricher, not the live endpoint.
