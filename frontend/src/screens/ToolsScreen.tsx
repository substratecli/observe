/* ============================================================
   Substrate Observe — ToolsScreen
   Tool usage analytics from PostgreSQL (Phase 5).
   Falls back to mock data when DB is unavailable.
   ============================================================ */
import { useMemo, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Kpi, Panel, Table } from '../components';
import { BarRow, Sparkline } from '../components/charts';
import { CC, FONT } from '../lib/tokens';
import { fmtInt } from '../lib/format';
import { useApp } from '../app/AppContext';
import { api, type ToolAnalyticsEntry, type ToolAnalyticsResponse } from '../lib/api';
import { toolStats as mockToolStats, type RangeKey } from '../lib/mockData';

/* ---- shared table-cell styles (mirrors prototype td / tdMono) ---- */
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

/* ---- section head (inline; matches prototype SectionHead) ---- */
function SectionHead({ num, title }: { num: string; title: ReactNode }) {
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
    </div>
  );
}

interface ToolRow extends ToolAnalyticsEntry {
  spark: number[];
}

function generateSpark(calls: number): number[] {
  return Array.from({ length: 14 }, () => Math.max(0, gauss(calls / 14, calls / 40)));
}

// Simple seeded-ish generator for fallback sparklines
function gauss(mean: number, sd: number): number {
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export default function ToolsScreen() {
  const { range } = useApp();
  const [data, setData] = useState<ToolAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    api.tools(range as RangeKey, { nowMs: Date.now() })
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setLoading(false);
        }
      })
      .catch((err) => {
        // Database unavailable — fall back to mock data with badge
        if (!cancelled && err.status === 503) {
          const mockTools = mockToolStats(range as RangeKey);
          setData({
            from: '',
            to: '',
            data_source: 'unavailable',
            tools: mockTools.map((t) => ({
              name: t.name,
              call_count: t.calls,
              total_tokens_used: 0,
              errors: t.errors,
              success_rate: t.success,
            })),
            totals: {
              call_count: mockTools.reduce((a, t) => a + t.calls, 0),
              total_tokens_used: 0,
              error_rate: 0,
            },
          });
          setError('Database unavailable — showing cached data');
          setLoading(false);
        } else if (!cancelled) {
          setError(err.message);
          setLoading(false);
        }
      });

    return () => { cancelled = true; };
  }, [range]);

  const tools: ToolRow[] = useMemo(() => {
    if (!data || !data.tools) return [];
    return data.tools.map((t) => ({
      ...t,
      // Prefer the real per-tool bucketed series from the backend; fall back to
      // a synthetic sparkline only when trend data is absent (e.g. mock path).
      spark: t.trend && t.trend.length > 0 ? t.trend : generateSpark(t.call_count),
    })).sort((a, b) => b.call_count - a.call_count);
  }, [data]);

  const maxCalls = useMemo(() => Math.max(...tools.map((t) => t.call_count), 1), [tools]);
  const totalCalls = useMemo(() => tools.reduce((a, t) => a + t.call_count, 0), [tools]);
  const totalErr = useMemo(() => tools.reduce((a, t) => a + t.errors, 0), [tools]);
  const avgSuccess = totalCalls ? 1 - totalErr / totalCalls : 1;

  if (loading) {
    return <div style={{ padding: 24, textAlign: 'center', color: CC.frostSoft }}>Loading tool analytics…</div>;
  }

  const kpis: ReadonlyArray<{ label: string; value: string; unit?: string }> = [
    { label: 'tool calls', value: fmtInt(totalCalls) },
    { label: 'distinct tools', value: String(tools.length) },
    { label: 'success rate', value: (avgSuccess * 100).toFixed(1), unit: '%' },
    { label: 'failed calls', value: fmtInt(totalErr) },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {error && (
        <div style={{
          padding: '8px 14px',
          background: `${CC.frostSoft}15`,
          borderLeft: `3px solid ${CC.amber}`,
          color: CC.frostSoft,
          fontSize: 13,
          fontFamily: FONT.mono,
        }}>
          ⚠ {error}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 1 }}>
        {kpis.map((k) => (
          <Kpi key={k.label} label={k.label} value={k.value} unit={k.unit} />
        ))}
      </div>

      <SectionHead num="01" title="Tool invocation ranking" />
      <Panel pad={0}>
        <Table
          head={[
            { label: 'tool' },
            { label: 'calls', align: 'right' },
            { label: 'volume' },
            { label: 'success', align: 'right' },
            { label: 'trend' },
          ]}
        >
          {tools.map((t) => (
            <tr key={t.name} className="obs-tr">
              <td style={{ ...tdMono, color: CC.frost }}>{t.name}</td>
              <td style={{ ...tdMono, textAlign: 'right' }}>{fmtInt(t.call_count)}</td>
              <td style={{ ...td, width: '26%' }}>
                <BarRow value={t.call_count} max={maxCalls} color={CC.cyan} />
              </td>
              <td
                style={{
                  ...tdMono,
                  textAlign: 'right',
                  color: (t.success_rate ?? 1) > 0.95 ? CC.green : (t.success_rate ?? 1) > 0.9 ? CC.amber : CC.rust,
                }}
              >
                {((t.success_rate ?? 1) * 100).toFixed(1)}%
              </td>
              <td style={{ ...td, width: 90 }}>
                <Sparkline data={t.spark} width={80} height={24} color={CC.steel} fill={false} />
              </td>
            </tr>
          ))}
        </Table>
      </Panel>
    </div>
  );
}
