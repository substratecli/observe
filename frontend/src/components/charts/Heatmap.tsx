/* ============================================================
   Substrate Observe — Heatmap
   7×24 activity grid (days × hours). Colour lerps ink → cyan by
   value (0..1). Day labels (Mon..Sun), hour labels at 0/6/12/18/23.
   Hover outline + tooltip (day · HH:00, load %).

   NOTE: the colour lerp endpoints are the numeric RGB values of the
   --ink and --cyan design tokens. CSS custom properties cannot be
   interpolated inside an SVG fill, so the gradient is computed in JS
   from those token values (no standalone hex literals used elsewhere).
   ============================================================ */
import { useState } from 'react';
import { CC } from '../../lib/tokens';
import { useMeasure } from './internal';
import Tooltip, { ttipRow, ttipTime } from './Tooltip';

export interface HeatmapProps {
  /** 7 rows (days) × 24 cols (hours), each value normalised 0..1. */
  grid: number[][];
  height?: number;
}

type HoverCell = [number, number, number]; // [day, hour, value]

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export default function Heatmap({ grid, height = 170 }: HeatmapProps) {
  const [ref, w] = useMeasure();
  const padL = 34;
  const padT = 16;
  const padB = 4;
  const cols = 24;
  const rows = 7;
  const cw = Math.max(6, (w - padL) / cols);
  const ch = Math.max(8, (height - padT - padB) / rows);
  const [hi, setHi] = useState<HoverCell | null>(null);

  const lerp = (v: number): string => {
    // --ink → --cyan
    const a = [10, 19, 32];
    const b = [91, 200, 240];
    const c = a.map((xv, i) => Math.round(xv + (b[i] - xv) * Math.min(1, v)));
    return `rgb(${c[0]},${c[1]},${c[2]})`;
  };

  return (
    <div ref={ref} style={{ position: 'relative', width: '100%' }}>
      <svg width={w} height={height} style={{ display: 'block' }}>
        {[0, 6, 12, 18, 23].map((h) => (
          <text
            key={h}
            x={padL + h * cw + cw / 2}
            y={11}
            textAnchor="middle"
            fontFamily="var(--font-mono)"
            fontSize="9"
            fill={CC.frostDim}
          >
            {String(h).padStart(2, '0')}
          </text>
        ))}
        {grid.map((row, d) => (
          <g key={d}>
            <text
              x={padL - 8}
              y={padT + d * ch + ch / 2 + 3}
              textAnchor="end"
              fontFamily="var(--font-mono)"
              fontSize="9"
              fill={CC.frostDim}
            >
              {DAYS[d]}
            </text>
            {row.map((v, h) => (
              <rect
                key={h}
                x={padL + h * cw + 0.5}
                y={padT + d * ch + 0.5}
                width={cw - 1}
                height={ch - 1}
                fill={lerp(v)}
                stroke={hi && hi[0] === d && hi[1] === h ? CC.frost : 'transparent'}
                strokeWidth="1"
                onMouseEnter={() => setHi([d, h, v])}
                onMouseLeave={() => setHi(null)}
              />
            ))}
          </g>
        ))}
      </svg>
      {hi && (
        <Tooltip x={padL + hi[1] * cw + cw / 2} containerW={w} top={padT}>
          <div style={ttipTime}>
            {DAYS[hi[0]]} · {String(hi[1]).padStart(2, '0')}:00
          </div>
          <div style={ttipRow}>
            <span style={{ color: CC.cyan }}>load</span>
            <b>{Math.round(hi[2] * 100)}%</b>
          </div>
        </Tooltip>
      )}
    </div>
  );
}
