import type { ReactNode } from 'react';
import { CC, FONT } from '../../lib/tokens';

/* ---- model dot ---- */
export interface ModelDotProps {
  color: string;
  name: ReactNode;
  sub?: ReactNode;
}

export default function ModelDot({ color, name, sub }: ModelDotProps) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
      <span style={{ width: 9, height: 9, background: color, flexShrink: 0 }}></span>
      <span
        style={{
          fontFamily: FONT.mono,
          fontSize: 12.5,
          color: CC.frost,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {name}
      </span>
      {sub && (
        <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>{sub}</span>
      )}
    </div>
  );
}
