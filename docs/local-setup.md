# Local Setup — Running the Dashboard with a Model on Windows

This guide walks you through connecting **your local model** to Substrate Observe so every wired widget renders real data. It covers what you need, where it goes, and how to verify each step.

```
┌──────────────┐    OpenAI-compatible     ┌──────────────┐   /metrics   ┌─────────────┐  query_range    ┌────────────────────┐
│ Your Model   │ ═══════════════════════▶ │ LiteLLM      │ ══════════▶ │ Prometheus │ ═════════════▶  substrate-observe │
│ (Windows)    │                          │ proxy        │             │            │               │ Go backend + SPA  │
└──────────────┘                          └──────────────┘             └────────────┘               └────────────────────┘
```

**TL;DR:** Your model serves an OpenAI-compatible API → LiteLLM proxies it and emits `litellm_*` metrics to Prometheus → Observe queries Prometheus for charts/KPIs.

> **⚡ LiteLLM now ships in-repo** as a Docker Compose service configured by
> [`../litellm/config.yaml`](../litellm/config.yaml) (Prometheus scrapes it at `litellm:4000`).
> The default config already wires an Azure AI Foundry model; to add a **local** model just append
> an `openai/` entry pointing at `host.docker.internal:<port>`. The host-installed LiteLLM steps
> below remain valid as an alternative. To route **GitHub Copilot CLI** through the proxy, see
> [`copilot-cli-byok.md`](copilot-cli-byok.md).

---

## Prerequisites on Windows

| Tool | Why | Install |
|------|-----|---------|
| **Docker Desktop** | Runs the stack (Postgres + Prometheus + Go backend) | [docker.com](https://www.docker.com/products/docker-desktop/) — enable WSL2 backend |
| **Python 3.10+** | LiteLLM is a pip package | `python --version` or install from python.org/Windows installer |
| **Your model + server** | Generates the metrics via inference requests | LM Studio, Ollama, vllm, etc. (see §2) |

> **WSL2 note:** Docker Desktop on Windows runs inside a WSL2 distro. If `docker ps` gives permission errors, run `wsl --shutdown`, restart Docker Desktop, then retry. See the README for details.

---

## Step 1 — Start your local model server

> **Using OpenAI, Anthropic, Bedrock instead?** Skip this step entirely — go straight to Step 2 with LiteLLM configured for hosted providers (the `model_list` syntax is the same, just point `api_base` at the cloud provider's endpoint).

### Option A: LM Studio (GUI)
1. Download [lmstudio.ai](https://lmstudio.ai/)
2. Load a model (any GGUF you like)
3. Open the **Local Server** tab → click **Start server**
4. Note the address — default is `http://localhost:1234`

### Option B: Ollama (CLI)
```powershell
# Install from https://ollama.com if not already installed
ollama serve                     # starts on http://localhost:11434 in background
ollama pull mistral              # download a model
```

**Verification:**
```powershell
# LM Studio — should return model list JSON
curl.exe http://localhost:1234/v1/models | ConvertFrom-Json | Select -Expand models -First 1 | Select id

# Ollama — lists downloaded models
curl.exe http://localhost:11434/api/tags | ConvertFrom-Json | Select -Expand models -First 1 | Select name
```

---

## Step 2 — Configure LiteLLM as your proxy

LiteLLM sits between Observe and your model. It accepts OpenAI-style requests, forwards them to your server, and emits Prometheus metrics for every request.

### Create `config.yaml`

In a folder of your choice (e.g., `C:\litellm\`), create `config.yaml`:

```yaml
model_list:
  - model_name: my-local-model               # ← pick any name you like
    litellm_params:
      model: openai/your-model-id            # ← "openai/" prefix = OpenAI-compatible upstream
      api_base: http://localhost:1234/v1     # ← your model server address (see below)
      api_key: sk-not-needed                  # ← any string; LM Studio ignores it

litellm_settings:
  success_callback: ["prometheus"]           # ← enables the /metrics endpoint
  failure_callback: ["prometheus"]
```

**Important — `api_base` values by server:**

| Server | Value for `api_base` | Note |
|--------|----------------------|------|
| LM Studio (on this PC) | `http://localhost:1234/v1` | Direct loopback, includes `/v1` per OpenAI compat spec |
| Ollama (on this PC) | `http://localhost:11434` | No `/v1` suffix — LiteLLM handles the path mapping |
| LM Studio in Docker | `http://host.docker.internal:1234/v1` | Use host.network from container |

### Start LiteLLM

```powershell
pip install litellm[proxy]
cd C:\litellm
litellm --config config.yaml --port 4000
```

LiteLLM now runs on `http://localhost:4000`. It will serve an OpenAI-compatible API and expose metrics at `/metrics`.

**Verification:**
```powershell
# Check the metrics endpoint is alive (should dump Prometheus text format)
curl http://localhost:4000/metrics | Select-String "litellm_"
```

You'll see **zero results** until you send a real request through it. That's normal — proceed to Step 3 first, then come back here.

---

## Step 3 — Point Prometheus at LiteLLM

The repo ships `prometheus/prometheus.yml`. It already has the scrape target set to `host.docker.internal:4000` (the Docker-network view of your host). That works when LiteLLM runs directly on Windows.

### Verify/adjust the target

Open `prometheus/prometheus.yml`:
```yaml
scrape_configs:
  - job_name: litellm
    metrics_path: /metrics
    static_configs:
      # Default: the in-repo `litellm` Compose service on the shared network.
      - targets: ["litellm:4000"]
      # Host-installed LiteLLM instead? Use ["host.docker.internal:4000"].
```

**If the target needs changing:**

| Where LiteLLM runs | Value for `targets` in prometheus.yml |
|--------------------|---------------------------------------|
| As the in-repo Compose service `litellm` (default) | `litellm:4000` ✅ default |
| On this Windows machine (host install) | `host.docker.internal:4000` |
| On a remote machine | `<ip-or-hostname>:4000` |

---

## Step 4 — Start the Observe stack

```powershell
cd C:\Git\substratecli\observe
docker compose up --build
```

This starts four containers:

| Container | Port (host) | Purpose |
|-----------|-------------|---------|
| `litellm` | 4000 | LiteLLM proxy (OpenAI-compatible API + `/metrics`) |
| `postgres` | 5432 | Dashboard config & saved queries |
| `prometheus` | 9090 | Scrapes LiteLLM metrics |
| `substrate-observe` | 8080 | Go backend + React SPA dashboard |

**Verification:**
```powershell
# Backend health check — should return {"status":"ok"}
curl http://localhost:8080/health

# Open the dashboard in your browser
Start-Process http://localhost:8080
```

---

## Step 5 — Send a request through LiteLLM (to generate metrics)

Right now Prometheus is scraping but has no data yet. Send one test request:

### PowerShell way (simplest)
```powershell
curl.exe -X POST http://localhost:4000/v1/chat/completions `
  -H "Content-Type: application/json" `
  -d '{"model":"my-local-model","messages":[{"role":"user","content":"Say hello in two words."}],"max_tokens":20}'
```

### Or just chat with your model normally
Use any OpenAI-compatible client (Cursor, Claude Code, a simple Python script) and point it at `http://localhost:4000/v1`. The key is that the request goes **through LiteLLM** (`:4000`), not directly to your model server.

---

## Step 6 — Verify metrics are flowing

### In Prometheus UI
Open `http://localhost:9090/targets` — you should see `litellm` job with **UP** status and a green checkmark.

Click **Status → Targets**, then click the litellm row to see scrape details (should show "last success" within seconds).

### In Prometheus graph explorer
Open `http://localhost:9090` → **Graph** tab → type any of these in the PromQL expression box:
```
litellm_proxy_total_requests_metric          # total request count
litellm_input_tokens_metric                  # input tokens (counter)
litellm_output_tokens_metric                 # output tokens (counter)
litellm_llm_api_time_to_first_token_metric   # TTFT histogram
```

Click **Execute** — you should see data points. If all return zero, go back to Step 5 and confirm the test request succeeded.

### In the dashboard
Open `http://localhost:8080` → **Overview** tab. After ~15 seconds (one Prometheus scrape interval), the KPI cards should show real numbers instead of `—`. An onboarding banner at the top will show one of three states:

| State | What it means | What to do |
|-------|---------------|------------|
| 🔴 **Prometheus unreachable** | Go backend can't talk to Prometheus | Check docker-compose; default is `http://prometheus:9090` |
| 🟡 **No LiteLLM metrics yet** | Prometheus up but no litellm_* data found | Send a test request (Step 5) |
| ✅ **Connected** | Full data path verified | Banner disappears, real data renders |

---

## What you should see with real data wired up

### Overview screen — all green (real):
- **Tokens processed** → total tokens in window (from `/api/summary`)
- **Requests** → total request count
- **Throughput** → output tokens / second (derived TPS)
- **Time to first token** → mean TTFT in ms
- **Error rate** → failed requests ÷ total (%  )
- **Consumption** → USD spend if LiteLLM tracks it

### Token throughput chart — real stacked area
Input tokens and output tokens over time (from `/api/metrics`).

### TTFT histogram — real distribution
Time-to-first-token in millisecond buckets.

### Request volume heatmap — real 7d × 24h grid
Request activity by day-of-week and hour.

### Live screen — real polled metrics
Throughput, TTFT, requests every 5 seconds (while stream toggle is on).

---

## Recent fixes

| Fix | What changed | Why it mattered |
|-----|-------------|-----------------|
| **Live TPS now uses backend value** | `s.tps` instead of `s.tokensOut / WINDOW_SEC` in LiveScreen polling | TTFT arrived before output tokens completed — derived TPS was always 0 until responses finished |
| **Overview crash guard added** | Null check on `.data.result?.[0]` before accessing metrics results | Empty Prometheus queries returned undefined, causing uncaught exceptions that crashed the entire screen |

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|-------------|-----|
| Dashboard shows all `—` or zeros | No traffic through LiteLLM yet | Send a test request (Step 5) |
| Banner stuck "Prometheus unreachable" | Go backend can't reach Prometheus container | Check `docker compose ps`; default URL is `http://prometheus:9090` inside Docker network |
| Prometheus target shows **DOWN** | Wrong host/port for LiteLLM or LiteLLM not running | Verify `curl http://localhost:4000/metrics` works on Windows; adjust `targets` in prometheus.yml |
| KPIs show old data after code change | Docker image cached from previous build | `docker compose build --no-cache substrate-observe && docker compose up` |
| Postgres logs "database does not exist" (cosmetic) | Healthcheck defaulting wrong DB name | Harmless — app creates the correct `observe` DB on first run |

---

## Optional: Local dev without Docker

If you want to iterate frontend/backend locally instead of rebuilding Docker each time:

```powershell
# Terminal 1 — Go backend (serves API on :8080)
cd C:\Git\substratecli\observe\backend
go run .

# Terminal 2 — Vite dev server (proxies /api/* → localhost:8080)
cd C:\Git\substratecli\observe\frontend
npm install           # if not already installed
npm run dev           # serves on http://localhost:5173
```

The Vite dev server proxies `/api/*` to `localhost:8080`. You still need Prometheus and Postgres running (via Docker) for the metrics proxy and config persistence to work.

---

## Quick reference — ports

| Service | Port on Windows host | URL |
|---------|---------------------|-----|
| substrate-observe (dashboard) | 8080 | http://localhost:8080 |
| Prometheus UI | 9090 | http://localhost:9090 |
| LiteLLM proxy | 4000 | http://localhost:4000 |
| Your model server | varies (1234 for LM Studio) | http://localhost:1234 |
