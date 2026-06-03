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
  tps: number; // output-tokens-per-second over the window
  errRate: number; // fraction 0..1
  ttft: number; // mean seconds
  spend: number; // USD
}

export interface HistogramBucket {
  lo: number;
  hi: number | null; // null = +Inf bucket
  count: number;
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
    opts?: { nowMs?: number; signal?: AbortSignal },
  ): Promise<Summary> {
    const end = Math.floor((opts?.nowMs ?? Date.now()) / 1000);
    const win = { start: end - seconds, end, step: 15 };
    return getJSON(`/summary?${summaryQuery(win)}`, opts?.signal);
  },

  /** Distinct `model` label values for filter dropdowns. */
  async models(signal?: AbortSignal): Promise<string[]> {
    const { models } = await getJSON<{ models: string[] }>(`/models`, signal);
    return models;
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
