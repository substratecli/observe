/* ============================================================
   Substrate Observe — Models screen
   Faithful port of the prototype's ModelsScreen({ range }).
   Range comes from useApp(); selected-model id is local state.
   ============================================================ */
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { useApp } from '../app/AppContext';
import {
  Eyebrow,
  Panel,
  ModelDot,
  Table,
} from '../components';
import { TimeChart, Sparkline, PercentileBar } from '../components/charts';
import type { TimePoint } from '../components/charts';
import { CC, FONT } from '../lib/tokens';
import { fmtInt, fmtNum } from '../lib/format';
import {
  buildSeries,
  gauss,
  modelStats,
  type ModelStat,
  type RangeKey,
} from '../lib/mockData';

/* ---- shared table cell styles (mirror prototype td / tdMono) ---- */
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

/* ---- section heading (§ NN Title ───) ---- */
function SectionHead({ num, title, right }: { num: string; title: ReactNode; right?: ReactNode }) {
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
      <div style={{ flex: 1, height: 1, background: CC.rule }}></div>
      {right}
    </div>
  );
}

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

interface DetailStat {
  label: string;
  value: string;
  unit?: string;
}

export default function ModelsScreen() {
  const { range } = useApp();
  const stats = useMemo(() => modelStats(range), [range]);
  const [selId, setSel] = useState<string>(stats[0].id);
  const sel = stats.find((m) => m.id === selId) || stats[0];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const ser = useMemo(() => modelSeries(range, sel), [range, selId]);
  const maxTps = Math.max(...stats.map((m) => m.p50), 1);

  const detailStats: DetailStat[] = [
    { label: 'requests', value: fmtInt(sel.requests) },
    { label: 'throughput', value: sel.tps.toFixed(1), unit: 't/s' },
    { label: 'ttft p50', value: String(Math.round(sel.ttft)), unit: 'ms' },
    { label: 'tokens', value: fmtNum(sel.tokensIn + sel.tokensOut) },
    { label: 'error rate', value: sel.errRate.toFixed(2), unit: '%' },
    { label: 'avg context', value: (sel.ctxAvg * 100).toFixed(0), unit: '%' },
    { label: 'consumption', value: '$' + sel.cost.toFixed(2) },
    { label: 'vram footprint', value: String(sel.sizeGB), unit: 'GB' },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* model picker chips */}
      <div
        style={{
          display: 'flex',
          gap: 1,
          flexWrap: 'wrap',
          background: CC.rule,
          border: `1px solid ${CC.rule}`,
        }}
      >
        {stats.map((m) => {
          const active = m.id === selId;
          return (
            <button
              key={m.id}
              onClick={() => setSel(m.id)}
              style={{
                background: active ? CC.ink2 : CC.ink1,
                border: 'none',
                borderTop: active ? `2px solid ${m.color}` : '2px solid transparent',
                padding: '13px 18px',
                cursor: 'pointer',
                textAlign: 'left',
                flex: '1 1 150px',
                transition: 'background .12s',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                <span style={{ width: 9, height: 9, background: m.color }}></span>
                <span
                  style={{
                    fontFamily: FONT.mono,
                    fontSize: 13,
                    color: active ? CC.frost : CC.frostSoft,
                    fontWeight: 600,
                  }}
                >
                  {m.name} {m.params}
                </span>
              </div>
              <div style={{ fontFamily: FONT.mono, fontSize: 10.5, color: CC.frostDim }}>
                {m.tps.toFixed(0)} t/s · {m.loaded ? 'resident' : 'evicted'}
              </div>
            </button>
          );
        })}
      </div>

      {/* selected detail */}
      <SectionHead
        num="01"
        title={`${sel.name} ${sel.params}`}
        right={
          <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>
            {sel.quant} · {sel.sizeGB} GB · ctx {fmtNum(sel.ctxMax)}
          </span>
        }
      />
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4,1fr)',
          gap: 1,
          background: CC.rule,
          border: `1px solid ${CC.rule}`,
        }}
      >
        {detailStats.map((k) => (
          <div key={k.label} style={{ background: CC.ink1, padding: '14px 16px' }}>
            <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 8 }}>
              {k.label}
            </Eyebrow>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 5 }}>
              <span
                style={{ fontFamily: FONT.mono, fontSize: 24, fontWeight: 600, color: CC.frost }}
              >
                {k.value}
              </span>
              {k.unit && (
                <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frostFaint }}>
                  {k.unit}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr', gap: 18 }}>
        <Panel title="throughput over time">
          <TimeChart
            data={ser}
            valueKey="tps"
            range={range}
            height={216}
            color={sel.color}
            label="t/s"
            unit=" t/s"
            fmt={(v) => v.toFixed(0)}
          />
        </Panel>
        <Panel title="speed percentiles">
          <div
            style={{ marginBottom: 18, paddingBottom: 18, borderBottom: `1px solid ${CC.rule}` }}
          >
            <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 12 }}>
              tokens / second
            </Eyebrow>
            <PercentileBar p50={sel.p50} p95={sel.p95} p99={sel.p99} max={maxTps} unit=" t/s" />
          </div>
          <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 12 }}>
            time to first token
          </Eyebrow>
          <PercentileBar
            p50={sel.ttft}
            p95={sel.ttft * 1.9}
            p99={sel.ttft * 3.1}
            max={sel.ttft * 3.4}
            unit=" ms"
          />
        </Panel>
      </div>

      {/* compare all */}
      <SectionHead num="02" title="Compare all models" />
      <Panel pad={0}>
        <Table
          head={[
            { label: 'model' },
            { label: 'requests', align: 'right' },
            { label: 'tokens', align: 'right' },
            { label: 't/s', align: 'right' },
            { label: 'ttft', align: 'right' },
            { label: 'err %', align: 'right' },
            { label: 'cost', align: 'right' },
            { label: 'trend' },
          ]}
        >
          {stats.map((m) => (
            <tr
              key={m.id}
              className="obs-tr"
              onClick={() => setSel(m.id)}
              style={{ cursor: 'pointer', background: m.id === selId ? CC.ink1 : 'transparent' }}
            >
              <td style={td}>
                <ModelDot color={m.color} name={`${m.name} ${m.params}`} sub={m.quant} />
              </td>
              <td style={{ ...tdMono, textAlign: 'right' }}>{fmtInt(m.requests)}</td>
              <td style={{ ...tdMono, textAlign: 'right' }}>{fmtNum(m.tokensIn + m.tokensOut)}</td>
              <td style={{ ...tdMono, textAlign: 'right', color: CC.green }}>{m.tps.toFixed(1)}</td>
              <td style={{ ...tdMono, textAlign: 'right' }}>{Math.round(m.ttft)}</td>
              <td
                style={{
                  ...tdMono,
                  textAlign: 'right',
                  color: m.errRate > 1 ? CC.amber : CC.frostSoft,
                }}
              >
                {m.errRate.toFixed(2)}
              </td>
              <td style={{ ...tdMono, textAlign: 'right' }}>${m.cost.toFixed(2)}</td>
              <td style={{ ...td, width: 110 }}>
                <Sparkline data={m.spark} width={100} height={26} color={m.color} fill={false} />
              </td>
            </tr>
          ))}
        </Table>
      </Panel>
    </div>
  );
}
