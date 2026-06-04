import type { ReactNode } from 'react';
import { CC, FONT } from '../../lib/tokens';
import VRAMBadge from '../primitives/VRAMBadge';
import Eyebrow from '../primitives/Eyebrow';

/* ============================================================
   VRAMCard — metric card for displaying aggregated VRAM stats.
   
   Shows avg VRAM as the primary value with max and GPU count as
   secondary info. Uses the same layout pattern as Kpi but is
   purpose-built for VRAM display on Models/Cost screens.
   ============================================================ */
export interface VRAMCardProps {
  /** Average VRAM in GB across recent request_logs. */
  avg: number;
  /** Maximum VRAM observed in the window. */
  max: number;
  /** Number of GPUs (MVP always returns 1 from native detection). */
  count?: number;
  /** Source string for badge: "native", "exporter", etc. */
  source?: string;
  label?: ReactNode;
}

export default function VRAMCard({
  avg,
  max,
  count = 1,
  source = '',
  label = 'VRAM in use',
}: VRAMCardProps) {
  return (
    <div
      style={{
        background: CC.ink1,
        border: `1px solid ${CC.rule}`,
        padding: '16px 18px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        minWidth: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <Eyebrow style={{ color: CC.frostFaint, fontSize: 10 }}>{label}</Eyebrow>
        <VRAMBadge source={source} />
      </div>

      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
        <span
          style={{
            fontFamily: FONT.mono,
            fontSize: 30,
            fontWeight: 600,
            color: CC.cyan,
            letterSpacing: '-0.01em',
            lineHeight: 1,
          }}
        >
          {avg.toFixed(1)}
        </span>
        <span style={{ fontFamily: FONT.mono, fontSize: 13, color: CC.frostFaint }}>GB</span>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {count > 0 && (
          <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostFaint }}>
            Max {max.toFixed(1)} GB · {count} GPU{count > 1 ? 's' : ''}
          </span>
        )}
      </div>
    </div>
  );
}
