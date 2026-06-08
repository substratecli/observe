/* ============================================================
   Substrate Observe — Session History screen
   3-level drill-down: Session list → Session detail → Turn trace.
   Aligned with docs/reference/prototype/js/screens-sessions.jsx.
   All data sourced from PostgreSQL via Go backend.
   ============================================================ */
import {
  useState,
  useEffect,
  useMemo,
  type CSSProperties,
} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useApp } from '../app/AppContext';
import { Panel, Segmented, ModelDot, Status, Eyebrow } from '../components';
import DataState from '../components/states/DataState';
import Tooltip from '../components/charts/Tooltip';
import { CC, FONT } from '../lib/tokens';
import { fmtNum } from '../lib/format';
import { api, type SessionSummary, type TurnDetail, type EventSummary } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { useResizeObserver } from '../lib/useResizeObserver';
import { colorForModel } from '../lib/jobUtils';

// ---- Span colour palette (matches prototype SPANC) -------------------------

const SPANC = {
  prefill: CC.cyanDeep,
  gen: CC.cyan,
  tool: CC.green,
};
const SPAN_LABEL: Record<keyof typeof SPANC, string> = {
  prefill: 'prompt eval',
  gen: 'generation',
  tool: 'tool call',
};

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
  background: CC.ink2,
  color: CC.frostSoft,
  border: `1px solid ${CC.rule}`,
  borderRadius: 2,
  padding: '7px 13px',
  fontFamily: FONT.mono,
  fontSize: 12,
  cursor: 'pointer',
};

// ---- Formatting helpers ----------------------------------------------------

function durMs(ms: number): string {
  if (ms < 1000) return Math.round(ms) + 'ms';
  if (ms < 60000) return (ms / 1000).toFixed(2) + 's';
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return `${m}m ${String(s).padStart(2, '0')}s`;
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
    <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontFamily: FONT.mono, fontSize: 10, color: CC.frostDim }}>
      <span style={{ width: 10, height: 10, background: c, flexShrink: 0 }} />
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

// ---- TraceBar (composition bar: prefill + gen) -----------------------------

function TraceBar({ prefillMs, totalMs, maxDur, height = 12 }: {
  prefillMs: number;
  totalMs: number;
  maxDur: number;
  height?: number;
}) {
  const clampedTotal = Math.max(totalMs, 1);
  const wpct = (clampedTotal / Math.max(maxDur, 1)) * 100;
  const prefillPct = (Math.min(prefillMs, clampedTotal) / clampedTotal) * 100;
  const genPct = Math.max(0, 100 - prefillPct);
  return (
    <div style={{ width: '100%', background: CC.ruleSoft, height }}>
      <div style={{ display: 'flex', width: `${wpct}%`, height: '100%' }}>
        {prefillPct > 0 && (
          <div style={{ width: `${prefillPct}%`, background: SPANC.prefill }} title="prompt eval" />
        )}
        {genPct > 0 && (
          <div style={{ width: `${genPct}%`, background: SPANC.gen }} title="generation" />
        )}
      </div>
    </div>
  );
}

// ---- Markdown prose renderer (for prompt/response panels) ------------------

const mdComponents: React.ComponentProps<typeof ReactMarkdown>['components'] = {
  p: ({ children }) => (
    <p style={{ fontFamily: FONT.ui, fontSize: 14, lineHeight: 1.65, color: 'inherit', margin: '0 0 8px' }}>
      {children}
    </p>
  ),
  code: ({ children }) => (
    <code style={{ fontFamily: FONT.mono, fontSize: 12.5, color: CC.cyan, background: `${CC.cyan}15`, padding: '1px 4px' }}>
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre style={{ fontFamily: FONT.mono, fontSize: 12.5, color: CC.frost, background: CC.ink2, padding: 12, overflow: 'auto', margin: '8px 0', borderRadius: 2 }}>
      {children}
    </pre>
  ),
  li: ({ children }) => <li style={{ marginBottom: 3, fontFamily: FONT.ui, fontSize: 14, lineHeight: 1.65, color: 'inherit' }}>{children}</li>,
  h1: ({ children }) => <h1 style={{ color: CC.frost, fontFamily: FONT.display, fontSize: 17, fontWeight: 700, margin: '0 0 8px' }}>{children}</h1>,
  h2: ({ children }) => <h2 style={{ color: CC.frost, fontFamily: FONT.display, fontSize: 15, fontWeight: 700, margin: '0 0 6px' }}>{children}</h2>,
  h3: ({ children }) => <h3 style={{ color: CC.frostSoft, fontFamily: FONT.display, fontSize: 14, fontWeight: 600, margin: '0 0 6px' }}>{children}</h3>,
};

function MarkdownProse({ text, color }: { text: string; color: string }) {
  if (!text) return null;
  return (
    <div style={{ color }}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={mdComponents}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

// ---- Screen controller -----------------------------------------------------

type ViewState =
  | { level: 'list' }
  | { level: 'session'; session: SessionSummary }
  | { level: 'turn'; session: SessionSummary; turns: TurnDetail[]; turnIndex: number };

const PAGE_SIZE = 25;

export default function SessionHistoryScreen() {
  const { range } = useApp();
  const [view, setView] = useState<ViewState>({ level: 'list' });

  useEffect(() => {
    setView({ level: 'list' });
  }, [range]);

  const openSession = (s: SessionSummary) => setView({ level: 'session', session: s });
  const backToList = () => setView({ level: 'list' });

  const openTurn = (session: SessionSummary, turns: TurnDetail[], turnIndex: number) =>
    setView({ level: 'turn', session, turns, turnIndex });

  const backToSession = () => {
    if (view.level === 'turn') setView({ level: 'session', session: view.session });
  };

  const crumbs: { label: string; onClick?: (() => void) | null }[] = [
    { label: 'sessions', onClick: view.level !== 'list' ? backToList : null },
  ];
  if (view.level === 'session') {
    crumbs.push({ label: view.session.session_id, onClick: null });
  } else if (view.level === 'turn') {
    crumbs.push({ label: view.session.session_id, onClick: backToSession });
    crumbs.push({ label: `turn ${view.turnIndex + 1}`, onClick: null });
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {view.level !== 'list' && <Crumbs items={crumbs} />}
      {view.level === 'list' && <SessionList onOpenSession={openSession} />}
      {view.level === 'session' && (
        <SessionDetail
          session={view.session}
          onOpenTurn={(turns, idx) => openTurn(view.session, turns, idx)}
        />
      )}
      {view.level === 'turn' && (
        <TurnTrace
          session={view.session}
          turns={view.turns}
          turnIndex={view.turnIndex}
          onNavTurn={(idx) => openTurn(view.session, view.turns, idx)}
        />
      )}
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
  const [page, setPage] = useState(0);

  useEffect(() => {
    const id = setTimeout(() => setQ(qInput), 300);
    return () => clearTimeout(id);
  }, [qInput]);

  // Reset to page 0 whenever filters change.
  useEffect(() => { setPage(0); }, [fStatus, fClient, q]);

  const sessions = useAsync(
    (signal) =>
      api.sessions({ range, q: q || undefined, limit: 200, signal }),
    [range, q],
  );

  const data = sessions.data;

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

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageRows = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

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
          {clientList.map((c) => <option key={c} value={c}>{c}</option>)}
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
                  {['session', 'started', 'client · project', 'model', 'turns', 'tokens', 'duration', 'cost', 'status'].map((h, i) => (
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
                {pageRows.map((s) => {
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
                      <td style={{ ...tdMono, color: CC.frost, maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {s.session_id}
                      </td>
                      <td style={{ ...tdMono, color: CC.frostFaint }}>{ago(s.first_ts)}</td>
                      <td style={{ ...tdMono, padding: '8px 14px' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <span style={{ fontFamily: FONT.mono, fontSize: 12.5, color: CC.cyan }}>{s.client || '—'}</span>
                        </div>
                      </td>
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

      {/* Pagination */}
      {pageCount > 1 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <button
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            disabled={safePage === 0}
            style={{ ...navBtn, opacity: safePage === 0 ? 0.35 : 1, cursor: safePage === 0 ? 'default' : 'pointer' }}
          >
            ← prev
          </button>
          <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frostDim }}>
            page {safePage + 1} of {pageCount}
          </span>
          <button
            onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
            disabled={safePage >= pageCount - 1}
            style={{ ...navBtn, opacity: safePage >= pageCount - 1 ? 0.35 : 1, cursor: safePage >= pageCount - 1 ? 'default' : 'pointer' }}
          >
            next →
          </button>
        </div>
      )}
    </div>
  );
}

// ---- Level 2: Session Detail -----------------------------------------------

function SessionDetail({
  session,
  onOpenTurn,
}: {
  session: SessionSummary;
  onOpenTurn: (turns: TurnDetail[], turnIndex: number) => void;
}) {
  const turns = useAsync(
    (signal) => api.turns(session.session_id, signal),
    [session.session_id],
  );

  const turnList = turns.data?.turns ?? [];
  const maxDur = useMemo(() => Math.max(...turnList.map((t) => t.max_duration_ms), 1), [turnList]);

  const kpis: [string, string][] = [
    ['turns', String(turnList.length || session.job_count)],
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
          {/* client → model sub-line */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontFamily: FONT.mono, fontSize: 12.5, color: CC.frostFaint }}>
            <span style={{ color: CC.cyan }}>{session.client || '—'}</span>
            {primaryModel && (
              <>
                <span style={{ color: CC.frostDim }}>→</span>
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

      {/* §01 Session trace */}
      <SectionHead
        num="01"
        title="Session trace"
        right={
          <div style={{ display: 'flex', gap: 14 }}>
            {Object.entries(SPANC).map(([k, c]) => (
              <Legend key={k} c={c} t={SPAN_LABEL[k as keyof typeof SPANC]} />
            ))}
          </div>
        }
      />

      {/* Wall clock ribbon */}
      <Panel
        title="turns on wall clock"
        right={
          <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>
            {durHuman(session.duration_ms)} total · {turnList.length} turns
          </span>
        }
      >
        <DataState
          status={turns.status}
          data={turns.data}
          error={turns.error}
          onRetry={turns.reload}
          isEmpty={(d) => d.turns.length === 0}
          emptyLabel="No turns yet"
          minHeight={92}
        >
          {() => (
            <WallRibbon
              session={session}
              turns={turnList}
              onPick={(idx) => onOpenTurn(turnList, idx)}
            />
          )}
        </DataState>
      </Panel>

      {/* Turn breakdown table */}
      <Panel title="turn breakdown — shared time scale" pad={0}>
        <DataState
          status={turns.status}
          data={turns.data}
          error={turns.error}
          onRetry={turns.reload}
          isEmpty={(d) => d.turns.length === 0}
          emptyLabel="No turns in this session"
          minHeight={120}
        >
          {() => (
            <div>
              {/* column headers */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '52px 1.4fr 1.1fr 64px 60px 52px 80px',
                  gap: 14,
                  padding: '8px 24px',
                  borderBottom: `1px solid ${CC.rule}`,
                }}
              >
                {['turn', 'trace', 'prompt', 'tok out', 't/s', 'tools', 'duration'].map((h, i) => (
                  <span
                    key={h}
                    style={{
                      fontFamily: FONT.mono,
                      fontSize: 9.5,
                      textTransform: 'uppercase',
                      letterSpacing: '0.1em',
                      color: CC.cyan,
                      fontWeight: 600,
                      textAlign: i >= 3 ? 'right' : 'left',
                    }}
                  >
                    {h}
                  </span>
                ))}
              </div>

              {/* turn rows */}
              {turnList.map((t, idx) => {
                const tps = t.max_duration_ms > 0
                  ? (t.total_tokens_out / (t.max_duration_ms / 1000)).toFixed(1)
                  : '—';
                const dotCol = t.turn_status === 'ok' ? CC.green : t.turn_status === 'timeout' ? CC.amber : CC.rust;
                return (
                  <div
                    key={t.turn_group_key}
                    className="obs-feed"
                    onClick={() => onOpenTurn(turnList, idx)}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '52px 1.4fr 1.1fr 64px 60px 52px 80px',
                      gap: 14,
                      padding: '13px 24px',
                      borderBottom: `1px solid ${CC.ruleSoft}`,
                      alignItems: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    {/* turn number + status dot */}
                    <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frost, display: 'flex', alignItems: 'center', gap: 7 }}>
                      <span style={{ width: 6, height: 6, background: dotCol, flexShrink: 0 }} />
                      {idx + 1}
                    </span>

                    {/* trace bar */}
                    <TraceBar
                      prefillMs={t.avg_ttft_ms}
                      totalMs={t.max_duration_ms}
                      maxDur={maxDur}
                    />

                    {/* prompt preview */}
                    <span
                      style={{
                        fontFamily: FONT.ui,
                        fontSize: 12.5,
                        color: CC.frostSoft,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                      title={t.user_message_preview}
                    >
                      {t.user_message_preview || `Turn ${idx + 1}`}
                    </span>

                    {/* tok out */}
                    <span style={{ fontFamily: FONT.mono, fontSize: 12, textAlign: 'right', color: CC.frost }}>
                      {fmtNum(t.total_tokens_out)}
                    </span>

                    {/* t/s */}
                    <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.green, textAlign: 'right' }}>
                      {tps}
                    </span>

                    {/* tools */}
                    <span style={{ fontFamily: FONT.mono, fontSize: 12, color: t.event_count > 1 ? CC.frostSoft : CC.frostDim, textAlign: 'right' }}>
                      {t.event_count > 1 ? t.event_count - 1 : '—'}
                    </span>

                    {/* duration */}
                    <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frostSoft, textAlign: 'right' }}>
                      {durMs(t.max_duration_ms)}
                    </span>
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

// ---- WallRibbon: SVG wall-clock turn timeline ------------------------------

function WallRibbon({
  session,
  turns,
  onPick,
}: {
  session: SessionSummary;
  turns: TurnDetail[];
  onPick: (idx: number) => void;
}) {
  const [ref, w] = useResizeObserver<HTMLDivElement>();
  const [hi, setHi] = useState<number | null>(null);
  const padL = 4, padR = 4;
  const trackW = Math.max(20, w - padL - padR);
  const sessionDur = Math.max(session.duration_ms, 1);
  const X = (offset: number) => padL + (offset / sessionDur) * trackW;
  const ticks = 6;

  // Compute session-relative offset for each turn.
  const sessionStart = new Date(session.first_ts).getTime();
  const positioned = turns.map((t, idx) => ({
    t,
    idx,
    offset: new Date(t.started_at).getTime() - sessionStart,
  }));

  return (
    <div ref={ref} style={{ position: 'relative', width: '100%' }}>
      <svg width={w || 0} height={92} style={{ display: 'block' }}>
        {/* axis ticks */}
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const off = (sessionDur / ticks) * i;
          const x = X(off);
          return (
            <g key={i}>
              <line x1={x} x2={x} y1={20} y2={64} stroke={CC.ruleSoft} />
              <text
                x={x}
                y={12}
                textAnchor={i === 0 ? 'start' : i === ticks ? 'end' : 'middle'}
                fontFamily="var(--font-mono)"
                fontSize="9.5"
                fill={CC.frostDim}
              >
                {durHuman(off)}
              </text>
            </g>
          );
        })}

        {/* baseline */}
        <line x1={padL} x2={w - padR} y1={42} y2={42} stroke={CC.rule} />

        {/* turn markers */}
        {positioned.map(({ t, idx, offset }) => {
          const x = X(offset);
          const col = t.turn_status === 'ok' ? CC.cyan : t.turn_status === 'timeout' ? CC.amber : CC.rust;
          const active = hi === idx;
          const h = 8 + Math.min(26, (t.max_duration_ms / 1000) * 4);
          return (
            <g
              key={t.turn_group_key}
              style={{ cursor: 'pointer' }}
              onMouseEnter={() => setHi(idx)}
              onMouseLeave={() => setHi(null)}
              onClick={() => onPick(idx)}
            >
              <rect x={x - 8} y={20} width={16} height={44} fill="transparent" />
              <line x1={x} x2={x} y1={42 - h / 2} y2={42 + h / 2} stroke={col} strokeWidth={active ? 3 : 2} />
              <circle cx={x} cy={42 - h / 2} r={active ? 3.5 : 2.5} fill={CC.ink} stroke={col} strokeWidth="1.5" />
              {active && (
                <text x={x} y={80} textAnchor="middle" fontFamily="var(--font-mono)" fontSize="10" fill={CC.frost}>
                  turn {idx + 1}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {/* hover tooltip */}
      {hi !== null && positioned[hi] && (
        <Tooltip x={X(positioned[hi].offset)} containerW={w} top={20}>
          <div style={{ color: CC.frostFaint, fontSize: 10, marginBottom: 5 }}>
            turn {hi + 1}
          </div>
          <div style={{ color: CC.frostSoft, fontSize: 11, maxWidth: 200, whiteSpace: 'normal', lineHeight: 1.4, marginBottom: 5 }}>
            {positioned[hi].t.user_message_preview || `Turn ${hi + 1}`}
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16 }}>
            <span style={{ color: CC.cyan }}>{fmtNum(positioned[hi].t.total_tokens_out)} tok</span>
            <strong>{durMs(positioned[hi].t.max_duration_ms)}</strong>
          </div>
        </Tooltip>
      )}
    </div>
  );
}

// ---- Level 3: Turn Trace ---------------------------------------------------

function TurnTrace({
  session,
  turns,
  turnIndex,
  onNavTurn,
}: {
  session: SessionSummary;
  turns: TurnDetail[];
  turnIndex: number;
  onNavTurn: (idx: number) => void;
}) {
  const turn = turns[turnIndex];
  const hasPrev = turnIndex > 0;
  const hasNext = turnIndex < turns.length - 1;

  const events = useAsync(
    (signal) =>
      turn
        ? api.turnEvents(session.session_id, turn.turn_group_key, signal)
        : Promise.resolve({ turn_group_key: '', events: [] }),
    [session.session_id, turn?.turn_group_key ?? ''],
  );

  const evList = events.data?.events ?? [];

  const responseText = useMemo(() => {
    for (let i = evList.length - 1; i >= 0; i--) {
      if (evList[i].response_text) return evList[i].response_text;
    }
    return '';
  }, [evList]);

  if (!turn) return null;

  const throughput =
    turn.max_duration_ms > 0
      ? (turn.total_tokens_out / (turn.max_duration_ms / 1000)).toFixed(1)
      : '0';

  const primaryModel = (session.models ?? [])[0] ?? '';

  // CONTEXT % is not available from LiteLLM metrics — show "n/a".
  const kpis: [string, string][] = [
    ['ttft', Math.round(turn.avg_ttft_ms) + ' ms'],
    ['throughput', throughput + ' t/s'],
    ['total', durMs(turn.max_duration_ms)],
    ['context', 'n/a'],
    ['cost', '$' + turn.total_spend.toFixed(4)],
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <span style={{ fontFamily: FONT.display, fontSize: 23, fontWeight: 700, letterSpacing: '-0.02em', color: CC.frost }}>
            turn {turnIndex + 1}
          </span>
          <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frostDim }}>of {turns.length}</span>
          <Status s={turn.turn_status === 'error' ? 'error' : turn.turn_status === 'timeout' ? 'timeout' : 'ok'} />
          {primaryModel && <ModelDot color={colorForModel(primaryModel)} name={primaryModel} />}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            onClick={() => hasPrev && onNavTurn(turnIndex - 1)}
            disabled={!hasPrev}
            style={{ ...navBtn, opacity: hasPrev ? 1 : 0.35, cursor: hasPrev ? 'pointer' : 'default' }}
          >
            ← prev turn
          </button>
          <button
            onClick={() => hasNext && onNavTurn(turnIndex + 1)}
            disabled={!hasNext}
            style={{ ...navBtn, opacity: hasNext ? 1 : 0.35, cursor: hasNext ? 'pointer' : 'default' }}
          >
            next turn →
          </button>
        </div>
      </div>

      {/* prompt + response panels */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
        <Panel title="prompt" right={<span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>{fmtNum(turn.total_tokens_in)} tok in</span>}>
          <div style={{ display: 'flex', gap: 12 }}>
            <span style={{ fontFamily: FONT.mono, fontSize: 10.5, color: CC.cyan, textTransform: 'uppercase', letterSpacing: '0.1em', paddingTop: 2, flexShrink: 0 }}>user</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              {turn.user_message_preview
                ? <MarkdownProse text={turn.user_message_preview} color={CC.frost} />
                : <span style={{ color: CC.frostDim }}>—</span>
              }
            </div>
          </div>
        </Panel>
        <Panel title="response" right={<span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>{fmtNum(turn.total_tokens_out)} tok out</span>}>
          <div style={{ display: 'flex', gap: 12 }}>
            <span style={{ fontFamily: FONT.mono, fontSize: 10.5, color: CC.green, textTransform: 'uppercase', letterSpacing: '0.1em', paddingTop: 2, flexShrink: 0 }}>asst</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              {events.status === 'loading'
                ? <span style={{ color: CC.frostDim, fontFamily: FONT.mono, fontSize: 12 }}>Loading…</span>
                : responseText
                  ? <MarkdownProse text={responseText} color={CC.frostSoft} />
                  : <span style={{ color: CC.frostDim, fontFamily: FONT.ui, fontSize: 14 }}>No response text captured for this turn.</span>
              }
            </div>
          </div>
        </Panel>
      </div>

      {/* 5-col KPI grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 1, background: CC.rule, border: `1px solid ${CC.rule}` }}>
        {kpis.map(([k, v]) => (
          <div key={k} style={{ background: CC.ink1, padding: '13px 16px' }}>
            <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 7 }}>{k}</Eyebrow>
            <span style={{ fontFamily: FONT.mono, fontSize: 18, fontWeight: 600, color: v === 'n/a' ? CC.frostDim : CC.frost }}>{v}</span>
          </div>
        ))}
      </div>

      {/* §01 Execution trace */}
      <SectionHead
        num="01"
        title="Execution trace"
        right={
          <div style={{ display: 'flex', gap: 14 }}>
            {Object.entries(SPANC).map(([k, c]) => (
              <Legend key={k} c={c} t={SPAN_LABEL[k as keyof typeof SPANC]} />
            ))}
          </div>
        }
      />

      {/* Span waterfall */}
      <Panel
        title="span waterfall"
        right={
          turn.avg_ttft_ms > 0
            ? <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.amber }}>▌ first token @ {Math.round(turn.avg_ttft_ms)}ms</span>
            : undefined
        }
      >
        <DataState
          status={events.status}
          data={events.data}
          error={events.error}
          onRetry={events.reload}
          isEmpty={(d) => d.events.length === 0}
          emptyLabel="No events recorded for this turn"
          minHeight={120}
        >
          {() => <TraceWaterfall events={evList} turnStartedAt={turn.started_at} avgTtftMs={turn.avg_ttft_ms} />}
        </DataState>
      </Panel>

      {/* Token stream chart */}
      <Panel title="output tokens — streamed">
        <TokenStream
          tokensOut={turn.total_tokens_out}
          ttftMs={turn.avg_ttft_ms}
          durationMs={turn.max_duration_ms}
        />
      </Panel>
    </div>
  );
}

// ---- TraceWaterfall: devtools-style SVG span chart -------------------------

function TraceWaterfall({
  events,
  turnStartedAt,
  avgTtftMs,
}: {
  events: EventSummary[];
  turnStartedAt: string;
  avgTtftMs: number;
}) {
  const [ref, w] = useResizeObserver<HTMLDivElement>();
  const [hi, setHi] = useState<number | null>(null);
  const labelW = 150, padR = 70, padT = 22, rowH = 30;

  // Compute each event's start offset relative to the turn's first event.
  const turnStart = useMemo(
    () => new Date(turnStartedAt).getTime(),
    [turnStartedAt],
  );
  const offsets = useMemo(
    () => events.map((ev) => Math.max(0, new Date(ev.started_at).getTime() - turnStart)),
    [events, turnStart],
  );

  // Timeline spans from 0 to the latest event end.
  const maxDur = useMemo(
    () => Math.max(...offsets.map((off, i) => off + events[i].duration_ms), 1),
    [offsets, events],
  );

  const trackW = Math.max(40, w - labelW - padR);
  const X = (ms: number) => labelW + (ms / maxDur) * trackW;
  const ticks = 6;
  const height = padT + events.length * rowH + 8;
  const ttftX = X(avgTtftMs);

  return (
    <div ref={ref} style={{ position: 'relative', width: '100%' }}>
      <svg width={w || 0} height={height} style={{ display: 'block' }}>
        {/* tick grid */}
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const ms = (maxDur / ticks) * i;
          const x = X(ms);
          return (
            <g key={i}>
              <line x1={x} x2={x} y1={padT - 6} y2={height - 4} stroke={CC.ruleSoft} />
              <text
                x={x}
                y={padT - 11}
                textAnchor={i === 0 ? 'start' : i === ticks ? 'end' : 'middle'}
                fontFamily="var(--font-mono)"
                fontSize="9.5"
                fill={CC.frostDim}
              >
                {durMs(ms)}
              </text>
            </g>
          );
        })}

        {/* TTFT dashed marker (relative to turn start) */}
        {avgTtftMs > 0 && (
          <line x1={ttftX} x2={ttftX} y1={padT - 6} y2={height - 4} stroke={CC.amber} strokeWidth="1" strokeDasharray="3 3" opacity="0.8" />
        )}

        {/* event rows — each positioned by its real start offset */}
        {events.map((ev, i) => {
          const y = padT + i * rowH;
          const active = hi === i;
          const off = offsets[i];
          const barStart = X(off);
          const ttft = Math.min(ev.ttft_ms, ev.duration_ms);
          const prefillW = Math.max(2, (ttft / maxDur) * trackW);
          const genW = Math.max(0, ((ev.duration_ms - ttft) / maxDur) * trackW);
          const hasTools = !!ev.tool_name;
          return (
            <g
              key={ev.id}
              onMouseEnter={() => setHi(i)}
              onMouseLeave={() => setHi(null)}
              style={{ cursor: 'default' }}
            >
              {/* hover highlight row */}
              <rect x={0} y={y} width={w} height={rowH} fill={active ? CC.ink2 : 'transparent'} />
              {/* label */}
              <text
                x={4}
                y={y + rowH / 2 + 4}
                fontFamily="var(--font-mono)"
                fontSize="11.5"
                fill={hasTools ? CC.green : CC.frostSoft}
              >
                {ev.tool_name || `event ${i + 1}`}
              </text>
              {/* prefill (prompt eval) segment */}
              <rect
                x={barStart}
                y={y + 7}
                width={prefillW}
                height={rowH - 14}
                fill={SPANC.prefill}
                fillOpacity="0.8"
              />
              {/* generation segment */}
              {genW > 0 && (
                <rect
                  x={barStart + prefillW}
                  y={y + 7}
                  width={genW}
                  height={rowH - 14}
                  fill={SPANC.gen}
                  fillOpacity="0.55"
                />
              )}
              {/* duration label */}
              <text
                x={w - 4}
                y={y + rowH / 2 + 4}
                textAnchor="end"
                fontFamily="var(--font-mono)"
                fontSize="11"
                fill={CC.frostFaint}
              >
                {durMs(ev.duration_ms)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// ---- TokenStream: approximate cumulative output-token chart ----------------

function TokenStream({
  tokensOut,
  ttftMs,
  durationMs,
}: {
  tokensOut: number;
  ttftMs: number;
  durationMs: number;
}) {
  const [ref, w] = useResizeObserver<HTMLDivElement>();
  const padL = 44, padR = 14, padT = 12, padB = 22, height = 170;
  const plotW = Math.max(10, w - padL - padR);
  const plotH = height - padT - padB;
  const dur = Math.max(durationMs, 1);
  const maxTok = Math.max(tokensOut, 1);

  const X = (ms: number) => padL + (ms / dur) * plotW;
  const Y = (v: number) => padT + plotH - (v / maxTok) * plotH;

  // Linear ramp: flat until ttft, then straight line to total tokens.
  const pts: [number, number][] = [[0, 0], [Math.min(ttftMs, dur), 0], [dur, tokensOut]];
  const linePath = pts.map(([t, tok], i) => `${i ? 'L' : 'M'}${X(t).toFixed(1)},${Y(tok).toFixed(1)}`).join(' ');
  const fillPath = `${linePath} L${X(dur).toFixed(1)},${Y(0)} L${X(0)},${Y(0)} Z`;
  const ttftX = X(Math.min(ttftMs, dur));

  return (
    <div ref={ref} style={{ width: '100%' }}>
      <svg width={w || 0} height={height} style={{ display: 'block' }}>
        {/* Y-axis grid */}
        {[0, 0.5, 1].map((g, i) => (
          <g key={i}>
            <line x1={padL} x2={w - padR} y1={Y(maxTok * g)} y2={Y(maxTok * g)} stroke={CC.ruleSoft} />
            <text
              x={padL - 8}
              y={Y(maxTok * g) + 3.5}
              textAnchor="end"
              fontFamily="var(--font-mono)"
              fontSize="10"
              fill={CC.frostDim}
            >
              {fmtNum(maxTok * g)}
            </text>
          </g>
        ))}

        {/* TTFT marker */}
        {ttftMs > 0 && (
          <>
            <line x1={ttftX} x2={ttftX} y1={padT} y2={padT + plotH} stroke={CC.amber} strokeWidth="1" strokeDasharray="3 3" opacity="0.7" />
            <text x={ttftX + 4} y={padT + 10} fontFamily="var(--font-mono)" fontSize="9.5" fill={CC.amber}>ttft</text>
          </>
        )}

        {/* fill + line */}
        <path d={fillPath} fill={CC.cyan} fillOpacity="0.12" />
        <path d={linePath} fill="none" stroke={CC.cyan} strokeWidth="1.6" />

        {/* X-axis labels */}
        {[0, 0.5, 1].map((f, i) => (
          <text
            key={i}
            x={X(dur * f)}
            y={height - 6}
            textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'}
            fontFamily="var(--font-mono)"
            fontSize="10"
            fill={CC.frostDim}
          >
            {durMs(dur * f)}
          </text>
        ))}
      </svg>
    </div>
  );
}
