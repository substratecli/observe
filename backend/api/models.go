package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/substrate-observe/backend/internal/litellm"
)

// handleModels returns all distinct model names from the three discovery sources
// (Prometheus labels, LiteLLM /v1/models, PostgreSQL request_logs). Results are
// unioned, deduplicated, sorted alphabetically, and returned as a flat list.
func (h *Handler) handleModels(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	// Build sources to query from the ?sources= query parameter (comma-separated).
	sourcesParam := r.URL.Query().Get("sources")
	var sources []string
	if sourcesParam == "" {
		sources = []string{"prometheus", "litellm", "postgres"}
	} else {
		for _, s := range splitCSV(sourcesParam) {
			s = sanitizeSourceName(s)
			if isValidSource(s) {
				sources = append(sources, s)
			} else {
				log.Printf("handleModels: skipping invalid source %q", s)
			}
		}
	}

	if len(sources) == 0 {
		writeErr(w, http.StatusBadRequest, "no valid sources specified")
		return
	}

	// Use a short timeout for the combined fetch.
	fetchCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	type sourceResult struct {
		models []string
		err    error
	}

	channels := map[string]chan sourceResult{}
	for _, src := range sources {
		channels[src] = make(chan sourceResult, 1)
	}

	// Fetch each source concurrently.
	go func() {
		if contains(sources, "prometheus") {
			models, err := fetchPrometheusModels(fetchCtx, h.prom)
			channels["prometheus"] <- sourceResult{models, err}
		}
	}()

	go func() {
		if contains(sources, "litellm") && h.litellmClient != nil {
			models, err := fetchLitellmModels(fetchCtx, h.litellmClient)
			channels["litellm"] <- sourceResult{models, err}
		} else {
			channels["litellm"] <- sourceResult{nil, fmt.Errorf("litellm client not configured")}
		}
	}()

	go func() {
		if contains(sources, "postgres") && h.dbPool != nil {
			models, err := fetchPostgresModels(fetchCtx, h.dbPool)
			channels["postgres"] <- sourceResult{models, err}
		} else {
			channels["postgres"] <- sourceResult{nil, fmt.Errorf("database pool not configured")}
		}
	}()

	// Collect results and build a deduplicated set.
	modelSet := map[string]bool{}
	failedSources := []string{}

	for _, src := range sources {
		result := <-channels[src]
		if result.err != nil {
			log.Printf("handleModels: source %s failed: %v", src, result.err)
			failedSources = append(failedSources, src)
			continue
		}
		for _, m := range result.models {
			m = sanitizeModelName(m)
			if m != "" && !modelSet[m] {
				modelSet[m] = true
			}
		}
	}

	if len(modelSet) == 0 && len(failedSources) == len(sources) {
		writeErr(w, http.StatusServiceUnavailable, "no model source available")
		return
	}

	// Convert set to sorted slice.
	models := make([]string, 0, len(modelSet))
	for m := range modelSet {
		models = append(models, m)
	}
	sort.Strings(models)

	writeJSON(w, http.StatusOK, map[string][]string{"models": models})
}

// ---- Model fetching helpers -----------------------------------------------

func fetchPrometheusModels(ctx context.Context, prom *PrometheusClient) ([]string, error) {
	status, body, err := prom.get(ctx, "/api/v1/label/model/values", nil)
	if err != nil {
		return nil, err
	}
	if status != 200 {
		return nil, fmt.Errorf("prometheus returned status %d", status)
	}

	var resp struct {
		Status string   `json:"status"`
		Data   []string `json:"data"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("decode prometheus response: %w", err)
	}
	if resp.Status != "success" {
		return nil, fmt.Errorf("prometheus query failed")
	}

	results := make([]string, 0, len(resp.Data))
	for _, m := range resp.Data {
		m = sanitizeModelName(m)
		if m != "" {
			results = append(results, m)
		}
	}
	return results, nil
}

func fetchLitellmModels(ctx context.Context, client *litellm.Client) ([]string, error) {
	return client.ListModels(ctx)
}

func fetchPostgresModels(ctx context.Context, pool *pgxpool.Pool) ([]string, error) {
	var models []string
	err := pool.QueryRow(ctx, `
		SELECT ARRAY(
			SELECT DISTINCT model 
			FROM request_logs 
			WHERE model IS NOT NULL AND model != '' 
			ORDER BY model 
			LIMIT 500
		)
	`).Scan(&models)
	if err != nil {
		return nil, fmt.Errorf("query postgres models: %w", err)
	}
	return models, nil
}

// ---- Utility helpers ------------------------------------------------------

func splitCSV(s string) []string {
	parts := []string{}
	for _, p := range splitFields(s, ',') {
		if trimmed := trim(p); trimmed != "" {
			parts = append(parts, trimmed)
		}
	}
	return parts
}

func isValidSource(s string) bool {
	switch s {
	case "prometheus", "litellm", "postgres":
		return true
	default:
		return false
	}
}

func sanitizeSourceName(s string) string {
	return strings.ToLower(trim(s))
}

func sanitizeModelName(s string) string {
	return trim(s)
}

// splitFields splits a string by the given separator, trimming each field.
func splitFields(s string, sep byte) []string {
	fields := make([]string, 0, bytes.Count([]byte(s), []byte{sep})+1)
	start := 0
	for i := 0; i < len(s); i++ {
		if s[i] == sep {
			fields = append(fields, s[start:i])
			start = i + 1
		}
	}
	return append(fields, s[start:])
}

func trim(s string) string {
	return strings.TrimSpace(s)
}

func contains(slice []string, item string) bool {
	for _, s := range slice {
		if s == item {
			return true
		}
	}
	return false
}
