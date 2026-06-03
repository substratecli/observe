/* ============================================================
   Substrate Observe  Settings screen wired to /api/config endpoints.
   Loads dashboard config from PostgreSQL on mount, persists changes via PUT.
   Gracefully handles 503 (DB not ready) with a visible message.
   No hardcoded colours -- CC tokens only.
   ============================================================ */
import { useState, useEffect, useCallback } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Panel } from '../components';
import { CC, FONT } from '../lib/tokens';
import { api, ApiError } from '../lib/api';

// ---- Types ---------------------------------------------------------------

interface DbStatus {
  ready: boolean;      // true when config loaded successfully
  loading: boolean;    // initial fetch in progress
  error: string | null; // 503 or other errors surfaced to the user
}

// Default values shown before any real config is loaded.
const DEFAULTS: Record<string, string> = {
  prometheus_url: 'http://localhost:9090',
  litellm_endpoint: '',
  retention_hours: '72',
};

type FieldDef = {
  key: string;
  label: string;
  placeholder?: string;
  helpText?: string;
  type?: 'text' | 'select';
  options?: string[]; // for select fields
};

// ---- Helpers -------------------------------------------------------------

const inputStyle: CSSProperties = {
  background: CC.ink2,
  color: CC.frost,
  border: `1px solid ${CC.rule}`,
  borderRadius: 'var(--radius-sm)',
  padding: '8px 11px',
  fontFamily: FONT.mono,
  fontSize: 13,
  width: '100%',
  boxSizing: 'border-box',
};

const selStyle: CSSProperties = {
  ...inputStyle,
  cursor: 'pointer',
  minWidth: 180,
};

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
        {'\u00A7'} {num}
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

// ---- Status banner -------------------------------------------------------

function DbStatusBanner({ status }: { status: DbStatus }) {
  if (status.loading) return null;
  if (!status.ready && !status.error) return null;

  const isWarning = !status.ready && status.error?.includes('503');

  return (
    <div
      style={{
        background: isWarning ? `${CC.amber}22` : CC.rust + '22',
        border: `1px solid ${isWarning ? CC.amber : CC.rust}`,
        borderRadius: 'var(--radius-sm)',
        padding: '10px 14px',
        fontFamily: FONT.mono,
        fontSize: 12.5,
        color: isWarning ? CC.amber : CC.rust,
        lineHeight: 1.6,
      }}
    >
      {isWarning
        ? '\u26A0 Database not available -- config persistence disabled. Prometheus and LiteLLM endpoints will only apply after database is running.'
        : `Config error: ${status.error}`}
    </div>
  );
}

// ---- Main Screen ---------------------------------------------------------

export default function SettingsScreen() {
  const [config, setConfig] = useState<Record<string, string>>({ ...DEFAULTS });
  const [draft, setDraft] = useState<Record<string, string>>({ ...DEFAULTS });
  const [dbStatus, setDbStatus] = useState<DbStatus>({ ready: false, loading: true, error: null });
  const [saving, setSaving] = useState(false);

  // Load config from PostgreSQL on mount.
  useEffect(() => {
    let cancelled = false;
    setDbStatus({ ready: false, loading: true, error: null });

    api.getConfig().then(
      (cfg) => {
        if (cancelled) return;
        const merged = { ...DEFAULTS, ...cfg };
        setConfig(merged);
        setDraft(merged);
        setDbStatus({ ready: true, loading: false, error: null });
      },
      (err) => {
        if (cancelled) return;
        // 503 = DB not ready -- show warning but keep defaults visible.
        const isUnavailable = err instanceof ApiError && err.status === 503;
        setConfig({ ...DEFAULTS });
        setDraft({ ...DEFAULTS });
        setDbStatus({
          ready: !isUnavailable,
          loading: false,
          error: isUnavailable ? null : ((err as Error).message ?? null),
        });
      },
    );

    return () => { cancelled = true; };
  }, []);

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      const fullConfig = await api.setConfig(draft);
      setConfig(fullConfig);
      setDbStatus({ ready: true, loading: false, error: null });
    } catch (err) {
      if (err instanceof ApiError && err.status === 503) {
        setDbStatus((s) => ({ ...s, ready: false, error: 'Database unavailable -- changes will not persist until the database is running.' }));
      } else {
        setDbStatus((s) => ({ ...s, error: (err as Error).message ?? 'Failed to save config' }));
      }
    } finally {
      setSaving(false);
    }
  }, [draft]);

  const handleRevert = () => {
    setDraft({ ...config });
  };

  // Define the visible configuration fields.
  const fields: FieldDef[] = [
    {
      key: 'prometheus_url',
      label: 'Prometheus URL',
      placeholder: 'http://localhost:9090',
      helpText: 'URL of the Prometheus instance scraping LiteLLM proxy metrics.',
    },
    {
      key: 'litellm_endpoint',
      label: 'LiteLLM Proxy Endpoint',
      placeholder: 'http://localhost:4000',
      helpText: 'Base URL of the LiteLLM proxy (used for model discovery and onboarding).',
    },
    {
      key: 'retention_hours',
      label: 'Data Retention (hours)',
      type: 'select' as const,
      options: ['24', '48', '72', '168', '720'],
      helpText: 'Number of hours of metric data to retain in Prometheus.',
    },
  ];

  // Collect all keys currently stored so the snapshot panel shows everything.
  const configKeys = Object.keys(config).sort();

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* Database availability banner */}
      <DbStatusBanner status={dbStatus} />

      {/* ---- Section 01: Connection settings ---------------------------- */}
      <SectionHead
        num="01"
        title="Connection settings"
        right={
          dbStatus.ready ? (
            <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.green }}>database connected</span>
          ) : dbStatus.loading ? (
            <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>connecting...</span>
          ) : null
        }
      />
      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 18 }}>
        <Panel title="endpoints &amp; retention">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            {fields.map((f) => (
              <FieldRow key={f.key} field={f} value={draft[f.key] ?? ''} onChange={(v) => setDraft({ ...draft, [f.key]: v })} />
            ))}

            {/* Save / Revert actions */}
            <div
              style={{
                marginTop: 8,
                paddingTop: 18,
                borderTop: `1px solid ${CC.rule}`,
                display: 'flex',
                gap: 12,
              }}
            >
              <button
                onClick={handleSave}
                disabled={saving || !dbStatus.ready}
                style={{
                  background: saving ? CC.frostDim : CC.cyan,
                  color: CC.ink,
                  border: 'none',
                  borderRadius: 'var(--radius-sm)',
                  padding: '9px 18px',
                  fontFamily: FONT.ui,
                  fontSize: 14,
                  fontWeight: 600,
                  cursor: saving || !dbStatus.ready ? 'not-allowed' : 'pointer',
                  opacity: (saving || !dbStatus.ready) ? 0.55 : 1,
                }}
              >
                {saving ? 'Saving...' : 'Apply changes'}
              </button>
              <button
                onClick={handleRevert}
                disabled={saving}
                style={{
                  background: 'transparent',
                  color: CC.frostSoft,
                  border: `1px solid ${CC.rule}`,
                  borderRadius: 'var(--radius-sm)',
                  padding: '9px 18px',
                  fontFamily: FONT.ui,
                  fontSize: 14,
                  fontWeight: 600,
                  cursor: saving ? 'not-allowed' : 'pointer',
                  opacity: saving ? 0.55 : 1,
                }}
              >
                Revert
              </button>
            </div>
          </div>
        </Panel>

        {/* ---- Config snapshot panel ----------------------------------- */}
        <Panel title="current config">
          <ConfigSnapshot keys={configKeys} config={config} />
        </Panel>
      </div>
    </div>
  );
}

// ---- Sub-components --------------------------------------------------------

function FieldRow({ field, value, onChange }: { field: FieldDef; value: string; onChange: (v: string) => void }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
      <label style={{ fontFamily: FONT.ui, fontSize: 13.5, color: CC.frostSoft }}>{field.label}</label>
      {field.type === 'select' && field.options ? (
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          style={selStyle}
        >
          {field.options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      ) : (
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={field.placeholder ?? ''}
          style={inputStyle}
        />
      )}
      {field.helpText && (
        <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>{field.helpText}</span>
      )}
    </div>
  );
}

function ConfigSnapshot({ keys, config }: { keys: string[]; config: Record<string, string> }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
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
        <div style={{ color: CC.frostDim }}># dashboard config</div>
        {keys.map((k) => (
          <div key={k}>
            <span style={{ color: CC.cyanBright }}>{k}</span> ={' '}
            <span style={{ color: CC.amber }}>"{config[k] ?? ''}"</span>
          </div>
        ))}
      </div>
      <div style={{ fontFamily: FONT.mono, fontSize: 11.5, color: CC.frostDim, lineHeight: 1.6 }}>
        Changes are persisted to PostgreSQL and apply on next metric query cycle.
      </div>
    </div>
  );
}
