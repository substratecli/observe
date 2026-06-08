import { describe, it, expect } from 'vitest';
import {
  serializeLabels,
  rangeToWindow,
  metricsQuery,
  summaryQuery,
  HISTOGRAM_METRICS,
} from '../promql-builder';

describe('promql-builder', () => {
  it('serializes label filters to k=v,k2=v2', () => {
    expect(serializeLabels({ model: 'qwen', end_user: 'mo' })).toBe('model=qwen,end_user=mo');
    expect(serializeLabels()).toBe('');
    expect(serializeLabels({ model: '' })).toBe('');
  });

  it('computes a range window ending at now with the right span', () => {
    const now = 1_700_000_000_000; // fixed ms
    const w = rangeToWindow('1h', now);
    expect(w.end).toBe(now / 1000);
    expect(w.end - w.start).toBe(3600);
    expect(w.step).toBe(60);
  });

  it('scales window span per range key', () => {
    const now = 1_700_000_000_000;
    expect(rangeToWindow('24h', now).end - rangeToWindow('24h', now).start).toBe(86400);
    expect(rangeToWindow('7d', now).end - rangeToWindow('7d', now).start).toBe(604800);
    expect(rangeToWindow('30d', now).end - rangeToWindow('30d', now).start).toBe(2592000);
  });

  it('builds a metrics query string with metric/start/end/step/labels', () => {
    const w = rangeToWindow('1h', 1_700_000_000_000);
    const q = new URLSearchParams(metricsQuery('total_tokens', w, { model: 'qwen' }));
    expect(q.get('metric')).toBe('total_tokens');
    expect(q.get('start')).toBe(String(w.start));
    expect(q.get('end')).toBe(String(w.end));
    expect(q.get('step')).toBe(String(w.step));
    expect(q.get('labels')).toBe('model=qwen');
  });

  it('summary query carries only start/end', () => {
    const w = rangeToWindow('24h', 1_700_000_000_000);
    const q = new URLSearchParams(summaryQuery(w));
    expect(q.get('start')).toBe(String(w.start));
    expect(q.get('end')).toBe(String(w.end));
    expect(q.get('metric')).toBeNull();
  });

  it('marks histogram-kind metrics', () => {
    expect(HISTOGRAM_METRICS.has('ttft')).toBe(true);
    expect(HISTOGRAM_METRICS.has('total_requests')).toBe(false);
  });
});
