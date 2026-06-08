/* ============================================================
   Substrate Observe — Histogram
   Vertical bars (e.g. TTFT distribution). Hover highlights the bar
   and shows a tooltip (lo–hi ms · count). X-labels every other bin;
   'ms' label bottom-right.
   ============================================================ */
import { useState } from 'react';
import { CC } from '../../lib/tokens';
import { fmtInt } from '../../lib/format';
import { useMeasure } from './internal';
import Tooltip, { ttipRow, ttipTime } from './Tooltip';

/** One histogram bucket. `hi === null` marks an open-ended (+) bucket. */
export interface HistogramBin {
  lo: number;
  hi: number | null;
  count: number;
}

export interface HistogramProps {
  bins: HistogramBin[];
  height?: number;
  color?: string;
}

export default function Histogram({ bins, height = 180, color = CC.cyan }: HistogramProps) {
  const [ref, w] = useMeasure();
  const padL = 8;
  const padR = 8;
  const padT = 10;
  const padB = 26;
  const plotW = Math.max(10, w - padL - padR);
  const plotH = height - padT - padB;
  const max = Math.max(...bins.map((b) => b.count), 1);
  const bw = plotW / bins.length;
  const [hi, setHi] = useState<number | null>(null);

  return (
    <div ref={ref} style={{ position: 'relative', width: '100%' }}>
      <svg width={w} height={height} style={{ display: 'block' }}>
        {bins.map((b, i) => {
          const bh = (b.count / max) * plotH;
          const bx = padL + i * bw;
          return (
            <g key={i} onMouseEnter={() => setHi(i)} onMouseLeave={() => setHi(null)}>
              <rect x={bx} y={padT} width={bw} height={plotH} fill="transparent" />
              <rect
                x={bx + 1.5}
                y={padT + plotH - bh}
                width={bw - 3}
                height={bh}
                fill={hi === i ? CC.cyanBright : color}
                fillOpacity={hi === i ? 0.9 : 0.55}
                stroke={color}
                strokeOpacity="0.6"
              />
              {i % 2 === 0 && (
                <text
                  x={bx + bw / 2}
                  y={height - 10}
                  textAnchor="middle"
                  fontFamily="var(--font-mono)"
                  fontSize="9"
                  fill={CC.frostDim}
                >
                  {b.lo}
                </text>
              )}
            </g>
          );
        })}
        <text
          x={w - padR}
          y={height - 10}
          textAnchor="end"
          fontFamily="var(--font-mono)"
          fontSize="9"
          fill={CC.frostDim}
        >
          ms
        </text>
      </svg>
      {hi != null && (
        <Tooltip x={padL + hi * bw + bw / 2} containerW={w} top={padT}>
          <div style={ttipTime}>
            {bins[hi].lo}
            {bins[hi].hi ? `–${bins[hi].hi}` : '+'} ms
          </div>
          <div style={ttipRow}>
            <span style={{ color: CC.cyan }}>requests</span>
            <b>{fmtInt(bins[hi].count)}</b>
          </div>
        </Tooltip>
      )}
    </div>
  );
}
