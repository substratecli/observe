/* ============================================================
   Substrate Observe — BarRow
   Horizontal ranked bar: a soft-ruled track with an absolutely
   positioned fill (value/max %). Used for tool/model rankings.
   ============================================================ */
import { CC } from '../../lib/tokens';

export interface BarRowProps {
  value: number;
  max: number;
  color?: string;
  height?: number;
}

export default function BarRow({ value, max, color = CC.cyan, height = 8 }: BarRowProps) {
  return (
    <div style={{ background: CC.ruleSoft, height, width: '100%', position: 'relative' }}>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          width: `${Math.min(100, (value / max) * 100)}%`,
          background: color,
        }}
      />
    </div>
  );
}
