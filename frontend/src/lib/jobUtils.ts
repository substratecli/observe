/* ============================================================
   Substrate Observe — shared job utilities
   Extracted from JobsScreen so OverviewScreen, AppContext, and
   any future screen can use the same colour hash and row mapper
   without duplicating logic.
   ============================================================ */
import { MODEL_COLORS } from './tokens';
import type { RequestRow } from './api';
import type { Job, JobType } from './mockData';

/** Deterministic per-model accent colour (hash → MODEL_COLORS index). */
export function colorForModel(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return MODEL_COLORS[h % MODEL_COLORS.length];
}

/** Map a spend-logs RequestRow into the Job shape the JobDrawer expects.
    Fields the drawer needs but spend-logs doesn't provide are derived from
    available values (duration from ttft + generation, ctx unknown → 0). */
export function rowToJob(r: RequestRow): Job {
  const ttftMs = r.ttft;
  const duration =
    r.durationMs > 0
      ? r.durationMs
      : ttftMs + Math.round((r.tokensOut / Math.max(1, r.tps)) * 1000);
  return {
    id: r.id,
    t: r.ts * 1000,
    model: r.model,
    modelName: r.model,
    color: colorForModel(r.model),
    type: (r.type as JobType) || 'chat',
    tokensIn: r.tokensIn,
    tokensOut: r.tokensOut,
    tps: r.tps,
    ttft: ttftMs,
    duration,
    status: r.status,
    tools: r.tools,
    cost: r.spend,
    ctx: 0, // not available from LiteLLM spend-logs
    endpoint: '/v1/chat/completions',
    client: r.client,
  };
}
