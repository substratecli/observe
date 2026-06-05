/* ============================================================
   Substrate Observe — shared UI shell & primitives
   Sidebar, topbar, KPI cards, panels, tables, badges, controls.
   Square corners · hairline borders · mono micro-labels · tonal depth.
   ============================================================ */
const { useState: useStateU } = React;

/* ---- the mark ---- */
function Wordmark({ size = 18, sub = "observe" }) {
  return (
    <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
      <span className="wm" style={{ fontSize: size }}>
        <span>substrate</span><span className="cur blink"></span>
      </span>
      {sub && <span style={{ fontFamily: "var(--font-mono)", fontSize: size * 0.52, textTransform: "uppercase", letterSpacing: "0.18em", color: CC.cyan, fontWeight: 600 }}>{sub}</span>}
    </div>
  );
}

/* ---- delta indicator (arrow + pct, colored by whether up is good) ---- */
function Delta({ value, goodUp = true, suffix = "" }) {
  if (value == null || isNaN(value)) return null;
  const up = value >= 0;
  const good = goodUp ? up : !up;
  const col = Math.abs(value) < 0.005 ? CC.frostFaint : good ? CC.green : CC.rust;
  const glyph = Math.abs(value) < 0.005 ? "·" : up ? "▲" : "▼";
  return (
    <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: col, fontWeight: 600, letterSpacing: "0.02em" }}>
      {glyph} {Math.abs(value * 100).toFixed(1)}%{suffix}
    </span>
  );
}

/* ---- eyebrow micro-label ---- */
function Eyebrow({ children, color = CC.cyan, style }) {
  return <div style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, textTransform: "uppercase", letterSpacing: "0.16em", color, fontWeight: 600, ...style }}>{children}</div>;
}

/* ---- panel: bordered surface with header ---- */
function Panel({ title, right, num, children, pad = 24, style, bodyStyle, accent = false }) {
  return (
    <section style={{ background: CC.ink1, border: `1px solid ${CC.rule}`, borderLeft: accent ? `2px solid ${CC.cyan}` : `1px solid ${CC.rule}`, ...style }}>
      {(title || right) && (
        <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: `14px ${pad}px`, borderBottom: `1px solid ${CC.rule}` }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
            {num && <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: CC.frostDim, letterSpacing: "0.08em" }}>{num}</span>}
            <Eyebrow>{title}</Eyebrow>
          </div>
          {right}
        </header>
      )}
      <div style={{ padding: pad, ...bodyStyle }}>{children}</div>
    </section>
  );
}

/* ---- KPI card ---- */
function Kpi({ label, value, unit = "", delta, goodUp = true, spark, sparkColor = CC.cyan, sub, big = false }) {
  return (
    <div style={{ background: CC.ink1, border: `1px solid ${CC.rule}`, padding: "16px 18px", display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Eyebrow style={{ color: CC.frostFaint, fontSize: 10 }}>{label}</Eyebrow>
        {delta != null && <Delta value={delta} goodUp={goodUp} />}
      </div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
        <span style={{ fontFamily: "var(--font-mono)", fontSize: big ? 38 : 30, fontWeight: 600, color: CC.frost, letterSpacing: "-0.01em", lineHeight: 1 }}>{value}</span>
        {unit && <span style={{ fontFamily: "var(--font-mono)", fontSize: 13, color: CC.frostFaint }}>{unit}</span>}
      </div>
      {spark ? <Sparkline data={spark} height={30} color={sparkColor} /> : sub ? <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: CC.frostFaint }}>{sub}</div> : null}
    </div>
  );
}

/* ---- status pill ---- */
function Status({ s }) {
  const map = {
    ok: [CC.green, "✓ ok"], error: [CC.rust, "✗ error"], timeout: [CC.amber, "⚠ timeout"],
    running: [CC.cyan, "● running"], queued: [CC.frostFaint, "· queued"],
  };
  const [c, t] = map[s] || [CC.frostFaint, s];
  return <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: c, fontWeight: 600, whiteSpace: "nowrap" }}>{t}</span>;
}

/* ---- model dot ---- */
function ModelDot({ color, name, sub }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
      <span style={{ width: 9, height: 9, background: color, flexShrink: 0 }}></span>
      <span style={{ fontFamily: "var(--font-mono)", fontSize: 12.5, color: CC.frost, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{name}</span>
      {sub && <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: CC.frostDim }}>{sub}</span>}
    </div>
  );
}

/* ---- segmented control (range, tabs) ---- */
function Segmented({ options, value, onChange, mono = true }) {
  return (
    <div style={{ display: "inline-flex", border: `1px solid ${CC.rule}`, background: CC.ink2 }}>
      {options.map((o) => {
        const v = typeof o === "string" ? o : o.value;
        const lbl = typeof o === "string" ? o : o.label;
        const active = v === value;
        return (
          <button key={v} onClick={() => onChange(v)} style={{
            background: active ? CC.ink : "transparent", color: active ? CC.cyan : CC.frostFaint,
            border: "none", borderRight: `1px solid ${CC.rule}`, padding: "7px 13px", cursor: "pointer",
            fontFamily: mono ? "var(--font-mono)" : "var(--font-ui)", fontSize: 11.5, fontWeight: 600,
            textTransform: mono ? "uppercase" : "none", letterSpacing: mono ? "0.08em" : "0",
            transition: "color .12s, background .12s",
          }}>{lbl}</button>
        );
      })}
    </div>
  );
}

/* ---- live dot ---- */
function LiveDot({ on }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 7, fontFamily: "var(--font-mono)", fontSize: 11, textTransform: "uppercase", letterSpacing: "0.12em", color: on ? CC.green : CC.frostFaint, fontWeight: 600 }}>
      <span className={on ? "obs-pulse" : ""} style={{ width: 7, height: 7, borderRadius: "50%", background: on ? CC.green : CC.frostDim }}></span>
      {on ? "live" : "paused"}
    </span>
  );
}

/* ---- sidebar ---- */
function Sidebar({ route, onNav }) {
  const groups = [
    { h: "monitor", items: [["overview", "Overview"], ["live", "Live stream"]] },
    { h: "analyze", items: [["models", "Models"], ["sessions", "Session history"], ["tools", "Tool usage"]] },
    { h: "account", items: [["costs", "Costs & consumption"], ["settings", "Config & changes"]] },
  ];
  return (
    <aside style={{ borderRight: `1px solid ${CC.rule}`, background: CC.ink, display: "flex", flexDirection: "column", height: "100vh", position: "sticky", top: 0 }}>
      <div style={{ padding: "20px 20px 18px", borderBottom: `1px solid ${CC.rule}` }}>
        <Wordmark size={18} />
      </div>
      <nav style={{ padding: "18px 12px", flex: 1, overflowY: "auto" }}>
        {groups.map((g) => (
          <div key={g.h} style={{ marginBottom: 22 }}>
            <Eyebrow style={{ padding: "0 8px", marginBottom: 8, fontSize: 9.5 }}>{g.h}</Eyebrow>
            <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {g.items.map(([id, label]) => {
                const active = route === id;
                return (
                  <li key={id}>
                    <button onClick={() => onNav(id)} className="obs-nav" style={{
                      display: "block", width: "100%", textAlign: "left", background: active ? CC.ink1 : "transparent",
                      color: active ? CC.cyan : CC.frostSoft, border: "none", borderLeft: active ? `1px solid ${CC.cyan}` : "1px solid transparent",
                      padding: "8px 14px", cursor: "pointer", fontFamily: "var(--font-ui)", fontSize: 14,
                      fontWeight: active ? 500 : 400, letterSpacing: "-0.005em", transition: "color .12s, background .12s",
                    }}>{label}</button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
      <div style={{ padding: "14px 20px", borderTop: `1px solid ${CC.rule}`, display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ width: 28, height: 28, border: `1px solid ${CC.rule}`, background: CC.ink2, display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "var(--font-mono)", fontSize: 12, color: CC.cyan, fontWeight: 600 }}>mo</span>
        <div style={{ lineHeight: 1.3, minWidth: 0 }}>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: CC.frost }}>m.okafor</div>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: CC.frostDim }}>acme-platform</div>
        </div>
      </div>
    </aside>
  );
}

/* ---- topbar ---- */
function Topbar({ title, crumb, range, onRange, live, onToggleLive, showLive, showRange = true }) {
  return (
    <header style={{ position: "sticky", top: 0, zIndex: 30, height: 60, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, padding: "0 28px", borderBottom: `1px solid ${CC.rule}`, background: "rgba(5,9,17,0.86)", backdropFilter: "blur(10px)" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
        <div style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, textTransform: "uppercase", letterSpacing: "0.14em", color: CC.frostDim }}>{crumb}</div>
        <h1 style={{ fontFamily: "var(--font-display)", fontSize: 22, fontWeight: 700, letterSpacing: "-0.03em", color: CC.frost, margin: 0, lineHeight: 1 }}>{title}</h1>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
        {showLive && (
          <button onClick={onToggleLive} style={{ background: "transparent", border: `1px solid ${live ? CC.green : CC.rule}`, padding: "7px 12px", cursor: "pointer" }}>
            <LiveDot on={live} />
          </button>
        )}
        {showRange && <Segmented options={[{ value: "1h", label: "1h" }, { value: "24h", label: "24h" }, { value: "7d", label: "7d" }, { value: "30d", label: "30d" }]} value={range} onChange={onRange} />}
      </div>
    </header>
  );
}

/* ---- table shell ---- */
function Table({ head, children, style }) {
  return (
    <div style={{ overflowX: "auto", ...style }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
        <thead><tr>{head.map((h, i) => (
          <th key={i} style={{ fontFamily: "var(--font-mono)", fontSize: 10, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.1em", color: CC.cyan, textAlign: h.align || "left", padding: "10px 14px", borderBottom: `1px solid ${CC.rule}`, background: CC.ink2, whiteSpace: "nowrap" }}>{h.label || h}</th>
        ))}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

Object.assign(window, {
  Wordmark, Delta, Eyebrow, Panel, Kpi, Status, ModelDot, Segmented, LiveDot, Sidebar, Topbar, Table,
});
