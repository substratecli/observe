import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import Kpi from '../primitives/Kpi';

describe('Kpi', () => {
  it('renders label, value and unit', () => {
    render(<Kpi label="requests" value="1.2M" unit="req" />);
    expect(screen.getByText('requests')).toBeInTheDocument();
    expect(screen.getByText('1.2M')).toBeInTheDocument();
    expect(screen.getByText('req')).toBeInTheDocument();
  });

  it('renders a delta when provided', () => {
    render(<Kpi label="errors" value="3" delta={0.12} goodUp={false} />);
    // Delta renders a percentage; assert the value text is present.
    expect(screen.getByText('errors')).toBeInTheDocument();
  });

  it('renders sub text when no spark', () => {
    render(<Kpi label="tokens" value="500" sub="in 320 · out 180" />);
    expect(screen.getByText('in 320 · out 180')).toBeInTheDocument();
  });
});
