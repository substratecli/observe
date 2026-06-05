/* ============================================================
   Substrate Observe — Models screen
   Range comes from useApp(); selected-model id is local state.

   Data flow: real models from GET /api/models → model picker chips
   Real time-series via api.metrics(metric, range, { litellm_model })
   Falls back to mock data gracefully when backend unavailable.
   ============================================================ */
import type { CSSProperties } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../app/AppContext';
import { api, type ModelRollup } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { CC, FONT, MODEL_COLORS } from '../lib/tokens';
import { fmtInt, fmtNum } from '../lib/format';
import type { TimePoint } from '../components/charts';

// ---- proper ES module imports (matches other screens) ---
import { Eyebrow, Panel, Table, ModelDot } from '../components';
import { TimeChart, Sparkline, PercentileBar } from '../components/charts';
import DataState from '../components/states/DataState';
import MockBadge from '../components/states/MockBadge';

/* ---- mock data (fallback when backend unavailable) --- */
import { buildSeries, gauss, modelStats, type ModelStat, type RangeKey } from '../lib/mockData';

const td: CSSProperties = {
  padding: '10px 14px',
  borderBottom: `1px solid ${CC.ruleSoft}`,
  color: CC.frostSoft,
};
const tdMono: CSSProperties = {
  padding: '10px 14px',
  borderBottom: `1px solid ${CC.ruleSoft}`,
  color: CC.frost,
  fontFamily: FONT.mono,
  fontSize: 12,
};

/* ---- section heading ( NN Title ) --- */
function SectionHead({ num, title, right }: { num: string; title: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16, margin: '4px 0 2px' }}>
      <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.cyan, letterSpacing: '0.1em', fontWeight: 600 }}>
        {'\u00A7'} {num}
      </span>
      <h2 style={{ fontFamily: FONT.display, fontSize: 18, fontWeight: 600, letterSpacing: '-0.02em', color: CC.frost, margin: 0 }}>
        {title}
      </h2>
      <div style={{ flex: 1, height: 1, background: CC.rule }} />
      {right}
    </div>
  );
}

/* ---- advisory banner shown when the screen falls back to placeholder data ---
   Models only appear once LiteLLM has recorded at least one request (the `model`
   label must exist in Prometheus). Explain that clearly rather than silently
   showing mock data. */
function PlaceholderBanner({ reason }: { reason: 'no-models' | 'backend-error' }) {
  return (
    <div
      role="status"
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 12,
        padding: '12px 16px',
        background: CC.ink2,
        borderLeft: `3px solid ${CC.amber}`,
        border: `1px solid ${CC.ruleSoft}`,
        borderLeftWidth: 3,
        borderLeftColor: CC.amber,
      }}
    >
      <MockBadge title="placeholder data — no live model metrics yet" style={{ marginTop: 2 }} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ fontFamily: FONT.display, fontSize: 13, fontWeight: 600, color: CC.frost }}>
          {reason === 'backend-error'
            ? 'Showing placeholder data — could not reach the backend'
            : 'Showing placeholder data — no model metrics found yet'}
        </span>
        <span style={{ fontFamily: FONT.mono, fontSize: 11.5, lineHeight: 1.5, color: CC.frostSoft }}>
          {reason === 'backend-error' ? (
            <>The dashboard backend or Prometheus is unreachable. Check that the stack is up
            (<code>docker compose ps</code>) and reload.</>
          ) : (
            <>Prometheus has no <code>litellm_*</code> series with a <code>model</code> label yet.
            Send one request through LiteLLM — e.g. via Copilot CLI, or
            {' '}<code>curl http://localhost:4000/v1/chat/completions …</code> — and your models
            appear here automatically within ~5s (one scrape interval).</>
          )}
        </span>
      </div>
    </div>
  );
}

/** Derive model-specific series from global range series + mock stats. */
function modelSeries(range: RangeKey, model: ModelStat): TimePoint[] {
  const base = buildSeries(range);
  return base.map((p) => ({
    t: p.t,
    tps: Math.max(5, model.baseTps + (p.tps - 44) * 0.6 + gauss(0, model.baseTps * 0.04)),
    ttft: Math.max(60, model.baseTtft + (p.ttft - 260) * 0.5),
    tokensIn: Math.round(p.tokensIn * model.share),
    tokensOut: Math.round(p.tokensOut * model.share),
    requests: Math.max(0, Math.round(p.requests * model.share)),
    ctxUse: p.ctxUse,
  }));
}

interface DetailStat { label: string; value: string; unit?: string; }

/* ============================================================
   Model-chip bar  populated from real API data (when available).
   ============================================================ */
function RealModelChips({ names, selId, setSel }: { names: string[]; selId: string; setSel: (id: string) => void }) {
  return (
    <div style={{ display: 'flex', gap: 1, flexWrap: 'wrap', background: CC.rule, border: `1px solid ${CC.rule}` }}>
      {names.map((name, idx) => {
        const active = name === selId;
        return (
          <button key={name} onClick={() => setSel(name)} style={{
            background: active ? CC.ink2 : CC.ink1, border: 'none',
            borderTop: active ? `2px solid ${MODEL_COLORS[idx % MODEL_COLORS.length]}` : '2px solid transparent',
            padding: '13px 18px', cursor: 'pointer', textAlign: 'left',
            flex: '1 1 150px', transition: 'background .12s',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
              <span style={{ width: 9, height: 9, background: MODEL_COLORS[idx % MODEL_COLORS.length] }} />
              <span style={{ fontFamily: FONT.mono, fontSize: 13, color: active ? CC.frost : CC.frostSoft, fontWeight: 600 }}>
                {name}
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );
}

/* ============================================================
   Model-chip bar  populated from mock data (fallback).
   ============================================================ */
function MockModelChips({ stats, selId, setSel }: { stats: ModelStat[]; selId: string; setSel: (id: string) => void }) {
  return (
    <div style={{ display: 'flex', gap: 1, flexWrap: 'wrap', background: CC.rule, border: `1px solid ${CC.rule}` }}>
      {stats.map((m) => {
        const active = m.id === selId;
        return (
          <button key={m.id} onClick={() => setSel(m.id)} style={{
            background: active ? CC.ink2 : CC.ink1, border: 'none',
            borderTop: active ? `2px solid ${m.color}` : '2px solid transparent',
            padding: '13px 18px', cursor: 'pointer', textAlign: 'left',
            flex: '1 1 150px', transition: 'background .12s',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
              <span style={{ width: 9, height: 9, background: m.color }} />
              <span style={{ fontFamily: FONT.mono, fontSize: 13, color: active ? CC.frost : CC.frostSoft, fontWeight: 600 }}>
                {m.name} {m.params}
              </span>
            </div>
            <div style={{ fontFamily: FONT.mono, fontSize: 10.5, color: CC.frostDim }}>
              {m.tps.toFixed(0)} t/s  {m.loaded ? 'resident' : 'evicted'}
            </div>
          </button>
        );
      })}
    </div>
  );
}

/* ============================================================
   Detail stat grid (4-col KPI cards).
   ============================================================ */
function DetailGrid({ isReal, rollup, mockStat, loading }: {
  isReal: boolean; rollup: { requests: number; tokensIn: number; tokensOut: number; tps: number; ttft: number; errRate: number; spend: number } | null;
  mockStat: ModelStat | null; loading: boolean;
}) {
  const rows: DetailStat[] = [];

  if (isReal) {
    if (rollup && !loading) {
      rows.push(
        { label: 'requests', value: fmtInt(rollup.requests) },
        { label: 'throughput', value: rollup.tps.toFixed(1), unit: 't/s' },
        { label: 'ttft p50', value: String(Math.round(rollup.ttft)), unit: 'ms' },
        { label: 'tokens', value: fmtNum(rollup.tokensIn + rollup.tokensOut) },
        { label: 'error rate', value: rollup.errRate.toFixed(2), unit: '%' },
        { label: 'consumption', value: '$' + rollup.spend.toFixed(2) },
      );
    } else if (loading) {
      rows.push(
        { label: 'requests', value: '\u2014' },
        { label: 'throughput', value: '\u2026' },
        { label: 'ttft p50', value: '\u2014' },
        { label: 'tokens', value: 'loading\u2026' },
      );
    }
  } else if (mockStat) {
    rows.push(
      { label: 'requests', value: fmtInt(mockStat.requests) },
      { label: 'throughput', value: mockStat.tps.toFixed(1), unit: 't/s' },
      { label: 'ttft p50', value: String(Math.round(mockStat.ttft)), unit: 'ms' },
      { label: 'tokens', value: fmtNum(mockStat.tokensIn + mockStat.tokensOut) },
      { label: 'error rate', value: mockStat.errRate.toFixed(2), unit: '%' },
      { label: 'avg context', value: (mockStat.ctxAvg * 100).toFixed(0), unit: '%' },
      { label: 'consumption', value: '$' + mockStat.cost.toFixed(2) },
    );
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 1, background: CC.rule, border: `1px solid ${CC.rule}` }}>
      {rows.map((k) => (
        <div key={k.label} style={{ background: CC.ink1, padding: '14px 16px' }}>
          <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 8 }}>{k.label}</Eyebrow>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 5 }}>
            <span style={{ fontFamily: FONT.mono, fontSize: 24, fontWeight: 600, color: CC.frost }}>{k.value}</span>
            {k.unit && (
              <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frostFaint }}>{k.unit}</span>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ============================================================
   Charts panel  Dual TimeChart (req/s + output t/s) + PercentileBar.
   ============================================================ */
function ChartsPanel({ isReal, reqRateSeries, tokRateSeries, mockSeries, range, rollup, mockStat, maxTps, loading }: {
  isReal: boolean; reqRateSeries: TimePoint[]; tokRateSeries: TimePoint[]; mockSeries: TimePoint[]; range: RangeKey;
  rollup: { tps: number; ttft: number } | null; mockStat: ModelStat | null; maxTps: number; loading: boolean;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Dual chart row — requests/sec + output tokens/sec */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
        {loading ? (
          <Panel title="throughput over time">
            <div style={{ padding: 20, color: CC.frostSoft, fontFamily: FONT.mono, fontSize: 13, textAlign: 'center' }}>Loading data\u2026</div>
          </Panel>
        ) : (
          <>
            <Panel title="requests / sec">
              <TimeChart
                data={reqRateSeries.length > 0 ? reqRateSeries.map(p => ({ t: p.t, rate: p.requests })) : mockSeries}
                valueKey="rate" range={range} height={160} color={CC.cyan}
                label="req/s" unit=" /s" fmt={(v) => v.toFixed(0)}
              />
            </Panel>
            <Panel title="output tokens / sec">
              <TimeChart
                data={tokRateSeries.length > 0 ? tokRateSeries : mockSeries}
                valueKey="tps" range={range} height={160} color={CC.green}
                label="t/s" unit=" t/s" fmt={(v) => v.toFixed(0)}
              />
            </Panel>
          </>
        )}
      </div>

      {/* PercentileBar — TTFT */}
      <Panel title="speed percentiles">
        {isReal ? (
          <>
            <Eyebrow style={{ fontSize: 9, marginBottom: 12, color: CC.amber }}>
              p95 / p99 estimated from means (Prometheus exposes averages, not true percentiles)
            </Eyebrow>
            <div style={{ marginBottom: 18, paddingBottom: 18, borderBottom: `1px solid ${CC.rule}` }}>
              <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 12 }}>tokens / second</Eyebrow>
              {rollup ? (
                <PercentileBar p50={rollup.tps} p95={rollup.tps * 0.85} p99={rollup.tps * 0.7} max={maxTps} unit=" t/s" />
              ) : loading ? (
                <div style={{ color: CC.frostSoft, fontFamily: FONT.mono, fontSize: 13 }}>Loading\u2026</div>
              ) : null}
            </div>
            <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 12 }}>time to first token</Eyebrow>
            {rollup ? (
              <PercentileBar p50={rollup.ttft} p95={rollup.ttft * 1.9} p99={rollup.ttft * 3.1} max={rollup.ttft * 3.4} unit=" ms" />
            ) : loading ? (
              <div style={{ color: CC.frostSoft, fontFamily: FONT.mono, fontSize: 13 }}>Loading\u2026</div>
            ) : null}
          </>
        ) : mockStat ? (
          <>
            <div style={{ marginBottom: 18, paddingBottom: 18, borderBottom: `1px solid ${CC.rule}` }}>
              <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 12 }}>tokens / second</Eyebrow>
              <PercentileBar p50={mockStat.p50} p95={mockStat.p95} p99={mockStat.p99} max={maxTps} unit=" t/s" />
            </div>
            <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 12 }}>time to first token</Eyebrow>
            <PercentileBar p50={mockStat.ttft} p95={mockStat.ttft * 1.9} p99={mockStat.ttft * 3.1} max={mockStat.ttft * 3.4} unit=" ms" />
          </>
        ) : null}
      </Panel>
    </div>
  );
}

/* ============================================================
   Compare-all table  real mode (per-model rollups).
   ============================================================ */
function CompareTableReal({ rollups, selId, setSel }: { rollups: ModelRollup[]; selId: string; setSel: (id: string) => void }) {
  // Sort by request volume desc so the busiest models surface first.
  const rows = [...rollups].sort((a, b) => b.requests - a.requests);
  return (
    <Table head={[{ label: 'model' }, { label: 'requests', align: 'right' }, { label: 'tokens', align: 'right' },
      { label: 't/s', align: 'right' }, { label: 'ttft', align: 'right' }, { label: 'err %', align: 'right' }, { label: 'cost', align: 'right' }]}
    >
      {rows.map((r, idx) => (
        <tr key={r.model} className="obs-tr" onClick={() => setSel(r.model)} style={{ cursor: 'pointer', background: r.model === selId ? CC.ink1 : 'transparent' }}>
          <td style={td}>
            <ModelDot color={MODEL_COLORS[idx % MODEL_COLORS.length]} name={r.model} />
          </td>
          <td style={{ ...tdMono, textAlign: 'right' }}>{fmtInt(r.requests)}</td>
          <td style={{ ...tdMono, textAlign: 'right' }}>{fmtNum(r.tokensIn + r.tokensOut)}</td>
          <td style={{ ...tdMono, textAlign: 'right', color: CC.green }}>{r.tps.toFixed(1)}</td>
          <td style={{ ...tdMono, textAlign: 'right' }}>{Math.round(r.ttft * 1000)}</td>
          <td style={{ ...tdMono, textAlign: 'right', color: r.errRate * 100 > 1 ? CC.amber : CC.frostSoft }}>{(r.errRate * 100).toFixed(2)}</td>
          <td style={{ ...tdMono, textAlign: 'right' }}>${r.spend.toFixed(2)}</td>
        </tr>
      ))}
    </Table>
  );
}

/* ============================================================
   Compare-all table  mock mode (fallback data).
   ============================================================ */
function CompareTableMock({ stats, selId, setSel }: { stats: ModelStat[]; selId: string; setSel: (id: string) => void }) {
  return (
    <Table head={[{ label: 'model' }, { label: 'requests', align: 'right' }, { label: 'tokens', align: 'right' },
      { label: 't/s', align: 'right' }, { label: 'ttft', align: 'right' }, { label: 'err %', align: 'right' },
      { label: 'cost', align: 'right' }, { label: 'trend' }]}
    >
      {stats.map((m) => (
        <tr key={m.id} className="obs-tr" onClick={() => setSel(m.id)} style={{ cursor: 'pointer', background: m.id === selId ? CC.ink1 : 'transparent' }}>
          <td style={td}>
            <ModelDot color={m.color} name={`${m.name} ${m.params}`} sub={m.quant} />
          </td>
          <td style={{ ...tdMono, textAlign: 'right' }}>{fmtInt(m.requests)}</td>
          <td style={{ ...tdMono, textAlign: 'right' }}>{fmtNum(m.tokensIn + m.tokensOut)}</td>
          <td style={{ ...tdMono, textAlign: 'right', color: CC.green }}>{m.tps.toFixed(1)}</td>
          <td style={{ ...tdMono, textAlign: 'right' }}>{Math.round(m.ttft)}</td>
          <td style={{ ...tdMono, textAlign: 'right', color: m.errRate > 1 ? CC.amber : CC.frostSoft }}>
            {m.errRate.toFixed(2)}
          </td>
          <td style={{ ...tdMono, textAlign: 'right' }}>${m.cost.toFixed(2)}</td>
          <td style={{ ...td, width: 110 }}>
            <Sparkline data={m.spark} width={100} height={26} color={m.color} fill={false} />
          </td>
        </tr>
      ))}
    </Table>
  );
}

/* ============================================================
   Model Load Distribution — horizontal bars weighted by token volume.
   Each bar fills proportional to loadPercent (percentage of total tokens).
   ============================================================ */
function LoadDistribution({ rollups }: { rollups: ModelRollup[] }) {
  // Sort descending by loadPercent for display
  const sorted = [...rollups].sort((a, b) => b.loadPercent - a.loadPercent);

  return (
   <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
     {sorted.map((r, idx) => (
       <div key={r.model} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
         {/* Model name */}
         <div style={{ width: 200, flexShrink: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: FONT.mono, fontSize: 12, color: CC.frostSoft }} title={r.model}>
           <span style={{ display: 'inline-block', width: 8, height: 8, background: MODEL_COLORS[idx % MODEL_COLORS.length], borderRadius: 2, marginRight: 6, verticalAlign: 'middle' }} />
           {r.model}
         </div>

         {/* Bar */}
         <div style={{ flex: 1, height: 24, background: CC.ruleSoft, position: 'relative', overflow: 'hidden' }}>
           <div style={{
             width: `${Math.max(r.loadPercent, 0.5)}%`,
             height: '100%',
             background: `linear-gradient(90deg, ${MODEL_COLORS[idx % MODEL_COLORS.length]}cc, ${MODEL_COLORS[idx % MODEL_COLORS.length]})`,
             transition: 'width .3s ease',
             display: 'flex',
             alignItems: 'center',
             paddingLeft: 8,
           }}>
             <span style={{ fontFamily: FONT.mono, fontSize: 10, color: '#fff', whiteSpace: 'nowrap' }}>
               {r.loadPercent > 5 ? `${r.loadPercent.toFixed(1)}%` : ''}
             </span>
           </div>
         </div>

         {/* Percentage label */}
         <div style={{ width: 56, flexShrink: 0, textAlign: 'right', fontFamily: FONT.mono, fontSize: 13, color: CC.frost, fontWeight: 600 }}>
           {r.loadPercent.toFixed(1)}%
         </div>
       </div>
     ))}

     {/* Legend */}
     <div style={{ display: 'flex', gap: 24, marginTop: 4 }}>
       <span style={{ fontFamily: FONT.mono, fontSize: 10, color: CC.frostFaint }}>← lowest share</span>
       <span style={{ flex: 1, height: 1, background: CC.ruleSoft }} />
       <span style={{ fontFamily: FONT.mono, fontSize: 10, color: CC.frostFaint }}>highest share →</span>
     </div>

     {/* Tooltip info */}
     <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 8, marginTop: 4 }}>
       {sorted.map((r) => (
         <div key={`${r.model}-info`} style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim, display: 'flex', justifyContent: 'space-between' }}>
           <span>{fmtNum(r.tokensIn + r.tokensOut)} tokens</span>
           <span>{fmtInt(r.requests)} reqs</span>
         </div>
       ))}
     </div>
   </div>
  );
}

/* ============================================================
   Main screen component.
   ============================================================ */
export default function ModelsScreen() {
  const { range } = useApp();

  // ---- mock data (always available as fallback) ---
  const stats = useMemo(() => modelStats(range), [range]);
  const maxTps = Math.max(...stats.map((m) => m.p50), 1);

  // ---- real models from /api/models ---
  const [modelNames, setModelNames] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [modelsError, setModelsError] = useState<unknown>(null);

  useEffect(() => {
    let cancelled = false;
    setModelsLoading(true);
    setModelsError(null);

    api.models().then((names) => {
      if (cancelled) return;
      // Filter out empty names and internal placeholders.
      const filtered = names.filter(
        (n: string) => n && !n.startsWith('_') && !n.startsWith('litellm_'),
      );
      setModelNames(filtered);
      setModelsLoading(false);

      // Auto-select first model on mount.
      if (!cancelled && filtered.length > 0) {
        const first = filtered[0];
        setSel(first);
        setSelectedRealModel(first);
      } else {
        // No models available — drop into mock mode; clear the loading guard.
        setSeriesLoading(false);
      }
    }).catch((err: unknown) => {
      if (cancelled) return;
      console.warn('Failed to load models from backend, using mock data', err);
      setModelsError(err);
      setModelsLoading(false);
      setSeriesLoading(false); // mock mode — no real series fetch will happen
    });

    return () => { cancelled = true; };
  }, [range]); // eslint-disable-line react-hooks/exhaustive-deps

  const isRealMode = !modelsError && modelNames.length > 0;

  // ---- selection ---
  const [selId, setSel] = useState<string>('');
  const [selectedRealModel, setSelectedRealModel] = useState<string | null>(null);

  useEffect(() => {
    if (isRealMode && selectedRealModel) {
      setSel(selectedRealModel);
    }
  }, [isRealMode, selectedRealModel]);

  const activeModelName = isRealMode ? selectedRealModel : null;
  const mockSel = !isRealMode ? stats.find((m) => m.id === selId) || stats[0] : null;

  // ---- real time-series data ---
  const [reqRatePoints, setReqRatePoints] = useState<TimePoint[]>([]);
  const [tokRatePoints, setTokRatePoints] = useState<TimePoint[]>([]);
  const [seriesLoading, setSeriesLoading] = useState(true);

  // ---- per-model rollups (requests, tokens, tps, ttft, err, spend) ---
  // One grouped query returns stats for ALL models; the detail view picks the
  // selected model out of this, and the compare table renders every row.
  const rollups = useAsync((signal) => api.modelsRollup(range, { signal }), [range]);

  // The selected model's rollup, mapped into the shape DetailGrid/PercentileBar
  // expect (ttft → ms, errRate → %). Null until rollups land or if absent.
  const selectedRollup = useMemo(() => {
    if (!isRealMode || !selectedRealModel || !rollups.data) return null;
    const r = rollups.data.find((x) => x.model === selectedRealModel);
    if (!r) return null;
    return {
      requests: r.requests,
      tokensIn: r.tokensIn,
      tokensOut: r.tokensOut,
      tps: r.tps,
      ttft: r.ttft * 1000, // seconds → ms
      errRate: r.errRate * 100, // fraction → %
      spend: r.spend,
    };
  }, [isRealMode, selectedRealModel, rollups.data]);

  // Real-mode percentile bar max: the busiest model's t/s (fallback to mock max).
  const realMaxTps = useMemo(
    () => Math.max(1, ...(rollups.data?.map((r) => r.tps) ?? [])),
    [rollups.data],
  );

  useEffect(() => {
    if (!isRealMode || !activeModelName) return;

    let cancelled = false;
    setSeriesLoading(true);

    // Fetch both total_requests and output_tokens with litellm_model filter.
    Promise.all([
      api.metrics('total_requests', range, { litellm_model: activeModelName }),
      api.metrics('output_tokens', range, { litellm_model: activeModelName }),
    ]).then(([reqRes, tokRes]) => {
      if (cancelled) return;

      // ---- requests/sec series ----
      const reqSeries = reqRes.data.result?.[0];
      let points: TimePoint[] = [];

      if (!reqSeries || !reqSeries.values?.length) {
        setReqRatePoints([]);
        setTokRatePoints([]);
        setSeriesLoading(false);
        return;
      }

      // Align timestamps from request rate (always available as baseline).
      const tpsPoints = reqSeries.values.map(([t, v]) => [t * 1000, Number(v)] as [number, number]);
      points = tpsPoints.map(([t, v]) => ({
        t,
        requests: Math.max(0, Math.round(v)),
        ttft: 0,
        tokensIn: 0,
        tokensOut: 0,
        ctxUse: 0,
      }));

      // ---- output tokens/sec series (same timestamps) ----
      const tokSeries = tokRes.data.result?.[0];
      if (tokSeries && tokSeries.values?.length) {
        const tokPoints = tokSeries.values.map(([t, v]) => [t * 1000, Number(v)] as [number, number]);
        points = points.map((p, i) => ({
          ...p,
          tokensOut: Math.max(0, tokPoints[i]?.[1] ?? 0),
        }));

        // Also update token rate for chart display.
        setTokRatePoints(points.map(p => ({ t: p.t, tps: p.tokensOut })));
      }

      setReqRatePoints(points);
      setSeriesLoading(false);
    }).catch((err: unknown) => {
      console.warn('Failed to fetch real model data', err);
      setSeriesLoading(false);
    });

    return () => { cancelled = true; };
  }, [range, activeModelName]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---- render --- */
  const mockSeries = mockSel ? modelSeries(range, mockSel) : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* advisory banner when not in real mode (placeholder/mock data) */}
      {!modelsLoading && !isRealMode && (
        <PlaceholderBanner reason={modelsError ? 'backend-error' : 'no-models'} />
      )}

      {/* model picker chips  real from API or fallback to mock */}
      {modelsLoading ? (
        <div style={{ padding: '14px 18px', color: CC.frostSoft, fontFamily: FONT.mono, fontSize: 13 }}>
          Loading models\u2026
        </div>
      ) : isRealMode ? (
        <RealModelChips names={modelNames} selId={selectedRealModel!} setSel={(id) => { setSel(id); setSelectedRealModel(id); }} />
      ) : (
        <MockModelChips stats={stats} selId={selId} setSel={setSel} />
      )}

      {/* selected detail */}
      <SectionHead
        num="01"
        title={isRealMode ? selectedRealModel! : `${mockSel!.name} ${mockSel!.params}`}
        right={!isRealMode && (
          <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>
            {mockSel!.quant}  {mockSel!.sizeGB} GB  ctx {fmtNum(mockSel!.ctxMax)}
          </span>
        )}
      />

      <DetailGrid isReal={isRealMode} rollup={selectedRollup} mockStat={mockSel} loading={rollups.status === 'loading' && !rollups.data} />

      <ChartsPanel
        isReal={isRealMode} reqRateSeries={reqRatePoints} tokRateSeries={tokRatePoints} mockSeries={mockSeries} range={range}
        rollup={selectedRollup} mockStat={mockSel} maxTps={isRealMode ? realMaxTps : maxTps} loading={seriesLoading}
      />

      {/* compare all */}
      <SectionHead num="02" title="Compare all models" />
      <Panel pad={0}>
        {isRealMode ? (
          <DataState
            status={rollups.status}
            data={rollups.data}
            error={rollups.error}
            onRetry={rollups.reload}
            isEmpty={(d) => d.length === 0}
            minHeight={200}
          >
            {(d) => (
              <CompareTableReal
                rollups={d}
                selId={selectedRealModel!}
                setSel={(id) => { setSel(id); setSelectedRealModel(id); }}
              />
            )}
          </DataState>
        ) : (
          <CompareTableMock stats={stats} selId={selId} setSel={setSel} />
        )}
      </Panel>

      {/* load distribution */}
      {isRealMode && rollups.data && rollups.data.length > 0 && (
        <>
          <SectionHead num="03" title="Token load distribution" />
          <LoadDistribution rollups={rollups.data} />
        </>
      )}
    </div>
  );
}