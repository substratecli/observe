/* ============================================================
   Substrate Observe — Energy settings tab.
   $/kWh tariff, idle-power baseline, include-idle toggle.
   ============================================================ */
import { CC, FONT } from '../../lib/tokens';
import { Field, inputStyle } from './shared';

// ---- Public types ---------------------------------------------------------

export interface EnergyValues {
  tariffPerKwh: string;        // energy.tariffPerKwh
  idleWatts: string;           // energy.idleWatts
  includeIdleBaseline: string; // energy.includeIdleBaseline ("true"/"false")
}

const DEFAULTS: EnergyValues = {
  tariffPerKwh: '0.28',
  idleWatts: '0',
  includeIdleBaseline: 'false',
};

// ---- Component ------------------------------------------------------------

export default function EnergyTab({
  values = DEFAULTS,
  onChange,
}: {
  values?: Partial<EnergyValues>;
  onChange?: (key: string, value: string) => void;
}) {
  const v: EnergyValues = { ...DEFAULTS, ...values };
  const idleEnabled = v.includeIdleBaseline === 'true';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>

      {/* ---- Electricity tariff ---------------------------------------- */}
      <Field
        label="Electricity Tariff ($/kWh)"
        helpText="Your local per-kilowatt-hour electricity rate in USD."
      >
        <input
          type="number"
          step="0.01"
          min="0"
          value={v.tariffPerKwh}
          onChange={(e) => onChange?.('energy.tariffPerKwh', e.target.value)}
          placeholder="0.28"
          style={inputStyle}
        />
      </Field>

      {/* ---- Idle power draw ------------------------------------------- */}
      <Field
        label="Idle Power Draw (W)"
        helpText="Always-on baseline — set to 0 if GPU is fully powered off between requests."
      >
        <input
          type="number"
          step="1"
          min="0"
          value={v.idleWatts}
          onChange={(e) => onChange?.('energy.idleWatts', e.target.value)}
          placeholder="0"
          style={inputStyle}
        />
      </Field>

      {/* ---- Include idle baseline toggle ------------------------------ */}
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
            checked={idleEnabled}
            onChange={(e) =>
              onChange?.('energy.includeIdleBaseline', String(e.target.checked))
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
            Include idle baseline in energy total
          </span>
        </label>
        <span
          style={{
            fontFamily: FONT.mono,
            fontSize: 11,
            color: CC.frostDim,
            marginLeft: 26,
          }}
        >
          When enabled, adds{' '}
          <span style={{ color: CC.amber }}>{v.idleWatts || '0'}W</span> of
          always-on draw to every energy calculation.
        </span>
      </div>
    </div>
  );
}
