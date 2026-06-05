/* ============================================================
   Substrate Observe — App shell + routing.
   Keeps react-router for the 7 prototype routes; global range / live /
   drill state lives in <AppProvider> (see app/AppContext).
   ============================================================ */
import {
  BrowserRouter,
  Routes,
  Route,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import Sidebar, { type RouteId } from './components/Sidebar';
import Topbar from './components/Topbar';
import Onboarding from './components/Onboarding';
import { AppProvider, useApp } from './app/AppContext';
import { ConnectionProvider } from './app/ConnectionContext';
import OverviewScreen from './screens/OverviewScreen';
import LiveScreen from './screens/LiveScreen';
import ModelsScreen from './screens/ModelsScreen';
import SessionHistoryScreen from './screens/SessionHistoryScreen';
import JobsScreen from './screens/JobsScreen';
import ToolsScreen from './screens/ToolsScreen';
import CostsScreen from './screens/CostsScreen';
import SettingsScreen from './screens/SettingsScreen';
import type { RangeKey } from './lib/mockData';

const ROUTE_PATH: Record<RouteId, string> = {
  overview: '/',
  live: '/live',
  models: '/models',
  sessions: '/sessions',
  jobs: '/jobs',
  tools: '/tools',
  costs: '/costs',
  settings: '/settings',
};

const PATH_ROUTE: Record<string, RouteId> = Object.fromEntries(
  Object.entries(ROUTE_PATH).map(([id, path]) => [path, id as RouteId]),
) as Record<string, RouteId>;

const TITLES: Record<RouteId, [crumb: string, title: string]> = {
  overview: ['monitor', 'Overview'],
  live: ['monitor', 'Live stream'],
  models: ['analyze', 'Models'],
  sessions: ['analyze', 'Session history'],
  jobs: ['analyze', 'Job history'],
  tools: ['analyze', 'Tool usage'],
  costs: ['account', 'Costs & consumption'],
  settings: ['account', 'Config & changes'],
};

function Shell() {
  const location = useLocation();
  const navigate = useNavigate();
  const { range, setRange, live, toggleLive, setOpenJob } = useApp();

  const route: RouteId = PATH_ROUTE[location.pathname] ?? 'overview';
  const [crumb, title] = TITLES[route];
  const showLive = route === 'live';

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '236px 1fr', minHeight: '100vh' }}>
      <Sidebar
        route={route}
        onNav={(r) => {
          setOpenJob(null);
          navigate(ROUTE_PATH[r]);
        }}
      />
      <main className="substrate" style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <Topbar
          title={title}
          crumb={crumb}
          range={range}
          onRange={(r) => setRange(r as RangeKey)}
          live={live}
          onToggleLive={toggleLive}
          showLive={showLive}
        />
        <div style={{ padding: '28px 28px 64px', flex: 1 }}>
          <Onboarding />
          <div key={route + (showLive ? '' : range)}>
            <Routes>
              <Route path="/" element={<OverviewScreen />} />
              <Route path="/live" element={<LiveScreen />} />
              <Route path="/models" element={<ModelsScreen />} />
              <Route path="/sessions" element={<SessionHistoryScreen />} />
              <Route path="/jobs" element={<JobsScreen />} />
              <Route path="/tools" element={<ToolsScreen />} />
              <Route path="/costs" element={<CostsScreen />} />
              <Route path="/settings" element={<SettingsScreen />} />
              <Route path="*" element={<OverviewScreen />} />
            </Routes>
          </div>
        </div>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <ConnectionProvider>
          <Shell />
        </ConnectionProvider>
      </AppProvider>
    </BrowserRouter>
  );
}
