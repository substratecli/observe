# Tool Usage Tracking — Design Document

## Problem Statement

LiteLLM does not natively track or export tool-call metrics. Agentic development workflows (Claude Code, GitHub Copilot CLI, Cursor) use tools extensively — `search_code`, `read_file`, `write_file`, `run_terminal` — but these invocations are invisible to the Substrate Observe dashboard. The ToolsScreen currently shows mock data only.

## Design Goals

1. **Capture tool-call data** at request time without modifying agent frameworks
2. **Store efficiently in PostgreSQL** using JSONB for flexible per-request arrays
3. **Enable analytics queries** — rankings, success rates, latency trends by tool
4. **Degrade gracefully** — if no tool data is available, show "unavailable" rather than empty/misleading numbers

## Architecture Overview

```
┌──────────────┐                                    ┌──────────────┐
│ Agent        │                                    │ LiteLLM      │
│ (Claude Code │                                    │ Proxy        │
│  / Cursor)   │   function-calling LLM API         │              │
└──────┬───────┘ ◄─────────────────────────────────►└──────┬───────┘
       │                                                    │
       │ 1. Tool calls happen                               │ standard OpenAI-compatible
       │    in agent framework                              │    API with tool_calls field
       │                                                    │
       │ 2. (Optional) Agent-side instrumentation           │
       │    logs invocations to local endpoint              │
       │                                                    │
└──────┼───────────────────────────────────────────────────┘
       │
       ▼
┌──────────────────────────────────────────────────────────┐
│ Option A: LiteLLM Custom Success Callback                │
│                                                          │
│  litellm.success_callback = ["substrate"]               │
│                                                          │
│  On each successful request, the callback receives:      │
│  - request_id, model, tokens_in/out, spend              │
│  - response.tool_calls (function-calling models)         │
│    [{"name": "search_code", "arguments": "{...}", ...}] │
│                                                          │
│  Callback sends tool data to our backend webhook:        │
│  POST /api/litellm/callback/tool-events                  │
└──────────────┬───────────────────────────────────────────┘
               │ upsert batch
               ▼
┌──────────────────────────────────────────────────────────┐
│ PostgreSQL request_logs table                            │
│                                                          │
│  tools JSONB: [                                          │
│    {"name":"search_code","calls":3,"avg_latency_ms":450},│
│    {"name":"read_file","calls":7,"avg_latency_ms":35}    │
│  ]                                                       │
│  tool_call_count INTEGER: 10                             │
└──────────────┬───────────────────────────────────────────┘
               │ query
               ▼
┌──────────────────────────────────────────────────────────┐
│ Frontend: ToolsScreen                                   │
│                                                          │
│  • KPI row: total calls, distinct tools, success rate   │
│  • Ranked invocation table with volume bars              │
│  • Sparkline trend per tool                              │
└──────────────────────────────────────────────────────────┘
```

## Data Capture Strategies (Priority Order)

### Option A: LiteLLM Custom Success Callbacks (Preferred — Ground Truth)

LiteLLM supports pluggable success callbacks that fire on every successful request. When using function-calling models, the callback receives `response.tool_calls` with full tool invocation data.

#### Implementation

```python
# substrate_callback.py — custom LiteLLM callback module
# Deployed alongside LiteLLM proxy configuration

import litellm
import httpx
import json

SUBSTRATE_WEBHOOK = "http://substrate-observe:8080/api/litellm/callback/tool-events"

class SubstrateCallback(litellm.SuccessCallback):
    """Captures tool-call data from function-calling LLM requests."""
    
    def success(self, stream_event, cache_kwargs, llm_object, kwargs):
        # Only capture tool calls for chat completion models
        if kwargs.get('model', '').startswith('custom_'):
            return  # skip custom/local models that don't support tools
        
        response = kwargs.get('response')
        if not response or not hasattr(response, 'choices'):
            return
        
        tool_calls = []
        for choice in response.choices:
            if hasattr(choice.message, 'tool_calls') and choice.message.tool_calls:
                for tc in choice.message.tool_calls:
                    try:
                        args = json.loads(tc.function.arguments) if isinstance(tc.function.arguments, str) else tc.function.arguments
                    except (json.JSONDecodeError, AttributeError):
                        args = {}
                    
                    tool_calls.append({
                        "name": tc.function.name,
                        "call_id": tc.id,
                        "arguments_summary": json.dumps(args, sort_keys=True)[:200],  # truncate for storage
                        "status": "success"
                    })
        
        if not tool_calls:
            return  # no tool calls in this request
        
        # Batch send to Substrate backend
        payload = {
            "request_id": kwargs.get('request_id', ''),
            "model": kwargs.get('model', ''),
            "timestamp": kwargs.get('start_time'),
            "tool_calls": tool_calls,
        }
        
        try:
            httpx.post(SUBSTRATE_WEBHOOK, json=payload, timeout=5.0)
        except httpx.Timeout:
            pass  # don't block LiteLLM if substrate is down

# Register the callback — add to config.yaml under litellm_settings.success_callback
litellm.success_callback = ["substrate"]
```

#### Configuration in `config.yaml`

```yaml
# LiteLLM proxy configuration (user-managed, not our code)
litellm_settings:
  success_callback:
    - "database"           # existing spend-logs persistence (already configured)
    - "substrate"          # NEW: custom tool-call capture module

# Place substrate_callback.py in LiteLLM's custom_callbacks directory
# or set LITELLM_CUSTOM_CALLBACKS_MODULE env var
```

#### Pros and Cons

| Aspect | Rating | Notes |
|--------|--------|-------|
| Accuracy | ★★★★★ | Ground truth from the model response itself |
| Setup effort | Medium | One-time callback module + config change in LiteLLM |
| Fragility | Low | Callback runs independently; if it fails, LiteLLM continues normally |
| Coverage | Function-calling models only | Non-function-calling agents (Claude Code CLI) need Option B |

### Option B: Agent-Side Instrumentation (Complementary — High Fidelity)

For frameworks like Claude Code or Cursor that operate outside LiteLLM's function-calling path, we can instrument at the agent level.

#### Claude Code Telemetry Hook

```typescript
// In a custom Claude Code plugin/wrapper:
// Intercept tool execution and emit telemetry events

interface ToolEvent {
  requestId: string;      // correlation ID from parent LLM request
  toolName: string;       // e.g., "search_code", "read_file"
  callIndex: number;      // nth invocation of this tool in this request cycle
  startTime: number;
  endTime?: number;
  success: boolean;
  error?: string;
  tokensUsed?: number;    // input/output tokens consumed by the tool's response
}

// Emit to local Substrate collector (running alongside agent)
class ToolTelemetryCollector {
  private events: ToolEvent[] = [];
  
  onToolExecution(event: Partial<ToolEvent>) {
    if (!event.startTime) event.startTime = Date.now();
    this.events.push(event as ToolEvent);
    
    // Flush periodically or on request completion
    if (event.endTime !== undefined) {
      this.flush();
    }
  }
  
  private flush() {
    const batch = this.events.splice(0);
    if (batch.length === 0) return;
    
    fetch('http://localhost:8765/api/agent/tool-events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: batch[0].requestId, events: batch }),
    }).catch(() => { /* fire-and-forget */ });
  }
}
```

#### Cursor Extension API

Cursor's extension system can hook into tool invocations similarly. The `onDidExecuteTool` event fires when the agent executes a tool command.

#### Pros and Cons

| Aspect | Rating | Notes |
|--------|--------|-------|
| Accuracy | ★★★★★ | Captures all tool usage, including non-function-calling workflows |
| Setup effort | High | Requires custom agent wrapper or extension per framework |
| Fragility | Medium | Depends on agent framework's extensibility APIs |
| Coverage | All agentic frameworks | Complements Option A which only covers function-calling models |

### Option C: Heuristic Inference (Fallback — No Config Change)

If neither Option A nor B is available, infer tool usage from LiteLLM's response state when possible.

#### Available Signals

1. **`tool_calls` in LiteLLM internal request state** — if the proxy retains function-calling metadata, extract it during the poller cycle
2. **Response format analysis** — if the response contains structured JSON with tool invocation patterns (e.g., `{"tool": "search_code", "query": "...")`, detect heuristically
3. **Default empty** — if no signals available: `tools: []`, `tool_call_count: 0`

#### Pros and Cons

| Aspect | Rating | Notes |
|--------|--------|-------|
| Accuracy | ★★☆☆☆ (poor for non-function-calling) | Only captures what the model's response reveals |
| Setup effort | None — works immediately | No config changes, no code deployment |
| Coverage | Function-calling models with detectable responses only | Non-Claude Code agents invisible |
| UI signal | Must label as "estimated" or "unavailable" | Transparent about data quality |

## Database Schema (Enhanced request_logs)

### New Columns

```sql
-- Replace existing integer tools column with JSONB
ALTER TABLE request_logs ALTER COLUMN tools TYPE JSONB USING '[]'::jsonb;

-- Denormalized total for fast aggregation queries
ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS tool_call_count INTEGER NOT NULL DEFAULT 0;

-- GIN index for efficient JSONB containment and element queries
CREATE INDEX IF NOT EXISTS idx_request_logs_tools ON request_logs USING GIN (tools);
```

### JSONB Tool Array Structure

Each `request_logs` row stores a `tools` column as a JSON array:

```json
[
  {
    "name": "search_code",
    "calls": 3,
    "call_ids": ["call_abc123", "call_def456", "call_ghi789"],
    "avg_latency_ms": 450.5,
    "min_latency_ms": 320,
    "max_latency_ms": 680,
    "total_tokens_used": 12500,
    "errors": 0,
    "success_rate": 100.0
  },
  {
    "name": "read_file",
    "calls": 7,
    "avg_latency_ms": 35.2,
    "min_latency_ms": 8,
    "max_latency_ms": 120,
    "total_tokens_used": 8900,
    "errors": 1,
    "success_rate": 85.7
  }
]
```

### Poller Enrichment (Go)

The LiteLLM poller (`backend/internal/litellm`) is enhanced to extract and serialize tool call data:

```go
// backend/internal/litellm/tool_enrichment.go

func SerializeToolCalls(toolCalls []ToolCallEvent) json.RawMessage {
    // Aggregate by tool name for compact storage
    aggregated := make(map[string]*ToolAgg)
    
    for _, tc := range toolCalls {
        agg, ok := aggregated[tc.Name]
        if !ok {
            agg = &ToolAgg{Name: tc.Name}
            aggregated[tc.Name] = agg
        }
        
        agg.Calls++
        agg.TotalLatency += tc.LatencyMs
        if tc.LatencyMs < agg.MinLatency || agg.MinLatency == 0 {
            agg.MinLatency = tc.LatencyMs
        }
        if tc.LatencyMs > agg.MaxLatency {
            agg.MaxLatency = tc.LatencyMs
        }
        if !tc.Success {
            agg.Errors++
        }
    }
    
    result := make([]ToolAggEntry, 0, len(aggregated))
    for _, agg := range aggregated {
        entry := ToolAggEntry{
            Name:         agg.Name,
            Calls:        agg.Calls,
            AvgLatencyMs: round(agg.TotalLatency / float64(agg.Calls), 1),
            MinLatencyMs: agg.MinLatency,
            MaxLatencyMs: agg.MaxLatency,
            TotalTokens:  agg.TotalTokens,
            Errors:       agg.Errors,
            SuccessRate:  round((float64(agg.Calls-agg.Errors)/float64(agg.Calls))*100, 1),
        }
        result = append(result, entry)
    }
    
    // Sort by call count descending (most-used first for rendering)
    sort.Slice(result, func(i, j int) bool {
        return result[i].Calls > result[j].Calls
    })
    
    data, _ := json.Marshal(result)
    return json.RawMessage(data)
}

type ToolCallEvent struct {
    Name      string
    CallID    string
    LatencyMs float64
    TokensIn  int64
    Success   bool
}

type ToolAgg struct {
    Name          string
    Calls         int
    TotalLatency  float64
    MinLatency    float64
    MaxLatency    float64
    TotalTokens   int64
    Errors        int
}

type ToolAggEntry struct {
    Name         string  `json:"name"`
    Calls        int     `json:"calls"`
    AvgLatencyMs float64 `json:"avg_latency_ms"`
    MinLatencyMs float64 `json:"min_latency_ms,omitempty"`
    MaxLatencyMs float64 `json:"max_latency_ms,omitempty"`
    TotalTokens  int64   `json:"total_tokens_used,omitempty"`
    Errors       int     `json:"errors"`
    SuccessRate  float64 `json:"success_rate"`
}
```

### Webhook Endpoint for Tool Events (Option A/B data)

```go
// backend/api/tool_events.go — new file

type ToolEventPayload struct {
    RequestID string         `json:"request_id"`
    Model     string         `json:"model"`
    Timestamp time.Time      `json:"timestamp"`
    ToolCalls []ToolCallEvent `json:"tool_calls"`
}

// POST /api/litellm/callback/tool-events
func (h *Handler) HandleToolEvents(w http.ResponseWriter, r *http.Request) {
    var payload ToolEventPayload
    if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
        http.Error(w, "bad request", 400)
        return
    }
    
    // Enrich existing request_logs row (or insert if not yet polled)
    toolsJSON := SerializeToolCalls(payload.ToolCalls)
    totalCalls := countToolCalls(payload.ToolCalls)
    
    if err := h.store.UpsertToolData(r.Context(), payload.RequestID, toolsJSON, totalCalls); err != nil {
        // Log but don't fail — fire-and-forget telemetry pattern
        log.Printf("tool events upsert failed: %v", err)
        http.Error(w, "internal error", 500)
        return
    }
    
    w.WriteHeader(http.StatusNoContent)
}
```

## Querying Tools from PostgreSQL

### Most-Used Tools This Week

```sql
SELECT 
    tool->>'name' AS tool_name,
    SUM((tool->>'calls')::int) AS total_calls,
    ROUND(AVG((tool->>'avg_latency_ms')::float), 1) AS avg_latency_ms,
    SUM((tool->>'errors')::int) AS total_errors,
    ROUND(
        (SUM((tool->>'calls')::int) - SUM((tool->>'errors')::int)) * 100.0 
        / NULLIF(SUM((tool->>'calls')::int), 0), 1
    ) AS success_rate_pct
FROM request_logs,
     jsonb_array_elements(tools) AS tool
WHERE ts > now() - interval '7 days'
GROUP BY 1
ORDER BY 2 DESC;
```

### Filter Requests by Tool Usage

```sql
-- Find all requests that used search_code this week
SELECT id, model, ts, tools
FROM request_logs
WHERE ts > now() - interval '7 days'
  AND tools @> '[{"name": "search_code"}]'::jsonb  -- JSONB containment operator
ORDER BY ts DESC
LIMIT 20;

-- Requests that used BOTH search_code AND read_file
SELECT id, model, ts
FROM request_logs
WHERE ts > now() - interval '7 days'
  AND tools @> '[{"name": "search_code"}, {"name": "read_file"}]'::jsonb
ORDER BY ts DESC;
```

### Tool Success Rate by Model

```sql
SELECT 
    model,
    tool->>'name' AS tool_name,
    COUNT(DISTINCT id) AS request_count,
    ROUND(AVG((tool->>'success_rate')::float), 1) AS avg_success_pct
FROM request_logs,
     jsonb_array_elements(tools) AS tool
WHERE ts > now() - interval '30 days'
GROUP BY 1, 2
ORDER BY 1, 4 DESC;
```

### Tool Trend (Hourly Sparkline Data)

```sql
-- Hourly call counts for a specific tool over the last 7 days
SELECT 
    date_trunc('hour', ts) AS hour_bucket,
    SUM((tool->>'calls')::int) AS hourly_calls
FROM request_logs,
     jsonb_array_elements(tools) AS tool
WHERE ts > now() - interval '7 days'
  AND tool->>'name' = 'search_code'
GROUP BY 1
ORDER BY 1;
```

## API Contract for ToolsScreen

### Request

```
GET /api/tools?from=2026-06-03T00:00:00Z&to=2026-06-04T00:00:00Z&model=local-copilot&tool=search_code
```

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `from` | ISO 8601 datetime | Yes | Start of time range (inclusive) |
| `to` | ISO 8601 datetime | Yes | End of time range (exclusive) |
| `model` | string | No | Filter by model name |
| `tool` | string | No | Filter by specific tool name (uses JSONB containment) |

### Response Shape

```json
{
  "from": "2026-06-03T00:00:00Z",
  "to": "2026-06-04T00:00:00Z",
  "data_source": "captured|estimated|unavailable",
  "tools": [
    {
      "name": "search_code()",
      "calls": 1247,
      "volume_bar": 0.85,           // normalized bar width (0–1) for rendering
      "success_rate": 98.2,          // percentage
      "avg_latency_ms": 340,         // milliseconds
      "min_latency_ms": 120,
      "max_latency_ms": 890,
      "error_count": 19,
      "spark": [120, 135, 142, 150, 168, 175, 157], // hourly sparkline data (7–168 points depending on range)
      "trend_direction": "up"       // "up", "down", or "stable" compared to previous period
    },
    {
      "name": "read_file()",
      "calls": 892,
      "volume_bar": 0.61,
      "success_rate": 99.1,
      "avg_latency_ms": 45,
      "min_latency_ms": 8,
      "max_latency_ms": 340,
      "error_count": 8,
      "spark": [95, 102, 110, 118, 125, 130, 112],
      "trend_direction": "stable"
    },
    {
      "name": "run_terminal()",
      "calls": 421,
      "volume_bar": 0.29,
      "success_rate": 94.5,
      "avg_latency_ms": 2340,
      "min_latency_ms": 450,
      "max_latency_ms": 15200,
      "error_count": 23,
      "spark": [55, 62, 58, 71, 65, 59, 61],
      "trend_direction": "down"
    }
  ],
  "totals": {
    "total_calls": 2891,
    "distinct_tools": 7,
    "overall_success_rate": 98.6,
    "failed_calls": 41,
    "avg_latency_all_tools_ms": 560
  }
}
```

### Data Source Label

The `data_source` field tells the frontend how to label the data:
- `"captured"` — from Option A/B (custom callback or agent instrumentation). Show as accurate.
- `"estimated"` — from heuristic inference (Option C). Show with caution label.
- `"unavailable"` — no tool data in the time range or no capture configured. Show "Tool usage not configured" message instead of empty table.

## Frontend Integration

### ToolsScreen Enhancement

The existing `ToolsScreen.tsx` is wired to real data:

```tsx
// frontend/src/screens/ToolsScreen.tsx — enhanced

import { useAsync } from '../lib/useAsync';
import { api } from '../lib/api';

export default function ToolsScreen() {
  const { range } = useApp();
  
  // Fetch real tool usage data from backend API
  const { data, loading, error, reload } = useAsync(() => 
    api.getTools(range.from, range.to),
    [range]
  );

  if (loading) return <DataState state="loading" />;
  if (error) return <DataState state="error" retry={reload} message={error.message} />;
  if (!data || data.data_source === 'unavailable') {
    // Show informational message about tool capture not being configured
    return (
      <div>
        <SectionHead num="01" title="Tool usage tracking" />
        <Panel>
          <p style={{ color: CC.frostSoft }}>
            Tool usage data is not available. To enable tool-call capture, configure a 
            LiteLLM custom success callback module (see documentation).
          </p>
        </Panel>
      </div>
    );
  }

  // Render with real data (existing KPI row + table pattern from prototype)
  return <ToolsScreenContent tools={data.tools} totals={data.totals} />;
}
```

### Data Source Banner

When `data_source !== "captured"`, show a subtle banner:

```tsx
// frontend/src/components/ToolDataSourceBanner.tsx

export function ToolDataSourceBanner({ source }: { source: string }) {
  if (source === 'captured') return null; // no banner needed
  
  const messages = {
    estimated: 'Tool usage data is heuristic-based and may not reflect actual invocations.',
    unavailable: 'Tool-call capture requires LiteLLM custom callback configuration. See documentation for setup.',
  };

  return (
    <div className="obs-banner obs-banner--amber">
      {messages[source] || 'Tool usage data quality cannot be determined.'}
    </div>
  );
}
```

## Implementation Phases

### Phase 1 — Schema + API (Backend)

**Files:** `backend/internal/db/postgres.go` (migration), `backend/api/tools.go` (new), `backend/api/tool_events.go` (new webhook)
- Add `tools JSONB`, `tool_call_count INTEGER`, GIN index to migration statements
- Implement `GET /api/tools` endpoint with time range + model filter
- Implement `POST /api/litellm/callback/tool-events` webhook for Option A/B data

### Phase 2 — Poller Enrichment (Backend)

**File:** `backend/internal/litellm/litellm.go` (enhance existing ToRequestLog mapper)
- Add tool call extraction from SpendLog if available
- Default to empty tools array when no tool data present
- Verify JSONB serialization and GIN index performance on test dataset

### Phase 3 — Frontend Wiring

**Files:** `frontend/src/screens/ToolsScreen.tsx` (wire to real API), `frontend/src/lib/api.ts` (add getTools method)
- Replace mockData import with real api.getTools() call
- Add ToolDataSourceBanner for unavailable/estimated states
- Verify sparkline rendering and volume bar normalization

### Phase 4 — LiteLLM Callback Setup (Documentation + Optional Config)

**File:** `docs/connecting-the-dashboard.md` (add section), `README.md` (update setup guide)
- Document substrate_callback.py implementation
- Provide config.yaml example with custom callback registration
- Note: MVP-deployable without this, but data will show as "unavailable"

### Phase 5 — Agent-Side Instrumentation (Post-MVP)

Claude Code wrapper or Cursor extension for comprehensive tool capture when Option A doesn't cover the agent framework in use.

## Accuracy Caveats (UI Communication)

1. **Label data source status** — captured / estimated / unavailable, always visible to user
2. **No per-request tool history on ToolsScreen** — this is an analytics view showing aggregated rankings. Per-request tool detail lives in JobDrawer waterfalls (post-MVP enhancement).
3. **Tool names may vary** — different agents use different naming conventions (`search_code` vs `code_search` vs `grep`). No normalization layer at MVP; tool names appear as stored.

## Testing Strategy

1. **Unit tests:** Verify `SerializeToolCalls()` correctly aggregates by tool name, computes avg/min/max latency
2. **API test:** Seed request_logs with known tool JSONB data, verify `/api/tools` returns correct aggregations
3. **JSONB query test:** Verify GIN index enables efficient containment queries (`@>`) on tools column
4. **UI smoke test:** ToolsScreen renders "unavailable" state gracefully when no tool data exists

## Performance Considerations

| Operation | Complexity | Notes |
|-----------|------------|-------|
| Upsert JSONB tools per request | O(1) — single row update | Negligible overhead on existing poller cycle |
| `jsonb_array_elements` aggregation | O(N × M) where N = rows, M = avg tools per request | Acceptable for MVP; at 10K req/day with ~5 tools each = 50K array elements scanned per query. GIN index helps containment filters |
| `@>` containment filter | O(log N) with GIN index | Fast — enables efficient tool-name filtering |
| Sparkline hourly aggregation | O(N) per tool per query | Simple GROUP BY on time bucket; one query per requested tool |

## References

- LiteLLM Custom Callbacks: https://docs.litellm.ai/docs/supported_llm_provider#custom-callbacks
- PostgreSQL JSONB Operators: https://www.postgresql.org/docs/current/functions-json.html
- Claude Code Tool Calling API: Anthropic function-calling specification (OpenAI-compatible tool_use format)
