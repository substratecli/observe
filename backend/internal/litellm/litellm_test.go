package litellm

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestToRequestLogMapping(t *testing.T) {
	s := SpendLog{
		RequestID:        "req-1",
		CallType:         "acompletion",
		APIKey:           "sk-abc",
		Spend:            0.012,
		PromptTokens:     "1500",
		CompletionTokens: "600",
		StartTime:        "2024-05-01T10:00:00.000000",
		EndTime:          "2024-05-01T10:00:07.000000",
		Model:            "qwen2.5-coder",
		EndUser:          "alice",
		Status:           "success",
	}
	rl, ok := ToRequestLog(s)
	if !ok {
		t.Fatal("expected ok=true")
	}
	if rl.ID != "req-1" || rl.Model != "qwen2.5-coder" {
		t.Errorf("id/model = %q/%q", rl.ID, rl.Model)
	}
	if rl.TokensIn != 1500 || rl.TokensOut != 600 {
		t.Errorf("tokens = %d/%d", rl.TokensIn, rl.TokensOut)
	}
	if rl.Client != "alice" {
		t.Errorf("client = %q, want alice", rl.Client)
	}
	if rl.Status != "ok" {
		t.Errorf("status = %q, want ok", rl.Status)
	}
	if rl.DurationMs != 7000 {
		t.Errorf("durationMs = %v, want 7000", rl.DurationMs)
	}
}

func TestToRequestLogNoID(t *testing.T) {
	if _, ok := ToRequestLog(SpendLog{Model: "x"}); ok {
		t.Error("expected ok=false for missing request_id")
	}
}

// TestToRequestLogCallTypeFilter verifies non-completion call types are skipped.
func TestToRequestLogCallTypeFilter(t *testing.T) {
	skipped := []string{"embedding", "aembedding", "image_generation", "transcription"}
	for _, ct := range skipped {
		s := SpendLog{
			RequestID:        "r",
			CallType:         ct,
			PromptTokens:     "100",
			CompletionTokens: "50",
		}
		if _, ok := ToRequestLog(s); ok {
			t.Errorf("call_type=%q should be skipped", ct)
		}
	}
	// Empty call_type should pass through
	s := SpendLog{
		RequestID:        "r",
		PromptTokens:     "100",
		CompletionTokens: "50",
	}
	if _, ok := ToRequestLog(s); !ok {
		t.Error("empty call_type should not be filtered")
	}
}

// TestToRequestLogZeroTokenFilter verifies that zero-token placeholder entries are skipped.
func TestToRequestLogZeroTokenFilter(t *testing.T) {
	s := SpendLog{
		RequestID:        "r",
		CallType:         "acompletion",
		PromptTokens:     "0",
		CompletionTokens: "0",
	}
	if _, ok := ToRequestLog(s); ok {
		t.Error("zero-token entry should be skipped (pre-call placeholder)")
	}
	// One non-zero is enough to pass
	s.PromptTokens = "1"
	if _, ok := ToRequestLog(s); !ok {
		t.Error("non-zero prompt tokens should not be filtered")
	}
}

func TestToRequestLogStatusAndClientFallback(t *testing.T) {
	rl, ok := ToRequestLog(SpendLog{
		RequestID:        "r",
		CallType:         "acompletion",
		APIKey:           "sk-key",
		Status:           "failure",
		PromptTokens:     "100",
		CompletionTokens: "50",
	})
	if !ok {
		t.Fatal("expected ok=true")
	}
	if rl.Status != "error" {
		t.Errorf("status = %q, want error", rl.Status)
	}
	if rl.Client != "sk-key" {
		t.Errorf("client = %q, want sk-key (api_key fallback)", rl.Client)
	}
}

func TestParseTimeLayouts(t *testing.T) {
	got := parseTime("2024-05-01T10:00:00Z")
	if got.IsZero() {
		t.Fatal("RFC3339 should parse")
	}
	if got.Year() != 2024 || got.Month() != time.May {
		t.Errorf("parsed = %v", got)
	}
	if !parseTime("garbage").IsZero() {
		t.Error("garbage should yield zero time")
	}
}

// TestExtractToolMetadataOpenAIFormat verifies the primary OpenAI tool_calls
// format ({type:"function", function:{name,...}}) is parsed correctly.
// This is what LiteLLM spend-logs emit.
func TestExtractToolMetadataOpenAIFormat(t *testing.T) {
	raw := json.RawMessage(`[
		{"id":"call_abc","type":"function","function":{"name":"read_file","arguments":"{}"}},
		{"id":"call_def","type":"function","function":{"name":"write_file","arguments":"{}"}},
		{"id":"call_ghi","type":"function","function":{"name":"read_file","arguments":"{}"}}
	]`)

	count, toolsJSON := extractToolMetadata(raw)

	if count != 3 {
		t.Errorf("tool_call_count = %d, want 3", count)
	}

	var entries []ToolCallEntry
	if err := json.Unmarshal(toolsJSON, &entries); err != nil {
		t.Fatalf("unmarshal tools JSONB: %v", err)
	}
	if len(entries) != 3 {
		t.Fatalf("entries len = %d, want 3", len(entries))
	}

	// Verify names extracted from function.name
	names := map[string]int{}
	for _, e := range entries {
		names[e.Name]++
		if e.Source != "spend_logs" {
			t.Errorf("entry %q source = %q, want spend_logs", e.Name, e.Source)
		}
		// Latency/tokens/status must be nil — not available from spend_logs.
		if e.LatencyMs != nil || e.InputTokens != nil || e.OutputTokens != nil || e.Status != nil {
			t.Errorf("entry %q: expected all enrichment fields nil from spend_logs", e.Name)
		}
	}
	if names["read_file"] != 2 {
		t.Errorf("read_file count = %d, want 2", names["read_file"])
	}
	if names["write_file"] != 1 {
		t.Errorf("write_file count = %d, want 1", names["write_file"])
	}
}

// TestExtractToolMetadataCallIDPreserved verifies the tool_call_id is carried through.
func TestExtractToolMetadataCallIDPreserved(t *testing.T) {
	raw := json.RawMessage(`[
		{"id":"call_xyz","type":"function","function":{"name":"list_dir","arguments":"{}"}}
	]`)
	count, toolsJSON := extractToolMetadata(raw)
	if count != 1 {
		t.Errorf("count = %d, want 1", count)
	}
	var entries []ToolCallEntry
	if err := json.Unmarshal(toolsJSON, &entries); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if entries[0].ToolCallID != "call_xyz" {
		t.Errorf("tool_call_id = %q, want call_xyz", entries[0].ToolCallID)
	}
}

// TestExtractToolMetadataFallbackTopLevelName verifies that non-standard formats
// with a top-level "name" field are still handled gracefully.
func TestExtractToolMetadataFallbackTopLevelName(t *testing.T) {
	raw := json.RawMessage(`[{"name":"legacy_tool","status":"ok"}]`)
	count, toolsJSON := extractToolMetadata(raw)
	if count != 1 {
		t.Errorf("count = %d, want 1", count)
	}
	var entries []ToolCallEntry
	if err := json.Unmarshal(toolsJSON, &entries); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(entries) == 0 || entries[0].Name != "legacy_tool" {
		t.Errorf("fallback name not extracted: entries=%v", entries)
	}
}

// TestExtractToolMetadataCountIncludesUnnamed verifies that tool_call_count
// equals the raw array length even when name extraction fails for some entries.
func TestExtractToolMetadataCountIncludesUnnamed(t *testing.T) {
	raw := json.RawMessage(`[
		{"id":"call_1","type":"function","function":{"name":"known_tool","arguments":"{}"}},
		{"id":"call_2","type":"unknown"},
		{"id":"call_3"}
	]`)
	count, toolsJSON := extractToolMetadata(raw)

	// Raw count must reflect all 3 entries.
	if count != 3 {
		t.Errorf("count = %d, want 3 (includes unnamed)", count)
	}

	// Only the parseable entry ends up in the JSONB array.
	var entries []ToolCallEntry
	if err := json.Unmarshal(toolsJSON, &entries); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(entries) != 1 {
		t.Errorf("JSONB entries len = %d, want 1", len(entries))
	}
}

// TestExtractToolMetadataEmpty covers nil / empty / non-array inputs.
func TestExtractToolMetadataEmpty(t *testing.T) {
	for _, raw := range []json.RawMessage{nil, {}, []byte("[]"), []byte("{}")} {
		count, toolsJSON := extractToolMetadata(raw)
		if count != 0 {
			t.Errorf("input %q: count = %d, want 0", string(raw), count)
		}
		if string(toolsJSON) != "[]" {
			t.Errorf("input %q: tools = %q, want []", string(raw), string(toolsJSON))
		}
	}
}

// TestToRequestLogWithToolCalls verifies end-to-end: a SpendLog with OpenAI-format
// tool_calls produces a RequestLog with the correct tool_call_count and non-empty
// tools JSONB.
func TestToRequestLogWithToolCalls(t *testing.T) {
	s := SpendLog{
		RequestID:        "req-tools",
		CallType:         "acompletion",
		Model:            "gpt-4o",
		StartTime:        "2024-05-01T10:00:00Z",
		EndTime:          "2024-05-01T10:00:05Z",
		Status:           "success",
		PromptTokens:     "200",
		CompletionTokens: "80",
		ToolCalls: json.RawMessage(`[
			{"id":"call_1","type":"function","function":{"name":"read_file","arguments":"{}"}},
			{"id":"call_2","type":"function","function":{"name":"read_file","arguments":"{}"}}
		]`),
	}
	rl, ok := ToRequestLog(s)
	if !ok {
		t.Fatal("expected ok=true")
	}
	if rl.ToolCallCount != 2 {
		t.Errorf("ToolCallCount = %d, want 2", rl.ToolCallCount)
	}
	var entries []ToolCallEntry
	if err := json.Unmarshal(rl.Tools, &entries); err != nil {
		t.Fatalf("unmarshal tools: %v", err)
	}
	if len(entries) != 2 {
		t.Errorf("tools entries = %d, want 2", len(entries))
	}
	for _, e := range entries {
		if e.Name != "read_file" {
			t.Errorf("unexpected tool name %q", e.Name)
		}
	}
}

// TestFetchSpendLogsSincePaginates verifies discovery goes through the
// paginated /spend/logs/v2 endpoint with a server-side date window, walking
// all pages. The legacy unfiltered /spend/logs (full-table scan, no limit
// support) must never be hit — that caused unbounded proxy memory/network
// growth (issue #33).
func TestFetchSpendLogsSincePaginates(t *testing.T) {
	var urls []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		urls = append(urls, r.URL.String())
		if r.URL.Path != "/spend/logs/v2" {
			t.Errorf("unexpected path %q", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Query().Get("page") {
		case "1":
			_, _ = w.Write([]byte(`{"data":[{"request_id":"r1"},{"request_id":"r2"}],"total":3,"page":1,"page_size":2,"total_pages":2}`))
		case "2":
			_, _ = w.Write([]byte(`{"data":[{"request_id":"r3"}],"total":3,"page":2,"page_size":2,"total_pages":2}`))
		default:
			t.Errorf("unexpected page %q", r.URL.Query().Get("page"))
		}
	}))
	defer srv.Close()

	since := time.Date(2024, 5, 1, 10, 0, 0, 0, time.UTC)
	until := time.Date(2024, 5, 1, 12, 0, 0, 0, time.UTC)
	c := NewClient(srv.URL, "")
	logs, err := c.FetchSpendLogsSince(context.Background(), since, until)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(logs) != 3 {
		t.Errorf("logs len = %d, want 3 (both pages)", len(logs))
	}
	if len(urls) != 2 {
		t.Fatalf("requests = %d, want 2", len(urls))
	}
	// Server-side window must be passed in LiteLLM's expected format.
	first := urls[0]
	if !strings.Contains(first, "start_date=2024-05-01+10%3A00%3A00") {
		t.Errorf("missing/incorrect start_date in %q", first)
	}
	if !strings.Contains(first, "end_date=2024-05-01+12%3A00%3A00") {
		t.Errorf("missing/incorrect end_date in %q", first)
	}
	if !strings.Contains(first, "page_size=100") {
		t.Errorf("missing page_size in %q", first)
	}
}

// TestFetchSpendLogsSinceStopsOnEmptyPage guards against looping forever when
// the server reports more pages than it returns data for.
func TestFetchSpendLogsSinceStopsOnEmptyPage(t *testing.T) {
	var calls int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[],"total":0,"page":1,"page_size":100,"total_pages":99}`))
	}))
	defer srv.Close()

	c := NewClient(srv.URL, "")
	logs, err := c.FetchSpendLogsSince(context.Background(), time.Now().Add(-time.Hour), time.Now())
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(logs) != 0 || calls != 1 {
		t.Errorf("logs=%d calls=%d, want 0 logs after exactly 1 call", len(logs), calls)
	}
}

// TestFetchSpendLogDetail verifies the per-record detail fetch uses the
// scoped (indexed) legacy endpoint and surfaces the heavy columns.
func TestFetchSpendLogDetail(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/spend/logs" {
			t.Errorf("unexpected path %q", r.URL.Path)
		}
		if got := r.URL.Query().Get("request_id"); got != "req-42" {
			t.Errorf("request_id = %q, want req-42", got)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`[{"request_id":"req-42","proxy_server_request":{"messages":[{"role":"user","content":"hi"}]},"response":{"model":"qwen2.5"}}]`))
	}))
	defer srv.Close()

	c := NewClient(srv.URL, "")
	detail, found, err := c.FetchSpendLogDetail(context.Background(), "req-42")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !found {
		t.Fatal("expected found=true")
	}
	if detail.RequestID != "req-42" || len(detail.ProxyServerRequest) == 0 || len(detail.Response) == 0 {
		t.Errorf("detail missing heavy fields: %+v", detail)
	}
}

// TestFetchSpendLogDetailNotFound verifies an empty result yields ok=false
// without error, so the poller falls back to the summary row.
func TestFetchSpendLogDetailNotFound(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`[]`))
	}))
	defer srv.Close()

	c := NewClient(srv.URL, "")
	_, found, err := c.FetchSpendLogDetail(context.Background(), "missing")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if found {
		t.Error("expected found=false for empty result")
	}
}

// TestComputeTTFT verifies TTFT extraction from completionStartTime.
func TestComputeTTFT(t *testing.T) {
	tests := []struct {
		name                string
		completionStartStr  string
		startStr            string
		durationMs          float64
		wantMs              float64
	}{
		{
			name:               "normal TTFT",
			completionStartStr: "2024-05-01T10:00:01.000000Z",
			startStr:           "2024-05-01T10:00:00.000000Z",
			durationMs:         5000,
			wantMs:             1000,
		},
		{
			name:               "zero when completionStartTime missing",
			completionStartStr: "",
			startStr:           "2024-05-01T10:00:00.000000Z",
			durationMs:         5000,
			wantMs:             0,
		},
		{
			name:               "clamp to durationMs when TTFT exceeds duration",
			completionStartStr: "2024-05-01T10:00:10.000000Z", // 10s after start
			startStr:           "2024-05-01T10:00:00.000000Z",
			durationMs:         5000, // only 5s total — clamp to 5000
			wantMs:             5000,
		},
		{
			name:               "clamp to zero when negative",
			completionStartStr: "2024-05-01T09:59:59.000000Z", // before start
			startStr:           "2024-05-01T10:00:00.000000Z",
			durationMs:         5000,
			wantMs:             0,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := computeTTFT(tt.completionStartStr, tt.startStr, tt.durationMs)
			if got != tt.wantMs {
				t.Errorf("computeTTFT = %v ms, want %v ms", got, tt.wantMs)
			}
		})
	}
}

// TestToRequestLogTTFT verifies that TTFT is computed from completionStartTime
// in the full ToRequestLog pipeline.
func TestToRequestLogTTFT(t *testing.T) {
	s := SpendLog{
		RequestID:           "req-ttft",
		CallType:            "acompletion",
		Model:               "gpt-4",
		StartTime:           "2024-05-01T10:00:00.000000Z",
		CompletionStartTime: "2024-05-01T10:00:01.500000Z", // 1500ms after start
		EndTime:             "2024-05-01T10:00:05.000000Z", // 5000ms duration
		Status:              "success",
		PromptTokens:        "150",
		CompletionTokens:    "60",
	}
	rl, ok := ToRequestLog(s)
	if !ok {
		t.Fatal("expected ok=true")
	}
	if rl.TTFTMs != 1500 {
		t.Errorf("TTFTMs = %v, want 1500", rl.TTFTMs)
	}
	if rl.DurationMs != 5000 {
		t.Errorf("DurationMs = %v, want 5000", rl.DurationMs)
	}
}

// ---- Turn Grouping Tests ---------------------------------------------------

func TestToRequestLogTurnGroupKeySet(t *testing.T) {
	s := SpendLog{
		RequestID:        "req-turn-1",
		CallType:         "acompletion",
		Model:            "gpt-4",
		SessionID:        "session-test-001",
		StartTime:        "2024-05-01T10:00:00.000000Z",
		EndTime:          "2024-05-01T10:00:05.000000Z",
		Status:           "success",
		PromptTokens:     "150",
		CompletionTokens: "60",
		ProxyServerRequest: json.RawMessage(`{"messages":[{"role":"user","content":"Hello"},{"role":"assistant","content":"Hi there!"}]}`),
	}
	rl, ok := ToRequestLog(s)
	if !ok {
		t.Fatal("expected ok=true")
	}

	// TurnGroupKey should be non-empty for valid session + messages
	if rl.TurnGroupKey == "" {
		t.Error("TurnGroupKey should not be empty for valid input")
	}

	// Should be exactly 32 hex characters [0-9a-f] (16 bytes → 32 hex chars = 128 bits)
	if len(rl.TurnGroupKey) != 32 {
		t.Errorf("TurnGroupKey length = %d, want 32", len(rl.TurnGroupKey))
	}
	for i, c := range rl.TurnGroupKey {
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			t.Errorf("TurnGroupKey[%d] = %q is not a valid hex char", i, string(c))
		}
	}
}

func TestToRequestLogTurnGroupKeyConsistency(t *testing.T) {
	// In the new architecture, litellm.ToRequestLog always emits a per-request
	// fallback key (SHA256(requestID)). The grouper is responsible for assigning
	// the canonical shared key after synthetic_session_id is known.
	// Two requests with different IDs therefore produce DIFFERENT keys here —
	// the grouper will later assign them the same canonical key.
	msg := json.RawMessage(`{"messages":[{"role":"user","content":"Hello world"},{"role":"assistant","content":"Hi"}]}`)
	s1 := SpendLog{
		RequestID:          "req-turn-a",
		CallType:           "acompletion",
		Model:              "gpt-4",
		StartTime:          "2024-05-01T10:00:00.000000Z",
		EndTime:            "2024-05-01T10:00:05.000000Z",
		Status:             "success",
		PromptTokens:       "100",
		CompletionTokens:   "50",
		ProxyServerRequest: msg,
	}
	s2 := s1
	s2.RequestID = "req-turn-b"

	rl1, ok := ToRequestLog(s1)
	if !ok {
		t.Fatal("expected ok=true for first")
	}
	rl2, ok := ToRequestLog(s2)
	if !ok {
		t.Fatal("expected ok=true for second")
	}

	// Each request gets its own per-request fallback key at ingest time.
	// The grouper will overwrite these with the canonical shared key.
	if rl1.TurnGroupKey == rl2.TurnGroupKey {
		t.Error("expected different per-request fallback keys for different requestIDs")
	}
	if rl1.TurnGroupKey == "" || rl2.TurnGroupKey == "" {
		t.Error("TurnGroupKey must always be non-empty")
	}
}

func TestToRequestLogTurnGroupKeyDifferentSession(t *testing.T) {
	// session_id is no longer used for grouping — it's never set by agentic
	// clients (GitHub Copilot CLI, Claude Code, etc.) since they have no
	// knowledge of LiteLLM. Two requests with the same request_id but different
	// session_ids produce the same key (SHA256(requestID)), confirming session_id
	// is not part of the per-request fallback hash.
	msg := json.RawMessage(`{"messages":[{"role":"user","content":"Hello world"}]}`)
	s1 := SpendLog{
		RequestID:          "req-same-for-both",
		CallType:           "acompletion",
		Model:              "gpt-4",
		SessionID:          "session-alpha",
		StartTime:          "2024-05-01T10:00:00.000000Z",
		EndTime:            "2024-05-01T10:00:05.000000Z",
		Status:             "success",
		PromptTokens:       "100",
		CompletionTokens:   "50",
		ProxyServerRequest: msg,
	}
	s2 := s1
	s2.SessionID = "session-beta" // session_id is ignored in the new algorithm

	rl1, ok := ToRequestLog(s1)
	if !ok {
		t.Fatal("expected ok=true for first")
	}
	rl2, ok := ToRequestLog(s2)
	if !ok {
		t.Fatal("expected ok=true for second")
	}

	// Same request_id → same fallback key regardless of session_id.
	if rl1.TurnGroupKey != rl2.TurnGroupKey {
		t.Errorf("expected identical per-request keys when requestID is the same; session_id not used: %q vs %q",
			rl1.TurnGroupKey, rl2.TurnGroupKey)
	}
}

func TestToRequestLogTurnGroupKeyDifferentMessage(t *testing.T) {
	s1 := SpendLog{
		RequestID:        "req-diff-msg",
		CallType:         "acompletion",
		Model:            "gpt-4",
		SessionID:        "session-same-msgs",
		StartTime:        "2024-05-01T10:00:00.000000Z",
		EndTime:          "2024-05-01T10:00:05.000000Z",
		Status:           "success",
		PromptTokens:     "100",
		CompletionTokens: "50",
		ProxyServerRequest: json.RawMessage(`{"messages":[{"role":"user","content":"First message"}]}`),
	}

	s2 := s1
	s2.RequestID = "req-diff-msg-2"
	s2.ProxyServerRequest = json.RawMessage(`{"messages":[{"role":"user","content":"Second message"}]}`) // Different message

	rl1, ok := ToRequestLog(s1)
	if !ok {
		t.Fatal("expected ok=true for first")
	}
	rl2, ok := ToRequestLog(s2)
	if !ok {
		t.Fatal("expected ok=true for second")
	}

	if rl1.TurnGroupKey == rl2.TurnGroupKey {
		t.Error("TurnGroupKey should differ for different user messages with same session")
	}
}

func TestToRequestLogTurnGroupKeyNoSessionID(t *testing.T) {
	s := SpendLog{
		RequestID:        "req-no-session",
		CallType:         "acompletion",
		Model:            "gpt-4",
		SessionID:        "", // Empty session ID
		StartTime:        "2024-05-01T10:00:00.000000Z",
		EndTime:          "2024-05-01T10:00:05.000000Z",
		Status:           "success",
		PromptTokens:     "100",
		CompletionTokens: "50",
		ProxyServerRequest: json.RawMessage(`[{"role":"user","content":"Hello"}]`),
	}

	rl, ok := ToRequestLog(s)
	if !ok {
		t.Fatal("expected ok=true (record is valid)")
	}

	// Empty session ID → fallback to request_id hash for unique turn key
	if rl.TurnGroupKey == "" {
		t.Error("TurnGroupKey should not be empty when session_id is missing — uses requestID fallback")
	}
	if len(rl.TurnGroupKey) != 32 {
		t.Errorf("TurnGroupKey length = %d, want 32", len(rl.TurnGroupKey))
	}

	// Verify it's a valid hex key derived from request_id
	for i, c := range rl.TurnGroupKey {
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			t.Errorf("TurnGroupKey[%d] = %q is not a valid hex char", i, string(c))
		}
	}

	// Verify it's deterministic — same request_id produces same key even without session
	s2 := SpendLog{
		RequestID:        "req-no-session", // Same ID
		CallType:         "acompletion",
		Model:            "gpt-4",
		SessionID:        "",
		StartTime:        "2024-05-01T10:00:00.000000Z",
		EndTime:          "2024-05-01T10:00:05.000000Z",
		Status:           "success",
		PromptTokens:     "100",
		CompletionTokens: "50",
	}
	rl2, ok := ToRequestLog(s2)
	if !ok {
		t.Fatal("expected ok=true for duplicate")
	}
	if rl.TurnGroupKey != rl2.TurnGroupKey {
		t.Error("TurnGroupKey should be consistent across same request_id (fallback to requestID)")
	}
}

func TestToRequestLogTurnGroupKeyNoPromptMessages(t *testing.T) {
	s := SpendLog{
		RequestID:        "req-no-prompts",
		CallType:         "acompletion",
		Model:            "gpt-4",
		SessionID:        "session-with-prompt-messages",
		StartTime:        "2024-05-01T10:00:00.000000Z",
		EndTime:          "2024-05-01T10:00:05.000000Z",
		Status:           "success",
		PromptTokens:     "100",
		CompletionTokens: "50",
		// No ProxyServerRequest → no prompt messages
	}

	rl, ok := ToRequestLog(s)
	if !ok {
		t.Fatal("expected ok=true (record is valid)")
	}

	// Missing prompt messages → fallback to request_id hash for unique turn key
	if rl.TurnGroupKey == "" {
		t.Error("TurnGroupKey should not be empty when no prompt messages — uses requestID fallback")
	}
}

func TestToRequestLogTurnGroupKeyTruncation(t *testing.T) {
	// Create a message that exceeds 1024 chars to verify truncation behavior
	longMessage := strings.Repeat("a", 2048)
	s := SpendLog{
		RequestID:        "req-truncate",
		CallType:         "acompletion",
		Model:            "gpt-4",
		SessionID:        "session-long-msg",
		StartTime:        "2024-05-01T10:00:00.000000Z",
		EndTime:          "2024-05-01T10:00:05.000000Z",
		Status:           "success",
		PromptTokens:     "100",
		CompletionTokens: "50",
		ProxyServerRequest: json.RawMessage(fmt.Sprintf(`{"messages":[{"role":"user","content":"%s"}]}`, longMessage)),
	}

	rl, ok := ToRequestLog(s)
	if !ok {
		t.Fatal("expected ok=true")
	}

	// Should still produce a valid 32-char hex key (message is truncated before hashing)
	if len(rl.TurnGroupKey) != 32 {
		t.Errorf("TurnGroupKey length = %d, want 32", len(rl.TurnGroupKey))
	}

	// Verify it's consistent with a pre-truncated message
	s2 := s
	shortMessage := longMessage[:1024]
	s2.ProxyServerRequest = json.RawMessage(fmt.Sprintf(`{"messages":[{"role":"user","content":"%s"}]}`, shortMessage))
	rl2, ok := ToRequestLog(s2)
	if !ok {
		t.Fatal("expected ok=true for truncated version")
	}

	if rl.TurnGroupKey != rl2.TurnGroupKey {
		t.Error("TurnGroupKey should be same for 2048-char msg and pre-truncated 1024-char msg (both truncate to 1024)")
	}
}

func TestToRequestLogTurnGroupKeyInvalidJSON(t *testing.T) {
	s := SpendLog{
		RequestID:        "req-invalid-json",
		CallType:         "acompletion",
		Model:            "gpt-4",
		SessionID:        "session-invalid-json",
		StartTime:        "2024-05-01T10:00:00.000000Z",
		EndTime:          "2024-05-01T10:00:05.000000Z",
		Status:           "success",
		PromptTokens:     "100",
		CompletionTokens: "50",
		// Invalid JSON in ProxyServerRequest
		ProxyServerRequest: json.RawMessage(`not valid json`),
	}

	rl, ok := ToRequestLog(s)
	if !ok {
		t.Fatal("expected ok=true (record is valid)")
	}

	// Invalid JSON → normalizeUserMessage returns "" → fallback to request_id hash for unique turn key
	if rl.TurnGroupKey == "" {
		t.Error("TurnGroupKey should not be empty — uses requestID fallback when user message is unparseable")
	}
}

func TestToRequestLogTurnGroupKeyNoUserRole(t *testing.T) {
	s := SpendLog{
		RequestID:        "req-no-user-role",
		CallType:         "acompletion",
		Model:            "gpt-4",
		SessionID:        "session-no-user-role",
		StartTime:        "2024-05-01T10:00:00.000000Z",
		EndTime:          "2024-05-01T10:00:05.000000Z",
		Status:           "success",
		PromptTokens:     "100",
		CompletionTokens: "50",
		// Only assistant role, no user role
		ProxyServerRequest: json.RawMessage(`[{"role":"assistant","content":"Hello"},{"role":"system","content":"Be helpful"}]`),
	}

	rl, ok := ToRequestLog(s)
	if !ok {
		t.Fatal("expected ok=true (record is valid)")
	}

	// No user role → normalizeUserMessage returns "" → fallback to request_id hash for unique turn key
	if rl.TurnGroupKey == "" {
		t.Error("TurnGroupKey should not be empty — uses requestID fallback when no user message exists")
	}
}

func TestToRequestLogTurnGroupKeyMixedCaseUserRole(t *testing.T) {
	s := SpendLog{
		RequestID:        "req-mixed-case",
		CallType:         "acompletion",
		Model:            "gpt-4",
		SessionID:        "session-mixed-case",
		StartTime:        "2024-05-01T10:00:00.000000Z",
		EndTime:          "2024-05-01T10:00:05.000000Z",
		Status:           "success",
		PromptTokens:     "100",
		CompletionTokens: "50",
		// Mixed case role should be normalized to lowercase
		ProxyServerRequest: json.RawMessage(`{"messages":[{"role":"USER","content":"Hello"}]}`),
	}

	rl, ok := ToRequestLog(s)
	if !ok {
		t.Fatal("expected ok=true")
	}

	// "USER" (uppercase) should match as user role → non-empty turn group key
	if rl.TurnGroupKey == "" {
		t.Error("TurnGroupKey should be non-empty for USER (mixed case) role")
	}
}
