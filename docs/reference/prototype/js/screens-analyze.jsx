/* ============================================================
   Substrate Observe — Models + Job history screens
   ============================================================ */
const { useState: useStateA, useMemo: useMemoA } = React;

function modelSeries(range, model) {
  const base = OBS.buildSeries(range);
  return base.map((p) => ({
    t: p.t,
    tps: Math.max(5, model.baseTps + (p.tps - 44) * 0.6 + OBS.gauss(0, model.baseTps * 0.04)),
    ttft: Math.max(60, model.baseTtft + (p.ttft - 260) * 0.5),
    tokensIn: Math.round(p.tokensIn * model.share),
    tokensOut: Math.round(p.tokensOut * model.share),
    requests: Math.max(0, Math.round(p.requests * model.share)),
    ctxUse: p.ctxUse,
  }));
}

/* ===================== MODELS ===================== */
function ModelsScreen({ range }) {
  const stats = useMemoA(() => OBS.modelStats(range), [range]);
  const [selId, setSel] = useStateA(stats[0].id);
  const sel = stats.find((m) => m.id === selId) || stats[0];
  const ser = useMemoA(() => modelSeries(range, sel), [range, selId]);
  const maxTps = Math.max(...stats.map((m) => m.p50), 1);
  const maxReq = Math.max(...stats.map((m) => m.requests), 1);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      {/* model picker chips */}
      <div style={{ display: "flex", gap: 1, flexWrap: "wrap", background: CC.rule, border: `1px solid ${CC.rule}` }}>
        {stats.map((m) => {
          const active = m.id === selId;
          return (
            <button key={m.id} onClick={() => setSel(m.id)} style={{
              background: active ? CC.ink2 : CC.ink1, border: "none", borderTop: active ? `2px solid ${m.color}` : "2px solid transparent",
              padding: "13px 18px", cursor: "pointer", textAlign: "left", flex: "1 1 150px", transition: "background .12s",
            }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                <span style={{ width: 9, height: 9, background: m.color }}></span>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 13, color: active ? CC.frost : CC.frostSoft, fontWeight: 600 }}>{m.name} {m.params}</span>
              </div>
              <div style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: CC.frostDim }}>{m.tps.toFixed(0)} t/s · {m.loaded ? "resident" : "evicted"}</div>
            </button>
          );
        })}
      </div>

      {/* selected detail */}
      <SectionHead num="01" title={`${sel.name} ${sel.params}`} right={<span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: CC.frostDim }}>{sel.quant} · {sel.sizeGB} GB · ctx {fmtNum(sel.ctxMax)}</span>} />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 1, background: CC.rule, border: `1px solid ${CC.rule}` }}>
        {[
          { label: "requests", value: fmtInt(sel.requests) },
          { label: "throughput", value: sel.tps.toFixed(1), unit: "t/s" },
          { label: "ttft p50", value: Math.round(sel.ttft), unit: "ms" },
          { label: "tokens", value: fmtNum(sel.tokensIn + sel.tokensOut) },
          { label: "error rate", value: sel.errRate.toFixed(2), unit: "%" },
          { label: "avg context", value: (sel.ctxAvg * 100).toFixed(0), unit: "%" },
          { label: "consumption", value: "$" + sel.cost.toFixed(2) },
          { label: "vram footprint", value: sel.sizeGB, unit: "GB" },
        ].map((k) => (
          <div key={k.label} style={{ background: CC.ink1, padding: "14px 16px" }}>
            <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 8 }}>{k.label}</Eyebrow>
            <div style={{ display: "flex", alignItems: "baseline", gap: 5 }}>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 24, fontWeight: 600, color: CC.frost }}>{k.value}</span>
              {k.unit && <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: CC.frostFaint }}>{k.unit}</span>}
            </div>
          </div>
        ))}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1.5fr 1fr", gap: 18 }}>
        <Panel title="throughput over time">
          <TimeChart data={ser} valueKey="tps" range={range} height={216} color={sel.color} label="t/s" unit=" t/s" fmt={(v) => v.toFixed(0)} />
        </Panel>
        <Panel title="speed percentiles">
          <div style={{ marginBottom: 18, paddingBottom: 18, borderBottom: `1px solid ${CC.rule}` }}>
            <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 12 }}>tokens / second</Eyebrow>
            <PercentileBar p50={sel.p50} p95={sel.p95} p99={sel.p99} max={maxTps} unit=" t/s" />
          </div>
          <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 12 }}>time to first token</Eyebrow>
          <PercentileBar p50={sel.ttft} p95={sel.ttft * 1.9} p99={sel.ttft * 3.1} max={sel.ttft * 3.4} unit=" ms" />
        </Panel>
      </div>

      {/* compare all */}
      <SectionHead num="02" title="Compare all models" />
      <Panel pad={0}>
        <Table head={[{ label: "model" }, { label: "requests", align: "right" }, { label: "tokens", align: "right" }, { label: "t/s", align: "right" }, { label: "ttft", align: "right" }, { label: "err %", align: "right" }, { label: "cost", align: "right" }, { label: "trend" }]}>
          {stats.map((m) => (
            <tr key={m.id} className="obs-tr" onClick={() => setSel(m.id)} style={{ cursor: "pointer", background: m.id === selId ? CC.ink1 : "transparent" }}>
              <td style={td}><ModelDot color={m.color} name={`${m.name} ${m.params}`} sub={m.quant} /></td>
              <td style={{ ...tdMono, textAlign: "right" }}>{fmtInt(m.requests)}</td>
              <td style={{ ...tdMono, textAlign: "right" }}>{fmtNum(m.tokensIn + m.tokensOut)}</td>
              <td style={{ ...tdMono, textAlign: "right", color: CC.green }}>{m.tps.toFixed(1)}</td>
              <td style={{ ...tdMono, textAlign: "right" }}>{Math.round(m.ttft)}</td>
              <td style={{ ...tdMono, textAlign: "right", color: m.errRate > 1 ? CC.amber : CC.frostSoft }}>{m.errRate.toFixed(2)}</td>
              <td style={{ ...tdMono, textAlign: "right" }}>${m.cost.toFixed(2)}</td>
              <td style={{ ...td, width: 110 }}><Sparkline data={m.spark} width={100} height={26} color={m.color} fill={false} /></td>
            </tr>
          ))}
        </Table>
      </Panel>
    </div>
  );
}

/* ===================== JOB HISTORY ===================== */
function JobsScreen({ range, openJob, onOpenJob }) {
  const all = useMemoA(() => OBS.recentJobs(46), [range]);
  const [fStatus, setFStatus] = useStateA("all");
  const [fModel, setFModel] = useStateA("all");
  const [q, setQ] = useStateA("");

  const filtered = all.filter((j) =>
    (fStatus === "all" || j.status === fStatus) &&
    (fModel === "all" || j.model === fModel) &&
    (q === "" || (j.id + j.client + j.modelName + j.endpoint).toLowerCase().includes(q.toLowerCase()))
  );
  const counts = { all: all.length, ok: all.filter((j) => j.status === "ok").length, error: all.filter((j) => j.status === "error").length, timeout: all.filter((j) => j.status === "timeout").length };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18, position: "relative" }}>
      {/* filter bar */}
      <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
        <Segmented options={[{ value: "all", label: `all ${counts.all}` }, { value: "ok", label: `ok ${counts.ok}` }, { value: "error", label: `err ${counts.error}` }, { value: "timeout", label: `t/o ${counts.timeout}` }]} value={fStatus} onChange={setFStatus} />
        <select value={fModel} onChange={(e) => setFModel(e.target.value)} style={selStyle}>
          <option value="all">all models</option>
          {OBS.MODELS.map((m) => <option key={m.id} value={m.id}>{m.name} {m.params}</option>)}
        </select>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="filter by id, client, endpoint…" style={{ ...inputStyle, flex: 1, minWidth: 200 }} />
        <span style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, color: CC.frostDim }}>{filtered.length} of {all.length} jobs</span>
      </div>

      <Panel pad={0}>
        <Table head={[{ label: "job id" }, { label: "time" }, { label: "client" }, { label: "model" }, { label: "type" }, { label: "tok in/out", align: "right" }, { label: "t/s", align: "right" }, { label: "ttft", align: "right" }, { label: "tools", align: "right" }, { label: "status", align: "right" }]}>
          {filtered.map((j) => (
            <tr key={j.id} className="obs-tr" onClick={() => onOpenJob(j)} style={{ cursor: "pointer", background: openJob && openJob.id === j.id ? CC.ink2 : "transparent" }}>
              <td style={tdMono}>{j.id}</td>
              <td style={{ ...tdMono, color: CC.frostFaint }}>{new Date(j.t).toLocaleTimeString("en-GB")}</td>
              <td style={{ ...tdMono, color: CC.cyan }}>{j.client}</td>
              <td style={td}><ModelDot color={j.color} name={j.modelName} /></td>
              <td style={{ ...tdMono, color: CC.frostFaint }}>{j.type}</td>
              <td style={{ ...tdMono, textAlign: "right" }}>{fmtNum(j.tokensIn)}/{fmtNum(j.tokensOut)}</td>
              <td style={{ ...tdMono, textAlign: "right", color: CC.green }}>{j.tps}</td>
              <td style={{ ...tdMono, textAlign: "right" }}>{j.ttft}ms</td>
              <td style={{ ...tdMono, textAlign: "right", color: j.tools ? CC.frost : CC.frostDim }}>{j.tools || "—"}</td>
              <td style={{ ...td, textAlign: "right" }}><Status s={j.status} /></td>
            </tr>
          ))}
        </Table>
      </Panel>

      {openJob && <JobDrawer job={openJob} onClose={() => onOpenJob(null)} />}
    </div>
  );
}

function JobDrawer({ job, onClose }) {
  const genMs = Math.max(1, job.duration - job.ttft);
  const total = job.ttft + genMs;
  const m = OBS.MODELS.find((x) => x.id === job.model) || {};
  return (
    <div className="obs-drawer-bg" onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(5,9,17,0.6)", zIndex: 80 }}>
      <div className="obs-drawer" onClick={(e) => e.stopPropagation()} style={{ position: "absolute", top: 0, right: 0, width: 460, maxWidth: "92vw", height: "100%", background: CC.ink1, borderLeft: `1px solid ${CC.rule}`, overflowY: "auto" }}>
        <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 24px", borderBottom: `1px solid ${CC.rule}`, position: "sticky", top: 0, background: CC.ink1, zIndex: 2 }}>
          <div>
            <Eyebrow>job detail</Eyebrow>
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 16, color: CC.frost, marginTop: 6 }}>{job.id}</div>
          </div>
          <button onClick={onClose} style={{ background: "transparent", border: `1px solid ${CC.rule}`, color: CC.frostSoft, padding: "6px 12px", cursor: "pointer", fontFamily: "var(--font-mono)", fontSize: 12 }}>esc ✕</button>
        </header>
        <div style={{ padding: 24, display: "flex", flexDirection: "column", gap: 22 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <ModelDot color={job.color} name={job.modelName} sub={m.quant} />
            <Status s={job.status} />
          </div>

          {/* request waterfall */}
          <div>
            <Eyebrow style={{ color: CC.frostFaint, marginBottom: 10 }}>request waterfall</Eyebrow>
            <div style={{ display: "flex", height: 26, border: `1px solid ${CC.rule}` }}>
              <div style={{ width: `${(job.ttft / total) * 100}%`, background: CC.amber, opacity: 0.7 }}></div>
              <div style={{ width: `${(genMs / total) * 100}%`, background: CC.cyan, opacity: 0.7 }}></div>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8, fontFamily: "var(--font-mono)", fontSize: 10.5, color: CC.frostFaint }}>
              <span style={{ color: CC.amber }}>ttft {job.ttft}ms</span>
              <span style={{ color: CC.cyan }}>generation {genMs}ms</span>
              <span>total {(total / 1000).toFixed(2)}s</span>
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1, background: CC.rule, border: `1px solid ${CC.rule}` }}>
            {[
              ["tokens in", fmtInt(job.tokensIn)], ["tokens out", fmtInt(job.tokensOut)],
              ["throughput", job.tps + " t/s"], ["context used", (job.ctx * 100).toFixed(1) + "%"],
              ["tool calls", String(job.tools)], ["consumption", "$" + job.cost.toFixed(4)],
            ].map(([k, v]) => (
              <div key={k} style={{ background: CC.ink1, padding: "12px 14px" }}>
                <Eyebrow style={{ color: CC.frostFaint, fontSize: 9, marginBottom: 6 }}>{k}</Eyebrow>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 16, color: CC.frost }}>{v}</span>
              </div>
            ))}
          </div>

          <div>
            <Eyebrow style={{ color: CC.frostFaint, marginBottom: 10 }}>request</Eyebrow>
            <div style={{ background: CC.ink, border: `1px solid ${CC.ruleSoft}`, borderLeft: `2px solid ${CC.cyan}`, padding: "12px 14px", fontFamily: "var(--font-mono)", fontSize: 12, color: CC.frostSoft, lineHeight: 1.7 }}>
              <div><span style={{ color: CC.cyan }}>POST</span> {job.endpoint}</div>
              <div><span style={{ color: CC.frostDim }}>client</span>  {job.client}</div>
              <div><span style={{ color: CC.frostDim }}>model</span>   {job.model}</div>
              <div><span style={{ color: CC.frostDim }}>stream</span>  true</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const selStyle = { background: CC.ink2, color: CC.frost, border: `1px solid ${CC.rule}`, borderRadius: 2, padding: "8px 11px", fontFamily: "var(--font-mono)", fontSize: 12.5, cursor: "pointer" };
const inputStyle = { background: "transparent", color: CC.frost, border: `1px solid ${CC.rule}`, borderRadius: 2, padding: "8px 11px", fontFamily: "var(--font-mono)", fontSize: 12.5, outline: "none" };

Object.assign(window, { ModelsScreen, JobsScreen, JobDrawer, modelSeries, selStyle, inputStyle });
