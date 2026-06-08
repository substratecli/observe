import type { ReactNode } from 'react';
import { CC, FONT } from '../../lib/tokens';
import Eyebrow from './Eyebrow';
import Delta from './Delta';

/* ---- KPI card ---- */
export interface KpiProps {
  label: ReactNode;
  value: ReactNode;
  unit?: string;
  delta?: number | null;
  goodUp?: boolean;
  /** Optional sparkline node rendered beneath the value (chart owned elsewhere). */
  spark?: ReactNode;
  /** Retained for API parity with the prototype's Sparkline colour. */
  sparkColor?: string;
  sub?: ReactNode;
  big?: boolean;
}

export default function Kpi({
  label,
  value,
  unit = '',
  delta,
  goodUp = true,
  spark,
  sub,
  big = false,
}: KpiProps) {
  return (
    <div
      style={{
        background: CC.ink1,
        border: `1px solid ${CC.rule}`,
        padding: '16px 18px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        minWidth: 0,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <Eyebrow style={{ color: CC.frostFaint, fontSize: 10 }}>{label}</Eyebrow>
        {delta != null && <Delta value={delta} goodUp={goodUp} />}
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
        <span
          style={{
            fontFamily: FONT.mono,
            fontSize: big ? 38 : 30,
            fontWeight: 600,
            color: CC.frost,
            letterSpacing: '-0.01em',
            lineHeight: 1,
          }}
        >
          {value}
        </span>
        {unit && (
          <span style={{ fontFamily: FONT.mono, fontSize: 13, color: CC.frostFaint }}>
            {unit}
          </span>
        )}
      </div>
      {spark ? (
        spark
      ) : sub ? (
        <div style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostFaint }}>{sub}</div>
      ) : null}
    </div>
  );
}
