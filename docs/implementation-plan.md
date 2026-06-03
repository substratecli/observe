# Substrate Observe — LLM Observability Dashboard

## Implementation Plan

This document serves as the living implementation guide for building Substrate Observe, a self-hosted observability dashboard for monitoring LiteLLM-proxy-managed LLM usage in agentic development workflows.

---

## Table of Contents

1. [Project Overview](#project-overview)
2. [Design System Reference](#design-system-reference)
3. [Architecture Decision Record](#architecture-decision-record)
4. [Metrics Reference (from LiteLLM source)](#metrics-reference-from-litellm-source)
5. [UI Screen Specifications](#ui-screen-specifications)
6. [Implementation Phases — Path to MVP](#implementation-phases--path-to-mvp)
7. [Deployment & Configuration](#deployment--configuration)
8. [Testing Strategy](#testing-strategy)

---

## Project Overview

### Problem Statement

Agentic development tools (Claude Code, GitHub Copilot CLI, Cursor, etc.) route through LiteLLM Proxy to access self-hosted LLMs via LM Studio. While LiteLLM provides built-in Prometheus metrics at `/metrics`, there is no open-source dashboard for visualizing and tracking historic usage trends across models, agents, and time periods.

**Substrate Observe fills this gap.**

### Scope

- **In scope:** Dashboard to visualize LiteLLM Proxy Prometheus metrics — token usage, latency, error rates, model distribution over configurable time ranges
- **Out of scope (v1):** Multi-instance aggregation, authentication, alerting, real-time streaming, LLM model management (LiteLLM Admin UI covers this)

### Tech Stack Summary

| Layer | Technology | Rationale |
|-------|------------|-----------|
| Metrics source | LiteLLM Proxy `/metrics` endpoint | Built-in Prometheus callback, no custom instrumentation needed |
| Metrics storage | Prometheus | Battle-tested time-series DB, scrape-driven |
| Backend | Go (single binary) | Minimal Docker image (~15MB), query proxy layer between React and Prometheus |
| Frontend | React 18 + Vite + visx | Matches mockup design system, hand-built SVG chart primitives, proper build tooling |
| App metadata | PostgreSQL (`postgresql:16-alpine`) | JSONB support for dynamic label filters, matches production deployment |
| Deployment | Docker Compose | Three containers: `prometheus` + `postgres` + `substrate-observe` |

---

## Design System Reference

All UI must follow the Substrate design system defined in these reference files:

### Primary Design Files

- **`docs/reference/colors_and_type.css`** — Complete design token definition
  - Dark palette (primary): `--ink`, `--ink-1`, `--ink-2`, `--rule`, `--frost`, `--cyan`, `--rust`, etc.
  - Light palette (secondary): `--paper`, `--paper-deep`, for docs/print contexts
  - Type scale: `--text-xs` through `--text-6xl` with paired line heights and weights
  - Font families: Geist (display/ui), Geist Mono (monospace/code)

### Mockup Reference

- **`docs/reference/LLM Observability.html`** — Wireframe shell defining screen structure
  - Single-page React application layout with left navigation sidebar
  - CSS classes defined: `.obs-nav`, `.obs-tr`, `.obs-feed`, `.obs-drawer`, `.obs-pulse`
  - Subtle cyan grid background texture on body

### UI Implementation Rules

1. **All styles must use design tokens** from `colors_and_type.css` — no hardcoded values
2. **Dark theme throughout** the application (`--ink` as primary background)
3. **Square corners everywhere** except form controls (follows Substrate pattern: `--radius-sm` for form only, `--radius: 0` for everything else)
4. **Subtle cyan grid texture** on body via pseudo-element matching mockup spec
5. **Brand wordmark:** `<span class="wm">observe<span class="cur"></span></span>` in sidebar — the `.cur` element renders as a cyan cursor bar, add `.blink` class for interactive contexts

### Brand Assets

Brand logos and icons are located in `brand/logos/dark/`:

| File | Description | Usage |
|------|-------------|-------|
| `substrate_on-ink.svg` (444B) | Main wordmark SVG | Sidebar logo, dashboard header |
| `substrate_on-ink-medium.png` (28KB) | Medium PNG fallback | Fallback for non-SVG browsers |
| `substrate_on-ink-transparent.svg` (396B) | Transparent variant | Over non-dark backgrounds |
| `substrate_on-ink-transparent-medium.png` (33KB) | Transparent PNG fallback | Over non-dark backgrounds |
| `s_on-ink.svg` (435B) | Short "S" mark SVG | Sidebar collapsed, favicon placeholder |
| `s_on-ink-medium.png` (12KB) | Medium "S" PNG | Favicon, sidebar icon fallback |
| `s_on-ink-transparent.svg` (388B) | Transparent short variant | Over non-dark backgrounds |
| `s_on-ink-transparent-medium.png` (12KB) | Transparent medium PNG | Fallback transparent version |

**Sidebar wordmark pattern:** `<span class="wm">observe<span class="cur"></span></span>` where `.cur` renders as a cyan cursor bar. Add `.blink` class for interactive contexts.

### Agent Patterns

#### Rubber Duck Review Pattern (Validation Sub-Agent)

After each implementation phase, run a validation pass using the `explore` or `general-purpose` agent:
1. **Launch:** Start an `explore` agent with prompt to review implementation against this plan
2. **Check for:** design token usage, brand asset correctness, PostgreSQL over SQLite, thin proxy pattern compliance
3. **Report only:** Agent should identify violations and suggest fixes — do NOT auto-modify code during review
4. **Decision:** Fix reported issues before marking phase complete

#### Code Review Pattern (In-Progress)

During implementation for complex components:
1. Use the `code-review` agent on staged changes before committing
2. Focus on architecture compliance, metric query correctness, error handling patterns
3. Linters handle style/formatting — skip those in code review prompts

### CSS File Mapping

| Source | Destination | Notes |
|--------|-------------|-------|
| `docs/reference/colors_and_type.css` | `frontend/src/styles/substrate.css` | Direct copy + mockup `.obs-*` CSS overrides appended at end |

---

## Architecture Decision Record

### Component Layout

```
┌─────────────┐     OpenAI API    ┌──────────┐      /metrics     ┌──────────┐
│  Claude Code │ ───────────────► │ LiteLLM  │ ◄──────────────► │Prometheus│
│  Copilot CLI │                  │ Proxy    │                 │ (TSDB)   │
│  Cursor etc. │                  └────┬─────┘                 └────┬─────┘
│  ...        │                      ▲                              │
└─────────────┘                      │ scrape                                │ HTTP /api/v1/*
                                     ▼                                   ▼
                              ┌──────────────┐                    ┌─────────────┐
                              │   Go Backend  │ ◄──────────────► │ React SPA   │
                              │ (thin proxy,  │    Substrate     │ (React/TSX) │
                              │  PostgreSQL for│   design         │ Vite + visx   │
                              │  app config)  │                    └─────────────┘
                              └──────────────┘
                                      │
                              ┌──────────────┐
                              │   PostgreSQL  │
                              │ (app metadata,│
                              │  saved queries│
                              │  dashboard   │
                              │  configs)     │
                              └──────────────┘

Docker Compose services:
  - prometheus          # Scrape LiteLLM /metrics endpoint
  - postgres            # PostgreSQL 16 Alpine — app metadata, config, saved queries
  - substrate-observe   # Go backend serving React SPA on port 8080
```

### Query Proxy Pattern

Frontend never talks directly to Prometheus. All queries flow through Go backend which provides:
1. **Security boundary** — Prometheus `/api/v1/*` endpoints not exposed externally
2. **Query abstraction** — Frontend sends friendly metric names, backend translates to actual LiteLLM PromQL
3. **Error handling** — Consistent JSON error responses instead of Prometheus API errors

### Metric Translation Map

Frontend-friendly metric names map to actual LiteLLM Prometheus metrics:

| Frontend Name | Actual LiteLLM Metric Name | Type | Dashboard Use |
|---------------|---------------------------|------|---------------|
| `total_requests` | `litellm_proxy_total_requests_metric` | Counter | Primary traffic indicator |
| `failed_requests` | `litellm_proxy_failed_requests_metric` | Counter | Error rate tracking |
| `total_tokens` | `litellm_total_tokens_metric` | Counter | Usage volume |
| `input_tokens` | `litellm_input_tokens_metric` | Counter | Context window utilization |
| `output_tokens` | `litellm_output_tokens_metric` | Counter | Model output volume |
| `avg_latency` | `litellm_request_total_latency_metric` | Histogram | End-to-end request latency |
| `ttft` (time-to-first-token) | `litellm_llm_api_time_to_first_token_metric` | Histogram | Streaming UX quality |

> See [Metrics Reference section](#metrics-reference-from-litellm-source) for complete list of all 20+ metrics from LiteLLM source.

---

## Metrics Reference (from LiteLLM source)

The following metrics are **verified** by inspecting the actual [BerriAI/litellm](https://github.com/BerriAI/litellm/blob/main/litellm/integrations/prometheus.py) source code. All metric names, types, and labels match production implementation.

### Core Request Metrics

| Metric Name | Type | Labels | Dashboard Use |
|------------|------|--------|---------------|
| `litellm_proxy_total_requests_metric` | Counter | `model`, `deployment_name`, `api_base`, `user_api_key_alias`, `end_user`, `request_type` | Total request count — primary traffic metric |
| `litellm_proxy_failed_requests_metric` | Counter | `model`, `deployment_name`, `error_code`, `error_class`, `api_base`, `request_type` | Error rate / failure tracking by error code and model |

### Latency Metrics (Histograms)

| Metric Name | Type | Labels | Dashboard Use |
|------------|------|--------|---------------|
| `litellm_request_total_latency_metric` | Histogram | `model`, `deployment_name`, `api_base`, `request_type` | Total request latency — end-to-end timing |
| `litellm_llm_api_latency_metric` | Histogram | `model`, `deployment_name`, `api_base` | LLM API latency only (excludes proxy overhead) |
| `litellm_llm_api_time_to_first_token_metric` | Histogram | `model`, `deployment_name`, `api_base` | Time to first token — streaming UX indicator |

### Token Usage Metrics (Counters)

| Metric Name | Type | Labels | Dashboard Use |
|------------|------|--------|---------------|
| `litellm_total_tokens_metric` | Counter | `model`, `deployment_name`, `api_base` | Total tokens consumed — primary usage metric |
| `litellm_input_tokens_metric` | Counter | `model`, `deployment_name`, `api_base` | Input/prompt tokens — context window utilization |
| `litellm_output_tokens_metric` | Counter | `model`, `deployment_name`, `api_base` | Output/completion tokens — model output volume |

### Advanced Token Metrics (Counters)

| Metric Name | Type | Labels | Dashboard Use |
|------------|------|--------|---------------|
| `litellm_input_cached_tokens_metric` | Counter | `model`, `deployment_name`, `api_base` | Cached input tokens — caching hit rate indicator |
| `litellm_input_cache_creation_tokens_metric` | Counter | `model`, `deployment_name`, `api_base` | Cache creation tokens — new cache writes |
| `litellm_input_audio_tokens_metric` | Counter | `model`, `deployment_name`, `api_base` | Audio input tokens (multimodal models) |
| `litellm_output_reasoning_tokens_metric` | Counter | `model`, `deployment_name`, `api_base` | Reasoning/thinking tokens (o-series models) |
| `litellm_output_audio_tokens_metric` | Counter | `model`, `deployment_name`, `api_base` | Audio output tokens (multimodal models) |

### Spend & Budget Metrics

| Metric Name | Type | Labels | Dashboard Use |
|------------|------|--------|---------------|
| `litellm_spend_metric` | Counter | `model`, `deployment_name`, `api_base`, `user_api_key_alias`, `end_user` | Spend tracking — USD cost per model/request |

### Deployment & Routing Metrics

| Metric Name | Type | Labels | Dashboard Use |
|------------|------|--------|---------------|
| `litellm_deployment_total_requests` | Counter | `model`, `deployment_name`, `api_base`, `success` | Per-deployment routing — which model instance handles traffic |
| `litellm_deployment_success_responses` | Counter | `model`, `deployment_name`, `api_base` | Success/fail per deployment |
| `litellm_deployment_failure_responses` | Counter | `model`, `deployment_name`, `api_base`, `error_class`, `error_code` | Failure details per deployment |
| `litellm_deployment_latency_per_output_token` | Histogram | `model`, `deployment_name`, `api_base` | Tokens-per-second throughput |

### Cache & Overhead Metrics

| Metric Name | Type | Labels | Dashboard Use |
|------------|------|--------|---------------|
| `litellm_cache_hits_metric` | Counter | `model`, `deployment_name` | Cache hit rate — caching effectiveness |
| `litellm_cache_misses_metric` | Counter | `model`, `deployment_name` | Cache miss rate |

### Guardrail Metrics

| Metric Name | Type | Labels | Dashboard Use |
|------------|------|--------|---------------|
| `litellm_guardrail_requests_total` | Counter | `guardrail_type`, `model` | Guardrail invocation counts |
| `litellm_guardrail_errors_total` | Counter | `guardrail_type`, `error_class` | Guardrail error tracking |

### Service Health Metrics

| Metric Name | Type | Labels | Dashboard Use |
|------------|------|--------|---------------|
| `{service}_total_requests` (redis, postgres, llm_api, etc.) | Counter | `function_name`, `error_class` | Service health — Redis/Postgres/LLM API errors per service type |

### Time Range PromQL Patterns

For all queries across time ranges:

```promql
# Real-time (streaming)
rate(litellm_proxy_total_requests_metric[30s])

# 24h
sum_over_time(litellm_proxy_total_requests_metric[5m])[24h:] / 60 * rate(...[1m])

# 7d
sum(litellm_proxy_total_requests_metric{model=~".*"}) by (model)

# 30d
rate(litellm_proxy_total_requests_metric[5m])[30d:]

# Custom range (Prometheus query_range API handles this via start/end params)
```

> **Note:** Prometheus `/api/v1/query_range` endpoint accepts `start`, `end`, and `step` parameters. The Go backend forwards these to Prometheus, enabling any time range the user selects in the UI.

---

## UI Screen Specifications

> **Source of truth:** the working prototype in `docs/reference/prototype/` (run it to see the
> target). It is a fully-mocked client-side React app — 7 screens, 8 hand-built SVG chart
> primitives, a shared shell, and a seeded mock-telemetry layer (`js/data.js`). The production
> frontend reproduces this **pixel- and copy-accurately** with Vite + TypeScript + **visx**, then
> wires real LiteLLM/Prometheus data where it exists (see the Data-Source Mapping table below).

### Information Architecture — 7 screens, 3 nav groups

The prototype is **local-inference flavoured** (VRAM, llama.cpp runtime, per-request job log). We
keep its visual structure but source data from LiteLLM/Prometheus where available; local-only
widgets are explicit placeholders (flagged in `TODO.md`).

| Group | Screen | Route id | Title (crumb / display) |
|-------|--------|----------|-------------------------|
| monitor | Overview | `overview` | MONITOR / **Overview** |
| monitor | Live stream | `live` | MONITOR / **Live stream** |
| analyze | Models | `models` | ANALYZE / **Models** |
| analyze | Job history | `jobs` | ANALYZE / **Job history** |
| analyze | Tool usage | `tools` | ANALYZE / **Tool usage** |
| account | Costs & consumption | `costs` | ACCOUNT / **Costs & consumption** |
| account | Config & changes | `settings` | ACCOUNT / **Config & changes** |

### Shared shell (every screen)

- **Sidebar** (236px): wordmark `substrate`+`observe`; three labelled groups; active item = cyan
  text + 1px left cyan border + `--ink-1` bg; user footer (avatar `mo` · `m.okafor` ·
  `acme-platform`).
- **Topbar** (sticky, h60, blurred): crumb (mono 10.5 uppercase) + title (display 22/700); right
  side a **live toggle** (only on Live stream) wrapping `LiveDot`, and a **Segmented range** control
  (`1h` / `24h` / `7d` / `30d`). Range is global app state and re-queries every screen except
  Config & changes.
- **Global app state:** route, selected range, `live` flag (1 Hz tick driving the Live stream),
  and drill-in (open a job → Job history + `JobDrawer`).

### Chart primitives (visx) — `components/charts/`

| Primitive | Purpose | Notes |
|-----------|---------|-------|
| `TimeChart` | single-series area+line, time x-axis | hairline gridlines, mono labels, crosshair + hover tooltip; padL46/padB22, stroke 1.6 |
| `StackedTokens` | tokens in (bottom) + out (top) stacked area | cyanDeep 0.45 / cyan 0.28; hover tooltip in/out |
| `Sparkline` | inline trend, no axes | responsive or pinned `width` (table cells) |
| `BarRow` | horizontal ranked bar | track `--rule-soft` + colored fill |
| `ArcGauge` | 270° radial gauge (custom SVG) | amber >0.75, rust >0.9; center value + sub |
| `Histogram` | vertical bars (TTFT distribution) | hover highlight + bucket tooltip |
| `Heatmap` | 7×24 activity grid | `@visx/heatmap`; ink→cyan lerp; day/hour labels |
| `PercentileBar` | p50/p95/p99 horizontal bars | cyan / amber / rust |
| `Tooltip`, `Legend` | shared floating label + swatch | flips side past 62% width |

### Screen 1 — Overview (`overview`)

1. **KPI grid** (4×2, 1px `--rule` seams): tokens processed (+ in/out sub), requests, throughput
   (t/s), time to first token (ms), vram in use (%), error rate (%), tool calls, consumption ($).
   Each KPI: eyebrow label, value (mono 30), delta arrow (green good / rust bad), sparkline.
2. **§ 01 Throughput** — `StackedTokens` (token throughput in/out) + `generation speed` panel (big
   t/s avg + `TimeChart`).
3. **§ 02 Models & activity** — `model load distribution` (ranked `BarRow` per model, “view all →”
   drills to Models) + `request volume — 7d × 24h` `Heatmap`.
4. **TTFT distribution** `Histogram` + **recent jobs** `Table` (“job history →” drills to Jobs;
   rows clickable → `JobDrawer`).

### Screen 2 — Live stream (`live`)

1. Paused banner (when `live` off). 2. Four live KPI panels: live throughput (t/s, big 40, green),
latency · ttft (ms), requests / 10s, vram utilization (`ArcGauge`, “48 GB total”). 3. **incoming
requests** feed (1 Hz, newest row gets `.obs-feed-new`; time · client → model · tokens · t/s) +
right column **vram timeline** (`Sparkline`) and **loaded models** (resident/evicted).

### Screen 3 — Models (`models`)

1. **Model picker chips** (per model: dot, name+params, t/s · resident/evicted; active = top accent
   border). 2. **§ 01 `<model>`** detail: 8-stat grid (requests, throughput, ttft p50, tokens, error
   rate, avg context, consumption, vram footprint) + meta (quant · size GB · ctx). 3. `throughput
   over time` `TimeChart` + `speed percentiles` (`PercentileBar` for t/s and TTFT). 4. **§ 02 Compare
   all models** `Table` (requests, tokens, t/s, ttft, err %, cost, trend `Sparkline`; row → select).

### Screen 4 — Job history (`jobs`)

1. **Filter bar:** status `Segmented` (all/ok/err/timeout with counts), model `<select>`, free-text
   search, “N of M jobs”. 2. Jobs `Table` (job id, time, client, model, type, tok in/out, t/s, ttft,
   tools, status). 3. **`JobDrawer`** (slide-in): request waterfall (ttft + generation), 6-stat grid,
   raw request block (POST endpoint, client, model, stream).

### Screen 5 — Tool usage (`tools`)

1. KPIs: tool calls, distinct tools, success rate, failed calls. 2. **§ 01 Tool invocation ranking**
`Table` (tool(), calls, volume `BarRow`, success %, avg latency, trend `Sparkline`).

### Screen 6 — Costs & consumption (`costs`)

1. KPIs: consumption ($), blended rate ($/M), energy (kWh + gpu-hours), projected / mo. 2. **Savings
callout** (local cost vs equivalent hosted API vs avoided spend, green accent). 3. **§ 01 Consumption
over time** `TimeChart`. 4. **§ 02 By model** `Table` (tokens, $/M, share `BarRow`, cost).

### Screen 7 — Config & changes (`settings`)

1. **§ 01 Runtime configuration** — `active parameters` form (default model, context length, max
concurrent, gpu layers, flash attention, quantization) + Apply/Revert; `config snapshot` TOML view.
2. **§ 02 Change history** — timeline (field, model, from→to, who, relative time; kind dot:
config/model/deploy).

### Data-Source Mapping — REAL (wire now) vs PLACEHOLDER

**Wire to real LiteLLM/Prometheus data in this effort:**

| UI element | Source metric / query |
|------------|-----------------------|
| Tokens processed / in / out | `litellm_total\|input\|output_tokens_metric` |
| Requests | `litellm_proxy_total_requests_metric` |
| Error rate | `failed_requests / total_requests` |
| Time to first token (value, histogram, p50/p95/p99) | `litellm_llm_api_time_to_first_token_metric` |
| Latency / percentiles | `litellm_request_total_latency_metric`, `litellm_llm_api_latency_metric` |
| Consumption / cost (KPI, over-time, by-model) | `litellm_spend_metric` |
| Per-model rollups (requests, tokens, spend, latency) | group by `model` label → `GET /api/models/rollup` |
| Tokens/sec — decode rate (Overview headline + chart, Live, per-model) | `output_tokens ÷ (total_latency_sum − ttft_sum)` → `GET /api/tps`, `GET /api/summary`; matches LM Studio `tg` |
| Recent jobs / Job history / `JobDrawer` | LiteLLM `/spend/logs` polled into PostgreSQL `request_logs` → `GET /api/requests` |
| Request-volume heatmap (7d×24h) | bucketed `total_requests` range query |
| Model picker / dropdown | Prometheus `label_values(model)` |

**Placeholder — no LiteLLM/Prometheus source yet (kept on mock data, flagged in `TODO.md`):**

| UI element | Why placeholder / future source |
|------------|---------------------------------|
| VRAM in use / footprint / gauge / timeline | local GPU/node exporter (not LiteLLM) |
| Tool calls KPI + entire Tool usage screen | needs tool-call instrumentation |
| Live stream feed + resident/evicted models | needs streaming source + LM Studio API |
| Avg context used | not a LiteLLM metric |
| Costs: energy (kWh), gpu-hours, savings, projected/mo | derived assumptions |
| Config & changes (runtime params, change history) | llama.cpp/LM Studio runtime config; change-log can be backed by PostgreSQL `config_changes` |

### Responsive Behavior

| Breakpoint | Behavior |
|------------|----------|
| Desktop (>1024px) | Full sidebar visible, all charts and tables full-width |
| Tablet (768–1024px) | Sidebar collapses to icon-only, metric/stat grids reflow |
| Mobile (<768px) | Sidebar hidden behind hamburger, all components single-column |

---

## Implementation Phases — Path to MVP

This is the **living, holistic plan to MVP launch**. It is sequenced to minimise rework:
**contracts → integration → validation → polish → hardening → release**. Each phase is sized
to be handed to a sub-agent with a clear boundary, defined outcomes, and validation gates.

### How to execute this plan with sub-agents

- **Owner** names the custom agent that should drive the phase (`@backend-developer`,
  `@frontend-developer`, `@test-writer`, `@code-reviewer`). The main agent orchestrates and
  resolves cross-phase dependencies.
- **Do not skip validation gates.** A phase is only `DONE` when every checkbox is verified.
- **Run the Rubber Duck review** (different model) before marking any non-trivial phase complete,
  and run `@code-reviewer` on staged changes before committing.
- **Docker Compose smoke test is a recurring gate** — re-run `docker compose up --build` +
  `curl localhost:8080/health` after every integration phase, not just at the end.

### Status legend

| Marker | Meaning |
|--------|---------|
| ✅ DONE | Implemented and validated |
| 🟡 IN PROGRESS / PARTIAL | Started; scaffolding exists but not wired/validated |
| ⬜ TODO | Not started |

### MVP phase map

| Phase | Title | Owner | Status |
|-------|-------|-------|--------|
| 1 | Foundation — Docker Compose + skeleton | `@backend-developer` + `@frontend-developer` | ✅ DONE |
| 2 | Prototype port — 7 screens (mock data) | `@frontend-developer` | ✅ DONE |
| 3 | Backend data layer — Prometheus proxy + Postgres | `@backend-developer` | 🟡 PARTIAL |
| 4 | Data contract — loading/empty/error/mock fallback | `@frontend-developer` + `@backend-developer` | ⬜ TODO |
| 5 | Wire real data into source-backed screens | `@frontend-developer` | ⬜ TODO |
| 6 | Settings persistence + onboarding flow | `@backend-developer` + `@frontend-developer` | ⬜ TODO |
| 7 | Live LiteLLM validation pass | `@backend-developer` | ⬜ TODO |
| 8 | Responsive, a11y, error-state polish | `@frontend-developer` | ⬜ TODO |
| 9 | Test coverage & hardening | `@test-writer` | ⬜ TODO |
| 10 | Final review & release readiness | `@code-reviewer` | ⬜ TODO |

---

### Phase 1: Foundation — Docker Compose + Skeleton ✅ DONE

**Objective:** All containers running, Go backend health check responding, React shell rendering the
Substrate dark-theme layout.

**Outcomes (delivered):**
- `docker-compose.yml` (prometheus + postgres + substrate-observe), multi-stage `Dockerfile`
  (~15MB final image), `.dockerignore`.
- Go backend (`backend/main.go`) with `/health` and static SPA serving.
- React app shell (Vite + TS) with Substrate design tokens, cyan grid background, wordmark.
- `prometheus/prometheus.yml` scrape config; `postgres/init.sql` bootstrap.

**Validation (all met):**
- [x] `docker compose up --build` starts all three containers
- [x] `curl localhost:8080/health` → `{"status":"ok"}`
- [x] SPA renders dark theme + cyan accents + Substrate wordmark
- [x] `pg_isready -U substrate -d observe` healthcheck passes (no spurious `database "substrate" does not exist`)

---

### Phase 2: Prototype Port — 7 Screens (mock data) ✅ DONE

**Objective:** Reproduce the working prototype (`docs/reference/prototype/`) pixel- and
copy-accurately in the production frontend, rendering seeded mock telemetry.

**Outcomes (delivered):**
- 7 screens: `Overview`, `Live`, `Models`, `Jobs`, `Tools`, `Costs`, `Settings`
  (`frontend/src/screens/*`).
- Shared shell: `Sidebar`, `Topbar`, `primitives.tsx`; react-router (7 routes);
  `app/AppContext.tsx` global state (range / live tick / drill-in / JobDrawer).
- 8 visx chart primitives (`components/charts/*`): TimeChart, StackedTokens, Sparkline, BarRow,
  ArcGauge, Histogram, Heatmap, PercentileBar.
- `lib/mockData.ts` (seeded RNG), `lib/tokens.ts` (no hardcoded hex), `lib/format.ts`.
- 20 vitest tests passing; `tsc && vite build` clean.

**Validation (all met):**
- [x] Every screen matches prototype structure, copy, and sizing
- [x] No hardcoded color values — all via `lib/tokens.ts` / `var(--token)`
- [x] Brand assets used per the [Brand Assets](#brand-assets) table (not invented)
- [x] All placeholder widgets flagged in `TODO.md` (`PH-*` items)
- [x] `npm run build` clean; `vitest run` green

---

### Phase 3: Backend Data Layer — Prometheus Proxy + Postgres ✅ DONE

**Owner:** `@backend-developer`

**Objective:** Thin Go proxy translating friendly metric names → LiteLLM PromQL, plus PostgreSQL
config persistence — both degrading gracefully when a dependency is down.

**Outcomes (delivered):**
- `backend/api/prometheus.go` — `metricMap` (friendly→LiteLLM), thin proxy to Prometheus
  `/api/v1/query` & `/api/v1/query_range`, `RegisterRoutes`. `/api/metrics` supports `agg=sum`
  to collapse per-label series into one aggregate line for area charts.
- `backend/api/{summary,histogram,heatmap}.go` — aggregate KPI / TTFT-distribution / 7×24 heatmap
  endpoints (return zeros when Prometheus unreachable).
- `backend/api/models.go` — `GET /api/models?metric=...` label-values endpoint.
- `backend/api/connections.go` — `GET /api/health/connections` discriminator (prometheus-down /
  no-litellm / ok) that drives onboarding (replaces a per-endpoint `source` field).
- `backend/api/config.go` + `internal/db/postgres.go` — pgx/v5 pool, 3-table migration
  (`dashboard_config`, `saved_queries`, `config_changes`); nil-store ⇒ `/api/config*` returns 503.
- Frontend client built: `lib/api.ts`, `lib/promql-builder.ts` (typed; `rangeToWindow`,
  `api.summary/models/histogram/heatmap/metrics/instant/connections`, `summaryWindow`).
- `go build/vet/test` green (`connections_test.go` covers proxy + health discriminator).

**Design note:** rather than a per-response `source: live|empty|error` envelope, degraded state is
discriminated by `/api/health/connections` (single source of truth for onboarding) + the frontend
`DataState` contract. Endpoints stay thin passthroughs; this keeps the proxy simple and the
"down vs no-traffic" ambiguity resolved in one place.

**Validation gate:**
- [x] `/api/summary`, `/api/histogram`, `/api/heatmap` respond (zeros when Prometheus down)
- [x] `/api/config*` persists to Postgres; returns 503 when DB unreachable
- [x] `/api/models` returns label values from Prometheus
- [x] `/api/health/connections` discriminates down / no-litellm / ok
- [x] `go test ./api/` covers proxy + health discriminator + config CRUD

---

### Phase 4: Data Contract — Loading / Empty / Error / Mock Fallback ✅ DONE

**Owner:** `@frontend-developer` (with `@backend-developer` for the envelope shape)

**Objective:** Standardise degraded-state behavior **before** wiring screens, so every widget
handles live / empty / error / mock-fallback identically. This is the highest-leverage
rework-prevention step.

**Outcomes (delivered):**
1. **Connection discriminator** (backend): `GET /api/health/connections` → `{prometheus, litellm, store}`
   (chosen over a per-endpoint `source` field — see Phase 3 design note).
2. **Frontend async model**: `lib/useAsync.ts` returns `{status, data, error, reload}` with
   AbortController cancellation; `lib/connections.ts` derives `ok|no-litellm|prometheus-down`.
3. **Fallback rules**: real-source widgets show explicit loading/empty/error via `DataState`
   (never silently render mock); placeholder widgets keep mock + a visible `MOCK` badge.
4. **Shared UI states**: `components/states/DataState.tsx` (loading/empty/error + retry) and
   `components/states/MockBadge.tsx`; `app/ConnectionContext.tsx` polls health every 30s and
   `components/Onboarding.tsx` renders the setup banner until health is `ok`.
5. **Proven end-to-end** on the Overview KPI grid before broad rollout.

**Validation gate:**
- [x] Discriminator implemented; `/api/health/connections` consumed app-wide via `ConnectionProvider`
- [x] `useAsync()` exposes loading/success/error with `reload`; cancels on unmount/dep change
- [x] Placeholder widgets render a visible `MOCK` badge; real widgets never fake data
- [x] Time-range change triggers refetch of all dependent widgets on the pilot screen
- [x] Live mode polling has a single interval, cleans up on unmount (no runaway/leak)
- [x] Pilot screen (Overview KPIs) passes live, empty, error, and Prometheus-down cases

---

### Phase 5: Wire Real Data into Source-Backed Screens 🟡 PARTIAL

**Owner:** `@frontend-developer`

**Objective:** Replace mock data with real Prometheus data on every widget that has a verified
LiteLLM source (per the [Data-Source Mapping](#data-source-mapping--real-wire-now-vs-placeholder)),
using the Phase 4 contract. Placeholder widgets stay on mock with their `MOCK` badge.

**Wired to real data (delivered):**
- **Overview KPIs:** tokens (total/in/out), requests, error rate, TTFT value, consumption
  (`/api/summary`). Throughput/VRAM/tool-calls KPIs stay mock-badged.
- **Overview charts:** token throughput in/out stacked area (`/api/metrics?agg=sum`), TTFT
  distribution histogram (`/api/histogram`), request-volume heatmap (`/api/heatmap`) — each wrapped
  in `DataState`.
- **Live:** throughput (t/s), TTFT (ms), requests/10s polled from a short trailing-window
  `/api/summary` (5s cadence, paused with the live toggle, rolling buffer for sparklines).

**Still mock-badged on these screens:** generation t/s, per-model load distribution, recent-jobs
feed, VRAM gauge/timeline, resident/evicted models.

**Remaining to close this phase:**
- **Models:** per-model rollups (requests, tokens, spend, latency, err %), throughput-over-time,
  speed/TTFT percentiles, compare-all table, model picker (label_values).
- **Costs:** consumption KPI + over-time + by-model (`litellm_spend_metric`), blended rate.

**Keep explicit placeholders:** VRAM, generation t/s, tool calls + Tool usage screen, job
history + `JobDrawer`, live feed + resident/evicted models, avg context, energy/kWh/savings,
runtime config + change history (change-log may later be backed by `config_changes`).

**Steps (per screen):** swap `mockData` reads for `useAsync` + `api.*` calls → map response to existing
chart props → wrap in `DataState` for loading/empty/error → clear the corresponding `PH-*` TODO item
only if fully real.

**Validation gate (each wired screen):**
- [x] Overview + Live render correctly with **live** Prometheus data
- [x] Real widgets render an **empty** state on empty results (not mock) via `DataState`
- [x] Real widgets render an **error** state with retry when Prometheus is down; backend stays healthy
- [x] Placeholder widgets still show `MOCK` badge and remain in `TODO.md`
- [x] Range selector refetches all real Overview widgets
- [ ] Models + Costs screens wired to real data
- [x] `vite build` + `vitest run` green

---

### Phase 6: Settings Persistence + Onboarding Flow ⬜ TODO

**Owner:** `@backend-developer` + `@frontend-developer`

**Objective:** Make connection config editable and persistent, and guide a first-time user through
connecting LiteLLM / Prometheus from the UI — surfacing connection health via the Phase 4 status model.

**Steps:**
1. Backend: `GET/PUT /api/config` for dashboard settings (Prometheus URL, retention, model
   exclusions, saved queries) persisted to `dashboard_config`; record edits in `config_changes`.
2. Backend: `GET /api/health/connections` reporting Prometheus + Postgres reachability + scrape
   target status.
3. Frontend: wire the **Settings** screen `active parameters` form to `/api/config` (Apply/Revert),
   and back the **Change history** timeline with `config_changes`.
4. Frontend: **Onboarding** — a first-run banner/modal when no LiteLLM metrics are detected, with
   step-by-step LiteLLM `success_callback: ["prometheus"]` instructions and a live "connection
   status" indicator (green when metrics start flowing).

**Files:** `backend/api/config.go`, `backend/api/health.go` (new),
`frontend/src/screens/SettingsScreen.tsx`, `frontend/src/components/Onboarding*.tsx` (new),
`frontend/src/lib/config.ts`.

**Validation gate:**
- [ ] A fresh `docker compose up --build` install is fully configurable from the UI — no manual DB edits
- [ ] Settings persist across container restart (PostgreSQL-backed)
- [ ] Config edits appear in the Change history timeline
- [ ] `/api/health/connections` reflects Prometheus/Postgres up/down accurately
- [ ] Onboarding appears when no metrics are present and clears once metrics flow
- [ ] DB down ⇒ config APIs degrade predictably (503), static dashboard still loads

---

### Phase 7: Live LiteLLM Validation Pass ⬜ TODO

**Owner:** `@backend-developer`

**Objective:** Validate the proxy against a **real** LiteLLM instance before polishing — confirm
metric names, label sets, histogram bucket names, and PromQL assumptions against live data
(mock data can hide missing labels or renamed metrics).

**Steps:**
1. Stand up (or point at) a real LiteLLM proxy with the Prometheus callback enabled.
2. Drive representative traffic; scrape `/metrics` and diff actual metric/label names against the
   [Metrics Reference](#metrics-reference-from-litellm-source) and `metricMap`.
3. Fix any divergent metric names, label keys, or histogram bucket assumptions in the proxy/PromQL.
4. Produce a **confirmed vs unsupported** metrics list and update the Data-Source Mapping +
   `TODO.md` placeholders accordingly.

**Validation gate:**
- [ ] Every wired widget shows correct values from real LiteLLM traffic
- [ ] Metric names, labels, and histogram buckets verified against live `/metrics`
- [ ] Documented confirmed/unsupported metric list committed to this plan
- [ ] Bad PromQL / query timeout surfaces an actionable error (not a blank chart)

---

### Phase 8: Responsive, A11y, and Error-State Polish ⬜ TODO

**Owner:** `@frontend-developer`

**Objective:** Make the MVP usable across screen sizes and failure modes.

**Steps:**
1. Responsive breakpoints per the [Responsive Behavior](#responsive-behavior) table (desktop /
   tablet icon-rail / mobile hamburger); reflow KPI & stat grids.
2. Ensure **no screen** has an unhandled loading / empty / error state.
3. A11y: focus states, keyboard nav for sidebar + JobDrawer, ARIA labels on charts, color-contrast
   check, `prefers-reduced-motion` disables animations.

**Validation gate:**
- [ ] Sidebar collapses to icon-rail (tablet) and hamburger (mobile); grids reflow single-column
- [ ] Every screen handles loading/empty/error with no console errors
- [ ] Keyboard navigation works for nav + drawer; charts have accessible labels
- [ ] `prefers-reduced-motion` respected
- [ ] `vite build` + `vitest run` green

---

### Phase 9: Test Coverage & Hardening ⬜ TODO

**Owner:** `@test-writer`

**Objective:** Lock behavior before release, covering degraded infrastructure — not just happy paths.

**Focus areas:**
- API fallback behavior (live / empty / error / mock) via `useMetric()`.
- `promql-builder` correctness (metric + label-filter → PromQL string).
- Backend proxy + label-values + config CRUD (`httptest` Prometheus, Postgres via testcontainers or
  ephemeral instance).
- Screen loading/empty/error rendering (RTL).
- Docker Compose smoke path (`up --build` → `/health` → seeded query).

**Validation gate:**
- [ ] Frontend + backend test suites green in CI-equivalent local run
- [ ] Tests cover Prometheus-down and Postgres-down degraded paths
- [ ] `promql-builder` and proxy translation have unit coverage
- [ ] Config persistence verified across a container restart in an integration test

---

### Phase 10: Final Review & Release Readiness ⬜ TODO

**Owner:** `@code-reviewer`

**Objective:** Catch architecture, correctness, and deployment blockers; confirm a reproducible MVP boot.

**Steps:**
1. `@code-reviewer` pass on the full diff (architecture compliance, thin-proxy pattern, metric
   correctness, error handling, design-system/brand adherence).
2. Verify README setup is reproducible from a clean clone.
3. Finalise known-limitations / placeholder list for the release notes.
4. Tag the MVP and (optionally) publish the Docker image.

**Validation gate (MVP launch criteria):**
- [ ] Fresh clone → `docker compose up --build` → dashboard usable end-to-end
- [ ] Prometheus down ⇒ UI degrades gracefully, backend stays healthy
- [ ] Postgres down ⇒ config APIs degrade predictably, static dashboard still loads
- [ ] All real-source screens show real data; all placeholders clearly marked `MOCK`
- [ ] README + this plan accurately describe setup, limitations, and architecture
- [ ] Clean `@code-reviewer` review; nothing blocking outstanding

---

## Deployment & Configuration

### Docker Compose Structure

Three services defined in `docker-compose.yml`:

**Service 1: `prometheus`**
- Image: `prom/prometheus:latest` (or pinned version)
- Config volume mount: `./prometheus/prometheus.yml:/etc/prometheus/prometheus.yml`
- Data volume mount: `prometheus-data:/prometheus` for persistent time-series storage
- Command override to set retention period (configurable via env var, default 30 days)

**Service 2: `postgres`**
- Image: `postgres:16-alpine`
- Env: `POSTGRES_USER=substrate`, `POSTGRES_DB=observe` (and password)
- Data volume mount: `postgres-data:/var/lib/postgresql/data` for persistent dashboard config and saved queries
- Healthcheck: `pg_isready -U substrate -d observe`

**Service 3: `substrate-observe`**
- Built from local `Dockerfile` (Go backend compiled, serves the React SPA static files directly — no nginx)
- Exposes port 8080 for HTTP access
- Env: `PROMETHEUS_URL`, `DATABASE_URL`; `depends_on` a healthy `postgres`

### Volume Mounts

| Volume | Purpose | Persistence |
|--------|---------|-------------|
| `prometheus-data/` | Prometheus time-series data directory | Yes — survives container restarts |
| `postgres-data/` | PostgreSQL data directory (`/var/lib/postgresql/data`) | Yes — survives container restarts |

### LiteLLM Proxy Configuration Reference

To enable Prometheus metrics in LiteLLM, the proxy config must include:

In `config.yaml`:
```yaml
litellm_settings:
  success_callback: ["prometheus"]
  failure_callback: ["prometheus"]
```

This enables the built-in Prometheus callback that exposes metrics at `/metrics` endpoint on port 4000 (default).

Prometheus scrape target must point to this endpoint in `prometheus.yml`.

### Environment Variables

| Variable | Service | Purpose | Default |
|----------|---------|---------|---------|
| `PROMETHEUS_URL` | substrate-observe | Prometheus **query API** base (backend proxies to `/api/v1/*`) | `http://prometheus:9090` |
| `DATABASE_URL` | substrate-observe | PostgreSQL connection string for config persistence | `postgresql://substrate:substrate@postgres:5432/observe?sslmode=disable` |
| `RETENTION_DAYS` | prometheus | How long Prometheus retains scraped data | `30` |

> **Scrape target** (where LiteLLM exposes `/metrics`) is configured in `prometheus/prometheus.yml`,
> not via `PROMETHEUS_URL`. Default target: `host.docker.internal:4000`.

---

## Testing Strategy

### Backend Tests (Go test packages)

| Scope | What to verify | Test approach |
|-------|---------------|---------------|
| Query builder | Metric name → PromQL translation is correct, label filter injection works | Unit tests with assertion on generated query string |
| Prometheus proxy | Successful response passthrough, error handling for timeouts and bad queries | `httptest` server mocking Prometheus API responses |
| PostgreSQL CRUD | Config save/load/delete operations work correctly, saved queries persist | Testcontainers or in-memory PostgreSQL (pgx/v5) for fast isolated tests |
| Model list fetch | Unique label values extracted correctly from Prometheus series data | Mock Prometheus `/api/v1/labels` endpoint in test server |

### Frontend Tests (Vitest + React Testing Library)

| Scope | What to verify | Test approach |
|-------|---------------|---------------|
| Chart rendering | Time-series chart renders correct number of data points with mock dataset | Render component, query SVG elements, assert path count matches data length |
| Time range selector | Selecting "7d" sets correct start/end timestamps in state | Simulate click event, assert state change via `getByText` or `container.innerHTML` |
| Metric cards display | Cards show properly formatted numeric values (e.g., 1.2M tokens) | Render with mock data, verify text content matches formatted output from utility function |
| Error states | Empty/no-data message renders when API returns empty result set | Mock fetch to return `{data: []}`, verify "No data for this time range" UI is visible |

### Integration Tests (End-to-End)

| Scope | What to verify | Test approach |
|-------|---------------|---------------|
| Full dashboard flow | Load Overview → select 7d time range → verify all charts and cards update with correct data | Cypress or Playwright against local `docker compose up` stack with mock Prometheus server returning known test data |
| Config persistence | Save settings on the Settings screen → reload page → confirm settings persist from PostgreSQL | Docker Compose e2e test, verify postgres data survives container restart |

---

## File Structure Summary

```
observe/                          # Project root (substratecli/observe)
├── docker-compose.yml            # Prometheus + PostgreSQL + substrate-observe services
├── Dockerfile                    # Go backend multi-stage build (~15MB final)
├── .dockerignore
├── README.md                     # Setup guide with LiteLLM + Prometheus integration steps
│
├── .copilot/                     # Copilot harness (custom instructions & agent patterns)
│   └── copiled-instructions.md   # Project context, design rules, brand assets, agent patterns
│
├── backend/                      # Go application
│   ├── go.mod                    # Minimal deps: net/http, database/sql, pgx/v5 (PostgreSQL driver)
│   ├── main.go                   # Entry point: server setup, /health route, serve SPA static files
│   ├── api/
│   │   ├── prometheus.go         # GET /api/metrics → proxy to Prometheus /api/v1/query_range
│   │   ├── models.go             # GET /api/models?metric=... → fetch label values from Prometheus
│   │   └── config.go             # CRUD for dashboard_config and saved_queries tables (PostgreSQL)
│   └── internal/db/
│       └── postgres.go           # PostgreSQL init, migrations (2 tables), query helpers using pgx/v5
│
├── frontend/                     # React application (Vite + visx)
│   ├── package.json              # React 18, Vite, visx (@visx/*), Vitest, Testing Library
│   ├── vite.config.ts            # Dev proxy /api/* → Go backend; publicDir ../brand; build output
│   ├── index.html                # HTML entry point
│   └── src/
│       ├── App.tsx               # Router (7 routes) + Range/Live context provider; owns shell layout
│       ├── lib/
│       │   ├── tokens.ts          # CC color map (→ var(--token)), MODEL_COLORS, FONT, EASE
│       │   ├── mockData.ts        # Ported prototype telemetry (seeded RNG) — placeholder source
│       │   ├── api.ts             # Fetch wrappers for Go backend endpoints
│       │   ├── promql-builder.ts  # Friendly metric name + label filters → PromQL
│       │   └── config.ts          # Load/save dashboard configuration via backend API
│       ├── screens/               # 7 prototype screens (monitor/analyze/account groups)
│       │   ├── OverviewScreen.tsx     # KPI grid, throughput, models & activity, TTFT, recent jobs
│       │   ├── LiveScreen.tsx         # 1 Hz live feed, live KPIs, vram timeline, loaded models
│       │   ├── ModelsScreen.tsx       # Model picker + per-model detail + compare-all table
│       │   ├── JobsScreen.tsx         # Filterable job history + JobDrawer
│       │   ├── ToolsScreen.tsx        # Tool invocation ranking
│       │   ├── CostsScreen.tsx        # Consumption, savings, by-model cost
│       │   └── SettingsScreen.tsx     # Runtime config + change history
│       ├── components/
│       │   ├── NavSidebar.tsx     # Left nav (7 items, 3 groups), Substrate wordmark (.wm)
│       │   ├── Topbar.tsx          # Crumb + title, live toggle, segmented range
│       │   ├── primitives.tsx      # Wordmark, Delta, Eyebrow, Panel, Kpi, Status, ModelDot, Segmented, LiveDot, Table
│       │   └── charts/             # visx chart primitives (shared across screens)
│       │       ├── TimeChart.tsx     # area+line, crosshair + hover tooltip
│       │       ├── StackedTokens.tsx # input/output stacked tokens
│       │       ├── Sparkline.tsx     # inline trend
│       │       ├── BarRow.tsx        # horizontal ranked bar
│       │       ├── ArcGauge.tsx      # 270° radial gauge (custom SVG)
│       │       ├── Histogram.tsx     # TTFT distribution bars
│       │       ├── Heatmap.tsx       # 7×24 activity grid (@visx/heatmap)
│       │       └── PercentileBar.tsx # p50/p95/p99 bars
│       └── styles/
│           └── substrate.css      # colors_and_type.css tokens + --model-1..6 + .obs-* globals
│
├── postgres/                     # PostgreSQL initialization
│   └── init.sql                  # Schema: dashboard_config, saved_queries tables
│
├── prometheus/
│   └── prometheus.yml            # Scrape config: target=litellm-host:port/metrics (user-configurable)
│
├── brand/logos/dark/             # Brand assets for UI integration
│   ├── substrate_on-ink.svg      # Main wordmark SVG
│   ├── s_on-ink.svg              # Short "S" mark SVG
│   └── ...                       # Full set in [Brand Assets](#brand-assets) table above
│
└── docs/reference/               # Existing design files (unchanged, reference only)
    ├── LLM Observability.html    # Mockup wireframe — defines screen structure and UI classes (.obs-*)
    └── colors_and_type.css       # Substrate design system — color tokens + type scale + semantic element styles

```

---

*Last updated: 2026-06-03*
*Reference source for metrics: [BerriAI/litellm](https://github.com/BerriAI/litellm/blob/main/litellm/integrations/prometheus.py)*
*Design reference: `docs/reference/colors_and_type.css` + `docs/reference/LLM Observability.html`*
