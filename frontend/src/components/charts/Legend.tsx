/* ============================================================
   Substrate Observe — Legend
   Small square swatch + mono label. Ported from screens-monitor.jsx.
   ============================================================ */
import { CC } from '../../lib/tokens';

export interface LegendProps {
  /** Swatch colour. */
  c: string;
  /** Label text. */
  t: string;
}

export default function Legend({ c, t }: LegendProps) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        fontFamily: 'var(--font-mono)',
        fontSize: 10.5,
        color: CC.frostFaint,
      }}
    >
      <span style={{ width: 10, height: 10, background: c }} />
      {t}
    </span>
  );
}
