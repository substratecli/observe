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
	"github.com/substrate-observe/backend/internal/gpu"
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

	// Start GPU VRAM poller — completely independent of LiteLLM. Runs whenever
	// the database is available, querying nvidia-smi/rocm-smi every 30 seconds and
	// upserting snapshots into request_logs for historical reporting.
	gpuPoller := gpu.NewPoller(context.Background(), store, 30*time.Second)
	gpuPoller.Start()

	// Optionally poll LiteLLM's /spend/logs into request_logs so the Job History
	// screen is served from our own store. No-op unless LITELLM_URL is set and
	// the store is enabled. Tied to a cancellable context for graceful shutdown.
	pollerCtx, cancelPoller := context.WithCancel(context.Background())
	defer cancelPoller()
	if litellmURL := os.Getenv("LITELLM_URL"); litellmURL != "" {
		client := litellm.NewClient(litellmURL, os.Getenv("LITELLM_MASTER_KEY"))
		litellm.StartPoller(pollerCtx, client, store, 30*time.Second)
		log.Printf("LiteLLM request-log poller configured for %s", litellmURL)
	}

	// Register the thin-proxy API layer (replaces the old /api/ stub).
	apiHandler := api.NewHandler(promURL)
	apiHandler.SetStore(store)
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

	// Graceful shutdown on SIGTERM/SIGINT. Stops GPU poller first, then LiteLLM
	// poller context, then shuts down the HTTP server.
	go func() {
		sigChan := make(chan os.Signal, 1)
		signal.Notify(sigChan, syscall.SIGTERM, syscall.SIGINT)
		sig := <-sigChan

		log.Printf("Shutting down server, received signal: %v", sig)

		gpuPoller.Stop()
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
