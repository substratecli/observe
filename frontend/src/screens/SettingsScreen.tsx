/* ============================================================
   Substrate Observe — Config & changes screen
   Faithful port of the prototype's SettingsScreen().
   Takes no props; runtime config form is local state.
   No hardcoded colours/fonts — tokens only.
   ============================================================ */
import { useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Panel } from '../components';
import { CC, FONT } from '../lib/tokens';
import { MODELS, CHANGES, type Change } from '../lib/mockData';

interface Cfg {
  default_model: string;
  context_length: string;
  max_concurrent: string;
  gpu_layers: string;
  flash_attention: string;
  quantization: string;
}

type CfgKey = keyof Cfg;

interface Field {
  k: CfgKey;
  label: string;
  opts: string[];
}

const selStyle: CSSProperties = {
  background: CC.ink2,
  color: CC.frost,
  border: `1px solid ${CC.rule}`,
  borderRadius: 'var(--radius-sm)',
  padding: '8px 11px',
  fontFamily: FONT.mono,
  fontSize: 12.5,
  cursor: 'pointer',
};

/* ---- local section head (prototype § marker) ---- */
function SectionHead({ num, title, right }: { num: string; title: string; right?: ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16, margin: '4px 0 2px' }}>
      <span
        style={{
          fontFamily: FONT.mono,
          fontSize: 12,
          color: CC.cyan,
          letterSpacing: '0.1em',
          fontWeight: 600,
        }}
      >
        § {num}
      </span>
      <h2
        style={{
          fontFamily: FONT.display,
          fontSize: 18,
          fontWeight: 600,
          letterSpacing: '-0.02em',
          color: CC.frost,
          margin: 0,
        }}
      >
        {title}
      </h2>
      <div style={{ flex: 1, height: 1, background: CC.rule }}></div>
      {right}
    </div>
  );
}

const kindColor: Record<string, string> = {
  config: CC.cyan,
  model: CC.amber,
  deploy: CC.green,
};

function ago(t: number): string {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 60) return m + 'm ago';
  const h = Math.round(m / 60);
  if (h < 24) return h + 'h ago';
  return Math.round(h / 24) + 'd ago';
}

export default function SettingsScreen() {
  const [cfg, setCfg] = useState<Cfg>({
    default_model: 'qwen25-coder-32b',
    context_length: '32768',
    max_concurrent: '4',
    gpu_layers: 'all',
    flash_attention: 'on',
    quantization: 'Q5_K_M',
  });

  const fields: Field[] = [
    { k: 'default_model', label: 'default model', opts: MODELS.map((m) => m.id) },
    { k: 'context_length', label: 'context length', opts: ['8192', '16384', '32768', '65536', '131072'] },
    { k: 'max_concurrent', label: 'max concurrent requests', opts: ['1', '2', '4', '8'] },
    { k: 'gpu_layers', label: 'gpu layers offloaded', opts: ['0', '16', '33', 'all'] },
    { k: 'flash_attention', label: 'flash attention', opts: ['on', 'off'] },
    { k: 'quantization', label: 'default quantization', opts: ['Q4_K_M', 'Q5_K_M', 'Q6_K', 'Q8_0'] },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      <SectionHead
        num="01"
        title="Runtime configuration"
        right={
          <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>
            llama.cpp · v0.4.2
          </span>
        }
      />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 18 }}>
        <Panel title="active parameters">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {fields.map((f) => (
              <div
                key={f.k}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 14,
                }}
              >
                <label style={{ fontFamily: FONT.ui, fontSize: 13.5, color: CC.frostSoft }}>
                  {f.label}
                </label>
                <select
                  value={cfg[f.k]}
                  onChange={(e) => setCfg({ ...cfg, [f.k]: e.target.value })}
                  style={{ ...selStyle, minWidth: 150 }}
                >
                  {f.opts.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
          <div
            style={{
              marginTop: 20,
              paddingTop: 18,
              borderTop: `1px solid ${CC.rule}`,
              display: 'flex',
              gap: 12,
            }}
          >
            <button
              style={{
                background: CC.cyan,
                color: CC.ink,
                border: 'none',
                borderRadius: 'var(--radius-sm)',
                padding: '9px 18px',
                fontFamily: FONT.ui,
                fontSize: 14,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Apply &amp; reload
            </button>
            <button
              style={{
                background: 'transparent',
                color: CC.frostSoft,
                border: `1px solid ${CC.rule}`,
                borderRadius: 'var(--radius-sm)',
                padding: '9px 18px',
                fontFamily: FONT.ui,
                fontSize: 14,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Revert
            </button>
          </div>
        </Panel>
        <Panel title="config snapshot">
          <div
            style={{
              background: CC.ink,
              border: `1px solid ${CC.ruleSoft}`,
              borderLeft: `2px solid ${CC.cyan}`,
              padding: '14px 16px',
              fontFamily: FONT.mono,
              fontSize: 12.5,
              lineHeight: 1.85,
              color: CC.frostSoft,
            }}
          >
            <div style={{ color: CC.frostDim }}># substrate.observe.toml</div>
            {(Object.entries(cfg) as [CfgKey, string][]).map(([k, v]) => (
              <div key={k}>
                <span style={{ color: CC.cyanBright }}>{k}</span> ={' '}
                <span style={{ color: CC.amber }}>"{v}"</span>
              </div>
            ))}
          </div>
          <div
            style={{
              marginTop: 16,
              fontFamily: FONT.mono,
              fontSize: 11.5,
              color: CC.frostDim,
              lineHeight: 1.6,
            }}
          >
            Changes are versioned and projected to every connected runtime on apply. Drift between
            authored and live config is flagged in the change log.
          </div>
        </Panel>
      </div>

      <SectionHead num="02" title="Change history" />
      <Panel pad={0}>
        <div>
          {CHANGES.map((c: Change, i: number) => (
            <div
              key={i}
              style={{
                display: 'grid',
                gridTemplateColumns: '12px 1fr auto',
                gap: 16,
                padding: '16px 24px',
                borderBottom: i < CHANGES.length - 1 ? `1px solid ${CC.ruleSoft}` : 'none',
                alignItems: 'start',
              }}
            >
              <span
                style={{
                  width: 9,
                  height: 9,
                  background: kindColor[c.kind] || CC.frostFaint,
                  marginTop: 5,
                }}
              ></span>
              <div>
                <div style={{ fontFamily: FONT.mono, fontSize: 13, color: CC.frost }}>
                  <span style={{ color: CC.frostSoft }}>{c.field}</span>
                  {c.model && <span style={{ color: CC.frostDim }}> · {c.model}</span>}
                </div>
                <div
                  style={{
                    fontFamily: FONT.mono,
                    fontSize: 12,
                    color: CC.frostFaint,
                    marginTop: 5,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                  }}
                >
                  <span style={{ color: CC.rust }}>{c.from}</span>
                  <span style={{ color: CC.frostDim }}>→</span>
                  <span style={{ color: CC.green }}>{c.to}</span>
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frostSoft }}>
                  {c.who}
                </div>
                <div
                  style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim, marginTop: 4 }}
                >
                  {ago(c.t)}
                </div>
              </div>
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
}
