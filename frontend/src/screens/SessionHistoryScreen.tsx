/* ============================================================
   Substrate Observe — Session History screen
   3-level drill-down: Session list → Session detail → Job trace.
   All data sourced from PostgreSQL via Go backend.
   Falls back gracefully (503) with a DataState error state.
   ============================================================ */
import { useState, useEffect, useMemo, type CSSProperties } from 'react';
import { useApp } from '../app/AppContext';
import { Panel, Segmented, Table, ModelDot, Status, Eyebrow } from '../components';
import DataState from '../components/states/DataState';
import { CC, FONT } from '../lib/tokens';
import { fmtNum, fmtInt } from '../lib/format';
import { api, type SessionSummary, type SessionJob } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { colorForModel } from '../lib/jobUtils';

// ---- shared styles --------------------------------------------------------

const tdMono: CSSProperties = {
  padding: '10px 14px',
  borderBottom: `1px solid ${CC.ruleSoft}`,
  color: CC.frost,
  fontFamily: FONT.mono,
  fontSize: 12,
};

const tdSoft: CSSProperties = {
  padding: '10px 14px',
  borderBottom: `1px solid ${CC.ruleSoft}`,
  color: CC.frostSoft,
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

const kpiBlock: CSSProperties = {
  flex: 1,
  minWidth: 100,
  padding: '12px 16px',
  borderRight: `1px solid ${CC.rule}`,
};

// ---- screen controller ----------------------------------------------------

type ViewState =
  | { level: 'list' }
  | { level: 'session'; session: SessionSummary }
  | { level: 'job'; session: SessionSummary; jobs: SessionJob[]; jobIdx: number };

export default function SessionHistoryScreen() {
  const { range } = useApp();
  const [view, setView] = useState<ViewState>({ level: 'list' });

  // Reset to list when range changes so we don't show stale drill-down.
  useEffect(() => {
    setView({ level: 'list' });
  }, [range]);

  if (view.level === 'list') {
    return (
      <SessionList
        onOpenSession={(s) => setView({ level: 'session', session: s })}
      />
    );
  }

  if (view.level === 'session') {
    return (
      <SessionDetail
        session={view.session}
        onBack={() => setView({ level: 'list' })}
        onOpenJob={(jobs, idx) =>
          setView({ level: 'job', session: view.session, jobs, jobIdx: idx })
        }
      />
    );
  }

  // level === 'job'
  return (
    <JobTrace
      session={view.level === 'job' ? view.session : (view as any).session}
      jobs={(view as any).jobs as SessionJob[]}
      jobIdx={(view as any).jobIdx as number}
      onBack={() =>
        setView({
          level: 'session',
          session: (view as any).session as SessionSummary,
        })
      }
      onNavigate={(idx) =>
        setView({ ...view, level: 'job', jobIdx: idx } as ViewState)
      }
    />
  );
}

// ---- Level 1: Session List ------------------------------------------------

function SessionList({ onOpenSession }: { onOpenSession: (s: SessionSummary) => void }) {
  const { range } = useApp();
  const [fStatus, setFStatus] = useState('all');
  const [fModel, setFModel] = useState('all');
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');

  useEffect(() => {
    const id = setTimeout(() => setQ(qInput), 300);
    return () => clearTimeout(id);
  }, [qInput]);

  const sessions = useAsync(
    (signal) =>
      api.sessions({
        range,
        status: fStatus !== 'all' ? fStatus : undefined,
        model: fModel !== 'all' ? fModel : undefined,
        q: q || undefined,
        limit: 100,
        signal,
      }),
    [range, fStatus, fModel, q],
  );

  const modelList = useAsync((signal) => api.models(signal), []);
  const modelOptions =
    modelList.status === 'success' && modelList.data && modelList.data.length > 0
      ? modelList.data
      : null;

  const data = sessions.data;
  const counts = useMemo(() => {
    if (!data) return { all: 0, ok: 0, error: 0 };
    const rows = data.sessions;
    return {
      all: data.total,
      ok: rows.filter((s) => s.error_count === 0).length,
      error: rows.filter((s) => s.error_count > 0).length,
    };
  }, [data]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* filter bar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
        <Segmented
          options={[
            { value: 'all', label: `all ${counts.all}` },
            { value: 'ok', label: `ok ${counts.ok}` },
            { value: 'error', label: `err ${counts.error}` },
          ]}
          value={fStatus}
          onChange={setFStatus}
        />
        <select value={fModel} onChange={(e) => setFModel(e.target.value)} style={selStyle}>
          <option value="all">all models</option>
          {modelOptions?.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <input
          value={qInput}
          onChange={(e) => setQInput(e.target.value)}
          placeholder="filter by session id, client…"
          style={{ ...inputStyle, flex: 1, minWidth: 200 }}
        />
        <span style={{ fontFamily: FONT.mono, fontSize: 11.5, color: CC.frostDim }}>
          {data ? `${data.sessions.length} sessions` : '—'}
        </span>
      </div>

      <Panel pad={0}>
        <DataState
          status={sessions.status}
          data={sessions.data}
          error={sessions.error}
          onRetry={sessions.reload}
          isEmpty={(d) => d.sessions.length === 0}
          emptyLabel="No sessions in range"
          minHeight={240}
        >
          {(d) => (
            <Table
              head={[
                { label: 'session id' },
                { label: 'client' },
                { label: 'first seen' },
                { label: 'jobs', align: 'right' },
                { label: 'tokens in/out', align: 'right' },
                { label: 'tool calls', align: 'right' },
                { label: 'duration', align: 'right' },
                { label: 'spend', align: 'right' },
                { label: 'models' },
                { label: 'status', align: 'right' },
              ]}
            >
              {d.sessions.map((s) => {
                const hasError = s.error_count > 0;
                const durationSec = s.duration_ms / 1000;
                return (
                  <tr
                    key={s.session_id}
                    className="obs-tr"
                    onClick={() => onOpenSession(s)}
                    style={{ cursor: 'pointer' }}
                  >
                    <td style={{ ...tdMono, color: CC.cyan, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {s.session_id}
                    </td>
                    <td style={{ ...tdMono, color: CC.cyanDeep }}>{s.client || '—'}</td>
                    <td style={{ ...tdMono, color: CC.frostFaint }}>
                      {new Date(s.first_ts).toLocaleString('en-GB', {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}
                    </td>
                    <td style={{ ...tdMono, textAlign: 'right' }}>{s.job_count}</td>
                    <td style={{ ...tdMono, textAlign: 'right' }}>
                      {fmtNum(s.tokens_in)}/{fmtNum(s.tokens_out)}
                    </td>
                    <td style={{ ...tdMono, textAlign: 'right', color: s.tool_calls > 0 ? CC.frost : CC.frostDim }}>
                      {s.tool_calls > 0 ? fmtInt(s.tool_calls) : '—'}
                    </td>
                    <td style={{ ...tdMono, textAlign: 'right' }}>
                      {durationSec < 60
                        ? `${durationSec.toFixed(1)}s`
                        : `${(durationSec / 60).toFixed(1)}m`}
                    </td>
                    <td style={{ ...tdMono, textAlign: 'right', color: CC.frostDim }}>
                      ${s.total_spend.toFixed(4)}
                    </td>
                    <td style={tdSoft}>
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                        {(s.models ?? []).slice(0, 3).map((m) => (
                          <ModelDot key={m} color={colorForModel(m)} name={m} />
                        ))}
                        {(s.models ?? []).length > 3 && (
                          <span style={{ fontSize: 11, color: CC.frostDim }}>
                            +{s.models.length - 3}
                          </span>
                        )}
                      </div>
                    </td>
                    <td style={{ ...tdSoft, textAlign: 'right' }}>
                      <Status s={hasError ? 'error' : 'ok'} />
                    </td>
                  </tr>
                );
              })}
            </Table>
          )}
        </DataState>
      </Panel>
    </div>
  );
}

// ---- Level 2: Session Detail ----------------------------------------------

function SessionDetail({
  session,
  onBack,
  onOpenJob,
}: {
  session: SessionSummary;
  onBack: () => void;
  onOpenJob: (jobs: SessionJob[], idx: number) => void;
}) {
  const jobs = useAsync(
    (signal) => api.sessionJobs(session.session_id, signal),
    [session.session_id],
  );

  const jobData = jobs.data;
  const durationMs = session.duration_ms;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* breadcrumb */}
      <Breadcrumb
        items={[
          { label: 'Sessions', onClick: onBack },
          { label: session.session_id, truncate: true },
        ]}
      />

      {/* KPI row */}
      <Panel pad={0}>
        <div style={{ display: 'flex', flexWrap: 'wrap' }}>
          <KpiCell label="jobs" value={String(session.job_count)} />
          <KpiCell label="tokens in" value={fmtNum(session.tokens_in)} />
          <KpiCell label="tokens out" value={fmtNum(session.tokens_out)} />
          <KpiCell label="tool calls" value={fmtInt(session.tool_calls)} />
          <KpiCell label="errors" value={String(session.error_count)} accent={session.error_count > 0 ? CC.rust : undefined} />
          <KpiCell label="spend" value={`$${session.total_spend.toFixed(4)}`} />
          <KpiCell
            label="duration"
            value={
              durationMs < 60000
                ? `${(durationMs / 1000).toFixed(1)}s`
                : `${(durationMs / 60000).toFixed(1)}m`
            }
            last
          />
        </div>
      </Panel>

      {/* wall-clock ribbon */}
      {jobData && jobData.jobs.length > 0 && (
        <Panel>
          <Eyebrow style={{ marginBottom: 10 }}>session timeline</Eyebrow>
          <WallRibbon jobs={jobData.jobs} durationMs={durationMs} />
        </Panel>
      )}

      {/* turn table */}
      <Panel pad={0}>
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
            <Table
              head={[
                { label: 'turn' },
                { label: 'time' },
                { label: 'model' },
                { label: 'type' },
                { label: 'tokens in/out', align: 'right' },
                { label: 'ttft', align: 'right' },
                { label: 'duration', align: 'right' },
                { label: 'tools', align: 'right' },
                { label: 'status', align: 'right' },
              ]}
            >
              {d.jobs.map((j, idx) => (
                <tr
                  key={j.id}
                  className="obs-tr"
                  onClick={() => onOpenJob(d.jobs, idx)}
                  style={{ cursor: 'pointer' }}
                >
                  <td style={{ ...tdMono, color: CC.frostDim }}>#{idx + 1}</td>
                  <td style={{ ...tdMono, color: CC.frostFaint }}>
                    {new Date(j.ts * 1000).toLocaleTimeString('en-GB')}
                  </td>
                  <td style={tdSoft}>
                    <ModelDot color={colorForModel(j.model)} name={j.model} />
                  </td>
                  <td style={{ ...tdMono, color: CC.frostFaint }}>{j.type}</td>
                  <td style={{ ...tdMono, textAlign: 'right' }}>
                    {fmtNum(j.tokensIn)}/{fmtNum(j.tokensOut)}
                  </td>
                  <td style={{ ...tdMono, textAlign: 'right' }}>{j.ttft.toFixed(0)}ms</td>
                  <td style={{ ...tdMono, textAlign: 'right' }}>
                    {j.durationMs < 1000
                      ? `${j.durationMs.toFixed(0)}ms`
                      : `${(j.durationMs / 1000).toFixed(2)}s`}
                  </td>
                  <td style={{ ...tdMono, textAlign: 'right', color: j.tools > 0 ? CC.frost : CC.frostDim }}>
                    {j.tools > 0 ? j.tools : '—'}
                  </td>
                  <td style={{ ...tdSoft, textAlign: 'right' }}>
                    <Status s={j.status} />
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </DataState>
      </Panel>
    </div>
  );
}

// ---- Level 3: Job Trace ---------------------------------------------------

function JobTrace({
  session,
  jobs,
  jobIdx,
  onBack,
  onNavigate,
}: {
  session: SessionSummary;
  jobs: SessionJob[];
  jobIdx: number;
  onBack: () => void;
  onNavigate: (idx: number) => void;
}) {
  const job = jobs[jobIdx];
  if (!job) return null;

  const genMs = Math.max(1, job.durationMs - job.ttft);
  const total = job.ttft + genMs;
  const ttftPct = total > 0 ? (job.ttft / total) * 100 : 50;

  // Parse prompt messages (OpenAI format array)
  const messages = useMemo<{ role: string; content: string }[]>(() => {
    if (!job.promptMessages || !Array.isArray(job.promptMessages)) return [];
    return (job.promptMessages as { role?: string; content?: string }[])
      .filter((m) => m.role && typeof m.content === 'string')
      .map((m) => ({ role: m.role!, content: m.content! }));
  }, [job.promptMessages]);

  const hasPrompt = messages.length > 0;
  const hasResponse = !!job.responseText;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* breadcrumb + prev/next */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <Breadcrumb
          items={[
            { label: 'Sessions', onClick: () => onBack() },
            { label: session.session_id, truncate: true, onClick: onBack },
            { label: `Turn ${jobIdx + 1}` },
          ]}
        />
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
          <NavButton disabled={jobIdx === 0} onClick={() => onNavigate(jobIdx - 1)}>
            ← prev
          </NavButton>
          <NavButton disabled={jobIdx === jobs.length - 1} onClick={() => onNavigate(jobIdx + 1)}>
            next →
          </NavButton>
        </div>
      </div>

      {/* stats row */}
      <Panel pad={0}>
        <div style={{ display: 'flex', flexWrap: 'wrap' }}>
          <KpiCell label="model" value={job.model} />
          <KpiCell label="tokens in" value={fmtNum(job.tokensIn)} />
          <KpiCell label="tokens out" value={fmtNum(job.tokensOut)} />
          <KpiCell label="ttft" value={`${job.ttft.toFixed(0)}ms`} />
          <KpiCell label="duration" value={`${(job.durationMs / 1000).toFixed(2)}s`} />
          <KpiCell label="tool calls" value={String(job.tools)} />
          <KpiCell label="spend" value={`$${job.spend.toFixed(4)}`} last />
        </div>
      </Panel>

      {/* approximate span waterfall */}
      <Panel>
        <Eyebrow style={{ marginBottom: 10 }}>execution trace</Eyebrow>
        <div style={{ marginBottom: 8 }}>
          <div
            style={{
              display: 'flex',
              height: 28,
              gap: 1,
              borderRadius: 0,
              overflow: 'hidden',
            }}
          >
            <div
              title={`TTFT: ${job.ttft.toFixed(0)}ms (prefill / first token)`}
              style={{
                width: `${ttftPct}%`,
                background: CC.amber,
                opacity: 0.75,
                display: 'flex',
                alignItems: 'center',
                paddingLeft: 8,
                fontSize: 11,
                fontFamily: FONT.mono,
                color: CC.ink,
                overflow: 'hidden',
                whiteSpace: 'nowrap',
              }}
            >
              prefill {job.ttft.toFixed(0)}ms
            </div>
            <div
              title={`Generation: ${genMs.toFixed(0)}ms`}
              style={{
                flex: 1,
                background: CC.cyan,
                opacity: 0.65,
                display: 'flex',
                alignItems: 'center',
                paddingLeft: 8,
                fontSize: 11,
                fontFamily: FONT.mono,
                color: CC.ink,
                overflow: 'hidden',
                whiteSpace: 'nowrap',
              }}
            >
              generation {genMs.toFixed(0)}ms
            </div>
          </div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: 10.5,
              fontFamily: FONT.mono,
              color: CC.frostDim,
              marginTop: 4,
            }}
          >
            <span>0</span>
            <span>{(total / 1000).toFixed(2)}s total</span>
          </div>
        </div>
      </Panel>

      {/* prompt + response panels */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
        <Panel>
          <Eyebrow style={{ marginBottom: 10 }}>prompt</Eyebrow>
          {hasPrompt ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 400, overflowY: 'auto' }}>
              {messages.map((m, i) => (
                <MessageBubble key={i} role={m.role} content={m.content} />
              ))}
            </div>
          ) : (
            <NoDataNote>Enable STORE_PROMPTS_IN_SPEND_LOGS=true on LiteLLM to capture prompts.</NoDataNote>
          )}
        </Panel>

        <Panel>
          <Eyebrow style={{ marginBottom: 10 }}>response</Eyebrow>
          {hasResponse ? (
            <pre
              style={{
                fontFamily: FONT.mono,
                fontSize: 12,
                color: CC.frostSoft,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                maxHeight: 400,
                overflowY: 'auto',
                margin: 0,
              }}
            >
              {job.responseText}
            </pre>
          ) : (
            <NoDataNote>Enable STORE_PROMPTS_IN_SPEND_LOGS=true on LiteLLM to capture responses.</NoDataNote>
          )}
        </Panel>
      </div>
    </div>
  );
}

// ---- Sub-components -------------------------------------------------------

function WallRibbon({ jobs, durationMs }: { jobs: SessionJob[]; durationMs: number }) {
  const startMs = jobs[0] ? jobs[0].ts * 1000 : 0;
  const totalMs = Math.max(durationMs, 1);
  const WIDTH = 600;
  const HEIGHT = 32;
  const TICK_H = 18;

  return (
    <svg
      width="100%"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="none"
      style={{ display: 'block' }}
    >
      {/* baseline */}
      <line x1={0} y1={HEIGHT / 2} x2={WIDTH} y2={HEIGHT / 2} stroke={CC.rule} strokeWidth={1} />
      {/* job ticks */}
      {jobs.map((j, idx) => {
        const x = ((j.ts * 1000 - startMs) / totalMs) * WIDTH;
        const barW = Math.max(4, (j.durationMs / totalMs) * WIDTH);
        const hasErr = j.status === 'error';
        return (
          <g key={j.id}>
            <rect
              x={x}
              y={(HEIGHT - TICK_H) / 2}
              width={barW}
              height={TICK_H}
              fill={hasErr ? CC.rust : CC.cyan}
              opacity={0.7}
              rx={0}
            />
            <text
              x={x + barW / 2}
              y={HEIGHT / 2 + 4}
              textAnchor="middle"
              fontSize={9}
              fontFamily={FONT.mono}
              fill={CC.ink}
            >
              {idx + 1}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function KpiCell({
  label,
  value,
  accent,
  last,
}: {
  label: string;
  value: string;
  accent?: string;
  last?: boolean;
}) {
  return (
    <div
      style={{
        ...kpiBlock,
        borderRight: last ? 'none' : `1px solid ${CC.rule}`,
      }}
    >
      <div style={{ fontFamily: FONT.mono, fontSize: 10.5, color: CC.frostDim, marginBottom: 4 }}>
        {label}
      </div>
      <div
        style={{
          fontFamily: FONT.mono,
          fontSize: 20,
          fontWeight: 600,
          color: accent ?? CC.frost,
          lineHeight: 1,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {value}
      </div>
    </div>
  );
}

function Breadcrumb({
  items,
}: {
  items: { label: string; onClick?: () => void; truncate?: boolean }[];
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontFamily: FONT.mono, fontSize: 12 }}>
      {items.map((item, i) => (
        <span key={i} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {i > 0 && <span style={{ color: CC.frostDim }}>/</span>}
          {item.onClick ? (
            <button
              onClick={item.onClick}
              style={{
                background: 'none',
                border: 'none',
                color: CC.cyan,
                fontFamily: FONT.mono,
                fontSize: 12,
                cursor: 'pointer',
                padding: 0,
              }}
            >
              {item.label}
            </button>
          ) : (
            <span
              style={{
                color: CC.frost,
                maxWidth: item.truncate ? 240 : undefined,
                overflow: item.truncate ? 'hidden' : undefined,
                textOverflow: item.truncate ? 'ellipsis' : undefined,
                whiteSpace: item.truncate ? 'nowrap' : undefined,
                display: item.truncate ? 'inline-block' : undefined,
              }}
            >
              {item.label}
            </span>
          )}
        </span>
      ))}
    </div>
  );
}

function NavButton({
  children,
  onClick,
  disabled,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        background: 'transparent',
        border: `1px solid ${disabled ? CC.rule : CC.cyan}`,
        color: disabled ? CC.frostDim : CC.cyan,
        fontFamily: FONT.mono,
        fontSize: 12,
        padding: '5px 12px',
        cursor: disabled ? 'default' : 'pointer',
        borderRadius: 2,
        transition: 'opacity .12s',
        opacity: disabled ? 0.4 : 1,
      }}
    >
      {children}
    </button>
  );
}

function MessageBubble({ role, content }: { role: string; content: string }) {
  const isUser = role === 'user';
  return (
    <div
      style={{
        borderLeft: `2px solid ${isUser ? CC.cyan : CC.steel}`,
        paddingLeft: 10,
      }}
    >
      <div
        style={{
          fontFamily: FONT.mono,
          fontSize: 10,
          color: isUser ? CC.cyan : CC.frostDim,
          marginBottom: 4,
          textTransform: 'uppercase',
          letterSpacing: '0.06em',
        }}
      >
        {role}
      </div>
      <pre
        style={{
          fontFamily: FONT.mono,
          fontSize: 12,
          color: CC.frostSoft,
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          margin: 0,
        }}
      >
        {content}
      </pre>
    </div>
  );
}

function NoDataNote({ children }: { children: React.ReactNode }) {
  return (
    <p style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frostDim, margin: 0 }}>{children}</p>
  );
}
