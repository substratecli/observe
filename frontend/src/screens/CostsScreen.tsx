/* ============================================================
   Substrate Observe — CostsScreen
   Faithful port of the prototype's CostsScreen: a KPI row
   (consumption, blended rate, energy, projected/mo), a green
   "avoided spend" savings callout, a consumption-over-time
   TimeChart, and a per-model cost Table. Colours/fonts flow from
   the design tokens — no hardcoded hex.
   ============================================================ */
import { useMemo, type CSSProperties, type ReactNode } from 'react';
import { CC, FONT } from '../lib/tokens';
import { fmtNum } from '../lib/format';
import OBS, { type RangeKey, type ModelStat, type SeriesPoint } from '../lib/mockData';
import { useApp } from '../app/AppContext';
import { Eyebrow, Panel, Table, ModelDot } from '../components';
import { TimeChart, BarRow } from '../components/charts';
import type { TimePoint } from '../components/charts';

/* ---- shared table cell styles (mirrors the prototype's td/tdMono) ---- */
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

/* ---- section heading ---- */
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

interface KpiItem {
  label: string;
  value: string;
  unit?: string;
  sub: string;
}

const MONTH_MULT: Record<RangeKey, number> = { '1h': 720, '24h': 30, '7d': 4.3, '30d': 1 };

export default function CostsScreen() {
  const { range } = useApp();
  const series: SeriesPoint[] = OBS.buildSeries(range);
  const s = OBS.summary(range);
  const models = useMemo<ModelStat[]>(
    () => OBS.modelStats(range).sort((a, b) => b.cost - a.cost),
    [range],
  );
  const maxCost = Math.max(...models.map((m) => m.cost), 0.01);

  // local economics: electricity + amortized hardware
  const kwh = (s.tokensTotal / 1e6) * 0.31; // kWh per M tokens
  const gpuHours = series.length * (OBS.RANGES[range].stepMs / 3.6e6) * 0.72;
  const cloudEquiv = (s.tokensTotal / 1e6) * 3.1; // equivalent hosted API cost
  const saved = cloudEquiv - s.cost;
  const monthMult = MONTH_MULT[range];

  const kpis: KpiItem[] = [
    { label: 'consumption', value: '$' + s.cost.toFixed(2), sub: OBS.RANGES[range].label },
    {
      label: 'blended rate',
      value: '$' + (s.cost / (s.tokensTotal / 1e6) || 0).toFixed(2),
      sub: 'per M tokens',
    },
    { label: 'energy', value: kwh.toFixed(1), unit: 'kWh', sub: gpuHours.toFixed(0) + ' gpu-hours' },
    { label: 'projected / mo', value: '$' + (s.cost * monthMult).toFixed(0), sub: 'at current rate' },
  ];

  const chartData: TimePoint[] = series.map((p) => ({ t: p.t, cost: p.cost }));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4,1fr)',
          gap: 1,
          background: CC.rule,
          border: `1px solid ${CC.rule}`,
        }}
      >
        {kpis.map((k) => (
          <div key={k.label} style={{ background: CC.ink1, padding: '16px 18px' }}>
            <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 10 }}>
              {k.label}
            </Eyebrow>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 5 }}>
              <span
                style={{ fontFamily: FONT.mono, fontSize: 30, fontWeight: 600, color: CC.frost }}
              >
                {k.value}
              </span>
              {k.unit && (
                <span style={{ fontFamily: FONT.mono, fontSize: 13, color: CC.frostFaint }}>
                  {k.unit}
                </span>
              )}
            </div>
            <div style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim, marginTop: 8 }}>
              {k.sub}
            </div>
          </div>
        ))}
      </div>

      {/* savings callout */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr 1fr',
          gap: 1,
          background: CC.rule,
          border: `1px solid ${CC.rule}`,
          borderLeft: `2px solid ${CC.green}`,
        }}
      >
        <div style={{ background: CC.ink1, padding: '18px 22px' }}>
          <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 8 }}>
            local cost
          </Eyebrow>
          <div style={{ fontFamily: FONT.mono, fontSize: 24, color: CC.frost }}>
            ${s.cost.toFixed(2)}
          </div>
        </div>
        <div style={{ background: CC.ink1, padding: '18px 22px' }}>
          <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 8 }}>
            equivalent hosted api
          </Eyebrow>
          <div style={{ fontFamily: FONT.mono, fontSize: 24, color: CC.frostSoft }}>
            ${cloudEquiv.toFixed(2)}
          </div>
        </div>
        <div style={{ background: CC.ink1, padding: '18px 22px' }}>
          <Eyebrow style={{ color: CC.green, fontSize: 9.5, marginBottom: 8 }}>avoided spend</Eyebrow>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span style={{ fontFamily: FONT.mono, fontSize: 24, color: CC.green }}>
              ${saved.toFixed(2)}
            </span>
            <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.green }}>
              ▼ {((saved / cloudEquiv) * 100).toFixed(0)}%
            </span>
          </div>
        </div>
      </div>

      <SectionHead num="01" title="Consumption over time" />
      <Panel title="cost — accrued per bucket">
        <TimeChart
          data={chartData}
          valueKey="cost"
          range={range}
          height={216}
          color={CC.cyanBright}
          label="cost"
          unit=""
          fmt={(v) => '$' + v.toFixed(v < 0.1 ? 3 : 2)}
          fmtX={(t) => OBS.fmtTime(t, range)}
        />
      </Panel>

      <SectionHead num="02" title="By model" />
      <Panel pad={0}>
        <Table
          head={[
            { label: 'model' },
            { label: 'tokens', align: 'right' },
            { label: '$/M', align: 'right' },
            { label: 'share' },
            { label: 'cost', align: 'right' },
          ]}
        >
          {models.map((m) => (
            <tr key={m.id} className="obs-tr">
              <td style={td}>
                <ModelDot color={m.color} name={`${m.name} ${m.params}`} sub={m.quant} />
              </td>
              <td style={{ ...tdMono, textAlign: 'right' }}>{fmtNum(m.tokensIn + m.tokensOut)}</td>
              <td style={{ ...tdMono, textAlign: 'right', color: CC.frostFaint }}>
                ${(m.cost / ((m.tokensIn + m.tokensOut) / 1e6) || 0).toFixed(2)}
              </td>
              <td style={{ ...td, width: '32%' }}>
                <BarRow value={m.cost} max={maxCost} color={m.color} />
              </td>
              <td style={{ ...tdMono, textAlign: 'right', color: CC.frost }}>
                ${m.cost.toFixed(2)}
              </td>
            </tr>
          ))}
        </Table>
      </Panel>
    </div>
  );
}
