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
import OBS, { type SeriesPoint, type Summary, type ModelStat, type Job, type RangeKey } from '../lib/mockData';

/* Down-sample a series key to at most `n` points for KPI sparklines. */
function sparkOf(series: SeriesPoint[], key: keyof SeriesPoint, n = 28): number[] {
  const arr = series.map((p) => p[key]);
  if (arr.length <= n) return arr;
  const step = arr.length / n;
  return Array.from({ length: n }, (_, i) => arr[Math.floor(i * step)]);
}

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

interface KpiSpec {
  label: string;
  value: ReactNode;
  unit?: string;
  delta: number;
  goodUp: boolean;
  spark: number[];
  sparkColor?: string;
  sub?: ReactNode;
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

  const series: SeriesPoint[] = OBS.buildSeries(range);
  const s: Summary = OBS.summary(range);
  const models: ModelStat[] = OBS.modelStats(range).sort((a, b) => b.requests - a.requests);
  const jobs: Job[] = useMemo(() => OBS.recentJobs(6), [range]);
  const maxReq = Math.max(...models.map((m) => m.requests), 1);

  // Bridge the mock data's RangeKey-typed formatter to the chart's wider FmtTime.
  const fmtX: FmtTime = (t, r) => OBS.fmtTime(t, r as RangeKey);

  const kpis: KpiSpec[] = [
    {
      label: 'tokens processed',
      value: fmtNum(s.tokensTotal),
      delta: s.deltas.tokensTotal,
      goodUp: true,
      spark: sparkOf(series, 'tokensOut'),
      sub: `${fmtNum(s.tokensIn)} in · ${fmtNum(s.tokensOut)} out`,
    },
    {
      label: 'requests',
      value: fmtInt(s.requests),
      delta: s.deltas.requests,
      goodUp: true,
      spark: sparkOf(series, 'requests'),
    },
    {
      label: 'throughput',
      value: s.tps.toFixed(1),
      unit: 't/s',
      delta: s.deltas.tps,
      goodUp: true,
      spark: sparkOf(series, 'tps'),
      sparkColor: CC.green,
    },
    {
      label: 'time to first token',
      value: Math.round(s.ttft),
      unit: 'ms',
      delta: s.deltas.ttft,
      goodUp: false,
      spark: sparkOf(series, 'ttft'),
      sparkColor: CC.amber,
    },
    {
      label: 'vram in use',
      value: s.vram.toFixed(0),
      unit: '%',
      delta: s.deltas.vram,
      goodUp: false,
      spark: sparkOf(series, 'vram'),
    },
    {
      label: 'error rate',
      value: s.errRate.toFixed(2),
      unit: '%',
      delta: s.deltas.errRate,
      goodUp: false,
      spark: sparkOf(series, 'errRate'),
      sparkColor: CC.rust,
    },
    {
      label: 'tool calls',
      value: fmtInt(s.toolCalls),
      delta: s.deltas.toolCalls,
      goodUp: true,
      spark: sparkOf(series, 'toolCalls'),
    },
    {
      label: 'consumption',
      value: '$' + s.cost.toFixed(2),
      delta: s.deltas.cost,
      goodUp: false,
      spark: sparkOf(series, 'cost'),
      sparkColor: CC.cyanBright,
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* KPI grid */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, 1fr)',
          gap: 1,
          background: CC.rule,
          border: `1px solid ${CC.rule}`,
        }}
      >
        {kpis.map((k) => (
          <div key={k.label} style={{ background: CC.ink1 }}>
            <Kpi
              label={k.label}
              value={k.value}
              unit={k.unit}
              delta={k.delta}
              goodUp={k.goodUp}
              sub={k.sub}
              spark={<Sparkline data={k.spark} height={30} color={k.sparkColor ?? CC.cyan} />}
            />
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
      <div style={{ display: 'grid', gridTemplateColumns: '1.6fr 1fr', gap: 18 }}>
        <Panel
          title="token throughput — in / out"
          right={
            <div style={{ display: 'flex', gap: 16 }}>
              <Legend c={CC.cyan} t="output" />
              <Legend c={CC.cyanDeep} t="input" />
            </div>
          }
        >
          <StackedTokens data={series} range={range} height={250} fmtX={fmtX} />
        </Panel>
        <Panel title="generation speed">
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 6 }}>
            <span style={{ fontFamily: FONT.mono, fontSize: 34, fontWeight: 600, color: CC.frost }}>
              {s.tps.toFixed(1)}
            </span>
            <span style={{ fontFamily: FONT.mono, fontSize: 13, color: CC.frostFaint }}>t/s avg</span>
          </div>
          <TimeChart
            data={series as unknown as TimePoint[]}
            valueKey="tps"
            range={range}
            height={196}
            color={CC.green}
            label="t/s"
            unit=" t/s"
            fmt={(v) => v.toFixed(0)}
            fmtX={fmtX}
          />
        </Panel>
      </div>

      <SectionHead num="02" title="Models & activity" />
      <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr', gap: 18 }}>
        <Panel
          title="model load distribution"
          right={
            <button onClick={() => drill('models')} style={linkBtn}>
              view all →
            </button>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {models.slice(0, 6).map((m) => (
              <div
                key={m.id}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '180px 1fr 64px',
                  alignItems: 'center',
                  gap: 14,
                }}
              >
                <ModelDot color={m.color} name={m.name} sub={m.params} />
                <BarRow value={m.requests} max={maxReq} color={m.color} />
                <span
                  style={{
                    fontFamily: FONT.mono,
                    fontSize: 12,
                    color: CC.frostSoft,
                    textAlign: 'right',
                  }}
                >
                  {fmtInt(m.requests)}
                </span>
              </div>
            ))}
          </div>
        </Panel>
        <Panel title="request volume — 7d × 24h">
          <Heatmap grid={OBS.heatmap()} height={186} />
        </Panel>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
        <Panel title="time to first token — distribution">
          <Histogram bins={OBS.ttftHistogram(range)} height={186} />
        </Panel>
        <Panel
          title="recent jobs"
          right={
            <button onClick={() => drill('jobs')} style={linkBtn}>
              job history →
            </button>
          }
          pad={0}
        >
          <Table
            head={[
              { label: 'job' },
              { label: 'model' },
              { label: 't/s', align: 'right' },
              { label: 'status', align: 'right' },
            ]}
          >
            {jobs.map((j) => (
              <tr
                key={j.id}
                className="obs-tr"
                onClick={() => drill('jobs', j)}
                style={{ cursor: 'pointer' }}
              >
                <td style={tdMono}>{j.id}</td>
                <td style={td}>
                  <ModelDot color={j.color} name={j.modelName} />
                </td>
                <td style={{ ...tdMono, textAlign: 'right' }}>{j.tps}</td>
                <td style={{ ...td, textAlign: 'right' }}>
                  <Status s={j.status} />
                </td>
              </tr>
            ))}
          </Table>
        </Panel>
      </div>
    </div>
  );
}
