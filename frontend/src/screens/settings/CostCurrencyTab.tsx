/* ============================================================
   Substrate Observe — Costs & Currency tab.
   Display currency selector, FX source, refresh interval,
   manual FX override, last-fetched staleness indicator.
   ============================================================ */
import { useState, useEffect } from 'react';
import { CC, FONT } from '../../lib/tokens';
import { api } from '../../lib/api';
import { Field, inputStyle, selStyle } from './shared';

// ---- Public types ---------------------------------------------------------

export interface CostCurrencyValues {
  display: string;
  fxSource: string;
  refreshHours: string;
  fxManualRate: string;
}

const DEFAULTS: CostCurrencyValues = {
  display: 'USD',
  fxSource: 'frankfurter',
  refreshHours: '24',
  fxManualRate: '',
};

const CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'INR', 'KRW', 'BRL'];

// ---- Staleness helper ------------------------------------------------------

function isStale(isoTs: string, thresholdHours = 48): boolean {
  try {
    const ms = Date.now() - new Date(isoTs).getTime();
    return ms > thresholdHours * 3_600_000;
  } catch {
    return false;
  }
}

function fmtTimestamp(isoTs: string): string {
  try {
    return new Date(isoTs).toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  } catch {
    return isoTs;
  }
}

// ---- Component ------------------------------------------------------------

export default function CostCurrencyTab({
  values = DEFAULTS,
  onChange,
}: {
  values?: Partial<CostCurrencyValues>;
  onChange?: (key: string, value: string) => void;
}) {
  const v: CostCurrencyValues = { ...DEFAULTS, ...values };

  const [lastFetched, setLastFetched] = useState<string | null>(null);
  const [fxLoading, setFxLoading] = useState(true);

  // Load FX rates on mount to get last-fetched timestamp.
  useEffect(() => {
    const ac = new AbortController();
    setFxLoading(true);
    api
      .fxRates('USD', ac.signal)
      .then((r) => {
        setLastFetched(r.last_fetched ?? null);
      })
      .catch(() => {
        setLastFetched(null);
      })
      .finally(() => {
        setFxLoading(false);
      });
    return () => ac.abort();
  }, []);

  const stale = lastFetched ? isStale(lastFetched) : false;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>

      {/* ---- Display currency ------------------------------------------ */}
      <Field label="Display Currency" helpText="Currency shown throughout the dashboard.">
        <select
          value={v.display}
          onChange={(e) => onChange?.('currency.display', e.target.value)}
          style={selStyle}
        >
          {CURRENCIES.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
      </Field>

      {/* ---- FX source -------------------------------------------------- */}
      <Field label="FX Rate Source" helpText="Where to fetch USD → display-currency exchange rates.">
        <select
          value={v.fxSource}
          onChange={(e) => onChange?.('currency.fxSource', e.target.value)}
          style={selStyle}
        >
          <option value="frankfurter">Frankfurter — ECB rates, free</option>
          <option value="manual">Manual override</option>
        </select>
      </Field>

      {/* ---- FX refresh interval (frankfurter only) -------------------- */}
      {v.fxSource === 'frankfurter' && (
        <Field label="FX Refresh Interval" helpText="How often exchange rates are refreshed from Frankfurter.">
          <select
            value={v.refreshHours}
            onChange={(e) => onChange?.('currency.refreshHours', e.target.value)}
            style={selStyle}
          >
            {['1', '6', '12', '24'].map((h) => (
              <option key={h} value={h}>
                {h} hour{Number(h) !== 1 ? 's' : ''}
              </option>
            ))}
          </select>
        </Field>
      )}

      {/* ---- Manual FX rate (manual only) ------------------------------ */}
      {v.fxSource === 'manual' && (
        <Field
          label={`USD → ${v.display || 'display'} rate`}
          helpText="Overrides the fetched rate; applied immediately."
        >
          <input
            type="number"
            step="0.0001"
            min="0"
            value={v.fxManualRate}
            onChange={(e) => onChange?.('currency.fxManualRate', e.target.value)}
            placeholder="e.g. 1.52"
            style={inputStyle}
          />
        </Field>
      )}

      {/* ---- Last fetched indicator ------------------------------------ */}
      <div
        style={{
          background: CC.ink2,
          border: `1px solid ${stale ? CC.amber : CC.rule}`,
          padding: '12px 14px',
          fontFamily: FONT.mono,
          fontSize: 12.5,
          display: 'flex',
          alignItems: 'center',
          gap: 12,
        }}
      >
        <span style={{ color: CC.frostDim }}>Rates as of</span>
        {fxLoading ? (
          <span style={{ color: CC.frostDim }}>loading…</span>
        ) : lastFetched ? (
          <>
            <span style={{ color: CC.frost }}>{fmtTimestamp(lastFetched)}</span>
            {stale && (
              <span
                style={{
                  background: `${CC.amber}22`,
                  border: `1px solid ${CC.amber}`,
                  borderRadius: 'var(--radius-sm)',
                  padding: '2px 8px',
                  color: CC.amber,
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                STALE
              </span>
            )}
          </>
        ) : (
          <span style={{ color: CC.frostDim }}>Not yet fetched</span>
        )}
      </div>
    </div>
  );
}
