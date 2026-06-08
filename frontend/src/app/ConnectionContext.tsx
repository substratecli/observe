/* ============================================================
   Substrate Observe — connection / onboarding context.
   Polls GET /api/health/connections so every screen can react to upstream
   health: show the onboarding guidance when LiteLLM metrics are absent, and
   let real-data widgets distinguish "Prometheus down" from "no traffic yet".
   ============================================================ */
import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { api } from '../lib/api';
import { connHealth, type Connections, type ConnHealth } from '../lib/connections';

const POLL_MS = 30_000;

export interface ConnectionState {
  conn: Connections | undefined;
  health: ConnHealth;
  /** True until the first probe resolves. */
  loading: boolean;
  /** Force an immediate re-probe (e.g. after the user wires up LiteLLM). */
  refresh: () => void;
}

const Ctx = createContext<ConnectionState | null>(null);

export function ConnectionProvider({ children }: { children: ReactNode }) {
  const [conn, setConn] = useState<Connections | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  const firstRef = useRef(true);

  useEffect(() => {
    let active = true;
    const ctrl = new AbortController();

    const probe = async () => {
      try {
        const c = await api.connections(ctrl.signal);
        if (active) {
          setConn(c);
          setLoading(false);
        }
      } catch {
        // Backend itself unreachable — treat as everything down, but never throw.
        if (active) setLoading(false);
      }
    };

    void probe();
    const id = setInterval(probe, POLL_MS);
    firstRef.current = false;
    return () => {
      active = false;
      ctrl.abort();
      clearInterval(id);
    };
  }, [nonce]);

  const value: ConnectionState = {
    conn,
    health: connHealth(conn),
    loading,
    refresh,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useConnections(): ConnectionState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useConnections must be used within <ConnectionProvider>');
  return v;
}
