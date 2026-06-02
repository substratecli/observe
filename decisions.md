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
