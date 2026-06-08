/* ============================================================
   Substrate Observe — shared number formatters
   Ported verbatim from the prototype's charts.jsx so charts and
   screens share identical numeric output. fmtTime lives in
   mockData.ts and is injected into charts as a prop (`fmtX`) to
   avoid coupling the primitives to the mock data layer.
   ============================================================ */

/** Round `v` up to a "nice" axis maximum (1/2/5 × 10ⁿ). */
export function niceMax(v: number): number {
  if (v <= 0) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / mag;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * mag;
}

/** Compact numeric formatter: 1.23B / 4.56M / 7.8k / 123 / 12.3 / 1.23. */
export function fmtNum(n: number | null | undefined): string {
  if (n == null || isNaN(n)) return '—';
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return (n / 1e3).toFixed(1) + 'k';
  if (a >= 100) return Math.round(n).toString();
  if (a >= 10) return n.toFixed(1);
  return n.toFixed(2);
}

/** Integer formatter with thousands separators (en-US). */
export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}
