import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import Topbar from '../Topbar';

describe('Topbar', () => {
  const base = {
    title: 'Overview',
    crumb: 'monitor',
    range: '1h',
    onRange: () => {},
    live: false,
    onToggleLive: () => {},
    showLive: false,
  };

  it('renders crumb and title', () => {
    render(<Topbar {...base} />);
    expect(screen.getByText('monitor')).toBeInTheDocument();
    expect(screen.getByText('Overview')).toBeInTheDocument();
  });

  it('changes range via the segmented control', () => {
    const onRange = vi.fn();
    render(<Topbar {...base} onRange={onRange} />);
    fireEvent.click(screen.getByText('7d'));
    expect(onRange).toHaveBeenCalledWith('7d');
  });

  it('shows the live toggle only when showLive is true', () => {
    const { rerender, container } = render(<Topbar {...base} showLive={false} />);
    expect(container.querySelectorAll('button').length).toBe(4); // 4 range buttons
    rerender(<Topbar {...base} showLive />);
    expect(container.querySelectorAll('button').length).toBe(5); // + live toggle
  });
});
