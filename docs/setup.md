# Setup & onboarding — from LM Studio to a live dashboard

This guide walks through the full data path that powers Substrate Observe and shows how to get
the **Overview** and **Live** screens rendering real data.

```
┌────────────┐   OpenAI-compatible    ┌──────────────┐   /metrics    ┌────────────┐   query_range   ┌──────────────────┐
│  LM Studio │ ─────────────────────▶ │   LiteLLM    │ ───────────▶  │ Prometheus │ ─────────────▶  │ substrate-observe│
│ (local LLM)│      (proxied)         │    proxy     │   (scraped)   │            │   (queried)     │  Go backend + SPA │
└────────────┘                        └──────────────┘               └────────────┘                 └──────────────────┘
```

The dashboard **never** talks to Prometheus or LM Studio directly. Every metric flows through the
Go backend's thin proxy, which translates friendly metric names into LiteLLM PromQL.

---

## Why a proxy in front of LM Studio?

LM Studio (like Ollama or a raw `llama.cpp` server) serves an OpenAI-compatible API but exposes
**no Prometheus metrics**. LiteLLM sits in front of it as a gateway and emits the
`litellm_*` metric family (tokens, requests, latency, TTFT, spend) for every request that passes
through. Prometheus scrapes those metrics; Observe queries Prometheus. So the proxy is what makes
local inference observable.

> If you already run LiteLLM in front of hosted providers (OpenAI, Anthropic, Bedrock…), you can
> skip the LM Studio steps — the metric path is identical.

---

## 1. Start LM Studio's local server

1. In LM Studio, load a model and open the **Developer / Local Server** tab.
2. Start the server. It listens on `http://localhost:1234/v1` by default (OpenAI-compatible).
3. Note the **model id** shown in LM Studio — you'll reference it in LiteLLM.

---

## 2. Put LiteLLM in front of LM Studio

Create a LiteLLM `config.yaml` that routes a model name to your LM Studio endpoint and enables the
Prometheus callback:

```yaml
model_list:
  - model_name: local-llm                       # the name your clients/dashboard will use
    litellm_params:
      model: openai/<lm-studio-model-id>         # openai/ prefix = OpenAI-compatible upstream
      api_base: http://host.docker.internal:1234/v1
      api_key: "lm-studio"                       # LM Studio ignores the value, but one is required

litellm_settings:
  success_callback: ["prometheus"]
  failure_callback: ["prometheus"]
```

Run LiteLLM:

```bash
litellm --config config.yaml --port 4000
```

LiteLLM now:
- accepts OpenAI-style requests at `http://localhost:4000`,
- forwards them to LM Studio,
- and exposes metrics at `http://localhost:4000/metrics`.

Send a test request to generate at least one metric sample:

```bash
curl http://localhost:4000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"local-llm","messages":[{"role":"user","content":"hello"}]}'
```

Then confirm metrics exist:

```bash
curl -s http://localhost:4000/metrics | grep litellm_ | head
```

---

## 3. Point Prometheus at LiteLLM

The bundled `prometheus/prometheus.yml` already scrapes `host.docker.internal:4000`, which reaches
a LiteLLM proxy running on the Docker host. Adjust the target if LiteLLM runs elsewhere:

```yaml
scrape_configs:
  - job_name: litellm
    metrics_path: /metrics
    static_configs:
      - targets: ["host.docker.internal:4000"]   # or "<service-name>:4000" if LiteLLM is a Compose service
```

---

## 4. Start the stack

```bash
docker compose up --build
```

Open **http://localhost:8080**. Backend health: `curl localhost:8080/health` → `{"status":"ok"}`.

---

## 5. Onboarding & connection health

On first load the dashboard shows an **onboarding banner** until it can confirm the full data path.
It is driven by `GET /api/health/connections`, which reports one of three states:

| State | Meaning | What you'll see |
|-------|---------|-----------------|
| `prometheus-down` | Backend can't reach Prometheus | Banner: "Prometheus unreachable" + the setup steps |
| `no-litellm` | Prometheus is up but no `litellm_*` series exist yet | Banner: "No LiteLLM metrics yet — send a request" |
| `ok` | Prometheus reachable **and** LiteLLM metrics present | Banner collapses; real data flows |

The banner self-heals: once a request flows through LiteLLM and Prometheus scrapes it (within one
scrape interval, default 15s), the health poll flips to `ok` and the banner disappears.

---

## What renders real data today

**Overview screen**
- KPI grid: tokens processed / in / out, requests, time-to-first-token, error rate, consumption — real (`/api/summary`).
- Token throughput (in/out stacked area) — real (`/api/metrics?agg=sum`).
- TTFT distribution histogram — real (`/api/histogram`).
- Request-volume heatmap (7d × 24h) — real (`/api/heatmap`).

**Live screen** (polls a short trailing window every 5s while the stream toggle is on)
- Live throughput (t/s), TTFT (ms), requests / 10s — real (`/api/summary` short window).

Everything still showing a small amber **MOCK** badge has **no LiteLLM/Prometheus source** and is
intentionally placeholder telemetry: VRAM gauge & timeline, generation speed (t/s), per-model load
distribution, tool calls, recent-jobs feed, and resident/evicted model state. See `TODO.md`
("Prototype parity — placeholders") for each gap and its acceptance criteria.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| Banner stuck on "Prometheus unreachable" | Wrong `PROMETHEUS_URL` or Prometheus not started | Check `docker compose ps`; default is `http://prometheus:9090` |
| Banner stuck on "No LiteLLM metrics" | No traffic has flowed through LiteLLM yet, or wrong scrape target | Send a test request; verify `prometheus.yml` target host/port |
| KPIs show `—` | Backend error talking to Prometheus | Check `substrate-observe` logs; retry from the widget |
| KPIs show zeros | Path is healthy but there's no traffic in the selected range | Widen the range or send requests |
| Stale UI after pulling code | Image not rebuilt | `docker compose build --no-cache substrate-observe && docker compose up` |
