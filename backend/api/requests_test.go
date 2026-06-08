package api

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/substrate-observe/backend/internal/db"
)

func TestHandleRequestsStoreDisabled(t *testing.T) {
	h := NewHandler("http://localhost:9090") // no store attached
	req := httptest.NewRequest(http.MethodGet, "/api/requests", nil)
	rec := httptest.NewRecorder()
	h.handleRequests(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", rec.Code)
	}
}

func TestPerRequestTPS(t *testing.T) {
	// decode time = duration - ttft = 1000 - 200 = 800ms; 80 tokens -> 100 t/s.
	got := perRequestTPS(db.RequestLog{TokensOut: 80, DurationMs: 1000, TTFTMs: 200})
	if got < 99 || got > 101 {
		t.Errorf("tps = %v, want ~100", got)
	}
	// No ttft -> falls back to full duration: 50 tokens / 0.5s = 100 t/s.
	got = perRequestTPS(db.RequestLog{TokensOut: 50, DurationMs: 500, TTFTMs: 0})
	if got < 99 || got > 101 {
		t.Errorf("fallback tps = %v, want ~100", got)
	}
	// No output tokens -> 0.
	if got := perRequestTPS(db.RequestLog{TokensOut: 0, DurationMs: 1000}); got != 0 {
		t.Errorf("zero-output tps = %v, want 0", got)
	}
}

func TestNormaliseStatus(t *testing.T) {
	cases := map[string]string{"ok": "ok", "OK": "ok", "error": "error", "timeout": "timeout", "weird": "", "": ""}
	for in, want := range cases {
		if got := normaliseStatus(in); got != want {
			t.Errorf("normaliseStatus(%q) = %q, want %q", in, got, want)
		}
	}
}
