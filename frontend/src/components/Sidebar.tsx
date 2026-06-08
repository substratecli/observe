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
    items: [['models', 'Models'], ['sessions', 'Sessions'], ['jobs', 'Jobs'], ['tools', 'Tool Usage']],
  },
  {
    h: 'account',
    items: [['costs', 'Costs & Consumption'], ['settings', 'Settings']],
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
      <div
        style={{
          height: 60,
          padding: '0 20px',
          borderBottom: `1px solid ${CC.rule}`,
          display: 'flex',
          alignItems: 'center',
        }}
      >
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
    </aside>
  );
}
