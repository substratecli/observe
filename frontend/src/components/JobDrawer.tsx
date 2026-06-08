/* ============================================================
   Substrate Observe — Job detail drawer
   Faithful port of the prototype's JobDrawer({ job, onClose }).
   Slides in from the right; renders the request waterfall, a
   six-stat grid and the raw request block. No hardcoded colours.
   ============================================================ */
import type { MouseEvent } from 'react';
import { Eyebrow, ModelDot, Status } from './index';
import { CC, FONT } from '../lib/tokens';
import { fmtInt } from '../lib/format';
import { MODELS, type Job, type ModelDef } from '../lib/mockData';

export interface JobDrawerProps {
  job: Job;
  onClose: () => void;
}

export default function JobDrawer({ job, onClose }: JobDrawerProps) {
  const genMs: number = Math.max(1, job.duration - job.ttft);
  const total: number = job.ttft + genMs;
  const m: ModelDef | undefined = MODELS.find((x) => x.id === job.model);

  const stats: ReadonlyArray<readonly [string, string]> = [
    ['tokens in', fmtInt(job.tokensIn)],
    ['tokens out', fmtInt(job.tokensOut)],
    ['throughput', `${job.tps.toFixed(2)} t/s`],
    ['context used', `${(job.ctx * 100).toFixed(1)}%`],
    ['tool calls', String(job.tools)],
    ['consumption', `$${job.cost.toFixed(4)}`],
  ];

  return (
    <div
      className="obs-drawer-bg"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: `color-mix(in srgb, ${CC.ink} 60%, transparent)`,
        zIndex: 80,
      }}
    >
      <div
        className="obs-drawer"
        onClick={(e: MouseEvent<HTMLDivElement>) => e.stopPropagation()}
        style={{
          position: 'absolute',
          top: 0,
          right: 0,
          width: 460,
          maxWidth: '92vw',
          height: '100%',
          background: CC.ink1,
          borderLeft: `1px solid ${CC.rule}`,
          overflowY: 'auto',
        }}
      >
        <header
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '18px 24px',
            borderBottom: `1px solid ${CC.rule}`,
            position: 'sticky',
            top: 0,
            background: CC.ink1,
            zIndex: 2,
          }}
        >
          <div>
            <Eyebrow>job detail</Eyebrow>
            <div style={{ fontFamily: FONT.mono, fontSize: 16, color: CC.frost, marginTop: 6 }}>
              {job.id}
            </div>
          </div>
          <button
            onClick={onClose}
            style={{
              background: 'transparent',
              border: `1px solid ${CC.rule}`,
              color: CC.frostSoft,
              padding: '6px 12px',
              cursor: 'pointer',
              fontFamily: FONT.mono,
              fontSize: 12,
            }}
          >
            esc ✕
          </button>
        </header>

        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 22 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <ModelDot color={job.color} name={job.modelName} sub={m?.quant} />
            <Status s={job.status} />
          </div>

          {/* request waterfall */}
          <div>
            <Eyebrow color={CC.frostFaint} style={{ marginBottom: 10 }}>
              request waterfall
            </Eyebrow>
            <div style={{ display: 'flex', height: 26, border: `1px solid ${CC.rule}` }}>
              <div style={{ width: `${(job.ttft / total) * 100}%`, background: CC.amber, opacity: 0.7 }}></div>
              <div style={{ width: `${(genMs / total) * 100}%`, background: CC.cyan, opacity: 0.7 }}></div>
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                marginTop: 8,
                fontFamily: FONT.mono,
                fontSize: 10.5,
                color: CC.frostFaint,
              }}
            >
              <span style={{ color: CC.amber }}>ttft {job.ttft}ms</span>
              <span style={{ color: CC.cyan }}>generation {genMs}ms</span>
              <span>total {(total / 1000).toFixed(2)}s</span>
            </div>
          </div>

          {/* stat grid */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 1,
              background: CC.rule,
              border: `1px solid ${CC.rule}`,
            }}
          >
            {stats.map(([k, v]) => (
              <div key={k} style={{ background: CC.ink1, padding: '12px 14px' }}>
                <Eyebrow color={CC.frostFaint} style={{ fontSize: 9, marginBottom: 6 }}>
                  {k}
                </Eyebrow>
                <span style={{ fontFamily: FONT.mono, fontSize: 16, color: CC.frost }}>{v}</span>
              </div>
            ))}
          </div>

          {/* raw request */}
          <div>
            <Eyebrow color={CC.frostFaint} style={{ marginBottom: 10 }}>
              request
            </Eyebrow>
            <div
              style={{
                background: CC.ink,
                border: `1px solid ${CC.ruleSoft}`,
                borderLeft: `2px solid ${CC.cyan}`,
                padding: '12px 14px',
                fontFamily: FONT.mono,
                fontSize: 12,
                color: CC.frostSoft,
                lineHeight: 1.7,
              }}
            >
              <div>
                <span style={{ color: CC.cyan }}>POST</span> {job.endpoint}
              </div>
              <div>
                <span style={{ color: CC.frostDim }}>client</span>&nbsp;&nbsp;{job.client}
              </div>
              <div>
                <span style={{ color: CC.frostDim }}>model</span>&nbsp;&nbsp;&nbsp;{job.model}
              </div>
              <div>
                <span style={{ color: CC.frostDim }}>stream</span>&nbsp;&nbsp;true
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
