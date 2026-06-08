/* ============================================================
   Substrate Observe — TimeChart
   Single-series area + line over a time x-axis. Hairline grid,
   mono y-labels, 5 x-labels, gradient area fill, crosshair + dot
   + floating Tooltip on hover. Padding/strokes match the prototype.
   ============================================================ */
import { LinearGradient } from '@visx/gradient';
import { CC } from '../../lib/tokens';
import { fmtNum, niceMax } from '../../lib/format';
import { defaultFmtTime, useHoverIndex, useMeasure } from './internal';
import type { FmtTime } from './internal';
import Tooltip, { ttipRow, ttipTime } from './Tooltip';

/** One time-series sample: a timestamp `t` plus arbitrary numeric keys. */
export type TimePoint = Record<string, number> & { t: number };

export interface TimeChartProps {
  data: TimePoint[];
  /** Key in each datum to plot. */
  valueKey: string;
  height?: number;
  color?: string;
  area?: boolean;
  /** Y-axis / tooltip value formatter. */
  fmt?: (n: number) => string;
  unit?: string;
  /** Range key (e.g. "1h" | "24h" | "7d" | "30d"), forwarded to `fmtX`. */
  range: string;
  /** Tooltip series label (falls back to `valueKey`). */
  label?: string;
  yTicks?: number;
  /** X-axis time label formatter; defaults to a local hh:mm formatter. */
  fmtX?: FmtTime;
  /** Optional second series rendered as a line (no area) — for comparison overlays. */
  series2Key?: string;
  color2?: string;
  label2?: string;
  /** When true and series2Key is set, tooltip shows a third "avoided" row = series2 − series1 */
  showDiff?: boolean;
  diffLabel?: string;
}

export default function TimeChart({
  data,
  valueKey,
  height = 220,
  color = CC.cyan,
  area = true,
  fmt = fmtNum,
  unit = '',
  range,
  label = '',
  yTicks = 4,
  fmtX = defaultFmtTime,
  series2Key,
  color2 = '#6fa8dc',
  label2 = '',
  showDiff = false,
  diffLabel = 'avoided',
}: TimeChartProps) {
  const [ref, w] = useMeasure();
  const padL = 46;
  const padR = 14;
  const padT = 14;
  const padB = 22;
  const plotW = Math.max(10, w - padL - padR);
  const plotH = height - padT - padB;
  const count = data.length;
  const [hi, onMove, onLeave] = useHoverIndex(plotW, padL, count);

  // Guard: need at least 2 points to draw a meaningful chart.
  if (count < 2) {
    return (
      <div
        ref={ref}
        style={{
          height,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontFamily: 'var(--font-mono)',
          fontSize: 12,
          color: CC.frostDim,
        }}
      >
        no data
      </div>
    );
  }

  const vals = data.map((d) => d[valueKey]);
  const vals2 = series2Key ? data.map((d) => d[series2Key] ?? 0) : [];
  const allVals = series2Key ? [...vals, ...vals2] : vals;
  const maxV = niceMax(Math.max(...allVals, 0.0001) * 1.08);
  const x = (i: number): number => padL + (i / (count - 1)) * plotW;
  const y = (v: number): number => padT + plotH - (v / maxV) * plotH;

  const line = vals
    .map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`)
    .join(' ');
  const fill = `${line} L${x(count - 1).toFixed(1)},${(padT + plotH).toFixed(1)} L${x(0).toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
  const gid = 'g' + valueKey + range;

  const line2 = series2Key
    ? vals2.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')
    : '';

  const gridVals = Array.from({ length: yTicks + 1 }, (_, i) => (maxV / yTicks) * i);
  const xLabelIdxs = [
    0,
    Math.floor(count / 4),
    Math.floor(count / 2),
    Math.floor((3 * count) / 4),
    count - 1,
  ];

  return (
    <div ref={ref} style={{ position: 'relative', width: '100%' }}>
      <svg
        width={w}
        height={height}
        style={{ display: 'block', cursor: 'crosshair' }}
        onMouseMove={onMove}
        onMouseLeave={onLeave}
      >
        <LinearGradient
          id={gid}
          from={color}
          to={color}
          fromOpacity={0.16}
          toOpacity={0}
          x1="0"
          y1="0"
          x2="0"
          y2="1"
        />
        {gridVals.map((gv, i) => (
          <g key={i}>
            <line
              x1={padL}
              x2={w - padR}
              y1={y(gv)}
              y2={y(gv)}
              stroke={CC.ruleSoft}
              strokeWidth="1"
            />
            <text
              x={padL - 8}
              y={y(gv) + 3.5}
              textAnchor="end"
              fontFamily="var(--font-mono)"
              fontSize="10"
              fill={CC.frostDim}
            >
              {fmt(gv)}
            </text>
          </g>
        ))}
        {xLabelIdxs.map((i, k) => (
          <text
            key={k}
            x={x(i)}
            y={height - 6}
            textAnchor={
              k === 0 ? 'start' : k === xLabelIdxs.length - 1 ? 'end' : 'middle'
            }
            fontFamily="var(--font-mono)"
            fontSize="10"
            fill={CC.frostDim}
          >
            {fmtX(data[i].t, range)}
          </text>
        ))}
        {area && <path d={fill} fill={`url(#${gid})`} />}
        {line2 && (
          <path
            d={line2}
            fill="none"
            stroke={color2}
            strokeWidth="1.6"
            strokeLinejoin="round"
            strokeDasharray="5 3"
          />
        )}
        <path
          d={line}
          fill="none"
          stroke={color}
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        {hi != null && (
          <g>
            <line
              x1={x(hi)}
              x2={x(hi)}
              y1={padT}
              y2={padT + plotH}
              stroke={color}
              strokeWidth="1"
              strokeDasharray="2 3"
              opacity="0.7"
            />
            <circle
              cx={x(hi)}
              cy={y(vals[hi])}
              r="3.2"
              fill={CC.ink}
              stroke={color}
              strokeWidth="1.6"
            />
            {series2Key && vals2[hi] != null && (
              <circle
                cx={x(hi)}
                cy={y(vals2[hi])}
                r="2.8"
                fill={CC.ink}
                stroke={color2}
                strokeWidth="1.4"
              />
            )}
          </g>
        )}
      </svg>
      {hi != null && (
        <Tooltip x={x(hi)} containerW={w} top={padT + 2}>
          <div style={ttipTime}>{fmtX(data[hi].t, range)}</div>
          {/* Show hosted (series2) first since it's the larger value */}
          {series2Key && vals2[hi] != null && (
            <div style={ttipRow}>
              <span style={{ color: color2 }}>{label2 || series2Key}</span>
              <b>{fmt(vals2[hi])}{unit}</b>
            </div>
          )}
          <div style={ttipRow}>
            <span style={{ color }}>{label || valueKey}</span>
            <b>{fmt(vals[hi])}{unit}</b>
          </div>
          {showDiff && series2Key && vals2[hi] != null && (
            <div style={{ ...ttipRow, borderTop: '1px solid rgba(255,255,255,0.08)', marginTop: 3, paddingTop: 3 }}>
              <span style={{ color: CC.green }}>{diffLabel}</span>
              <b style={{ color: CC.green }}>{fmt(Math.max(0, vals2[hi] - vals[hi]))}{unit}</b>
            </div>
          )}
        </Tooltip>
      )}
    </div>
  );
}
