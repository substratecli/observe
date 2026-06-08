/* ============================================================
   Substrate Observe — internal chart hooks & helpers (shared).
   Not part of the public barrel; consumed by the primitives.
   ============================================================ */
import { useLayoutEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';

/** Default x-axis time formatter (hh:mm), used when no `fmtX` prop given. */
export function defaultFmtTime(t: number): string {
  const d = new Date(t);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return hh + ':' + mm;
}

/** Signature charts accept for x-axis time labels (matches OBS.fmtTime). */
export type FmtTime = (t: number, range: string) => string;

/**
 * Responsive width measurement via ResizeObserver.
 * Returns a ref to attach to a block element and its current px width.
 */
export function useMeasure<T extends HTMLElement = HTMLDivElement>(): [
  MutableRefObject<T | null>,
  number,
] {
  const ref = useRef<T | null>(null);
  const [w, setW] = useState(640);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) setW(Math.max(120, e.contentRect.width));
    });
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** Hover hook for x-indexed series: nearest index under the cursor. */
export function useHoverIndex(
  plotW: number,
  padL: number,
  count: number,
): [
  number | null,
  (e: React.MouseEvent<SVGSVGElement>) => void,
  () => void,
] {
  const [idx, setIdx] = useState<number | null>(null);
  const onMove = (e: React.MouseEvent<SVGSVGElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left - padL;
    const i = Math.round((x / plotW) * (count - 1));
    setIdx(Math.max(0, Math.min(count - 1, i)));
  };
  return [idx, onMove, () => setIdx(null)];
}
