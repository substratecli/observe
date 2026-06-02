import { CC, FONT } from '../../lib/tokens';

export type StatusKind = 'ok' | 'error' | 'timeout' | 'running' | 'queued';

/* ---- status pill ---- */
export interface StatusProps {
  s: StatusKind | string;
}

const MAP: Record<string, [string, string]> = {
  ok: [CC.green, '✓ ok'],
  error: [CC.rust, '✗ error'],
  timeout: [CC.amber, '⚠ timeout'],
  running: [CC.cyan, '● running'],
  queued: [CC.frostFaint, '· queued'],
};

export default function Status({ s }: StatusProps) {
  const [c, t] = MAP[s] || [CC.frostFaint, s];
  return (
    <span
      style={{
        fontFamily: FONT.mono,
        fontSize: 11,
        color: c,
        fontWeight: 600,
        whiteSpace: 'nowrap',
      }}
    >
      {t}
    </span>
  );
}
