import { CC, FONT } from '../lib/tokens';
import LiveDot from './primitives/LiveDot';
import Segmented from './primitives/Segmented';

const RANGE_OPTIONS = [
  { value: '1h', label: '1h' },
  { value: '24h', label: '24h' },
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' },
] as const;

export interface TopbarProps {
  title: string;
  crumb: string;
  range: string;
  onRange: (value: string) => void;
  live: boolean;
  onToggleLive: () => void;
  showLive: boolean;
}

export default function Topbar({
  title,
  crumb,
  range,
  onRange,
  live,
  onToggleLive,
  showLive,
}: TopbarProps) {
  return (
    <header
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 30,
        height: 60,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 16,
        padding: '0 28px',
        borderBottom: `1px solid ${CC.rule}`,
        background: 'rgba(5,9,17,0.86)',
        backdropFilter: 'blur(10px)',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <div
          style={{
            fontFamily: FONT.mono,
            fontSize: 10.5,
            textTransform: 'uppercase',
            letterSpacing: '0.14em',
            color: CC.frostDim,
          }}
        >
          {crumb}
        </div>
        <h1
          style={{
            fontFamily: FONT.display,
            fontSize: 22,
            fontWeight: 700,
            letterSpacing: '-0.03em',
            color: CC.frost,
            margin: 0,
            lineHeight: 1,
          }}
        >
          {title}
        </h1>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        {showLive && (
          <button
            onClick={onToggleLive}
            style={{
              background: 'transparent',
              border: `1px solid ${live ? CC.green : CC.rule}`,
              padding: '7px 12px',
              cursor: 'pointer',
            }}
          >
            <LiveDot on={live} />
          </button>
        )}
        <Segmented options={RANGE_OPTIONS} value={range} onChange={onRange} />
      </div>
    </header>
  );
}
