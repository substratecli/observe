/* ============================================================
   Substrate Observe — StackedTokens
   Stacked area: tokensIn (bottom) + tokensOut (top). Hairline
   grid, hover vertical guide + tooltip (out / in). padL 48.
   ============================================================ */
import { CC } from '../../lib/tokens';
import { fmtInt, fmtNum, niceMax } from '../../lib/format';
import { defaultFmtTime, useHoverIndex, useMeasure } from './internal';
import type { FmtTime } from './internal';
import Tooltip, { ttipRow, ttipTime } from './Tooltip';

/** One stacked-token sample. */
export interface TokenPoint {
  t: number;
  tokensIn: number;
  tokensOut: number;
}

export interface StackedTokensProps {
  data: TokenPoint[];
  height?: number;
  /** Range key forwarded to `fmtX`. */
  range: string;
  /** X-axis time label formatter; defaults to a local hh:mm formatter. */
  fmtX?: FmtTime;
}

export default function StackedTokens({
  data,
  height = 240,
  range,
  fmtX = defaultFmtTime,
}: StackedTokensProps) {
  const [ref, w] = useMeasure();
  const padL = 48;
  const padR = 14;
  const padT = 14;
  const padB = 22;
  const plotW = Math.max(10, w - padL - padR);
  const plotH = height - padT - padB;
  const count = data.length;
  const [hi, onMove, onLeave] = useHoverIndex(plotW, padL, count);

  const totals = data.map((d) => d.tokensIn + d.tokensOut);
  const maxV = niceMax(Math.max(...totals, 1) * 1.08);
  const x = (i: number): number => padL + (i / (count - 1)) * plotW;
  const y = (v: number): number => padT + plotH - (v / maxV) * plotH;

  const band = (key: 'tokensIn' | 'tokensOut', baseKey?: 'tokensIn'): string => {
    const top = data.map((d) => y((baseKey ? d[baseKey] : 0) + d[key]));
    const bot = data.map((d) => y(baseKey ? d[baseKey] : 0));
    let p = '';
    top.forEach((ty, i) => {
      p += `${i ? 'L' : 'M'}${x(i).toFixed(1)},${ty.toFixed(1)} `;
    });
    for (let i = count - 1; i >= 0; i--) p += `L${x(i).toFixed(1)},${bot[i].toFixed(1)} `;
    return p + 'Z';
  };

  const grid = Array.from({ length: 5 }, (_, i) => (maxV / 4) * i);
  const xIdx = [0, Math.floor(count / 2), count - 1];

  return (
    <div ref={ref} style={{ position: 'relative', width: '100%' }}>
      <svg
        width={w}
        height={height}
        style={{ display: 'block', cursor: 'crosshair' }}
        onMouseMove={onMove}
        onMouseLeave={onLeave}
      >
        {grid.map((gv, i) => (
          <g key={i}>
            <line x1={padL} x2={w - padR} y1={y(gv)} y2={y(gv)} stroke={CC.ruleSoft} />
            <text
              x={padL - 8}
              y={y(gv) + 3.5}
              textAnchor="end"
              fontFamily="var(--font-mono)"
              fontSize="10"
              fill={CC.frostDim}
            >
              {fmtNum(gv)}
            </text>
          </g>
        ))}
        {xIdx.map((i, k) => (
          <text
            key={k}
            x={x(i)}
            y={height - 6}
            textAnchor={k === 0 ? 'start' : k === xIdx.length - 1 ? 'end' : 'middle'}
            fontFamily="var(--font-mono)"
            fontSize="10"
            fill={CC.frostDim}
          >
            {fmtX(data[i].t, range)}
          </text>
        ))}
        <path
          d={band('tokensIn')}
          fill={CC.cyanDeep}
          fillOpacity="0.45"
          stroke={CC.cyanDeep}
          strokeWidth="1"
        />
        <path
          d={band('tokensOut', 'tokensIn')}
          fill={CC.cyan}
          fillOpacity="0.28"
          stroke={CC.cyan}
          strokeWidth="1.4"
        />
        {hi != null && (
          <line
            x1={x(hi)}
            x2={x(hi)}
            y1={padT}
            y2={padT + plotH}
            stroke={CC.frost}
            strokeDasharray="2 3"
            opacity="0.5"
          />
        )}
      </svg>
      {hi != null && (
        <Tooltip x={x(hi)} containerW={w} top={padT + 2}>
          <div style={ttipTime}>{fmtX(data[hi].t, range)}</div>
          <div style={ttipRow}>
            <span style={{ color: CC.cyan }}>out</span>
            <b>{fmtInt(data[hi].tokensOut)}</b>
          </div>
          <div style={ttipRow}>
            <span style={{ color: CC.cyanBright }}>in</span>
            <b>{fmtInt(data[hi].tokensIn)}</b>
          </div>
        </Tooltip>
      )}
    </div>
  );
}
