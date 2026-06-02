/* ============================================================
   Substrate Observe — Costs, Tool usage, Config & changes
   ============================================================ */
const { useState: useStateAc, useMemo: useMemoAc } = React;

/* ===================== COSTS ===================== */
function CostsScreen({ range }) {
  const series = OBS.buildSeries(range);
  const s = OBS.summary(range);
  const models = useMemoAc(() => OBS.modelStats(range).sort((a, b) => b.cost - a.cost), [range]);
  const maxCost = Math.max(...models.map((m) => m.cost), 0.01);
  // local economics: electricity + amortized hardware
  const kwh = s.tokensTotal / 1e6 * 0.31; // kWh per M tokens
  const gpuHours = series.length * (OBS.RANGES[range].stepMs / 3.6e6) * 0.72;
  const cloudEquiv = s.tokensTotal / 1e6 * 3.1; // what an equivalent hosted API would cost
  const saved = cloudEquiv - s.cost;
  const monthMult = { "1h": 720, "24h": 30, "7d": 4.3, "30d": 1 }[range];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 1, background: CC.rule, border: `1px solid ${CC.rule}` }}>
        {[
          { label: "consumption", value: "$" + s.cost.toFixed(2), sub: `${OBS.RANGES[range].label}` },
          { label: "blended rate", value: "$" + (s.cost / (s.tokensTotal / 1e6) || 0).toFixed(2), sub: "per M tokens" },
          { label: "energy", value: kwh.toFixed(1), unit: "kWh", sub: gpuHours.toFixed(0) + " gpu-hours" },
          { label: "projected / mo", value: "$" + (s.cost * monthMult).toFixed(0), sub: "at current rate" },
        ].map((k) => (
          <div key={k.label} style={{ background: CC.ink1, padding: "16px 18px" }}>
            <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 10 }}>{k.label}</Eyebrow>
            <div style={{ display: "flex", alignItems: "baseline", gap: 5 }}>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 30, fontWeight: 600, color: CC.frost }}>{k.value}</span>
              {k.unit && <span style={{ fontFamily: "var(--font-mono)", fontSize: 13, color: CC.frostFaint }}>{k.unit}</span>}
            </div>
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: CC.frostDim, marginTop: 8 }}>{k.sub}</div>
          </div>
        ))}
      </div>

      {/* savings callout */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 1, background: CC.rule, border: `1px solid ${CC.rule}`, borderLeft: `2px solid ${CC.green}` }}>
        <div style={{ background: CC.ink1, padding: "18px 22px" }}>
          <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 8 }}>local cost</Eyebrow>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 24, color: CC.frost }}>${s.cost.toFixed(2)}</div>
        </div>
        <div style={{ background: CC.ink1, padding: "18px 22px" }}>
          <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 8 }}>equivalent hosted api</Eyebrow>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 24, color: CC.frostSoft }}>${cloudEquiv.toFixed(2)}</div>
        </div>
        <div style={{ background: CC.ink1, padding: "18px 22px" }}>
          <Eyebrow style={{ color: CC.green, fontSize: 9.5, marginBottom: 8 }}>avoided spend</Eyebrow>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 24, color: CC.green }}>${saved.toFixed(2)}</span>
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: CC.green }}>▼ {((saved / cloudEquiv) * 100).toFixed(0)}%</span>
          </div>
        </div>
      </div>

      <SectionHead num="01" title="Consumption over time" />
      <Panel title="cost — accrued per bucket">
        <TimeChart data={series} valueKey="cost" range={range} height={216} color={CC.cyanBright} label="cost" unit="" fmt={(v) => "$" + v.toFixed(v < 0.1 ? 3 : 2)} />
      </Panel>

      <SectionHead num="02" title="By model" />
      <Panel pad={0}>
        <Table head={[{ label: "model" }, { label: "tokens", align: "right" }, { label: "$/M", align: "right" }, { label: "share" }, { label: "cost", align: "right" }]}>
          {models.map((m) => (
            <tr key={m.id} className="obs-tr">
              <td style={td}><ModelDot color={m.color} name={`${m.name} ${m.params}`} sub={m.quant} /></td>
              <td style={{ ...tdMono, textAlign: "right" }}>{fmtNum(m.tokensIn + m.tokensOut)}</td>
              <td style={{ ...tdMono, textAlign: "right", color: CC.frostFaint }}>${(m.cost / ((m.tokensIn + m.tokensOut) / 1e6) || 0).toFixed(2)}</td>
              <td style={{ ...td, width: "32%" }}><BarRow value={m.cost} max={maxCost} color={m.color} /></td>
              <td style={{ ...tdMono, textAlign: "right", color: CC.frost }}>${m.cost.toFixed(2)}</td>
            </tr>
          ))}
        </Table>
      </Panel>
    </div>
  );
}

/* ===================== TOOL USAGE ===================== */
function ToolsScreen({ range }) {
  const tools = useMemoAc(() => OBS.toolStats(range), [range]);
  const maxCalls = Math.max(...tools.map((t) => t.calls), 1);
  const totalCalls = tools.reduce((a, t) => a + t.calls, 0);
  const totalErr = tools.reduce((a, t) => a + t.errors, 0);
  const avgSuccess = totalCalls ? (1 - totalErr / totalCalls) : 1;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 1, background: CC.rule, border: `1px solid ${CC.rule}` }}>
        {[
          { label: "tool calls", value: fmtInt(totalCalls) },
          { label: "distinct tools", value: String(tools.length) },
          { label: "success rate", value: (avgSuccess * 100).toFixed(1), unit: "%" },
          { label: "failed calls", value: fmtInt(totalErr) },
        ].map((k) => (
          <div key={k.label} style={{ background: CC.ink1, padding: "16px 18px" }}>
            <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 10 }}>{k.label}</Eyebrow>
            <div style={{ display: "flex", alignItems: "baseline", gap: 5 }}>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 30, fontWeight: 600, color: CC.frost }}>{k.value}</span>
              {k.unit && <span style={{ fontFamily: "var(--font-mono)", fontSize: 13, color: CC.frostFaint }}>{k.unit}</span>}
            </div>
          </div>
        ))}
      </div>

      <SectionHead num="01" title="Tool invocation ranking" />
      <Panel pad={0}>
        <Table head={[{ label: "tool" }, { label: "calls", align: "right" }, { label: "volume" }, { label: "success", align: "right" }, { label: "avg latency", align: "right" }, { label: "trend" }]}>
          {tools.map((t) => (
            <tr key={t.name} className="obs-tr">
              <td style={{ ...tdMono, color: CC.cyan }}>{t.name}()</td>
              <td style={{ ...tdMono, textAlign: "right" }}>{fmtInt(t.calls)}</td>
              <td style={{ ...td, width: "26%" }}><BarRow value={t.calls} max={maxCalls} color={CC.cyan} /></td>
              <td style={{ ...tdMono, textAlign: "right", color: t.success > 0.95 ? CC.green : t.success > 0.9 ? CC.amber : CC.rust }}>{(t.success * 100).toFixed(1)}%</td>
              <td style={{ ...tdMono, textAlign: "right", color: CC.frostSoft }}>{t.latency}ms</td>
              <td style={{ ...td, width: 90 }}><Sparkline data={t.spark} width={80} height={24} color={CC.steel} fill={false} /></td>
            </tr>
          ))}
        </Table>
      </Panel>
    </div>
  );
}

/* ===================== CONFIG & CHANGES ===================== */
function SettingsScreen() {
  const [cfg, setCfg] = useStateAc({
    default_model: "qwen25-coder-32b", context_length: "32768", max_concurrent: "4",
    gpu_layers: "all", flash_attention: "on", quantization: "Q5_K_M",
  });
  const fields = [
    { k: "default_model", label: "default model", type: "select", opts: OBS.MODELS.map((m) => m.id) },
    { k: "context_length", label: "context length", type: "select", opts: ["8192", "16384", "32768", "65536", "131072"] },
    { k: "max_concurrent", label: "max concurrent requests", type: "select", opts: ["1", "2", "4", "8"] },
    { k: "gpu_layers", label: "gpu layers offloaded", type: "select", opts: ["0", "16", "33", "all"] },
    { k: "flash_attention", label: "flash attention", type: "select", opts: ["on", "off"] },
    { k: "quantization", label: "default quantization", type: "select", opts: ["Q4_K_M", "Q5_K_M", "Q6_K", "Q8_0"] },
  ];

  const kindColor = { config: CC.cyan, model: CC.amber, deploy: CC.green };
  function ago(t) {
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 60) return m + "m ago";
    const h = Math.round(m / 60);
    if (h < 24) return h + "h ago";
    return Math.round(h / 24) + "d ago";
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      <SectionHead num="01" title="Runtime configuration" right={<span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: CC.frostDim }}>llama.cpp · v0.4.2</span>} />
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 18 }}>
        <Panel title="active parameters">
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {fields.map((f) => (
              <div key={f.k} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 14 }}>
                <label style={{ fontFamily: "var(--font-ui)", fontSize: 13.5, color: CC.frostSoft }}>{f.label}</label>
                <select value={cfg[f.k]} onChange={(e) => setCfg({ ...cfg, [f.k]: e.target.value })} style={{ ...selStyle, minWidth: 150 }}>
                  {f.opts.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </div>
            ))}
          </div>
          <div style={{ marginTop: 20, paddingTop: 18, borderTop: `1px solid ${CC.rule}`, display: "flex", gap: 12 }}>
            <button style={{ background: CC.cyan, color: CC.ink, border: "none", padding: "9px 18px", fontFamily: "var(--font-ui)", fontSize: 14, fontWeight: 600, cursor: "pointer" }}>Apply &amp; reload</button>
            <button style={{ background: "transparent", color: CC.frostSoft, border: `1px solid ${CC.rule}`, padding: "9px 18px", fontFamily: "var(--font-ui)", fontSize: 14, fontWeight: 600, cursor: "pointer" }}>Revert</button>
          </div>
        </Panel>
        <Panel title="config snapshot">
          <div style={{ background: CC.ink, border: `1px solid ${CC.ruleSoft}`, borderLeft: `2px solid ${CC.cyan}`, padding: "14px 16px", fontFamily: "var(--font-mono)", fontSize: 12.5, lineHeight: 1.85, color: CC.frostSoft }}>
            <div style={{ color: CC.frostDim }}># substrate.observe.toml</div>
            {Object.entries(cfg).map(([k, v]) => (
              <div key={k}><span style={{ color: CC.cyanBright }}>{k}</span> = <span style={{ color: CC.amber }}>"{v}"</span></div>
            ))}
          </div>
          <div style={{ marginTop: 16, fontFamily: "var(--font-mono)", fontSize: 11.5, color: CC.frostDim, lineHeight: 1.6 }}>
            Changes are versioned and projected to every connected runtime on apply. Drift between authored and live config is flagged in the change log.
          </div>
        </Panel>
      </div>

      <SectionHead num="02" title="Change history" />
      <Panel pad={0}>
        <div>
          {OBS.CHANGES.map((c, i) => (
            <div key={i} style={{ display: "grid", gridTemplateColumns: "12px 1fr auto", gap: 16, padding: "16px 24px", borderBottom: i < OBS.CHANGES.length - 1 ? `1px solid ${CC.ruleSoft}` : "none", alignItems: "start" }}>
              <span style={{ width: 9, height: 9, background: kindColor[c.kind] || CC.frostFaint, marginTop: 5 }}></span>
              <div>
                <div style={{ fontFamily: "var(--font-mono)", fontSize: 13, color: CC.frost }}>
                  <span style={{ color: CC.frostSoft }}>{c.field}</span>
                  {c.model && <span style={{ color: CC.frostDim }}> · {c.model}</span>}
                </div>
                <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: CC.frostFaint, marginTop: 5, display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ color: CC.rust }}>{c.from}</span>
                  <span style={{ color: CC.frostDim }}>→</span>
                  <span style={{ color: CC.green }}>{c.to}</span>
                </div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: CC.frostSoft }}>{c.who}</div>
                <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: CC.frostDim, marginTop: 4 }}>{ago(c.t)}</div>
              </div>
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
}

Object.assign(window, { CostsScreen, ToolsScreen, SettingsScreen });
