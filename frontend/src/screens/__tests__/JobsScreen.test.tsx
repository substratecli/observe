import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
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

  describe('pagination', () => {
    it('does not render pagination controls when total fits on one page', async () => {
      mockApi.requests.mockResolvedValue({ requests: [ROW], total: 1 });
      renderInApp(<JobsScreen />);

      await waitFor(() => expect(screen.getByText('req_abc123')).toBeInTheDocument());

      expect(screen.queryByText(/← prev/)).not.toBeInTheDocument();
      expect(screen.queryByText(/next →/)).not.toBeInTheDocument();
    });

    it('renders prev/next controls when total exceeds page size', async () => {
      // 51 total rows means 2 pages (PAGE_SIZE = 50)
      mockApi.requests.mockResolvedValue({ requests: [ROW], total: 51 });
      renderInApp(<JobsScreen />);

      await waitFor(() => {
        expect(screen.getByText(/← prev/)).toBeInTheDocument();
        expect(screen.getByText(/next →/)).toBeInTheDocument();
      });
    });

    it('shows correct page count label', async () => {
      mockApi.requests.mockResolvedValue({ requests: [ROW], total: 102 });
      renderInApp(<JobsScreen />);

      // 102 total / 50 per page = 3 pages
      await waitFor(() => {
        expect(screen.getByText(/page 1 of 3/)).toBeInTheDocument();
      });
    });

    it('prev button is disabled on the first page', async () => {
      mockApi.requests.mockResolvedValue({ requests: [ROW], total: 60 });
      renderInApp(<JobsScreen />);

      await waitFor(() => expect(screen.getByText(/← prev/)).toBeInTheDocument());
      const prevBtn = screen.getByText(/← prev/).closest('button')!;
      expect(prevBtn).toBeDisabled();
    });

    it('advances to next page and calls api with updated offset', async () => {
      mockApi.requests.mockResolvedValue({ requests: [ROW], total: 60 });
      renderInApp(<JobsScreen />);

      await waitFor(() => expect(screen.getByText(/next →/)).toBeInTheDocument());

      const nextBtn = screen.getByText(/next →/).closest('button')!;
      fireEvent.click(nextBtn);

      await waitFor(() => {
        // Second call should be made with offset=50
        const calls = mockApi.requests.mock.calls;
        const lastCall = calls[calls.length - 1][0];
        expect(lastCall.offset).toBe(50);
      });
    });

    it('next button is disabled on the last page', async () => {
      // 50 rows = exactly 1 page, so next should be disabled
      // Use 51 total to get 2 pages, navigate to page 2
      mockApi.requests.mockResolvedValue({ requests: [ROW], total: 51 });
      renderInApp(<JobsScreen />);

      await waitFor(() => expect(screen.getByText(/next →/)).toBeInTheDocument());

      // Navigate to last page
      const nextBtn = screen.getByText(/next →/).closest('button')!;
      fireEvent.click(nextBtn);

      await waitFor(() => {
        expect(screen.getByText(/page 2 of 2/)).toBeInTheDocument();
      });

      // Now next should be disabled
      const nextBtnAfter = screen.getByText(/next →/).closest('button')!;
      expect(nextBtnAfter).toBeDisabled();
    });

    it('resets to page 1 when status filter changes', async () => {
      mockApi.requests.mockResolvedValue({ requests: [ROW], total: 100 });
      renderInApp(<JobsScreen />);

      await waitFor(() => expect(screen.getByText(/page 1 of 2/)).toBeInTheDocument());

      // Navigate to page 2
      fireEvent.click(screen.getByText(/next →/).closest('button')!);
      await waitFor(() => expect(screen.getByText(/page 2 of 2/)).toBeInTheDocument());

      // Changing the status filter should reset to page 1
      fireEvent.click(screen.getByText(/^err/));
      await waitFor(() => expect(screen.getByText(/page 1/)).toBeInTheDocument());
    });

    it('passes limit=50 and offset=0 on initial load', async () => {
      mockApi.requests.mockResolvedValue({ requests: [], total: 0 });
      renderInApp(<JobsScreen />);

      await waitFor(() => expect(mockApi.requests).toHaveBeenCalled());

      const firstCall = mockApi.requests.mock.calls[0][0];
      expect(firstCall.limit).toBe(50);
      expect(firstCall.offset).toBe(0);
    });
  });
});
