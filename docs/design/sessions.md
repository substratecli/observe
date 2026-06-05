# Session-Based Job Grouping — Design Specification

## Problem Statement

Jobs are currently stored as individual LLM round-trips (single requests) in `request_logs`, keyed by `request_id`. The user's mental model is correct: a **Session** represents an entire Copilot CLI session (end-to-end interaction), which contains multiple **Jobs** (individual LLM round-trips within that session). LiteLLM emits `session_id` on every spend log record, but our code drops it entirely — no `SessionID` field in SpendLog struct, no `session_id` column in request_logs schema.

## Terminology Clarification

| Term | Definition | Current Storage |
|------|------------|-----------------|
| **Session** | A Copilot CLI session (user's interactive coding session) — contains multiple Jobs | ❌ Not tracked |
| **Job** | Single LLM round-trip (one LiteLLM request), keyed by `request_id` | ✅ `request_logs` table row |
| **Tool Usage** | Individual tool calls within a Job's execution context | ✅ JSONB in same `request_logs.tools` column |

**Relationship:** One Session → zero or more Jobs. One Job → zero or more Tool Usages.

---

## Data Model Changes

### PostgreSQL Schema Migration

```sql
-- Add session_id to request_logs table
ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS session_id TEXT;

-- Index for session grouping queries (critical for performance)
CREATE INDEX IF NOT EXISTS idx_request_logs_session_id ON request_logs(session_id);

-- Optional: track session-level metadata (derived from first/last job timestamps)
ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS session_model TEXT DEFAULT '';  -- dominant model in session
```

### Go Struct Updates

**`backend/internal/litellm/litellm.go` — SpendLog struct:**
```go
type SpendLog struct {
    RequestID   string                 `json:"request_id"`
    SessionID   string                 `json:"session_id"`  // NEW: capture session_id from LiteLLM spend logs
    Model       string                 `json:"model"`
    Timestamp   time.Time              `json:"timestamp"`
    ToolCalls   []ToolCallMetadata     `json:"tool_calls,omitempty"`
    // ... existing fields
}
```

**`backend/internal/db/postgres.go` — RequestLog struct:**
```go
type RequestLog struct {
    ID          string      `json:"id"`
    SessionID   *string     `json:"session_id,omitempty"`  // NEW: optional session grouping (pointer to allow NULL)
    Model       string      `json:"model"`
    // ... existing fields
}
```

**Mapper Update — `ToRequestLog()`:**
```go
func (s *SpendLog) ToRequestLog() *RequestLog {
    sessionID := s.SessionID  // capture from LiteLLM spend log
    return &RequestLog{
        ID:        s.RequestID,
        SessionID: &sessionID,  // pass through to DB
        Model:     s.Model,
        // ... rest of mapping
    }
}
```

---

## Backend API Changes

### New Endpoints

#### `GET /api/sessions` — List Sessions with Aggregated Stats

**Query Params:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| `from` | ISO8601 | Yes | Start timestamp |
| `to` | ISO8601 | Yes | End timestamp |
| `model` | string | No | Filter by model |
| `limit` | int | No | Max sessions (default 50, max 200) |
| `offset` | int | No | Pagination offset |

**Response:**
```json
{
  "from": "2024-01-01T00:00:00Z",
  "to": "2024-01-07T00:00:00Z",
  "total_sessions": 42,
  "sessions": [
    {
      "session_id": "8555bf51-a487-4ed5-9cae-4be465177247",
      "client": "github.copilot.chat",
      "model": "anthropic.claude-3-5-sonnet-20241022",
      "job_count": 15,
      "total_tokens_in": 125000,
      "total_tokens_out": 48000,
      "start_time": "2024-01-06T14:30:00Z",
      "end_time": "2024-01-06T15:45:00Z",
      "duration_seconds": 4500,
      "tool_calls": 23,
      "success_rate": 0.93,
      "models_used": ["anthropic.claude-3-5-sonnet-20241022", "google.gemini-pro"]
    }
  ]
}
```

**SQL Query Pattern (Go method `ListSessions`):**
```sql
SELECT 
    session_id,
    client,
    model,
    COUNT(*) as job_count,
    SUM(tokens_in) as total_tokens_in,
    SUM(tokens_out) as total_tokens_out,
    MIN(ts) as start_time,
    MAX(ts) as end_time,
    AVG(duration_ms) as avg_duration_ms,
    SUM(tool_call_count) as tool_calls,
    ROUND(SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END)::numeric / COUNT(*)::numeric, 2) as success_rate
FROM request_logs
WHERE ts BETWEEN $1 AND $2
GROUP BY session_id, client, model
ORDER BY start_time DESC
LIMIT $3 OFFSET $4
```

#### `GET /api/sessions/:id/jobs` — List Jobs Within a Session

**Query Params:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| `from` | ISO8601 | No | Override session start |
| `to` | ISO8601 | No | Override session end |

**Response:**
```json
{
  "session_id": "8555bf51-a487-4ed5-9cae-4be465177247",
  "client": "github.copilot.chat",
  "jobs": [
    {
      "id": "req_abc123",
      "session_id": "8555bf51-a487-4ed5-9cae-4be465177247",
      "model": "anthropic.claude-3-5-sonnet-20241022",
      "timestamp": "2024-01-06T14:30:15Z",
      "tokens_in": 8500,
      "tokens_out": 3200,
      "ttft_ms": 245,
      "duration_ms": 4500,
      "tps": 7.1,
      "tools": [{"name": "search_code", "calls": 2}],
      "tool_call_count": 2,
      "status": "success",
      "spend": 0.0125
    }
  ]
}
```

**SQL Query Pattern (Go method `GetSessionJobs`):**
```sql
SELECT 
    id, session_id, ts, model, client, call_type,
    tokens_in, tokens_out, ttft_ms, duration_ms,
    tools, tool_call_count, status, spend
FROM request_logs
WHERE session_id = $1
ORDER BY ts ASC
```

#### `GET /api/requests` — Add Session ID Filter (Enhancement)

Add optional `session_id` query parameter to existing endpoint:
```sql
-- When session_id filter provided:
SELECT * FROM request_logs 
WHERE session_id = $1 AND ts BETWEEN $2 AND $3
ORDER BY ts DESC
LIMIT $4 OFFSET $5
```

---

## Frontend Changes

### New Screen: `SessionHistoryScreen.tsx`

**Route:** `/sessions` (add to sidebar navigation between Jobs and Tools)

**Layout:**

```
┌─────────────────────────────────────────────────────────────┐
│ SESSIONS                                                      │
│ 42 sessions in last 7 days                                    │
├─────────────────────────────────────────────────────────────┤
│ Session List (expandable rows)                                │
├─────────────────────────────────────────────────────────────┤
│ ▼ 8555bf51...  github.copilot.chat    15 jobs  75 min       │
│   claude-3.5-sonnet • 173K tokens • 93% success              │
│                                                             │
│ ► a482c9e3...  anthropic.claude-3-5-sonnet    8 jobs  32 min│
│   gemini-pro • 92K tokens • 100% success                     │
│                                                             │
│ ▼ b7f1d2a4...  cursor                   23 jobs  2h 15m     │
│   claude-3-opus, gpt-4o • 312K tokens • 87% success          │
└─────────────────────────────────────────────────────────────┘
```

**Session Row Columns:**
| Column | Content |
|--------|---------|
| Expand/Collapse | ▼/► chevron to reveal jobs |
| Session ID | Truncated UUID (first 8 chars) |
| Client | Copilot CLI, Cursor, Claude Code, etc. |
| Job Count | Total jobs in session |
| Duration | Start-to-end time |
| Dominant Model | Primary model used |
| Tokens | Sum of tokens_in + tokens_out |
| Success Rate | Percentage with color coding (green ≥90%, amber ≥70%, red <70%) |

**Expanded Session View:**
```
┌─────────────────────────────────────────────────────────────┐
│ Session: 8555bf51... (75 min, 15 jobs)                       │
├─────────────────────────────────────────────────────────────┤
│ Job Table (same as JobsScreen but filtered to session)        │
│ job id | time | model | tok in/out | t/s | ttft | tools | status│
│ req_abc|14:30|claude-3| 8.5K/3.2K | 7.1 | 245ms| 2 tools| ✓   │
│ req_def|14:32|claude-3| 6.2K/2.8K | 6.8 | 310ms| 1 tool | ✓   │
└─────────────────────────────────────────────────────────────┘
```

### API Integration

**`frontend/src/lib/api.ts` — New Methods:**
```typescript
export async function getSessions(from: string, to: string, options?: {
  model?: string;
  limit?: number;
  offset?: number;
}): Promise<SessionListResponse> {
  const params = new URLSearchParams({ from, to });
  if (options?.model) params.set('model', options.model);
  if (options?.limit) params.set('limit', String(options.limit));
  if (options?.offset) params.set('offset', String(options.offset));
  
  return fetch(`/api/sessions?${params}`)
    .then(res => res.json());
}

export async function getSessionJobs(sessionId: string): Promise<SessionJobsResponse> {
  return fetch(`/api/sessions/${sessionId}/jobs`)
    .then(res => res.json());
}
```

**New TypeScript Interfaces:**
```typescript
export interface SessionSummary {
  session_id: string;
  client: string;
  model: string;
  job_count: number;
  total_tokens_in: number;
  total_tokens_out: number;
  start_time: string;
  end_time: string;
  duration_seconds: number;
  tool_calls: number;
  success_rate: number;
  models_used: string[];
}

export interface SessionListResponse {
  from: string;
  to: string;
  total_sessions: number;
  sessions: SessionSummary[];
}

export interface SessionJobsResponse {
  session_id: string;
  client: string;
  jobs: Job[];
}
```

### Navigation Update

**`frontend/src/components/Sidebar.tsx`:**
Add "Sessions" route between Jobs and Tools:
```typescript
type RouteId = 
  | 'overview'
  | 'live'
  | 'models'
  | 'jobs'
  | 'sessions'    // NEW
  | 'tools'
  | 'costs'
  | 'settings';
```

---

## Poller Enrichment Strategy

### Current State
LiteLLM poller (`backend/internal/litellm/litellm.go`) fetches `/spend/logs` every 30 seconds. The `SpendLog` struct doesn't capture `session_id`, and the mapper hardcodes `Tools: 0`.

### Enhancement

**Step 1: Capture session_id from SpendLogs**
```go
// In litellm.go, update SpendLog struct:
type SpendLog struct {
    RequestID   string    `json:"request_id"`
    SessionID   string    `json:"session_id"`  // NEW field — LiteLLM always includes this
    Model       string    `json:"model"`
    Timestamp   time.Time `json:"timestamp"`
    // ... rest of fields
}
```

**Step 2: Pass through in mapper**
```go
// In poller enrichment logic:
func (s *SpendLog) ToRequestLog() *RequestLog {
    sessionID := s.SessionID  // capture from LiteLLM spend log
    return &RequestLog{
        ID:        s.RequestID,
        SessionID: &sessionID,  // pass through to DB
        Model:     s.Model,
        // ... rest of mapping
    }
}
```

**Step 3: Upsert with session_id**
```go
// In postgres.go upsert logic:
INSERT INTO request_logs (id, session_id, ts, model, ...)
VALUES ($1, $2, $3, $4, ...)
ON CONFLICT (id) DO UPDATE SET
    session_id = EXCLUDED.session_id,  // NEW: update session_id on conflict
    ...
```

---

## Implementation Phases

### Phase 6.1 — Database Migration + Session ID Capture
- Add `session_id TEXT` column to `request_logs` with GIN index
- Update SpendLog struct to capture `session_id` from LiteLLM spend logs
- Update mapper to pass through session_id
- Enhance upsert to include session_id

### Phase 6.2 — Backend Session API Endpoints
- Implement `GET /api/sessions` with aggregation query
- Implement `GET /api/sessions/:id/jobs` for session detail
- Add `session_id` filter to existing `GET /api/requests`
- Create Go methods: `ListSessions()`, `GetSessionJobs()`

### Phase 6.3 — Frontend Session History Screen
- Create `SessionHistoryScreen.tsx` with expandable session rows
- Implement session list view with aggregated stats
- Add drill-down to jobs within session (reuse existing JobDrawer)
- Wire up API calls: `getSessions()`, `getSessionJobs()`

### Phase 6.4 — Navigation + Integration
- Add "Sessions" route to sidebar navigation
- Update App.tsx routes
- Add TypeScript interfaces for session types
- Test end-to-end flow: sessions → jobs → JobDrawer

---

## Historical Data Considerations

**Existing request_logs rows won't have session_id.** Two options:

1. **Nullable approach (recommended):** Keep `session_id TEXT` nullable. Existing rows remain ungrouped (session_id = NULL). New data from LiteLLM poller will populate session_id automatically.

2. **Backfill script:** Optional PostgreSQL function to infer sessions from temporal clustering of jobs (jobs within 30 minutes of each other = same session). Not required for MVP.

---

## API Contract Details

### GET /api/sessions Response Schema

```json
{
  "from": "ISO8601 timestamp",
  "to": "ISO8601 timestamp", 
  "total_sessions": number,
  "sessions": [
    {
      "session_id": "string (UUID)",
      "client": "string (e.g., github.copilot.chat)",
      "model": "string (dominant model in session)",
      "job_count": number,
      "total_tokens_in": number,
      "total_tokens_out": number,
      "start_time": "ISO8601 timestamp",
      "end_time": "ISO8601 timestamp",
      "duration_seconds": number,
      "tool_calls": number,
      "success_rate": number (0.0-1.0),
      "models_used": ["string"]  // array of distinct models in session
    }
  ]
}
```

### GET /api/sessions/:id/jobs Response Schema

```json
{
  "session_id": "string (UUID)",
  "client": "string",
  "jobs": [
    {
      "id": "string (request_id)",
      "session_id": "string (UUID)",
      "model": "string",
      "timestamp": "ISO8601 timestamp",
      "tokens_in": number,
      "tokens_out": number,
      "ttft_ms": number,
      "duration_ms": number,
      "tps": number,
      "tools": "JSONB array of tool call objects",
      "tool_call_count": number,
      "status": "string (success/failed)",
      "spend": number
    }
  ]
}
```

---

## Key Files to Modify

### Backend (Go)
- `backend/internal/litellm/litellm.go` — Add SessionID field to SpendLog struct
- `backend/internal/db/postgres.go` — Migration + ListSessions/GetSessionJobs methods
- `backend/api/sessions.go` — NEW: session API handlers
- `backend/main.go` — Route registration for `/api/sessions`

### Frontend (React/TypeScript)
- `frontend/src/screens/SessionHistoryScreen.tsx` — NEW: session list + expandable rows
- `frontend/src/lib/api.ts` — Add getSessions/getSessionJobs methods + TypeScript interfaces
- `frontend/src/components/Sidebar.tsx` — Add "Sessions" navigation item
- `frontend/src/App.tsx` — Add /sessions route

### Documentation
- `docs/design/sessions.md` — This file (design specification)
- `TODO.md` — Mark PH-JOBS as Done, add new PH-SESSIONS item
- `decisions.md` — New entry documenting session-based architecture

---

## Success Criteria

1. ✅ PostgreSQL schema includes `session_id TEXT` column with index on `request_logs`
2. ✅ LiteLLM SpendLog struct captures `session_id` from spend logs
3. ✅ Poller populates `session_id` in request_logs via upsert
4. ✅ `GET /api/sessions` returns aggregated session list with correct stats
5. ✅ `GET /api/sessions/:id/jobs` returns jobs within a session
6. ✅ SessionHistoryScreen renders real data from API (no mock data)
7. ✅ Expandable session rows reveal constituent jobs
8. ✅ JobDrawer works from session context (drill-in from session → job)
9. ✅ Historical data handled gracefully (NULL session_id = ungrouped jobs)
