import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { AppProvider } from '../../app/AppContext';

// Mock the backend API surface used by ModelsScreen.
vi.mock('../../lib/api', () => ({
  api: {
    models: vi.fn(),
    modelsRollup: vi.fn(),
    modelsTimeseries: vi.fn(),
    metrics: vi.fn(),
  },
}));

import { api } from '../../lib/api';
import ModelsScreen from '../ModelsScreen';

const mockApi = api as unknown as {
  models: ReturnType<typeof vi.fn>;
  modelsRollup: ReturnType<typeof vi.fn>;
  modelsTimeseries: ReturnType<typeof vi.fn>;
  metrics: ReturnType<typeof vi.fn>;
};

function renderInApp(ui: ReactElement) {
  return render(
    <MemoryRouter>
      <AppProvider>{ui}</AppProvider>
    </MemoryRouter>,
  );
}

const ROLLUPS = [
  { model: 'model-alpha', requests: 1234, tokensIn: 1000, tokensOut: 500, tps: 42, ttft: 0.25, errRate: 0.01, spend: 1.5, loadPercent: 83.3 },
  { model: 'model-beta', requests: 80, tokensIn: 200, tokensOut: 100, tps: 18, ttft: 0.5, errRate: 0.0, spend: 0.3, loadPercent: 16.7 },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockApi.models.mockResolvedValue(['model-alpha', 'model-beta']);
  mockApi.modelsRollup.mockResolvedValue(ROLLUPS);
  mockApi.modelsTimeseries.mockResolvedValue({ model: '', step: 60, points: [] });
  // Empty time-series — charts fall through to their "no data" guard.
  mockApi.metrics.mockResolvedValue({ data: { resultType: 'matrix', result: [] } });
});

describe('ModelsScreen (real rollups)', () => {
  it('renders compare rows from the modelsRollup contract', async () => {
    renderInApp(<ModelsScreen />);

    // The compare table should render real numbers from rollups.data.
    await waitFor(() => {
      expect(mockApi.modelsRollup).toHaveBeenCalled();
      // requests formatted with thousands separator
      expect(screen.getAllByText('1,234').length).toBeGreaterThan(0);
    });

    // t/s from rollup.tps.toFixed(2)
    expect(screen.getAllByText('42.00').length).toBeGreaterThan(0);
    // spend from rollup.spend.toFixed(2)
    expect(screen.getAllByText('$1.50').length).toBeGreaterThan(0);
    // ttft seconds → ms (0.25 * 1000)
    expect(screen.getAllByText('250').length).toBeGreaterThan(0);
  });

  it('does not invent fake compare numbers (no hardcoded placeholder rows)', async () => {
    renderInApp(<ModelsScreen />);
    await waitFor(() => expect(mockApi.modelsRollup).toHaveBeenCalled());
    // The old fake table rendered "0.42" err for every row — ensure the real
    // err % (0.01 * 100 = 1.00) shows instead.
    expect(screen.getAllByText('1.00').length).toBeGreaterThan(0);
  });
});
