/* ============================================================
   Substrate Observe — design tokens (TS)
   Mirrors the prototype's `CC` object, but every value is a
   CSS custom-property reference from styles/substrate.css.
   No hardcoded hex in components or charts — colours flow from
   the design system. visx/SVG fills & strokes accept var(--…).
   ============================================================ */

export const CC = {
  cyan: 'var(--cyan)',
  cyanBright: 'var(--cyan-bright)',
  cyanDeep: 'var(--cyan-deep)',
  cyanGlow: 'var(--cyan-glow)',
  frost: 'var(--frost)',
  frostSoft: 'var(--frost-soft)',
  frostFaint: 'var(--frost-faint)',
  frostDim: 'var(--frost-dim)',
  rule: 'var(--rule)',
  ruleSoft: 'var(--rule-soft)',
  ink: 'var(--ink)',
  ink1: 'var(--ink-1)',
  ink2: 'var(--ink-2)',
  ink3: 'var(--ink-3)',
  rust: 'var(--rust)',
  green: 'var(--green)',
  amber: 'var(--amber)',
  steel: 'var(--steel)',
} as const;

/* Per-model accent palette (chart series) — token references. */
export const MODEL_COLORS = [
  'var(--cyan)',
  'var(--model-1)',
  'var(--green)',
  'var(--amber)',
  'var(--model-2)',
  'var(--rust)',
] as const;

/* Font family tokens. */
export const FONT = {
  display: 'var(--font-display)',
  ui: 'var(--font-ui)',
  mono: 'var(--font-mono)',
} as const;

/* Motion easing token. */
export const EASE = 'var(--ease)';

export type TokenColor = (typeof CC)[keyof typeof CC];
