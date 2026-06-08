/* ============================================================
   Substrate Observe — Settings screen with 6 sub-tabs.
   Loads dashboard config from PostgreSQL on mount, persists changes via PUT.
   Gracefully handles 503 (DB not ready) with a visible message.
   No hardcoded colours -- CC tokens only.
   ============================================================ */
import { useState, useEffect, useCallback } from 'react';
import type { CSSProperties } from 'react';
import { Panel } from '../components';
import { CC, FONT } from '../lib/tokens';
import { api, ApiError } from '../lib/api';

// ---- Tab components ------------------------------------------------------

import ConnectionTab from './settings/ConnectionTab';
import HardwareTab from './settings/HardwareTab';
import EnergyTab from './settings/EnergyTab';
import CostCurrencyTab from './settings/CostCurrencyTab';
import ModelPricingTab from './settings/ModelPricingTab';
import EstimationTab from './settings/EstimationTab';

// ---- Tab metadata --------------------------------------------------------

const TABS = [
  { key: 'Connection', shortLabel: 'Connection' },
  { key: 'Hardware', shortLabel: 'Hardware' },
  { key: 'Energy', shortLabel: 'Energy' },
  { key: 'Costs & Currency', shortLabel: 'Currency' },
  { key: 'Model Pricing', shortLabel: 'Pricing' },
  { key: 'Estimation', shortLabel: 'Estimate' },
] as const;

// ---- Default config keys for all tabs ------------------------------------

const DEFAULTS: Record<string, string> = {
  // Connection
  'connection.prometheus_url': 'http://localhost:9090',
  'connection.litellm_endpoint': '',
  'connection.retention_hours': '72',
  'connection.retry_count': '1',
  // Hardware — stored as a single JSON blob under key "hardware"
  'hardware': '',
  'hardware.capital': '',
  // Energy
  'energy.tariffPerKwh': '0.28',
  'energy.idleWatts': '0',
  'energy.includeIdleBaseline': 'false',
  // Currency
  'currency.display': 'USD',
  'currency.fxSource': 'frankfurter',
  'currency.refreshHours': '24',
  'currency.fxManualRate': '',
  // Pricing
  'pricing.source': 'litellm',
  'modelPricing.overrides': '{}',
  // Estimation
  'estimation.powerMethod': 'mergedIntervals',
  'estimation.energyPerTokenWh': '0',
  'estimation.carbon.enabled': 'true',
  'estimation.carbon.gridIntensity': '420',
  'estimation.carbon.source': 'manual',
};

// ---- Tab content renderer ------------------------------------------------

function renderTabContent(activeTab: number, draft: Record<string, string>, onChange: (key: string, value: string) => void) {
  switch (activeTab) {
    case 0:
      return <ConnectionTab values={{ prometheus_url: draft['connection.prometheus_url'], litellm_endpoint: draft['connection.litellm_endpoint'], retention_hours: draft['connection.retention_hours'], retry_count: draft['connection.retry_count'] }} onChange={onChange} />;
    case 1:
      return <HardwareTab values={{ hardware: draft['hardware'] ?? '', capital: draft['hardware.capital'] ?? '' }} onChange={onChange} />;
    case 2:
      return <EnergyTab values={{ tariffPerKwh: draft['energy.tariffPerKwh'] ?? '0.28', idleWatts: draft['energy.idleWatts'] ?? '0', includeIdleBaseline: draft['energy.includeIdleBaseline'] ?? 'false' }} onChange={onChange} />;
    case 3:
      return <CostCurrencyTab values={{ display: draft['currency.display'] ?? 'USD', fxSource: draft['currency.fxSource'] ?? 'frankfurter', refreshHours: draft['currency.refreshHours'] ?? '24', fxManualRate: draft['currency.fxManualRate'] ?? '' }} onChange={onChange} />;
    case 4:
      return <ModelPricingTab values={{ source: draft['pricing.source'] ?? 'litellm', overrides: draft['modelPricing.overrides'] ?? '{}' }} onChange={onChange} />;
    case 5:
      return <EstimationTab values={{ powerMethod: draft['estimation.powerMethod'] ?? 'mergedIntervals', energyPerTokenWh: draft['estimation.energyPerTokenWh'] ?? '0', carbonEnabled: draft['estimation.carbon.enabled'] ?? 'true', carbonGridIntensity: draft['estimation.carbon.gridIntensity'] ?? '420', carbonSource: draft['estimation.carbon.source'] ?? 'manual' }} onChange={onChange} />;
    default:
      return null;
  }
}

// ---- Types ---------------------------------------------------------------

interface DbStatus {
  ready: boolean;
  loading: boolean;
  error: string | null;
}

// ---- Helpers -------------------------------------------------------------

function SectionHead({ num, title, right }: { num: string; title: string; right?: React.ReactNode }) {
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
  if (!status.error) return null; // no error message → nothing to display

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

// ---- Tab button style ----------------------------------------------------

const tabButtonStyle = (active: boolean): CSSProperties => ({
  background: active ? CC.cyan : 'transparent',
  color: active ? CC.ink : CC.frostSoft,
  border: active ? `2px solid ${CC.cyan}` : `1px solid transparent`,
  borderRadius: 'var(--radius-sm)',
  padding: '8px 16px',
  fontFamily: FONT.ui,
  fontSize: 13.5,
  fontWeight: active ? 600 : 400,
  cursor: 'pointer',
  transition: 'all 0.15s ease',
  whiteSpace: 'nowrap',
});

// ---- Main Screen ---------------------------------------------------------

export default function SettingsScreen() {
  const [config, setConfig] = useState<Record<string, string>>({ ...DEFAULTS });
  const [draft, setDraft] = useState<Record<string, string>>({ ...DEFAULTS });
  const [dbStatus, setDbStatus] = useState<DbStatus>({ ready: false, loading: true, error: null });
  const [saving, setSaving] = useState(false);
  const [activeTab, setActiveTab] = useState(0);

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

  const handleChange = useCallback((key: string, value: string) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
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

  const handleRevert = useCallback(() => {
    setDraft({ ...config });
    setActiveTab(0); // return to first tab on revert
  }, [config]);

  // Collect all keys currently stored so the snapshot panel shows everything.
  const configKeys = Object.keys(config).sort();

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* Database availability banner */}
      <DbStatusBanner status={dbStatus} />

      {/* ---- Section 01: Settings tabs ---------------------------------- */}
      <SectionHead
        num="01"
        title="Settings"
        right={
          dbStatus.ready ? (
            <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.green }}>database connected</span>
          ) : dbStatus.loading ? (
            <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>connecting...</span>
          ) : null
        }
      />

      {/* Tab rail with horizontal scroll on narrow screens */}
      <div
        style={{
          display: 'flex',
          gap: 8,
          overflowX: 'auto',
          overflowY: 'hidden',
          paddingBottom: 4,
          // Ensure the scrollbar is styled consistently
          scrollbarWidth: 'thin',
          scrollbarColor: `${CC.rule} transparent`,
        }}
      >
        {TABS.map((tab, i) => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(i)}
            style={tabButtonStyle(activeTab === i)}
            title={tab.key}
            aria-label={`Settings tab: ${tab.key}`}
          >
            {tab.shortLabel}
          </button>
        ))}
      </div>

      {/* Tab content in Panel */}
      <Panel title={TABS[activeTab].key}>
        {renderTabContent(activeTab, draft, handleChange)}
      </Panel>

      {/* Save / Revert actions */}
      <div
        style={{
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

      {/* Config snapshot panel */}
      <Panel title="current config">
        <ConfigSnapshot keys={configKeys} config={config} />
      </Panel>
    </div>
  );
}

// ---- Sub-components --------------------------------------------------------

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
