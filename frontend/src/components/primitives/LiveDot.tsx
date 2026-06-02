import { CC, FONT } from '../../lib/tokens';

/* ---- live dot ---- */
export interface LiveDotProps {
  on: boolean;
}

export default function LiveDot({ on }: LiveDotProps) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 7,
        fontFamily: FONT.mono,
        fontSize: 11,
        textTransform: 'uppercase',
        letterSpacing: '0.12em',
        color: on ? CC.green : CC.frostFaint,
        fontWeight: 600,
      }}
    >
      <span
        className={on ? 'obs-pulse' : ''}
        style={{
          width: 7,
          height: 7,
          borderRadius: '50%',
          background: on ? CC.green : CC.frostDim,
        }}
      ></span>
      {on ? 'live' : 'paused'}
    </span>
  );
}
