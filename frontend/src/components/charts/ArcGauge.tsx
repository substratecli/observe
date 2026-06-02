/* ============================================================
   Substrate Observe — ArcGauge
   Custom 270° radial gauge (visx has no gauge primitive).
   Sweep 0.75π → 2.25π. Colour shifts amber > 0.75, rust > 0.9.
   Centre value (mono 26) + unit tspan + optional sub label.
   ============================================================ */
import { CC } from '../../lib/tokens';

export interface ArcGaugeProps {
  value: number;
  max?: number;
  size?: number;
  unit?: string;
  color?: string;
  sub?: string;
}

export default function ArcGauge({
  value,
  max = 100,
  size = 150,
  unit = '%',
  color = CC.cyan,
  sub = '',
}: ArcGaugeProps) {
  const r = size / 2 - 12;
  const cx = size / 2;
  const cy = size / 2;
  const start = Math.PI * 0.75;
  const end = Math.PI * 2.25; // 270° sweep
  const frac = Math.min(1, value / max);
  const ang = start + (end - start) * frac;
  const pol = (a: number, rad: number): [number, number] => [
    cx + rad * Math.cos(a),
    cy + rad * Math.sin(a),
  ];
  const arc = (a0: number, a1: number): string => {
    const [x0, y0] = pol(a0, r);
    const [x1, y1] = pol(a1, r);
    const large = a1 - a0 > Math.PI ? 1 : 0;
    return `M${x0.toFixed(1)},${y0.toFixed(1)} A${r},${r} 0 ${large} 1 ${x1.toFixed(1)},${y1.toFixed(1)}`;
  };
  const col = frac > 0.9 ? CC.rust : frac > 0.75 ? CC.amber : color;

  return (
    <svg width={size} height={size} style={{ display: 'block' }}>
      <path d={arc(start, end)} fill="none" stroke={CC.rule} strokeWidth="8" />
      <path d={arc(start, ang)} fill="none" stroke={col} strokeWidth="8" strokeLinecap="butt" />
      <text
        x={cx}
        y={cy - 2}
        textAnchor="middle"
        fontFamily="var(--font-mono)"
        fontSize="26"
        fontWeight="600"
        fill={CC.frost}
      >
        {Math.round(value)}
        <tspan fontSize="13" fill={CC.frostFaint}>
          {unit}
        </tspan>
      </text>
      {sub && (
        <text
          x={cx}
          y={cy + 18}
          textAnchor="middle"
          fontFamily="var(--font-mono)"
          fontSize="10"
          fill={CC.frostFaint}
        >
          {sub}
        </text>
      )}
    </svg>
  );
}
