/* ============================================================
   useResizeObserver — returns a ref + live content width.
   Used by SVG components that need to fill their container
   (WallRibbon, TokenStream, TraceWaterfall).
   ============================================================ */
import { useState, useRef, useEffect, type RefObject } from 'react';

export function useResizeObserver<T extends Element = HTMLDivElement>(): [
  RefObject<T>,
  number,
] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Seed with current width immediately.
    setWidth(el.getBoundingClientRect().width);
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return [ref, width];
}
