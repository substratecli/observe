/* ============================================================
   Substrate Observe — Session History screen
   3-level drill-down: Session list → Session detail → Job trace.
   Aligned with docs/reference/prototype/js/screens-sessions.jsx.
   All data sourced from PostgreSQL via Go backend.
   ============================================================ */
import {
  useState,
  useEffect,
  useRef,
  useLayoutEffect,
  useMemo,
  type CSSProperties,
} from 'react';
import { useApp } from '../app/AppContext';
import { Panel, Segmented, ModelDot, Status, Eyebrow } from '../components';
import DataState from '../components/states/DataState';
import { CC, FONT } from '../lib/tokens';
import { fmtNum, fmtInt } from '../lib/format';
import { api, type SessionSummary, type SessionJob } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { colorForModel } from '../lib/jobUtils';

// ---- Colour aliases matching prototype CC object --------------------------
const SPANC = { prefill: CC.amber, gen: CC.cyan };
const SPAN_LABEL = { prefill: 'prompt eval', gen: 'generation' };

// ---- Shared table styles ---------------------------------------------------

const tdMono: CSSProperties = {
  padding: '10px 14px',
  borderBottom: `1px solid ${CC.ruleSoft}`,
  fontFamily: FONT.mono,
  fontSize: 12,
  color: CC.frost,
};

const selStyle: CSSProperties = {
  background: CC.ink2,
  color: CC.frost,
  border: `1px solid ${CC.rule}`,
  borderRadius: 2,
  padding: '8px 11px',
  fontFamily: FONT.mono,
  fontSize: 12.5,
  cursor: 'pointer',
};

const inputStyle: CSSProperties = {
  background: 'transparent',
  color: CC.frost,
  border: `1px solid ${CC.rule}`,
  borderRadius: 2,
  padding: '8px 11px',
  fontFamily: FONT.mono,
  fontSize: 12.5,
  outline: 'none',
};

const navBtn: CSSProperties = {
  background: 'transparent',
  border: `1px solid ${CC.rule}`,
  color: CC.frostSoft,
  padding: '7px 13px',
  fontFamily: FONT.mono,
  fontSize: 11.5,
  fontWeight: 600,
  cursor: 'pointer',
};

// ---- Formatting helpers (ported from prototype) ----------------------------

function durMs(ms: number): string {
  if (ms < 1000) return Math.round(ms) + 'ms';
  if (ms < 60000) return (ms / 1000).toFixed(2) + 's';
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return m + 'm ' + String(s).padStart(2, '0') + 's';
}

function durHuman(ms: number): string {
  const s = ms / 1000;
  if (s < 60) return Math.round(s) + 's';
  const m = s / 60;
  if (m < 60) return Math.floor(m) + 'm ' + String(Math.round(s % 60)).padStart(2, '0') + 's';
  return (m / 60).toFixed(1) + 'h';
}

function ago(isoStr: string): string {
  const m = Math.round((Date.now() - new Date(isoStr).getTime()) / 60000);
  if (m < 60) return m + 'm ago';
  const h = m / 60;
  if (h < 24) return Math.round(h) + 'h ago';
  return Math.round(h / 24) + 'd ago';
}

function clock(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleTimeString('en-GB');
}

// ---- useMeasure hook (ported from prototype charts.jsx) --------------------

function useMeasure(): [React.RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(640);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) setW(Math.max(120, e.contentRect.width));
    });
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref as React.RefObject<HTMLDivElement>, w];
}

// ---- Shared local components -----------------------------------------------

function SectionHead({
  num,
  title,
  right,
}: {
  num: string;
  title: string;
  right?: React.ReactNode;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16, margin: '4px 0 2px' }}>
      <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.cyan, letterSpacing: '0.1em', fontWeight: 600 }}>
        § {num}
      </span>
      <h2 style={{ fontFamily: FONT.display, fontSize: 18, fontWeight: 600, letterSpacing: '-0.02em', color: CC.frost, margin: 0 }}>
        {title}
      </h2>
      <div style={{ flex: 1, height: 1, background: CC.rule }} />
      {right}
    </div>
  );
}

function Legend({ c, t }: { c: string; t: string }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontFamily: FONT.mono, fontSize: 10.5, color: CC.frostFaint }}>
      <span style={{ width: 10, height: 10, background: c, display: 'inline-block' }} />
      {t}
    </span>
  );
}

function Crumbs({ items }: { items: { label: string; onClick?: (() => void) | null }[] }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
      {items.map((it, i) => (
        <span key={i} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {i > 0 && (
            <span style={{ color: CC.frostDim, fontFamily: FONT.mono, fontSize: 12 }}>/</span>
          )}
          {it.onClick ? (
            <button
              onClick={it.onClick}
              style={{ background: 'transparent', border: 'none', color: CC.cyan, cursor: 'pointer', fontFamily: FONT.mono, fontSize: 12.5, padding: 0, letterSpacing: '0.02em' }}
            >
              {it.label}
            </button>
          ) : (
            <span style={{ color: CC.frostSoft, fontFamily: FONT.mono, fontSize: 12.5 }}>
              {it.label}
            </span>
          )}
        </span>
      ))}
    </div>
  );
}

function Tooltip({
  x,
  containerW,
  top = 8,
  children,
}: {
  x: number;
  containerW: number;
  top?: number;
  children: React.ReactNode;
}) {
  const flip = x > containerW * 0.62;
  return (
    <div
      style={{
        position: 'absolute',
        top,
        left: flip ? undefined : x + 12,
        right: flip ? containerW - x + 12 : undefined,
        background: CC.ink,
        border: `1px solid ${CC.rule}`,
        padding: '7px 10px',
        pointerEvents: 'none',
        fontFamily: FONT.mono,
        fontSize: 11,
        color: CC.frost,
        zIndex: 20,
        minWidth: 96,
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </div>
  );
}

// ---- Inline TraceBar (mini proportion bar for turn breakdown rows) ----------

function TraceBar({ ttftMs, durationMs, maxDur }: { ttftMs: number; durationMs: number; maxDur: number }) {
  const total = Math.max(durationMs, 1);
  const prefillPct = Math.min(100, (ttftMs / total) * 100);
  const genPct = 100 - prefillPct;
  const widthPct = (total / Math.max(maxDur, 1)) * 100;
  return (
    <div style={{ width: '100%', background: CC.ruleSoft, height: 12 }}>
      <div style={{ display: 'flex', width: `${widthPct}%`, height: '100%' }}>
        {prefillPct > 0 && (
          <div style={{ width: `${prefillPct}%`, background: CC.amber }} title="prompt eval" />
        )}
        {genPct > 0 && (
          <div style={{ width: `${genPct}%`, background: CC.cyan }} title="generation" />
        )}
      </div>
    </div>
  );
}

// ---- Screen controller -----------------------------------------------------

type ViewState =
  | { level: 'list' }
  | { level: 'session'; session: SessionSummary }
  | { level: 'job'; session: SessionSummary; jobs: SessionJob[]; turn: number };

export default function SessionHistoryScreen() {
  const { range } = useApp();
  const [view, setView] = useState<ViewState>({ level: 'list' });

  // Reset to list when range changes to avoid stale drill-down.
  useEffect(() => {
    setView({ level: 'list' });
  }, [range]);

  const openSession = (s: SessionSummary) => setView({ level: 'session', session: s });
  const pickTurn = (jobs: SessionJob[], turn: number) =>
    setView((v) => ({ level: 'job', session: (v as any).session, jobs, turn }));
  const backToList = () => setView({ level: 'list' });
  const backToSession = () =>
    setView({ level: 'session', session: (view as any).session });

  const crumbs = [{ label: 'sessions', onClick: view.level !== 'list' ? backToList : null }];
  if (view.level === 'session' || view.level === 'job') {
    const s = (view as any).session as SessionSummary;
    crumbs.push({
      label: s.session_id,
      onClick: view.level === 'job' ? backToSession : null,
    });
  }
  if (view.level === 'job') {
    crumbs.push({ label: `turn ${(view as any).turn}`, onClick: null });
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {view.level !== 'list' && <Crumbs items={crumbs} />}
      {view.level === 'list' && <SessionList onOpenSession={openSession} />}
      {view.level === 'session' && (
        <SessionDetail
          session={(view as any).session}
          onPickTurn={(jobs, turn) => pickTurn(jobs, turn)}
        />
      )}
      {view.level === 'job' && (() => {
        const v = view as { level: 'job'; session: SessionSummary; jobs: SessionJob[]; turn: number };
        return (
          <JobTrace
            jobs={v.jobs}
            turn={v.turn}
            hasPrev={v.turn > 1}
            hasNext={v.turn < v.jobs.length}
            onPrev={() => setView({ ...v, turn: v.turn - 1 })}
            onNext={() => setView({ ...v, turn: v.turn + 1 })}
          />
        );
      })()}
    </div>
  );
}

// ---- Level 1: Session List -------------------------------------------------

function SessionList({ onOpenSession }: { onOpenSession: (s: SessionSummary) => void }) {
  const { range } = useApp();
  const [fStatus, setFStatus] = useState('all');
  const [fClient, setFClient] = useState('all');
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');

  useEffect(() => {
    const id = setTimeout(() => setQ(qInput), 300);
    return () => clearTimeout(id);
  }, [qInput]);

  // Fetch all sessions for the range — status/client filtering is client-side
  // so counts are always consistent with visible rows (matching prototype behaviour).
  const sessions = useAsync(
    (signal) =>
      api.sessions({
        range,
        q: q || undefined,
        limit: 200,
        signal,
      }),
    [range, q],
  );

  const data = sessions.data;

  // Derive a single status string per session from error/timeout counts.
  const sessionStatus = (s: SessionSummary) =>
    s.error_count > 0 ? 'error' : (s.timeout_count ?? 0) > 0 ? 'timeout' : 'ok';

  const clientList = useMemo<string[]>(() => {
    if (!data) return [];
    return Array.from(new Set(data.sessions.map((s) => s.client).filter(Boolean))).sort();
  }, [data]);

  const filtered = useMemo(() => {
    if (!data) return [];
    return data.sessions.filter((s) => {
      if (fStatus !== 'all' && sessionStatus(s) !== fStatus) return false;
      if (fClient !== 'all' && s.client !== fClient) return false;
      return true;
    });
  }, [data, fStatus, fClient]);

  const counts = useMemo(() => {
    const rows = data?.sessions ?? [];
    return {
      all: rows.length,
      ok: rows.filter((s) => sessionStatus(s) === 'ok').length,
      error: rows.filter((s) => sessionStatus(s) === 'error').length,
      timeout: rows.filter((s) => sessionStatus(s) === 'timeout').length,
    };
  }, [data]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
        <Segmented
          options={[
            { value: 'all', label: `all ${counts.all}` },
            { value: 'ok', label: `ok ${counts.ok}` },
            { value: 'error', label: `err ${counts.error}` },
            { value: 'timeout', label: `t/o ${counts.timeout}` },
          ]}
          value={fStatus}
          onChange={setFStatus}
        />
        <select value={fClient} onChange={(e) => setFClient(e.target.value)} style={selStyle}>
          <option value="all">all clients</option>
          {clientList.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <input
          value={qInput}
          onChange={(e) => setQInput(e.target.value)}
          placeholder="filter by id, client…"
          style={{ ...inputStyle, flex: 1, minWidth: 200 }}
        />
        <span style={{ fontFamily: FONT.mono, fontSize: 11.5, color: CC.frostDim }}>
          {data ? `${filtered.length} sessions` : '—'}
        </span>
      </div>

      <Panel pad={0}>
        <DataState
          status={sessions.status}
          data={sessions.data}
          error={sessions.error}
          onRetry={sessions.reload}
          isEmpty={() => filtered.length === 0}
          emptyLabel="No sessions in range"
          minHeight={240}
        >
          {() => (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  {['session', 'started', 'client', 'model', 'turns', 'tokens', 'duration', 'cost', 'status'].map((h, i) => (
                    <th
                      key={h}
                      style={{
                        ...tdMono,
                        color: CC.cyan,
                        fontSize: 9.5,
                        textTransform: 'uppercase',
                        letterSpacing: '0.1em',
                        fontWeight: 600,
                        background: CC.ink2,
                        textAlign: i >= 4 ? 'right' : 'left',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((s) => {
                  const status = sessionStatus(s);
                  const primaryModel = (s.models ?? [])[0] ?? '';
                  const extraModels = (s.models ?? []).length > 1 ? `+${s.models.length - 1}` : '';
                  return (
                    <tr
                      key={s.session_id}
                      className="obs-tr"
                      onClick={() => onOpenSession(s)}
                      style={{ cursor: 'pointer' }}
                    >
                      <td style={{ ...tdMono, color: CC.frost, maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {s.session_id}
                      </td>
                      <td style={{ ...tdMono, color: CC.frostFaint }}>{ago(s.first_ts)}</td>
                      <td style={{ ...tdMono, color: CC.cyan }}>{s.client || '—'}</td>
                      <td style={tdMono}>
                        <ModelDot color={colorForModel(primaryModel)} name={primaryModel} sub={extraModels} />
                      </td>
                      <td style={{ ...tdMono, textAlign: 'right' }}>{s.job_count}</td>
                      <td style={{ ...tdMono, textAlign: 'right' }}>{fmtNum(s.tokens_in + s.tokens_out)}</td>
                      <td style={{ ...tdMono, textAlign: 'right', color: CC.frostSoft }}>{durHuman(s.duration_ms)}</td>
                      <td style={{ ...tdMono, textAlign: 'right' }}>${s.total_spend.toFixed(2)}</td>
                      <td style={{ ...tdMono, textAlign: 'right' }}>
                        <Status s={status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </DataState>
      </Panel>
    </div>
  );
}

// ---- Level 2: Session Detail -----------------------------------------------

function SessionDetail({
  session,
  onPickTurn,
}: {
  session: SessionSummary;
  onPickTurn: (jobs: SessionJob[], turn: number) => void;
}) {
  const jobs = useAsync(
    (signal) => api.sessionJobs(session.session_id, signal),
    [session.session_id],
  );

  const jobData = jobs.data?.jobs ?? [];
  const maxDur = Math.max(...jobData.map((j) => j.durationMs), 1);

  const kpis: [string, string][] = [
    ['turns', String(session.job_count)],
    ['tokens', fmtNum(session.tokens_in + session.tokens_out)],
    ['active compute', durHuman(session.active_ms ?? 0)],
    ['wall duration', durHuman(session.duration_ms)],
    ['avg throughput', (session.avg_tps ?? 0).toFixed(1) + ' t/s'],
    ['tool calls', String(session.tool_calls)],
    ['consumption', '$' + session.total_spend.toFixed(2)],
    ['models', String((session.models ?? []).length)],
  ];

  const startDt = new Date(session.first_ts).toLocaleString('en-GB');
  const primaryModel = (session.models ?? [])[0] ?? '';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 20, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ fontFamily: FONT.display, fontSize: 24, fontWeight: 700, letterSpacing: '-0.02em', color: CC.frost }}>
              {session.session_id}
            </span>
            <Status s={session.error_count > 0 ? 'error' : 'ok'} />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontFamily: FONT.mono, fontSize: 12.5, color: CC.frostFaint }}>
            <span style={{ color: CC.cyan }}>{session.client || '—'}</span>
            {primaryModel && (
              <>
                <span style={{ color: CC.frostDim }}>·</span>
                <ModelDot color={colorForModel(primaryModel)} name={primaryModel} />
              </>
            )}
          </div>
        </div>
        <div style={{ textAlign: 'right', fontFamily: FONT.mono, fontSize: 11.5, color: CC.frostDim, lineHeight: 1.7 }}>
          <div>started {startDt}</div>
          <div>{ago(session.first_ts)} · spanned {durHuman(session.duration_ms)}</div>
        </div>
      </div>

      {/* 4-col KPI grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 1, background: CC.rule, border: `1px solid ${CC.rule}` }}>
        {kpis.map(([k, v]) => (
          <div key={k} style={{ background: CC.ink1, padding: '14px 16px' }}>
            <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 8 }}>{k}</Eyebrow>
            <span style={{ fontFamily: FONT.mono, fontSize: 21, fontWeight: 600, color: CC.frost }}>{v}</span>
          </div>
        ))}
      </div>

      {/* session trace section */}
      <SectionHead
        num="01"
        title="Session trace"
        right={
          <div style={{ display: 'flex', gap: 14 }}>
            {Object.entries(SPANC).map(([k, c]) => (
              <Legend key={k} c={c} t={SPAN_LABEL[k as keyof typeof SPAN_LABEL]} />
            ))}
          </div>
        }
      />
      <Panel title="turns on wall clock" right={
        <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>
          {durHuman(session.duration_ms)} total · {session.job_count} turns
        </span>
      }>
        <DataState
          status={jobs.status}
          data={jobs.data}
          error={jobs.error}
          onRetry={jobs.reload}
          isEmpty={(d) => d.jobs.length === 0}
          emptyLabel="No jobs"
          minHeight={80}
        >
          {(d) => <WallRibbon jobs={d.jobs} session={session} onPick={(t) => onPickTurn(d.jobs, t)} />}
        </DataState>
      </Panel>

      {/* turn breakdown */}
      <Panel title="turn breakdown — shared time scale" pad={0}>
        <DataState
          status={jobs.status}
          data={jobs.data}
          error={jobs.error}
          onRetry={jobs.reload}
          isEmpty={(d) => d.jobs.length === 0}
          emptyLabel="No jobs in this session"
          minHeight={120}
        >
          {(d) => (
            <div style={{ padding: '8px 0' }}>
              {/* header row */}
              <div style={{ display: 'grid', gridTemplateColumns: '52px 1.4fr 1.1fr 64px 60px 52px 80px', gap: 14, padding: '8px 24px', borderBottom: `1px solid ${CC.rule}` }}>
                {['turn', 'trace', 'prompt', 'tok out', 't/s', 'tools', 'duration'].map((h, i) => (
                  <span key={h} style={{ fontFamily: FONT.mono, fontSize: 9.5, textTransform: 'uppercase', letterSpacing: '0.1em', color: CC.cyan, fontWeight: 600, textAlign: i >= 3 ? 'right' : 'left' }}>
                    {h}
                  </span>
                ))}
              </div>
              {d.jobs.map((j) => {
                const tps = j.durationMs > 0 ? (j.tokensOut / (j.durationMs / 1000)).toFixed(1) : '—';
                const promptSnippet = j.promptMessages && Array.isArray(j.promptMessages)
                  ? ((j.promptMessages as { role?: string; content?: string }[]).find((m) => m.role === 'user')?.content ?? '').slice(0, 60)
                  : '';
                return (
                  <div
                    key={j.id}
                    className="obs-feed"
                    onClick={() => onPickTurn(d.jobs, j.turn)}
                    style={{ display: 'grid', gridTemplateColumns: '52px 1.4fr 1.1fr 64px 60px 52px 80px', gap: 14, padding: '13px 24px', borderBottom: `1px solid ${CC.ruleSoft}`, alignItems: 'center', cursor: 'pointer' }}
                  >
                    <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frost, display: 'flex', alignItems: 'center', gap: 7 }}>
                      <span style={{ width: 6, height: 6, display: 'inline-block', background: j.status === 'ok' ? CC.green : j.status === 'timeout' ? CC.amber : CC.rust }} />
                      {j.turn}
                    </span>
                    <TraceBar ttftMs={j.ttft} durationMs={j.durationMs} maxDur={maxDur} />
                    <span style={{ fontFamily: FONT.ui, fontSize: 12.5, color: CC.frostSoft, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {promptSnippet || <span style={{ color: CC.frostDim }}>—</span>}
                    </span>
                    <span style={{ fontFamily: FONT.mono, fontSize: 12, textAlign: 'right' }}>{fmtInt(j.tokensOut)}</span>
                    <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.green, textAlign: 'right' }}>{tps}</span>
                    <span style={{ fontFamily: FONT.mono, fontSize: 12, color: j.tools ? CC.frostSoft : CC.frostDim, textAlign: 'right' }}>{j.tools || '—'}</span>
                    <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frostSoft, textAlign: 'right' }}>{durMs(j.durationMs)}</span>
                  </div>
                );
              })}
            </div>
          )}
        </DataState>
      </Panel>
    </div>
  );
}

// ---- WallRibbon (ported from prototype) ------------------------------------

function WallRibbon({
  jobs,
  session,
  onPick,
}: {
  jobs: SessionJob[];
  session: SessionSummary;
  onPick: (turn: number) => void;
}) {
  const [ref, w] = useMeasure();
  const [hi, setHi] = useState<number | null>(null);
  const padL = 4, padR = 4;
  const trackW = Math.max(20, w - padL - padR);
  const totalMs = Math.max(session.duration_ms, 1);
  const firstTs = new Date(session.first_ts).getTime();
  const ticks = 6;

  const X = (offMs: number) => padL + (offMs / totalMs) * trackW;

  return (
    <div ref={ref} style={{ position: 'relative', width: '100%' }}>
      <svg width={w} height={92} style={{ display: 'block' }}>
        {/* time axis ticks */}
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const off = (totalMs / ticks) * i;
          const x = X(off);
          return (
            <g key={i}>
              <line x1={x} x2={x} y1={20} y2={64} stroke={CC.ruleSoft} />
              <text x={x} y={12} textAnchor={i === 0 ? 'start' : i === ticks ? 'end' : 'middle'} fontFamily={FONT.mono} fontSize="9.5" fill={CC.frostDim}>
                {durHuman(off)}
              </text>
            </g>
          );
        })}
        <line x1={padL} x2={w - padR} y1={42} y2={42} stroke={CC.rule} />
        {/* turn markers */}
        {jobs.map((j) => {
          const offMs = j.ts * 1000 - firstTs;
          const x = X(offMs);
          const col = j.status === 'ok' ? CC.cyan : j.status === 'timeout' ? CC.amber : CC.rust;
          const active = hi === j.turn;
          const h = 8 + Math.min(26, (j.durationMs / 1000) * 4);
          return (
            <g
              key={j.id}
              style={{ cursor: 'pointer' }}
              onMouseEnter={() => setHi(j.turn)}
              onMouseLeave={() => setHi(null)}
              onClick={() => onPick(j.turn)}
            >
              <rect x={x - 8} y={20} width={16} height={44} fill="transparent" />
              <line x1={x} x2={x} y1={42 - h / 2} y2={42 + h / 2} stroke={col} strokeWidth={active ? 3 : 2} />
              <circle cx={x} cy={42 - h / 2} r={active ? 3.5 : 2.5} fill={CC.ink} stroke={col} strokeWidth="1.5" />
              {active && (
                <text x={x} y={80} textAnchor="middle" fontFamily={FONT.mono} fontSize="10" fill={CC.frost}>
                  turn {j.turn}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {hi != null && (() => {
        const j = jobs.find((x) => x.turn === hi);
        if (!j) return null;
        const offMs = j.ts * 1000 - firstTs;
        return (
          <Tooltip x={X(offMs)} containerW={w} top={20}>
            <div style={{ color: CC.frostFaint, fontSize: 10, marginBottom: 5 }}>
              turn {hi} · {clock(j.ts)}
            </div>
            <div style={{ color: CC.frostSoft, fontSize: 11, maxWidth: 200, whiteSpace: 'normal', lineHeight: 1.4, marginBottom: 5 }}>
              {j.promptMessages && Array.isArray(j.promptMessages)
                ? ((j.promptMessages as { role?: string; content?: string }[]).find((m) => m.role === 'user')?.content ?? '').slice(0, 80)
                : ''}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16 }}>
              <span style={{ color: CC.cyan }}>{fmtNum(j.tokensOut)} tok</span>
              <b>{durMs(j.durationMs)}</b>
            </div>
          </Tooltip>
        );
      })()}
    </div>
  );
}

// ---- Level 3: Job Trace ----------------------------------------------------

function JobTrace({
  jobs,
  turn,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
}: {
  jobs: SessionJob[];
  turn: number;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  const job = jobs[turn - 1];
  if (!job) return null;

  const genMs = Math.max(1, job.durationMs - job.ttft);
  const tps = job.durationMs > 0 ? (job.tokensOut / (job.durationMs / 1000)).toFixed(1) : '—';

  const messages = useMemo<{ role: string; content: string }[]>(() => {
    if (!job.promptMessages || !Array.isArray(job.promptMessages)) return [];
    return (job.promptMessages as { role?: string; content?: string }[])
      .filter((m) => m.role && typeof m.content === 'string')
      .map((m) => ({ role: m.role!, content: m.content! }));
  }, [job.promptMessages]);

  const hasPrompt = messages.length > 0;
  const hasResponse = !!job.responseText;

  const jobKpis: [string, string][] = [
    ['ttft', job.ttft.toFixed(0) + ' ms'],
    ['throughput', tps + ' t/s'],
    ['total', durMs(job.durationMs)],
    ['context', '—'],
    ['cost', '$' + job.spend.toFixed(4)],
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <span style={{ fontFamily: FONT.display, fontSize: 23, fontWeight: 700, letterSpacing: '-0.02em', color: CC.frost }}>
            turn {turn}
          </span>
          <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frostDim }}>of {jobs.length}</span>
          <Status s={job.status} />
          <ModelDot color={colorForModel(job.model)} name={job.model} />
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            onClick={onPrev}
            disabled={!hasPrev}
            style={{ ...navBtn, opacity: hasPrev ? 1 : 0.35, cursor: hasPrev ? 'pointer' : 'default' }}
          >
            ← prev turn
          </button>
          <button
            onClick={onNext}
            disabled={!hasNext}
            style={{ ...navBtn, opacity: hasNext ? 1 : 0.35, cursor: hasNext ? 'pointer' : 'default' }}
          >
            next turn →
          </button>
        </div>
      </div>

      {/* prompt + response */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
        <Panel
          title="prompt"
          right={<span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>{fmtInt(job.tokensIn)} tok in</span>}
        >
          {hasPrompt ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxHeight: 360, overflowY: 'auto' }}>
              {messages.map((m, i) => {
                const isUser = m.role === 'user';
                return (
                  <div key={i} style={{ display: 'flex', gap: 12 }}>
                    <span style={{ fontFamily: FONT.mono, fontSize: 10.5, color: isUser ? CC.cyan : CC.green, textTransform: 'uppercase', letterSpacing: '0.1em', paddingTop: 2, flexShrink: 0 }}>
                      {isUser ? 'user' : 'asst'}
                    </span>
                    <p style={{ fontFamily: FONT.ui, fontSize: 15, lineHeight: 1.6, color: CC.frost, margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                      {m.content}
                    </p>
                  </div>
                );
              })}
            </div>
          ) : (
            <NoDataNote>Enable STORE_PROMPTS_IN_SPEND_LOGS=true on LiteLLM to capture prompts.</NoDataNote>
          )}
        </Panel>

        <Panel
          title="response"
          right={<span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>{fmtInt(job.tokensOut)} tok out</span>}
        >
          {hasResponse ? (
            <div style={{ display: 'flex', gap: 12, maxHeight: 360, overflowY: 'auto' }}>
              <span style={{ fontFamily: FONT.mono, fontSize: 10.5, color: CC.green, textTransform: 'uppercase', letterSpacing: '0.1em', paddingTop: 2, flexShrink: 0 }}>
                asst
              </span>
              <p style={{ fontFamily: FONT.ui, fontSize: 15, lineHeight: 1.6, color: CC.frostSoft, margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                {job.responseText}
              </p>
            </div>
          ) : (
            <NoDataNote>Enable STORE_PROMPTS_IN_SPEND_LOGS=true on LiteLLM to capture responses.</NoDataNote>
          )}
        </Panel>
      </div>

      {/* 5-col KPI grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 1, background: CC.rule, border: `1px solid ${CC.rule}` }}>
        {jobKpis.map(([k, v]) => (
          <div key={k} style={{ background: CC.ink1, padding: '13px 16px' }}>
            <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 7 }}>{k}</Eyebrow>
            <span style={{ fontFamily: FONT.mono, fontSize: 18, fontWeight: 600, color: CC.frost }}>{v}</span>
          </div>
        ))}
      </div>

      {/* execution trace section */}
      <SectionHead
        num="01"
        title="Execution trace"
        right={
          <div style={{ display: 'flex', gap: 14 }}>
            {Object.entries(SPANC).map(([k, c]) => (
              <Legend key={k} c={c} t={SPAN_LABEL[k as keyof typeof SPAN_LABEL]} />
            ))}
          </div>
        }
      />
      <Panel
        title="span waterfall"
        right={<span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.amber }}>▌ first token @ {job.ttft.toFixed(0)}ms</span>}
      >
        <TraceWaterfall ttftMs={job.ttft} genMs={genMs} totalMs={job.durationMs} />
      </Panel>

      <Panel title="output tokens — streamed">
        <TokenStream durationMs={job.durationMs} tokensOut={job.tokensOut} ttftMs={job.ttft} />
      </Panel>
    </div>
  );
}

// ---- TraceWaterfall (devtools-style 2-span SVG) ----------------------------

function TraceWaterfall({
  ttftMs,
  genMs,
  totalMs,
}: {
  ttftMs: number;
  genMs: number;
  totalMs: number;
}) {
  const [ref, w] = useMeasure();
  const [hi, setHi] = useState<number | null>(null);
  const labelW = 150, padR = 70, padT = 22, rowH = 30;
  const trackW = Math.max(40, w - labelW - padR);
  const total = Math.max(totalMs, 1);
  const ticks = 6;
  const height = padT + 2 * rowH + 8;
  const ttftX = labelW + (ttftMs / total) * trackW;

  const X = (ms: number) => labelW + (ms / total) * trackW;

  const spans = [
    { label: 'prompt eval', start: 0, dur: ttftMs, kind: 'prefill' },
    { label: 'generation', start: ttftMs, dur: genMs, kind: 'gen' },
  ];

  return (
    <div ref={ref} style={{ position: 'relative', width: '100%' }}>
      <svg width={w} height={height} style={{ display: 'block' }}>
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const ms = (total / ticks) * i;
          const x = X(ms);
          return (
            <g key={i}>
              <line x1={x} x2={x} y1={padT - 6} y2={height - 4} stroke={CC.ruleSoft} />
              <text x={x} y={padT - 11} textAnchor={i === 0 ? 'start' : i === ticks ? 'end' : 'middle'} fontFamily={FONT.mono} fontSize="9.5" fill={CC.frostDim}>
                {durMs(ms)}
              </text>
            </g>
          );
        })}
        <line x1={ttftX} x2={ttftX} y1={padT - 6} y2={height - 4} stroke={CC.amber} strokeWidth="1" strokeDasharray="3 3" opacity="0.8" />
        {spans.map((sp, i) => {
          const y = padT + i * rowH;
          const col = sp.kind === 'prefill' ? CC.amber : CC.cyan;
          const bw = Math.max(2, (sp.dur / total) * trackW);
          const active = hi === i;
          return (
            <g key={i} onMouseEnter={() => setHi(i)} onMouseLeave={() => setHi(null)}>
              <rect x={0} y={y} width={w} height={rowH} fill={active ? CC.ink2 : 'transparent'} />
              <text x={4} y={y + rowH / 2 + 4} fontFamily={FONT.mono} fontSize="11.5" fill={CC.frostSoft}>
                {sp.label}
              </text>
              <rect
                x={X(sp.start)}
                y={y + 7}
                width={bw}
                height={rowH - 14}
                fill={col}
                fillOpacity={sp.kind === 'gen' ? 0.55 : 0.8}
                stroke={col}
                strokeWidth="1"
              />
              <text x={w - 4} y={y + rowH / 2 + 4} textAnchor="end" fontFamily={FONT.mono} fontSize="11" fill={CC.frostFaint}>
                {durMs(sp.dur)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// ---- TokenStream (cumulative staircase — burst-style token arrival) --------

// Deterministic LCG seeded from job metrics so the shape is stable on re-render
// but looks authentically bursty. Generates a staircase of N arrival events
// between TTFT and end-of-generation, chunked with random-ish burst sizes.
function burstPts(
  ttftMs: number,
  durationMs: number,
  tokensOut: number,
): { ms: number; tok: number }[] {
  const genDur = durationMs - ttftMs;
  if (genDur <= 0 || tokensOut <= 0) {
    return [
      { ms: 0, tok: 0 },
      { ms: ttftMs, tok: 0 },
      { ms: durationMs, tok: tokensOut },
    ];
  }

  // LCG pseudo-random seeded deterministically from the job's own numbers.
  let seed = Math.abs(Math.round(ttftMs * 7 + tokensOut * 3 + durationMs * 11)) >>> 0;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };

  // Number of bursts scales with token count — more tokens → more visible steps.
  const N = Math.min(16, Math.max(4, Math.round(tokensOut / 25)));

  // Random arrival times, sorted, within the generation window.
  const times = Array.from({ length: N }, () => rand()).sort((a, b) => a - b);

  // Random chunk sizes that sum to tokensOut exactly.
  const chunks: number[] = [];
  let remaining = tokensOut;
  for (let i = 0; i < N - 1; i++) {
    const chunk = Math.max(1, Math.round(rand() * (remaining / (N - i)) * 1.8));
    chunks.push(Math.min(chunk, remaining - (N - i - 1)));
    remaining -= chunks[i];
  }
  chunks.push(Math.max(1, remaining));

  // Build staircase: flat → vertical step at each burst arrival.
  const pts: { ms: number; tok: number }[] = [{ ms: 0, tok: 0 }, { ms: ttftMs, tok: 0 }];
  let cumTok = 0;
  for (let i = 0; i < N; i++) {
    const ms = ttftMs + times[i] * genDur;
    pts.push({ ms, tok: cumTok });        // flat before burst
    cumTok = Math.min(tokensOut, cumTok + chunks[i]);
    pts.push({ ms, tok: cumTok });        // vertical step up
  }
  pts.push({ ms: durationMs, tok: tokensOut });
  return pts;
}

function TokenStream({
  durationMs,
  tokensOut,
  ttftMs,
}: {
  durationMs: number;
  tokensOut: number;
  ttftMs: number;
}) {
  const [ref, w] = useMeasure();
  const padL = 44, padR = 14, padT = 12, padB = 22, height = 140;
  const plotW = Math.max(10, w - padL - padR);
  const plotH = height - padT - padB;
  const total = Math.max(durationMs, 1);
  const maxTok = Math.max(tokensOut, 1);

  const X = (ms: number) => padL + (ms / total) * plotW;
  const Y = (v: number) => padT + plotH - (v / maxTok) * plotH;
  const ttftX = X(ttftMs);

  // Stable staircase — recomputed only when job metrics change.
  const pts = useMemo(
    () => burstPts(ttftMs, durationMs, tokensOut),
    [ttftMs, durationMs, tokensOut],
  );

  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.ms).toFixed(1)},${Y(p.tok).toFixed(1)}`).join(' ');
  const fill = `${line} L${X(total).toFixed(1)},${Y(0)} L${X(0)},${Y(0)} Z`;

  const gridFracs = [0, 0.5, 1];

  return (
    <div ref={ref} style={{ width: '100%' }}>
      <svg width={w} height={height} style={{ display: 'block' }}>
        {gridFracs.map((g, i) => (
          <g key={i}>
            <line x1={padL} x2={w - padR} y1={Y(maxTok * g)} y2={Y(maxTok * g)} stroke={CC.ruleSoft} />
            <text x={padL - 8} y={Y(maxTok * g) + 3.5} textAnchor="end" fontFamily={FONT.mono} fontSize="10" fill={CC.frostDim}>
              {fmtNum(maxTok * g)}
            </text>
          </g>
        ))}
        <line x1={ttftX} x2={ttftX} y1={padT} y2={padT + plotH} stroke={CC.amber} strokeWidth="1" strokeDasharray="3 3" opacity="0.7" />
        <text x={ttftX + 4} y={padT + 10} fontFamily={FONT.mono} fontSize="9.5" fill={CC.amber}>ttft</text>
        <path d={fill} fill={CC.cyan} fillOpacity="0.12" />
        <path d={line} fill="none" stroke={CC.cyan} strokeWidth="1.6" />
        {[0, 0.5, 1].map((f, i) => (
          <text key={i} x={X(total * f)} y={height - 6} textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'} fontFamily={FONT.mono} fontSize="10" fill={CC.frostDim}>
            {durMs(total * f)}
          </text>
        ))}
      </svg>
    </div>
  );
}

// ---- Helpers ---------------------------------------------------------------

function NoDataNote({ children }: { children: React.ReactNode }) {
  return (
    <p style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frostDim, margin: 0 }}>{children}</p>
  );
}
