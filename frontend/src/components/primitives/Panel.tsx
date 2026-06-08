import type { CSSProperties, ReactNode } from 'react';
import { CC, FONT } from '../../lib/tokens';
import Eyebrow from './Eyebrow';

/* ---- panel: bordered surface with header ---- */
export interface PanelProps {
  title?: ReactNode;
  right?: ReactNode;
  num?: ReactNode;
  children?: ReactNode;
  pad?: number;
  style?: CSSProperties;
  bodyStyle?: CSSProperties;
  accent?: boolean;
}

export default function Panel({
  title,
  right,
  num,
  children,
  pad = 24,
  style,
  bodyStyle,
  accent = false,
}: PanelProps) {
  return (
    <section
      style={{
        background: CC.ink1,
        border: `1px solid ${CC.rule}`,
        borderLeft: accent ? `2px solid ${CC.cyan}` : `1px solid ${CC.rule}`,
        ...style,
      }}
    >
      {(title || right) && (
        <header
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: `14px ${pad}px`,
            borderBottom: `1px solid ${CC.rule}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
            {num && (
              <span
                style={{
                  fontFamily: FONT.mono,
                  fontSize: 11,
                  color: CC.frostDim,
                  letterSpacing: '0.08em',
                }}
              >
                {num}
              </span>
            )}
            <Eyebrow>{title}</Eyebrow>
          </div>
          {right}
        </header>
      )}
      <div style={{ padding: pad, ...bodyStyle }}>{children}</div>
    </section>
  );
}
