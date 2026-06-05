import { CC, FONT } from '../lib/tokens';
import Wordmark from './primitives/Wordmark';
import Eyebrow from './primitives/Eyebrow';

export type RouteId =
  | 'overview'
  | 'live'
  | 'models'
  | 'sessions'
  | 'jobs'
  | 'tools'
  | 'costs'
  | 'settings';

export interface SidebarProps {
  route: RouteId;
  onNav: (id: RouteId) => void;
}

interface NavGroup {
  h: string;
  items: ReadonlyArray<[RouteId, string]>;
}

const GROUPS: ReadonlyArray<NavGroup> = [
  { h: 'monitor', items: [['overview', 'Overview'], ['live', 'Live Stream']] },
  {
    h: 'analyze',
    items: [['models', 'Models'], ['sessions', 'Session History'], ['jobs', 'Job History'], ['tools', 'Tool Usage']],
  },
  {
    h: 'account',
    items: [['costs', 'Costs & Consumption'], ['settings', 'Config & Changes']],
  },
];

export default function Sidebar({ route, onNav }: SidebarProps) {
  return (
    <aside
      style={{
        borderRight: `1px solid ${CC.rule}`,
        background: CC.ink,
        display: 'flex',
        flexDirection: 'column',
        height: '100vh',
        position: 'sticky',
        top: 0,
      }}
    >
      <div style={{ padding: '20px 20px 18px', borderBottom: `1px solid ${CC.rule}` }}>
        <Wordmark size={18} />
      </div>
      <nav style={{ padding: '18px 12px', flex: 1, overflowY: 'auto' }}>
        {GROUPS.map((g) => (
          <div key={g.h} style={{ marginBottom: 22 }}>
            <Eyebrow style={{ padding: '0 8px', marginBottom: 8, fontSize: 9.5 }}>{g.h}</Eyebrow>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {g.items.map(([id, label]) => {
                const active = route === id;
                return (
                  <li key={id}>
                    <button
                      onClick={() => onNav(id)}
                      className="obs-nav"
                      style={{
                        display: 'block',
                        width: '100%',
                        textAlign: 'left',
                        background: active ? CC.ink1 : 'transparent',
                        color: active ? CC.cyan : CC.frostSoft,
                        border: 'none',
                        borderLeft: active
                          ? `1px solid ${CC.cyan}`
                          : '1px solid transparent',
                        padding: '8px 14px',
                        cursor: 'pointer',
                        fontFamily: FONT.ui,
                        fontSize: 14,
                        fontWeight: active ? 500 : 400,
                        letterSpacing: '-0.005em',
                        transition: 'color .12s, background .12s',
                      }}
                    >
                      {label}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
      <div
        style={{
          padding: '14px 20px',
          borderTop: `1px solid ${CC.rule}`,
          display: 'flex',
          alignItems: 'center',
          gap: 10,
        }}
      >
        <span
          style={{
            width: 28,
            height: 28,
            border: `1px solid ${CC.rule}`,
            background: CC.ink2,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontFamily: FONT.mono,
            fontSize: 12,
            color: CC.cyan,
            fontWeight: 600,
          }}
        >
          mo
        </span>
        <div style={{ lineHeight: 1.3, minWidth: 0 }}>
          <div style={{ fontFamily: FONT.mono, fontSize: 12, color: CC.frost }}>m.okafor</div>
          <div style={{ fontFamily: FONT.mono, fontSize: 10.5, color: CC.frostDim }}>
            acme-platform
          </div>
        </div>
      </div>
    </aside>
  );
}
