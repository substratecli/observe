/* ============================================================
   Substrate Observe — Shared form styles and Field component.
   Extracted from individual tab files to eliminate duplication.
   Uses CC (ColorConstants) and FONT design tokens only.
   ============================================================ */
import type { CSSProperties } from 'react';
import { CC, FONT } from '../../lib/tokens';

export interface FieldProps {
  label: string;
  helpText?: string;
  children: React.ReactNode;
}

// ---- Shared form styles ---------------------------------------------------

export const inputStyle: CSSProperties = {
  background: CC.ink2,
  color: CC.frost,
  border: `1px solid ${CC.rule}`,
  borderRadius: 'var(--radius-sm)',
  padding: '8px 11px',
  fontFamily: FONT.mono,
  fontSize: 13,
  width: '100%',
  boxSizing: 'border-box',
};

export const selStyle: CSSProperties = { ...inputStyle, cursor: 'pointer', minWidth: 180 };

// ---- Components -----------------------------------------------------------

export function Field({ label, helpText, children }: FieldProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
      <label style={{ fontFamily: FONT.ui, fontSize: 13.5, color: CC.frostSoft }}>{label}</label>
      {children}
      {helpText && (
        <span style={{ fontFamily: FONT.mono, fontSize: 11, color: CC.frostDim }}>{helpText}</span>
      )}
    </div>
  );
}

// ---- Phase C placeholder badge --------------------------------------------

export const phaseCStyle: CSSProperties = {
  background: CC.ink2,
  border: `1px solid ${CC.rule}`,
  borderRadius: 'var(--radius-sm)',
  padding: '14px 16px',
  fontFamily: FONT.mono,
  fontSize: 13,
  color: CC.frostSoft,
};
