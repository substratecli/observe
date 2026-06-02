/* ============================================================
   Substrate Observe — Job history screen
   Faithful port of the prototype's JobsScreen({ range, openJob,
   onOpenJob }). State comes from useApp(); the drawer is driven by
   openJob / setOpenJob. No hardcoded colours/fonts.
   ============================================================ */
import { useMemo, useState, type CSSProperties } from 'react';
import { useApp } from '../app/AppContext';
import { Panel, Segmented, Table, ModelDot, Status } from '../components';
import JobDrawer from '../components/JobDrawer';
import { CC, FONT } from '../lib/tokens';
import { fmtNum } from '../lib/format';
import { recentJobs, MODELS, type Job } from '../lib/mockData';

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

export default function JobsScreen() {
  const { range, openJob, setOpenJob } = useApp();
  const all = useMemo<Job[]>(() => recentJobs(46), [range]);
  const [fStatus, setFStatus] = useState<string>('all');
  const [fModel, setFModel] = useState<string>('all');
  const [q, setQ] = useState<string>('');

  const filtered: Job[] = all.filter(
    (j) =>
      (fStatus === 'all' || j.status === fStatus) &&
      (fModel === 'all' || j.model === fModel) &&
      (q === '' ||
        (j.id + j.client + j.modelName + j.endpoint).toLowerCase().includes(q.toLowerCase())),
  );

  const counts = {
    all: all.length,
    ok: all.filter((j) => j.status === 'ok').length,
    error: all.filter((j) => j.status === 'error').length,
    timeout: all.filter((j) => j.status === 'timeout').length,
  };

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
          {MODELS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} {m.params}
            </option>
          ))}
        </select>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="filter by id, client, endpoint…"
          style={{ ...inputStyle, flex: 1, minWidth: 200 }}
        />
        <span style={{ fontFamily: FONT.mono, fontSize: 11.5, color: CC.frostDim }}>
          {filtered.length} of {all.length} jobs
        </span>
      </div>

      <Panel pad={0}>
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
          {filtered.map((j) => (
            <tr
              key={j.id}
              className="obs-tr"
              onClick={() => setOpenJob(j)}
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
      </Panel>

      {openJob && <JobDrawer job={openJob} onClose={() => setOpenJob(null)} />}
    </div>
  );
}
