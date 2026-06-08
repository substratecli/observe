/* ============================================================
   Substrate Observe — generic async data hook.
   The single primitive every real-data widget uses. It standardises the
   loading / success / error lifecycle, cancels in-flight requests on
   dependency change or unmount (no state-after-unmount, no races), and
   exposes reload() for manual retry. Screens NEVER call fetch directly.
   ============================================================ */
import { useCallback, useEffect, useRef, useState } from 'react';

export type AsyncStatus = 'loading' | 'success' | 'error';

export interface AsyncState<T> {
  status: AsyncStatus;
  data: T | undefined;
  error: Error | undefined;
  /** Re-run the fetcher (e.g. a Retry button). */
  reload: () => void;
}

/**
 * Run `fetcher` whenever `deps` change. The fetcher receives an AbortSignal so
 * it can cancel the underlying request; results from superseded calls are
 * dropped. `enabled = false` keeps the hook idle (stays in `loading`).
 */
export function useAsync<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[],
  enabled = true,
): AsyncState<T> {
  const [state, setState] = useState<{ status: AsyncStatus; data?: T; error?: Error }>({
    status: 'loading',
  });
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  // Keep the latest fetcher without making it a dependency (avoids re-running
  // on every render when callers pass an inline closure).
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    if (!enabled) return;
    const ctrl = new AbortController();
    let active = true;
    setState((s) => (s.status === 'loading' ? s : { status: 'loading', data: s.data }));

    fetcherRef.current(ctrl.signal)
      .then((data) => {
        if (active) setState({ status: 'success', data });
      })
      .catch((err: unknown) => {
        if (!active) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setState({ status: 'error', error: err instanceof Error ? err : new Error(String(err)) });
      });

    return () => {
      active = false;
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, nonce, ...deps]);

  return { status: state.status, data: state.data, error: state.error, reload };
}
