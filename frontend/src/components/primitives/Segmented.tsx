import { CC, FONT } from '../../lib/tokens';

export interface SegmentedOption {
  value: string;
  label: string;
}

/* ---- segmented control (range, tabs) ---- */
export interface SegmentedProps {
  options: ReadonlyArray<string | SegmentedOption>;
  value: string;
  onChange: (value: string) => void;
  mono?: boolean;
}

export default function Segmented({ options, value, onChange, mono = true }: SegmentedProps) {
  return (
    <div style={{ display: 'inline-flex', border: `1px solid ${CC.rule}`, background: CC.ink2 }}>
      {options.map((o) => {
        const v = typeof o === 'string' ? o : o.value;
        const lbl = typeof o === 'string' ? o : o.label;
        const active = v === value;
        return (
          <button
            key={v}
            onClick={() => onChange(v)}
            style={{
              background: active ? CC.ink : 'transparent',
              color: active ? CC.cyan : CC.frostFaint,
              border: 'none',
              borderRight: `1px solid ${CC.rule}`,
              padding: '7px 13px',
              cursor: 'pointer',
              fontFamily: mono ? FONT.mono : FONT.ui,
              fontSize: 11.5,
              fontWeight: 600,
              textTransform: mono ? 'uppercase' : 'none',
              letterSpacing: mono ? '0.08em' : '0',
              transition: 'color .12s, background .12s',
            }}
          >
            {lbl}
          </button>
        );
      })}
    </div>
  );
}
