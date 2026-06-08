import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { AppProvider } from '../../app/AppContext';

// Mock the backend API surface used by OverviewScreen so we can assert that the
// "tokens / sec" panel renders the decode-rate average from /api/tps (NOT a
// wall-clock output rate), keeping headline and chart on one definition.
vi.mock('../../lib/api', () => ({
  api: {
    summary: vi.fn(),
    tps: vi.fn(),
    overviewTrends: vi.fn(),
    metrics: vi.fn(),
    histogram: vi.fn(),
    heatmap: vi.fn(),
    modelsRollup: vi.fn(),
    modelsTimeseries: vi.fn(),
    requests: vi.fn(),
  },
}));

import { api } from '../../lib/api';
import OverviewScreen from '../OverviewScreen';

const mockApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

function renderInApp(ui: ReactElement) {
  return render(
    <MemoryRouter>
      <AppProvider>{ui}</AppProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockApi.summary.mockResolvedValue({
    tokensIn: 1000, tokensOut: 5000, tokensTotal: 6000, requests: 40,
    tps: 88, errRate: 0, ttft: 0.3, spend: 0.5,
  });
  mockApi.tps.mockResolvedValue({
    avg: 88,
    series: [
      { t: 1000, tps: 86 },
      { t: 2000, tps: 90 },
    ],
  });
  mockApi.overviewTrends.mockResolvedValue({
    series: [],
    deltas: { tokensTotal: 0, requests: 0, tps: 0, ttft: 0, errRate: 0, toolCalls: 0, spend: 0 },
  });
  mockApi.metrics.mockResolvedValue({ data: { resultType: 'matrix', result: [] } });
  mockApi.histogram.mockResolvedValue([]);
  mockApi.heatmap.mockResolvedValue([[0]]);
  mockApi.modelsRollup.mockResolvedValue([]);
  mockApi.modelsTimeseries.mockResolvedValue({ model: '', step: 60, points: [] });
  mockApi.requests.mockResolvedValue({ requests: [], total: 0 });
});

describe('OverviewScreen tokens/sec panel', () => {
  it('shows the decode-rate average from /api/tps as the headline', async () => {
    renderInApp(<OverviewScreen />);
    await waitFor(() => expect(mockApi.tps).toHaveBeenCalled());
    // avg 88 → "88.00" rendered (both the throughput KPI and the decode headline).
    await waitFor(() => expect(screen.getAllByText('88.00').length).toBeGreaterThan(0));
    // The panel is relabelled away from the old "generation speed" wording.
    expect(screen.queryByText('generation speed')).toBeNull();
    expect(screen.getAllByText('tokens / sec').length).toBeGreaterThan(0);
  });
});
