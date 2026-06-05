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
  useState,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router-dom';
import {
  type RangeKey,
  type Job,
  type LivePoint,
} from '../lib/mockData';
import type { RouteId } from '../components/Sidebar';
import { api } from '../lib/api';
import { rowToJob } from '../lib/jobUtils';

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
  const [liveBuf] = useState<LivePoint[]>([]);
  const [feed, setFeed] = useState<Job[]>([]);
  const [openJob, setOpenJob] = useState<Job | null>(null);

  useEffect(() => {
    if (!live) return;
    let cancelled = false;

    const poll = async () => {
      try {
        const page = await api.requests({ limit: 40 });
        if (cancelled) return;
        setFeed((prev) => {
          const newJobs = page.requests.map(rowToJob);
          const merged = [...newJobs];
          const seen = new Set<string>(newJobs.map((j) => j.id));
          for (const j of prev) {
            if (!seen.has(j.id)) {
              seen.add(j.id);
              merged.push(j);
            }
          }
          return merged.slice(0, 40);
        });
      } catch {
        // DB unavailable or network error — keep existing feed
      }
    };

    poll(); // immediate first poll
    const id = window.setInterval(poll, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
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
