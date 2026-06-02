/* ============================================================
   Substrate Observe — Live stream screen
   Faithful port of the prototype's LiveScreen({ live, liveBuf, feed }).
   Props come from useApp(); no hardcoded colours/fonts.
   ============================================================ */
import { useApp } from '../app/AppContext';
import { Panel, ModelDot, LiveDot } from '../components';
import { Sparkline, ArcGauge } from '../components/charts';
import { CC, FONT } from '../lib/tokens';
import { fmtInt } from '../lib/format';
import { MODELS, type LivePoint, type Job } from '../lib/mockData';

type LiveLast = Pick<LivePoint, 'tps' | 'vram' | 'ttft'>;

export default function LiveScreen() {
  const { live, liveBuf, feed } = useApp();

  const last: LiveLast = liveBuf[liveBuf.length - 1] ?? { tps: 44, vram: 64, ttft: 240 };
  const tpsSpark: number[] = liveBuf.map((d) => d.tps);
  const vramSpark: number[] = liveBuf.map((d) => d.vram);
  const ttftSpark: number[] = liveBuf.map((d) => d.ttft);
  const reqSpark: number[] = liveBuf.map((d) => d.requests);
  const reqRate: number = liveBuf.slice(-10).reduce((a, d) => a + d.requests, 0);
  const models = MODELS.slice(0, 4);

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
          ⚠ stream paused — resume from the topbar to continue sampling at 1 Hz.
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
              {last.tps.toFixed(1)}
            </span>
            <span style={{ fontFamily: FONT.mono, fontSize: 13, color: CC.frostFaint }}>t/s</span>
          </div>
          <div style={{ marginTop: 10 }}>
            <Sparkline data={tpsSpark.length > 1 ? tpsSpark : [0, 0]} height={42} color={CC.green} />
          </div>
        </Panel>
        <Panel title="latency · ttft">
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
            <span style={{ fontFamily: FONT.mono, fontSize: 40, fontWeight: 600, color: CC.frost }}>
              {Math.round(last.ttft)}
            </span>
            <span style={{ fontFamily: FONT.mono, fontSize: 13, color: CC.frostFaint }}>ms</span>
          </div>
          <div style={{ marginTop: 10 }}>
            <Sparkline data={ttftSpark.length > 1 ? ttftSpark : [0, 0]} height={42} color={CC.amber} />
          </div>
        </Panel>
        <Panel title="requests / 10s">
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
            <span style={{ fontFamily: FONT.mono, fontSize: 40, fontWeight: 600, color: CC.frost }}>
              {reqRate}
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
          bodyStyle={{ display: 'flex', justifyContent: 'center', paddingTop: 6, paddingBottom: 6 }}
        >
          <ArcGauge value={last.vram} size={138} sub="48 GB total" />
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
        <Panel title="incoming requests" right={<LiveDot on={live} />} pad={0}>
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
          <Panel title="vram timeline">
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
              <span>−{liveBuf.length}s</span>
              <span>{last.vram.toFixed(1)}% now</span>
            </div>
          </Panel>
          <Panel title="loaded models">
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
