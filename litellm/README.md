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

---

## Tool Usage Tracking (Substrate Callback)

Enable automatic tool call tracking in the Substrate **ToolsScreen** dashboard by adding a success callback to your LiteLLM configuration. The callback extracts tool usage data from LLM responses and sends it to Substrate via a fire-and-forget webhook.

### Quick Setup

1. Copy `substrate_callback.py` into your config directory:
   ```bash
   cp substrate_callback.py ../litellm/substrate_callback.py
   ```

2. Add the callback to your `config.yaml`:
   ```yaml
   success_callbacks:
     - prometheus_metric_consumer   # existing
     - substrate                    # <-- add this line
   ```

3. Set the Substrate URL (via environment variable):
   ```bash
   export SUBSTRATE_CALLBACK_URL="http://localhost:8080/api/litellm/callback/tool-events"
   ```
   Or in docker-compose, add to LiteLLM service environment variables.

4. Restart LiteLLM — tool data will appear in Substrate ToolsScreen within ~30 seconds.

### How It Works

The callback module listens for successful LLM requests and extracts:
- **Tool names** (function calling metadata)
- **Call IDs** and argument summaries from `_metadata.tool_calls` or `message.tool_calls`
- **Success/failure status** per tool invocation

This data populates the JSONB `tools` column in PostgreSQL, enabling the ToolsScreen to show:
- Per-tool invocation counts and success rates
- Latency distributions (avg/min/max)
- Hourly trend sparklines for each tool
- Error rate correlation with specific tools

### Production Notes

- **Fire-and-forget:** 5-second timeout means callback failures never block LiteLLM requests
- **Network:** Ensure your LiteLLM host can reach Substrate on port 8080
- **Coverage:** Tool calls are extracted using three strategies — not all LiteLLM deployments populate `_metadata` for every request. Requests without tool metadata are silently skipped.

See [Substrate Callback Module](substrate_callback.py) for full implementation details and the Python source code.
