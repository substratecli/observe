/* ============================================================
   Substrate Observe — App controller context.
   Owns the global time range, the live-stream toggle + 1 Hz tick
   buffer, the recent-request feed, and the drill-in (open job) state.
   Screens consume this via the useApp() hook instead of prop-drilling.
   ============================================================ */
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router-dom';
import {
  liveTick,
  recentJobs,
  makeJob,
  rand,
  type RangeKey,
  type Job,
  type LivePoint,
} from '../lib/mockData';
import type { RouteId } from '../components/Sidebar';

const ROUTE_PATH: Record<RouteId, string> = {
  overview: '/',
  live: '/live',
  models: '/models',
  jobs: '/jobs',
  tools: '/tools',
  costs: '/costs',
  settings: '/settings',
};

function seedLiveBuf(n: number): LivePoint[] {
  const buf: LivePoint[] = [];
  let prev: LivePoint | null = null;
  for (let i = 0; i < n; i++) {
    prev = liveTick(prev);
    buf.push(prev);
  }
  return buf;
}

export interface AppState {
  range: RangeKey;
  setRange: (r: RangeKey) => void;
  live: boolean;
  toggleLive: () => void;
  liveBuf: LivePoint[];
  feed: Job[];
  openJob: Job | null;
  setOpenJob: (j: Job | null) => void;
  /** Navigate to a route, optionally opening a job in the Job history drawer. */
  drill: (route: RouteId, job?: Job | null) => void;
}

const Ctx = createContext<AppState | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [range, setRange] = useState<RangeKey>('1h');
  const [live, setLive] = useState(true);
  const [liveBuf, setLiveBuf] = useState<LivePoint[]>(() => seedLiveBuf(48));
  const [feed, setFeed] = useState<Job[]>(() => recentJobs(14));
  const [openJob, setOpenJob] = useState<Job | null>(null);
  const prevRef = useRef<LivePoint>(liveBuf[liveBuf.length - 1]);

  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => {
      const tick = liveTick(prevRef.current);
      prevRef.current = tick;
      setLiveBuf((b) => [...b.slice(-79), tick]);
      if (rand(0, 1) > 0.45) {
        const j = makeJob(0);
        setFeed((f) => [j, ...f].slice(0, 40));
      }
    }, 1100);
    return () => clearInterval(id);
  }, [live]);

  const drill = (route: RouteId, job?: Job | null) => {
    if (job) setOpenJob(job);
    navigate(ROUTE_PATH[route]);
  };

  const value: AppState = {
    range,
    setRange,
    live,
    toggleLive: () => setLive((v) => !v),
    liveBuf,
    feed,
    openJob,
    setOpenJob,
    drill,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp must be used within <AppProvider>');
  return v;
}
