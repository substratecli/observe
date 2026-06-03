# LiteLLM — in-repo proxy

LiteLLM runs as a Docker Compose service (`litellm`) and is the **single point of
model/provider configuration** for Substrate Observe. It sits in front of your
model(s), exposes an OpenAI-compatible API on `:4000`, and emits `litellm_*`
metrics that Prometheus scrapes for the dashboard.

```
GitHub Copilot CLI ──▶ LiteLLM (:4000/v1) ──▶ Azure AI Foundry (Kimi-K2.6)
   (BYOK)                  │ /metrics
                           ▼
                       Prometheus ──▶ substrate-observe (dashboard)
```

## Files

| File | Purpose |
|------|---------|
| `config.yaml` | `model_list`, provider params, Prometheus callbacks. Edit this to add/change models. |
| `../.env` | Secrets (git-ignored): `AZURE_AI_API_KEY`, optional `LITELLM_MASTER_KEY`. |
| `../.env.example` | Template — copy to `../.env` and fill in. |

## Configure

1. Copy the env template and add your Azure key:
   ```bash
   cp ../.env.example ../.env   # then edit .env
   ```
2. The shipped `config.yaml` already defines the Azure Foundry model as
   `cto-foundry` (`azure_ai/Kimi-K2.6`). To change models, edit `model_list`.
3. Bring up the stack from the repo root:
   ```bash
   docker compose up --build
   ```
4. Verify the proxy and metrics:
   ```bash
   curl http://localhost:4000/health/liveliness
   curl -s http://localhost:4000/metrics | grep litellm_ | head
   ```

## Adding more models

Append entries under `model_list`. Examples:

```yaml
model_list:
  # A local OpenAI-compatible server (LM Studio / Ollama / vLLM) reachable from
  # the container via host.docker.internal:
  - model_name: local-llm
    litellm_params:
      model: openai/<lm-studio-model-id>
      api_base: http://host.docker.internal:1234/v1
      api_key: "not-needed"
```

See https://docs.litellm.ai/docs/providers for the full provider list.

## Auth (optional)

By default the proxy is **keyless** to match the proven local-model BYOK flow.
To require a key, uncomment the `general_settings.master_key` block in
`config.yaml` and set `LITELLM_MASTER_KEY` in `../.env`. Clients (incl. Copilot
CLI) must then send that key, and the Observe spend-logs poller will authenticate
with the same value.
