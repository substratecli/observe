import type { CSSProperties } from 'react';
import { CC, FONT } from '../../lib/tokens';

/* ============================================================
   MockBadge — marks a widget that is rendering placeholder data because no
   LiteLLM/Prometheus source exists for it yet (per the Data-Source Mapping in
   docs/implementation-plan.md). Real widgets must NEVER carry this badge.
   ============================================================ */
export interface MockBadgeProps {
  /** Short reason shown on hover (e.g. "no LiteLLM source — local GPU metric"). */
  title?: string;
  style?: CSSProperties;
}

export default function MockBadge({
  title = 'placeholder data — no live source yet',
  style,
}: MockBadgeProps) {
  return (
    <span
      title={title}
      style={{
        fontFamily: FONT.mono,
        fontSize: 8.5,
        lineHeight: 1,
        letterSpacing: '0.12em',
        textTransform: 'uppercase',
        color: CC.amber,
        border: `1px solid ${CC.amber}`,
        borderRadius: 'var(--radius-sm)',
        padding: '2px 4px',
        opacity: 0.85,
        whiteSpace: 'nowrap',
        ...style,
      }}
    >
      mock
    </span>
  );
}
