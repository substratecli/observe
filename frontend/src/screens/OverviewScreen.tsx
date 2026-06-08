/* ============================================================
   Substrate Observe — Overview screen.
   Faithful port of the prototype's OverviewScreen (screens-monitor.jsx).
   Uses production primitives/charts; colours flow from CC/MODEL_COLORS,
   fonts from FONT. No hardcoded colour literals.
   ============================================================ */
import { useMemo, type CSSProperties, type ReactNode } from 'react';
import { useApp } from '../app/AppContext';
import {
  Kpi,
  Panel,
  ModelDot,
  Status,
  Table,
} from '../components';
import MockBadge from '../components/states/MockBadge';
import DataState from '../components/states/DataState';
import {
  TimeChart,
  StackedTokens,
  Sparkline,
  BarRow,
  Histogram,
  Heatmap,
  Legend,
} from '../components/charts';
import type { FmtTime, TimePoint } from '../components/charts';
import { CC, FONT } from '../lib/tokens';
import { fmtNum, fmtInt } from '../lib/format';
import { api, type Summary as ApiSummary, type OverviewTrendPoint, type OverviewDeltas } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import OBS, { type RangeKey } from '../lib/mockData';
import { colorForModel, rowToJob } from '../lib/jobUtils';

interface SectionHeadProps {
  num: string;
  title: ReactNode;
  right?: ReactNode;
}

function SectionHead({ num, title, right }: SectionHeadProps) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16, margin: '4px 0 2px' }}>
      <span
        style={{
          fontFamily: FONT.mono,
          fontSize: 12,
          color: CC.cyan,
          letterSpacing: '0.1em',
          fontWeight: 600,
        }}
      >
        § {num}
      </span>
      <h2
        style={{
          fontFamily: FONT.display,
          fontSize: 18,
          fontWeight: 600,
          letterSpacing: '-0.02em',
          color: CC.frost,
          margin: 0,
        }}
      >
        {title}
      </h2>
      <div style={{ flex: 1, height: 1, background: CC.rule }} />
      {right}
    </div>
  );
}

/* A KPI cell is either REAL (value derived from the live /api/summary response)
   or PLACEHOLDER (mock value + sparkline, flagged with a MockBadge). */
interface RealCell {
  kind: 'real';
  label: string;
  unit?: string;
  value: (s: ApiSummary) => ReactNode;
  /** Key into the overview-trends deltas/series for this KPI's indicator + spark. */
  trendKey: keyof OverviewDeltas;
  /** Whether an increase is "good" (green) or "bad" (rust) for the trend arrow. */
  goodUp: boolean;
  /** Sparkline colour — semantic per metric (green throughput, rust errors, …). */
  sparkColor: string;
}
interface MockCell {
  kind: 'mock';
  label: string;
  unit?: string;
  value: ReactNode;
  delta: number;
  goodUp: boolean;
  spark: number[];
  sparkColor?: string;
  reason: string;
}
type Cell = RealCell | MockCell;

/* Downsample a trend series to ~n points for a compact KPI sparkline. */
function sparkOf(series: OverviewTrendPoint[], key: keyof OverviewDeltas, n = 28): number[] {
  const vals = series.map((p) => p[key]);
  if (vals.length <= n) return vals;
  const out: number[] = [];
  const stride = vals.length / n;
  for (let i = 0; i < n; i++) out.push(vals[Math.floor(i * stride)]);
  return out;
}

const linkBtn: CSSProperties = {
  background: 'transparent',
  border: 'none',
  color: CC.cyan,
  fontFamily: FONT.mono,
  fontSize: 11,
  cursor: 'pointer',
  textTransform: 'uppercase',
  letterSpacing: '0.08em',
  fontWeight: 600,
};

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

export default function OverviewScreen() {
  const { range, drill } = useApp();

  // Real KPI rollups from the backend (tokens, requests, error rate, ttft, spend).
  const sum = useAsync((signal) => api.summary(range, { signal }), [range]);

  // Decode tokens/sec series + average from the backend. The average and the
  // chart share one definition, so the "tokens / sec" headline always matches
  // the line below it (and the throughput KPI, which reads sum.data.tps).
  const tps = useAsync((signal) => api.tps(range, { signal }), [range]);

  // Per-KPI sparkline series + window-over-window deltas (PostgreSQL-backed).
  // Degrades gracefully: cards still show their headline value without it.
  const trends = useAsync((signal) => api.overviewTrends(range, { signal }), [range]);

  // Token throughput from PostgreSQL: aggregate across all models for the window.
  const tokens = useAsync(async (signal) => {
    const ts = await api.modelsTimeseries('', range, { signal });
    if (!ts.points || ts.points.length < 2) return [];
    return ts.points.map((p) => ({ t: p.t, tokensIn: p.tokensIn, tokensOut: p.tokensOut }));
  }, [range]);

  // Real TTFT histogram: convert native seconds boundaries to milliseconds.
  const ttftHist = useAsync(async (signal) => {
    const buckets = await api.histogram('ttft', range, undefined, { signal });
    return buckets.map((b) => ({
      lo: Math.round(b.lo * 1000),
      hi: b.hi == null ? null : Math.round(b.hi * 1000),
      count: b.count,
    }));
  }, [range]);

  // Real request-volume heatmap: normalise raw counts to 0..1 for the colour lerp.
  const heat = useAsync(async (signal) => {
    const grid = await api.heatmap(range, { signal });
    const max = Math.max(1, ...grid.flat());
    return grid.map((row) => row.map((v) => v / max));
  }, [range]);

  // Real per-model rollups for the load distribution panel.
  const rollup = useAsync((signal) => api.modelsRollup(range, { signal }), [range]);

  // Real recent request log for the recent jobs panel.
  const recentReqs = useAsync(
    (signal) => api.requests({ range, limit: 6, signal }),
    [range],
  );

  // Bridge the mock data's RangeKey-typed formatter to the chart's wider FmtTime.
  const fmtX: FmtTime = (t, r) => OBS.fmtTime(t, r as RangeKey);

  // Map the backend decode-rate series into chart points. Empty until the
  // /api/tps call lands; TimeChart's count < 2 guard renders a placeholder.
  const tpsSeries = useMemo((): TimePoint[] => {
    if (!tps.data || tps.data.series.length < 2) return [];
    return tps.data.series.map((p) => ({ t: p.t, tps: Math.max(0, p.tps) }));
  }, [tps.data]);

  // Render a REAL KPI value honouring the loading / error / empty contract — a
  // real card NEVER shows mock numbers; it shows a placeholder glyph instead.
  const real = (render: (s: ApiSummary) => ReactNode): ReactNode => {
    if (sum.status === 'loading' && !sum.data) return <span style={{ color: CC.frostDim }}>···</span>;
    if (sum.status === 'error' || !sum.data) return <span style={{ color: CC.frostDim }}>—</span>;
    return render(sum.data);
  };

  const cells: Cell[] = [
    {
      kind: 'real',
      label: 'tokens processed',
      value: (d) => fmtNum(d.tokensTotal),
      trendKey: 'tokensTotal',
      goodUp: true,
      sparkColor: CC.cyan,
    },
    {
      kind: 'real',
      label: 'requests',
      value: (d) => fmtInt(d.requests),
      trendKey: 'requests',
      goodUp: true,
      sparkColor: CC.cyan,
    },
    {
      kind: 'real',
      label: 'throughput',
      unit: 't/s',
      value: (d) => d.tps.toFixed(2),
      trendKey: 'tps',
      goodUp: true,
      sparkColor: CC.green,
    },
    {
      kind: 'real',
      label: 'time to first token',
      unit: 'ms',
      value: (d) => Math.round(d.ttft * 1000),
      trendKey: 'ttft',
      goodUp: false,
      sparkColor: CC.amber,
    },
    {
      kind: 'real',
      label: 'error rate',
      unit: '%',
      value: (d) => (d.errRate * 100).toFixed(2),
      trendKey: 'errRate',
      goodUp: false,
      sparkColor: CC.rust,
    },
    {
      kind: 'real',
      label: 'tool calls',
      value: (d) => fmtInt(d.toolCalls ?? 0),
      trendKey: 'toolCalls',
      goodUp: true,
      sparkColor: CC.cyan,
    },
    {
      kind: 'real',
      label: 'consumption',
      value: (d) => '$' + d.spend.toFixed(2),
      trendKey: 'spend',
      goodUp: false,
      sparkColor: CC.cyanBright,
    },
  ];

  // Trend indicator (signed fraction) for a real KPI, or undefined until loaded.
  const deltaFor = (key: keyof OverviewDeltas): number | undefined =>
    trends.data ? trends.data.deltas[key] : undefined;

  // Compact sparkline node for a real KPI, or undefined until the series loads.
  const sparkFor = (key: keyof OverviewDeltas, color: string): ReactNode => {
    if (!trends.data || trends.data.series.length < 2) return undefined;
    return <Sparkline data={sparkOf(trends.data.series, key)} height={30} color={color} />;
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* KPI grid */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
          gap: 1,
          background: CC.rule,
          border: `1px solid ${CC.rule}`,
        }}
      >
        {cells.map((c) => (
          <div key={c.label} style={{ background: CC.ink1 }}>
            {c.kind === 'real' ? (
              <Kpi
                label={c.label}
                value={real(c.value)}
                unit={c.unit}
                delta={deltaFor(c.trendKey)}
                goodUp={c.goodUp}
                spark={sparkFor(c.trendKey, c.sparkColor)}
              />
            ) : (
              <Kpi
                label={
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    {c.label}
                    <MockBadge title={c.reason} />
                  </span>
                }
                value={c.value}
                unit={c.unit}
                delta={c.delta}
                goodUp={c.goodUp}
                spark={<Sparkline data={c.spark} height={30} color={c.sparkColor ?? CC.cyan} />}
              />
            )}
          </div>
        ))}
      </div>

      <SectionHead
        num="01"
        title="Throughput"
        right={
          <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>
            {OBS.RANGES[range].label} · {OBS.RANGES[range].tick} buckets
          </span>
        }
      />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
        <Panel
          title="token throughput — in / out"
          right={
            <div style={{ display: 'flex', gap: 16 }}>
              <Legend c={CC.cyan} t="output" />
              <Legend c={CC.cyanDeep} t="input" />
            </div>
          }
        >
          <DataState
            status={tokens.status}
            data={tokens.data}
            error={tokens.error}
            onRetry={tokens.reload}
            isEmpty={(d) => d.length < 2}
            minHeight={250}
          >
            {(d) => <StackedTokens data={d} range={range} height={250} fmtX={fmtX} />}
          </DataState>
        </Panel>
        <Panel title="tokens / sec">
          {tps.data && (
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 6 }}>
              <span style={{ fontFamily: FONT.mono, fontSize: 34, fontWeight: 600, color: CC.frost }}>
                {tps.data.avg.toFixed(2)}
              </span>
              <span style={{ fontFamily: FONT.mono, fontSize: 13, color: CC.frostFaint }}>t/s decode avg</span>
            </div>
          )}
          {/* Decode tokens/sec over time (output ÷ generation time). Same source
              as the headline above, so the number and the line always agree. */}
          <DataState
            status={tps.status}
            data={tpsSeries}
            error={tps.error}
            onRetry={tps.reload}
            isEmpty={(d) => d.length < 2}
            minHeight={196}
          >
            {(d) => (
              <TimeChart
                data={d}
                valueKey="tps"
                range={range}
                height={196}
                color={CC.green}
                label="decode t/s"
                unit=" t/s"
                fmt={(v) => v.toFixed(2)}
                fmtX={fmtX}
              />
            )}
          </DataState>
        </Panel>
      </div>

      <SectionHead num="02" title="Models & activity" />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
        <Panel title="model load distribution"
          right={
            <button onClick={() => drill('models')} style={linkBtn}>
              view all →
            </button>
          }
        >
          <DataState status={rollup.status} data={rollup.data} error={rollup.error}
            onRetry={rollup.reload} isEmpty={(d) => d.length === 0} minHeight={140}>
            {(rows) => {
              const maxPct = Math.max(...rows.map((m) => m.loadPercent), 1);
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {rows.slice(0, 6).map((m) => (
                    <div key={m.model} style={{ display: 'grid', gridTemplateColumns: '180px 1fr 64px', alignItems: 'center', gap: 14 }}>
                      <ModelDot color={colorForModel(m.model)} name={m.model} />
                      <BarRow value={m.loadPercent} max={maxPct} color={colorForModel(m.model)} />
                      <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frostSoft, textAlign: 'right' }}>
                        {m.loadPercent.toFixed(1)}%
                      </span>
                    </div>
                  ))}
                </div>
              );
            }}
          </DataState>
        </Panel>
        <Panel title="request volume — 7d × 24h">
          <DataState
            status={heat.status}
            data={heat.data}
            error={heat.error}
            onRetry={heat.reload}
            isEmpty={(g) => g.every((row) => row.every((v) => v === 0))}
            minHeight={186}
          >
            {(g) => <Heatmap grid={g} height={186} />}
          </DataState>
        </Panel>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
        <Panel title="time to first token — distribution">
          <DataState
            status={ttftHist.status}
            data={ttftHist.data}
            error={ttftHist.error}
            onRetry={ttftHist.reload}
            isEmpty={(b) => b.length === 0 || b.every((x) => x.count === 0)}
            minHeight={186}
          >
            {(b) => <Histogram bins={b} height={186} />}
          </DataState>
        </Panel>
        <Panel
          title="recent jobs"
          right={
            <button onClick={() => drill('jobs')} style={linkBtn}>
              job history →
            </button>
          }
        >
          <DataState status={recentReqs.status} data={recentReqs.data}
            error={recentReqs.error} onRetry={recentReqs.reload}
            isEmpty={(d) => d.requests.length === 0} minHeight={120}>
            {(page) => (
              <Table head={[{label:'job'},{label:'model'},{label:'t/s',align:'right'},{label:'status',align:'right'}]}>
                {page.requests.map((r) => {
                  const j = rowToJob(r);
                  return (
                    <tr key={j.id} className="obs-tr" onClick={() => drill('jobs', j)} style={{ cursor: 'pointer' }}>
                      <td style={tdMono}>{j.id.slice(0, 12)}</td>
                      <td style={td}><ModelDot color={j.color} name={j.modelName} /></td>
                      <td style={{ ...tdMono, textAlign: 'right' }}>{j.tps.toFixed(2)}</td>
                      <td style={{ ...td, textAlign: 'right' }}><Status s={j.status} /></td>
                    </tr>
                  );
                })}
              </Table>
            )}
          </DataState>
        </Panel>
      </div>
    </div>
  );
}
