import type { CSSProperties } from 'react';
import { CC, FONT } from '../../lib/tokens';

/* ============================================================
   VRAMBadge — shows the source of VRAM data on dashboard widgets.
   
   "native" = detected via nvidia-smi/rocm-smi (subtle cyan).
   Empty/unknown = no native GPU tool found or data unavailable.
   ============================================================ */
export interface VRAMBadgeProps {
  /** Source string: "native", "exporter", etc. */
  source?: string;
  size?: 'sm' | 'md';
  style?: CSSProperties;
}

const SIZE_STYLES = {
  sm: { fontSize: 7.5, padding: '1px 3px', letterSpacing: '0.14em' },
  md: { fontSize: 8.5, padding: '2px 5px', letterSpacing: '0.12em' },
} as const;

export default function VRAMBadge({
  source = '',
  size = 'sm',
  style,
}: VRAMBadgeProps) {
  const isNative = source === 'native';
  
  return (
    <span
      title={isNative ? 'VRAM detected via native GPU tool (nvidia-smi/rocm-smi)' : undefined}
      style={{
        fontFamily: FONT.mono,
        fontSize: SIZE_STYLES[size].fontSize,
        lineHeight: 1,
        letterSpacing: SIZE_STYLES[size].letterSpacing,
        textTransform: 'uppercase',
        color: isNative ? CC.cyan : CC.frostFaint,
        border: `1px solid ${isNative ? CC.cyan + '60' : CC.rule}`,
        borderRadius: 'var(--radius-sm)',
        padding: SIZE_STYLES[size].padding,
        opacity: isNative ? 0.85 : 0.5,
        whiteSpace: 'nowrap',
        ...style,
      }}
    >
      {isNative ? 'GPU native' : source || '—'}
    </span>
  );
}
