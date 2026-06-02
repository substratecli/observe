import type { CSSProperties, ReactNode } from 'react';
import { CC, FONT } from '../../lib/tokens';

/* ---- eyebrow micro-label ---- */
export interface EyebrowProps {
  children: ReactNode;
  color?: string;
  style?: CSSProperties;
}

export default function Eyebrow({ children, color = CC.cyan, style }: EyebrowProps) {
  return (
    <div
      style={{
        fontFamily: FONT.mono,
        fontSize: 10.5,
        textTransform: 'uppercase',
        letterSpacing: '0.16em',
        color,
        fontWeight: 600,
        ...style,
      }}
    >
      {children}
    </div>
  );
}
