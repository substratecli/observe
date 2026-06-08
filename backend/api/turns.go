package api

import (
	"encoding/json"
	"math"
	"net/http"
	"time"
)

func truncate(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	return s[:maxLen]
}

func roundFloat(f float64, n int) float64 {
	pow := math.Pow(10, float64(n))
	return math.Round(f*pow) / pow
}

// handleGetSessionTurns returns grouped conversation turns for a session.
// Aggregates request_logs by turn_group_key to show logical turns instead of individual events.
func (h *Handler) handleGetSessionTurns(w http.ResponseWriter, r *http.Request) {
	sessionID := r.PathValue("id")
	if sessionID == "" {
		writeErr(w, http.StatusBadRequest, "missing session id")
		return
	}

	if h.store == nil || !h.store.Enabled() {
		writeErr(w, http.StatusServiceUnavailable, "store not available")
		return
	}

	turns, err := h.store.GetSessionTurns(r.Context(), sessionID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "query failed: "+err.Error())
		return
	}

	type GroupedTurn struct {
		TurnNumber         int     `json:"turn_number"`          // 1-indexed ordinal within the session
		TurnGroupKey       string  `json:"turn_group_key"`
		TurnStatus         string  `json:"turn_status"`          // terminal outcome: ok | error | timeout
		UserMessagePreview string  `json:"user_message_preview"`
		TotalTokensIn      int64   `json:"total_tokens_in"`
		TotalTokensOut     int64   `json:"total_tokens_out"`
		TotalSpend         float64 `json:"total_spend"`
		AvgTtftMs          float64 `json:"avg_ttft_ms"`
		MaxDurationMs      float64 `json:"max_duration_ms"`
		EventCount         int     `json:"event_count"` // number of system response events in this turn
		StartedAt          string  `json:"started_at"`
		EndedAt            string  `json:"ended_at"`
	}

	resultTurns := make([]GroupedTurn, len(turns))
	for i, t := range turns {
		resultTurns[i] = GroupedTurn{
			TurnNumber:         i + 1,
			TurnGroupKey:       t.TurnGroupKey,
			TurnStatus:         t.TurnStatus,
			UserMessagePreview: truncate(t.UserMessageSample, 4000),
			TotalTokensIn:      t.TotalTokensIn,
			TotalTokensOut:     t.TotalTokensOut,
			TotalSpend:         roundFloat(t.TotalSpend, 6),
			AvgTtftMs:          roundFloat(t.AvgTTFT, 2),
			MaxDurationMs:      roundFloat(t.MaxDuration, 1),
			EventCount:         t.ToolCallCount,
			StartedAt:          t.StartedAt.Format(time.RFC3339),
			EndedAt:            t.EndedAt.Format(time.RFC3339),
		}
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"session_id":  sessionID,
		"turns":       resultTurns,
		"total_turns": len(resultTurns),
	})
}

// handleGetTurnEvents returns individual tool-execution events for a specific turn group,
// enabling expandable turn-card views in the session history UI.
func (h *Handler) handleGetTurnEvents(w http.ResponseWriter, r *http.Request) {
	sessionID := r.PathValue("sessionID")
	groupKey := r.PathValue("groupKey")

	if sessionID == "" || groupKey == "" {
		writeErr(w, http.StatusBadRequest, "missing session id or turn group key")
		return
	}

	if h.store == nil || !h.store.Enabled() {
		writeErr(w, http.StatusServiceUnavailable, "store not available")
		return
	}

	events, err := h.store.GetTurnEvents(r.Context(), sessionID, groupKey)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "query failed: "+err.Error())
		return
	}

	type EventSummary struct {
		ID           string  `json:"id"`
		ToolName     string  `json:"tool_name"`
		StartedAt    string  `json:"started_at"`    // ISO8601 timestamp — used by UI to compute waterfall offsets
		DurationMs   float64 `json:"duration_ms"`
		TtftMs       float64 `json:"ttft_ms"`       // time to first token for this request
		TokensIn     int64   `json:"tokens_in"`
		TokensOut    int64   `json:"tokens_out"`
		Status       string  `json:"status"`
		ResponseText string  `json:"response_text"` // full system response for this event
	}

	eventSummaries := make([]EventSummary, len(events))
	for i, ev := range events {
		eventSummaries[i] = EventSummary{
			ID:           ev.ID,
			ToolName:     extractToolName(ev.Tools),
			StartedAt:    ev.Ts.Format(time.RFC3339),
			DurationMs:   roundFloat(ev.DurationMs, 1),
			TtftMs:       roundFloat(ev.TTFTMs, 1),
			TokensIn:     ev.TokensIn,
			TokensOut:    ev.TokensOut,
			Status:       ev.Status,
			ResponseText: ev.ResponseText,
		}
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"turn_group_key": groupKey,
		"events":         eventSummaries,
	})
}

// extractToolName pulls the first tool name from a tools JSONB array.
func extractToolName(tools json.RawMessage) string {
	var items []map[string]interface{}
	if err := json.Unmarshal(tools, &items); err != nil || len(items) == 0 {
		return ""
	}
	name, _ := items[0]["name"].(string)
	return name
}
