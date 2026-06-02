import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import Sidebar, { type RouteId } from '../Sidebar';

describe('Sidebar', () => {
  it('renders all seven nav items', () => {
    render(<Sidebar route="overview" onNav={() => {}} />);
    for (const label of [
      'Overview',
      'Live stream',
      'Models',
      'Job history',
      'Tool usage',
      'Costs & consumption',
      'Config & changes',
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  it('calls onNav with the route id when an item is clicked', () => {
    const onNav = vi.fn<[RouteId], void>();
    render(<Sidebar route="overview" onNav={onNav} />);
    fireEvent.click(screen.getByText('Models'));
    expect(onNav).toHaveBeenCalledWith('models');
  });
});
