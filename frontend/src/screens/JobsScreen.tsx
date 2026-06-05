/* ============================================================
   Substrate Observe — Job history screen
   Real path: GET /api/requests (LiteLLM spend-logs backed) via useAsync.
   Falls back to the seeded mock list + a MockBadge ONLY when the backend
   errors (e.g. 503 store disabled / ApiError). A real, reachable backend
   that returns zero rows shows a clean "no requests" empty state — it does
   NOT silently swap in mock data. No hardcoded colours/fonts.
   ============================================================ */
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useApp } from '../app/AppContext';
import { Panel, Segmented, Table, ModelDot, Status } from '../components';
import JobDrawer from '../components/JobDrawer';
import MockBadge from '../components/states/MockBadge';
import DataState from '../components/states/DataState';
import { CC, FONT, MODEL_COLORS } from '../lib/tokens';
import { fmtNum } from '../lib/format';
import { api, ApiError, type RequestRow } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { recentJobs, MODELS, type Job, type JobType } from '../lib/mockData';

const td: CSSProperties = {
  padding: '10px 14px',
  borderBottom: `1px solid ${CC.ruleSoft}`,
  color: CC.frostSoft,
};

const tdMono: CSSProperties = {
  padding: '10px 14px',
  borderBottom: `1px solid ${CC.ruleSoft}`,
  color: CC.frost,
  fontFamily: FONT.mono,
  fontSize: 12,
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

/** Deterministic per-model accent colour (hash → MODEL_COLORS index). */
function colorForModel(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return MODEL_COLORS[h % MODEL_COLORS.length];
}

/** Map a spend-logs RequestRow into the Job shape the JobDrawer expects.
    Fields the drawer needs but spend-logs doesn't provide are derived from
    available values (duration from ttft + generation, ctx unknown → 0). */
function rowToJob(r: RequestRow): Job {
  const ttftMs = r.ttft;
  const duration =
    r.durationMs > 0
      ? r.durationMs
      : ttftMs + Math.round((r.tokensOut / Math.max(1, r.tps)) * 1000);
  return {
    id: r.id,
    t: r.ts * 1000,
    model: r.model,
    modelName: r.model,
    color: colorForModel(r.model),
    type: (r.type as JobType) || 'chat',
    tokensIn: r.tokensIn,
    tokensOut: r.tokensOut,
    tps: r.tps,
    ttft: ttftMs,
    duration,
    status: r.status,
    tools: r.tools,
    cost: r.spend,
    ctx: 0, // not available from LiteLLM spend-logs
    endpoint: '/v1/chat/completions',
    client: r.client,
  };
}

interface Counts {
  all: number;
  ok: number;
  error: number;
  timeout: number;
}

function countByStatus(items: { status: string }[]): Counts {
  return {
    all: items.length,
    ok: items.filter((j) => j.status === 'ok').length,
    error: items.filter((j) => j.status === 'error').length,
    timeout: items.filter((j) => j.status === 'timeout').length,
  };
}

export default function JobsScreen() {
  const { range, openJob, setOpenJob } = useApp();
  const [fStatus, setFStatus] = useState<string>('all');
  const [fModel, setFModel] = useState<string>('all');

  // Debounced search: typing updates qInput immediately, q (the query key)
  // trails by ~300ms so each keystroke doesn't trigger a refetch.
  const [qInput, setQInput] = useState<string>('');
  const [q, setQ] = useState<string>('');
  useEffect(() => {
    const id = setTimeout(() => setQ(qInput), 300);
    return () => clearTimeout(id);
  }, [qInput]);

  // Real request log. Re-fetches when range / filters / debounced query change.
  const reqs = useAsync(
    (signal) =>
      api.requests({
        range,
        status: fStatus !== 'all' ? fStatus : undefined,
        model: fModel !== 'all' ? fModel : undefined,
        q: q || undefined,
        limit: 200,
        signal,
      }),
    [range, fStatus, fModel, q],
  );

  // Distinct model names for the filter <select> (falls back to mock MODELS).
  const modelList = useAsync((signal) => api.models(signal), []);
  const modelOptions =
    modelList.status === 'success' && modelList.data && modelList.data.length > 0
      ? modelList.data
      : null;

  // Only fall back to mock when the backend explicitly reports DB unavailability
  // (503). Real server errors (500, 502, etc.) surface as visible error states
  // so backend bugs are not silently hidden behind sample data.
  const useMock = reqs.status === 'error' && reqs.error instanceof ApiError && reqs.error.status === 503;

  // Mock dataset — filtered locally so the mock view honours the filter bar.
  const mockAll = useMemo<Job[]>(() => recentJobs(46), [range]);
  const mockFiltered = useMemo<Job[]>(
    () =>
      mockAll.filter(
        (j) =>
          (fStatus === 'all' || j.status === fStatus) &&
          (fModel === 'all' || j.model === fModel) &&
          (q === '' ||
            (j.id + j.client + j.modelName + j.endpoint).toLowerCase().includes(q.toLowerCase())),
      ),
    [mockAll, fStatus, fModel, q],
  );

  const realRows: RequestRow[] = reqs.data?.requests ?? [];

  // Counts row reflects whatever dataset is currently on screen.
  const counts: Counts = useMock ? countByStatus(mockFiltered) : countByStatus(realRows);
  const shownCount = useMock ? mockFiltered.length : realRows.length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18, position: 'relative' }}>
      {/* filter bar */}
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
        <select value={fModel} onChange={(e) => setFModel(e.target.value)} style={selStyle}>
          <option value="all">all models</option>
          {modelOptions
            ? modelOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))
            : MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} {m.params}
                </option>
              ))}
        </select>
        <input
          value={qInput}
          onChange={(e) => setQInput(e.target.value)}
          placeholder="filter by id, client, endpoint…"
          style={{ ...inputStyle, flex: 1, minWidth: 200 }}
        />
        {useMock && (
          <MockBadge title="showing sample data — connect LiteLLM spend-logs to see real requests" />
        )}
        <span style={{ fontFamily: FONT.mono, fontSize: 11.5, color: CC.frostDim }}>
          {shownCount} jobs
        </span>
      </div>

      <Panel pad={0}>
        {useMock ? (
          <JobsTable jobs={mockFiltered} openJob={openJob} onOpen={setOpenJob} />
        ) : (
          <DataState
            status={reqs.status}
            data={reqs.data}
            error={reqs.error}
            onRetry={reqs.reload}
            isEmpty={(d) => d.requests.length === 0}
            emptyLabel="No requests in range"
            minHeight={240}
          >
            {(d) => (
              <JobsTable jobs={d.requests.map(rowToJob)} openJob={openJob} onOpen={setOpenJob} />
            )}
          </DataState>
        )}
      </Panel>

      {openJob && <JobDrawer job={openJob} onClose={() => setOpenJob(null)} />}
    </div>
  );
}

/* ============================================================
   Shared table renderer — same markup for real + mock Job rows.
   ============================================================ */
function JobsTable({
  jobs,
  openJob,
  onOpen,
}: {
  jobs: Job[];
  openJob: Job | null;
  onOpen: (j: Job) => void;
}) {
  return (
    <Table
      head={[
        { label: 'job id' },
        { label: 'time' },
        { label: 'client' },
        { label: 'model' },
        { label: 'type' },
        { label: 'tok in/out', align: 'right' },
        { label: 't/s', align: 'right' },
        { label: 'ttft', align: 'right' },
        { label: 'tools', align: 'right' },
        { label: 'status', align: 'right' },
      ]}
    >
      {jobs.map((j) => (
        <tr
          key={j.id}
          className="obs-tr"
          onClick={() => onOpen(j)}
          style={{
            cursor: 'pointer',
            background: openJob && openJob.id === j.id ? CC.ink2 : 'transparent',
          }}
        >
          <td style={tdMono}>{j.id}</td>
          <td style={{ ...tdMono, color: CC.frostFaint }}>
            {new Date(j.t).toLocaleTimeString('en-GB')}
          </td>
          <td style={{ ...tdMono, color: CC.cyan }}>{j.client}</td>
          <td style={td}>
            <ModelDot color={j.color} name={j.modelName} />
          </td>
          <td style={{ ...tdMono, color: CC.frostFaint }}>{j.type}</td>
          <td style={{ ...tdMono, textAlign: 'right' }}>
            {fmtNum(j.tokensIn)}/{fmtNum(j.tokensOut)}
          </td>
          <td style={{ ...tdMono, textAlign: 'right', color: CC.green }}>{j.tps}</td>
          <td style={{ ...tdMono, textAlign: 'right' }}>{j.ttft}ms</td>
          <td style={{ ...tdMono, textAlign: 'right', color: j.tools ? CC.frost : CC.frostDim }}>
            {j.tools || '—'}
          </td>
          <td style={{ ...td, textAlign: 'right' }}>
            <Status s={j.status} />
          </td>
        </tr>
      ))}
    </Table>
  );
}
