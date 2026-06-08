/* ============================================================
   Substrate Observe — onboarding / setup banner.
   Surfaces upstream health and walks a first-time user through wiring the
   pipeline:  LM Studio (model host)  →  LiteLLM proxy (/metrics)  →
   Prometheus (scrape)  →  Substrate Observe.  Hidden once metrics flow.
   Full walkthrough lives in docs/setup.md.
   ============================================================ */
import { useState, type ReactNode } from 'react';
import { CC, FONT } from '../lib/tokens';
import { useConnections } from '../app/ConnectionContext';

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li style={{ display: 'flex', gap: 10, alignItems: 'baseline' }}>
      <span
        style={{
          fontFamily: FONT.mono,
          fontSize: 11,
          color: CC.cyan,
          fontWeight: 600,
          minWidth: 16,
        }}
      >
        {String(n).padStart(2, '0')}
      </span>
      <span style={{ fontFamily: FONT.ui, fontSize: 12.5, color: CC.frostSoft, lineHeight: 1.55 }}>
        {children}
      </span>
    </li>
  );
}

function Code({ children }: { children: ReactNode }) {
  return (
    <code
      style={{
        fontFamily: FONT.mono,
        fontSize: 11.5,
        color: CC.frost,
        background: CC.ink2,
        border: `1px solid ${CC.rule}`,
        borderRadius: 'var(--radius-sm)',
        padding: '1px 5px',
      }}
    >
      {children}
    </code>
  );
}

export default function Onboarding() {
  const { conn, health, loading, refresh } = useConnections();
  const [open, setOpen] = useState(true);

  // Healthy or still doing the first probe → render nothing.
  if (loading || health === 'ok') return null;

  const down = health === 'prometheus-down';
  const accent = down ? CC.rust : CC.amber;
  const headline = down
    ? 'Prometheus is unreachable'
    : 'No LiteLLM metrics yet — connect your proxy';
  const summary = down
    ? 'The dashboard cannot query metrics until Prometheus is reachable.'
    : 'Prometheus is up but has not scraped any litellm_* series. Wire LiteLLM to LM Studio and let Prometheus scrape it.';

  return (
    <div
      style={{
        border: `1px solid ${accent}`,
        borderLeft: `3px solid ${accent}`,
        background: CC.ink1,
        padding: '14px 18px',
        marginBottom: 22,
        display: 'flex',
        flexDirection: 'column',
        gap: open ? 14 : 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <span
          style={{
            width: 7,
            height: 7,
            borderRadius: '50%',
            background: accent,
            boxShadow: `0 0 8px ${accent}`,
            flexShrink: 0,
          }}
        />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              fontFamily: FONT.display,
              fontSize: 14,
              fontWeight: 600,
              color: CC.frost,
            }}
          >
            {headline}
          </div>
          <div style={{ fontFamily: FONT.ui, fontSize: 12, color: CC.frostFaint, marginTop: 2 }}>
            {summary}
          </div>
        </div>
        <button onClick={refresh} style={btn(CC.cyan)}>
          re-check
        </button>
        <button onClick={() => setOpen((o) => !o)} style={btn(CC.frostFaint)}>
          {open ? 'hide' : 'setup'}
        </button>
      </div>

      {open && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {down ? (
              <>
                <Step n={1}>
                  Confirm the Prometheus container is running: <Code>docker compose ps</Code>.
                </Step>
                <Step n={2}>
                  Check the backend's <Code>PROMETHEUS_URL</Code> points at it (default{' '}
                  <Code>http://prometheus:9090</Code>).
                </Step>
                <Step n={3}>
                  Bring the stack up with a rebuild: <Code>docker compose up --build</Code>, then{' '}
                  <strong style={{ color: CC.frostSoft }}>re-check</strong>.
                </Step>
              </>
            ) : (
              <>
                <Step n={1}>
                  In your LiteLLM <Code>config.yaml</Code>, enable the Prometheus callback:{' '}
                  <Code>litellm_settings.success_callback: ["prometheus"]</Code> (and{' '}
                  <Code>failure_callback</Code>). LiteLLM then exposes <Code>/metrics</Code> on port 4000.
                </Step>
                <Step n={2}>
                  Register LM Studio as an OpenAI-compatible model so traffic flows through the proxy —
                  point the deployment's <Code>api_base</Code> at LM Studio's server, e.g.{' '}
                  <Code>http://host.docker.internal:1234/v1</Code>.
                </Step>
                <Step n={3}>
                  Make Prometheus scrape LiteLLM: set the target in <Code>prometheus/prometheus.yml</Code>{' '}
                  (default <Code>host.docker.internal:4000</Code>, path <Code>/metrics</Code>).
                </Step>
                <Step n={4}>
                  Send one request through the proxy (any agent / <Code>curl</Code>), wait for a scrape
                  interval, then <strong style={{ color: CC.frostSoft }}>re-check</strong>.
                </Step>
              </>
            )}
          </ol>
          <div style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>
            Full walkthrough: <Code>docs/setup.md</Code>
            {conn?.prometheus.error ? ` · prometheus: ${conn.prometheus.error}` : ''}
          </div>
        </div>
      )}
    </div>
  );
}

function btn(color: string) {
  return {
    background: 'transparent',
    border: `1px solid ${CC.rule}`,
    borderRadius: 'var(--radius-sm)',
    color,
    fontFamily: FONT.mono,
    fontSize: 11,
    padding: '4px 10px',
    cursor: 'pointer',
    whiteSpace: 'nowrap' as const,
    flexShrink: 0,
  };
}
