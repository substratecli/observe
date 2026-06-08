/* ============================================================
   Substrate Observe — Hardware settings tab.
   GPU/accelerator picker, selected-device list, custom device entry,
   power-basis segmented control. Config stored as a single JSON string.
   ============================================================ */
import { useState, useEffect, useRef, useCallback } from 'react';
import { CC, FONT } from '../../lib/tokens';
import { api } from '../../lib/api';
import type { HardwareCatalogEntry } from '../../lib/api';
import { Field, inputStyle, selStyle } from './shared';

// ---- Public types ---------------------------------------------------------

export interface HardwareValues {
  hardware: string; // JSON string: { devices, custom, powerBasis }
  capital?: string; // flat key hardware.capital — USD purchase cost
}

// ---- Internal types -------------------------------------------------------

interface SelectedDevice {
  catalogId: string;
  name: string;
  tdpW: number;
  typicalLoadW: number;
  qty: number;
}

interface CustomDevice {
  id: string;
  name: string;
  watts: number;
}

type PowerBasis = 'typicalLoad' | 'tdp' | 'measured';

interface HardwareConfig {
  devices: SelectedDevice[];
  custom: CustomDevice[];
  powerBasis: PowerBasis;
}

// ---- Helpers --------------------------------------------------------------

function parseConfig(raw: string): HardwareConfig {
  if (!raw) return { devices: [], custom: [], powerBasis: 'typicalLoad' };
  try {
    const p = JSON.parse(raw) as Partial<HardwareConfig>;
    return {
      devices: Array.isArray(p.devices) ? p.devices : [],
      custom: Array.isArray(p.custom) ? p.custom : [],
      powerBasis: p.powerBasis ?? 'typicalLoad',
    };
  } catch {
    return { devices: [], custom: [], powerBasis: 'typicalLoad' };
  }
}

const PB_OPTIONS: { value: PowerBasis; label: string }[] = [
  { value: 'typicalLoad', label: 'Typical load' },
  { value: 'tdp', label: 'TDP' },
  { value: 'measured', label: 'Measured' },
];

const DEFAULTS: HardwareValues = { hardware: '' };

// ---- Component ------------------------------------------------------------

export default function HardwareTab({
  values = DEFAULTS,
  onChange,
}: {
  values?: Partial<HardwareValues>;
  onChange?: (key: string, value: string) => void;
}) {
  const init = parseConfig(values.hardware ?? '');

  const [devices, setDevices] = useState<SelectedDevice[]>(init.devices);
  const [custom, setCustom] = useState<CustomDevice[]>(init.custom);
  const [powerBasis, setPowerBasis] = useState<PowerBasis>(init.powerBasis);

  const [catalog, setCatalog] = useState<HardwareCatalogEntry[]>([]);
  const [catalogFilter, setCatalogFilter] = useState('');
  const [selectedCatalogId, setSelectedCatalogId] = useState('');

  const [customName, setCustomName] = useState('');
  const [customWatts, setCustomWatts] = useState('');

  // Track the last value we committed so we don't re-init on our own updates.
  const lastCommittedRef = useRef<string>(values.hardware ?? '');

  // Serialize state → parent (called after every mutation).
  const commit = useCallback(
    (d: SelectedDevice[], c: CustomDevice[], pb: PowerBasis) => {
      const json = JSON.stringify({ devices: d, custom: c, powerBasis: pb });
      lastCommittedRef.current = json;
      onChange?.('hardware', json);
    },
    [onChange],
  );

  // Load catalog on mount; pre-select the first entry so "Add" works immediately.
  useEffect(() => {
    const ac = new AbortController();
    api.hardwareCatalog(ac.signal).then((cat) => {
      setCatalog(cat);
      if (cat.length > 0) setSelectedCatalogId(cat[0].id);
    }).catch(() => {});
    return () => ac.abort();
  }, []);

  // Sync local state when the external prop changes (e.g. Revert).
  useEffect(() => {
    const hw = values.hardware ?? '';
    if (hw !== lastCommittedRef.current) {
      const c = parseConfig(hw);
      setDevices(c.devices);
      setCustom(c.custom);
      setPowerBasis(c.powerBasis);
      lastCommittedRef.current = hw;
    }
  }, [values.hardware]);

  // Derived: filtered catalog list.
  const filteredCatalog = catalogFilter.trim()
    ? catalog.filter(
        (e) =>
          e.name.toLowerCase().includes(catalogFilter.toLowerCase()) ||
          e.vendor.toLowerCase().includes(catalogFilter.toLowerCase()),
      )
    : catalog;

  // ---- Handlers ------------------------------------------------------------

  const handleAddDevice = () => {
    const entry = catalog.find((e) => e.id === selectedCatalogId);
    if (!entry) return;
    const existing = devices.find((d) => d.catalogId === entry.id);
    let next: SelectedDevice[];
    if (existing) {
      next = devices.map((d) =>
        d.catalogId === entry.id ? { ...d, qty: Math.min(d.qty + 1, 8) } : d,
      );
    } else {
      next = [
        ...devices,
        {
          catalogId: entry.id,
          name: `${entry.vendor} ${entry.name}`,
          tdpW: entry.tdpW,
          typicalLoadW: entry.typicalLoadW,
          qty: 1,
        },
      ];
    }
    setDevices(next);
    commit(next, custom, powerBasis);
  };

  const handleRemoveDevice = (id: string) => {
    const next = devices.filter((d) => d.catalogId !== id);
    setDevices(next);
    commit(next, custom, powerBasis);
  };

  const handleQtyChange = (id: string, qty: number) => {
    const next = devices.map((d) => (d.catalogId === id ? { ...d, qty } : d));
    setDevices(next);
    commit(next, custom, powerBasis);
  };

  const handleAddCustom = () => {
    if (!customName.trim() || !customWatts) return;
    const entry: CustomDevice = {
      id: `custom-${Date.now()}`,
      name: customName.trim(),
      watts: Number(customWatts),
    };
    const next = [...custom, entry];
    setCustom(next);
    setCustomName('');
    setCustomWatts('');
    commit(devices, next, powerBasis);
  };

  const handleRemoveCustom = (id: string) => {
    const next = custom.filter((c) => c.id !== id);
    setCustom(next);
    commit(devices, next, powerBasis);
  };

  const handlePowerBasis = (pb: PowerBasis) => {
    setPowerBasis(pb);
    commit(devices, custom, pb);
  };

  // ---- Styles --------------------------------------------------------------

  const addBtnStyle = (enabled: boolean) => ({
    background: enabled ? CC.cyan : CC.ink2,
    color: enabled ? CC.ink : CC.frostDim,
    border: `1px solid ${enabled ? CC.cyan : CC.rule}`,
    borderRadius: 'var(--radius-sm)' as const,
    padding: '8px 16px',
    fontFamily: FONT.ui,
    fontSize: 13,
    fontWeight: 600 as const,
    cursor: enabled ? ('pointer' as const) : ('not-allowed' as const),
    whiteSpace: 'nowrap' as const,
  });

  const removeBtn = {
    background: 'transparent',
    color: CC.rust,
    border: `1px solid ${CC.rust}`,
    borderRadius: 'var(--radius-sm)' as const,
    padding: '4px 10px',
    fontFamily: FONT.mono,
    fontSize: 13,
    cursor: 'pointer' as const,
    lineHeight: 1,
  };

  const deviceRow = {
    display: 'flex' as const,
    alignItems: 'center' as const,
    gap: 10,
    background: CC.ink2,
    border: `1px solid ${CC.rule}`,
    padding: '9px 12px',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>

      {/* ---- GPU picker -------------------------------------------- */}
      <Field
        label="Add GPU / Accelerator"
        helpText="Search the catalog and add devices to your rig."
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <input
            type="text"
            placeholder="Filter by name or vendor…"
            value={catalogFilter}
            onChange={(e) => setCatalogFilter(e.target.value)}
            style={inputStyle}
          />
          <div style={{ display: 'flex', gap: 8 }}>
            <select
              value={selectedCatalogId}
              onChange={(e) => setSelectedCatalogId(e.target.value)}
              style={{ ...selStyle, flex: 1 }}
            >
              <option value="">— select device —</option>
              {filteredCatalog.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.vendor} {e.name} ({e.typicalLoadW}W typical / {e.tdpW}W TDP)
                </option>
              ))}
              {filteredCatalog.length === 0 && catalog.length > 0 && (
                <option disabled value="">
                  No matches
                </option>
              )}
              {catalog.length === 0 && (
                <option disabled value="">
                  Loading catalog…
                </option>
              )}
            </select>
            <button
              onClick={handleAddDevice}
              disabled={!selectedCatalogId}
              style={addBtnStyle(!!selectedCatalogId)}
            >
              Add
            </button>
          </div>
        </div>
      </Field>

      {/* ---- Selected devices list --------------------------------- */}
      {devices.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span
            style={{ fontFamily: FONT.ui, fontSize: 13, color: CC.frostDim }}
          >
            Selected devices
          </span>
          {devices.map((d) => (
            <div key={d.catalogId} style={deviceRow}>
              <span
                style={{ flex: 1, fontFamily: FONT.mono, fontSize: 13, color: CC.frost }}
              >
                {d.name}
              </span>
              <input
                type="number"
                min={1}
                max={8}
                value={d.qty}
                onChange={(e) =>
                  handleQtyChange(
                    d.catalogId,
                    Math.min(8, Math.max(1, Number(e.target.value))),
                  )
                }
                style={{ ...inputStyle, width: 60, textAlign: 'center' }}
              />
              <span
                style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}
              >
                ×
              </span>
              <button onClick={() => handleRemoveDevice(d.catalogId)} style={removeBtn}>
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {/* ---- Custom device entry ----------------------------------- */}
      <Field
        label="Add Custom Device"
        helpText="Add unlisted hardware by entering a name and wattage."
      >
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            type="text"
            placeholder="Device name"
            value={customName}
            onChange={(e) => setCustomName(e.target.value)}
            style={{ ...inputStyle, flex: 2 }}
          />
          <input
            type="number"
            placeholder="Watts"
            value={customWatts}
            onChange={(e) => setCustomWatts(e.target.value)}
            style={{ ...inputStyle, flex: 1 }}
          />
          <button
            onClick={handleAddCustom}
            disabled={!customName.trim() || !customWatts}
            style={addBtnStyle(!!(customName.trim() && customWatts))}
          >
            Add
          </button>
        </div>
      </Field>

      {custom.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span
            style={{ fontFamily: FONT.ui, fontSize: 13, color: CC.frostDim }}
          >
            Custom devices
          </span>
          {custom.map((c) => (
            <div key={c.id} style={deviceRow}>
              <span
                style={{ flex: 1, fontFamily: FONT.mono, fontSize: 13, color: CC.frost }}
              >
                {c.name}
              </span>
              <span style={{ fontFamily: FONT.mono, fontSize: 13, color: CC.amber }}>
                {c.watts}W
              </span>
              <button onClick={() => handleRemoveCustom(c.id)} style={removeBtn}>
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {/* ---- Power basis segmented control ------------------------- */}
      <Field
        label="Power Basis"
        helpText="Which wattage figure to use for energy-cost calculations."
      >
        <div style={{ display: 'flex', gap: 0 }}>
          {PB_OPTIONS.map((opt, i) => {
            const isActive = powerBasis === opt.value;
            const isFirst = i === 0;
            const isLast = i === PB_OPTIONS.length - 1;
            return (
              <button
                key={opt.value}
                onClick={() => handlePowerBasis(opt.value)}
                style={{
                  background: isActive ? CC.cyan : CC.ink2,
                  color: isActive ? CC.ink : CC.frostSoft,
                  border: `1px solid ${isActive ? CC.cyan : CC.rule}`,
                  borderRadius: isFirst
                    ? 'var(--radius-sm) 0 0 var(--radius-sm)'
                    : isLast
                      ? '0 var(--radius-sm) var(--radius-sm) 0'
                      : '0',
                  marginLeft: i > 0 ? -1 : 0,
                  padding: '8px 18px',
                  fontFamily: FONT.ui,
                  fontSize: 13,
                  fontWeight: isActive ? 600 : 400,
                  cursor: 'pointer',
                  position: 'relative',
                  zIndex: isActive ? 1 : 0,
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </Field>

      {/* ---- Hardware capital cost (for break-even tracker) -------- */}
      <Field
        label="Hardware Capital Cost (USD)"
        helpText="Total purchase cost of your GPU rig. Used to track break-even against avoided cloud spend."
      >
        <input
          type="number"
          min={0}
          step={10}
          placeholder="e.g. 1599"
          value={values.capital ?? ''}
          onChange={(e) => onChange?.('hardware.capital', e.target.value)}
          style={inputStyle}
        />
      </Field>
    </div>
  );
}
