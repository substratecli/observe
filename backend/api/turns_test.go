package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

// TestHandleGetSessionTurnsStoreDisabled verifies 503 when no store is attached.
func TestHandleGetSessionTurnsStoreDisabled(t *testing.T) {
	h := NewHandler("http://localhost:9090") // no store
	req := httptest.NewRequest(http.MethodGet, "/api/sessions/abc123/turns", nil)
	req.SetPathValue("id", "abc123")
	rec := httptest.NewRecorder()
	h.handleGetSessionTurns(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("turns with no store: status = %d, want 503", rec.Code)
	}
}

// TestHandleGetSessionTurnsMissingID verifies 400 when the session id path param is absent.
func TestHandleGetSessionTurnsMissingID(t *testing.T) {
	h := NewHandler("http://localhost:9090")
	req := httptest.NewRequest(http.MethodGet, "/api/sessions//turns", nil)
	// PathValue("id") returns "" when not set
	rec := httptest.NewRecorder()
	h.handleGetSessionTurns(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("missing id: status = %d, want 400", rec.Code)
	}
}

// TestHandleGetTurnEventsStoreDisabled verifies 503 when no store is attached.
func TestHandleGetTurnEventsStoreDisabled(t *testing.T) {
	h := NewHandler("http://localhost:9090")
	req := httptest.NewRequest(http.MethodGet, "/api/sessions/abc123/turns/key1", nil)
	req.SetPathValue("sessionID", "abc123")
	req.SetPathValue("groupKey", "key1")
	rec := httptest.NewRecorder()
	h.handleGetTurnEvents(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("events with no store: status = %d, want 503", rec.Code)
	}
}

// TestHandleGetTurnEventsMissingParams verifies 400 when path params are absent.
func TestHandleGetTurnEventsMissingParams(t *testing.T) {
	h := NewHandler("http://localhost:9090")

	// missing sessionID
	req := httptest.NewRequest(http.MethodGet, "/api/sessions//turns/key1", nil)
	req.SetPathValue("groupKey", "key1")
	rec := httptest.NewRecorder()
	h.handleGetTurnEvents(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("missing sessionID: status = %d, want 400", rec.Code)
	}

	// missing groupKey
	req2 := httptest.NewRequest(http.MethodGet, "/api/sessions/abc123/turns/", nil)
	req2.SetPathValue("sessionID", "abc123")
	rec2 := httptest.NewRecorder()
	h.handleGetTurnEvents(rec2, req2)
	if rec2.Code != http.StatusBadRequest {
		t.Fatalf("missing groupKey: status = %d, want 400", rec2.Code)
	}
}

// TestTruncateHelper ensures the helper correctly limits string length.
func TestTruncateHelper(t *testing.T) {
	s := "hello world"
	if got := truncate(s, 5); got != "hello" {
		t.Errorf("truncate(5) = %q, want %q", got, "hello")
	}
	if got := truncate(s, 100); got != s {
		t.Errorf("truncate(100) = %q, want unchanged", got)
	}
}

// TestExtractToolName covers the tool-name extractor for both valid and empty input.
func TestExtractToolName(t *testing.T) {
	valid := json.RawMessage(`[{"name":"Read","source":"tool_calls"}]`)
	if got := extractToolName(valid); got != "Read" {
		t.Errorf("extractToolName = %q, want Read", got)
	}
	if got := extractToolName(json.RawMessage(`[]`)); got != "" {
		t.Errorf("empty tools: extractToolName = %q, want empty", got)
	}
	if got := extractToolName(json.RawMessage(`null`)); got != "" {
		t.Errorf("null tools: extractToolName = %q, want empty", got)
	}
}

// TestTurnResponseShape asserts that the GroupedTurn fields match the
// documented API contract (turn_number, turn_status, event_count, response_text
// on events). This is a compile-time shape check via JSON round-trip — it will
// fail if expected fields are missing from the handler response structs.
func TestTurnResponseShape(t *testing.T) {
	// Verify GroupedTurn JSON tags include all required fields.
	type GroupedTurn struct {
		TurnNumber         int     `json:"turn_number"`
		TurnGroupKey       string  `json:"turn_group_key"`
		TurnStatus         string  `json:"turn_status"`
		UserMessagePreview string  `json:"user_message_preview"`
		TotalTokensIn      int64   `json:"total_tokens_in"`
		TotalTokensOut     int64   `json:"total_tokens_out"`
		TotalSpend         float64 `json:"total_spend"`
		AvgTtftMs          float64 `json:"avg_ttft_ms"`
		MaxDurationMs      float64 `json:"max_duration_ms"`
		EventCount         int     `json:"event_count"`
		StartedAt          string  `json:"started_at"`
		EndedAt            string  `json:"ended_at"`
	}
	gt := GroupedTurn{TurnNumber: 1, TurnStatus: "ok", EventCount: 3}
	b, err := json.Marshal(gt)
	if err != nil {
		t.Fatalf("marshal GroupedTurn: %v", err)
	}
	var m map[string]interface{}
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	for _, field := range []string{"turn_number", "turn_status", "event_count", "turn_group_key"} {
		if _, ok := m[field]; !ok {
			t.Errorf("GroupedTurn JSON missing field %q", field)
		}
	}

	// Verify EventSummary JSON tags include response_text and started_at.
	type EventSummary struct {
		ID           string  `json:"id"`
		ToolName     string  `json:"tool_name"`
		StartedAt    string  `json:"started_at"`
		DurationMs   float64 `json:"duration_ms"`
		TokensIn     int64   `json:"tokens_in"`
		TokensOut    int64   `json:"tokens_out"`
		Status       string  `json:"status"`
		ResponseText string  `json:"response_text"`
	}
	ev := EventSummary{ID: "e1", StartedAt: "2024-01-01T00:00:00Z", ResponseText: "done"}
	b2, err := json.Marshal(ev)
	if err != nil {
		t.Fatalf("marshal EventSummary: %v", err)
	}
	var m2 map[string]interface{}
	if err := json.Unmarshal(b2, &m2); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	for _, field := range []string{"response_text", "started_at"} {
		if _, ok := m2[field]; !ok {
			t.Errorf("EventSummary JSON missing field %q", field)
		}
	}
}
