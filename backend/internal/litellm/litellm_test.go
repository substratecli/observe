package litellm

import (
	"context"
	"encoding/json"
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

// TestFetchSpendLogsNoDateFilter documents that FetchSpendLogs no longer uses
// start_date/end_date params (LiteLLM's date filter is unreliable across versions).
// Timestamp-based filtering is done in Go using the poll cursor instead.
func TestFetchSpendLogsNoDateFilter(t *testing.T) {
	// Verify FetchSpendLogs calls /spend/logs with only a limit param.
	var gotURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotURL = r.URL.String()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`[]`))
	}))
	defer srv.Close()

	c := NewClient(srv.URL, "")
	_, err := c.FetchSpendLogs(context.Background(), 10)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if strings.Contains(gotURL, "start_date") || strings.Contains(gotURL, "end_date") {
		t.Errorf("FetchSpendLogs must not use date params; got URL %q", gotURL)
	}
	if !strings.Contains(gotURL, "limit=10") {
		t.Errorf("FetchSpendLogs should pass limit param; got URL %q", gotURL)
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
