/* ============================================================
   Substrate Observe — CostsScreen
   Real data from /api/costs/consumption. All features from
   docs/design/costs-and-consumption.md implemented:
   - Currency conversion (FX rate from /api/fx/rates)
   - Carbon footprint KPI (gridIntensity from config)
   - Estimate badges on energy/power KPIs
   - Configure-in-Settings callout when no hardware selected
   - tokens/kWh column in by-model table
   - What-if comparator (client-side, frontier model pricing)
   - Hardware break-even tracker (hardwareCapital config)
   - CSV export of per-model breakdown
   ============================================================ */
import React, { useState, useEffect, useMemo, useCallback, type CSSProperties, type ReactNode } from 'react';
import { CC, FONT, MODEL_COLORS } from '../lib/tokens';
import { fmtNum } from '../lib/format';
import { api, type ConsumptionResponse, type ModelPricingEntry, type ModelRollup } from '../lib/api';
import OBS, { type RangeKey } from '../lib/mockData';
import { useApp } from '../app/AppContext';
import { Eyebrow, Panel, Table, ModelDot } from '../components';
import { TimeChart, BarRow } from '../components/charts';
import type { TimePoint } from '../components/charts';
import MockBadge from '../components/states/MockBadge';

/* ---- shared table cell styles ---- */
const td: CSSProperties = {
  padding: '10px 14px',
  borderBottom: `1px solid ${CC.ruleSoft}`,
  color: CC.frostSoft,
};
const tdMono: CSSProperties = {
  padding: '10px 14px',
  borderBottom: `1px solid ${CC.ruleSoft}`,
  color: CC.frost,
  fontFamily: FONT.mono,
  fontSize: 12,
};

/* ---- section heading ---- */
function SectionHead({ num, title }: { num: string; title: ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16, margin: '4px 0 2px' }}>
      <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.cyan, letterSpacing: '0.1em', fontWeight: 600 }}>
        § {num}
      </span>
      <h2 style={{ fontFamily: FONT.display, fontSize: 18, fontWeight: 600, letterSpacing: '-0.02em', color: CC.frost, margin: 0 }}>
        {title}
      </h2>
      <div style={{ flex: 1, height: 1, background: CC.rule }}></div>
    </div>
  );
}



export default function CostsScreen() {
  const { range } = useApp();

  // ---- consumption data from API ----
  const [consumptionData, setConsumptionData] = useState<ConsumptionResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState<boolean>(false);

  // Real per-model usage (same source as Overview's Model Load Distribution)
  const [rollupModels, setRollupModels] = useState<ModelRollup[]>([]);

  // Aggregate token time-series for hosted-equivalent chart line
  const [tokenTimeSeries, setTokenTimeSeries] = useState<{ t: number; tokensIn: number; tokensOut: number }[]>([]);

  // ---- Currency + config ----
  const [displayCurrency, setDisplayCurrency] = useState('USD');
  const [fxRate, setFxRate] = useState(1.0);
  const [fxAsOf, setFxAsOf] = useState<string | null>(null);
  const [gridIntensity, setGridIntensity] = useState(420); // gCO₂/kWh default
  const [hardwareCapital, setHardwareCapital] = useState(0); // GPU purchase cost in USD
  const [noHardware, setNoHardware] = useState(false); // true if no devices configured

  // ---- What-if comparator ----
  const [pricingModels, setPricingModels] = useState<ModelPricingEntry[]>([]);
  const [whatIfModel, setWhatIfModel] = useState('');

  // ---- Avoided-spend model mappings ----
  const [modelMappings, setModelMappings] = useState<Record<string, string>>({});
  const [defaultReference, setDefaultReference] = useState('');
  const [mappingVersion, setMappingVersion] = useState(0);
  const [mappingSearch, setMappingSearch] = useState(''); // search in §03 mapping selects
  const [whatIfSearch, setWhatIfSearch] = useState('');   // search in §04 what-if select

  // Load config + FX rate + pricing in parallel
  useEffect(() => {
    const ctrl = new AbortController();

    // Load dashboard config for settings
    api.getConfig(ctrl.signal).then((cfg) => {
      if (ctrl.signal.aborted) return;
      const display = (cfg['currency.display'] as string) || 'USD';
      setDisplayCurrency(display);
      const gi = parseFloat(String(cfg['estimation.carbon.gridIntensity'] || '420'));
      if (!isNaN(gi) && gi > 0) setGridIntensity(gi);
      const cap = parseFloat(String(cfg['hardware.capital'] || '0'));
      if (!isNaN(cap) && cap > 0) setHardwareCapital(cap);

      // Check if hardware is configured
      try {
        const hwRaw = cfg['hardware'] as string;
        if (hwRaw) {
          const hw = JSON.parse(hwRaw) as { devices?: unknown[]; custom?: unknown[] };
          const hasDevices = (hw.devices?.length ?? 0) > 0 || (hw.custom?.length ?? 0) > 0;
          setNoHardware(!hasDevices);
        } else {
          setNoHardware(true);
        }
      } catch {
        setNoHardware(true);
      }

      // Load existing avoided-spend mappings
      try {
        const avoidRaw = cfg['avoidedSpendMap'] as string;
        if (avoidRaw) {
          const av = JSON.parse(avoidRaw) as { mappings?: Record<string, string>; defaultReference?: string };
          if (av.mappings) setModelMappings(av.mappings);
          if (av.defaultReference) setDefaultReference(av.defaultReference);
        }
      } catch { /* keep defaults */ }

      // Fetch FX rate if display currency differs from USD
      if (display !== 'USD') {
        api.fxRate('USD', display, ctrl.signal).then((rate) => {
          if (!ctrl.signal.aborted) {
            setFxRate(rate);
            setFxAsOf(new Date().toLocaleDateString());
          }
        }).catch(() => { /* use rate=1 on error */ });
      }
    }).catch(() => { /* use defaults */ });

    // Load pricing models for what-if
    api.modelPricing(undefined, undefined, ctrl.signal).then((models) => {
      if (!ctrl.signal.aborted) setPricingModels(models ?? []);
    }).catch(() => {});

    return () => ctrl.abort();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setApiError(false);

    // Rollup always fetches independently — real model list regardless of hardware config.
    api.modelsRollup(range).then((rollup) => {
      if (!cancelled) setRollupModels(rollup ?? []);
    }).catch(() => {});

    // Aggregate token time-series for hosted-equivalent overlay on chart.
    api.modelsTimeseries('', range).then((ts) => {
      if (!cancelled) setTokenTimeSeries((ts.points ?? []).map(p => ({ t: p.t, tokensIn: p.tokensIn, tokensOut: p.tokensOut })));
    }).catch(() => {});

    api.costsConsumption(range).then((data) => {
      if (cancelled) return;
      if (data && data.consumption_power_usd >= 0) {
        setConsumptionData(data);
      } else {
        setApiError(true);
      }
      setLoading(false);
    }).catch((err: unknown) => {
      if (cancelled) return;
      console.warn('CostsScreen: consumption API unavailable, falling back to mock', err);
      setApiError(true);
      setLoading(false);
    });

    return () => { cancelled = true; };
  }, [range, mappingVersion]);

  // ---- Currency formatter — always 2 dp ----
  const fmt$ = useCallback((usd: number): string => {
    const v = usd * fxRate;
    const symbol = displayCurrency === 'USD' ? '$' : displayCurrency + ' ';
    return symbol + v.toFixed(2);
  }, [fxRate, displayCurrency]);

  // ---- determine real vs mock mode ----
  const isRealMode = !apiError && !loading && consumptionData !== null;

  const monthMult: Record<RangeKey, number> = { '1h': 720, '24h': 30, '7d': 4.3, '30d': 1 };

  // ---- Derived values ----
  const energyKwh = isRealMode ? consumptionData!.energy_kwh : (OBS.summary(range).tokensIn + OBS.summary(range).tokensOut) / 1e6 * 0.31;
  const carbonKg = energyKwh * gridIntensity / 1000;

  const kpiConsumption = isRealMode
    ? consumptionData!.consumption_power_usd
    : OBS.summary(range).cost;
  const blendedPerM = isRealMode ? consumptionData!.blended_cost_per_m : 0.47;
  const projectedMonthly = isRealMode ? consumptionData!.projected_monthly_usd : kpiConsumption * monthMult[range];

  const localCost = isRealMode ? consumptionData!.local_power_cost_usd : kpiConsumption;

  const backendHostedEquiv = isRealMode ? consumptionData!.equivalent_hosted_usd : 0;

  const chartData: TimePoint[] = useMemo(() => {
    if (isRealMode && consumptionData?.time_series) {
      return consumptionData.time_series.map(p => ({ t: p.t, cost: p.power_usd } as TimePoint));
    }
    return OBS.buildSeries(range).map(p => ({ t: p.t, cost: p.cost } as TimePoint));
  }, [isRealMode, consumptionData, range]);

  // ---- Per-model rows ----
  interface ModelRow {
    key: string; color: string; name: string; sub?: string;
    tokensIn: number; tokensOut: number; cost: number; energyKwh: number;
    referenceCost: number; avoidanceUsd: number; avoidancePct: number; refModel?: string;
  }
  const modelRows: ModelRow[] = useMemo(() => {
    // Priority 1: consumption has per-model cost breakdown (hardware configured)
    if (isRealMode && consumptionData?.models?.length) {
      return consumptionData.models.map((m, idx) => ({
        key: m.model, color: MODEL_COLORS[idx % MODEL_COLORS.length], name: m.model,
        tokensIn: m.tokens_in, tokensOut: m.tokens_out, cost: m.power_cost_usd,
        energyKwh: m.energy_kwh,
        referenceCost: m.reference_cost_usd ?? 0,
        avoidanceUsd: m.avoided_spend_usd ?? 0, avoidancePct: m.avoided_spend_pct ?? 0,
        refModel: m.reference_model,
      }));
    }
    // Priority 2: always use real rollup models when available — same source as
    // Overview's Model Load Distribution, hardware config irrelevant.
    if (rollupModels.length > 0) {
      return rollupModels.map((m, idx) => ({
        key: m.model, color: MODEL_COLORS[idx % MODEL_COLORS.length], name: m.model,
        tokensIn: m.tokensIn, tokensOut: m.tokensOut, cost: 0,
        energyKwh: 0, referenceCost: 0, avoidanceUsd: 0, avoidancePct: 0,
      }));
    }
    // Priority 3: nothing from backend yet — show mock only while loading or API down
    return OBS.modelStats(range).sort((a, b) => b.cost - a.cost).map((m) => ({
      key: m.id, color: m.color, name: `${m.name} ${m.params}`, sub: m.quant,
      tokensIn: m.tokensIn, tokensOut: m.tokensOut, cost: m.cost, energyKwh: 0,
      referenceCost: 0, avoidanceUsd: 0, avoidancePct: 0,
    }));
  }, [isRealMode, consumptionData, rollupModels, range]);

  // Client-side hosted equivalent: sum per-model tokens × assigned reference pricing.
  // Used when backend can't compute it (no hardware configured → equivalent_hosted_usd = 0).
  const clientHostedEquiv = useMemo(() => {
    if (modelRows.length === 0 || pricingModels.length === 0) return 0;
    return modelRows.reduce((total, row) => {
      const refId = modelMappings[row.name] || defaultReference;
      if (!refId) return total;
      const pricing = pricingModels.find(m => m.model_name === refId);
      if (!pricing) return total;
      return total
        + row.tokensIn  * (pricing.input_cost_per_token  ?? 0)
        + row.tokensOut * (pricing.output_cost_per_token ?? 0);
    }, 0);
  }, [modelRows, pricingModels, modelMappings, defaultReference]);

  // Prefer backend hosted equiv when non-zero; otherwise use client calculation.
  const hostedEquiv = backendHostedEquiv > 0 ? backendHostedEquiv
    : clientHostedEquiv > 0 ? clientHostedEquiv
    : (OBS.summary(range).tokensIn + OBS.summary(range).tokensOut) / 1e6 * 3.1;

  const avoidedSpend = isRealMode
    ? (consumptionData!.avoided_spend_usd > 0 ? consumptionData!.avoided_spend_usd : hostedEquiv - localCost)
    : hostedEquiv - localCost;
  const avoidedPercent = hostedEquiv > 0 ? ((hostedEquiv - localCost) / hostedEquiv * 100) : 0;

  // Hosted chart overlay: per-bucket token counts × blended reference rate.
  const chartDataWithHosted: TimePoint[] = useMemo(() => {
    const totalRollupTokens = rollupModels.reduce((s, m) => s + m.tokensIn + m.tokensOut, 0);
    const blendedRatePerToken = totalRollupTokens > 0 && clientHostedEquiv > 0
      ? clientHostedEquiv / totalRollupTokens : 0;
    // Use actual per-bucket token counts when available.
    if (blendedRatePerToken > 0 && tokenTimeSeries.length >= 2) {
      return chartData.map((p, i) => {
        const tp = tokenTimeSeries[i];
        return { ...p, hostedCost: (tp ? tp.tokensIn + tp.tokensOut : 0) * blendedRatePerToken };
      });
    }
    // Fallback: scale from backend hosted equiv ratio.
    if (localCost > 0 && hostedEquiv > 0) {
      const ratio = hostedEquiv / localCost;
      return chartData.map(p => ({ ...p, hostedCost: (p.cost ?? 0) * ratio }));
    }
    return chartData;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartData, tokenTimeSeries, rollupModels, clientHostedEquiv, localCost, hostedEquiv]);

  // totalAllTokens used for §02 true token-share bars

  // True token share for §02 bar (rubber-duck: use total not max so bar = real %)
  const totalAllTokens = useMemo(() => Math.max(modelRows.reduce((s, r) => s + r.tokensIn + r.tokensOut, 0), 1), [modelRows]);

  // ---- What-if comparator ----
  const totalTokensIn = useMemo(() => modelRows.reduce((s, r) => s + r.tokensIn, 0), [modelRows]);
  const totalTokensOut = useMemo(() => modelRows.reduce((s, r) => s + r.tokensOut, 0), [modelRows]);

  const whatIfPricing = useMemo(() => {
    if (!whatIfModel) return null;
    const entry = pricingModels.find(m => m.model_name === whatIfModel);
    if (!entry) return null;
    // cost = tokens × per-token-rate (input and output priced separately)
    const hypothetical = totalTokensIn * (entry.input_cost_per_token ?? 0)
      + totalTokensOut * (entry.output_cost_per_token ?? 0);
    const saving = hypothetical - localCost;
    const savingPct = hypothetical > 0 ? (saving / hypothetical) * 100 : 0;
    const barMax = Math.max(hypothetical, localCost, 0.0001);
    return {
      hypothetical,
      saving,
      savingPct,
      hostedBarPct: Math.min(100, (hypothetical / barMax) * 100),
      localBarPct: Math.min(100, (localCost / barMax) * 100),
      modelLabel: entry.display_name || whatIfModel.split('/').pop() || whatIfModel,
    };
  }, [whatIfModel, pricingModels, totalTokensIn, totalTokensOut, localCost]);

  // ---- Hardware break-even ----
  const breakEvenPct = hardwareCapital > 0 && avoidedSpend > 0
    ? Math.min(100, (avoidedSpend / hardwareCapital) * 100)
    : null;

  // ---- CSV Export ----
  const exportCSV = useCallback(() => {
    const header = 'model,tokens_in,tokens_out,power_cost_usd,energy_kwh,reference_cost_usd,avoided_spend_usd,avoided_spend_pct';
    const rows = modelRows.map(r =>
      [r.name, r.tokensIn, r.tokensOut, r.cost.toFixed(4), r.energyKwh.toFixed(4),
       r.referenceCost.toFixed(4), r.avoidanceUsd.toFixed(4), r.avoidancePct.toFixed(2)].join(',')
    );
    const total = ['TOTAL', totalTokensIn, totalTokensOut,
      localCost.toFixed(4), energyKwh.toFixed(4), hostedEquiv.toFixed(4),
      avoidedSpend.toFixed(4), avoidedPercent.toFixed(2)].join(',');
    const csv = [header, ...rows, total].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `substrate-costs-${range}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [modelRows, totalTokensIn, totalTokensOut, localCost, energyKwh, hostedEquiv, avoidedSpend, avoidedPercent, range]);

  // ---- §02 inline reference picker ----
  const [expandedModel, setExpandedModel] = useState<string | null>(null);
  const [refRowSearch, setRefRowSearch] = useState('');

  // Reset search when a different row is opened
  const toggleRowExpand = useCallback((name: string) => {
    setExpandedModel(prev => {
      if (prev !== name) setRefRowSearch('');
      return prev === name ? null : name;
    });
  }, []);

  const handleSaveMappings = useCallback(async (overrideMappings?: Record<string, string>) => {
    const mappings = overrideMappings ?? modelMappings;
    try {
      await api.setConfig({
        avoidedSpendMap: JSON.stringify({ mappings, defaultReference }),
      });
      setMappingVersion((v) => v + 1); // re-fetch consumption with new mappings
    } catch { /* ignore — user will see stale data */ }
  }, [modelMappings, defaultReference]);

  const methodLabel: Record<string, string> = {
    mergedIntervals: 'Merged intervals (deduplicates concurrency)',
    sumDurations: 'Sum durations (may overcount concurrency)',
    tokenBased: 'Token-based (hardware-independent estimate)',
  };
  const activeMethod = consumptionData?.method ?? 'mergedIntervals';

  // ---- Pricing model helpers -----------------------------------------------
  const FRONTIER = ['openai', 'anthropic'];
  const filteredForMapping = useMemo(() => {
    const q = mappingSearch.toLowerCase();
    const matches = pricingModels.filter(
      (m) => m.input_cost_per_token && m.output_cost_per_token &&
        (!q || m.model_name.toLowerCase().includes(q) || (m.display_name ?? '').toLowerCase().includes(q))
    );
    const front = matches.filter((m) => FRONTIER.includes(m.provider ?? ''));
    const rest = matches.filter((m) => !FRONTIER.includes(m.provider ?? ''));
    return [...front, ...rest];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pricingModels, mappingSearch]);

  const filteredForWhatIf = useMemo(() => {
    const q = whatIfSearch.toLowerCase();
    const matches = pricingModels.filter(
      (m) => m.input_cost_per_token && m.output_cost_per_token &&
        (!q || m.model_name.toLowerCase().includes(q) || (m.display_name ?? '').toLowerCase().includes(q))
    );
    const front = matches.filter((m) => FRONTIER.includes(m.provider ?? ''));
    const rest = matches.filter((m) => !FRONTIER.includes(m.provider ?? ''));
    return [...front, ...rest];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pricingModels, whatIfSearch]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>

      {/* Currency chip + export */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 10 }}>
        {displayCurrency !== 'USD' && (
          <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim, padding: '3px 8px', background: CC.ink2, border: `1px solid ${CC.rule}` }}>
            {displayCurrency}
            {fxAsOf && <span style={{ color: CC.frostFaint, marginLeft: 5 }}>· as of {fxAsOf}</span>}
          </span>
        )}
        <button
          onClick={exportCSV}
          style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostSoft, background: CC.ink2, border: `1px solid ${CC.rule}`, padding: '4px 10px', cursor: 'pointer' }}
        >
          export csv ↓
        </button>
      </div>

      {/* Hardware not configured callout */}
      {noHardware && !loading && (
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '12px 16px', background: CC.ink2, borderLeft: `3px solid ${CC.amber}` }}>
          <span style={{ fontFamily: FONT.mono, fontSize: 10.5, color: CC.amber, textTransform: 'uppercase', letterSpacing: '0.1em', paddingTop: 1 }}>⚠ config</span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frostSoft }}>
              No GPU hardware configured — consumption will read $0.00 until you configure a device.
            </span>
            <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>
              Go to <strong style={{ color: CC.cyan }}>Settings → Hardware</strong> and select your GPU to enable real cost estimation.
            </span>
          </div>
        </div>
      )}

      {/* API error / placeholder fallback */}
      {apiError && !loading && (
        <div role="status" style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '12px 16px', background: CC.ink2, borderLeft: `3px solid ${CC.ruleSoft}` }}>
          <MockBadge title="placeholder" style={{ marginTop: 2 }} />
          <span style={{ fontFamily: FONT.mono, fontSize: 11.5, color: CC.frostSoft }}>
            Backend unavailable — showing placeholder data. Configure hardware and tariff in Settings to enable real cost estimation.
          </span>
        </div>
      )}

      {/* KPI Row — 5 cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5,1fr)', gap: 1, background: CC.rule, border: `1px solid ${CC.rule}` }}>
        {/* Consumption */}
        <div style={{ background: CC.ink1, padding: '16px 18px', position: 'relative' }}>
          <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 10 }}>consumption</Eyebrow>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 5 }}>
            <span style={{ fontFamily: FONT.mono, fontSize: 26, fontWeight: 600, color: CC.frost }}>{fmt$(kpiConsumption)}</span>
          </div>
          <EstimateBadge method={activeMethod} methodLabel={methodLabel} />
          <div style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim, marginTop: 8 }}>
            {OBS.RANGES[range].label} · <span style={{ color: CC.frostDim }}>{activeMethod}</span>
          </div>
        </div>

        {/* Energy */}
        <div style={{ background: CC.ink1, padding: '16px 18px', position: 'relative' }}>
          <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 10 }}>energy</Eyebrow>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 5 }}>
            <span style={{ fontFamily: FONT.mono, fontSize: 26, fontWeight: 600, color: CC.frost }}>
              {energyKwh >= 1 ? energyKwh.toFixed(2) : energyKwh.toFixed(4)}
            </span>
            <span style={{ fontFamily: FONT.mono, fontSize: 13, color: CC.frostFaint }}>kWh</span>
          </div>
          <EstimateBadge method={activeMethod} methodLabel={methodLabel} />
          <div style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim, marginTop: 8 }}>
            {(energyKwh * 3.6).toFixed(1)} MJ
          </div>
        </div>

        {/* Blended $/M */}
        <div style={{ background: CC.ink1, padding: '16px 18px' }}>
          <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 10 }}>blended rate</Eyebrow>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 5 }}>
            <span style={{ fontFamily: FONT.mono, fontSize: 26, fontWeight: 600, color: CC.frost }}>{fmt$(blendedPerM)}</span>
          </div>
          <div style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim, marginTop: 8 }}>per million tokens</div>
        </div>

        {/* Projected/mo */}
        <div style={{ background: CC.ink1, padding: '16px 18px' }}>
          <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 10 }}>projected / mo</Eyebrow>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 5 }}>
            <span style={{ fontFamily: FONT.mono, fontSize: 26, fontWeight: 600, color: CC.frost }}>{fmt$(projectedMonthly)}</span>
          </div>
          <div style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim, marginTop: 8 }}>at current rate</div>
        </div>

        {/* Carbon footprint */}
        <div style={{ background: CC.ink1, padding: '16px 18px' }}>
          <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 10 }}>carbon footprint</Eyebrow>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 5 }}>
            {energyKwh > 0 ? (
              <>
                <span style={{ fontFamily: FONT.mono, fontSize: 26, fontWeight: 600, color: CC.amber }}>
                  {carbonKg < 1 ? (carbonKg * 1000).toFixed(0) : carbonKg.toFixed(2)}
                </span>
                <span style={{ fontFamily: FONT.mono, fontSize: 13, color: CC.frostFaint }}>
                  {carbonKg < 1 ? 'gCO₂e' : 'kgCO₂e'}
                </span>
              </>
            ) : (
              <span style={{ fontFamily: FONT.mono, fontSize: 22, color: CC.frostDim }}>—</span>
            )}
          </div>
          <div style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim, marginTop: 8 }}>
            {gridIntensity} gCO₂/kWh · estimate
          </div>
        </div>
      </div>

      {/* Savings Callout */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 1, background: CC.rule, border: `1px solid ${CC.rule}`, borderLeft: `2px solid ${CC.green}` }}>
        <div style={{ background: CC.ink1, padding: '18px 22px' }}>
          <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 8 }}>local power cost <span style={{ color: CC.amber, fontWeight: 400 }}>· estimate</span></Eyebrow>
          <div style={{ fontFamily: FONT.mono, fontSize: 24, color: CC.frost }}>{fmt$(localCost)}</div>
        </div>
        <div style={{ background: CC.ink1, padding: '18px 22px' }}>
          <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 8 }}>equivalent hosted API <span style={{ color: CC.frostDim, fontWeight: 400 }}>· modelled</span></Eyebrow>
          <div style={{ fontFamily: FONT.mono, fontSize: 24, color: CC.frostSoft }}>{fmt$(hostedEquiv)}</div>
        </div>
        <div style={{ background: CC.ink1, padding: '18px 22px' }}>
          <Eyebrow style={{ color: CC.green, fontSize: 9.5, marginBottom: 8 }}>avoided spend</Eyebrow>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span style={{ fontFamily: FONT.mono, fontSize: 24, color: CC.green }}>{fmt$(avoidedSpend)}</span>
            <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.green }}>▼ {avoidedPercent.toFixed(0)}%</span>
          </div>
        </div>
      </div>

      {/* §01 Consumption over time */}
      <SectionHead num="01" title="Consumption over time" />
      <Panel
        title="COST PER BUCKET — LOCAL VS HOSTED EQUIVALENT"
        right={
          (clientHostedEquiv > 0 || hostedEquiv > 0) ? (
            <div style={{ display: 'flex', gap: 16, fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ display: 'inline-block', width: 12, height: 3, background: CC.cyanBright, borderRadius: 1 }} />
                local (substrate)
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ display: 'inline-block', width: 12, height: 2, background: '#a78bfa', borderRadius: 1, borderBottom: '1px dashed #a78bfa' }} />
                hosted equivalent
              </span>
            </div>
          ) : undefined
        }
      >
        <TimeChart
          data={chartDataWithHosted}
          valueKey="cost"
          range={range}
          height={216}
          color={CC.cyanBright}
          label="local"
          unit=""
          fmt={(v) => fmt$(v)}
          fmtX={(t) => OBS.fmtTime(t, range)}
          series2Key={clientHostedEquiv > 0 || hostedEquiv > 0 ? 'hostedCost' : undefined}
          color2="#a78bfa"
          label2="hosted"
          showDiff={true}
          diffLabel="avoided"
        />
      </Panel>

      {/* §02 By model */}
      <SectionHead num="02" title="By model" />
      <Panel pad={0}>
        <Table head={[
          { label: 'model' },
          { label: 'tokens', align: 'right' },
          { label: 'tok/kWh', align: 'right' },
          { label: '$/M (local)', align: 'right' },
          { label: '$/M (ref.)', align: 'right' },
          { label: 'share' },
          { label: '%', align: 'right' },
        ]}>
          {modelRows.map((row) => {
            const rowTokens = row.tokensIn + row.tokensOut;
            const localPerM = rowTokens > 0 ? (row.cost / (rowTokens / 1e6)) : 0;
            const refPerM   = rowTokens > 0 && row.referenceCost > 0 ? (row.referenceCost / (rowTokens / 1e6)) : 0;
            const tokPerKwh = row.energyKwh > 0 ? Math.round(rowTokens / row.energyKwh) : null;
            const sharePct = (rowTokens / totalAllTokens) * 100;
            const isExpanded = expandedModel === row.name;

            // Inline reference picker options (reuse filteredForMapping, filter by refRowSearch when this row is open)
            const refOpts = isExpanded
              ? filteredForMapping.filter(m => {
                  if (!refRowSearch) return true;
                  const q = refRowSearch.toLowerCase();
                  return m.model_name.toLowerCase().includes(q) || (m.display_name ?? '').toLowerCase().includes(q);
                })
              : [];

            return (
              <React.Fragment key={row.key}>
                <tr
                  key={row.key}
                  className="obs-tr"
                  style={{ cursor: 'pointer' }}
                  onClick={() => toggleRowExpand(row.name)}
                  title="Click to set reference model"
                >
                  <td style={td}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <ModelDot color={row.color} name={row.name} sub={row.sub} />
                      <span style={{ fontFamily: FONT.mono, fontSize: 10, color: isExpanded ? CC.cyan : CC.frostFaint, marginLeft: 2 }}>
                        {isExpanded ? '▾' : '▸'}
                      </span>
                    </div>
                  </td>
                  <td style={{ ...tdMono, textAlign: 'right' }}>{fmtNum(rowTokens)}</td>
                  <td style={{ ...tdMono, textAlign: 'right', color: tokPerKwh ? CC.frostSoft : CC.frostDim }}>
                    {tokPerKwh ? fmtNum(tokPerKwh) : '—'}
                  </td>
                  <td style={{ ...tdMono, textAlign: 'right', color: CC.frostFaint }}>{fmt$(localPerM)}</td>
                  <td style={{ ...tdMono, textAlign: 'right', color: CC.cyan }}>
                    {refPerM > 0 ? fmt$(refPerM) : (
                      <span style={{ color: CC.frostFaint, fontSize: 10 }}>set ref ↓</span>
                    )}
                  </td>
                  <td style={{ ...td, width: '20%' }}><BarRow value={sharePct} max={100} color={row.color} /></td>
                  <td style={{ ...tdMono, textAlign: 'right', color: CC.frostDim }}>{sharePct.toFixed(1)}%</td>
                </tr>

                {isExpanded && (
                  <tr key={row.key + '-ref'} style={{ background: CC.ink2 }}>
                    <td colSpan={7} style={{ padding: '10px 18px', borderBottom: `1px solid ${CC.ruleSoft}` }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                        <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>
                          Reference model for <strong style={{ color: CC.frostSoft }}>{row.name}</strong>:
                        </span>
                        <input
                          type="text"
                          placeholder="search OpenRouter models…"
                          value={refRowSearch}
                          onChange={(e) => setRefRowSearch(e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          style={{ background: CC.ink, color: CC.frost, border: `1px solid ${CC.rule}`, borderRadius: 'var(--radius-sm)', padding: '5px 9px', fontFamily: FONT.mono, fontSize: 11.5, width: 220 }}
                        />
                        <select
                          value={modelMappings[row.name] ?? ''}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            e.stopPropagation();
                            const nextMappings = { ...modelMappings, [row.name]: e.target.value };
                            setModelMappings(nextMappings);
                            handleSaveMappings(nextMappings);
                          }}
                          style={{ background: CC.ink, color: CC.frost, border: `1px solid ${CC.cyan}`, borderRadius: 'var(--radius-sm)', padding: '5px 9px', fontFamily: FONT.mono, fontSize: 11.5, cursor: 'pointer', minWidth: 260 }}
                        >
                          <option value="">— use default reference —</option>
                          {refOpts.map(m => (
                            <option key={m.model_name} value={m.model_name}>
                              {m.display_name ? `${m.display_name} (${m.model_name})` : m.model_name}
                            </option>
                          ))}
                        </select>
                        {modelMappings[row.name] && (
                          <span style={{ fontFamily: FONT.mono, fontSize: 10.5, color: CC.green }}>✓ saved</span>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </Table>
      </Panel>

      {/* §03 Per-model efficiency */}
      <SectionHead num="03" title="Per-model efficiency" />
      <Panel pad={0}>
        {!isRealMode || modelRows.length === 0 ? (
          <div style={{ padding: '14px 18px', fontFamily: FONT.mono, fontSize: 12, color: CC.frostDim }}>
            No local models detected yet. Data will appear once consumption is recorded.
          </div>
        ) : (
          <>
            <Table head={[
              { label: 'local model' },
              { label: 'reference' },
              { label: 'tok/kWh', align: 'right' },
              { label: 'local $/M', align: 'right' },
              { label: 'ref $/M', align: 'right' },
              { label: 'avoided', align: 'center' },
              { label: 'avoided $', align: 'right' },
            ]}>
              {modelRows.map((row) => {
                const rowTokens = row.tokensIn + row.tokensOut;
                const localPerM = rowTokens > 0 ? row.cost / (rowTokens / 1e6) : 0;
                const refPerM   = rowTokens > 0 && row.referenceCost > 0 ? row.referenceCost / (rowTokens / 1e6) : 0;
                const tokPerKwh = row.energyKwh > 0 ? Math.round(rowTokens / row.energyKwh) : null;
                const avoidPct  = Math.min(100, row.avoidancePct);
                const hasRef    = !!row.refModel;
                return (
                  <tr key={row.key} className="obs-tr">
                    <td style={td}><ModelDot color={row.color} name={row.name} /></td>
                    <td style={{ ...tdMono, color: CC.frostDim, fontSize: 11.5 }}>
                      {hasRef ? row.refModel : <span style={{ color: CC.frostFaint }}>—</span>}
                    </td>
                    <td style={{ ...tdMono, textAlign: 'right', color: tokPerKwh ? CC.frostSoft : CC.frostDim }}>
                      {tokPerKwh ? fmtNum(tokPerKwh) : '—'}
                    </td>
                    <td style={{ ...tdMono, textAlign: 'right', color: CC.frostFaint }}>{fmt$(localPerM)}</td>
                    <td style={{ ...tdMono, textAlign: 'right', color: CC.cyan }}>{refPerM > 0 ? fmt$(refPerM) : '—'}</td>
                    <td style={{ ...td, width: '18%' }}>
                      {avoidPct > 0 ? (
                        <div style={{ height: 6, background: CC.ink2, border: `1px solid ${CC.ruleSoft}` }}>
                          <div style={{ height: '100%', width: `${avoidPct}%`, background: CC.green }} />
                        </div>
                      ) : <span style={{ color: CC.frostFaint, fontFamily: FONT.mono, fontSize: 11 }}>—</span>}
                    </td>
                    <td style={{ ...tdMono, textAlign: 'right' }}>
                      {row.avoidanceUsd > 0
                        ? <span style={{ color: CC.green, fontWeight: 600 }}>{fmt$(row.avoidanceUsd)}</span>
                        : <span style={{ color: CC.frostFaint }}>—</span>}
                    </td>
                  </tr>
                );
              })}
            </Table>

            {/* Configure reference model mappings (collapsible) */}
            <MappingConfig
              modelRows={modelRows}
              filteredForMapping={filteredForMapping}
              mappingSearch={mappingSearch}
              setMappingSearch={setMappingSearch}
              modelMappings={modelMappings}
              setModelMappings={setModelMappings}
              defaultReference={defaultReference}
              setDefaultReference={setDefaultReference}
              handleSaveMappings={handleSaveMappings}
            />
          </>
        )}
      </Panel>

      {/* §04 What-if comparator */}
      <SectionHead num="04" title="What-if comparator" />
      <Panel>
        {/* Model picker row */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 20 }}>
          <span style={{ fontFamily: FONT.mono, fontSize: 13, color: CC.frostSoft }}>
            If every request this period had run on
          </span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <input
              type="text"
              placeholder="search models…"
              value={whatIfSearch}
              onChange={(e) => { setWhatIfSearch(e.target.value); setWhatIfModel(''); }}
              style={{ background: CC.ink2, color: CC.frost, border: `1px solid ${CC.rule}`, borderRadius: 'var(--radius-sm)', padding: '6px 10px', fontFamily: FONT.mono, fontSize: 12, width: 200 }}
            />
            <select
              value={whatIfModel}
              onChange={(e) => setWhatIfModel(e.target.value)}
              style={{ background: CC.ink2, color: CC.frost, border: `1px solid ${CC.rule}`, borderRadius: 'var(--radius-sm)', padding: '6px 10px', fontFamily: FONT.mono, fontSize: 12, cursor: 'pointer', width: 200 }}
            >
              <option value="">— select model —</option>
              {filteredForWhatIf.map(m => (
                <option key={m.model_name} value={m.model_name}>
                  {m.display_name || m.model_name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {whatIfPricing ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {/* Hosted bar */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frostSoft, minWidth: 160 }}>
                {whatIfPricing.modelLabel} (hosted)
              </span>
              <div style={{ flex: 1, height: 28, background: CC.ink2, border: `1px solid ${CC.ruleSoft}`, position: 'relative' }}>
                <div style={{ position: 'absolute', inset: 0, width: `${whatIfPricing.hostedBarPct}%`, background: '#1e3a5f' }} />
              </div>
              <span style={{ fontFamily: FONT.mono, fontSize: 13, fontWeight: 600, color: CC.frostSoft, minWidth: 80, textAlign: 'right' }}>
                {fmt$(whatIfPricing.hypothetical)}
              </span>
            </div>

            {/* Local bar */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frostSoft, minWidth: 160 }}>
                Substrate (local)
              </span>
              <div style={{ flex: 1, height: 28, background: CC.ink2, border: `1px solid ${CC.ruleSoft}`, position: 'relative' }}>
                <div style={{ position: 'absolute', inset: 0, width: `${whatIfPricing.localBarPct}%`, background: CC.cyan + '66' }} />
              </div>
              <span style={{ fontFamily: FONT.mono, fontSize: 13, fontWeight: 600, color: CC.cyan, minWidth: 80, textAlign: 'right' }}>
                {fmt$(localCost)}
              </span>
            </div>

            {/* Savings callout */}
            <div style={{ marginTop: 8, paddingTop: 12, borderTop: `1px solid ${CC.ruleSoft}`, display: 'flex', alignItems: 'baseline', gap: 10 }}>
              <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frostDim }}>
                {whatIfPricing.saving >= 0 ? 'you would have saved' : 'local costs more by'}
              </span>
              <span style={{ fontFamily: FONT.mono, fontSize: 22, fontWeight: 700, color: whatIfPricing.saving >= 0 ? CC.green : CC.rust }}>
                {fmt$(Math.abs(whatIfPricing.saving))}
              </span>
              <span style={{ fontFamily: FONT.mono, fontSize: 13, color: whatIfPricing.saving >= 0 ? CC.green : CC.rust }}>
                {whatIfPricing.saving >= 0 ? '▼' : '▲'} {Math.abs(whatIfPricing.savingPct).toFixed(0)}%
              </span>
            </div>
          </div>
        ) : (
          <div style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frostDim }}>
            {pricingModels.length === 0
              ? 'Pricing data unavailable — check Model Pricing in Settings.'
              : 'Select a frontier model above to compare against your local usage.'}
          </div>
        )}
      </Panel>

      {/* Hardware break-even tracker */}
      {(hardwareCapital > 0 || breakEvenPct !== null) && (
        <>
          <SectionHead num="05" title="Hardware break-even" />
          <Panel>
            {hardwareCapital <= 0 ? (
              <span style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frostDim }}>
                Set GPU capital cost in <strong style={{ color: CC.cyan }}>Settings → Hardware</strong> to track break-even.
              </span>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 1, background: CC.rule }}>
                  <div style={{ background: CC.ink1, padding: '14px 18px' }}>
                    <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 6 }}>capital cost</Eyebrow>
                    <div style={{ fontFamily: FONT.mono, fontSize: 20, color: CC.frost }}>{fmt$(hardwareCapital)}</div>
                  </div>
                  <div style={{ background: CC.ink1, padding: '14px 18px' }}>
                    <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 6 }}>avoided (this window)</Eyebrow>
                    <div style={{ fontFamily: FONT.mono, fontSize: 20, color: CC.green }}>{fmt$(avoidedSpend)}</div>
                  </div>
                  <div style={{ background: CC.ink1, padding: '14px 18px' }}>
                    <Eyebrow style={{ color: CC.frostFaint, fontSize: 9.5, marginBottom: 6 }}>break-even progress</Eyebrow>
                    <div style={{ fontFamily: FONT.mono, fontSize: 20, color: CC.cyan }}>
                      {breakEvenPct !== null ? `${breakEvenPct.toFixed(1)}%` : '—'}
                    </div>
                  </div>
                </div>
                {breakEvenPct !== null && (
                  <div style={{ height: 6, background: CC.ink2, border: `1px solid ${CC.rule}` }}>
                    <div style={{ height: '100%', width: `${Math.min(100, breakEvenPct)}%`, background: CC.cyan }} />
                  </div>
                )}
              </div>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}

// ---- EstimateBadge: amber "estimate" chip with tooltip on hover ----

// ---- MappingConfig: collapsible reference model configuration inside §03 ----

interface MappingConfigProps {
  modelRows: { key: string; color: string; name: string }[];
  filteredForMapping: import('../lib/api').ModelPricingEntry[];
  mappingSearch: string;
  setMappingSearch: (v: string) => void;
  modelMappings: Record<string, string>;
  setModelMappings: (fn: (prev: Record<string, string>) => Record<string, string>) => void;
  defaultReference: string;
  setDefaultReference: (v: string) => void;
  handleSaveMappings: () => void;
}

function MappingConfig({
  modelRows, filteredForMapping, mappingSearch, setMappingSearch,
  modelMappings, setModelMappings, defaultReference, setDefaultReference, handleSaveMappings,
}: MappingConfigProps) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ borderTop: `1px solid ${CC.ruleSoft}` }}>
      <button
        onClick={() => setOpen(o => !o)}
        style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: '10px 18px', background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'left' }}
      >
        <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
          {open ? '▾' : '▸'} configure reference models
        </span>
      </button>
      {open && (
        <div style={{ padding: '12px 18px 18px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim, lineHeight: 1.6 }}>
            Map each local model to a hosted reference to calculate avoided spend. The default fallback applies to any unmapped model.
          </span>
          <input
            type="text" placeholder="Search reference models…" value={mappingSearch}
            onChange={(e) => setMappingSearch(e.target.value)}
            style={{ background: CC.ink2, color: CC.frost, border: `1px solid ${CC.rule}`, borderRadius: 'var(--radius-sm)', padding: '6px 10px', fontFamily: FONT.mono, fontSize: 12, maxWidth: 280 }}
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, paddingBottom: 10, borderBottom: `1px solid ${CC.ruleSoft}` }}>
            <span style={{ fontFamily: FONT.mono, fontSize: 11.5, color: CC.frostSoft, minWidth: 180 }}>default reference</span>
            <select value={defaultReference} onChange={(e) => setDefaultReference(e.target.value)}
              style={{ flex: 1, maxWidth: 320, background: CC.ink2, color: CC.frost, border: `1px solid ${CC.rule}`, borderRadius: 'var(--radius-sm)', padding: '6px 10px', fontFamily: FONT.mono, fontSize: 12 }}
            >
              <option value="">— none (no fallback) —</option>
              {filteredForMapping.map(m => (
                <option key={m.model_name} value={m.model_name}>
                  {m.display_name ? `${m.display_name} (${m.model_name})` : m.model_name}
                </option>
              ))}
            </select>
          </div>
          {modelRows.map((row) => (
            <div key={row.key} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <ModelDot color={row.color} name={row.name} />
              <span style={{ fontFamily: FONT.mono, fontSize: 11.5, color: CC.frostSoft, minWidth: 180, flex: 1 }}>{row.name}</span>
              <select value={modelMappings[row.name] ?? ''} onChange={(e) => setModelMappings(prev => ({ ...prev, [row.name]: e.target.value }))}
                style={{ flex: 1, maxWidth: 320, background: CC.ink2, color: CC.frost, border: `1px solid ${CC.rule}`, borderRadius: 'var(--radius-sm)', padding: '6px 10px', fontFamily: FONT.mono, fontSize: 12 }}
              >
                <option value="">— use default —</option>
                {filteredForMapping.map(m => (
                  <option key={m.model_name} value={m.model_name}>
                    {m.display_name ? `${m.display_name} (${m.model_name})` : m.model_name}
                  </option>
                ))}
              </select>
            </div>
          ))}
          <div>
            <button onClick={handleSaveMappings}
              style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.ink, background: CC.cyan, border: 'none', padding: '7px 18px', borderRadius: 'var(--radius-sm)', cursor: 'pointer', fontWeight: 600 }}
            >
              save mappings
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function EstimateBadge({ method, methodLabel }: { method: string; methodLabel: Record<string, string> }) {
  const [show, setShow] = useState(false);
  return (
    <div
      style={{ position: 'absolute', top: 12, right: 12, display: 'inline-flex' }}
      onMouseEnter={() => setShow(true)}
      onMouseLeave={() => setShow(false)}
    >
      <span style={{ fontFamily: FONT.mono, fontSize: 9, color: CC.amber, border: `1px solid ${CC.amber}`, padding: '1px 5px', letterSpacing: '0.08em', cursor: 'help', opacity: 0.8 }}>
        ESTIMATE
      </span>
      {show && (
        <div style={{
          position: 'absolute', top: '100%', right: 0, marginTop: 4, zIndex: 10,
          background: CC.ink2, border: `1px solid ${CC.rule}`, padding: '8px 12px',
          fontFamily: FONT.mono, fontSize: 11, color: CC.frostSoft, whiteSpace: 'nowrap', maxWidth: 280,
        }}>
          {methodLabel[method] || method}.<br />
          Power draw from configured hardware × tariff.
        </div>
      )}
    </div>
  );
}
