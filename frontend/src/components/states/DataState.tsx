import type { ReactNode } from 'react';
import { CC, FONT } from '../../lib/tokens';
import type { AsyncStatus } from '../../lib/useAsync';

/* ============================================================
   DataState — the shared loading / empty / error envelope for real-data
   widgets. Centralising it keeps degraded-state behaviour identical across
   every screen (the Phase 4 data contract). A real widget shows its empty /
   error state here — it must NOT silently fall back to mock data.
   ============================================================ */

const centered = (children: ReactNode, minHeight: number): ReactNode => (
  <div
    style={{
      minHeight,
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      textAlign: 'center',
      fontFamily: FONT.mono,
      fontSize: 12,
      color: CC.frostFaint,
    }}
  >
    {children}
  </div>
);

export interface DataStateProps<T> {
  status: AsyncStatus;
  data: T | undefined;
  error: Error | undefined;
  /** Treats successful-but-empty results as an "empty" state. */
  isEmpty?: (data: T) => boolean;
  onRetry?: () => void;
  minHeight?: number;
  emptyLabel?: ReactNode;
  /** Render the live content once data is present and non-empty. */
  children: (data: T) => ReactNode;
}

export default function DataState<T>({
  status,
  data,
  error,
  isEmpty,
  onRetry,
  minHeight = 120,
  emptyLabel = 'no data in this range',
  children,
}: DataStateProps<T>) {
  if (status === 'loading' && data === undefined) {
    return centered(<span style={{ opacity: 0.7 }}>loading…</span>, minHeight);
  }
  if (status === 'error') {
    return centered(
      <>
        <span style={{ color: CC.rust }}>could not load data</span>
        {error?.message && (
          <span style={{ fontSize: 11, color: CC.frostDim, maxWidth: 320 }}>{error.message}</span>
        )}
        {onRetry && (
          <button
            onClick={onRetry}
            style={{
              marginTop: 4,
              background: 'transparent',
              border: `1px solid ${CC.rule}`,
              borderRadius: 'var(--radius-sm)',
              color: CC.cyan,
              fontFamily: FONT.mono,
              fontSize: 11,
              padding: '4px 10px',
              cursor: 'pointer',
            }}
          >
            retry
          </button>
        )}
      </>,
      minHeight,
    );
  }
  if (data === undefined || (isEmpty && isEmpty(data))) {
    return centered(<span>{emptyLabel}</span>, minHeight);
  }
  return <>{children(data)}</>;
}
