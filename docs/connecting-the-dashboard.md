# Connecting the dashboard — file-by-file configuration reference

This is the **concrete, copy‑paste** companion to [`setup.md`](setup.md). It lists **every file you
touch, exactly where it lives, and the exact values to put in it** to make Substrate Observe show
real data from a local model running in **LM Studio** (or any OpenAI‑compatible server) via a
**LiteLLM** proxy.

> **⚡ LiteLLM now ships in-repo.** As of the in-repo refactor, LiteLLM runs as a Docker Compose
> service configured by [`../litellm/config.yaml`](../litellm/config.yaml), and Prometheus scrapes
> it at `litellm:4000` by default. The host-installed LiteLLM flow below is now the **alternative**
> path; for the default in-repo flow (and routing GitHub Copilot CLI through it) see
> [`../litellm/README.md`](../litellm/README.md) and [`copilot-cli-byok.md`](copilot-cli-byok.md).

```
LM Studio (:1234)  →  LiteLLM proxy (:4000/metrics)  →  Prometheus (:9090)  →  substrate-observe (:8080)
   local model          adds litellm_* metrics             scrapes /metrics        queries Prometheus, serves the SPA
```

> **Mental model:** LM Studio serves a model but emits **no metrics**. LiteLLM sits in front of it and
> emits the `litellm_*` metric family. Prometheus scrapes those. The dashboard only ever queries
> Prometheus through the Go backend — never LM Studio or LiteLLM directly.

---

## The four things you configure

| # | Where | File | Lives in this repo? | What it controls |
|---|-------|------|---------------------|------------------|
| 1 | LM Studio | (GUI — Developer/Local Server tab) | ❌ external app | Serves your local model on `:1234` |
| 2 | LiteLLM | `litellm/config.yaml` (in-repo, default) **or** `config.yaml` on the host (alternative) | ✅ yes (in-repo) | Routes requests to your model + emits `litellm_*` metrics on `:4000/metrics` |
| 3 | Prometheus | `prometheus/prometheus.yml` | ✅ yes | Tells Prometheus to scrape LiteLLM's `/metrics` |
| 4 | substrate-observe | `docker-compose.yml` (env vars) | ✅ yes | `PROMETHEUS_URL`, `DATABASE_URL` for the Go backend |

Only **#3** and **#4** are files inside this repo. **#1** is a GUI toggle and **#2** is a LiteLLM file
you create on your host.

---

## 1. LM Studio — start the local server

No file to edit; this is in the LM Studio app.

1. Load a model.
2. Open **Developer** → **Local Server** (a.k.a. the "server" tab).
3. **Start Server.** Default endpoint: `http://localhost:1234/v1` (OpenAI‑compatible).
4. Copy the **model id** string LM Studio shows for the loaded model — you'll paste it into LiteLLM
   as `openai/<that-id>`.

| Setting | Value |
|---------|-------|
| Server enabled | **On** |
| Port | `1234` (default) |
| API | OpenAI‑compatible (`/v1/chat/completions`) |
| Model id | whatever LM Studio displays (e.g. `qwen2.5-7b-instruct`) |

Quick check:

```bash
curl http://localhost:1234/v1/models
```

---

## 2. LiteLLM — `config.yaml`

**Create this file anywhere on your host** (it is *not* part of this repo). A good spot is alongside
where you run LiteLLM, e.g. `~/litellm/config.yaml`.

```yaml
model_list:
  - model_name: local-llm                         # the name clients/dashboard reference
    litellm_params:
      model: openai/<lm-studio-model-id>           # paste the id from LM Studio step 1
      api_base: http://localhost:1234/v1           # LM Studio's OpenAI endpoint
      api_key: "lm-studio"                          # value is ignored, but one is required

litellm_settings:
  success_callback: ["prometheus"]                 # ⟵ emits litellm_* metrics on success
  failure_callback: ["prometheus"]                 # ⟵ and on failures (error-rate KPI)
```

> **`api_base` host depends on where LiteLLM runs:**
> | LiteLLM runs… | Use for `api_base` |
> |---------------|--------------------|
> | directly on your host (most common) | `http://localhost:1234/v1` |
> | inside a Docker container | `http://host.docker.internal:1234/v1` |

Run LiteLLM on port **4000**:

```bash
pip install 'litellm[proxy]'
litellm --config config.yaml --port 4000
```

LiteLLM now accepts OpenAI requests on `http://localhost:4000` **and** exposes metrics at
`http://localhost:4000/metrics`.

**Generate at least one metric sample**, otherwise Prometheus has no `litellm_*` series yet:

```bash
curl http://localhost:4000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"local-llm","messages":[{"role":"user","content":"hello"}]}'

# confirm metrics now exist:
curl -s http://localhost:4000/metrics | grep litellm_ | head
```

---

## 3. Prometheus — `prometheus/prometheus.yml`

This file **is in the repo**. It is mounted into the Prometheus container by `docker-compose.yml`
(`./prometheus/prometheus.yml:/etc/prometheus/prometheus.yml`). The shipped default already points at
a LiteLLM proxy running on the Docker host:

```yaml
global:
  scrape_interval: 5s

scrape_configs:
  - job_name: 'litellm'
    metrics_path: /metrics
    static_configs:
      - targets: ['litellm:4000']
```

**Set the `targets` value to match where LiteLLM runs:**

| LiteLLM runs… | `targets` value |
|---------------|-----------------|
| as the in-repo Compose service named `litellm` (default) | `['litellm:4000']` ← default |
| on the Docker host (LiteLLM started with `litellm --port 4000`) | `['host.docker.internal:4000']` |
| on another machine | `['<ip-or-hostname>:4000']` |

> On Linux, `host.docker.internal` resolves only because the Prometheus service in
> `docker-compose.yml` sets `extra_hosts: ["host.docker.internal:host-gateway"]` — that entry is
> already present, don't remove it.

After editing, the change is picked up on container (re)start: `docker compose up --build`.

---

## 4. substrate-observe — `docker-compose.yml` env vars

Also **in the repo**. The backend reads two environment variables, already wired in
`docker-compose.yml`:

```yaml
  substrate-observe:
    build: .
    ports:
      - "8080:8080"
    environment:
      DATABASE_URL: postgresql://substrate:substrate@postgres:5432/observe?sslmode=disable
      PROMETHEUS_URL: http://prometheus:9090
```

| Variable | Default | Change it when… |
|----------|---------|-----------------|
| `PROMETHEUS_URL` | `http://prometheus:9090` | Prometheus runs outside this compose stack. Falls back to `http://localhost:9090` if unset (local `go run`). |
| `DATABASE_URL` | `postgresql://substrate:substrate@postgres:5432/observe?sslmode=disable` | You point at an external Postgres. Optional — the backend degrades gracefully (config persistence disabled, metrics still work) if Postgres is unreachable. |

The backend listens on **`:8080`** (hard‑coded) and serves both the API (`/api/*`, `/health`) and the
React SPA. You normally don't change this; remap the host port via the `ports:` mapping if needed
(e.g. `"9000:8080"`).

Nothing else needs editing: `postgres/init.sql` (schema) and the Postgres credentials are applied
automatically on first run.

---

## 5. Start the stack & verify

```bash
docker compose up --build
```

| Check | Command | Expected |
|-------|---------|----------|
| Backend up | `curl localhost:8080/health` | `{"status":"ok"}` |
| Prometheus scraping LiteLLM | open `http://localhost:9090/targets` | `litellm` job **UP** |
| Metrics present | `http://localhost:9090` → query `litellm_proxy_total_requests_metric` | ≥ 1 series |
| Dashboard | open `http://localhost:8080` | Onboarding banner collapses to live data |

> **Always pass `--build`** after pulling new code, or Docker reuses the old image and you'll see a
> stale UI: `docker compose build --no-cache substrate-observe && docker compose up`.

---

## Connection‑health states (the onboarding banner)

The SPA polls `GET /api/health/connections` and shows a banner until the full path is healthy:

| State | Meaning | Fix |
|-------|---------|-----|
| `prometheus-down` | Backend can't reach Prometheus | Check `PROMETHEUS_URL`; is the `prometheus` container up? |
| `no-litellm` | Prometheus is up but no `litellm_*` series yet | Send a request through LiteLLM; check the `prometheus.yml` target |
| `ok` | Prometheus reachable **and** LiteLLM metrics present | Banner disappears; real data flows |

The banner self‑heals within one scrape interval (default **15s**) once traffic flows.

---

## Quick troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| Banner stuck on "Prometheus unreachable" | Wrong `PROMETHEUS_URL` / Prometheus not started | `docker compose ps`; default is `http://prometheus:9090` |
| Banner stuck on "No LiteLLM metrics" | No traffic through LiteLLM yet, or wrong scrape target | Send a test request; verify `targets` in `prometheus.yml` |
| `litellm` target **DOWN** in Prometheus | LiteLLM not on `:4000`, or `host.docker.internal` unresolved | Confirm `litellm --port 4000`; keep the `extra_hosts` entry |
| `/metrics` empty of `litellm_*` | Prometheus callback not enabled | Add `success_callback`/`failure_callback: ["prometheus"]` to LiteLLM `config.yaml` |
| KPIs show zeros | Path healthy but no traffic in the selected range | Widen the time range or send more requests |
| Stale UI after pulling code | Image not rebuilt | `docker compose build --no-cache substrate-observe && docker compose up` |

---

## Which widgets show real data

Real (LiteLLM/Prometheus‑backed): KPI grid, token throughput, TTFT histogram, request heatmap, and
the Live screen throughput/TTFT/requests. Widgets with an amber **MOCK** badge (VRAM, generation t/s,
tool calls, recent‑jobs feed, model load state) have **no LiteLLM source** and are intentional
placeholders — see [`../TODO.md`](../TODO.md) and [`implementation-plan.md`](implementation-plan.md).

For the narrative walkthrough and architecture rationale, see [`setup.md`](setup.md).
