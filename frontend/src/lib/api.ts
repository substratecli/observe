/* ============================================================
   Substrate Observe — typed fetch wrappers for the Go backend.
   All real-data screens go through here. Response shapes mirror the Go
   handlers in backend/api/*.go. Errors surface as ApiError so callers can
   fall back to mock data (placeholder widgets) cleanly.
   ============================================================ */
import type { RangeKey } from './mockData';
import type { Connections } from './connections';
import {
  rangeToWindow,
  metricsQuery,
  instantQuery,
  histogramQuery,
  summaryQuery,
  heatmapQuery,
  type MetricName,
  type LabelFilters,
} from './promql-builder';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Base path for the backend API. Vite proxies /api/* to the Go server in dev. */
const BASE = '/api';

async function getJSON<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    signal,
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    let msg = `request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) msg = body.error;
    } catch {
      /* non-JSON error body — keep default message */
    }
    throw new ApiError(msg, res.status);
  }
  return (await res.json()) as T;
}

// ---- Prometheus passthrough response shapes -------------------------------

export interface PromMatrixSeries {
  metric: Record<string, string>;
  values: [number, string][];
}
export interface PromVectorSeries {
  metric: Record<string, string>;
  value: [number, string];
}
export interface PromResponse<R> {
  status: 'success' | 'error';
  data: { resultType: string; result: R[] };
  error?: string;
}

// ---- Backend rollup response shapes ---------------------------------------

export interface Summary {
  tokensIn: number;
  tokensOut: number;
  tokensTotal: number;
  requests: number;
  tps: number; // decode tokens/sec (output ÷ (latency − ttft)) over the window
  errRate: number; // fraction 0..1
  ttft: number; // mean seconds
  spend: number; // USD
  toolCalls?: number; // only present when backed by PostgreSQL
}

export interface HistogramBucket {
  lo: number;
  hi: number | null; // null = +Inf bucket
  count: number;
}

// ---- Decode-rate time series (GET /tps) -----------------------------------

export interface TpsPoint {
  t: number; // unix milliseconds
  tps: number; // decode tokens/sec at this bucket
}

export interface TpsSeries {
  avg: number; // windowed decode rate (same definition as Summary.tps)
  series: TpsPoint[];
}

// ---- Overview KPI trends (GET /overview/trends) ---------------------------

export interface OverviewTrendPoint {
  t: number; // unix milliseconds
  tokensTotal: number;
  requests: number;
  tps: number;
  ttft: number; // ms
  errRate: number; // fraction 0..1
  toolCalls: number;
  spend: number; // USD
}

export interface OverviewDeltas {
  tokensTotal: number; // signed fraction vs previous equal window
  requests: number;
  tps: number;
  ttft: number;
  errRate: number;
  toolCalls: number;
  spend: number;
}

export interface OverviewTrends {
  series: OverviewTrendPoint[];
  deltas: OverviewDeltas;
}

// ---- Per-model rollup (GET /models/rollup) --------------------------------

export interface ModelRollup {
  model: string;
  requests: number;
  tokensIn: number;
  tokensOut: number;
  tps: number;
  ttft: number; // seconds
  errRate: number; // 0..1
  spend: number;
  loadPercent: number; // % of total token volume (0-100)
}

// ---- Model time-series (GET /models/timeseries) ---------------------------

export interface ModelTimeseriesPoint {
  t: number;        // unix seconds (bucket start)
  requests: number;
  tokensIn: number;
  tokensOut: number;
}

export interface ModelTimeseriesResponse {
  model: string;
  step: number;     // bucket size in seconds
  points: ModelTimeseriesPoint[];
}

// ---- Cost summary (GET /costs/summary) ------------------------------------

export interface CostModelRow {
  model: string;
  spend: number;
  requests: number;
  tokensIn: number;
  tokensOut: number;
}

export interface CostTimePoint {
  t: number;        // unix seconds
  spend: number;
}

export interface CostSummary {
  totalSpend: number;
  totalReqs: number;
  tokensIn: number;
  tokensOut: number;
  models: CostModelRow[];
  timeSeries: CostTimePoint[];
}

// ---- Request log rows (GET /requests) -------------------------------------

export interface RequestRow {
  id: string;
  ts: number; // unix seconds
  client: string;
  model: string;
  type: string;
  tokensIn: number;
  tokensOut: number;
  tps: number;
  ttft: number; // ms
  tools: number;
  status: 'ok' | 'error' | 'timeout';
  spend: number;
  durationMs: number;
}

export interface RequestPage {
  requests: RequestRow[];
  total: number;
}

// ---- Session history (GET /sessions, GET /sessions/{id}/jobs) -------------

export interface SessionSummary {
  session_id: string;
  first_ts: string;   // ISO timestamp
  last_ts: string;    // ISO timestamp
  client: string;
  job_count: number;
  tokens_in: number;
  tokens_out: number;
  total_spend: number;
  duration_ms: number;
  active_ms: number;  // SUM(duration_ms) — total compute time
  avg_tps: number;    // tokens_out / (active_ms / 1000)
  error_count: number;
  timeout_count: number;
  tool_calls: number;
  models: string[];
}

export interface SessionListResponse {
  sessions: SessionSummary[];
  total: number;
}

export interface SessionJob {
  id: string;
  turn: number;       // 1-indexed turn within the session
  ts: number;         // unix seconds
  client: string;
  model: string;
  type: string;
  tokensIn: number;
  tokensOut: number;
  ttft: number;       // ms
  tools: number;
  status: 'ok' | 'error' | 'timeout';
  spend: number;
  durationMs: number;
  sessionId: string;
  promptMessages: unknown[] | null;
  responseText: string;
}

export interface SessionJobsResponse {
  session_id: string;
  jobs: SessionJob[];
}

// ---- Turn grouping ----------------------------------------------------------

export interface TurnDetail {
  turn_number: number;         // 1-indexed ordinal within the session
  turn_group_key: string;
  turn_status: string;         // terminal outcome of the last event: ok | error | timeout
  user_message_preview: string;
  total_tokens_in: number;
  total_tokens_out: number;
  total_spend: number;
  avg_ttft_ms: number;
  max_duration_ms: number;
  event_count: number;         // number of system response events in this turn
  started_at: string;          // ISO8601
  ended_at: string;            // ISO8601
}

export interface TurnsResponse {
  session_id: string;
  turns: TurnDetail[];
  total_turns: number;
}

export interface EventSummary {
  id: string;
  tool_name: string;
  started_at: string;      // ISO8601 timestamp — for computing waterfall X offsets
  duration_ms: number;
  ttft_ms: number;     // time to first token for this request event
  tokens_in: number;
  tokens_out: number;
  status: string;
  response_text: string;   // full system response text for this event (empty string if not captured)
}

export interface TurnEventsResponse {
  turn_group_key: string;
  events: EventSummary[];
}

// ---- Tool usage analytics (Phase 5) ---------------------------------------

export interface ToolAnalyticsEntry {
  name: string;
  call_count: number;
  total_tokens_used: number;
  errors: number;
  success_rate: number;
  trend?: number[];
}

export interface ToolTotals {
  call_count: number;
  total_tokens_used: number;
  error_rate: number;
}

export interface ToolAnalyticsResponse {
  from: string;
  to: string;
  data_source: 'captured' | 'estimated' | 'unavailable';
  tools: ToolAnalyticsEntry[];
  totals: ToolTotals;
}


// ---- API surface ----------------------------------------------------------

export const api = {
  /** Range query → Prometheus matrix passthrough. */
  metrics(
    metric: MetricName,
    range: RangeKey,
    labels?: LabelFilters,
    opts?: { raw?: boolean; agg?: 'sum'; nowMs?: number; signal?: AbortSignal },
  ): Promise<PromResponse<PromMatrixSeries>> {
    const win = rangeToWindow(range, opts?.nowMs);
    return getJSON(`/metrics?${metricsQuery(metric, win, labels, opts?.raw, opts?.agg)}`, opts?.signal);
  },

  /** Instant query → Prometheus vector passthrough. */
  instant(
    metric: MetricName,
    labels?: LabelFilters,
    opts?: { step?: number; timeSec?: number; signal?: AbortSignal },
  ): Promise<PromResponse<PromVectorSeries>> {
    return getJSON(
      `/metrics/instant?${instantQuery(metric, opts?.step, labels, opts?.timeSec)}`,
      opts?.signal,
    );
  },

  /** KPI rollups (tokens, requests, error rate, ttft, spend) for the window. */
  summary(range: RangeKey, opts?: { nowMs?: number; signal?: AbortSignal }): Promise<Summary> {
    const win = rangeToWindow(range, opts?.nowMs);
    return getJSON(`/summary?${summaryQuery(win)}`, opts?.signal);
  },

  /** KPI rollups over a short trailing window of `seconds` (live polling). */
  summaryWindow(
    seconds: number,
    opts?: { nowMs?: number; signal?: AbortSignal; source?: 'prometheus' | 'postgres' },
  ): Promise<Summary> {
    const end = Math.floor((opts?.nowMs ?? Date.now()) / 1000);
    const win = { start: end - seconds, end, step: 15 };
    const src = opts?.source ? `&source=${opts.source}` : '';
    return getJSON(`/summary?${summaryQuery(win)}${src}`, opts?.signal);
  },

  /**
   * Decode tokens/sec time series + windowed average. Both are computed by the
   * backend with the SAME definition (output ÷ (latency − ttft)) so the Overview
   * headline number and chart never disagree.
   */
  tps(range: RangeKey, opts?: { nowMs?: number; signal?: AbortSignal }): Promise<TpsSeries> {
    const win = rangeToWindow(range, opts?.nowMs);
    return getJSON(`/tps?start=${win.start}&end=${win.end}&step=${win.step}`, opts?.signal);
  },

  /** Per-bucket KPI sparkline series + window-over-window deltas for Overview. */
  overviewTrends(range: RangeKey, opts?: { nowMs?: number; signal?: AbortSignal }): Promise<OverviewTrends> {
    const win = rangeToWindow(range, opts?.nowMs);
    return getJSON(`/overview/trends?start=${win.start}&end=${win.end}&step=${win.step}`, opts?.signal);
  },

  /** Distinct `model` label values for filter dropdowns. */
  async models(signal?: AbortSignal): Promise<string[]> {
    const { models } = await getJSON<{ models: string[] }>(`/models`, signal);
    return models;
  },

  /** Per-model rollups (requests, tokens, tps, ttft, error rate, spend) for the window. */
  async modelsRollup(
    range: RangeKey,
    opts?: { nowMs?: number; signal?: AbortSignal },
  ): Promise<ModelRollup[]> {
    const win = rangeToWindow(range, opts?.nowMs);
    const { models } = await getJSON<{ models: ModelRollup[] }>(
      `/models/rollup?start=${win.start}&end=${win.end}`,
      opts?.signal,
    );
    return models;
  },

  /** Bucketed time-series request and token data for a specific model (or all models if empty). */
  async modelsTimeseries(
    model: string,
    range: RangeKey,
    opts?: { nowMs?: number; signal?: AbortSignal },
  ): Promise<ModelTimeseriesResponse> {
    const win = rangeToWindow(range, opts?.nowMs);
    const sp = new URLSearchParams({ start: String(win.start), end: String(win.end) });
    if (model) sp.set('model', model);
    return getJSON<ModelTimeseriesResponse>(`/models/timeseries?${sp.toString()}`, opts?.signal);
  },

  /** Aggregated cost data (totals, per-model, time-series) over the window. */
  async costsSummary(
    range: RangeKey,
    opts?: { nowMs?: number; signal?: AbortSignal },
  ): Promise<CostSummary> {
    const win = rangeToWindow(range, opts?.nowMs);
    return getJSON<CostSummary>(`/costs/summary?start=${win.start}&end=${win.end}`, opts?.signal);
  },

  /** Consumption data with energy/power-cost calculations (GET /api/costs/consumption). */
  async costsConsumption(
    range: RangeKey,
    opts?: { nowMs?: number; signal?: AbortSignal },
  ): Promise<ConsumptionResponse> {
    const win = rangeToWindow(range, opts?.nowMs);
    return getJSON<ConsumptionResponse>(`/costs/consumption?start=${win.start}&end=${win.end}`, opts?.signal);
  },

  /** GPU/accelerator hardware catalog (GET /api/hardware/catalog).
   *  Backend returns a raw JSON array — NOT wrapped in {devices:[...]}. */
  async hardwareCatalog(signal?: AbortSignal): Promise<HardwareCatalogEntry[]> {
    return getJSON<HardwareCatalogEntry[]>(`/hardware/catalog`, signal);
  },

  /** FX rates from cache (GET /api/fx/rates/list?from=USD).
   *  Returns all available rates for the given base currency. */
  async fxRates(baseCurrency = 'USD', signal?: AbortSignal): Promise<FxRatesResponse> {
    return getJSON<FxRatesResponse>(`/fx/rates/list?from=${encodeURIComponent(baseCurrency)}`, signal);
  },

  /** Single FX rate pair (GET /api/fx/rates?from=USD&to=AUD). */
  async fxRate(from: string, to: string, signal?: AbortSignal): Promise<number> {
    const r = await getJSON<{ rates: Record<string, number> }>(
      `/fx/rates?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      signal,
    );
    return r.rates[to] ?? 1;
  },

  /** Reference model pricing (GET /api/pricing/models). */
  async modelPricing(metric?: 'input' | 'output', modelFilter?: string, signal?: AbortSignal): Promise<ModelPricingEntry[]> {
    const sp = new URLSearchParams();
    if (metric) sp.set('metric', metric);
    if (modelFilter) sp.set('model_filter', modelFilter);
    const qs = sp.toString();
    const { models } = await getJSON<{ models: ModelPricingEntry[] }>(`/pricing/models${qs ? '?' + qs : ''}`, signal);
    return models;
  },

  /** Paginated request log rows (LiteLLM spend-logs backed). */
  requests(params: {
    limit?: number;
    offset?: number;
    status?: string;
    model?: string;
    q?: string;
    range?: RangeKey;
    nowMs?: number;
    signal?: AbortSignal;
  }): Promise<RequestPage> {
    const sp = new URLSearchParams();
    if (params.limit !== undefined) sp.set('limit', String(params.limit));
    if (params.offset !== undefined) sp.set('offset', String(params.offset));
    if (params.status) sp.set('status', params.status);
    if (params.model) sp.set('model', params.model);
    if (params.q) sp.set('q', params.q);
    if (params.range) {
      const win = rangeToWindow(params.range, params.nowMs);
      sp.set('start', String(win.start));
      sp.set('end', String(win.end));
    }
    return getJSON<RequestPage>(`/requests?${sp.toString()}`, params.signal);
  },

  /** Dependency health (Prometheus reachability, LiteLLM presence, DB). */
  connections(signal?: AbortSignal): Promise<Connections> {
    return getJSON(`/health/connections`, signal);
  },

  /** Histogram distribution (ttft / latency) over the window. */
  histogram(
    metric: MetricName,
    range: RangeKey,
    labels?: LabelFilters,
    opts?: { nowMs?: number; signal?: AbortSignal },
  ): Promise<HistogramBucket[]> {
    const win = rangeToWindow(range, opts?.nowMs);
    return getJSON(`/histogram?${histogramQuery(metric, win, labels)}`, opts?.signal);
  },

  // ---- Tool usage analytics (Phase 5) ---------------------------------------

  /** Fetch tool usage analytics for a time window. Falls back to mock if DB unavailable. */
  tools(range: RangeKey, opts?: { nowMs?: number; signal?: AbortSignal }): Promise<ToolAnalyticsResponse> {
   const win = rangeToWindow(range, opts?.nowMs);
   return getJSON<ToolAnalyticsResponse>(`/tools?from=${new Date(win.start * 1000).toISOString()}&to=${new Date(win.end * 1000).toISOString()}`, opts?.signal);
  },

  // ---- Session history ------------------------------------------------------

  /** Paginated session list with KPI rollups per session. */
  sessions(params: {
    limit?: number;
    offset?: number;
    client?: string;
    model?: string;
    q?: string;
    range?: RangeKey;
    nowMs?: number;
    signal?: AbortSignal;
  }): Promise<SessionListResponse> {
    const sp = new URLSearchParams();
    if (params.limit !== undefined) sp.set('limit', String(params.limit));
    if (params.offset !== undefined) sp.set('offset', String(params.offset));
    if (params.client) sp.set('client', params.client);
    if (params.model) sp.set('model', params.model);
    if (params.q) sp.set('q', params.q);
    if (params.range) {
      const win = rangeToWindow(params.range, params.nowMs);
      sp.set('start', String(win.start));
      sp.set('end', String(win.end));
    }
    return getJSON<SessionListResponse>(`/sessions?${sp.toString()}`, params.signal);
  },

  /** All jobs for one session, ordered by ts ASC. */
  sessionJobs(sessionId: string, signal?: AbortSignal): Promise<SessionJobsResponse> {
    return getJSON<SessionJobsResponse>(`/sessions/${encodeURIComponent(sessionId)}/jobs`, signal);
  },

  /** Grouped turns for a session (turn_group_key column). */
  async turns(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<TurnsResponse> {
    return getJSON<TurnsResponse>(`/sessions/${encodeURIComponent(sessionId)}/turns`, signal);
  },

  /** Individual events within a single turn group. */
  async turnEvents(
    sessionId: string,
    groupKey: string,
    signal?: AbortSignal,
  ): Promise<TurnEventsResponse> {
    return getJSON<TurnEventsResponse>(`/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(groupKey)}`, signal);
  },

  // ---- Config persistence ---------------------------------------------------

  /** Load all dashboard config key/value pairs from PostgreSQL. */
  async getConfig(signal?: AbortSignal): Promise<Record<string, string>> {
    const body = await getJSON<{ [key: string]: string }>(`/config`, signal);
    return body;
  },

  /** Upsert one or more config keys into PostgreSQL. Returns full updated config. */
  async setConfig(pairs: Record<string, string>, signal?: AbortSignal): Promise<Record<string, string>> {
    const res = await fetch(`${BASE}/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(pairs),
      signal,
    });
    if (!res.ok) {
      let msg = `failed to save config (${res.status})`;
      try {
        const body = (await res.json()) as { error?: string };
        if (body?.error) msg = body.error;
      } catch { /* non-JSON error body */ }
      throw new ApiError(msg, res.status);
    }
    return (await res.json()) as Record<string, string>;
  },

  /** 7×24 request-volume grid (day-of-week × hour, UTC). */
  async heatmap(
    range: RangeKey,
    opts?: { step?: number; nowMs?: number; signal?: AbortSignal },
  ): Promise<number[][]> {
    const win = rangeToWindow(range, opts?.nowMs);
    const { grid } = await getJSON<{ grid: number[][] }>(
      `/heatmap?${heatmapQuery(win, opts?.step)}`,
      opts?.signal,
    );
    return grid;
  },
};

/** Flatten a Prometheus matrix into [t(ms), value][] points for one series. */
export function matrixToPoints(series: PromMatrixSeries | undefined): [number, number][] {
  if (!series) return [];
  return series.values.map(([t, v]) => {
    const n = Number(v);
    return [t * 1000, Number.isFinite(n) ? n : 0];
  });
}

// ---- Consumption / Costs endpoint types (GET /api/costs/consumption) ---------

export interface ConsumptionTimePoint {
  t: number;        // Unix ms
  power_usd: number;
  energy_kwh: number;
}

export interface ConsumptionModelAllocation {
  model: string;
  tokens_in: number;
  tokens_out: number;
  power_cost_usd: number;
  energy_kwh: number;
  reference_cost_usd?: number;    // equivalent hosted cost from reference model pricing (Phase E)
  avoided_spend_usd?: number;      // savings vs hosted API (Phase E)
  avoided_spend_pct?: number;      // percentage saved (Phase E)
  reference_model?: string;        // reference model name for this allocation (Phase E)
}

export interface ConsumptionResponse {
  consumption_power_usd: number;
  energy_kwh: number;
  blended_cost_per_m: number;
  projected_monthly_usd: number;
  local_power_cost_usd: number;
  equivalent_hosted_usd: number;
  avoided_spend_usd: number;
  avoided_spend_percent: number;
  method: string;                   // "mergedIntervals" | "sumDurations" | "tokenBased"
  models?: ConsumptionModelAllocation[];
  time_series?: ConsumptionTimePoint[];
}

// ---- Hardware Catalog types (GET /api/hardware/catalog) ----------------------

export interface HardwareCatalogEntry {
  id: string;
  vendor: string;
  name: string;
  tdpW: number;           // matches JSON key from gpu-catalog.json
  typicalLoadW: number;
  vendorClass: string;
  source?: string;
}

// ---- FX Rate types (GET /api/fx/rates) --------------------------------------

export interface FxRatesResponse {
  base: string;
  rates: Record<string, number>;
  timestamp: string;               // ISO timestamp (backend field name)
  last_fetched?: string;           // alias used in some responses
}

// ---- Model Pricing types (GET /api/pricing/models) --------------------------

export interface ModelPricingEntry {
  model_name: string;              // OpenRouter full ID e.g. "openai/gpt-4o"
  display_name?: string;           // Human-readable name from OpenRouter
  provider?: string;               // Extracted provider prefix e.g. "openai", "anthropic"
  input_cost_per_token?: number;
  output_cost_per_token?: number;
  max_prompt_tokens?: number;
  max_completion_tokens?: number;
}

