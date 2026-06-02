/* ============================================================
   Substrate Observe — PercentileBar
   p50 (cyan) / p95 (amber) / p99 (rust) horizontal bars.
   Label width 26 left, value width 56 right, mono throughout.
   ============================================================ */
import { CC } from '../../lib/tokens';
import { fmtNum } from '../../lib/format';

export interface PercentileBarProps {
  p50: number;
  p95: number;
  p99: number;
  max: number;
  unit?: string;
}

export default function PercentileBar({ p50, p95, p99, max, unit = '' }: PercentileBarProps) {
  const pct = (v: number): string => `${Math.min(100, (v / max) * 100)}%`;
  const rows: Array<[string, number, string]> = [
    ['p50', p50, CC.cyan],
    ['p95', p95, CC.amber],
    ['p99', p99, CC.rust],
  ];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {rows.map(([k, v, c]) => (
        <div key={k} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span
            style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: CC.frostFaint, width: 26 }}
          >
            {k}
          </span>
          <div style={{ flex: 1, background: CC.ruleSoft, height: 6, position: 'relative' }}>
            <div style={{ position: 'absolute', inset: 0, width: pct(v), background: c }} />
          </div>
          <span
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 11,
              color: CC.frost,
              width: 56,
              textAlign: 'right',
            }}
          >
            {fmtNum(v)}
            {unit}
          </span>
        </div>
      ))}
    </div>
  );
}
