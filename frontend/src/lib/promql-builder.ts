/* ============================================================
   Substrate Observe — request builder for the Go thin-proxy.
   The frontend NEVER talks to Prometheus directly; it calls the Go
   backend with FRIENDLY metric names + simple label filters, and the
   backend performs the LiteLLM PromQL translation. This module owns the
   friendly-metric catalogue, label-filter serialisation, and the
   range → {start,end,step} window math used by every screen query.
   ============================================================ */
import type { RangeKey } from './mockData';

/** Friendly metric names understood by the Go backend metricMap. */
export type MetricName =
  | 'total_requests'
  | 'failed_requests'
  | 'total_tokens'
  | 'input_tokens'
  | 'output_tokens'
  | 'total_latency'
  | 'api_latency'
  | 'ttft'
  | 'spend';

/** Histogram-kind metrics (the only valid targets for /api/histogram). */
export const HISTOGRAM_METRICS: ReadonlySet<MetricName> = new Set([
  'total_latency',
  'api_latency',
  'ttft',
]);

/** Label filters serialise to the backend's "k=v,k2=v2" form. */
export type LabelFilters = Record<string, string>;

export function serializeLabels(labels?: LabelFilters): string {
  if (!labels) return '';
  return Object.entries(labels)
    .filter(([k, v]) => k && v !== '')
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
}

export interface RangeWindow {
  /** Unix seconds (inclusive start). */
  start: number;
  /** Unix seconds (inclusive end, defaults to now). */
  end: number;
  /** Resolution in seconds. */
  step: number;
}

const RANGE_SECONDS: Record<RangeKey, number> = {
  '1h': 60 * 60,
  '24h': 24 * 60 * 60,
  '7d': 7 * 24 * 60 * 60,
  '30d': 30 * 24 * 60 * 60,
};

// Step chosen to keep each range to a sensible point count (60–288 points).
const RANGE_STEP: Record<RangeKey, number> = {
  '1h': 60,
  '24h': 300,
  '7d': 3600,
  '30d': 21600,
};

/** Compute the {start,end,step} window for a range, ending at `nowMs` (default Date.now()). */
export function rangeToWindow(range: RangeKey, nowMs: number = Date.now()): RangeWindow {
  const end = Math.floor(nowMs / 1000);
  return { start: end - RANGE_SECONDS[range], end, step: RANGE_STEP[range] };
}

function qs(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') sp.set(k, String(v));
  }
  return sp.toString();
}

/** Build the query string for GET /api/metrics (range query). */
export function metricsQuery(
  metric: MetricName,
  win: RangeWindow,
  labels?: LabelFilters,
  raw?: boolean,
  agg?: 'sum',
): string {
  return qs({
    metric,
    start: win.start,
    end: win.end,
    step: win.step,
    labels: serializeLabels(labels) || undefined,
    raw: raw ? 1 : undefined,
    agg,
  });
}

/** Build the query string for GET /api/metrics/instant. */
export function instantQuery(
  metric: MetricName,
  step?: number,
  labels?: LabelFilters,
  timeSec?: number,
): string {
  return qs({
    metric,
    step,
    labels: serializeLabels(labels) || undefined,
    time: timeSec,
  });
}

/** Build the query string for GET /api/histogram. */
export function histogramQuery(
  metric: MetricName,
  win: RangeWindow,
  labels?: LabelFilters,
): string {
  return qs({
    metric,
    start: win.start,
    end: win.end,
    labels: serializeLabels(labels) || undefined,
  });
}

/** Build the query string for GET /api/summary. */
export function summaryQuery(win: RangeWindow): string {
  return qs({ start: win.start, end: win.end });
}

/** Build the query string for GET /api/heatmap. */
export function heatmapQuery(win: RangeWindow, step = 3600): string {
  return qs({ start: win.start, end: win.end, step });
}
