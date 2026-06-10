// Package litellm polls a LiteLLM proxy's /spend/logs endpoint and persists each
// request into our PostgreSQL request_logs table, so the Job History screen is
// served from our own store rather than hitting LiteLLM on every page load.
package litellm

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/substrate-observe/backend/internal/db"
)

// computeTurnGroupKey produces a per-request fallback turn key used only when
// the grouper cannot compute a canonical key (e.g. prompt_messages is absent).
// Agentic clients (GitHub Copilot CLI, Claude Code, Cursor, etc.) never pass a
// LiteLLM session_id — they have no knowledge of LiteLLM. The canonical
// turn_group_key is therefore set by the grouper after synthetic_session_id is
// known; this function's output is overwritten by that pass for any row that has
// prompt_messages populated.
func computeTurnGroupKey(requestID string) string {
	if requestID != "" {
		h := sha256.Sum256([]byte(requestID))
		return hex.EncodeToString(h[:16])
	}
	h := sha256.Sum256([]byte(fmt.Sprintf("no-key-%d", time.Now().UnixNano())))
	return hex.EncodeToString(h[:16])
}

// lastUserMessage extracts the last user-role message content from a JSONB
// messages array. For agentic tools that send the full conversation history
// with every request, the last user message is the prompt the model is
// currently responding to — the first message is often a stale system context.
// Input format: [{"role": "user"|"assistant"|"system", "content": "..."}]
func lastUserMessage(rawMsg string) string {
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

// Client talks to a LiteLLM proxy's management API.
type Client struct {
	baseURL string
	apiKey  string
	http    *http.Client
}

// ModelInfo represents a model from LiteLLM's /v1/models endpoint.
type ModelInfo struct {
	ID      string `json:"id"`
	Object  string `json:"object"`
	Created int64  `json:"created"`
	OwnedBy string `json:"owned_by"`
}

// ListModels fetches registered models from the LiteLLM proxy's /v1/models endpoint.
func (c *Client) ListModels(ctx context.Context) ([]string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/v1/models", nil)
	if err != nil {
		return nil, err
	}
	if c.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.apiKey)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	var listResp struct{ Data []ModelInfo `json:"data"` }
	if err := json.NewDecoder(resp.Body).Decode(&listResp); err != nil {
		return nil, fmt.Errorf("decode models: %w", err)
	}

	seen := map[string]bool{}
	var ids []string
	for _, m := range listResp.Data {
		id := strings.TrimSpace(m.ID)
		if id != "" && !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	return ids, nil
}

// NewClient builds a LiteLLM client. apiKey (the proxy master key) may be empty
// if the proxy does not require auth.
func NewClient(baseURL, apiKey string) *Client {
	return &Client{
		baseURL: strings.TrimRight(baseURL, "/"),
		apiKey:  apiKey,
		http:    &http.Client{Timeout: 30 * time.Second},
	}
}

// SpendLog is the subset of a LiteLLM /spend/logs record we care about. LiteLLM
// returns timestamps as strings and is loose about numeric types, so several
// fields are decoded leniently. tool_extra captures any additional fields returned
// by LiteLLM (e.g., tool_calls for OpenAI-format responses) that we can extract.
type SpendLog struct {
	RequestID        string      `json:"request_id"`
	CallType         string      `json:"call_type"`
	APIKey           string      `json:"api_key"`
	Spend            float64     `json:"spend"`
	TotalTokens      json.Number `json:"total_tokens"`
	PromptTokens     json.Number `json:"prompt_tokens"`
	CompletionTokens json.Number `json:"completion_tokens"`
	StartTime            string      `json:"startTime"`
	EndTime              string      `json:"endTime"`
	CompletionStartTime  string      `json:"completionStartTime"`
	Model                string      `json:"model"`
	User             string      `json:"user"`
	EndUser          string      `json:"end_user"`
	Status           string      `json:"status"`
	// tool_calls captures OpenAI-format tool call arrays from LiteLLM responses.
	ToolCalls json.RawMessage `json:"tool_calls,omitempty"`
	// Session / prompt fields — populated when STORE_PROMPTS_IN_SPEND_LOGS=true.
	SessionID        string          `json:"session_id,omitempty"`
	Messages         json.RawMessage `json:"messages,omitempty"`           // deprecated: always {} in newer LiteLLM versions
	Response         json.RawMessage `json:"response,omitempty"`           // completion response
	ProxyServerRequest json.RawMessage `json:"proxy_server_request,omitempty"` // nested request data with actual prompts
}

// v2 pagination bounds. page_size is capped at 100 by LiteLLM; maxSpendLogPages
// bounds a single poll to 2000 records so a huge backlog cannot blow up either
// side. Records are returned newest-first, so truncation drops the oldest in
// the window; the next poll's cursor overlap picks them up.
const (
	spendLogsPageSize = 100
	maxSpendLogPages  = 20
	// spendLogsDateLayout is the timestamp format /spend/logs/v2 parses
	// ("%Y-%m-%d %H:%M:%S", interpreted as UTC).
	spendLogsDateLayout = "2006-01-02 15:04:05"
)

// spendLogsV2Page is the pagination envelope returned by GET /spend/logs/v2.
type spendLogsV2Page struct {
	Data       []SpendLog `json:"data"`
	Total      int        `json:"total"`
	Page       int        `json:"page"`
	PageSize   int        `json:"page_size"`
	TotalPages int        `json:"total_pages"`
}

// get issues an authenticated GET and returns the response body on HTTP 200.
func (c *Client) get(ctx context.Context, u string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	if c.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.apiKey)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("litellm %s returned status %d", req.URL.Path, resp.StatusCode)
	}
	return body, nil
}

// FetchSpendLogsSince returns spend logs in [since, until] via the paginated
// GET /spend/logs/v2 endpoint. The legacy GET /spend/logs endpoint MUST NOT be
// used for bulk fetching: it has no limit parameter and returns the entire
// LiteLLM_SpendLogs table when unfiltered, which grows without bound and made
// the proxy re-serialize all-time history every poll (see issue #33).
//
// v2 rows intentionally omit the heavy columns (proxy_server_request,
// response); callers needing prompts/responses fetch them per record with
// FetchSpendLogDetail.
func (c *Client) FetchSpendLogsSince(ctx context.Context, since, until time.Time) ([]SpendLog, error) {
	var all []SpendLog
	for page := 1; page <= maxSpendLogPages; page++ {
		params := url.Values{}
		params.Set("start_date", since.UTC().Format(spendLogsDateLayout))
		params.Set("end_date", until.UTC().Format(spendLogsDateLayout))
		params.Set("page", strconv.Itoa(page))
		params.Set("page_size", strconv.Itoa(spendLogsPageSize))

		body, err := c.get(ctx, c.baseURL+"/spend/logs/v2?"+params.Encode())
		if err != nil {
			return nil, err
		}
		var pg spendLogsV2Page
		if err := json.Unmarshal(body, &pg); err != nil {
			return nil, fmt.Errorf("decode spend logs page %d: %w", page, err)
		}
		all = append(all, pg.Data...)
		if len(pg.Data) == 0 || page >= pg.TotalPages {
			break
		}
		if page == maxSpendLogPages && pg.TotalPages > maxSpendLogPages {
			log.Printf("LiteLLM poller: window has %d pages, fetched first %d (%d records); remainder picked up by cursor overlap",
				pg.TotalPages, maxSpendLogPages, len(all))
		}
	}
	return all, nil
}

// FetchSpendLogDetail returns the full spend-log row — including the heavy
// proxy_server_request and response columns that /spend/logs/v2 omits — for a
// single request via the scoped legacy endpoint GET /spend/logs?request_id=.
// With a request_id filter that endpoint runs an indexed find, not the
// unbounded full-table scan. Returns ok=false when no row matched.
func (c *Client) FetchSpendLogDetail(ctx context.Context, requestID string) (SpendLog, bool, error) {
	params := url.Values{}
	params.Set("request_id", requestID)
	body, err := c.get(ctx, c.baseURL+"/spend/logs?"+params.Encode())
	if err != nil {
		return SpendLog{}, false, err
	}
	var logs []SpendLog
	if err := json.Unmarshal(body, &logs); err != nil {
		return SpendLog{}, false, fmt.Errorf("decode spend log detail: %w", err)
	}
	if len(logs) == 0 {
		return SpendLog{}, false, nil
	}
	return logs[0], true, nil
}

// completionCallTypes is the allowlist of LiteLLM call_type values that
// represent an actual chat/text completion round-trip (prompt → response).
// All other types (embedding, image, transcription, etc.) are skipped.
var completionCallTypes = map[string]bool{
	"completion":        true,
	"acompletion":       true,
	"text_completion":   true,
	"atext_completion":  true,
}

// ToRequestLog maps a LiteLLM SpendLog onto our db.RequestLog. Returns ok=false
// when the record should be skipped:
//   - missing request_id (can't key on it)
//   - call_type is not a chat/text completion (e.g. embedding, image_generation)
//   - both token counts are zero — pre-call placeholder entries that LiteLLM
//     writes before the model responds (common with streaming)
func ToRequestLog(s SpendLog) (db.RequestLog, bool) {
	if strings.TrimSpace(s.RequestID) == "" {
		return db.RequestLog{}, false
	}

	// Skip non-completion call types (embeddings, image gen, transcription, etc.)
	ct := strings.ToLower(strings.TrimSpace(s.CallType))
	if ct != "" && !completionCallTypes[ct] {
		return db.RequestLog{}, false
	}

	// Skip zero-token entries — these are pre-call / streaming-start placeholders
	// that LiteLLM writes before the model has responded.
	tokIn := toInt(s.PromptTokens)
	tokOut := toInt(s.CompletionTokens)
	if tokIn == 0 && tokOut == 0 {
		return db.RequestLog{}, false
	}

	startT := parseTime(s.StartTime)
	endT := parseTime(s.EndTime)
	durationMs := 0.0
	if !startT.IsZero() && !endT.IsZero() && endT.After(startT) {
		durationMs = float64(endT.Sub(startT).Milliseconds())
	}

	client := firstNonEmpty(s.EndUser, s.User, s.APIKey)

	// Extract tool call metadata from LiteLLM tool_calls field.
	// Default to an empty JSON array so the DB column is never passed an empty
	// string (nil json.RawMessage → '' → invalid JSON in PostgreSQL).
	toolsJSON := json.RawMessage("[]")
	var toolCallCount int
	if len(s.ToolCalls) > 0 {
		toolCallCount, toolsJSON = extractToolMetadata(s.ToolCalls)
	}

	// Extract prompt messages from proxy_server_request.messages (LiteLLM v1.54+).
	// The top-level "messages" field is deprecated and always returns {}.
	var promptMessages json.RawMessage
	if len(s.ProxyServerRequest) > 0 {
		type proxyReq struct {
			Messages json.RawMessage `json:"messages"`
		}
		var pr proxyReq
		if err := json.Unmarshal(s.ProxyServerRequest, &pr); err == nil && len(pr.Messages) > 0 {
			promptMessages = pr.Messages
		}
	}

	// Prefer the actual provider model ID from the response (e.g. "qwen2.5-coder-32b-instruct")
	// over the LiteLLM alias from the spend log (e.g. "local-copilot").
	model := extractModel(s.Response)
	if model == "" {
		model = s.Model
	}

	return db.RequestLog{
		ID:             s.RequestID,
		Ts:             startT,
		Client:         client,
		Model:          model,
		CallType:       s.CallType,
		TokensIn:       tokIn,
		TokensOut:      tokOut,
		TTFTMs:         computeTTFT(s.CompletionStartTime, s.StartTime, durationMs),
		Tools:          toolsJSON,
		ToolCallCount:  toolCallCount,
		Status:         normaliseStatus(s.Status),
		Spend:          s.Spend,
		DurationMs:     durationMs,
		SessionID:      s.SessionID,
		PromptMessages: promptMessages,
		ResponseText:   extractResponseText(s.Response),
		TurnGroupKey:   computeTurnGroupKey(s.RequestID),
	}, true
}

// ToolCallEntry is the canonical per-call record stored in request_logs.tools.
// One entry per individual tool invocation. Fields unavailable from a given
// source (e.g. spend_logs cannot provide latency) are stored as null so the
// analytics query can distinguish "zero" from "unknown".
type ToolCallEntry struct {
	ToolCallID   string   `json:"tool_call_id,omitempty"`
	Name         string   `json:"name"`
	Source       string   `json:"source"`
	LatencyMs    *float64 `json:"latency_ms"`
	InputTokens  *int64   `json:"input_tokens"`
	OutputTokens *int64   `json:"output_tokens"`
	Status       *string  `json:"status"`
}

// extractToolMetadata parses a LiteLLM tool_calls JSON array (OpenAI format)
// into the canonical per-call schema. Returns:
//   - totalCalls: raw array length — always set, even when name extraction fails
//   - JSONB: canonical []ToolCallEntry (empty array when nothing parseable)
//
// OpenAI format: [{id, type:"function", function:{name, arguments}}]
// Latency, tokens, and status are unavailable from spend-logs and stored null.
func extractToolMetadata(raw json.RawMessage) (int, json.RawMessage) {
	if len(raw) == 0 || raw[0] != '[' {
		return 0, json.RawMessage("[]")
	}

	var arr []map[string]interface{}
	if err := json.Unmarshal(raw, &arr); err != nil {
		return 0, json.RawMessage("[]")
	}

	// totalCalls always reflects the raw array length, regardless of whether
	// names can be extracted — so the job history "tools" count is never wrong.
	totalCalls := len(arr)

	entries := make([]ToolCallEntry, 0, len(arr))
	for _, item := range arr {
		name := extractToolName(item)
		if name == "" {
			continue
		}
		id, _ := item["id"].(string)
		entries = append(entries, ToolCallEntry{
			ToolCallID:   id,
			Name:         name,
			Source:       "spend_logs",
			LatencyMs:    nil,
			InputTokens:  nil,
			OutputTokens: nil,
			Status:       nil,
		})
	}

	data, err := json.Marshal(entries)
	if err != nil {
		return totalCalls, json.RawMessage("[]")
	}
	return totalCalls, data
}

// extractToolName resolves the tool name from an OpenAI-format tool call map.
// Primary:  function.name  (standard OpenAI tool_calls: {type:"function", function:{name,...}})
// Fallback: top-level name (non-standard / custom callback formats)
func extractToolName(item map[string]interface{}) string {
	if fn, ok := item["function"].(map[string]interface{}); ok {
		if name, ok := fn["name"].(string); ok {
			return sanitizeToolName(name)
		}
	}
	if name, ok := item["name"].(string); ok {
		return sanitizeToolName(name)
	}
	return ""
}

// sanitizeToolName ensures the tool name is safe for JSON keys and DB storage.
func sanitizeToolName(name string) string {
	name = strings.TrimSpace(name)
	// Strip any leading @ or namespace prefix (e.g., "@langchain/..." → "langchain/...")
	for len(name) > 0 && name[0] == '@' {
		if i := strings.IndexByte(name, '/'); i >= 1 {
			name = name[i+1:] // skip the @ and keep namespace
		} else {
			name = ""
		}
	}
	return name
}

// ---- Poller ---------------------------------------------------------------

// StartPoller polls LiteLLM's /spend/logs endpoint on interval and upserts
// results into the store. It runs until ctx is cancelled. A nil/disabled store
// causes it to log and return without starting.
func StartPoller(ctx context.Context, c *Client, store *db.Store, interval time.Duration) {
	if store == nil || !store.Enabled() {
		log.Println("LiteLLM poller: store disabled; not starting")
		return
	}
	if interval <= 0 {
		interval = 30 * time.Second
	}
	go func() {
		log.Printf("LiteLLM poller: started (every %s) against %s", interval, c.baseURL)
		// Prime immediately, then on each tick.
		c.pollOnce(ctx, store)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				log.Println("LiteLLM poller: stopped")
				return
			case <-ticker.C:
				c.pollOnce(ctx, store)
			}
		}
	}()
}

// pollOnce fetches one window of spend logs and upserts them. The window is
// determined from the durable poll cursor stored in litellm_poll_state:
//   - cursor exists: only records with startTime >= cursor - 1h are processed
//   - no cursor:     bootstrap with records from the last 24h
//
// Discovery uses the paginated /spend/logs/v2 endpoint with a server-side date
// window, so per-poll cost is proportional to the window — never to all-time
// history. v2 rows omit prompts/responses, so for each record that passes the
// skip filters the full row is fetched individually via FetchSpendLogDetail.
// The cursor is advanced to end only after a successful upsert.
func (c *Client) pollOnce(ctx context.Context, store *db.Store) {
	end := time.Now().UTC()

	// Determine the cutoff time from durable cursor, falling back to 24h bootstrap.
	cutoff := end.Add(-24 * time.Hour)
	if cursor, err := store.GetPollCursor(ctx); err == nil && !cursor.IsZero() {
		// Re-process from 1h before cursor to catch late-arriving records.
		if d := cursor.Add(-1 * time.Hour); d.After(cutoff) {
			cutoff = d
		}
	}

	allLogs, err := c.FetchSpendLogsSince(ctx, cutoff, end)
	if err != nil {
		log.Printf("LiteLLM poller: fetch failed: %v", err)
		return
	}
	log.Printf("LiteLLM poller: fetched %d spend logs (window since %s)",
		len(allLogs), cutoff.Format("2006-01-02T15:04:05"))

	out := make([]db.RequestLog, 0, len(allLogs))
	skipped := make(map[string]int) // reason → count
	for _, l := range allLogs {
		// Belt-and-braces window check on top of the server-side date filter.
		ts := parseTime(l.StartTime)
		if !ts.IsZero() && ts.Before(cutoff) {
			skipped["too_old"]++
			continue
		}
		if rl, ok := ToRequestLog(l); ok {
			// The v2 row passed all filters but lacks the heavy columns
			// (prompts, response, tool calls). Fetch the full row; on any
			// failure fall back to the light row rather than dropping it.
			if detail, found, derr := c.FetchSpendLogDetail(ctx, l.RequestID); derr != nil {
				log.Printf("LiteLLM poller: detail fetch failed for %s: %v (using summary row)", l.RequestID, derr)
			} else if found {
				if drl, dok := ToRequestLog(detail); dok {
					rl = drl
				}
			}
			out = append(out, rl)
		} else {
			ct := strings.ToLower(strings.TrimSpace(l.CallType))
			tokIn := toInt(l.PromptTokens)
			tokOut := toInt(l.CompletionTokens)
			switch {
			case strings.TrimSpace(l.RequestID) == "":
				skipped["no_request_id"]++
			case ct != "" && !completionCallTypes[ct]:
				skipped["call_type:"+ct]++
			case tokIn == 0 && tokOut == 0:
				skipped["zero_tokens"]++
			default:
				skipped["other"]++
			}
		}
	}

	if len(skipped) > 0 {
		parts := make([]string, 0, len(skipped))
		for k, v := range skipped {
			parts = append(parts, fmt.Sprintf("%s=%d", k, v))
		}
		sort.Strings(parts)
		log.Printf("LiteLLM poller: skipped %d entries (%s)",
			sumMap(skipped), strings.Join(parts, " "))
	}

	if len(out) == 0 {
		log.Printf("LiteLLM poller: no new logs since %s (fetched %d total, all older)",
			cutoff.Format("2006-01-02T15:04:05"), len(allLogs))
		// Advance the cursor even on an empty window so we don't keep
		// re-fetching the same empty range on every tick.
		_ = store.SetPollCursor(ctx, end)
		return
	}

	if err := store.UpsertRequestLogs(ctx, out); err != nil {
		log.Printf("LiteLLM poller: upsert failed: %v", err)
		return
	}
	log.Printf("LiteLLM poller: upserted %d request log(s)", len(out))

	// Advance cursor only after a successful upsert.
	if err := store.SetPollCursor(ctx, end); err != nil {
		log.Printf("LiteLLM poller: failed to advance cursor: %v", err)
	}
}

// ---- helpers --------------------------------------------------------------

func sumMap(m map[string]int) int {
	n := 0
	for _, v := range m {
		n += v
	}
	return n
}

func parseTime(s string) time.Time {
	s = strings.TrimSpace(s)
	if s == "" {
		return time.Time{}
	}
	layouts := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02T15:04:05.999999",
		"2006-01-02T15:04:05",
		"2006-01-02 15:04:05.999999",
		"2006-01-02 15:04:05",
	}
	for _, l := range layouts {
		if t, err := time.Parse(l, s); err == nil {
			return t.UTC()
		}
	}
	return time.Time{}
}

func toInt(n json.Number) int64 {
	if n == "" {
		return 0
	}
	if i, err := n.Int64(); err == nil {
		return i
	}
	if f, err := strconv.ParseFloat(n.String(), 64); err == nil {
		return int64(f)
	}
	return 0
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func normaliseStatus(s string) string {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "failure", "failed", "error":
		return "error"
	case "timeout":
		return "timeout"
	default:
		return "ok"
	}
}

// computeTTFT returns TTFT in milliseconds from LiteLLM spend-log timestamps.
// completionStartTime is when the first token arrived; startTime is request start.
// Result is clamped to [0, durationMs] to guard against malformed timestamps.
func computeTTFT(completionStartStr, startStr string, durationMs float64) float64 {
	completionT := parseTime(completionStartStr)
	startT := parseTime(startStr)
	if completionT.IsZero() || startT.IsZero() {
		return 0
	}
	ttft := float64(completionT.Sub(startT).Milliseconds())
	if ttft < 0 {
		return 0
	}
	if durationMs > 0 && ttft > durationMs {
		return durationMs
	}
	return ttft
}

// extractResponseText pulls the first choice's message content from an
// OpenAI-format completion response stored in a spend log.
// Shape: {choices:[{message:{content:"..."}}]}
func extractResponseText(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var resp struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil || len(resp.Choices) == 0 {
		return ""
	}
	return resp.Choices[0].Message.Content
}

// extractModel reads the actual provider model ID from an OpenAI-format
// response object (e.g. "qwen2.5-coder-32b-instruct"). This is what the
// upstream provider (LM Studio, OpenAI, etc.) reports back, as opposed to
// the LiteLLM alias name (e.g. "local-copilot") in SpendLog.Model.
// Returns "" if unavailable so the caller can fall back to the alias.
func extractModel(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var resp struct {
		Model string `json:"model"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return ""
	}
	return strings.TrimSpace(resp.Model)
}
