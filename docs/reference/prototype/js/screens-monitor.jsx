/* ============================================================
   Substrate Observe — Overview + Live stream screens
   ============================================================ */

function sparkOf(series, key, n = 28) {
  const arr = series.map((p) => p[key]);
  if (arr.length <= n) return arr;
  const step = arr.length / n;
  return Array.from({ length: n }, (_, i) => arr[Math.floor(i * step)]);
}

function SectionHead({ num, title, right }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 16, margin: "4px 0 2px" }}>
      <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: CC.cyan, letterSpacing: "0.1em", fontWeight: 600 }}>§ {num}</span>
      <h2 style={{ fontFamily: "var(--font-display)", fontSize: 18, fontWeight: 600, letterSpacing: "-0.02em", color: CC.frost, margin: 0 }}>{title}</h2>
      <div style={{ flex: 1, height: 1, background: CC.rule }}></div>
      {right}
    </div>
  );
}

/* ===================== OVERVIEW ===================== */
function OverviewScreen({ range, onDrill }) {
  const series = OBS.buildSeries(range);
  const s = OBS.summary(range);
  const models = OBS.modelStats(range).sort((a, b) => b.requests - a.requests);
  const sessions = React.useMemo(() => OBS.recentSessions(6), [range]);
  const maxReq = Math.max(...models.map((m) => m.requests), 1);

  const kpis = [
    { label: "tokens processed", value: fmtNum(s.tokensTotal), delta: s.deltas.tokensTotal, goodUp: true, spark: sparkOf(series, "tokensOut"), sub: `${fmtNum(s.tokensIn)} in · ${fmtNum(s.tokensOut)} out` },
    { label: "requests", value: fmtInt(s.requests), delta: s.deltas.requests, goodUp: true, spark: sparkOf(series, "requests") },
    { label: "throughput", value: s.tps.toFixed(1), unit: "t/s", delta: s.deltas.tps, goodUp: true, spark: sparkOf(series, "tps"), sparkColor: CC.green },
    { label: "time to first token", value: Math.round(s.ttft), unit: "ms", delta: s.deltas.ttft, goodUp: false, spark: sparkOf(series, "ttft"), sparkColor: CC.amber },
    { label: "vram in use", value: s.vram.toFixed(0), unit: "%", delta: s.deltas.vram, goodUp: false, spark: sparkOf(series, "vram") },
    { label: "error rate", value: s.errRate.toFixed(2), unit: "%", delta: s.deltas.errRate, goodUp: false, spark: sparkOf(series, "errRate"), sparkColor: CC.rust },
    { label: "tool calls", value: fmtInt(s.toolCalls), delta: s.deltas.toolCalls, goodUp: true, spark: sparkOf(series, "toolCalls") },
    { label: "consumption", value: "$" + s.cost.toFixed(2), delta: s.deltas.cost, goodUp: false, spark: sparkOf(series, "cost"), sparkColor: CC.cyanBright },
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      {/* KPI grid */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 1, background: CC.rule, border: `1px solid ${CC.rule}` }}>
        {kpis.map((k) => (
          <div key={k.label} style={{ background: CC.ink1 }}>
            <Kpi {...k} />
          </div>
        ))}
      </div>

      <SectionHead num="01" title="Throughput" right={<span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: CC.frostDim }}>{OBS.RANGES[range].label} · {OBS.RANGES[range].tick} buckets</span>} />
      <div style={{ display: "grid", gridTemplateColumns: "1.6fr 1fr", gap: 18 }}>
        <Panel title="token throughput — in / out" right={<div style={{ display: "flex", gap: 16 }}><Legend c={CC.cyan} t="output" /><Legend c={CC.cyanDeep} t="input" /></div>}>
          <StackedTokens data={series} range={range} height={250} />
        </Panel>
        <Panel title="generation speed">
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 6 }}>
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 34, fontWeight: 600, color: CC.frost }}>{s.tps.toFixed(1)}</span>
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 13, color: CC.frostFaint }}>t/s avg</span>
          </div>
          <TimeChart data={series} valueKey="tps" range={range} height={196} color={CC.green} label="t/s" unit=" t/s" fmt={(v) => v.toFixed(0)} />
        </Panel>
      </div>

      <SectionHead num="02" title="Models & activity" />
      <div style={{ display: "grid", gridTemplateColumns: "1.3fr 1fr", gap: 18 }}>
        <Panel title="model load distribution" right={<button onClick={() => onDrill("models")} style={linkBtn}>view all →</button>}>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {models.slice(0, 6).map((m) => (
              <div key={m.id} style={{ display: "grid", gridTemplateColumns: "180px 1fr 64px", alignItems: "center", gap: 14 }}>
                <ModelDot color={m.color} name={m.name} sub={m.params} />
                <BarRow value={m.requests} max={maxReq} color={m.color} />
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: CC.frostSoft, textAlign: "right" }}>{fmtInt(m.requests)}</span>
              </div>
            ))}
          </div>
        </Panel>
        <Panel title="request volume — 7d × 24h">
          <Heatmap grid={OBS.heatmap()} height={186} />
        </Panel>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 18 }}>
        <Panel title="time to first token — distribution">
          <Histogram bins={OBS.ttftHistogram(range)} height={186} />
        </Panel>
        <Panel title="recent sessions" right={<button onClick={() => onDrill("sessions")} style={linkBtn}>session history →</button>} pad={0}>
          <Table head={[{ label: "session" }, { label: "client" }, { label: "turns", align: "right" }, { label: "status", align: "right" }]}>
            {sessions.map((s) => (
              <tr key={s.id} className="obs-tr" onClick={() => onDrill("sessions", s.id)} style={{ cursor: "pointer" }}>
                <td style={tdMono}>{s.id}</td>
                <td style={td}><ModelDot color={s.color} name={s.client} sub={s.primaryModel} /></td>
                <td style={{ ...tdMono, textAlign: "right" }}>{s.turns}</td>
                <td style={{ ...td, textAlign: "right" }}><Status s={s.status} /></td>
              </tr>
            ))}
          </Table>
        </Panel>
      </div>
    </div>
  );
}

function Legend({ c, t }) {
  return <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontFamily: "var(--font-mono)", fontSize: 10.5, color: CC.frostFaint }}><span style={{ width: 10, height: 10, background: c }}></span>{t}</span>;
}

/* ===================== LIVE STREAM ===================== */
function LiveScreen({ live, liveBuf, feed }) {
  const last = liveBuf[liveBuf.length - 1] || { tps: 44, vram: 64, ttft: 240 };
  const tpsSpark = liveBuf.map((d) => d.tps);
  const vramSpark = liveBuf.map((d) => d.vram);
  const reqRate = liveBuf.slice(-10).reduce((a, d) => a + d.requests, 0);
  const models = OBS.MODELS.slice(0, 4);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      {!live && (
        <div style={{ border: `1px solid ${CC.amber}`, borderLeft: `2px solid ${CC.amber}`, background: CC.ink1, padding: "12px 18px", fontFamily: "var(--font-mono)", fontSize: 12.5, color: CC.frostSoft }}>
          ⚠ stream paused — resume from the topbar to continue sampling at 1 Hz.
        </div>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 18 }}>
        <Panel title="live throughput">
          <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 40, fontWeight: 600, color: CC.green, letterSpacing: "-0.01em" }}>{last.tps.toFixed(1)}</span>
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 13, color: CC.frostFaint }}>t/s</span>
          </div>
          <div style={{ marginTop: 10 }}><Sparkline data={tpsSpark.length > 1 ? tpsSpark : [0, 0]} height={42} color={CC.green} /></div>
        </Panel>
        <Panel title="latency · ttft">
          <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 40, fontWeight: 600, color: CC.frost }}>{Math.round(last.ttft)}</span>
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 13, color: CC.frostFaint }}>ms</span>
          </div>
          <div style={{ marginTop: 10 }}><Sparkline data={liveBuf.map((d) => d.ttft).length > 1 ? liveBuf.map((d) => d.ttft) : [0, 0]} height={42} color={CC.amber} /></div>
        </Panel>
        <Panel title="requests / 10s">
          <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 40, fontWeight: 600, color: CC.frost }}>{reqRate}</span>
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 13, color: CC.frostFaint }}>req</span>
          </div>
          <div style={{ marginTop: 10 }}><Sparkline data={liveBuf.map((d) => d.requests).length > 1 ? liveBuf.map((d) => d.requests) : [0, 0]} height={42} color={CC.cyan} fill={false} strokeW={1.6} /></div>
        </Panel>
        <Panel title="vram utilization" bodyStyle={{ display: "flex", justifyContent: "center", paddingTop: 6, paddingBottom: 6 }}>
          <ArcGauge value={last.vram} size={138} sub="48 GB total" />
        </Panel>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1.5fr 1fr", gap: 18, alignItems: "start" }}>
        <Panel title="incoming requests" right={<LiveDot on={live} />} pad={0}>
          <div style={{ maxHeight: 420, overflowY: "auto" }}>
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, lineHeight: 1.5 }}>
              {feed.map((f, i) => (
                <div key={f.id} className={i === 0 ? "obs-feed obs-feed-new" : "obs-feed"} style={{ display: "grid", gridTemplateColumns: "62px 1fr auto", gap: 12, padding: "9px 18px", borderBottom: `1px solid ${CC.ruleSoft}`, alignItems: "center" }}>
                  <span style={{ color: CC.frostDim }}>{new Date(f.t).toLocaleTimeString("en-GB")}</span>
                  <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <span style={{ width: 7, height: 7, background: f.color, flexShrink: 0 }}></span>
                    <span style={{ color: CC.cyan }}>{f.client}</span>
                    <span style={{ color: CC.frostDim }}>→</span>
                    <span style={{ color: CC.frostSoft, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{f.modelName}</span>
                  </span>
                  <span style={{ display: "flex", gap: 14, alignItems: "center" }}>
                    <span style={{ color: CC.frostFaint }}>{fmtInt(f.tokensOut)} tok</span>
                    <span style={{ color: f.status === "ok" ? CC.green : f.status === "timeout" ? CC.amber : CC.rust }}>{f.tps} t/s</span>
                  </span>
                </div>
              ))}
              {feed.length === 0 && <div style={{ padding: 24, color: CC.frostDim }}>Waiting for requests…</div>}
            </div>
          </div>
        </Panel>
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <Panel title="vram timeline">
            <Sparkline data={vramSpark.length > 1 ? vramSpark : [0, 0]} height={70} color={CC.cyan} />
            <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8, fontFamily: "var(--font-mono)", fontSize: 10.5, color: CC.frostDim }}>
              <span>−{liveBuf.length}s</span><span>{last.vram.toFixed(1)}% now</span>
            </div>
          </Panel>
          <Panel title="loaded models">
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {models.map((m, i) => (
                <div key={m.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <ModelDot color={m.color} name={m.name} sub={m.params} />
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: i < 3 ? CC.green : CC.frostDim }}>{i < 3 ? "● resident" : "· evicted"}</span>
                </div>
              ))}
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}

const linkBtn = { background: "transparent", border: "none", color: CC.cyan, fontFamily: "var(--font-mono)", fontSize: 11, cursor: "pointer", textTransform: "uppercase", letterSpacing: "0.08em", fontWeight: 600 };
const td = { padding: "10px 14px", borderBottom: `1px solid ${CC.ruleSoft}`, color: CC.frostSoft };
const tdMono = { padding: "10px 14px", borderBottom: `1px solid ${CC.ruleSoft}`, color: CC.frost, fontFamily: "var(--font-mono)", fontSize: 12 };

Object.assign(window, { OverviewScreen, LiveScreen, SectionHead, sparkOf, linkBtn, td, tdMono, Legend });
