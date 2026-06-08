// Package grouper assigns synthetic_session_id values to request_logs rows that
// lack one. It uses a time-gap heuristic partitioned by (client, model):
// consecutive requests from the same client+model pair within GapMinutes of
// each other are placed in the same synthetic session.
//
// After assigning synthetic_session_id, the grouper also assigns a canonical
// turn_group_key using SHA256(synID + ":" + lastUserMessage(prompt_messages)).
// This is the correct grouping anchor because agentic clients (GitHub Copilot
// CLI, Claude Code, Cursor, etc.) never pass a LiteLLM session_id — they have
// no knowledge of LiteLLM, which sits transparently between them and the model.
package grouper

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/substrate-observe/backend/internal/db"
)

const (
	defaultGapMinutes = 30
	maxRowsPerRun     = 5000
	tickInterval      = 30 * time.Second

	// groupingDelay is how long a row must have been in the DB before it is
	// eligible for grouping. A short buffer (1 min) ensures in-flight writes
	// are fully committed before the grouper reads them. It does NOT need to
	// equal the session gap — GrouperContext seeding handles continuity so rows
	// that arrive after a gap are still correctly joined to the open session.
	groupingDelay = 1 * time.Minute
)

// SessionGrouper periodically assigns synthetic_session_id to ungrouped rows.
type SessionGrouper struct {
	store      *db.Store
	GapMinutes int
}

// New creates a SessionGrouper. SESSION_GAP_MINUTES env var overrides the
// default gap of 30 minutes.
func New(store *db.Store) *SessionGrouper {
	gap := defaultGapMinutes
	if v := os.Getenv("SESSION_GAP_MINUTES"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			gap = n
		}
	}
	return &SessionGrouper{store: store, GapMinutes: gap}
}

// Run starts the periodic grouping loop. It processes ungrouped rows
// immediately on startup (backfill) then again every tickInterval.
// Returns when ctx is cancelled.
func (g *SessionGrouper) Run(ctx context.Context) {
	if !g.store.Enabled() {
		log.Println("Session grouper: database unavailable, skipping")
		return
	}
	log.Printf("Session grouper starting (gap=%dm, tick=%s)", g.GapMinutes, tickInterval)
	g.group(ctx)

	ticker := time.NewTicker(tickInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
			g.group(ctx)
		case <-ctx.Done():
			return
		}
	}
}

// partitionKey uniquely identifies a (client, model) stream.
type partitionKey struct{ client, model string }

// partitionState tracks the open group for one (client, model) partition.
type partitionState struct {
	synID  string
	lastTs time.Time
}

func (g *SessionGrouper) group(ctx context.Context) {
	gap := time.Duration(g.GapMinutes) * time.Minute

	// Only process rows older than groupingDelay. This short buffer ensures
	// in-flight DB writes have committed before we read them. It is NOT the
	// session gap — GrouperContext seeding means future rows within the gap
	// will always join an already-open session on the next tick.
	cutoff := time.Now().Add(-groupingDelay)

	// Seed open groups from the most recent already-grouped row per partition.
	ctxRows, err := g.store.QueryGrouperContext(ctx)
	if err != nil {
		log.Printf("Session grouper: QueryGrouperContext error: %v", err)
		return
	}
	state := make(map[partitionKey]*partitionState, len(ctxRows))
	for _, c := range ctxRows {
		k := partitionKey{c.Client, c.Model}
		state[k] = &partitionState{synID: c.SynID, lastTs: c.LastTs}
	}

	// Fetch ungrouped rows ordered by (client, model, ts) so we can walk each
	// partition in sequence without sorting in Go.
	rows, err := g.store.QueryUngroupedRows(ctx, cutoff, maxRowsPerRun)
	if err != nil {
		log.Printf("Session grouper: QueryUngroupedRows error: %v", err)
		return
	}
	if len(rows) == 0 {
		return
	}

	assignments := make(map[string]string, len(rows))
	for _, row := range rows {
		k := partitionKey{row.Client, row.Model}
		st, ok := state[k]

		if !ok || row.Ts.Sub(st.lastTs) > gap {
			// Start a new synthetic session: use this row's ID as the group anchor.
			st = &partitionState{synID: row.ID, lastTs: row.Ts}
			state[k] = st
		} else {
			st.lastTs = row.Ts
		}

		assignments[row.ID] = st.synID
	}

	if err := g.store.BulkSetSyntheticSessionIDs(ctx, assignments); err != nil {
		log.Printf("Session grouper: BulkSetSyntheticSessionIDs error: %v", err)
		return
	}

	// Compute canonical turn_group_key for each row now that synthetic_session_id
	// is known. All API calls triggered by the same user prompt share the same
	// (synID, lastUserMessage) → same hash → same turn_group_key → one turn.
	turnKeys := make(map[string]string, len(rows))
	for _, row := range rows {
		synID := assignments[row.ID]
		if key := computeTurnKey(synID, row.PromptMessages); key != "" {
			turnKeys[row.ID] = key
		}
	}
	if len(turnKeys) > 0 {
		if err := g.store.BulkSetTurnGroupKeys(ctx, turnKeys); err != nil {
			log.Printf("Session grouper: BulkSetTurnGroupKeys error: %v", err)
		}
	}

	log.Printf("Session grouper: assigned %d rows → %d synthetic sessions, %d turn keys",
		len(assignments), countDistinct(assignments), len(turnKeys))
}

func countDistinct(m map[string]string) int {
	seen := make(map[string]struct{}, len(m))
	for _, v := range m {
		seen[v] = struct{}{}
	}
	return len(seen)
}

// ---- helpers ----------------------------------------------------------------

// lastUserMessage extracts the last user-role message content from a JSON
// messages array. For agentic tools that send the full conversation history
// with every request, the last user message is the prompt the model is
// currently responding to — not the first (which is often a system context).
func lastUserMessage(rawMsg string) string {
	if rawMsg == "" {
		return ""
	}
	var messages []map[string]interface{}
	if err := json.Unmarshal([]byte(rawMsg), &messages); err != nil {
		return ""
	}
	for i := len(messages) - 1; i >= 0; i-- {
		m := messages[i]
		if role, ok := m["role"].(string); ok && strings.ToLower(role) == "user" {
			content := fmt.Sprintf("%v", m["content"])
			if len(content) > 1024 {
				content = content[:1024]
			}
			return content
		}
	}
	return ""
}

// computeTurnKey produces the canonical turn_group_key.
// Algorithm: SHA256(synID + ":" + lastUserMessage)[:16 bytes as hex].
// Returns "" when either input is missing — caller keeps the existing key.
func computeTurnKey(synID, promptMessages string) string {
	userMsg := lastUserMessage(promptMessages)
	if synID == "" || userMsg == "" {
		return ""
	}
	h := sha256.Sum256([]byte(fmt.Sprintf("%s:%s", synID, userMsg)))
	return hex.EncodeToString(h[:16])
}
