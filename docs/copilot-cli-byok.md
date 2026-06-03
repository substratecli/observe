# Routing GitHub Copilot CLI through LiteLLM (BYOK → Azure Foundry)

This wires **GitHub Copilot CLI** to the in-repo LiteLLM proxy so every request is
backed by the Azure AI Foundry model **and** observed by the dashboard.

```
Copilot CLI ──(BYOK, OpenAI-compatible)──▶ LiteLLM (:4000/v1) ──▶ Azure Foundry (Kimi-K2.6)
                                              │ /metrics
                                              ▼
                                          Prometheus ──▶ substrate-observe (:8080)
```

The model is defined in [`../litellm/config.yaml`](../litellm/config.yaml) as
`model_name: cto-foundry` (`azure_ai/Kimi-K2.6`).

## 1. Bring up the stack

From the repo root, with `.env` populated (see [`../.env.example`](../.env.example)):

```bash
docker compose up --build
```

LiteLLM now serves an OpenAI-compatible API at `http://localhost:4000/v1` and
exposes metrics at `http://localhost:4000/metrics`.

## 2. Point Copilot CLI at LiteLLM

Copilot CLI uses the same BYOK provider env vars already used for local models —
just point the base URL at the in-repo proxy and select the `cto-foundry` model.
Set these in your shell environment (PowerShell example):

```powershell
$env:COPILOT_MODEL                     = "cto-foundry"
$env:COPILOT_OFFLINE                   = "true"
$env:COPILOT_PROVIDER_BASE_URL         = "http://localhost:4000/v1"
$env:COPILOT_PROVIDER_MAX_OUTPUT_TOKENS = "40000"
$env:COPILOT_PROVIDER_MAX_PROMPT_TOKENS = "80000"
```

bash/zsh:

```bash
export COPILOT_MODEL=cto-foundry
export COPILOT_OFFLINE=true
export COPILOT_PROVIDER_BASE_URL=http://localhost:4000/v1
export COPILOT_PROVIDER_MAX_OUTPUT_TOKENS=40000
export COPILOT_PROVIDER_MAX_PROMPT_TOKENS=80000
```

Notes:
- **`COPILOT_MODEL`** must match a `model_name` in `litellm/config.yaml`
  (`cto-foundry`).
- **`COPILOT_PROVIDER_BASE_URL`** keeps the `/v1` suffix (OpenAI-compatible path).
  Use `http://localhost:4000/v1` when Copilot CLI runs on the same machine as the
  Docker stack; use `http://<host-ip>:4000/v1` from another machine.
- The proxy is **keyless by default**. If you enable
  `general_settings.master_key` in `litellm/config.yaml`, also provide the key to
  Copilot CLI via its provider API-key env var.

## 3. Verify the path

```bash
# LiteLLM is up
curl http://localhost:4000/health/liveliness

# Send a request through Copilot CLI (any prompt), then confirm metrics exist:
curl -s http://localhost:4000/metrics | grep litellm_proxy_total_requests_metric

# Prometheus scraped it (litellm target should be UP):
#   open http://localhost:9090/targets
curl -s 'http://localhost:9090/api/v1/query?query=litellm_proxy_total_requests_metric'
```

Then open the dashboard at <http://localhost:8080>. Within one scrape interval
(~5s) the onboarding banner turns green (`ok`) and the KPI cards populate. Job
History fills as the spend-logs poller ingests requests from LiteLLM.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| Copilot CLI errors on connect | Stack not up / wrong base URL | `docker compose ps`; confirm `http://localhost:4000/v1` reachable |
| `litellm` target DOWN in Prometheus | LiteLLM unhealthy | `docker compose logs litellm`; check `AZURE_AI_API_KEY` in `.env` |
| 401/403 from LiteLLM | `master_key` enabled but key not sent | Provide the key to Copilot CLI, or keep the proxy keyless |
| Azure auth/deployment error in logs | Wrong key, base, or deployment name | Verify `AZURE_AI_API_KEY` and `model: azure_ai/Kimi-K2.6` in `litellm/config.yaml` |
| Banner stuck on "No LiteLLM metrics" | No traffic yet | Send a request through Copilot CLI |
