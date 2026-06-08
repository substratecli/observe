import type { CSSProperties, ReactNode } from 'react';
import { CC, FONT } from '../../lib/tokens';

export interface TableColumn {
  label: ReactNode;
  align?: 'left' | 'right' | 'center';
}

/* ---- table shell ---- */
export interface TableProps {
  head: ReadonlyArray<string | TableColumn>;
  children?: ReactNode;
  style?: CSSProperties;
}

export default function Table({ head, children, style }: TableProps) {
  return (
    <div style={{ overflowX: 'auto', ...style }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr>
            {head.map((h, i) => {
              const col: TableColumn = typeof h === 'string' ? { label: h } : h;
              return (
                <th
                  key={i}
                  style={{
                    fontFamily: FONT.mono,
                    fontSize: 10,
                    fontWeight: 600,
                    textTransform: 'uppercase',
                    letterSpacing: '0.1em',
                    color: CC.cyan,
                    textAlign: col.align || 'left',
                    padding: '10px 14px',
                    borderBottom: `1px solid ${CC.rule}`,
                    background: CC.ink2,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {col.label}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
