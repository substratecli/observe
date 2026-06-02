import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { AppProvider } from '../../app/AppContext';
import OverviewScreen from '../OverviewScreen';

function renderInApp(ui: ReactElement) {
  return render(
    <MemoryRouter>
      <AppProvider>{ui}</AppProvider>
    </MemoryRouter>,
  );
}

describe('OverviewScreen (smoke)', () => {
  it('renders without crashing inside the app providers', () => {
    const { container } = renderInApp(<OverviewScreen />);
    // KPI grid + at least one chart svg should be present.
    expect(container.querySelectorAll('svg').length).toBeGreaterThan(0);
    expect(container.textContent).toBeTruthy();
  });
});
