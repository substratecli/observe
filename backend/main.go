package main

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/substrate-observe/backend/api"
	"github.com/substrate-observe/backend/internal/db"
	"github.com/substrate-observe/backend/internal/grouper"
	"github.com/substrate-observe/backend/internal/litellm"
)

func main() {
	mux := http.NewServeMux()

	// Health endpoint — returns exactly {"status":"ok"} as JSON.
	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
	})

	// Prometheus base URL is injected by docker-compose. Default for local dev.
	promURL := os.Getenv("PROMETHEUS_URL")
	if promURL == "" {
		promURL = "http://localhost:9090"
	}
	log.Printf("Using Prometheus at %s", promURL)

	// Initialise the optional PostgreSQL store. New() never fails on
	// connectivity issues: it logs a warning and returns a disabled store so
	// the metrics-proxy endpoints keep working without a database.
	store := db.New(context.Background())
	defer store.Close()

	// Create LiteLLM client (shared between poller and API handler).
	var llmClient *litellm.Client
	pollerCtx, cancelPoller := context.WithCancel(context.Background())
	defer cancelPoller()

	if litellmURL := os.Getenv("LITELLM_URL"); litellmURL != "" {
		llmClient = litellm.NewClient(litellmURL, os.Getenv("LITELLM_MASTER_KEY"))
		log.Printf("LiteLLM request-log poller configured for %s", litellmURL)
		litellm.StartPoller(pollerCtx, llmClient, store, 30*time.Second)
	} else {
		log.Println("LITELLM_URL not set; skipping request-log poller")
	}

	// Start session grouper: assigns synthetic_session_id by time-gap heuristic,
	// then computes canonical turn_group_key per grouped row.
	go grouper.New(store).Run(pollerCtx)

	// Register the thin-proxy API layer (replaces the old /api/ stub).
	apiHandler := api.NewHandler(promURL)
	apiHandler.SetStore(store)
	if llmClient != nil {
		apiHandler.SetLitellmClient(llmClient)
	}
	if store.Pool() != nil {
		apiHandler.SetDBPool(store.Pool())
	}
	apiHandler.RegisterRoutes(mux)

	// Serve React SPA from dist/ directory with client-side routing support.
	mux.Handle("/", serveSPA(http.Dir("dist")))

	server := &http.Server{
		Addr:         ":8080",
		Handler:      mux,
		ReadTimeout:  15 * time.Second,
		WriteTimeout: 60 * time.Second, // allow time for range queries to Prometheus
		IdleTimeout:  60 * time.Second,
	}

	// Graceful shutdown on SIGTERM/SIGINT. Stops LiteLLM poller context then shuts down the HTTP server.
	go func() {
		sigChan := make(chan os.Signal, 1)
		signal.Notify(sigChan, syscall.SIGTERM, syscall.SIGINT)
		sig := <-sigChan

		log.Printf("Shutting down server, received signal: %v", sig)

		cancelPoller()

		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()

		if err := server.Shutdown(ctx); err != nil {
			log.Fatalf("Server forced to shutdown: %v", err)
		}
	}()

	log.Println("Substrate Observe backend starting on :8080")
	if err := server.ListenAndServe(); err != http.ErrServerClosed {
		log.Fatalf("Server failed to start: %v", err)
	}
	log.Println("Server stopped gracefully")
}

// serveSPA serves the React SPA from dist/, falling back to index.html for SPA routing.
func serveSPA(fs http.FileSystem) http.Handler {
	serveIndex := func(w http.ResponseWriter, r *http.Request) {
		indexFile, err := fs.Open("index.html")
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer indexFile.Close()

		stat, err := indexFile.Stat()
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		http.ServeContent(w, r, "index.html", stat.ModTime(), indexFile)
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f, err := fs.Open(r.URL.Path)
		if err != nil {
			serveIndex(w, r)
			return
		}
		defer f.Close()

		stat, err := f.Stat()
		if err != nil || stat.IsDir() {
			serveIndex(w, r)
			return
		}

		http.ServeContent(w, r, r.URL.Path, stat.ModTime(), f)
	})
}
