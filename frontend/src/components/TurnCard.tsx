/* ============================================================
   Substrate Observe — TurnCard (grouped conversation turn)
   A single summary row representing one logical turn (user prompt →
   N system response events). Clicking the row drills into the
   Level-3 turn-trace view; it no longer expands inline.
   ============================================================ */
import { CC, FONT } from '../lib/tokens';
import { fmtNum } from '../lib/format';
import type { TurnDetail } from '../lib/api';

// ---- Styles ---------------------------------------------------------------

const cardBg: React.CSSProperties = {
  background: CC.ink1,
  borderBottom: `1px solid ${CC.ruleSoft}`,
};

const summaryRow: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '64px 1.6fr 90px 70px 120px 50px 30px',
  gap: 8,
  alignItems: 'center',
  padding: '11px 14px',
  cursor: 'pointer',
  userSelect: 'none',
};

const statCell: React.CSSProperties = {
  fontFamily: FONT.mono,
  fontSize: 12,
  color: CC.frostSoft,
  textAlign: 'right',
};

// ---- Helpers ---------------------------------------------------------------

function durMs(ms: number): string {
  if (ms < 1000) return Math.round(ms) + 'ms';
  if (ms < 60000) return (ms / 1000).toFixed(2) + 's';
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

// ---- Component -------------------------------------------------------------

interface TurnCardProps {
  turnNumber: number;
  turnDetail: TurnDetail;
  onOpen: () => void;
}

export default function TurnCard({ turnNumber, turnDetail, onOpen }: TurnCardProps) {
  return (
    <div className="obs-tr" style={cardBg}>
      <div style={summaryRow} onClick={onOpen}>
        {/* Turn number badge */}
        <span
          style={{
            fontFamily: FONT.mono,
            fontSize: 12,
            fontWeight: 700,
            color: CC.cyan,
            background: `${CC.cyan}22`,
            padding: '3px 8px',
            borderRadius: 2,
            justifySelf: 'start',
          }}
        >
          #{turnNumber}
        </span>

        {/* User message preview */}
        <span
          style={{
            fontFamily: FONT.ui,
            fontSize: 13,
            color: CC.frost,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={turnDetail.user_message_preview}
        >
          {turnDetail.user_message_preview || <span style={{ color: CC.frostDim }}>—</span>}
        </span>

        {/* Duration */}
        <span style={statCell}>{durMs(turnDetail.max_duration_ms)}</span>

        {/* Spend */}
        <span style={{ ...statCell, color: CC.green }}>${turnDetail.total_spend.toFixed(3)}</span>

        {/* Tokens in/out */}
        <span style={statCell}>
          {fmtNum(turnDetail.total_tokens_in)} / {fmtNum(turnDetail.total_tokens_out)}
        </span>

        {/* Event count */}
        <span style={{ ...statCell, color: CC.frostDim }}>{turnDetail.event_count || '—'}</span>

        {/* Drill-in indicator */}
        <span style={{ fontFamily: FONT.mono, fontSize: 13, color: CC.frostDim, justifySelf: 'end' }}>
          ›
        </span>
      </div>
    </div>
  );
}
