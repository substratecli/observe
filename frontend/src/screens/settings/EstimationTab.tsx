/* ============================================================
   Substrate Observe — Estimation settings tab.
   Power methodology selector, energy-per-token input (tokenBased),
   carbon sub-section (grid intensity, source, enabled toggle).
   ============================================================ */
import { CC, FONT } from '../../lib/tokens';
import { Field, inputStyle, selStyle } from './shared';

// ---- Public types ---------------------------------------------------------

export interface EstimationValues {
  powerMethod: string;
  energyPerTokenWh: string;
  carbonEnabled: string;        // "true"/"false"
  carbonGridIntensity: string;
  carbonSource: string;
}

const DEFAULTS: EstimationValues = {
  powerMethod: 'mergedIntervals',
  energyPerTokenWh: '0',
  carbonEnabled: 'true',
  carbonGridIntensity: '420',
  carbonSource: 'manual',
};

const METHOD_OPTIONS = [
  { value: 'mergedIntervals', label: 'Merged Intervals — most accurate' },
  { value: 'sumDurations', label: 'Sum Durations — simple' },
  { value: 'tokenBased', label: 'Token-Based — hardware-light' },
];

// ---- Component ------------------------------------------------------------

export default function EstimationTab({
  values = DEFAULTS,
  onChange,
}: {
  values?: Partial<EstimationValues>;
  onChange?: (key: string, value: string) => void;
}) {
  const v: EstimationValues = { ...DEFAULTS, ...values };
  const carbonEnabled = v.carbonEnabled === 'true';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>

      {/* ---- Power methodology ----------------------------------------- */}
      <Field
        label="Power Methodology"
        helpText="Algorithm used to derive GPU active-time from request logs."
      >
        <select
          value={v.powerMethod}
          onChange={(e) => onChange?.('estimation.powerMethod', e.target.value)}
          style={selStyle}
        >
          {METHOD_OPTIONS.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
      </Field>

      {/* ---- Energy per output token (tokenBased only) ----------------- */}
      {v.powerMethod === 'tokenBased' && (
        <Field
          label="Energy per Output Token (Wh)"
          helpText="Wh consumed per output token; calibrate from a known run."
        >
          <input
            type="number"
            step="0.000001"
            min="0"
            value={v.energyPerTokenWh}
            onChange={(e) => onChange?.('estimation.energyPerTokenWh', e.target.value)}
            placeholder="0.0"
            style={inputStyle}
          />
        </Field>
      )}

      {/* ---- Carbon section -------------------------------------------- */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          borderTop: `1px solid ${CC.rule}`,
          paddingTop: 18,
        }}
      >
        {/* Sub-heading */}
        <div
          style={{
            fontFamily: FONT.mono,
            fontSize: 11,
            fontWeight: 600,
            letterSpacing: '0.08em',
            color: CC.cyan,
            textTransform: 'uppercase' as const,
          }}
        >
          Carbon Footprint
        </div>

        {/* Carbon enabled toggle */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              cursor: 'pointer',
              userSelect: 'none',
            }}
          >
            <input
              type="checkbox"
              checked={carbonEnabled}
              onChange={(e) =>
                onChange?.('estimation.carbon.enabled', String(e.target.checked))
              }
              style={{ accentColor: CC.cyan, width: 16, height: 16 }}
            />
            <span
              style={{
                fontFamily: FONT.ui,
                fontSize: 13.5,
                color: CC.frostSoft,
              }}
            >
              Enable carbon footprint estimates
            </span>
          </label>
        </div>

        {/* Grid intensity + source (only when carbon is enabled) */}
        {carbonEnabled && (
          <>
            <Field
              label="Grid Intensity (gCO₂/kWh)"
              helpText="Carbon intensity of your electricity supply. 420 is a reasonable global average."
            >
              <input
                type="number"
                step="1"
                min="0"
                value={v.carbonGridIntensity}
                onChange={(e) =>
                  onChange?.('estimation.carbon.gridIntensity', e.target.value)
                }
                placeholder="420"
                style={inputStyle}
              />
            </Field>

            <Field
              label="Grid Intensity Source"
              helpText="How the grid intensity value is sourced."
            >
              <select
                value={v.carbonSource}
                onChange={(e) =>
                  onChange?.('estimation.carbon.source', e.target.value)
                }
                style={selStyle}
              >
                <option value="manual">Manual</option>
                <option value="api" disabled>
                  API (coming soon)
                </option>
              </select>
            </Field>
          </>
        )}
      </div>
    </div>
  );
}
