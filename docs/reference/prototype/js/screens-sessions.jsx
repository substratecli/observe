/* ============================================================
   Substrate Observe — Session history (3-level drill)
     list → session detail (total trace) → job trace (per-turn)
   ============================================================ */
const { useState: useStateS, useMemo: useMemoS, useEffect: useEffectS } = React;

const SPANC = { queue: CC.steel, prefill: CC.cyanDeep, gen: CC.cyan, tool: CC.green };
const SPAN_LABEL = { queue: "queue", prefill: "prompt eval", gen: "generation", tool: "tool call" };

function durMs(ms) {
  if (ms < 1000) return Math.round(ms) + "ms";
  if (ms < 60000) return (ms / 1000).toFixed(2) + "s";
  const m = Math.floor(ms / 60000), s = Math.round((ms % 60000) / 1000);
  return m + "m " + String(s).padStart(2, "0") + "s";
}
function durHuman(ms) {
  const s = ms / 1000;
  if (s < 60) return Math.round(s) + "s";
  const m = s / 60;
  if (m < 60) return Math.floor(m) + "m " + String(Math.round(s % 60)).padStart(2, "0") + "s";
  return (m / 60).toFixed(1) + "h";
}
function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 60) return m + "m ago";
  const h = m / 60;
  if (h < 24) return Math.round(h) + "h ago";
  return Math.round(h / 24) + "d ago";
}
function clock(t) { return new Date(t).toLocaleTimeString("en-GB"); }

/* ---------- breadcrumb ---------- */
function Crumbs({ items }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      {items.map((it, i) => (
        <React.Fragment key={i}>
          {i > 0 && <span style={{ color: CC.frostDim, fontFamily: "var(--font-mono)", fontSize: 12 }}>/</span>}
          {it.onClick ? (
            <button onClick={it.onClick} style={{ background: "transparent", border: "none", color: CC.cyan, cursor: "pointer", fontFamily: "var(--font-mono)", fontSize: 12.5, padding: 0, letterSpacing: "0.02em" }}>{it.label}</button>
          ) : (
            <span style={{ color: CC.frostSoft, fontFamily: "var(--font-mono)", fontSize: 12.5 }}>{it.label}</span>
          )}
        </React.Fragment>
      ))}
    </div>
  );
}

/* ============================================================
   LEVEL 1 — session list
   ============================================================ */
function SessionList({ sessions, onOpen }) {
  const [fStatus, setFStatus] = useStateS("all");
  const [fClient, setFClient] = useStateS("all");
  const [q, setQ] = useStateS("");
  const filtered = sessions.filter((s) =>
    (fStatus === "all" || s.status === fStatus) &&
    (fClient === "all" || s.client === fClient) &&
    (q === "" || (s.id + s.client + s.project + s.primaryModel).toLowerCase().includes(q.toLowerCase()))
  );
  const counts = {
    all: sessions.length,
    ok: sessions.filter((s) => s.status === "ok").length,
    error: sessions.filter((s) => s.status === "error").length,
    timeout: sessions.filter((s) => s.status === "timeout").length,
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
        <Segmented options={[{ value: "all", label: `all ${counts.all}` }, { value: "ok", label: `ok ${counts.ok}` }, { value: "error", label: `err ${counts.error}` }, { value: "timeout", label: `t/o ${counts.timeout}` }]} value={fStatus} onChange={setFStatus} />
        <select value={fClient} onChange={(e) => setFClient(e.target.value)} style={selStyle}>
          <option value="all">all clients</option>
          {OBS.AGENT_CLIENTS.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="filter by id, client, project…" style={{ ...inputStyle, flex: 1, minWidth: 200 }} />
        <span style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, color: CC.frostDim }}>{filtered.length} sessions</span>
      </div>
      <Panel pad={0}>
        <Table head={[{ label: "session" }, { label: "started" }, { label: "client · project" }, { label: "model" }, { label: "turns", align: "right" }, { label: "tokens", align: "right" }, { label: "duration", align: "right" }, { label: "cost", align: "right" }, { label: "status", align: "right" }]}>
          {filtered.map((s) => (
            <tr key={s.id} className="obs-tr" onClick={() => onOpen(s.id)} style={{ cursor: "pointer" }}>
              <td style={tdMono}>{s.id}</td>
              <td style={{ ...tdMono, color: CC.frostFaint }}>{ago(s.startT)}</td>
              <td style={td}>
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 12.5, color: CC.cyan }}>{s.client}</span>
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: CC.frostDim }}>{s.project}</span>
                </div>
              </td>
              <td style={td}><ModelDot color={s.color} name={s.primaryModel} sub={s.models.length > 1 ? `+${s.models.length - 1}` : ""} /></td>
              <td style={{ ...tdMono, textAlign: "right" }}>{s.turns}</td>
              <td style={{ ...tdMono, textAlign: "right" }}>{fmtNum(s.tokensIn + s.tokensOut)}</td>
              <td style={{ ...tdMono, textAlign: "right", color: CC.frostSoft }}>{durHuman(s.duration)}</td>
              <td style={{ ...tdMono, textAlign: "right" }}>${s.cost.toFixed(2)}</td>
              <td style={{ ...td, textAlign: "right" }}><Status s={s.status} /></td>
            </tr>
          ))}
        </Table>
      </Panel>
    </div>
  );
}

/* ============================================================
   shared — composition bar (one turn's trace, shared ms scale)
   ============================================================ */
function comp(trace) {
  const o = { queue: 0, prefill: 0, gen: 0, tool: 0 };
  for (const s of trace.spans) o[s.kind] += s.dur;
  return o;
}
function TraceBar({ trace, maxDur, height = 12 }) {
  const c = comp(trace);
  const order = ["queue", "prefill", "gen", "tool"];
  const wpct = (trace.total / maxDur) * 100;
  return (
    <div style={{ width: "100%", background: CC.ruleSoft, height }}>
      <div style={{ display: "flex", width: `${wpct}%`, height: "100%" }}>
        {order.map((k) => c[k] > 0 ? <div key={k} style={{ width: `${(c[k] / trace.total) * 100}%`, background: SPANC[k] }} title={SPAN_LABEL[k]}></div> : null)}
      </div>
    </div>
  );
}

/* ============================================================
   LEVEL 2 — session detail (total trace + turns)
   ============================================================ */
function SessionDetail({ session, onPickTurn }) {
  const s = session;
  const maxDur = Math.max(...s.jobs.map((j) => j.duration), 1);
  const kpis = [
    ["turns", String(s.turns)],
    ["tokens", fmtNum(s.tokensIn + s.tokensOut)],
    ["active compute", durHuman(s.activeMs)],
    ["wall duration", durHuman(s.duration)],
    ["avg throughput", s.tps.toFixed(1) + " t/s"],
    ["tool calls", String(s.tools)],
    ["consumption", "$" + s.cost.toFixed(2)],
    ["models", String(s.models.length)],
  ];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      {/* header */}
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 20, flexWrap: "wrap" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span style={{ fontFamily: "var(--font-display)", fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em", color: CC.frost }}>{s.id}</span>
            <Status s={s.status} />
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, fontFamily: "var(--font-mono)", fontSize: 12.5, color: CC.frostFaint }}>
            <span style={{ color: CC.cyan }}>{s.client}</span>
            <span style={{ color: CC.frostDim }}>→</span>
            <span>{s.project}</span>
            <span style={{ color: CC.frostDim }}>·</span>
            <ModelDot color={s.color} name={s.primaryModel} />
          </div>
        </div>
        <div style={{ textAlign: "right", fontFamily: "var(--font-mono)", fontSize: 11.5, color: CC.frostDim, lineHeight: 1.7 }}>
          <div>started {new Date(s.startT).toLocaleString("en-GB")}</div>
          <div>{ago(s.startT)} · spanned {durHuman(s.duration)}</div>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 1, background: CC.rule, border: `1px solid ${CC.rule}` }}>
        {kpis.map(([k, v]) => (
          <div key={k} style={{ background: CC.ink1, padding: "14px 16px" }}>
            <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 8 }}>{k}</Eyebrow>
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 21, fontWeight: 600, color: CC.frost }}>{v}</span>
          </div>
        ))}
      </div>

      {/* wall-clock ribbon */}
      <SectionHead num="01" title="Session trace" right={<div style={{ display: "flex", gap: 14 }}>{Object.keys(SPANC).map((k) => <Legend key={k} c={SPANC[k]} t={SPAN_LABEL[k]} />)}</div>} />
      <Panel title="turns on wall clock" right={<span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: CC.frostDim }}>{durHuman(s.duration)} total · {s.turns} turns</span>}>
        <WallRibbon session={s} onPick={onPickTurn} />
      </Panel>

      {/* per-turn composition (shared scale) + table */}
      <Panel title="turn breakdown — shared time scale" pad={0}>
        <div style={{ padding: "8px 0" }}>
          <div style={{ display: "grid", gridTemplateColumns: "52px 1.4fr 1.1fr 64px 60px 52px 80px", gap: 14, padding: "8px 24px", borderBottom: `1px solid ${CC.rule}` }}>
            {["turn", "trace", "prompt", "tok out", "t/s", "tools", "duration"].map((h, i) => (
              <span key={h} style={{ fontFamily: "var(--font-mono)", fontSize: 9.5, textTransform: "uppercase", letterSpacing: "0.1em", color: CC.cyan, fontWeight: 600, textAlign: i >= 3 ? "right" : "left" }}>{h}</span>
            ))}
          </div>
          {s.jobs.map((j) => (
            <div key={j.id} className="obs-feed" onClick={() => onPickTurn(j.turn)} style={{ display: "grid", gridTemplateColumns: "52px 1.4fr 1.1fr 64px 60px 52px 80px", gap: 14, padding: "13px 24px", borderBottom: `1px solid ${CC.ruleSoft}`, alignItems: "center", cursor: "pointer" }}>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: CC.frost, display: "flex", alignItems: "center", gap: 7 }}>
                <span style={{ width: 6, height: 6, background: j.status === "ok" ? CC.green : j.status === "timeout" ? CC.amber : CC.rust }}></span>{j.turn}
              </span>
              <TraceBar trace={j.trace} maxDur={maxDur} />
              <span style={{ fontFamily: "var(--font-ui)", fontSize: 12.5, color: CC.frostSoft, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{j.prompt}</span>
              <span style={{ ...tdMono, padding: 0, border: "none", textAlign: "right", fontSize: 12 }}>{fmtNum(j.tokensOut)}</span>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: CC.green, textAlign: "right" }}>{j.tps}</span>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: j.tools ? CC.frostSoft : CC.frostDim, textAlign: "right" }}>{j.tools || "—"}</span>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: CC.frostSoft, textAlign: "right" }}>{durMs(j.duration)}</span>
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
}

/* wall-clock ribbon: turns positioned by sessionOffset across total duration */
function WallRibbon({ session, onPick }) {
  const [ref, w] = useMeasure();
  const padL = 4, padR = 4;
  const trackW = Math.max(20, w - padL - padR);
  const [hi, setHi] = useStateS(null);
  const X = (off) => padL + (off / session.duration) * trackW;
  const ticks = 6;
  return (
    <div ref={ref} style={{ position: "relative", width: "100%" }}>
      <svg width={w} height={92} style={{ display: "block" }}>
        {/* axis */}
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const off = (session.duration / ticks) * i;
          const x = X(off);
          return (
            <g key={i}>
              <line x1={x} x2={x} y1={20} y2={64} stroke={CC.ruleSoft} />
              <text x={x} y={12} textAnchor={i === 0 ? "start" : i === ticks ? "end" : "middle"} fontFamily="var(--font-mono)" fontSize="9.5" fill={CC.frostDim}>{durHuman(off)}</text>
            </g>
          );
        })}
        <line x1={padL} x2={w - padR} y1={42} y2={42} stroke={CC.rule} />
        {/* turn markers */}
        {session.jobs.map((j) => {
          const x = X(j.sessionOffset);
          const col = j.status === "ok" ? CC.cyan : j.status === "timeout" ? CC.amber : CC.rust;
          const active = hi === j.turn;
          const h = 8 + Math.min(26, (j.duration / 1000) * 4);
          return (
            <g key={j.id} style={{ cursor: "pointer" }} onMouseEnter={() => setHi(j.turn)} onMouseLeave={() => setHi(null)} onClick={() => onPick(j.turn)}>
              <rect x={x - 8} y={20} width={16} height={44} fill="transparent" />
              <line x1={x} x2={x} y1={42 - h / 2} y2={42 + h / 2} stroke={col} strokeWidth={active ? 3 : 2} />
              <circle cx={x} cy={42 - h / 2} r={active ? 3.5 : 2.5} fill={CC.ink} stroke={col} strokeWidth="1.5" />
              {active && <text x={x} y={80} textAnchor="middle" fontFamily="var(--font-mono)" fontSize="10" fill={CC.frost}>turn {j.turn}</text>}
            </g>
          );
        })}
      </svg>
      {hi != null && (() => {
        const j = session.jobs.find((x) => x.turn === hi);
        return (
          <Tooltip x={X(j.sessionOffset)} containerW={w} top={20}>
            <div style={{ color: CC.frostFaint, fontSize: 10, marginBottom: 5 }}>turn {j.turn} · {clock(j.t)}</div>
            <div style={{ color: CC.frostSoft, fontSize: 11, maxWidth: 200, whiteSpace: "normal", lineHeight: 1.4, marginBottom: 5 }}>{j.prompt}</div>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}><span style={{ color: CC.cyan }}>{fmtNum(j.tokensOut)} tok</span><b>{durMs(j.duration)}</b></div>
          </Tooltip>
        );
      })()}
    </div>
  );
}

/* ============================================================
   LEVEL 3 — job trace (per-turn prompt + span waterfall + stream)
   ============================================================ */
function JobTrace({ session, job, onPrev, onNext, hasPrev, hasNext }) {
  const j = job, tr = j.trace;
  const m = OBS.MODELS.find((x) => x.id === j.model) || {};
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <span style={{ fontFamily: "var(--font-display)", fontSize: 23, fontWeight: 700, letterSpacing: "-0.02em", color: CC.frost }}>turn {j.turn}</span>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: CC.frostDim }}>of {session.turns}</span>
          <Status s={j.status} />
          <ModelDot color={j.color} name={j.modelName} sub={m.quant} />
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={onPrev} disabled={!hasPrev} style={{ ...navBtn, opacity: hasPrev ? 1 : 0.35, cursor: hasPrev ? "pointer" : "default" }}>← prev turn</button>
          <button onClick={onNext} disabled={!hasNext} style={{ ...navBtn, opacity: hasNext ? 1 : 0.35, cursor: hasNext ? "pointer" : "default" }}>next turn →</button>
        </div>
      </div>

      {/* prompt + response */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 18 }}>
        <Panel title="prompt" right={<span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: CC.frostDim }}>{fmtInt(j.tokensIn)} tok in</span>}>
          <div style={{ display: "flex", gap: 12 }}>
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: CC.cyan, textTransform: "uppercase", letterSpacing: "0.1em", paddingTop: 2 }}>user</span>
            <p style={{ fontFamily: "var(--font-ui)", fontSize: 15, lineHeight: 1.6, color: CC.frost, margin: 0, textWrap: "pretty" }}>{j.prompt}</p>
          </div>
        </Panel>
        <Panel title="response" right={<span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: CC.frostDim }}>{fmtInt(j.tokensOut)} tok out</span>}>
          <div style={{ display: "flex", gap: 12 }}>
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: CC.green, textTransform: "uppercase", letterSpacing: "0.1em", paddingTop: 2 }}>asst</span>
            <p style={{ fontFamily: "var(--font-ui)", fontSize: 15, lineHeight: 1.6, color: CC.frostSoft, margin: 0, textWrap: "pretty" }}>{j.response}</p>
          </div>
        </Panel>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(5,1fr)", gap: 1, background: CC.rule, border: `1px solid ${CC.rule}` }}>
        {[["ttft", j.ttft + " ms"], ["throughput", j.tps + " t/s"], ["total", durMs(j.duration)], ["context", (j.ctx * 100).toFixed(0) + "%"], ["cost", "$" + j.cost.toFixed(4)]].map(([k, v]) => (
          <div key={k} style={{ background: CC.ink1, padding: "13px 16px" }}>
            <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 7 }}>{k}</Eyebrow>
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 18, fontWeight: 600, color: CC.frost }}>{v}</span>
          </div>
        ))}
      </div>

      <SectionHead num="01" title="Execution trace" right={<div style={{ display: "flex", gap: 14 }}>{Object.keys(SPANC).map((k) => <Legend key={k} c={SPANC[k]} t={SPAN_LABEL[k]} />)}</div>} />
      <Panel title="span waterfall" right={<span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: CC.amber }}>▌ first token @ {j.ttft}ms</span>}>
        <TraceWaterfall trace={tr} />
      </Panel>

      <Panel title="output tokens — streamed">
        <TokenStream trace={tr} tokensOut={j.tokensOut} tps={j.tps} />
      </Panel>
    </div>
  );
}

/* devtools-style per-span waterfall */
function TraceWaterfall({ trace }) {
  const [ref, w] = useMeasure();
  const [hi, setHi] = useStateS(null);
  const labelW = 150, padR = 70, padT = 22, rowH = 30;
  const trackW = Math.max(40, w - labelW - padR);
  const total = trace.total;
  const X = (ms) => labelW + (ms / total) * trackW;
  const ticks = 6;
  const height = padT + trace.spans.length * rowH + 8;
  const ttftX = X(trace.ttft);
  return (
    <div ref={ref} style={{ position: "relative", width: "100%" }}>
      <svg width={w} height={height} style={{ display: "block" }}>
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const ms = (total / ticks) * i, x = X(ms);
          return (
            <g key={i}>
              <line x1={x} x2={x} y1={padT - 6} y2={height - 4} stroke={CC.ruleSoft} />
              <text x={x} y={padT - 11} textAnchor={i === 0 ? "start" : i === ticks ? "end" : "middle"} fontFamily="var(--font-mono)" fontSize="9.5" fill={CC.frostDim}>{durMs(ms)}</text>
            </g>
          );
        })}
        {/* ttft marker */}
        <line x1={ttftX} x2={ttftX} y1={padT - 6} y2={height - 4} stroke={CC.amber} strokeWidth="1" strokeDasharray="3 3" opacity="0.8" />
        {trace.spans.map((sp, i) => {
          const y = padT + i * rowH;
          const col = sp.kind === "tool" ? (sp.ok === false ? CC.rust : CC.green) : SPANC[sp.kind];
          const bw = Math.max(2, (sp.dur / total) * trackW);
          const active = hi === i;
          return (
            <g key={i} onMouseEnter={() => setHi(i)} onMouseLeave={() => setHi(null)} style={{ cursor: "default" }}>
              <rect x={0} y={y} width={w} height={rowH} fill={active ? CC.ink2 : "transparent"} />
              <text x={4} y={y + rowH / 2 + 4} fontFamily="var(--font-mono)" fontSize="11.5" fill={sp.kind === "tool" ? col : CC.frostSoft}>{sp.label}</text>
              <rect x={X(sp.start)} y={y + 7} width={bw} height={rowH - 14} fill={col} fillOpacity={sp.kind === "gen" ? 0.55 : 0.8} stroke={col} strokeWidth="1" />
              <text x={w - 4} y={y + rowH / 2 + 4} textAnchor="end" fontFamily="var(--font-mono)" fontSize="11" fill={CC.frostFaint}>{durMs(sp.dur)}</text>
            </g>
          );
        })}
      </svg>
      {hi != null && trace.spans[hi].detail && (
        <Tooltip x={X(trace.spans[hi].start) + Math.max(2, (trace.spans[hi].dur / total) * trackW) / 2} containerW={w} top={padT + hi * rowH - 4}>
          <div style={{ color: CC.frostFaint, fontSize: 10, marginBottom: 4 }}>{trace.spans[hi].label}</div>
          <div style={{ color: CC.frost }}>{trace.spans[hi].detail}</div>
        </Tooltip>
      )}
    </div>
  );
}

/* cumulative output-token stream over the trace timeline */
function TokenStream({ trace, tokensOut, tps }) {
  const [ref, w] = useMeasure();
  const padL = 44, padR = 14, padT = 12, padB = 22, height = 170;
  const plotW = Math.max(10, w - padL - padR), plotH = height - padT - padB;
  const total = trace.total;
  // build cumulative points
  const pts = [{ ms: 0, tok: 0 }];
  let tok = 0;
  for (const sp of trace.spans) {
    if (sp.kind === "gen") {
      const segTok = parseInt((sp.detail || "0").replace(/[^0-9]/g, "")) || 0;
      pts.push({ ms: sp.start, tok });
      tok += segTok;
      pts.push({ ms: sp.start + sp.dur, tok });
    } else {
      pts.push({ ms: sp.start, tok });
      pts.push({ ms: sp.start + sp.dur, tok });
    }
  }
  const maxTok = Math.max(tok, tokensOut, 1);
  const X = (ms) => padL + (ms / total) * plotW;
  const Y = (v) => padT + plotH - (v / maxTok) * plotH;
  const line = pts.map((p, i) => `${i ? "L" : "M"}${X(p.ms).toFixed(1)},${Y(p.tok).toFixed(1)}`).join(" ");
  const fill = `${line} L${X(total).toFixed(1)},${Y(0)} L${X(0)},${Y(0)} Z`;
  const ttftX = X(trace.ttft);
  const grid = [0, 0.5, 1];
  return (
    <div ref={ref} style={{ width: "100%" }}>
      <svg width={w} height={height} style={{ display: "block" }}>
        {grid.map((g, i) => (
          <g key={i}>
            <line x1={padL} x2={w - padR} y1={Y(maxTok * g)} y2={Y(maxTok * g)} stroke={CC.ruleSoft} />
            <text x={padL - 8} y={Y(maxTok * g) + 3.5} textAnchor="end" fontFamily="var(--font-mono)" fontSize="10" fill={CC.frostDim}>{fmtNum(maxTok * g)}</text>
          </g>
        ))}
        <line x1={ttftX} x2={ttftX} y1={padT} y2={padT + plotH} stroke={CC.amber} strokeWidth="1" strokeDasharray="3 3" opacity="0.7" />
        <text x={ttftX + 4} y={padT + 10} fontFamily="var(--font-mono)" fontSize="9.5" fill={CC.amber}>ttft</text>
        <path d={fill} fill={CC.cyan} fillOpacity="0.12" />
        <path d={line} fill="none" stroke={CC.cyan} strokeWidth="1.6" />
        {[0, 0.5, 1].map((f, i) => (
          <text key={i} x={X(total * f)} y={height - 6} textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"} fontFamily="var(--font-mono)" fontSize="10" fill={CC.frostDim}>{durMs(total * f)}</text>
        ))}
      </svg>
    </div>
  );
}

/* ============================================================
   CONTROLLER
   ============================================================ */
function SessionsScreen({ seedSessionId, seedNonce }) {
  const sessions = useMemoS(() => OBS.allSessions(), []);
  const [view, setView] = useStateS("list"); // list | session | trace
  const [selId, setSelId] = useStateS(null);
  const [turn, setTurn] = useStateS(1);

  useEffectS(() => {
    if (seedSessionId) { setSelId(seedSessionId); setView("session"); }
  }, [seedSessionId, seedNonce]);

  const session = selId ? OBS.findSession(selId) : null;
  const job = session ? session.jobs.find((j) => j.turn === turn) : null;

  const openSession = (id) => { setSelId(id); setTurn(1); setView("session"); };
  const pickTurn = (t) => { setTurn(t); setView("trace"); };

  const crumbs = [{ label: "sessions", onClick: view !== "list" ? () => setView("list") : null }];
  if (session) crumbs.push({ label: session.id, onClick: view === "trace" ? () => setView("session") : null });
  if (view === "trace" && job) crumbs.push({ label: "turn " + job.turn });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {view !== "list" && <Crumbs items={crumbs} />}
      {view === "list" && <SessionList sessions={sessions} onOpen={openSession} />}
      {view === "session" && session && <SessionDetail session={session} onPickTurn={pickTurn} />}
      {view === "trace" && session && job && (
        <JobTrace session={session} job={job}
          hasPrev={turn > 1} hasNext={turn < session.turns}
          onPrev={() => setTurn((t) => Math.max(1, t - 1))}
          onNext={() => setTurn((t) => Math.min(session.turns, t + 1))} />
      )}
    </div>
  );
}

const navBtn = { background: "transparent", border: `1px solid ${CC.rule}`, color: CC.frostSoft, padding: "7px 13px", fontFamily: "var(--font-mono)", fontSize: 11.5, fontWeight: 600 };

Object.assign(window, { SessionsScreen, SessionList, SessionDetail, JobTrace, TraceWaterfall, TokenStream, WallRibbon, TraceBar });
