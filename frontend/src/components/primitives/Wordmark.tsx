import { CC, FONT } from '../../lib/tokens';

/* ---- the mark ---- */
export interface WordmarkProps {
  size?: number;
  sub?: string;
}

export default function Wordmark({ size = 18, sub = 'observe' }: WordmarkProps) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
      <span className="wm" style={{ fontSize: size }}>
        <span>substrate</span>
        <span className="cur blink"></span>
      </span>
      {sub && (
        <span
          style={{
            fontFamily: FONT.display,
            fontSize: size,
            fontWeight: 600,
            letterSpacing: '-0.015em',
            color: CC.cyan,
          }}
        >
          {sub}
        </span>
      )}
    </div>
  );
}
