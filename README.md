<picture>
  <source media="(prefers-color-scheme: dark)"  srcset="brand/logos/dark/substrate_on-ink.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/logos/light/substrate_on-paper-transparent.svg">
  <img alt="Substrate Observe" src="brand/logos/dark/substrate_on-ink.svg" height="48">
</picture>

# Substrate Observe

**Open-source LLM usage dashboard for [LiteLLM](https://github.com/BerriAI/litellm) proxy.**
Track token consumption, model costs, request latency, and session history for every AI tool
running through your LiteLLM gateway  all in a self-hosted, dark-theme dashboard.

[![CI](https://github.com/substratecli/observe/actions/workflows/ci.yml/badge.svg)](https://github.com/substratecli/observe/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/substratecli/observe?sort=semver&logo=github)](https://github.com/substratecli/observe/releases)
[![GHCR](https://img.shields.io/badge/ghcr.io-substratecli%2Fobserve-blue?logo=github)](https://github.com/substratecli/observe/pkgs/container/observe)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

<img src="docs/images/substrate-observe-overview.png" alt="Substrate Observe — Overview screen" width="860">

---

## What is it?

Substrate Observe connects to your LiteLLM proxy and turns raw Prometheus metrics into an
actionable observability dashboard. It tracks which AI coding tools (Claude Code, GitHub
Copilot, Cursor, etc.) are consuming tokens, what they cost, how fast they respond, and lets
you compare your local-model spend against equivalent hosted-API pricing.

**No cloud dependency. Self-hosted by default.**

> **Data sources note:** The Costs & Consumption screen fetches live model pricing from
> [OpenRouter's public API](https://openrouter.ai/api/v1/models) (cached 24 h) and exchange
> rates from [Frankfurter](https://frankfurter.app) (ECB data). These are optional features;
> your LiteLLM events and session history never leave your host.

---

## Features

- **Overview**  live request rate, token throughput, error rate, top models
- **Costs & Consumption**  local energy cost vs hosted-API equivalent spend, per-model efficiency, what-if comparator
- **Models**  per-model latency, token distribution, load share
- **Tools**  per-tool (MCP/function) call counts and latency breakdown
- **Sessions**  request hierarchy: session  turn  user prompt  model responses
- **Live**  real-time event feed as requests flow through the proxy
- **Settings**  energy tariff, hardware, model pricing overrides, currency, estimation methodology

---

## Architecture

```mermaid
flowchart TD
    A["🤖 AI Tools\nClaude Code · GitHub Copilot · Cursor · Windsurf"]

    A -->|API requests| B["LiteLLM Proxy\n:4000"]

    B -->|"/metrics scrape"| C["Prometheus\n:9090"]
    B -->|"callback events\n(webhook POST)"| D["substrate-observe\nGo backend · :8080"]

    C -->|PromQL queries| D

    D -->|serves SPA| E["React Dashboard\n(browser)"]
    D <-->|"session · turn · job history\ndashboard config"| F[("PostgreSQL\n:5432")]
```

> The Go backend is the sole bridge between Prometheus and the browser — the React SPA never queries Prometheus or LiteLLM directly.

---

## Getting Started

### Option A  Full stack (includes LiteLLM)

For users who do not yet have LiteLLM running.

**1. Clone and configure**

```bash
git clone https://github.com/substratecli/observe.git
cd observe
```

**2. Start the stack**

```bash
docker compose up -d
```

Four services start:

| Service | Port | Purpose |
|---------|------|---------|
| `substrate-observe` | **8080** | Dashboard  open this in your browser |
| `litellm` | 4000 | LLM proxy  point your AI tools here |
| `prometheus` | 9090 | Metrics scraping |
| `postgres` | 5432 | Session & cost history |

**3. Open the dashboard**

 [http://localhost:8080](http://localhost:8080)

Point your AI coding tools at `http://localhost:4000` as their LiteLLM proxy URL.

---

### Option B  Connect to an existing LiteLLM instance

If you already have LiteLLM running, start just the supporting services:

```bash
cp .env.example .env   # set LITELLM_URL and optionally LITELLM_MASTER_KEY

# Edit prometheus/prometheus.yml to point at your LiteLLM host, then:
docker compose up -d postgres prometheus substrate-observe
```

---

## Configuration

### Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `DATABASE_URL` | *(compose default)* | PostgreSQL connection string |
| `PROMETHEUS_URL` | `http://prometheus:9090` | Prometheus base URL |
| `LITELLM_URL` | `http://litellm:4000` | LiteLLM proxy base URL |
| `LITELLM_MASTER_KEY` | *(none)* | Master key if your proxy requires auth |
| `PORT` | `8080` | Dashboard listen port |

> **Security note:** `POSTGRES_PASSWORD` defaults to `substrate`  change it for any
> deployment exposed beyond localhost. Update both `.env` and `docker-compose.yml`.

### Prometheus scrape target

Edit `prometheus/prometheus.yml` to point at your LiteLLM instance:

```yaml
scrape_configs:
  - job_name: litellm
    static_configs:
      - targets: ['host.docker.internal:4000']   # or your LiteLLM host:port
```

### Dashboard settings

Energy tariff, hardware configuration, currency, model pricing overrides, and estimation
methodology are configurable from **Settings** inside the dashboard (persisted to PostgreSQL
no restart needed).

---

## Updating

```bash
docker compose pull substrate-observe
docker compose up -d substrate-observe
```

Pin to a specific release:

```yaml
# docker-compose.yml
substrate-observe:
  image: ghcr.io/substratecli/observe:v0.1   #  pin to minor version
```

---

## Roadmap

See [open milestones](https://github.com/substratecli/observe/milestones) for what is
planned in upcoming releases.

---

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for dev setup, branch
conventions, and how to run tests locally.

---

## Acknowledgements

- **[OpenRouter](https://openrouter.ai)** — live hosted model pricing data (fetched at runtime, cached 24 h)
- **[Frankfurter](https://frankfurter.app)** — open-source exchange-rate API backed by ECB reference rates
- **[LiteLLM](https://github.com/BerriAI/litellm)** — the proxy whose `/metrics` endpoint this dashboard is built around
- GPU TDP specifications sourced from official NVIDIA, AMD, and Apple manufacturer datasheets

See [NOTICES](NOTICES) for full third-party attributions.

---

## License

Apache License 2.0  see [LICENSE](LICENSE).

> Substrate Observe is an independent open-source project. It is not affiliated with or
> endorsed by Anthropic, OpenAI, GitHub, or the LiteLLM project.
