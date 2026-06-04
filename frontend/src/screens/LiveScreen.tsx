/* ============================================================
   Substrate Observe — Live stream screen
   Faithful port of the prototype's LiveScreen({ live, liveBuf, feed }).
   Throughput / TTFT / requests panels are driven by a real short-window
   poll of /api/summary (paused with the live toggle); VRAM, the incoming
   feed and loaded-models have no Prometheus source and stay mock-badged.
   ============================================================ */
import { useEffect, useState, type ReactNode } from 'react';
import { useApp } from '../app/AppContext';
import { Panel, ModelDot, LiveDot } from '../components';
import { Sparkline, ArcGauge } from '../components/charts';
import MockBadge from '../components/states/MockBadge';
import { CC, FONT } from '../lib/tokens';
import { fmtInt } from '../lib/format';
import { api, type GPULiveSnapshot } from '../lib/api';
import { MODELS, type Job } from '../lib/mockData';


/** One real sample derived from a short-window /api/summary poll. */
interface LiveSample {
  tps: number;
  ttft: number;
  requests: number;
}

const WINDOW_SEC = 15; // trailing window each poll measures (3 scrapes at 5s) — short for a live feel
const POLL_MS = 2000; // poll cadence while the stream is live (ms)
const MAX_SAMPLES = 60; // rolling buffer length for sparklines
const EMA_ALPHA = 0.4; // light smoothing — tames histogram-extrapolation blips without adding lag

export default function LiveScreen() {
  const { live, feed } = useApp();

  // Real throughput / ttft / request samples polled from the backend.
  const [samples, setSamples] = useState<LiveSample[]>([]);
  const [realErr, setRealErr] = useState(false);
  // Lightly-smoothed headline TPS — the 15s window is already an integral, so a
  // small EMA only clips single-poll extrapolation blips without visible lag.
  const [headlineTps, setHeadlineTps] = useState<number | undefined>(undefined);

  // Live GPU snapshot + history for VRAM sparkline (polled every POLL_MS).
  const [gpuSnap, setGpuSnap] = useState<GPULiveSnapshot | null>(null);
  const [gpuErr, setGpuErr] = useState(false);
  const [gpuBuf, setGpuBuf] = useState<GPULiveSnapshot[]>([]);

  useEffect(() => {
    if (!live) return; // paused — stop sampling
    let cancelled = false;
    const ctrl = new AbortController();
    const poll = async () => {
      try {
        const s = await api.summaryWindow(WINDOW_SEC, { signal: ctrl.signal });
        if (cancelled) return;
        setRealErr(false);
        setSamples((b) => [
          ...b.slice(-(MAX_SAMPLES - 1)),
          { tps: s.tps, ttft: s.ttft * 1000, requests: s.requests },
        ]);
        setHeadlineTps((prev) =>
          prev === undefined ? s.tps : EMA_ALPHA * s.tps + (1 - EMA_ALPHA) * prev,
        );
      } catch (e) {
        if (!cancelled && (e as Error).name !== 'AbortError') setRealErr(true);
      }
    };
    poll();
    const id = window.setInterval(poll, POLL_MS);
    return () => {
      cancelled = true;
      ctrl.abort();
      window.clearInterval(id);
      setHeadlineTps(undefined);
    };
  }, [live]);

  // Separate poll for live GPU snapshots — independent abort controller.
  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    const ctrl = new AbortController();
    const pollGpu = async () => {
      try {
        const snap = await api.gpuLive(ctrl.signal);
        if (cancelled) return;
        setGpuErr(false);
        setGpuSnap(snap);
        setGpuBuf((b) => [...b.slice(-(MAX_SAMPLES - 1)), snap]);
      } catch (e) {
        if (!cancelled && (e as Error).name !== 'AbortError') setGpuErr(true);
      }
    };
    pollGpu();
    const id = window.setInterval(pollGpu, POLL_MS);
    return () => {
      cancelled = true;
      ctrl.abort();
      window.clearInterval(id);
      setGpuSnap(null);
      setGpuBuf([]);
    };
  }, [live]);

  const lastReal = samples[samples.length - 1];
  const tpsSpark: number[] = samples.map((d) => d.tps);
  const ttftSpark: number[] = samples.map((d) => d.ttft);
  const reqSpark: number[] = samples.map((d) => d.requests);

  // Render a real live value honouring loading ('···') and error ('—') states —
  // these panels never show a mock number.
  const real = (v: number | undefined, render: (n: number) => ReactNode): ReactNode => {
    if (realErr) return <span style={{ color: CC.frostDim }}>—</span>;
    if (v === undefined) return <span style={{ color: CC.frostDim }}>···</span>;
    return render(v);
  };

  // VRAM sparkline from historical GPU snapshots.
  const vramSpark: number[] = gpuBuf.map((s) => s.used_gb);

  const models = MODELS.slice(0, 4);

  // Derived GPU vendor label for the badge (only when connected).
  const gpuVendor = gpuSnap?.vendor;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {!live && (
        <div
          style={{
            border: `1px solid ${CC.amber}`,
            borderLeft: `2px solid ${CC.amber}`,
            background: CC.ink1,
            padding: '12px 18px',
            fontFamily: FONT.mono,
            fontSize: 12.5,
            color: CC.frostSoft,
          }}
        >
          ⚠ stream paused — resume from the topbar to continue sampling every {POLL_MS / 1000}s.
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 18 }}>
        <Panel title="live throughput">
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
            <span
              style={{
                fontFamily: FONT.mono,
                fontSize: 40,
                fontWeight: 600,
                color: CC.green,
                letterSpacing: '-0.01em',
              }}
            >
              {real(headlineTps, (n) => n.toFixed(1))}
            </span>
            <span style={{ fontFamily: FONT.mono, fontSize: 13, color: CC.frostFaint }}>t/s</span>
          </div>
          <div style={{ marginTop: 4, fontFamily: FONT.mono, fontSize: 10, color: CC.frostDim }}>
            live · {WINDOW_SEC}s window
          </div>
          <div style={{ marginTop: 6 }}>
            <Sparkline data={tpsSpark.length > 1 ? tpsSpark : [0, 0]} height={42} color={CC.green} />
          </div>
        </Panel>
        <Panel title="latency · ttft">
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
            <span style={{ fontFamily: FONT.mono, fontSize: 40, fontWeight: 600, color: CC.frost }}>
              {real(lastReal?.ttft, (n) => Math.round(n))}
            </span>
            <span style={{ fontFamily: FONT.mono, fontSize: 13, color: CC.frostFaint }}>ms</span>
          </div>
          <div style={{ marginTop: 10 }}>
            <Sparkline data={ttftSpark.length > 1 ? ttftSpark : [0, 0]} height={42} color={CC.amber} />
          </div>
        </Panel>
        <Panel title={`requests / ${WINDOW_SEC}s`}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
            <span style={{ fontFamily: FONT.mono, fontSize: 40, fontWeight: 600, color: CC.frost }}>
              {real(lastReal?.requests, (n) => fmtInt(Math.round(n)))}
            </span>
            <span style={{ fontFamily: FONT.mono, fontSize: 13, color: CC.frostFaint }}>req</span>
          </div>
          <div style={{ marginTop: 10 }}>
            <Sparkline
              data={reqSpark.length > 1 ? reqSpark : [0, 0]}
              height={42}
              color={CC.cyan}
              fill={false}
              strokeW={1.6}
            />
          </div>
        </Panel>
        <Panel
          title="vram utilization"
          right={
            gpuErr ? (
              <MockBadge title="No GPU hardware detected" />
            ) : gpuVendor ? (
              <MockBadge title={`Live from ${gpuVendor}`} />
            ) : undefined
          }
          bodyStyle={{ display: 'flex', justifyContent: 'center', paddingTop: 6, paddingBottom: 6 }}
        >
          {gpuErr ? (
            <span style={{ color: CC.frostDim }}>—</span>
          ) : gpuSnap ? (
            <ArcGauge value={Math.round(gpuSnap.usage_pct)} size={138} sub={`${gpuSnap.total_gb} GB total`} />
          ) : (
            <span style={{ color: CC.frostDim }}>···</span>
          )}
        </Panel>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1.5fr 1fr',
          gap: 18,
          alignItems: 'start',
        }}
      >
        <Panel
          title="incoming requests"
          right={
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
              <MockBadge title="per-request feed comes from LiteLLM spend-logs, not Prometheus" />
              <LiveDot on={live} />
            </span>
          }
          pad={0}
        >
          <div style={{ maxHeight: 420, overflowY: 'auto' }}>
            <div style={{ fontFamily: FONT.mono, fontSize: 12, lineHeight: 1.5 }}>
              {feed.map((f: Job, i: number) => (
                <div
                  key={f.id}
                  className={i === 0 ? 'obs-feed obs-feed-new' : 'obs-feed'}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '62px 1fr auto',
                    gap: 12,
                    padding: '9px 18px',
                    borderBottom: `1px solid ${CC.ruleSoft}`,
                    alignItems: 'center',
                  }}
                >
                  <span style={{ color: CC.frostDim }}>
                    {new Date(f.t).toLocaleTimeString('en-GB')}
                  </span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <span style={{ width: 7, height: 7, background: f.color, flexShrink: 0 }}></span>
                    <span style={{ color: CC.cyan }}>{f.client}</span>
                    <span style={{ color: CC.frostDim }}>→</span>
                    <span
                      style={{
                        color: CC.frostSoft,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {f.modelName}
                    </span>
                  </span>
                  <span style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                    <span style={{ color: CC.frostFaint }}>{fmtInt(f.tokensOut)} tok</span>
                    <span
                      style={{
                        color:
                          f.status === 'ok'
                            ? CC.green
                            : f.status === 'timeout'
                              ? CC.amber
                              : CC.rust,
                      }}
                    >
                      {f.tps} t/s
                    </span>
                  </span>
                </div>
              ))}
              {feed.length === 0 && (
                <div style={{ padding: 24, color: CC.frostDim }}>Waiting for requests…</div>
              )}
            </div>
          </div>
        </Panel>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <Panel
            title="vram timeline"
            right={
              gpuErr ? (
                <MockBadge title="No GPU hardware detected" />
              ) : gpuVendor ? (
                <MockBadge title={`Live from ${gpuVendor}`} />
              ) : undefined
            }
          >
            {gpuErr ? (
              <span style={{ padding: '12px 0', color: CC.frostDim }}>No GPU hardware detected</span>
            ) : (
              <>
                <Sparkline data={vramSpark.length > 1 ? vramSpark : [0, 0]} height={70} color={CC.cyan} />
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    marginTop: 8,
                    fontFamily: FONT.mono,
                    fontSize: 10.5,
                    color: CC.frostDim,
                  }}
                >
                  <span>−{gpuBuf.length}s</span>
                  {gpuSnap && (
                    <span>{gpuSnap.used_gb.toFixed(1)} GB now</span>
                  )}
                </div>
              </>
            )}
          </Panel>
          <Panel
            title="loaded models"
            right={<MockBadge title="resident/evicted model state needs the LM Studio API" />}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {models.map((m, i) => (
                <div
                  key={m.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <ModelDot color={m.color} name={m.name} sub={m.params} />
                  <span
                    style={{
                      fontFamily: FONT.mono,
                      fontSize: 11,
                      color: i < 3 ? CC.green : CC.frostDim,
                    }}
                  >
                    {i < 3 ? '● resident' : '· evicted'}
                  </span>
                </div>
              ))}
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}
