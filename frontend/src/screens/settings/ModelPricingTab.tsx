/* ============================================================
   Substrate Observe — Model Pricing tab.
   Source: OpenRouter /api/v1/models. Shows frontier models
   (OpenAI + Anthropic) first with search and per-model overrides.
   ============================================================ */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { CC, FONT } from '../../lib/tokens';
import { api } from '../../lib/api';
import type { ModelPricingEntry } from '../../lib/api';
import { Field, selStyle, inputStyle } from './shared';

// ---- Public types ---------------------------------------------------------

export interface ModelPricingValues {
  source: string;
  overrides: string; // JSON: Record<string, { inputPerM: number; outputPerM: number }>
}

// ---- Internal types -------------------------------------------------------

interface OverrideRow {
  inputPerM: string;
  outputPerM: string;
}

type OverrideMap = Record<string, OverrideRow>;

const FRONTIER_PROVIDERS = ['openai', 'anthropic'];

// ---- Helpers ---------------------------------------------------------------

function parseOverrides(raw: string): OverrideMap {
  try {
    const parsed = JSON.parse(raw) as Record<string, { inputPerM?: number | string; outputPerM?: number | string }>;
    const out: OverrideMap = {};
    for (const [k, v] of Object.entries(parsed)) {
      out[k] = { inputPerM: String(v.inputPerM ?? ''), outputPerM: String(v.outputPerM ?? '') };
    }
    return out;
  } catch {
    return {};
  }
}

function perM(perToken: number | undefined): string {
  if (perToken == null) return '';
  return (perToken * 1_000_000).toFixed(4);
}

const DEFAULTS: ModelPricingValues = { source: 'openrouter', overrides: '{}' };

// ---- Component ------------------------------------------------------------

export default function ModelPricingTab({
  values = DEFAULTS,
  onChange,
}: {
  values?: Partial<ModelPricingValues>;
  onChange?: (key: string, value: string) => void;
}) {
  const v: ModelPricingValues = { ...DEFAULTS, ...values };

  const [allModels, setAllModels] = useState<ModelPricingEntry[]>([]);
  const [cacheLoading, setCacheLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [overrides, setOverrides] = useState<OverrideMap>(() => parseOverrides(v.overrides));

  useEffect(() => { setOverrides(parseOverrides(v.overrides)); }, [v.overrides]);

  useEffect(() => {
    const ac = new AbortController();
    setCacheLoading(true);
    api.modelPricing(undefined, undefined, ac.signal)
      .then(setAllModels)
      .catch(() => {})
      .finally(() => setCacheLoading(false));
    return () => ac.abort();
  }, []);

  // Frontier models first, then others; narrowed by search.
  const displayModels = useMemo(() => {
    const q = search.toLowerCase();
    const matches = allModels.filter(
      (m) => !q || m.model_name.toLowerCase().includes(q) || (m.display_name ?? '').toLowerCase().includes(q)
    );
    const front = matches.filter((m) => FRONTIER_PROVIDERS.includes(m.provider ?? ''));
    const rest   = matches.filter((m) => !FRONTIER_PROVIDERS.includes(m.provider ?? ''));
    return [...front, ...rest];
  }, [allModels, search]);

  const commitOverrides = useCallback((next: OverrideMap) => {
    const clean: Record<string, { inputPerM: number; outputPerM: number }> = {};
    for (const [id, row] of Object.entries(next)) {
      const inp = parseFloat(row.inputPerM);
      const out = parseFloat(row.outputPerM);
      if (!isNaN(inp) || !isNaN(out)) {
        clean[id] = { inputPerM: isNaN(inp) ? 0 : inp, outputPerM: isNaN(out) ? 0 : out };
      }
    }
    onChange?.('modelPricing.overrides', JSON.stringify(clean));
  }, [onChange]);

  const handleOverrideChange = (id: string, field: 'inputPerM' | 'outputPerM', val: string) => {
    const next: OverrideMap = {
      ...overrides,
      [id]: { ...(overrides[id] ?? { inputPerM: '', outputPerM: '' }), [field]: val },
    };
    setOverrides(next);
    commitOverrides(next);
  };

  const cellStyle = { padding: '8px 10px', fontFamily: FONT.mono, fontSize: 12, borderBottom: `1px solid ${CC.ruleSoft}` };
  const thStyle = { ...cellStyle, color: CC.frostDim, fontWeight: 600, fontSize: 11, letterSpacing: '0.06em', textTransform: 'uppercase' as const, background: CC.ink2 };

  const frontierCount = allModels.filter((m) => FRONTIER_PROVIDERS.includes(m.provider ?? '')).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>

      {/* ---- Source info ------------------------------------------------ */}
      <Field label="Pricing Source" helpText="Models and prices fetched from OpenRouter's public model list.">
        <select value={v.source} onChange={(e) => onChange?.('pricing.source', e.target.value)} style={selStyle}>
          <option value="openrouter">OpenRouter — openrouter.ai/api/v1/models</option>
        </select>
      </Field>

      {/* ---- Cache status ----------------------------------------------- */}
      <div style={{ background: CC.ink2, border: `1px solid ${CC.rule}`, padding: '10px 14px', fontFamily: FONT.mono, fontSize: 12.5, display: 'flex', gap: 24, alignItems: 'center' }}>
        <div>
          <span style={{ color: CC.frostDim }}>Total models:</span>{' '}
          {cacheLoading ? <span style={{ color: CC.frostDim }}>loading…</span> : <span style={{ color: CC.cyan, fontWeight: 600 }}>{allModels.length}</span>}
        </div>
        <div>
          <span style={{ color: CC.frostDim }}>Frontier (OpenAI + Anthropic):</span>{' '}
          <span style={{ color: CC.frostSoft }}>{frontierCount}</span>
        </div>
      </div>

      {/* ---- Search + override table ------------------------------------ */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span style={{ fontFamily: FONT.mono, fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', color: CC.cyan, textTransform: 'uppercase' }}>
          Price Overrides
        </span>
        <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>
          OpenAI and Anthropic models shown first. Leave blank to use fetched price.
        </span>

        <input
          type="text"
          placeholder="Search models by name or provider…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ ...inputStyle, maxWidth: 340 }}
        />

        <div style={{ border: `1px solid ${CC.rule}`, overflowX: 'auto', maxHeight: 420, overflowY: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
            <colgroup>
              <col style={{ width: '38%' }} />
              <col style={{ width: '20%' }} />
              <col style={{ width: '21%' }} />
              <col style={{ width: '21%' }} />
            </colgroup>
            <thead style={{ position: 'sticky', top: 0, zIndex: 1 }}>
              <tr>
                <th style={{ ...thStyle, textAlign: 'left' }}>Model</th>
                <th style={{ ...thStyle, textAlign: 'right' }}>Fetched $/M in / out</th>
                <th style={{ ...thStyle, textAlign: 'right' }}>Override $/M in</th>
                <th style={{ ...thStyle, textAlign: 'right' }}>Override $/M out</th>
              </tr>
            </thead>
            <tbody>
              {cacheLoading && (
                <tr><td colSpan={4} style={{ ...cellStyle, color: CC.frostDim, textAlign: 'center' }}>Loading pricing data…</td></tr>
              )}
              {!cacheLoading && displayModels.length === 0 && (
                <tr><td colSpan={4} style={{ ...cellStyle, color: CC.frostDim, textAlign: 'center' }}>No models match your search.</td></tr>
              )}
              {displayModels.map((m) => {
                const row = overrides[m.model_name] ?? { inputPerM: '', outputPerM: '' };
                const fetchedIn  = perM(m.input_cost_per_token);
                const fetchedOut = perM(m.output_cost_per_token);
                const hasOverride = row.inputPerM !== '' || row.outputPerM !== '';
                const isFrontier  = FRONTIER_PROVIDERS.includes(m.provider ?? '');
                return (
                  <tr key={m.model_name} style={{ background: hasOverride ? `${CC.amber}0a` : 'transparent' }}>
                    <td style={{ ...cellStyle, color: CC.frost }}>
                      <div style={{ fontWeight: isFrontier ? 600 : 400, color: isFrontier ? CC.frost : CC.frostSoft }}>
                        {m.display_name || m.model_name}
                      </div>
                      <div style={{ color: CC.frostDim, fontSize: 10.5 }}>{m.model_name}</div>
                    </td>
                    <td style={{ ...cellStyle, textAlign: 'right', color: CC.frostSoft }}>
                      {fetchedIn ? `${fetchedIn} / ${fetchedOut}` : '—'}
                    </td>
                    <td style={{ ...cellStyle, textAlign: 'right' }}>
                      <input type="number" step="0.0001" min="0" value={row.inputPerM}
                        onChange={(e) => handleOverrideChange(m.model_name, 'inputPerM', e.target.value)}
                        placeholder={fetchedIn || '—'}
                        style={{ ...inputStyle, width: '100%', textAlign: 'right', fontSize: 12, padding: '4px 6px' }}
                      />
                    </td>
                    <td style={{ ...cellStyle, textAlign: 'right' }}>
                      <input type="number" step="0.0001" min="0" value={row.outputPerM}
                        onChange={(e) => handleOverrideChange(m.model_name, 'outputPerM', e.target.value)}
                        placeholder={fetchedOut || '—'}
                        style={{ ...inputStyle, width: '100%', textAlign: 'right', fontSize: 12, padding: '4px 6px' }}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}