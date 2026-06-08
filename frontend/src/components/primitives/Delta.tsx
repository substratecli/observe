import { CC, FONT } from '../../lib/tokens';

/* ---- delta indicator (arrow + pct, colored by whether up is good) ---- */
export interface DeltaProps {
  value: number | null | undefined;
  goodUp?: boolean;
  suffix?: string;
}

export default function Delta({ value, goodUp = true, suffix = '' }: DeltaProps) {
  if (value == null || isNaN(value)) return null;
  const up = value >= 0;
  const good = goodUp ? up : !up;
  const col = Math.abs(value) < 0.005 ? CC.frostFaint : good ? CC.green : CC.rust;
  const glyph = Math.abs(value) < 0.005 ? '·' : up ? '▲' : '▼';
  return (
    <span
      style={{
        fontFamily: FONT.mono,
        fontSize: 11,
        color: col,
        fontWeight: 600,
        letterSpacing: '0.02em',
      }}
    >
      {glyph} {Math.abs(value * 100).toFixed(1)}%{suffix}
    </span>
  );
}
