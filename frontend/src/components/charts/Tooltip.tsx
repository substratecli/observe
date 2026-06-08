/* ============================================================
   Substrate Observe — Tooltip
   Shared floating label. Flips to the left side when the anchor x
   passes 62% of the container width. Ported from charts.jsx.
   ============================================================ */
import type { CSSProperties, ReactNode } from 'react';
import { CC } from '../../lib/tokens';

export interface TooltipProps {
  /** Anchor x position (px from container left). */
  x: number;
  /** Container width (px) — used to decide flip side. */
  containerW: number;
  /** Top offset (px). */
  top?: number;
  children: ReactNode;
}

/** Muted time/heading row inside a tooltip. */
export const ttipTime: CSSProperties = {
  color: CC.frostFaint,
  fontSize: 10,
  marginBottom: 5,
  letterSpacing: '0.04em',
};

/** Label / value row inside a tooltip. */
export const ttipRow: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  gap: 16,
  lineHeight: 1.6,
};

export default function Tooltip({ x, containerW, top = 8, children }: TooltipProps) {
  const flip = x > containerW * 0.62;
  return (
    <div
      style={{
        position: 'absolute',
        top,
        left: flip ? undefined : x + 12,
        right: flip ? containerW - x + 12 : undefined,
        background: CC.ink,
        border: `1px solid ${CC.rule}`,
        padding: '7px 10px',
        pointerEvents: 'none',
        fontFamily: 'var(--font-mono)',
        fontSize: 11,
        color: CC.frost,
        zIndex: 20,
        minWidth: 96,
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </div>
  );
}
