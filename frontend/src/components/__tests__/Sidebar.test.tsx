import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import Sidebar, { type RouteId } from '../Sidebar';

describe('Sidebar', () => {
  it('renders all eight nav items with current labels', () => {
    render(<Sidebar route="overview" onNav={() => {}} />);
    for (const label of [
      'Overview',
      'Live Stream',
      'Models',
      'Sessions',
      'Jobs',
      'Tool Usage',
      'Costs & Consumption',
      'Settings',
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  it('does not render old page labels', () => {
    render(<Sidebar route="overview" onNav={() => {}} />);
    expect(screen.queryByText('Session History')).not.toBeInTheDocument();
    expect(screen.queryByText('Job History')).not.toBeInTheDocument();
  });

  it('calls onNav with the route id when an item is clicked', () => {
    const onNav = vi.fn<[RouteId], void>();
    render(<Sidebar route="overview" onNav={onNav} />);
    fireEvent.click(screen.getByText('Models'));
    expect(onNav).toHaveBeenCalledWith('models');
  });

  it('navigates to sessions route when Sessions is clicked', () => {
    const onNav = vi.fn<[RouteId], void>();
    render(<Sidebar route="overview" onNav={onNav} />);
    fireEvent.click(screen.getByText('Sessions'));
    expect(onNav).toHaveBeenCalledWith('sessions');
  });

  it('navigates to jobs route when Jobs is clicked', () => {
    const onNav = vi.fn<[RouteId], void>();
    render(<Sidebar route="overview" onNav={onNav} />);
    fireEvent.click(screen.getByText('Jobs'));
    expect(onNav).toHaveBeenCalledWith('jobs');
  });
});
