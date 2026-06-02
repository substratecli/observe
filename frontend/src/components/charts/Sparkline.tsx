/* ============================================================
   Substrate Observe — Sparkline
   Tiny inline trend, no axes. Responsive by default (fills the
   container); pass a numeric `width` to pin it (e.g. table cells).
   ============================================================ */
import { CC } from '../../lib/tokens';
import { useMeasure } from './internal';

export interface SparklineProps {
  data: number[];
  /** Fixed width (px). `null`/omitted ⇒ fill container responsively. */
  width?: number | null;
  height?: number;
  color?: string;
  fill?: boolean;
  strokeW?: number;
}

export default function Sparkline({
  data,
  width = null,
  height = 32,
  color = CC.cyan,
  fill = true,
  strokeW = 1.4,
}: SparklineProps) {
  const [ref, mw] = useMeasure();
  const w = width != null ? width : mw;
  const max = Math.max(...data, 0.0001);
  const min = Math.min(...data, 0);
  const rng = max - min || 1;
  const x = (i: number): number => (i / (data.length - 1)) * w;
  const y = (v: number): number => height - 2 - ((v - min) / rng) * (height - 4);
  const line = data
    .map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`)
    .join(' ');

  const svg = (
    <svg width={w} height={height} style={{ display: 'block', overflow: 'visible' }}>
      {fill && (
        <path d={`${line} L${w},${height} L0,${height} Z`} fill={color} fillOpacity="0.12" />
      )}
      <path
        d={line}
        fill="none"
        stroke={color}
        strokeWidth={strokeW}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );

  if (width != null) return svg;
  return (
    <div ref={ref} style={{ width: '100%' }}>
      {svg}
    </div>
  );
}
