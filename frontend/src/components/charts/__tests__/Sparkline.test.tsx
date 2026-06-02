import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import Sparkline from '../Sparkline';

describe('Sparkline', () => {
  it('renders an svg with a line path for fixed width', () => {
    const { container } = render(<Sparkline data={[1, 3, 2, 5, 4]} width={120} />);
    const svg = container.querySelector('svg');
    expect(svg).not.toBeNull();
    // fill path + line path
    const paths = container.querySelectorAll('path');
    expect(paths.length).toBe(2);
    expect(svg?.getAttribute('width')).toBe('120');
  });

  it('omits the fill path when fill is false', () => {
    const { container } = render(<Sparkline data={[1, 2, 3]} width={80} fill={false} />);
    expect(container.querySelectorAll('path').length).toBe(1);
  });
});
