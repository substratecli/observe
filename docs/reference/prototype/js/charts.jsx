/* ============================================================
   Substrate Observe — chart primitives (SVG, hand-built)
   Spare, hairline-ruled, cyan strokes, mono axis labels.
   No chart library. Hover guides + tooltips throughout.
   Exports to window at end of file.
   ============================================================ */
const { useState: useStateC, useRef: useRefC, useEffect: useEffectC, useLayoutEffect, useMemo: useMemoC } = React;

/* responsive width measurement */
function useMeasure() {
  const ref = useRefC(null);
  const [w, setW] = useStateC(640);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) setW(Math.max(120, e.contentRect.width));
    });
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

const CC = {
  cyan: "#5BC8F0", cyanBright: "#7DD9F5", cyanDeep: "#1E6A8C",
  frost: "#E6F2FD", frostSoft: "#A6BFD6", frostFaint: "#6E8AA6", frostDim: "#4A5F7A",
  rule: "#1F3148", ruleSoft: "#142036", ink: "#050911", ink1: "#0A1320", ink2: "#0F1B2C",
  rust: "#E07A4A", green: "#7BC97F", amber: "#E0B848", steel: "#607D8B",
};

function niceMax(v) {
  if (v <= 0) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / mag;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * mag;
}
function fmtNum(n) {
  if (n == null || isNaN(n)) return "—";
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (a >= 1e3) return (n / 1e3).toFixed(1) + "k";
  if (a >= 100) return Math.round(n).toString();
  if (a >= 10) return n.toFixed(1);
  return n.toFixed(2);
}
function fmtInt(n) { return Math.round(n).toLocaleString("en-US"); }

/* ---- shared hover hook for x-indexed series ---- */
function useHoverIndex(plotW, padL, count) {
  const [idx, setIdx] = useStateC(null);
  const onMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left - padL;
    const i = Math.round((x / plotW) * (count - 1));
    setIdx(Math.max(0, Math.min(count - 1, i)));
  };
  return [idx, onMove, () => setIdx(null)];
}

/* ============================================================
   LineChart / AreaChart — single series, time x-axis
   ============================================================ */
function TimeChart({ data, valueKey, height = 220, color = CC.cyan, area = true, fmt = fmtNum, unit = "", range = "1h", label = "", yTicks = 4 }) {
  const [ref, w] = useMeasure();
  const padL = 46, padR = 14, padT = 14, padB = 22;
  const plotW = Math.max(10, w - padL - padR);
  const plotH = height - padT - padB;
  const count = data.length;
  const [hi, onMove, onLeave] = useHoverIndex(plotW, padL, count);

  const vals = data.map((d) => d[valueKey]);
  const maxV = niceMax(Math.max(...vals, 0.0001) * 1.08);
  const x = (i) => padL + (i / (count - 1)) * plotW;
  const y = (v) => padT + plotH - (v / maxV) * plotH;

  const line = vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const fill = `${line} L${x(count - 1).toFixed(1)},${(padT + plotH).toFixed(1)} L${x(0).toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
  const gid = "g" + valueKey + range;

  const gridVals = Array.from({ length: yTicks + 1 }, (_, i) => (maxV / yTicks) * i);
  const xLabelIdxs = [0, Math.floor(count / 4), Math.floor(count / 2), Math.floor((3 * count) / 4), count - 1];

  return (
    <div ref={ref} style={{ position: "relative", width: "100%" }}>
      <svg width={w} height={height} style={{ display: "block", cursor: "crosshair" }}
        onMouseMove={onMove} onMouseLeave={onLeave}>
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.16" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        {gridVals.map((gv, i) => (
          <g key={i}>
            <line x1={padL} x2={w - padR} y1={y(gv)} y2={y(gv)} stroke={CC.ruleSoft} strokeWidth="1" />
            <text x={padL - 8} y={y(gv) + 3.5} textAnchor="end" fontFamily="var(--font-mono)" fontSize="10" fill={CC.frostDim}>{fmt(gv)}</text>
          </g>
        ))}
        {xLabelIdxs.map((i, k) => (
          <text key={k} x={x(i)} y={height - 6} textAnchor={k === 0 ? "start" : k === xLabelIdxs.length - 1 ? "end" : "middle"}
            fontFamily="var(--font-mono)" fontSize="10" fill={CC.frostDim}>{OBS.fmtTime(data[i].t, range)}</text>
        ))}
        {area && <path d={fill} fill={`url(#${gid})`} />}
        <path d={line} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" />
        {hi != null && (
          <g>
            <line x1={x(hi)} x2={x(hi)} y1={padT} y2={padT + plotH} stroke={color} strokeWidth="1" strokeDasharray="2 3" opacity="0.7" />
            <circle cx={x(hi)} cy={y(vals[hi])} r="3.2" fill={CC.ink} stroke={color} strokeWidth="1.6" />
          </g>
        )}
      </svg>
      {hi != null && (
        <Tooltip x={x(hi)} containerW={w} top={padT + 2}>
          <div style={ttipTime}>{OBS.fmtTime(data[hi].t, range)}</div>
          <div style={ttipRow}><span style={{ color: color }}>{label || valueKey}</span><b>{fmt(vals[hi])}{unit}</b></div>
        </Tooltip>
      )}
    </div>
  );
}

/* ============================================================
   StackedTokens — tokens in (bottom) + out (top) area stack
   ============================================================ */
function StackedTokens({ data, height = 240, range = "1h" }) {
  const [ref, w] = useMeasure();
  const padL = 48, padR = 14, padT = 14, padB = 22;
  const plotW = Math.max(10, w - padL - padR);
  const plotH = height - padT - padB;
  const count = data.length;
  const [hi, onMove, onLeave] = useHoverIndex(plotW, padL, count);
  const totals = data.map((d) => d.tokensIn + d.tokensOut);
  const maxV = niceMax(Math.max(...totals, 1) * 1.08);
  const x = (i) => padL + (i / (count - 1)) * plotW;
  const y = (v) => padT + plotH - (v / maxV) * plotH;
  const band = (key, baseKey) => {
    const top = data.map((d, i) => y((baseKey ? d[baseKey] : 0) + d[key]));
    const bot = data.map((d, i) => y(baseKey ? d[baseKey] : 0));
    let p = "";
    top.forEach((ty, i) => { p += `${i ? "L" : "M"}${x(i).toFixed(1)},${ty.toFixed(1)} `; });
    for (let i = count - 1; i >= 0; i--) p += `L${x(i).toFixed(1)},${bot[i].toFixed(1)} `;
    return p + "Z";
  };
  const grid = Array.from({ length: 5 }, (_, i) => (maxV / 4) * i);
  const xIdx = [0, Math.floor(count / 2), count - 1];
  return (
    <div ref={ref} style={{ position: "relative", width: "100%" }}>
      <svg width={w} height={height} style={{ display: "block", cursor: "crosshair" }} onMouseMove={onMove} onMouseLeave={onLeave}>
        {grid.map((gv, i) => (
          <g key={i}>
            <line x1={padL} x2={w - padR} y1={y(gv)} y2={y(gv)} stroke={CC.ruleSoft} />
            <text x={padL - 8} y={y(gv) + 3.5} textAnchor="end" fontFamily="var(--font-mono)" fontSize="10" fill={CC.frostDim}>{fmtNum(gv)}</text>
          </g>
        ))}
        {xIdx.map((i, k) => (
          <text key={k} x={x(i)} y={height - 6} textAnchor={k === 0 ? "start" : k === xIdx.length - 1 ? "end" : "middle"} fontFamily="var(--font-mono)" fontSize="10" fill={CC.frostDim}>{OBS.fmtTime(data[i].t, range)}</text>
        ))}
        <path d={band("tokensIn")} fill={CC.cyanDeep} fillOpacity="0.45" stroke={CC.cyanDeep} strokeWidth="1" />
        <path d={band("tokensOut", "tokensIn")} fill={CC.cyan} fillOpacity="0.28" stroke={CC.cyan} strokeWidth="1.4" />
        {hi != null && <line x1={x(hi)} x2={x(hi)} y1={padT} y2={padT + plotH} stroke={CC.frost} strokeDasharray="2 3" opacity="0.5" />}
      </svg>
      {hi != null && (
        <Tooltip x={x(hi)} containerW={w} top={padT + 2}>
          <div style={ttipTime}>{OBS.fmtTime(data[hi].t, range)}</div>
          <div style={ttipRow}><span style={{ color: CC.cyan }}>out</span><b>{fmtInt(data[hi].tokensOut)}</b></div>
          <div style={ttipRow}><span style={{ color: CC.cyanBright }}>in</span><b>{fmtInt(data[hi].tokensIn)}</b></div>
        </Tooltip>
      )}
    </div>
  );
}

/* ============================================================
   Sparkline — tiny inline trend, no axes.
   Responsive by default (fills container); pass a numeric
   `width` to pin it (e.g. inside table cells).
   ============================================================ */
function Sparkline({ data, width = null, height = 32, color = CC.cyan, fill = true, strokeW = 1.4 }) {
  const [ref, mw] = useMeasure();
  const w = width != null ? width : mw;
  const max = Math.max(...data, 0.0001), min = Math.min(...data, 0);
  const rng = max - min || 1;
  const x = (i) => (i / (data.length - 1)) * w;
  const y = (v) => height - 2 - ((v - min) / rng) * (height - 4);
  const line = data.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const svg = (
    <svg width={w} height={height} style={{ display: "block", overflow: "visible" }}>
      {fill && <path d={`${line} L${w},${height} L0,${height} Z`} fill={color} fillOpacity="0.12" />}
      <path d={line} fill="none" stroke={color} strokeWidth={strokeW} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
  if (width != null) return svg;
  return <div ref={ref} style={{ width: "100%" }}>{svg}</div>;
}

/* ============================================================
   BarRow — horizontal ranked bars (tools, models)
   ============================================================ */
function BarRow({ value, max, color = CC.cyan, height = 8 }) {
  return (
    <div style={{ background: CC.ruleSoft, height, width: "100%", position: "relative" }}>
      <div style={{ position: "absolute", inset: 0, width: `${Math.min(100, (value / max) * 100)}%`, background: color }}></div>
    </div>
  );
}

/* ============================================================
   ArcGauge — VRAM / utilization radial (semi-circle)
   ============================================================ */
function ArcGauge({ value, max = 100, size = 150, label = "", unit = "%", color = CC.cyan, sub = "" }) {
  const r = size / 2 - 12;
  const cx = size / 2, cy = size / 2;
  const start = Math.PI * 0.75, end = Math.PI * 2.25; // 270deg sweep
  const frac = Math.min(1, value / max);
  const ang = start + (end - start) * frac;
  const pol = (a, rad) => [cx + rad * Math.cos(a), cy + rad * Math.sin(a)];
  const arc = (a0, a1) => {
    const [x0, y0] = pol(a0, r), [x1, y1] = pol(a1, r);
    const large = a1 - a0 > Math.PI ? 1 : 0;
    return `M${x0.toFixed(1)},${y0.toFixed(1)} A${r},${r} 0 ${large} 1 ${x1.toFixed(1)},${y1.toFixed(1)}`;
  };
  const col = frac > 0.9 ? CC.rust : frac > 0.75 ? CC.amber : color;
  return (
    <svg width={size} height={size} style={{ display: "block" }}>
      <path d={arc(start, end)} fill="none" stroke={CC.rule} strokeWidth="8" />
      <path d={arc(start, ang)} fill="none" stroke={col} strokeWidth="8" strokeLinecap="butt" />
      <text x={cx} y={cy - 2} textAnchor="middle" fontFamily="var(--font-mono)" fontSize="26" fontWeight="600" fill={CC.frost}>{Math.round(value)}<tspan fontSize="13" fill={CC.frostFaint}>{unit}</tspan></text>
      {sub && <text x={cx} y={cy + 18} textAnchor="middle" fontFamily="var(--font-mono)" fontSize="10" fill={CC.frostFaint}>{sub}</text>}
    </svg>
  );
}

/* ============================================================
   Histogram — vertical bars (TTFT distribution)
   ============================================================ */
function Histogram({ bins, height = 180, color = CC.cyan }) {
  const [ref, w] = useMeasure();
  const padL = 8, padR = 8, padT = 10, padB = 26;
  const plotW = Math.max(10, w - padL - padR), plotH = height - padT - padB;
  const max = Math.max(...bins.map((b) => b.count), 1);
  const bw = plotW / bins.length;
  const [hi, setHi] = useStateC(null);
  return (
    <div ref={ref} style={{ position: "relative", width: "100%" }}>
      <svg width={w} height={height} style={{ display: "block" }}>
        {bins.map((b, i) => {
          const bh = (b.count / max) * plotH;
          const bx = padL + i * bw;
          return (
            <g key={i} onMouseEnter={() => setHi(i)} onMouseLeave={() => setHi(null)}>
              <rect x={bx} y={padT} width={bw} height={plotH} fill="transparent" />
              <rect x={bx + 1.5} y={padT + plotH - bh} width={bw - 3} height={bh} fill={hi === i ? CC.cyanBright : color} fillOpacity={hi === i ? 0.9 : 0.55} stroke={color} strokeOpacity="0.6" />
              {i % 2 === 0 && <text x={bx + bw / 2} y={height - 10} textAnchor="middle" fontFamily="var(--font-mono)" fontSize="9" fill={CC.frostDim}>{b.lo}</text>}
            </g>
          );
        })}
        <text x={w - padR} y={height - 10} textAnchor="end" fontFamily="var(--font-mono)" fontSize="9" fill={CC.frostDim}>ms</text>
      </svg>
      {hi != null && (
        <Tooltip x={padL + hi * bw + bw / 2} containerW={w} top={padT}>
          <div style={ttipTime}>{bins[hi].lo}{bins[hi].hi ? `–${bins[hi].hi}` : "+"} ms</div>
          <div style={ttipRow}><span style={{ color: CC.cyan }}>requests</span><b>{fmtInt(bins[hi].count)}</b></div>
        </Tooltip>
      )}
    </div>
  );
}

/* ============================================================
   Heatmap — 7d x 24h activity grid
   ============================================================ */
function Heatmap({ grid, height = 170 }) {
  const [ref, w] = useMeasure();
  const padL = 34, padT = 16, padB = 4;
  const cols = 24, rows = 7;
  const cw = Math.max(6, (w - padL) / cols);
  const ch = Math.max(8, (height - padT - padB) / rows);
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const [hi, setHi] = useStateC(null);
  const lerp = (v) => {
    // ink -> cyan
    const a = [10, 19, 32], b = [91, 200, 240];
    const c = a.map((x, i) => Math.round(x + (b[i] - x) * Math.min(1, v)));
    return `rgb(${c[0]},${c[1]},${c[2]})`;
  };
  return (
    <div ref={ref} style={{ position: "relative", width: "100%" }}>
      <svg width={w} height={height} style={{ display: "block" }}>
        {[0, 6, 12, 18, 23].map((h) => (
          <text key={h} x={padL + h * cw + cw / 2} y={11} textAnchor="middle" fontFamily="var(--font-mono)" fontSize="9" fill={CC.frostDim}>{String(h).padStart(2, "0")}</text>
        ))}
        {grid.map((row, d) => (
          <g key={d}>
            <text x={padL - 8} y={padT + d * ch + ch / 2 + 3} textAnchor="end" fontFamily="var(--font-mono)" fontSize="9" fill={CC.frostDim}>{days[d]}</text>
            {row.map((v, h) => (
              <rect key={h} x={padL + h * cw + 0.5} y={padT + d * ch + 0.5} width={cw - 1} height={ch - 1}
                fill={lerp(v)} stroke={hi && hi[0] === d && hi[1] === h ? CC.frost : "transparent"} strokeWidth="1"
                onMouseEnter={() => setHi([d, h, v])} onMouseLeave={() => setHi(null)} />
            ))}
          </g>
        ))}
      </svg>
      {hi && (
        <Tooltip x={padL + hi[1] * cw + cw / 2} containerW={w} top={padT}>
          <div style={ttipTime}>{days[hi[0]]} · {String(hi[1]).padStart(2, "0")}:00</div>
          <div style={ttipRow}><span style={{ color: CC.cyan }}>load</span><b>{Math.round(hi[2] * 100)}%</b></div>
        </Tooltip>
      )}
    </div>
  );
}

/* ============================================================
   PercentileBar — p50/p95/p99 stacked indicator
   ============================================================ */
function PercentileBar({ p50, p95, p99, max, unit = "" }) {
  const pct = (v) => `${Math.min(100, (v / max) * 100)}%`;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {[["p50", p50, CC.cyan], ["p95", p95, CC.amber], ["p99", p99, CC.rust]].map(([k, v, c]) => (
        <div key={k} style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: CC.frostFaint, width: 26 }}>{k}</span>
          <div style={{ flex: 1, background: CC.ruleSoft, height: 6, position: "relative" }}>
            <div style={{ position: "absolute", inset: 0, width: pct(v), background: c }}></div>
          </div>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: CC.frost, width: 56, textAlign: "right" }}>{fmtNum(v)}{unit}</span>
        </div>
      ))}
    </div>
  );
}

/* ============================================================
   Tooltip — shared floating label
   ============================================================ */
function Tooltip({ x, containerW, top = 8, children }) {
  const flip = x > containerW * 0.62;
  return (
    <div style={{
      position: "absolute", top, left: flip ? undefined : x + 12, right: flip ? containerW - x + 12 : undefined,
      background: CC.ink, border: `1px solid ${CC.rule}`, padding: "7px 10px", pointerEvents: "none",
      fontFamily: "var(--font-mono)", fontSize: 11, color: CC.frost, zIndex: 20, minWidth: 96, whiteSpace: "nowrap",
    }}>{children}</div>
  );
}
const ttipTime = { color: CC.frostFaint, fontSize: 10, marginBottom: 5, letterSpacing: "0.04em" };
const ttipRow = { display: "flex", justifyContent: "space-between", gap: 16, lineHeight: 1.6 };

Object.assign(window, {
  useMeasure, CC, niceMax, fmtNum, fmtInt,
  TimeChart, StackedTokens, Sparkline, BarRow, ArcGauge, Histogram, Heatmap, PercentileBar, Tooltip,
});
