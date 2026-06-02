/* ============================================================
   Substrate Observe — mock telemetry layer (TypeScript port)
   Deterministic (seeded) so layouts are stable across reloads,
   with a live-ticking simulator for the real-time stream.

   Faithfully ported from docs/reference/prototype/js/data.js.
   Generated values/layout match the prototype because the seeded
   mulberry32 RNG and the order/number of RNG draws are preserved.

   NOTE (design rule): model accent colors reference CSS custom
   properties (var(--*)) rather than raw hex, so the design system
   owns the palette.
   ============================================================ */

// ---- public shape interfaces ----

export type RangeKey = "1h" | "24h" | "7d" | "30d";

export interface RangeConfig {
  points: number;
  stepMs: number;
  label: string;
  tick: string;
}

export interface ModelDef {
  id: string;
  name: string;
  params: string;
  quant: string;
  sizeGB: number;
  ctxMax: number;
  baseTps: number;
  baseTtft: number;
  /** CSS custom property reference, e.g. 'var(--cyan)'. */
  color: string;
  share: number;
}

export interface ToolDef {
  id: string;
  calls: number;
  base: number;
}

export type JobType = "chat" | "completion" | "agent" | "embedding" | "tool-call";

export interface SeriesPoint {
  t: number;
  requests: number;
  tokensIn: number;
  tokensOut: number;
  tps: number;
  ttft: number;
  vram: number;
  errRate: number;
  cost: number;
  ctxUse: number;
  toolCalls: number;
}

export interface SummaryDeltas {
  tokensTotal: number;
  requests: number;
  tps: number;
  ttft: number;
  vram: number;
  errRate: number;
  cost: number;
  ctxUse: number;
  toolCalls: number;
}

export interface Summary {
  tokensIn: number;
  tokensOut: number;
  requests: number;
  tps: number;
  ttft: number;
  vram: number;
  errRate: number;
  cost: number;
  ctxUse: number;
  toolCalls: number;
  tokensTotal: number;
  deltas: SummaryDeltas;
}

export interface ModelStat extends ModelDef {
  requests: number;
  tokensIn: number;
  tokensOut: number;
  tps: number;
  ttft: number;
  errRate: number;
  cost: number;
  p50: number;
  p95: number;
  p99: number;
  ctxAvg: number;
  spark: number[];
  loaded: boolean;
  vram: number;
}

export interface ToolStat {
  name: string;
  calls: number;
  success: number;
  errors: number;
  latency: number;
  spark: number[];
}

export type JobStatus = "ok" | "error" | "timeout";

export interface Job {
  id: string;
  t: number;
  model: string;
  modelName: string;
  color: string;
  type: JobType;
  tokensIn: number;
  tokensOut: number;
  tps: number;
  ttft: number;
  duration: number;
  status: JobStatus;
  tools: number;
  cost: number;
  ctx: number;
  endpoint: string;
  client: string;
}

export interface Change {
  t: number;
  who: string;
  field: string;
  from: string;
  to: string;
  kind: string;
  model?: string;
}

export type HeatGrid = number[][];

export interface TtftBin {
  lo: number;
  hi: number | null;
  count: number;
}

export interface LivePoint {
  t: number;
  requests: number;
  tps: number;
  ttft: number;
  tokensOut: number;
  tokensIn: number;
  vram: number;
  errRate: number;
}

// ---- seeded RNG (mulberry32) ----
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return function (): number {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const R: () => number = rng(20260602);

export const rand = (lo: number, hi: number): number => lo + (hi - lo) * R();
export const randi = (lo: number, hi: number): number => Math.floor(rand(lo, hi + 1));
export const pick = <T>(arr: readonly T[]): T => arr[Math.floor(R() * arr.length)];

export function gauss(mean: number, sd: number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = R();
  while (v === 0) v = R();
  return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// ---- the local model fleet ----
// Colors reference design-system tokens instead of raw hex:
//   Qwen=var(--cyan)  Llama=var(--model-1)  DeepSeek=var(--green)
//   Mistral=var(--amber)  Gemma=var(--model-2)  Phi=var(--rust)
export const MODELS: ModelDef[] = [
  { id: "qwen25-coder-32b", name: "Qwen2.5 Coder", params: "32B", quant: "Q5_K_M", sizeGB: 23.1, ctxMax: 32768, baseTps: 41, baseTtft: 240, color: "var(--cyan)", share: 0.34 },
  { id: "llama33-70b", name: "Llama 3.3", params: "70B", quant: "Q4_K_M", sizeGB: 42.5, ctxMax: 131072, baseTps: 18, baseTtft: 520, color: "var(--model-1)", share: 0.22 },
  { id: "deepseek-r1-14b", name: "DeepSeek-R1", params: "14B", quant: "Q4_K_M", sizeGB: 9.0, ctxMax: 65536, baseTps: 58, baseTtft: 180, color: "var(--green)", share: 0.18 },
  { id: "mistral-small-24b", name: "Mistral Small", params: "24B", quant: "Q4_K_M", sizeGB: 14.3, ctxMax: 32768, baseTps: 47, baseTtft: 210, color: "var(--amber)", share: 0.14 },
  { id: "gemma2-9b", name: "Gemma 2", params: "9B", quant: "Q6_K", sizeGB: 7.6, ctxMax: 8192, baseTps: 72, baseTtft: 120, color: "var(--model-2)", share: 0.08 },
  { id: "phi4-14b", name: "Phi-4", params: "14B", quant: "Q4_K_M", sizeGB: 8.4, ctxMax: 16384, baseTps: 55, baseTtft: 160, color: "var(--rust)", share: 0.04 },
];

export const TOOLS: ToolDef[] = [
  { id: "read_file", calls: 0, base: 0.99 },
  { id: "edit_file", calls: 0, base: 0.97 },
  { id: "run_shell", calls: 0, base: 0.93 },
  { id: "grep_search", calls: 0, base: 0.995 },
  { id: "web_fetch", calls: 0, base: 0.91 },
  { id: "sql_query", calls: 0, base: 0.96 },
  { id: "vector_search", calls: 0, base: 0.98 },
  { id: "python_exec", calls: 0, base: 0.89 },
  { id: "write_file", calls: 0, base: 0.985 },
  { id: "http_request", calls: 0, base: 0.88 },
];

export const JOB_TYPES: JobType[] = ["chat", "completion", "agent", "embedding", "tool-call"];

// diurnal load curve (0..1) by hour-of-day — engineering team, peaks midday
export function loadAt(hour: number): number {
  const h = Math.floor((((hour % 24) + 24) % 24));
  const curve = [
    0.18, 0.12, 0.09, 0.07, 0.06, 0.08, 0.14, 0.28, 0.52, 0.78,
    0.92, 0.97, 0.88, 0.95, 1.0, 0.96, 0.84, 0.72, 0.58, 0.46,
    0.38, 0.32, 0.26, 0.22,
  ];
  return curve[h];
}

// ---- time-series generator for a given range ----
// ranges: '1h' (60 x 1min), '24h' (96 x 15min), '7d' (168 x 1h), '30d' (120 x 6h)
export const RANGES: Record<RangeKey, RangeConfig> = {
  "1h": { points: 60, stepMs: 60 * 1000, label: "last hour", tick: "1m" },
  "24h": { points: 96, stepMs: 15 * 60 * 1000, label: "last 24 hours", tick: "15m" },
  "7d": { points: 168, stepMs: 60 * 60 * 1000, label: "last 7 days", tick: "1h" },
  "30d": { points: 120, stepMs: 6 * 60 * 60 * 1000, label: "last 30 days", tick: "6h" },
};

const seriesCache: Partial<Record<RangeKey, SeriesPoint[]>> = {};

export function buildSeries(range: RangeKey): SeriesPoint[] {
  const cached = seriesCache[range];
  if (cached) return cached;
  const cfg = RANGES[range];
  const now = Date.now();
  const pts: SeriesPoint[] = [];
  let drift = 0;
  for (let i = cfg.points - 1; i >= 0; i--) {
    const t = now - i * cfg.stepMs;
    const d = new Date(t);
    const hourFrac = d.getHours() + d.getMinutes() / 60;
    const load = loadAt(hourFrac) * (0.85 + 0.3 * R());
    drift += gauss(0, 0.04);
    const reqScale = range === "1h" ? 5 : range === "24h" ? 11 : range === "7d" ? 34 : 180;
    const requests = Math.max(0, Math.round(load * reqScale + gauss(0, reqScale * 0.18)));
    const inPer = gauss(2400, 700);
    const outPer = gauss(720, 220);
    const tokensIn = Math.max(0, Math.round(requests * inPer));
    const tokensOut = Math.max(0, Math.round(requests * outPer));
    const tps = Math.max(6, gauss(44 + drift * 6, 7) - load * 5);
    const ttft = Math.max(70, gauss(260 + load * 140, 60));
    const vram = Math.min(98, Math.max(28, 52 + load * 38 + gauss(0, 4)));
    const errRate = Math.max(0, gauss(0.9 + load * 0.7, 0.5));
    const cost = ((tokensIn + tokensOut) / 1e6) * 0.42; // $/M tokens-equiv (electricity+amort)
    const ctxUse = Math.min(0.99, Math.max(0.08, gauss(0.34 + load * 0.18, 0.08)));
    const toolCalls = Math.round(requests * gauss(1.6, 0.5));
    pts.push({ t, requests, tokensIn, tokensOut, tps, ttft, vram, errRate, cost, ctxUse, toolCalls });
  }
  seriesCache[range] = pts;
  return pts;
}

type NumericSeriesKey = {
  [K in keyof SeriesPoint]: SeriesPoint[K] extends number ? K : never;
}[keyof SeriesPoint];

export function sum(pts: SeriesPoint[], k: NumericSeriesKey): number {
  return pts.reduce((a, p) => a + p[k], 0);
}
export function avg(pts: SeriesPoint[], k: NumericSeriesKey): number {
  return pts.length ? sum(pts, k) / pts.length : 0;
}

// KPI summary for a range, with delta vs the previous equal window (synthesized)
export function summary(range: RangeKey): Summary {
  const pts = buildSeries(range);
  const tokensIn = sum(pts, "tokensIn");
  const tokensOut = sum(pts, "tokensOut");
  const requests = sum(pts, "requests");
  const tps = avg(pts, "tps");
  const ttft = avg(pts, "ttft");
  const vram = avg(pts, "vram");
  const errRate = avg(pts, "errRate");
  const cost = sum(pts, "cost");
  const ctxUse = avg(pts, "ctxUse");
  const toolCalls = sum(pts, "toolCalls");
  // deterministic-ish deltas
  const dl = (seed: number): number => gauss(0, 1) * 0 + (rng(seed)() - 0.45) * 0.3;
  return {
    tokensIn, tokensOut, requests, tps, ttft, vram, errRate, cost, ctxUse, toolCalls,
    tokensTotal: tokensIn + tokensOut,
    deltas: {
      tokensTotal: dl(1) + 0.12, requests: dl(2) + 0.08, tps: dl(3) + 0.03,
      ttft: dl(4) - 0.06, vram: dl(5) + 0.02, errRate: dl(6) - 0.18,
      cost: dl(7) + 0.09, ctxUse: dl(8) + 0.04, toolCalls: dl(9) + 0.15,
    },
  };
}

// per-model rollup for a range
export function modelStats(range: RangeKey): ModelStat[] {
  const s = summary(range);
  return MODELS.map((m, idx) => {
    const reqs = Math.round(s.requests * m.share * (0.9 + 0.2 * R()));
    const tIn = Math.round(s.tokensIn * m.share);
    const tOut = Math.round(s.tokensOut * m.share);
    const tps = Math.max(6, gauss(m.baseTps, m.baseTps * 0.08));
    const ttft = Math.max(60, gauss(m.baseTtft, m.baseTtft * 0.12));
    const err = Math.max(0, gauss(0.6 + idx * 0.25, 0.3));
    const p50 = tps;
    const p95 = tps * 0.78;
    const p99 = tps * 0.62;
    // mini sparkline (16 pts) of tps for the model
    const spark = Array.from({ length: 16 }, () => Math.max(4, gauss(m.baseTps, m.baseTps * 0.1)));
    return {
      ...m, requests: reqs, tokensIn: tIn, tokensOut: tOut, tps, ttft,
      errRate: err, cost: ((tIn + tOut) / 1e6) * 0.42, p50, p95, p99,
      ctxAvg: Math.min(0.98, gauss(0.3 + idx * 0.06, 0.06)), spark,
      loaded: idx < 3, vram: m.sizeGB,
    };
  });
}

// tool usage rollup
export function toolStats(range: RangeKey): ToolStat[] {
  const s = summary(range);
  const weights = [0.27, 0.19, 0.07, 0.16, 0.05, 0.06, 0.05, 0.04, 0.08, 0.03];
  return TOOLS.map((tl, i) => {
    const calls = Math.round(s.toolCalls * weights[i] * (0.9 + 0.2 * R()));
    const success = Math.min(1, tl.base - R() * 0.02);
    const latency = Math.round(gauss(i < 2 ? 18 : i % 2 ? 340 : 120, 40));
    const spark = Array.from({ length: 14 }, () => Math.max(0, gauss(calls / 14, calls / 40)));
    return { name: tl.id, calls, success, errors: Math.round(calls * (1 - success)), latency, spark };
  }).sort((a, b) => b.calls - a.calls);
}

// recent jobs / request log
let _jobSeq = 48213;
export function makeJob(tOffsetMs: number): Job {
  const m = ((): ModelDef => {
    const r = R();
    let acc = 0;
    for (const mm of MODELS) {
      acc += mm.share;
      if (r <= acc) return mm;
    }
    return MODELS[0];
  })();
  const type = pick(JOB_TYPES);
  const tIn = randi(180, 9200);
  const tOut = type === "embedding" ? 0 : randi(40, 2400);
  const tps = Math.max(6, gauss(m.baseTps, m.baseTps * 0.1));
  const ttft = Math.max(60, Math.round(gauss(m.baseTtft, m.baseTtft * 0.14)));
  const dur = Math.round(ttft + (tOut / tps) * 1000);
  const roll = R();
  const status: JobStatus = roll > 0.965 ? "error" : roll > 0.94 ? "timeout" : "ok";
  const toolsUsed = type === "agent" || type === "tool-call" ? randi(1, 6) : type === "chat" ? randi(0, 2) : 0;
  const ctx = Math.min(0.99, (tIn + tOut) / m.ctxMax + R() * 0.05);
  _jobSeq++;
  return {
    id: "job_" + _jobSeq.toString(36),
    t: Date.now() - tOffsetMs,
    model: m.id, modelName: m.name + " " + m.params, color: m.color,
    type, tokensIn: tIn, tokensOut: tOut, tps: +tps.toFixed(1), ttft,
    duration: dur, status, tools: toolsUsed,
    cost: ((tIn + tOut) / 1e6) * 0.42, ctx,
    endpoint: pick(["/v1/chat/completions", "/v1/completions", "/v1/embeddings", "/api/generate"]),
    client: pick(["claude-code", "cursor", "aider", "continue.dev", "zed", "curl", "openwebui"]),
  };
}

export function recentJobs(n: number): Job[] {
  const out: Job[] = [];
  let off = 1500;
  for (let i = 0; i < n; i++) {
    out.push(makeJob(off));
    off += randi(800, 9000);
  }
  return out;
}

// config / change history
export const CHANGES: Change[] = [
  { t: Date.now() - 1000 * 60 * 42, who: "m.okafor", field: "default_model", from: "llama33-70b", to: "qwen25-coder-32b", kind: "config" },
  { t: Date.now() - 1000 * 60 * 60 * 5, who: "system", field: "context_length", from: "16384", to: "32768", kind: "config", model: "qwen25-coder-32b" },
  { t: Date.now() - 1000 * 60 * 60 * 9, who: "r.delgado", field: "quantization", from: "Q4_K_M", to: "Q5_K_M", kind: "model", model: "qwen25-coder-32b" },
  { t: Date.now() - 1000 * 60 * 60 * 26, who: "m.okafor", field: "gpu_layers", from: "33", to: "all", kind: "config", model: "llama33-70b" },
  { t: Date.now() - 1000 * 60 * 60 * 31, who: "system", field: "model_loaded", from: "—", to: "deepseek-r1-14b", kind: "deploy" },
  { t: Date.now() - 1000 * 60 * 60 * 49, who: "r.delgado", field: "max_concurrent", from: "2", to: "4", kind: "config" },
  { t: Date.now() - 1000 * 60 * 60 * 73, who: "a.singh", field: "flash_attention", from: "off", to: "on", kind: "config" },
  { t: Date.now() - 1000 * 60 * 60 * 98, who: "m.okafor", field: "model_unloaded", from: "gemma2-9b", to: "—", kind: "deploy" },
];

// activity heatmap: 7 days x 24 hours, value = request volume
export function heatmap(): HeatGrid {
  const grid: HeatGrid = [];
  for (let d = 0; d < 7; d++) {
    const row: number[] = [];
    const weekend = d >= 5;
    for (let h = 0; h < 24; h++) {
      const v = loadAt(h) * (weekend ? 0.4 : 1) * (0.8 + 0.4 * R());
      row.push(+v.toFixed(3));
    }
    grid.push(row);
  }
  return grid;
}

// latency distribution histogram (ttft buckets, ms)
export function ttftHistogram(_range?: RangeKey): TtftBin[] {
  const buckets = [0, 100, 150, 200, 250, 300, 400, 500, 700, 1000, 1500];
  const counts = buckets.map((b, i) => {
    const center = 280;
    const sd = 180;
    const x = (b + (buckets[i + 1] || 2000)) / 2;
    return Math.max(0, Math.round(1000 * Math.exp(-Math.pow(x - center, 2) / (2 * sd * sd)) + R() * 30));
  });
  return buckets.map((b, i) => ({ lo: b, hi: buckets[i + 1] ?? null, count: counts[i] }));
}

// ---- live tick: produce a single fresh data point ----
export function liveTick(prev?: LivePoint | null): LivePoint {
  const d = new Date();
  const load = loadAt(d.getHours() + d.getMinutes() / 60);
  const base: { tps: number; vram: number; ttft: number; requests: number } =
    prev || { tps: 44, vram: 64, ttft: 240, requests: 1 };
  const tps = Math.max(8, base.tps + gauss(0, 3));
  return {
    t: Date.now(),
    requests: Math.max(0, Math.round(gauss(1.1 + load, 0.7))),
    tps,
    ttft: Math.max(70, base.ttft + gauss(0, 22)),
    tokensOut: Math.round(Math.max(0, gauss(620, 180))),
    tokensIn: Math.round(Math.max(0, gauss(2100, 600))),
    vram: Math.min(98, Math.max(40, base.vram + gauss(0, 2.2))),
    errRate: Math.max(0, gauss(0.8 + load * 0.6, 0.4)),
  };
}

export function fmtTime(t: number, range: RangeKey): string {
  const d = new Date(t);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  if (range === "7d" || range === "30d") {
    return ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][(d.getDay() + 6) % 7] + " " + hh + ":00";
  }
  return hh + ":" + mm;
}

// ---- default bundle matching prototype's window.OBS API ----
const OBS = {
  MODELS,
  TOOLS,
  RANGES,
  buildSeries,
  summary,
  modelStats,
  toolStats,
  recentJobs,
  makeJob,
  CHANGES,
  heatmap,
  ttftHistogram,
  liveTick,
  fmtTime,
  rand,
  randi,
  pick,
  gauss,
};

export default OBS;
