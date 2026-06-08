// Package api — session history endpoints.
// GET /api/sessions        → paginated session list (aggregated from request_logs)
// GET /api/sessions/{id}/jobs → all jobs for one session ordered by ts ASC
package api

import (
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"github.com/substrate-observe/backend/internal/db"
)

// handleGetSessions returns a paginated list of sessions with per-session KPI
// rollups aggregated from request_logs. Returns 503 when the store is unavailable.
func (h *Handler) handleGetSessions(w http.ResponseWriter, r *http.Request) {
	if h.store == nil || !h.store.Enabled() {
		writeErr(w, http.StatusServiceUnavailable, "store not available")
		return
	}

	q := r.URL.Query()

	limit := 50
	if v := q.Get("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			if n > 200 {
				n = 200
			}
			limit = n
		}
	}

	offset := 0
	if v := q.Get("offset"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n >= 0 {
			offset = n
		}
	}

	f := db.SessionFilter{
		Limit:  limit,
		Offset: offset,
		Client: q.Get("client"),
		Model:  q.Get("model"),
		Q:      q.Get("q"),
	}

	if v := q.Get("start"); v != "" {
		if sec, err := strconv.ParseInt(v, 10, 64); err == nil {
			t := time.Unix(sec, 0).UTC()
			f.Start = &t
		}
	}
	if v := q.Get("end"); v != "" {
		if sec, err := strconv.ParseInt(v, 10, 64); err == nil {
			t := time.Unix(sec, 0).UTC()
			f.End = &t
		}
	}

	sessions, total, err := h.store.ListSessions(r.Context(), f)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "query failed: "+err.Error())
		return
	}

	// Convert db.SessionRow → JSON-friendly shape.
	type sessionJSON struct {
		SessionID    string   `json:"session_id"`
		FirstTs      string   `json:"first_ts"`
		LastTs       string   `json:"last_ts"`
		Client       string   `json:"client"`
		JobCount     int      `json:"job_count"`
		TokensIn     int64    `json:"tokens_in"`
		TokensOut    int64    `json:"tokens_out"`
		TotalSpend   float64  `json:"total_spend"`
		DurationMs   float64  `json:"duration_ms"`
		ActiveMs     float64  `json:"active_ms"`
		AvgTps       float64  `json:"avg_tps"`
		ErrorCount   int      `json:"error_count"`
		TimeoutCount int      `json:"timeout_count"`
		ToolCalls    int      `json:"tool_calls"`
		Models       []string `json:"models"`
	}

	out := make([]sessionJSON, 0, len(sessions))
	for _, s := range sessions {
		models := s.Models
		if models == nil {
			models = []string{}
		}
		var avgTps float64
		if s.ActiveMs > 0 {
			avgTps = float64(s.TokensOut) / (s.ActiveMs / 1000)
		}
		out = append(out, sessionJSON{
			SessionID:    s.SessionID,
			FirstTs:      s.FirstTs.Format(time.RFC3339),
			LastTs:       s.LastTs.Format(time.RFC3339),
			Client:       s.Client,
			JobCount:     s.JobCount,
			TokensIn:     s.TokensIn,
			TokensOut:    s.TokensOut,
			TotalSpend:   s.TotalSpend,
			DurationMs:   s.DurationMs,
			ActiveMs:     s.ActiveMs,
			AvgTps:       avgTps,
			ErrorCount:   s.ErrorCount,
			TimeoutCount: s.TimeoutCount,
			ToolCalls:    s.ToolCalls,
			Models:       models,
		})
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"sessions": out,
		"total":    total,
	})
}

// handleGetSessionJobs returns all jobs for a single session ordered by ts ASC.
// The session ID is taken from the {id} path parameter (Go 1.22+ pattern routing).
func (h *Handler) handleGetSessionJobs(w http.ResponseWriter, r *http.Request) {
	if h.store == nil || !h.store.Enabled() {
		writeErr(w, http.StatusServiceUnavailable, "store not available")
		return
	}

	sessionID := r.PathValue("id")
	if sessionID == "" {
		writeErr(w, http.StatusBadRequest, "session id is required")
		return
	}

	logs, err := h.store.GetSessionJobs(r.Context(), sessionID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "query failed: "+err.Error())
		return
	}

	// Convert db.RequestLog → camelCase JSON matching the frontend SessionJob shape.
	type jobJSON struct {
		ID             string          `json:"id"`
		Turn           int             `json:"turn"` // 1-indexed turn number within this session
		Ts             int64           `json:"ts"`   // unix seconds
		Client         string          `json:"client"`
		Model          string          `json:"model"`
		Type           string          `json:"type"`
		TokensIn       int64           `json:"tokensIn"`
		TokensOut      int64           `json:"tokensOut"`
		TTFT           float64         `json:"ttft"`
		Tools          int             `json:"tools"`
		Status         string          `json:"status"`
		Spend          float64         `json:"spend"`
		DurationMs     float64         `json:"durationMs"`
		SessionID      string          `json:"sessionId"`
		PromptMessages json.RawMessage `json:"promptMessages"`
		ResponseText   string          `json:"responseText"`
	}

	jobs := make([]jobJSON, 0, len(logs))
	for i, l := range logs {
		pm := l.PromptMessages
		if len(pm) == 0 {
			pm = json.RawMessage("null")
		}
		jobs = append(jobs, jobJSON{
			ID:             l.ID,
			Turn:           i + 1,
			Ts:             l.Ts.Unix(),
			Client:         l.Client,
			Model:          l.Model,
			Type:           l.CallType,
			TokensIn:       l.TokensIn,
			TokensOut:      l.TokensOut,
			TTFT:           l.TTFTMs,
			Tools:          l.ToolCallCount,
			Status:         l.Status,
			Spend:          l.Spend,
			DurationMs:     l.DurationMs,
			SessionID:      l.SessionID,
			PromptMessages: pm,
			ResponseText:   l.ResponseText,
		})
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"session_id": sessionID,
		"jobs":       jobs,
	})
}
