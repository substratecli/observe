/* ============================================================
   Substrate Observe — Settings tabs barrel export.
   Re-exports all tab components and the main SettingsScreen.
   ============================================================ */

export { default as ConnectionTab } from './ConnectionTab';
export { default as HardwareTab } from './HardwareTab';
export { default as EnergyTab } from './EnergyTab';
export { default as CostCurrencyTab } from './CostCurrencyTab';
export { default as ModelPricingTab } from './ModelPricingTab';
export { default as EstimationTab } from './EstimationTab';

// Export config key interfaces for type safety in SettingsScreen.
export type { ConnectionValues } from './ConnectionTab';
export type { HardwareValues } from './HardwareTab';
export type { EnergyValues } from './EnergyTab';
export type { CostCurrencyValues } from './CostCurrencyTab';
export type { ModelPricingValues } from './ModelPricingTab';
export type { EstimationValues } from './EstimationTab';
