# Substrate Observe — Copilot Instructions

## Project Context

This is **Substrate Observe** — an open-source observability dashboard for monitoring LiteLLM-proxy-managed LLM usage in agentic development workflows (Claude Code, GitHub Copilot CLI, Cursor, etc.).

Data flows: `LiteLLM Proxy` → `/metrics` → `Prometheus` → Go backend query proxy → React SPA dashboard.

## Architecture Constraints

- **Backend:** Go single-binary application (~15MB Docker image)
- **Frontend:** React 18 + Vite + visx (TypeScript preferred over JS for new files). Charts use `@visx/*` packages (`@visx/shape`, `@visx/scale`, `@visx/responsive`, etc.), not Recharts.
- **Database:** PostgreSQL (`postgresql:16-alpine` in docker-compose). NOT SQLite. Use JSONB for dynamic label filters.
- **Deployment:** Docker Compose only — three services: `prometheus`, `postgres`, `substrate-observe`
- **Query Pattern:** Frontend NEVER talks directly to Prometheus. All queries go through Go backend proxy layer which translates friendly metric names to actual LiteLLM PromQL.

## Design System Rules

All UI must follow the Substrate design system from `docs/reference/colors_and_type.css`:

1. **Dark theme throughout** — `--ink` (#050911) as primary background
2. **Cyan accent color** — `--cyan` (#5BC8F0) for active states, links, chart lines
3. **Square corners everywhere** except form controls (use `--radius-sm` only for inputs/buttons/selects)
4. **Geist font family** for display/UI text, **Geist Mono** for code/metrics
5. **Subtle cyan grid texture** on body via CSS pseudo-element matching mockup spec
6. All design tokens from `colors_and_type.css` must be used — no hardcoded color values in components

## Brand Assets Reference

Brand assets are located at `brand/logos/dark/`:

| File | Description | Usage |
|------|-------------|-------|
| `substrate_on-ink.svg` | Main wordmark (444 bytes) | Sidebar logo, dashboard header branding |
| `substrate_on-ink-medium.png` | Medium PNG version (28KB) | Fallback for browsers without SVG support |
| `substrate_on-ink-transparent.svg` | Transparent background variant (396 bytes) | Over non-dark backgrounds |
| `substrate_on-ink-transparent-medium.png` | Transparent medium PNG (33KB) | Fallback transparent version |
| `s_on-ink.svg` | Short wordmark "S" (435 bytes) | Sidebar collapsed state, favicon placeholder |
| `s_on-ink-medium.png` | Medium "S" PNG (12KB) | Favicon, favicons, sidebar icon fallback |
| `s_on-ink-transparent.svg` | Transparent short variant (388 bytes) | Over non-dark backgrounds |
| `s_on-ink-transparent-medium.png` | Transparent medium "S" PNG (12KB) | Fallback transparent version |

**Sidebar wordmark pattern:** `<span class="wm">observe<span class="cur"></span></span>` where `.cur` renders as a cyan cursor bar. Add `.blink` class for interactive contexts.

## Implementation Workflow

### Phase Gates

After completing each implementation phase, run the **Rubber Duck Agent** pattern:
1. Launch an `explore` or `general-purpose` agent to review work against this document
2. The reviewing agent should verify all checklist items are met before marking a phase complete
3. Do NOT proceed to next phase until current phase is validated

### File Structure Expectations

```
observe/
├── docker-compose.yml          # Prometheus + Postgres + substrate-observe services
├── Dockerfile                  # Go multi-stage build
├── .dockerignore
├── README.md                   # Setup guide with LiteLLM integration steps
│
├── backend/                    # Go application
│   ├── go.mod                  # Minimal deps: net/http, database/sql, pgx/v5
│   ├── main.go                 # Entry point: server setup, /health route, serve SPA static files
│   ├── api/
│   │   ├── prometheus.go       # GET /api/metrics → proxy to Prometheus /api/v1/query_range
│   │   ├── models.go           # GET /api/models?metric=... → fetch label values from Prometheus
│   │   └── config.go           # CRUD for dashboard_config and saved_queries tables
│   └── internal/db/
│       └── postgres.go         # PostgreSQL init, migrations (2 tables), query helpers using pgx/v5
│
├── frontend/                   # React application (Vite + @visx/*)
│   ├── package.json            # React 18, Vite, @visx/*, Vitest, Testing Library
│   ├── vite.config.ts          # Dev proxy /api/* → Go backend; build output
│   ├── index.html              # HTML entry point
│   └── src/
│       ├── App.tsx             # Main app: Router → OverviewScreen | SessionsScreen | ModelsScreen | ToolsScreen | CostsScreen | SettingsScreen | JobsScreen | LiveScreen | SessionHistoryScreen
│       ├── screens/
│       │   ├── OverviewScreen.tsx     # Dashboard overview: metrics, top models, error rates
│       │   ├── CostsScreen.tsx        # Costs & consumption dashboard (replacing mock data)
│       │   ├── SettingsScreen.tsx     # Settings with 6 sub-tabs: Connection, Hardware, Energy, Costs & Currency, Model Pricing, Estimation
│       │   ├── ModelsScreen.tsx       # Per-model breakdown and analysis
│       │   ├── ToolsScreen.tsx        # Tool usage analytics
│       │   ├── JobsScreen.tsx         # Job tracking
│       │   ├── LiveScreen.tsx         # Real-time event feed
│       │   └── SessionHistoryScreen.tsx  # Per-agent session history
│       ├── components/
│       │   ├── NavSidebar.tsx     # Left nav with .obs-nav styling, Substrate wordmark (.wm)
│       │   ├── TimeRangeSelector.tsx # Real-time | 24h | 7d | 30d | custom date picker
│       │   └── charts/            # visx wrappers (shared across screens)
│       │       ├── LineChart.tsx    # Request rate, token trends — cyan line on dark bg
│       │       ├── StackedArea.tsx  # Input/output tokens stacked with two colors
│       │       └── MetricCard.tsx   # Large number card with unit + trend arrow indicator
│       ├── styles/
│       │   └── substrate.css      # Full copy of colors_and_type.css + mockup .obs-* overrides appended
│       └── lib/
│           ├── api.ts             # Fetch wrappers for Go backend endpoints (GET /api/metrics, etc.)
│           ├── promql-builder.ts  # Translate metric names + label filters to PromQL queries
│           └── config.ts          # Load/save dashboard configuration via backend API
│
├── postgres/                     # PostgreSQL initialization scripts
│   └── init.sql                  # Schema: dashboard_config, saved_queries tables
│
├── prometheus/
│   └── prometheus.yml            # Scrape config: target=litellm-host:port/metrics (user-configurable)
│
├── brand/logos/dark/             # Brand assets for UI integration
│   ├── substrate_on-ink.svg      # Main wordmark
│   ├── s_on-ink.svg              # Short "S" mark
│   └── ... (see table above)
│
└── docs/reference/               # Existing design files (unchanged, reference only)
    ├── LLM Observability.html    # Mockup wireframe — defines screen structure and UI classes (.obs-*)
    └── colors_and_type.css       # Substrate design system — color tokens + type scale + semantic element styles
```

## Verification Checklist Template

When marking any phase complete, ensure:

- [ ] All checklist items from `docs/implementation-plan.md` for this phase are verified
- [ ] Rubber Duck Agent has reviewed the implementation against this document
- [ ] No hardcoded color values or design tokens bypassed
- [ ] Brand assets used correctly per table above (not invented)
- [ ] Docker Compose starts all containers successfully (`docker compose up`)
- [ ] Backend health check responds: `curl localhost:8080/health` → `{"status":"ok"}`

## LiteLLM Metrics Reference

The verified metric names come from actual BerriAI/litellm source code at:
https://github.com/BerriAI/litellm/blob/main/litellm/integrations/prometheus.py

Key metrics for dashboard use (full list in `docs/implementation-plan.md`):
- `litellm_proxy_total_requests_metric` — Total request count (primary traffic indicator)
- `litellm_proxy_failed_requests_metric` — Error rate tracking
- `litellm_input_tokens_metric` / `litellm_output_tokens_metric` — Token usage
- `litellm_request_total_latency_metric` — End-to-end latency histogram
- `litellm_llm_api_time_to_first_token_metric` — Streaming UX indicator (TTFT)
- `litellm_spend_metric` — USD cost per model/request

## Agent Patterns

### Rubber Duck Review Pattern

After each implementation phase:
1. **Launch agent:** Use the `explore` or `general-purpose` agent type
2. **Prompt template:** 
   ```
   Review the implementation in [phase directory/files] against docs/implementation-plan.md and .github/copilot-instructions.md.
   
   Check for:
   - All checklist items from this phase are completed
   - Design tokens used correctly (no hardcoded colors)  
   - Brand assets referenced per table above
   - PostgreSQL used instead of SQLite (if database needed)
   - Go backend follows thin proxy pattern (no direct Prometheus access from frontend)
   - Docker Compose structure matches spec
   
   Report any violations and suggest fixes. Do NOT modify code — only review and report.
   ```
3. **Decision:** If agent reports violations, fix them before proceeding to next phase

### Code Review Pattern (in-progress)

During implementation for complex components:
1. Use the `code-review` agent on staged changes before committing
2. Focus on: architecture compliance, metric query correctness, error handling patterns
3. Style/formatting checks are handled by linters — skip those in code review prompts

## Agent Harness Configuration

This repository uses a structured AI agent harness to maximize development efficiency. The following capabilities are available:

### Parallel Task Execution with `/fleet`

Use the `/fleet` slash command when your request involves multiple independent steps that can be executed in parallel:
- **Large or complex tasks:** Refactoring several files, updating dependencies, running tests across modules
- **Parallelizable work:** Subtasks that don't depend on each other (e.g., writing backend API routes AND frontend components simultaneously)
- **Automated workflows:** When you want the quickest possible completion of a large task

When `/fleet` is enabled, Copilot CLI will break down your request into smaller independent tasks and run them in parallel by subagents. Each subagent gets its own context window. The main agent acts as orchestrator managing dependencies between subtasks.

**Note:** Using `/fleet` may consume more GitHub AI Credits since each subagent interacts with the LLM independently.

### Custom Agent Profiles

This repository defines custom agents in `.github/agents/*.md`. Invoke them by name in your prompt using `@AGENT-NAME`:

```
@backend-developer Implement the /api/metrics endpoint that proxies to Prometheus query_range

@frontend-developer Create the MetricCard component with dark theme styling
```

**Available Custom Agents:**
| Agent ID | When To Use |
|----------|-------------|
| `@backend-developer` | Go backend code, API routes, database migrations, Dockerfile changes |
| `@frontend-developer` | React components, charts, screens, CSS/styling, TypeScript files |
| `@code-reviewer` | Review staged/unstaged changes before committing (read-only, no file modifications) |
| `@test-writer` | Write Vitest tests for components and Go API routes |

### Built-in Subagents

Copilot CLI includes these built-in agents that can be invoked automatically or explicitly:

| Agent | Command/Trigger | Purpose |
|-------|-----------------|---------|
| **explore** (built-in) | Automatic on code exploration queries, or `/research` | Fast read-only codebase exploration. Does not change files — safe to run in parallel with other subagents |
| **task** (built-in) | Automatic when commands needed | Runs development commands (tests, builds, linters). Returns brief summary on success, full output on failure |
| **general-purpose** (built-in) | Automatic for complex tasks | Full capabilities in a separate context window for any task requiring isolation from main agent |
| **code-review** (built-in) | `/review` or automatic on staged changes | Reviews staged/unstaged changes and branch diffs. Surfaces only issues that matter: bugs, security vulnerabilities, race conditions, logic errors. Never comments on style/formatting. Will NOT make file changes |
| **research** (built-in) | `/research <query>` only | Staff-level research specialist for codebases, APIs, libraries, architecture. Uses GitHub search/exploration tools and web fetch/search |
| **rubber-duck** (built-in) | Automatic at high-leverage moments or prompt "Rubber duck your plan" | Constructive critic running on a different AI model from the one driving your session. Catches blind spots in plans, code, and tests before implementation proceeds |

### Rubber Duck Review Pattern (Enhanced)

After completing each implementation phase:
1. **Launch agent:** Use `/rubber-duck` or prompt "Rubber duck this plan/implementation"
2. The rubber-duck agent runs on a different AI model from your session, providing an independent perspective less likely to share the same blind spots
3. It categorizes findings by severity: blocking issues (must fix), non-blocking issues (should fix for quality), suggestions (lower-priority improvements)
4. **Decision:** If agent reports violations, fix them before proceeding to next phase

### Custom Agent Review Pattern

When committing complex changes:
1. Use `@code-reviewer` on staged changes before committing
2. Focus areas: architecture compliance, metric query correctness, error handling patterns, design system adherence, brand assets usage
3. The code-reviewer custom agent follows our verification checklist and will NOT modify files — only reports findings with severity categorization

### Shared Memory — Architectural Decisions Log

Agents should consult `decisions.md` in the repository root before making changes. This file records established architectural decisions using a drop-box pattern:
- Each decision is appended as a structured block with timestamp, agent attribution, summary, rationale, and impact
- Reading this file ensures agents are aware of prior decisions that affect current work
- New decisions should be appended in the same format

### Model Selection

Agents always use whatever model is selected in the current session — never hardcode or suggest specific models (e.g., "Use Claude Opus" or "Use GPT"). If a subtask needs a particular AI model, that decision belongs to the user via `/model`, not to agent profiles or prompts.

### Context Window Management

Each subagent has its own context window separate from the main agent and other subagents. This allows each subagent to focus on its specific task without being overwhelmed by the full context of the larger task. For large tasks that may exceed context limits, prefer `/fleet` mode to distribute work across multiple subagents rather than trying to handle everything in a single session.
