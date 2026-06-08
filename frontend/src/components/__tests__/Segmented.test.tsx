import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import Segmented from '../primitives/Segmented';

describe('Segmented', () => {
  const opts = [
    { value: '1h', label: '1h' },
    { value: '24h', label: '24h' },
    { value: '7d', label: '7d' },
  ];

  it('renders all options', () => {
    render(<Segmented options={opts} value="1h" onChange={() => {}} />);
    expect(screen.getByText('1h')).toBeInTheDocument();
    expect(screen.getByText('24h')).toBeInTheDocument();
    expect(screen.getByText('7d')).toBeInTheDocument();
  });

  it('fires onChange with the option value when clicked', () => {
    const onChange = vi.fn();
    render(<Segmented options={opts} value="1h" onChange={onChange} />);
    fireEvent.click(screen.getByText('7d'));
    expect(onChange).toHaveBeenCalledWith('7d');
  });

  it('supports plain string options', () => {
    const onChange = vi.fn();
    render(<Segmented options={['ok', 'err']} value="ok" onChange={onChange} />);
    fireEvent.click(screen.getByText('err'));
    expect(onChange).toHaveBeenCalledWith('err');
  });
});
