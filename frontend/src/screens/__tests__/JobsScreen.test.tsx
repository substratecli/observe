import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { AppProvider } from '../../app/AppContext';

vi.mock('../../lib/api', () => {
  class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
    }
  }
  return {
    ApiError,
    api: {
      requests: vi.fn(),
      models: vi.fn(),
    },
  };
});

import { api, ApiError } from '../../lib/api';
import JobsScreen from '../JobsScreen';

const mockApi = api as unknown as {
  requests: ReturnType<typeof vi.fn>;
  models: ReturnType<typeof vi.fn>;
};

function renderInApp(ui: ReactElement) {
  return render(
    <MemoryRouter>
      <AppProvider>{ui}</AppProvider>
    </MemoryRouter>,
  );
}

const ROW = {
  id: 'req_abc123',
  ts: 1_700_000_000,
  client: 'claude-code',
  model: 'model-alpha',
  type: 'chat',
  tokensIn: 1200,
  tokensOut: 340,
  tps: 47,
  ttft: 210,
  tools: 2,
  status: 'ok' as const,
  spend: 0.0123,
  durationMs: 1800,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockApi.models.mockResolvedValue(['model-alpha', 'model-beta']);
});

describe('JobsScreen', () => {
  it('renders real request rows on success', async () => {
    mockApi.requests.mockResolvedValue({ requests: [ROW], total: 1 });
    renderInApp(<JobsScreen />);

    await waitFor(() => {
      expect(mockApi.requests).toHaveBeenCalled();
      expect(screen.getByText('req_abc123')).toBeInTheDocument();
    });
    // client cell rendered
    expect(screen.getByText('claude-code')).toBeInTheDocument();
    // no mock badge in real mode
    expect(screen.queryByText('mock')).not.toBeInTheDocument();
  });

  it('falls back to mock data + badge on ApiError', async () => {
    mockApi.requests.mockRejectedValue(new ApiError('store disabled', 503));
    renderInApp(<JobsScreen />);

    await waitFor(() => {
      // MockBadge renders the literal text "mock".
      expect(screen.getByText('mock')).toBeInTheDocument();
    });
    // Seeded mock jobs use ids like "job_..." — at least one should render.
    expect(screen.getAllByText(/^job_/).length).toBeGreaterThan(0);
  });

  it('shows a clean empty state (not mock) when the backend returns zero rows', async () => {
    mockApi.requests.mockResolvedValue({ requests: [], total: 0 });
    renderInApp(<JobsScreen />);

    await waitFor(() => {
      expect(screen.getByText('No requests in range')).toBeInTheDocument();
    });
    // Real-empty must NOT swap in mock data.
    expect(screen.queryByText('mock')).not.toBeInTheDocument();
    expect(screen.queryByText(/^job_/)).not.toBeInTheDocument();
  });
});
