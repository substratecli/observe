package grouper

import (
	"testing"
)

// ---- lastUserMessage --------------------------------------------------------

func TestLastUserMessageBasic(t *testing.T) {
	raw := `[{"role":"system","content":"You are helpful"},{"role":"user","content":"What is 2+2?"}]`
	got := lastUserMessage(raw)
	if got != "What is 2+2?" {
		t.Errorf("got %q, want %q", got, "What is 2+2?")
	}
}

func TestLastUserMessageMultiTurn(t *testing.T) {
	// Agentic tools include full conversation history; the LAST user message is
	// the live prompt the model is responding to.
	raw := `[
		{"role":"user","content":"First prompt"},
		{"role":"assistant","content":"First response"},
		{"role":"user","content":"Second prompt"}
	]`
	got := lastUserMessage(raw)
	if got != "Second prompt" {
		t.Errorf("got %q, want %q", got, "Second prompt")
	}
}

func TestLastUserMessageNoUser(t *testing.T) {
	raw := `[{"role":"system","content":"sys"},{"role":"assistant","content":"hello"}]`
	if got := lastUserMessage(raw); got != "" {
		t.Errorf("expected empty string, got %q", got)
	}
}

func TestLastUserMessageEmpty(t *testing.T) {
	if got := lastUserMessage(""); got != "" {
		t.Errorf("expected empty for empty input, got %q", got)
	}
	if got := lastUserMessage("[]"); got != "" {
		t.Errorf("expected empty for empty array, got %q", got)
	}
}

func TestLastUserMessageInvalidJSON(t *testing.T) {
	if got := lastUserMessage("not json"); got != "" {
		t.Errorf("expected empty for invalid JSON, got %q", got)
	}
}

func TestLastUserMessageTruncation(t *testing.T) {
	long := make([]byte, 2048)
	for i := range long {
		long[i] = 'a'
	}
	raw := `[{"role":"user","content":"` + string(long) + `"}]`
	got := lastUserMessage(raw)
	if len(got) != 1024 {
		t.Errorf("expected truncation to 1024 chars, got %d", len(got))
	}
}

// ---- computeTurnKey ---------------------------------------------------------

func TestComputeTurnKeyBasic(t *testing.T) {
	msgs := `[{"role":"user","content":"implement the foo feature"}]`
	key := computeTurnKey("syn-session-001", msgs)
	if key == "" {
		t.Fatal("expected non-empty key")
	}
	if len(key) != 32 {
		t.Errorf("key length = %d, want 32 hex chars", len(key))
	}
	// Deterministic: same inputs → same key.
	key2 := computeTurnKey("syn-session-001", msgs)
	if key != key2 {
		t.Error("computeTurnKey is not deterministic")
	}
}

func TestComputeTurnKeySamePromptSameSession(t *testing.T) {
	// The core invariant: 11 API calls triggered by one user prompt, all in the
	// same synthetic session, must get the same turn_group_key.
	msgs := `[{"role":"user","content":"As the Principal Software Architect..."}]`
	key1 := computeTurnKey("syn-abc123", msgs)
	key2 := computeTurnKey("syn-abc123", msgs)
	if key1 != key2 {
		t.Errorf("same session + same prompt must produce same key: %q vs %q", key1, key2)
	}
}

func TestComputeTurnKeyDifferentPrompts(t *testing.T) {
	// Different last user message → different turn.
	msgs1 := `[{"role":"user","content":"First task"}]`
	msgs2 := `[{"role":"user","content":"Different task"}]`
	key1 := computeTurnKey("syn-abc123", msgs1)
	key2 := computeTurnKey("syn-abc123", msgs2)
	if key1 == key2 {
		t.Error("different prompts must produce different turn keys")
	}
}

func TestComputeTurnKeyDifferentSessions(t *testing.T) {
	// Same prompt but different session → different turn key.
	msgs := `[{"role":"user","content":"do something"}]`
	key1 := computeTurnKey("syn-session-A", msgs)
	key2 := computeTurnKey("syn-session-B", msgs)
	if key1 == key2 {
		t.Error("same prompt in different sessions must produce different turn keys")
	}
}

func TestComputeTurnKeyEmptyInputs(t *testing.T) {
	msgs := `[{"role":"user","content":"hello"}]`
	if got := computeTurnKey("", msgs); got != "" {
		t.Errorf("empty synID must return empty key, got %q", got)
	}
	if got := computeTurnKey("syn-abc", ""); got != "" {
		t.Errorf("empty promptMessages must return empty key, got %q", got)
	}
	if got := computeTurnKey("syn-abc", "[]"); got != "" {
		t.Errorf("empty messages array must return empty key, got %q", got)
	}
}

func TestComputeTurnKeyMultiTurnHistory(t *testing.T) {
	// Multi-turn history: the key is anchored on the LAST user message.
	// Two requests that share the same last user prompt (same turn) but have
	// different prior history should produce the same key.
	msgs1 := `[{"role":"user","content":"hi"},{"role":"assistant","content":"hello"},{"role":"user","content":"do the task"}]`
	msgs2 := `[{"role":"user","content":"do the task"}]` // same last user message, less history
	key1 := computeTurnKey("syn-xyz", msgs1)
	key2 := computeTurnKey("syn-xyz", msgs2)
	if key1 != key2 {
		t.Errorf("same last user message must produce same key regardless of history length: %q vs %q", key1, key2)
	}
}
