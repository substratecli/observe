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
            fontFamily: FONT.mono,
            fontSize: size * 0.52,
            textTransform: 'uppercase',
            letterSpacing: '0.18em',
            color: CC.cyan,
            fontWeight: 600,
          }}
        >
          {sub}
        </span>
      )}
    </div>
  );
}
