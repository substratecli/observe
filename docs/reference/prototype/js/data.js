/* ============================================================
   Substrate Observe — mock telemetry layer
   Deterministic (seeded) so layouts are stable across reloads,
   with a live-ticking simulator for the real-time stream.
   Everything hangs off window.OBS.
   ============================================================ */
(function () {
  "use strict";

  // ---- seeded RNG (mulberry32) ----
  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const R = rng(20260602);
  const rand = (lo, hi) => lo + (hi - lo) * R();
  const randi = (lo, hi) => Math.floor(rand(lo, hi + 1));
  const pick = (arr) => arr[Math.floor(R() * arr.length)];
  function gauss(mean, sd) {
    let u = 0, v = 0;
    while (u === 0) u = R();
    while (v === 0) v = R();
    return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  // ---- the local model fleet ----
  const MODELS = [
    { id: "qwen25-coder-32b", name: "Qwen2.5 Coder", params: "32B", quant: "Q5_K_M", sizeGB: 23.1, ctxMax: 32768, baseTps: 41, baseTtft: 240, color: "var(--cyan)", share: 0.34 },
    { id: "llama33-70b", name: "Llama 3.3", params: "70B", quant: "Q4_K_M", sizeGB: 42.5, ctxMax: 131072, baseTps: 18, baseTtft: 520, color: "#8FA6FF", share: 0.22 },
    { id: "deepseek-r1-14b", name: "DeepSeek-R1", params: "14B", quant: "Q4_K_M", sizeGB: 9.0, ctxMax: 65536, baseTps: 58, baseTtft: 180, color: "#7BC97F", share: 0.18 },
    { id: "mistral-small-24b", name: "Mistral Small", params: "24B", quant: "Q4_K_M", sizeGB: 14.3, ctxMax: 32768, baseTps: 47, baseTtft: 210, color: "#E0B848", share: 0.14 },
    { id: "gemma2-9b", name: "Gemma 2", params: "9B", quant: "Q6_K", sizeGB: 7.6, ctxMax: 8192, baseTps: 72, baseTtft: 120, color: "#C58BF0", share: 0.08 },
    { id: "phi4-14b", name: "Phi-4", params: "14B", quant: "Q4_K_M", sizeGB: 8.4, ctxMax: 16384, baseTps: 55, baseTtft: 160, color: "#E07A4A", share: 0.04 },
  ];

  const TOOLS = [
    { id: "read_file", calls: 0, base: 0.99 },
    { id: "edit_file", calls: 0, base: 0.97 },
    { id: "run_shell", calls: 0, base: 0.93 },
    { id: "grep_search", calls: 0, base: 0.995 },
    { id: "web_fetch", calls: 0, base: 0.91 },
    { id: "sql_query", calls: 0, base: 0.96 },
    { id: "vector_search", calls: 0, base: 0.98 },
    { id: "python_exec", calls: 0, base: 0.89 },
    { id: "write_file", calls: 0, base: 0.985 },
    { id: "http_request", calls: 0, base: 0.88 },
  ];

  const JOB_TYPES = ["chat", "completion", "agent", "embedding", "tool-call"];

  // diurnal load curve (0..1) by hour-of-day — engineering team, peaks midday
  function loadAt(hour) {
    const h = Math.floor(((hour % 24) + 24) % 24);
    const curve = [0.18, 0.12, 0.09, 0.07, 0.06, 0.08, 0.14, 0.28, 0.52, 0.78,
      0.92, 0.97, 0.88, 0.95, 1.0, 0.96, 0.84, 0.72, 0.58, 0.46,
      0.38, 0.32, 0.26, 0.22];
    return curve[h];
  }

  // ---- time-series generator for a given range ----
  // ranges: '1h' (60 x 1min), '24h' (96 x 15min), '7d' (168 x 1h), '30d' (120 x 6h)
  const RANGES = {
    "1h": { points: 60, stepMs: 60 * 1000, label: "last hour", tick: "1m" },
    "24h": { points: 96, stepMs: 15 * 60 * 1000, label: "last 24 hours", tick: "15m" },
    "7d": { points: 168, stepMs: 60 * 60 * 1000, label: "last 7 days", tick: "1h" },
    "30d": { points: 120, stepMs: 6 * 60 * 60 * 1000, label: "last 30 days", tick: "6h" },
  };

  const seriesCache = {};
  function buildSeries(range) {
    if (seriesCache[range]) return seriesCache[range];
    const cfg = RANGES[range];
    const now = Date.now();
    const pts = [];
    let drift = 0;
    for (let i = cfg.points - 1; i >= 0; i--) {
      const t = now - i * cfg.stepMs;
      const d = new Date(t);
      const hourFrac = d.getHours() + d.getMinutes() / 60;
      const load = loadAt(hourFrac) * (0.85 + 0.3 * R());
      drift += gauss(0, 0.04);
      const reqScale = range === "1h" ? 5 : range === "24h" ? 11 : range === "7d" ? 34 : 180;
      const requests = Math.max(0, Math.round(load * reqScale + gauss(0, reqScale * 0.18)));
      const inPer = gauss(2400, 700);
      const outPer = gauss(720, 220);
      const tokensIn = Math.max(0, Math.round(requests * inPer));
      const tokensOut = Math.max(0, Math.round(requests * outPer));
      const tps = Math.max(6, gauss(44 + drift * 6, 7) - load * 5);
      const ttft = Math.max(70, gauss(260 + load * 140, 60));
      const vram = Math.min(98, Math.max(28, 52 + load * 38 + gauss(0, 4)));
      const errRate = Math.max(0, gauss(0.9 + load * 0.7, 0.5));
      const cost = (tokensIn + tokensOut) / 1e6 * 0.42; // $/M tokens-equiv (electricity+amort)
      const ctxUse = Math.min(0.99, Math.max(0.08, gauss(0.34 + load * 0.18, 0.08)));
      const toolCalls = Math.round(requests * gauss(1.6, 0.5));
      pts.push({ t, requests, tokensIn, tokensOut, tps, ttft, vram, errRate, cost, ctxUse, toolCalls });
    }
    seriesCache[range] = pts;
    return pts;
  }

  function sum(pts, k) { return pts.reduce((a, p) => a + p[k], 0); }
  function avg(pts, k) { return pts.length ? sum(pts, k) / pts.length : 0; }

  // KPI summary for a range, with delta vs the previous equal window (synthesized)
  function summary(range) {
    const pts = buildSeries(range);
    const tokensIn = sum(pts, "tokensIn");
    const tokensOut = sum(pts, "tokensOut");
    const requests = sum(pts, "requests");
    const tps = avg(pts, "tps");
    const ttft = avg(pts, "ttft");
    const vram = avg(pts, "vram");
    const errRate = avg(pts, "errRate");
    const cost = sum(pts, "cost");
    const ctxUse = avg(pts, "ctxUse");
    const toolCalls = sum(pts, "toolCalls");
    // deterministic-ish deltas
    const dl = (seed) => gauss(0, 1) * 0 + (rng(seed)() - 0.45) * 0.3;
    return {
      tokensIn, tokensOut, requests, tps, ttft, vram, errRate, cost, ctxUse, toolCalls,
      tokensTotal: tokensIn + tokensOut,
      deltas: {
        tokensTotal: dl(1) + 0.12, requests: dl(2) + 0.08, tps: dl(3) + 0.03,
        ttft: dl(4) - 0.06, vram: dl(5) + 0.02, errRate: dl(6) - 0.18,
        cost: dl(7) + 0.09, ctxUse: dl(8) + 0.04, toolCalls: dl(9) + 0.15,
      },
    };
  }

  // per-model rollup for a range
  function modelStats(range) {
    const s = summary(range);
    return MODELS.map((m, idx) => {
      const reqs = Math.round(s.requests * m.share * (0.9 + 0.2 * R()));
      const tIn = Math.round(s.tokensIn * m.share);
      const tOut = Math.round(s.tokensOut * m.share);
      const tps = Math.max(6, gauss(m.baseTps, m.baseTps * 0.08));
      const ttft = Math.max(60, gauss(m.baseTtft, m.baseTtft * 0.12));
      const err = Math.max(0, gauss(0.6 + idx * 0.25, 0.3));
      const p50 = tps, p95 = tps * 0.78, p99 = tps * 0.62;
      // mini sparkline (12 pts) of tps for the model
      const spark = Array.from({ length: 16 }, (_, i) => Math.max(4, gauss(m.baseTps, m.baseTps * 0.1)));
      return {
        ...m, requests: reqs, tokensIn: tIn, tokensOut: tOut, tps, ttft,
        errRate: err, cost: (tIn + tOut) / 1e6 * 0.42, p50, p95, p99,
        ctxAvg: Math.min(0.98, gauss(0.3 + idx * 0.06, 0.06)), spark,
        loaded: idx < 3, vram: m.sizeGB,
      };
    });
  }

  // tool usage rollup
  function toolStats(range) {
    const s = summary(range);
    const weights = [0.27, 0.19, 0.07, 0.16, 0.05, 0.06, 0.05, 0.04, 0.08, 0.03];
    return TOOLS.map((tl, i) => {
      const calls = Math.round(s.toolCalls * weights[i] * (0.9 + 0.2 * R()));
      const success = Math.min(1, tl.base - R() * 0.02);
      const latency = Math.round(gauss(i < 2 ? 18 : i % 2 ? 340 : 120, 40));
      const spark = Array.from({ length: 14 }, () => Math.max(0, gauss(calls / 14, calls / 40)));
      return { name: tl.id, calls, success, errors: Math.round(calls * (1 - success)), latency, spark };
    }).sort((a, b) => b.calls - a.calls);
  }

  // recent jobs / request log
  let _jobSeq = 48213;
  function makeJob(tOffsetMs) {
    const m = (() => { const r = R(); let acc = 0; for (const mm of MODELS) { acc += mm.share; if (r <= acc) return mm; } return MODELS[0]; })();
    const type = pick(JOB_TYPES);
    const tIn = randi(180, 9200);
    const tOut = type === "embedding" ? 0 : randi(40, 2400);
    const tps = Math.max(6, gauss(m.baseTps, m.baseTps * 0.1));
    const ttft = Math.max(60, Math.round(gauss(m.baseTtft, m.baseTtft * 0.14)));
    const dur = Math.round(ttft + (tOut / tps) * 1000);
    const roll = R();
    const status = roll > 0.965 ? "error" : roll > 0.94 ? "timeout" : "ok";
    const toolsUsed = type === "agent" || type === "tool-call" ? randi(1, 6) : type === "chat" ? randi(0, 2) : 0;
    const ctx = Math.min(0.99, (tIn + tOut) / m.ctxMax + R() * 0.05);
    _jobSeq++;
    return {
      id: "job_" + _jobSeq.toString(36),
      t: Date.now() - tOffsetMs,
      model: m.id, modelName: m.name + " " + m.params, color: m.color,
      type, tokensIn: tIn, tokensOut: tOut, tps: +tps.toFixed(1), ttft,
      duration: dur, status, tools: toolsUsed,
      cost: (tIn + tOut) / 1e6 * 0.42, ctx,
      endpoint: pick(["/v1/chat/completions", "/v1/completions", "/v1/embeddings", "/api/generate"]),
      client: pick(["claude-code", "cursor", "aider", "continue.dev", "zed", "curl", "openwebui"]),
    };
  }
  function recentJobs(n) {
    const out = [];
    let off = 1500;
    for (let i = 0; i < n; i++) { out.push(makeJob(off)); off += randi(800, 9000); }
    return out;
  }

  // config / change history
  const CHANGES = [
    { t: Date.now() - 1000 * 60 * 42, who: "m.okafor", field: "default_model", from: "llama33-70b", to: "qwen25-coder-32b", kind: "config" },
    { t: Date.now() - 1000 * 60 * 60 * 5, who: "system", field: "context_length", from: "16384", to: "32768", kind: "config", model: "qwen25-coder-32b" },
    { t: Date.now() - 1000 * 60 * 60 * 9, who: "r.delgado", field: "quantization", from: "Q4_K_M", to: "Q5_K_M", kind: "model", model: "qwen25-coder-32b" },
    { t: Date.now() - 1000 * 60 * 60 * 26, who: "m.okafor", field: "gpu_layers", from: "33", to: "all", kind: "config", model: "llama33-70b" },
    { t: Date.now() - 1000 * 60 * 60 * 31, who: "system", field: "model_loaded", from: "—", to: "deepseek-r1-14b", kind: "deploy" },
    { t: Date.now() - 1000 * 60 * 60 * 49, who: "r.delgado", field: "max_concurrent", from: "2", to: "4", kind: "config" },
    { t: Date.now() - 1000 * 60 * 60 * 73, who: "a.singh", field: "flash_attention", from: "off", to: "on", kind: "config" },
    { t: Date.now() - 1000 * 60 * 60 * 98, who: "m.okafor", field: "model_unloaded", from: "gemma2-9b", to: "—", kind: "deploy" },
  ];

  // activity heatmap: 7 days x 24 hours, value = request volume
  function heatmap() {
    const grid = [];
    for (let d = 0; d < 7; d++) {
      const row = [];
      const weekend = d >= 5;
      for (let h = 0; h < 24; h++) {
        const v = loadAt(h) * (weekend ? 0.4 : 1) * (0.8 + 0.4 * R());
        row.push(+v.toFixed(3));
      }
      grid.push(row);
    }
    return grid;
  }

  // latency distribution histogram (ttft buckets, ms)
  function ttftHistogram(range) {
    const buckets = [0, 100, 150, 200, 250, 300, 400, 500, 700, 1000, 1500];
    const counts = buckets.map((b, i) => {
      const center = 280, sd = 180;
      const x = (b + (buckets[i + 1] || 2000)) / 2;
      return Math.max(0, Math.round(1000 * Math.exp(-Math.pow(x - center, 2) / (2 * sd * sd)) + R() * 30));
    });
    return buckets.map((b, i) => ({ lo: b, hi: buckets[i + 1] || null, count: counts[i] }));
  }

  // ---- live tick: produce a single fresh data point ----
  function liveTick(prev) {
    const d = new Date();
    const load = loadAt(d.getHours() + d.getMinutes() / 60);
    const base = prev || { tps: 44, vram: 64, ttft: 240, requests: 1 };
    const tps = Math.max(8, base.tps + gauss(0, 3));
    return {
      t: Date.now(),
      requests: Math.max(0, Math.round(gauss(1.1 + load, 0.7))),
      tps,
      ttft: Math.max(70, base.ttft + gauss(0, 22)),
      tokensOut: Math.round(Math.max(0, gauss(620, 180))),
      tokensIn: Math.round(Math.max(0, gauss(2100, 600))),
      vram: Math.min(98, Math.max(40, base.vram + gauss(0, 2.2))),
      errRate: Math.max(0, gauss(0.8 + load * 0.6, 0.4)),
    };
  }

  // ============================================================
  //  SESSIONS — a continuous client↔model working interaction
  //  (e.g. a coding session). Holds an ordered list of turns
  //  (jobs); each turn carries a full execution trace of spans.
  // ============================================================
  const _fi = (n) => Math.round(n).toLocaleString("en-US");

  const AGENT_CLIENTS = ["claude-code", "cursor", "aider", "continue.dev", "zed", "codex-cli"];
  const PROJECTS = [
    "acme-platform/api", "acme-platform/web", "billing-service", "auth-gateway",
    "data-pipeline", "infra/terraform", "ml-serving", "mobile-app", "substrate/compiler",
  ];
  const PROMPTS = [
    "Refactor the auth middleware to use the new token store.",
    "Why is the billing webhook integration test flaky?",
    "Add cursor-based pagination to GET /sessions.",
    "Convert the Redis cache client to async/await.",
    "Write unit tests for the rate limiter.",
    "Find where we leak the DB connection on request timeout.",
    "Migrate the user model to the v3 schema and update callers.",
    "Explain this stack trace and propose a minimal fix.",
    "Add retry with exponential backoff to the http client.",
    "Optimize the N+1 query in the dashboard loader.",
    "Document the projection compiler pipeline.",
    "Set up the GitHub Actions matrix for the test suite.",
    "Trace why the worker pool deadlocks under load.",
    "Extract the token-cost estimator into its own module.",
    "Add structured logging to the ingestion service.",
    "Review this diff for race conditions.",
  ];
  const RESPONSES = [
    "Updated the middleware and adapter; all 14 tests pass.",
    "Found a race in the webhook fixture — added an await on flush.",
    "Added keyset pagination with an opaque cursor helper.",
    "Converted the client; replaced 9 blocking calls.",
    "Wrote 11 tests covering burst, drain, and refill paths.",
    "The connection leaks on the early-return path; added a defer.",
    "Migrated the model and patched 6 call sites.",
    "Root cause: nil deref in the retry branch. Patch proposed.",
    "Wrapped the client in a backoff with jitter, capped at 5 tries.",
    "Eager-loaded the relation; query count 23 → 2.",
    "Drafted the pipeline doc with a stage diagram.",
    "Added a 3-way matrix and cached the module download.",
    "Traced it to lock ordering; reordered acquisition + added a timeout.",
    "Extracted the estimator; 38 lines, fully unit-tested.",
    "Added a structured logger with request-id propagation.",
    "No races spotted; one nit on the unguarded map write — flagged inline.",
  ];

  // a single turn's execution trace (queue → prefill → gen ⟂ tools)
  function makeTrace(tokensIn, tokensOut, tps, baseTps, nTools, status) {
    const spans = [];
    let t = 0;
    const queue = randi(4, 160);
    spans.push({ kind: "queue", label: "queued", start: t, dur: queue }); t += queue;
    const prefillSpeed = baseTps * 8;
    const prefill = Math.round((tokensIn / prefillSpeed) * 1000) + randi(15, 90);
    spans.push({ kind: "prefill", label: "prompt eval", start: t, dur: prefill, detail: _fi(tokensIn) + " tok · " + Math.round(prefillSpeed) + " tok/s" });
    const ttft = t + prefill; t = ttft;
    const genTotal = Math.max(80, Math.round((tokensOut / tps) * 1000));
    let toksLeft = tokensOut;
    if (nTools === 0) {
      spans.push({ kind: "gen", label: "generation", start: t, dur: genTotal, detail: _fi(tokensOut) + " tok · " + tps.toFixed(0) + " t/s" });
      t += genTotal;
    } else {
      let rem = genTotal; const segs = nTools + 1;
      for (let i = 0; i < segs; i++) {
        const seg = i === segs - 1 ? rem : Math.max(60, Math.round(rem * rand(0.18, 0.46)));
        rem = Math.max(0, rem - seg);
        const segTok = Math.round((Math.max(60, seg) / 1000) * tps);
        toksLeft -= segTok;
        spans.push({ kind: "gen", label: "generation", start: t, dur: Math.max(60, seg), detail: _fi(Math.max(0, segTok)) + " tok" });
        t += Math.max(60, seg);
        if (i < nTools) {
          const tool = pick(TOOLS);
          const heavy = ["run_shell", "python_exec", "http_request", "web_fetch"].includes(tool.id);
          const dur = heavy ? randi(160, 1500) : randi(8, 90);
          const failed = status === "error" && i === nTools - 1;
          spans.push({ kind: "tool", label: tool.id + "()", start: t, dur, detail: dur + "ms", ok: !failed });
          t += dur;
        }
      }
    }
    return { spans, total: t, ttft };
  }

  function weightedModel() {
    const r = R(); let acc = 0;
    for (const m of MODELS) { acc += m.share; if (r <= acc) return m; }
    return MODELS[0];
  }

  let _sessSeq = 7100;
  function makeSession(startOffsetMs) {
    const client = pick(AGENT_CLIENTS);
    const project = pick(PROJECTS);
    const primary = weightedModel();
    const maySwitch = R() > 0.78;
    const nTurns = randi(3, 13);
    const startT = Date.now() - startOffsetMs;
    let cursor = startT, lastEnd = startT;
    const jobs = [];
    for (let i = 0; i < nTurns; i++) {
      const mm = maySwitch && i > nTurns / 2 ? pick(MODELS) : primary;
      const isFirst = i === 0;
      const tIn = isFirst ? randi(1800, 9000) : randi(300, 4600);
      const tOut = randi(120, 2200);
      const tps = Math.max(8, gauss(mm.baseTps, mm.baseTps * 0.1));
      const roll = R();
      const st = roll > 0.975 ? "error" : roll > 0.955 ? "timeout" : "ok";
      const nTools = pick([0, 0, 1, 1, 2, 2, 3, 4, 5]);
      const trace = makeTrace(tIn, tOut, tps, mm.baseTps, nTools, st);
      const pIdx = randi(0, PROMPTS.length - 1);
      _jobSeq++;
      jobs.push({
        id: "job_" + _jobSeq.toString(36), turn: i + 1,
        sessionOffset: cursor - startT, t: cursor,
        model: mm.id, modelName: mm.name + " " + mm.params, color: mm.color,
        type: nTools ? "agent" : "chat", tokensIn: tIn, tokensOut: tOut, tps: +tps.toFixed(1),
        ttft: trace.ttft, duration: trace.total, status: st, tools: nTools,
        cost: (tIn + tOut) / 1e6 * 0.42, ctx: Math.min(0.99, (tIn + tOut) / mm.ctxMax + i * 0.035 + R() * 0.03),
        prompt: PROMPTS[pIdx], response: RESPONSES[pIdx % RESPONSES.length], client, project, trace,
        endpoint: "/v1/chat/completions",
      });
      lastEnd = cursor + trace.total;
      cursor = lastEnd + randi(2200, 52000); // think / typing gap between turns
    }
    const sum2 = (k) => jobs.reduce((a, j) => a + j[k], 0);
    const status = jobs.some((j) => j.status === "error") ? "error" : jobs.some((j) => j.status === "timeout") ? "timeout" : "ok";
    const models = [...new Set(jobs.map((j) => j.model))];
    _sessSeq++;
    return {
      id: "sess_" + _sessSeq.toString(36), client, project,
      startT, endT: lastEnd, duration: lastEnd - startT,
      jobs, turns: jobs.length, status, models,
      color: primary.color, primaryModel: primary.name + " " + primary.params,
      tokensIn: sum2("tokensIn"), tokensOut: sum2("tokensOut"), cost: sum2("cost"),
      tools: sum2("tools"), tps: sum2("tps") / jobs.length,
      activeMs: jobs.reduce((a, j) => a + j.duration, 0),
    };
  }

  let _sessPool = null;
  function allSessions() {
    if (_sessPool) return _sessPool;
    const out = [];
    let off = randi(90000, 600000);
    for (let i = 0; i < 34; i++) { out.push(makeSession(off)); off += randi(1.4 * 3600e3, 8 * 3600e3); }
    _sessPool = out.sort((a, b) => b.startT - a.startT);
    return _sessPool;
  }
  function recentSessions(n) { return allSessions().slice(0, n); }
  function findSession(id) { return allSessions().find((s) => s.id === id); }

  function fmtTime(t, range) {
    const d = new Date(t);
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    if (range === "7d" || range === "30d") {
      return ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][(d.getDay() + 6) % 7] + " " + hh + ":00";
    }
    return hh + ":" + mm;
  }

  window.OBS = {
    MODELS, TOOLS, RANGES,
    buildSeries, summary, modelStats, toolStats,
    recentJobs, makeJob, CHANGES, heatmap, ttftHistogram, liveTick,
    makeSession, allSessions, recentSessions, findSession, makeTrace,
    AGENT_CLIENTS, PROJECTS,
    fmtTime,
    rand, randi, pick, gauss,
  };
})();
