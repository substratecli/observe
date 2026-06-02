/* ============================================================
   Substrate Observe — ToolsScreen
   Faithful TypeScript port of the prototype's ToolsScreen
   (docs/reference/prototype/js/screens-account.jsx).
   Tool usage: KPI row + ranked invocation table.
   ============================================================ */
import { useMemo, type CSSProperties, type ReactNode } from 'react';
import { Kpi, Panel, Table } from '../components';
import { BarRow, Sparkline } from '../components/charts';
import { CC, FONT } from '../lib/tokens';
import { fmtInt } from '../lib/format';
import { useApp } from '../app/AppContext';
import { toolStats, type ToolStat } from '../lib/mockData';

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

export default function ToolsScreen() {
  const { range } = useApp();
  const tools = useMemo<ToolStat[]>(() => toolStats(range), [range]);
  const maxCalls = Math.max(...tools.map((t) => t.calls), 1);
  const totalCalls = tools.reduce((a, t) => a + t.calls, 0);
  const totalErr = tools.reduce((a, t) => a + t.errors, 0);
  const avgSuccess = totalCalls ? 1 - totalErr / totalCalls : 1;

  const kpis: ReadonlyArray<{ label: string; value: string; unit?: string }> = [
    { label: 'tool calls', value: fmtInt(totalCalls) },
    { label: 'distinct tools', value: String(tools.length) },
    { label: 'success rate', value: (avgSuccess * 100).toFixed(1), unit: '%' },
    { label: 'failed calls', value: fmtInt(totalErr) },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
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
            { label: 'avg latency', align: 'right' },
            { label: 'trend' },
          ]}
        >
          {tools.map((t) => (
            <tr key={t.name} className="obs-tr">
              <td style={{ ...tdMono, color: CC.cyan }}>{t.name}()</td>
              <td style={{ ...tdMono, textAlign: 'right' }}>{fmtInt(t.calls)}</td>
              <td style={{ ...td, width: '26%' }}>
                <BarRow value={t.calls} max={maxCalls} color={CC.cyan} />
              </td>
              <td
                style={{
                  ...tdMono,
                  textAlign: 'right',
                  color: t.success > 0.95 ? CC.green : t.success > 0.9 ? CC.amber : CC.rust,
                }}
              >
                {(t.success * 100).toFixed(1)}%
              </td>
              <td style={{ ...tdMono, textAlign: 'right', color: CC.frostSoft }}>{t.latency}ms</td>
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
