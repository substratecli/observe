package litellm

import (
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

func TestToRequestLogStatusAndClientFallback(t *testing.T) {
	rl, _ := ToRequestLog(SpendLog{RequestID: "r", APIKey: "sk-key", Status: "failure"})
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
