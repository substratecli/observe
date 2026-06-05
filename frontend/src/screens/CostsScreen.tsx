/* ============================================================
   Substrate Observe — CostsScreen
   Faithful port of the prototype's CostsScreen: a KPI row
   (consumption, blended rate, energy, projected/mo), a green
   "avoided spend" savings callout, a consumption-over-time
   TimeChart, and a per-model cost Table. Colours/fonts flow from
   the design tokens — no hardcoded hex.

   Real data from GET /costs/summary; falls back to mock when
   backend is unavailable or no data exists for the window.
   ============================================================ */
import { useState, useEffect, useMemo, type CSSProperties, type ReactNode } from 'react';
import { CC, FONT, MODEL_COLORS } from '../lib/tokens';
import { fmtNum } from '../lib/format';
import { api, type CostSummary } from '../lib/api';
import OBS, { type RangeKey, type ModelStat, type SeriesPoint } from '../lib/mockData';
import { useApp } from '../app/AppContext';
import { Eyebrow, Panel, Table, ModelDot } from '../components';
import { TimeChart, BarRow } from '../components/charts';
import type { TimePoint } from '../components/charts';
import MockBadge from '../components/states/MockBadge';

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

export default function CostsScreen() {
  const { range } = useApp();

  // ---- real data from API ---
  const [costData, setCostData] = useState<CostSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState<unknown>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setApiError(null);

    api.costsSummary(range).then((data) => {
      if (cancelled) return;
      setCostData(data);
      setLoading(false);
    }).catch((err: unknown) => {
      if (cancelled) return;
      console.warn('CostsScreen: failed to load real data, falling back to mock', err);
      setApiError(err);
      setLoading(false);
    });

    return () => { cancelled = true; };
  }, [range]);

  // ---- mock data (fallback) ---
  const mockSeries: SeriesPoint[] = OBS.buildSeries(range);
  const mockSummary = OBS.summary(range);
  const mockModels = useMemo<ModelStat[]>(
    () => OBS.modelStats(range).sort((a, b) => b.cost - a.cost),
    [range],
  );

  const isRealMode = !apiError && !loading && costData !== null && (costData.totalReqs > 0 || costData.totalSpend > 0);

  // ---- derived values (real or mock) ---
  const totalSpend = isRealMode ? costData!.totalSpend : mockSummary.cost;
  const totalTokensIn = isRealMode ? costData!.tokensIn : mockSummary.tokensIn;
  const totalTokensOut = isRealMode ? costData!.tokensOut : mockSummary.tokensOut;
  const totalTokens = totalTokensIn + totalTokensOut;
  const maxCost = isRealMode
    ? Math.max(...(costData!.models.map(m => m.spend)), 0.01)
    : Math.max(...mockModels.map(m => m.cost), 0.01);

  const monthMult: Record<RangeKey, number> = { '1h': 720, '24h': 30, '7d': 4.3, '30d': 1 };
  const kwh = (totalTokens / 1e6) * 0.31;
  const gpuHours = (isRealMode ? costData!.timeSeries.length : mockSeries.length) * (OBS.RANGES[range].stepMs / 3.6e6) * 0.72;
  const cloudEquiv = (totalTokens / 1e6) * 3.1;
  const saved = cloudEquiv - totalSpend;

  const kpis: KpiItem[] = [
    { label: 'consumption', value: '$' + totalSpend.toFixed(2), sub: OBS.RANGES[range].label },
    {
      label: 'blended rate',
      value: '$' + (totalSpend / (totalTokens / 1e6) || 0).toFixed(2),
      sub: 'per M tokens',
    },
    { label: 'energy', value: kwh.toFixed(1), unit: 'kWh', sub: gpuHours.toFixed(0) + ' gpu-hours' },
    { label: 'projected / mo', value: '$' + (totalSpend * monthMult[range]).toFixed(0), sub: 'at current rate' },
  ];

  // Chart data: real time-series or mock
  const chartData: TimePoint[] = isRealMode
    ? costData!.timeSeries.map(p => ({ t: p.t * 1000, cost: p.spend } as TimePoint))
    : mockSeries.map(p => ({ t: p.t, cost: p.cost } as TimePoint));

  // Per-model table rows
  interface ModelRow {
    key: string;
    color: string;
    name: string;
    sub: string | undefined;
    tokens: number;
    cost: number;
  }
  const modelRows: ModelRow[] = isRealMode
    ? costData!.models.map((m, idx) => ({
        key: m.model,
        color: MODEL_COLORS[idx % MODEL_COLORS.length],
        name: m.model,
        sub: undefined,
        tokens: m.tokensIn + m.tokensOut,
        cost: m.spend,
      }))
    : mockModels.map(m => ({
        key: m.id,
        color: m.color,
        name: `${m.name} ${m.params}`,
        sub: m.quant,
        tokens: m.tokensIn + m.tokensOut,
        cost: m.cost,
      }));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* mock/fallback notice */}
      {!isRealMode && !loading && (
        <div role="status" style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '12px 16px', background: CC.ink2, borderLeft: `3px solid ${CC.amber}`, border: `1px solid ${CC.ruleSoft}`, borderLeftWidth: 3, borderLeftColor: CC.amber }}>
          <MockBadge title="placeholder data" style={{ marginTop: 2 }} />
          <span style={{ fontFamily: FONT.mono, fontSize: 11.5, color: CC.frostSoft }}>
            {apiError ? 'Could not reach the backend — showing placeholder cost data.' : 'No cost data found for this time range. Showing placeholder data.'}
          </span>
        </div>
      )}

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
            ${totalSpend.toFixed(2)}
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
          {modelRows.map((row) => (
            <tr key={row.key} className="obs-tr">
              <td style={td}>
                <ModelDot color={row.color} name={row.name} sub={row.sub} />
              </td>
              <td style={{ ...tdMono, textAlign: 'right' }}>{fmtNum(row.tokens)}</td>
              <td style={{ ...tdMono, textAlign: 'right', color: CC.frostFaint }}>
                ${(row.cost / ((row.tokens) / 1e6) || 0).toFixed(2)}
              </td>
              <td style={{ ...td, width: '32%' }}>
                <BarRow value={row.cost} max={maxCost} color={row.color} />
              </td>
              <td style={{ ...tdMono, textAlign: 'right', color: CC.frost }}>
                ${row.cost.toFixed(2)}
              </td>
            </tr>
          ))}
        </Table>
      </Panel>
    </div>
  );
}

