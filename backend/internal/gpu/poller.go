// Package gpu provides hardware GPU VRAM detection and background polling for
// Substrate Observe. It discovers available GPUs (NVIDIA via nvidia-smi, AMD
// via rocm-smi), captures snapshots of total/used VRAM at configurable intervals,
// and persists them to the request_logs table in PostgreSQL so historical reports
// can be served without hitting LiteLLM or Prometheus for native GPU data.
//
// This poller is completely independent of LiteLLM — it runs whenever DATABASE_URL
// is configured, regardless of LITELLM_URL settings. It uses the same 3-second
// cache window as the existing VRAMEnricher to avoid process spam during each poll cycle.
package gpu

import (
	"context"
	"fmt"
	"log"
	"sync"
	"time"

	"github.com/substrate-observe/backend/internal/db"
)

// Snapshot represents a point-in-time GPU measurement.
type Snapshot struct {
	Timestamp  time.Time `json:"timestamp"`
	Vendor     string    `json:"vendor"`
	TotalGB    float64   `json:"total_gb"`
	UsedGB     float64   `json:"used_gb"`
	FreeGB     float64   `json:"free_gb"`
	GPUCount   int       `json:"gpu_count"`
	Detector   string    `json:"detector"` // "nvidia-smi" or "rocm-smi"
}

// Poller is a background GPU VRAM poller that captures snapshots at regular
// intervals and persists them to the request_logs table. It runs independently
// of LiteLLM — no LITELLM_URL required.
type Poller struct {
	mu       sync.Mutex
	store    *db.Store
	interval time.Duration

	// Cache prevents spawning GPU CLI tools on every snapshot capture within one poll cycle.
	cacheVRAM float64
	cachedAt  time.Time

	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}
}

// NewPoller creates a new GPU poller. The store must be enabled (database available)
// for the poller to function — callers should check store.Enabled() before starting.
func NewPoller(ctx context.Context, store *db.Store, interval time.Duration) *Poller {
	if interval <= 0 {
		interval = 30 * time.Second
	}

	pollerCtx, cancel := context.WithCancel(ctx)

	return &Poller{
		store:    store,
		interval: interval,
		ctx:      pollerCtx,
		cancel:   cancel,
		done:     make(chan struct{}),
	}
}

// Start launches the background polling goroutine. It runs until the context is
// cancelled or the store becomes unavailable. A nil/disabled store causes it to
// log and return without starting.
func (p *Poller) Start() {
	if p.store == nil || !p.store.Enabled() {
		log.Println("GPU poller: database unavailable; not starting")
		return
	}

	go func() {
		defer close(p.done)
		log.Printf("GPU poller: started (every %s)", p.interval)

		// Prime immediately on startup.
		p.captureOnce()

		ticker := time.NewTicker(p.interval)
		defer ticker.Stop()

		for {
			select {
			case <-p.ctx.Done():
				log.Println("GPU poller: stopped")
				return
			case <-ticker.C:
				p.captureOnce()
			}
		}
	}()
}

// Stop gracefully shuts down the poller. It cancels the context and waits up to
// 5 seconds for the goroutine to finish. Safe to call multiple times.
func (p *Poller) Stop() {
	p.cancel()
	select {
	case <-p.done:
		return
	case <-time.After(5 * time.Second):
		log.Println("GPU poller: shutdown timed out")
	}
}

// captureOnce queries GPU detection tools and upserts a snapshot row into the
// request_logs table. It uses a 3-second cache window to avoid process spawning
// on every call within one poll cycle — same pattern as VRAMEnricher.
func (p *Poller) captureOnce() {
	detector := Detect()
	if detector == nil {
		log.Printf("GPU poller: no GPU tool detected (nvidia-smi/rocm-smi not on PATH)")
		return
	}

	totalGB, err := detector.TotalVRAMGB()
	if err != nil {
		log.Printf("GPU poller: total VRAM query failed: %v", err)
		return
	}

	// Use cached used VRAM to avoid process spam — same 3-second window as enricher.
	usedGB, cacheErr := p.cachedUsedVRAM(detector)
	if cacheErr != nil {
		log.Printf("GPU poller: used VRAM query failed: %v", cacheErr)
		return
	}

	freeGB := totalGB - usedGB
	detectorName := detector.Name()
	ts := time.Now().UTC()

	snapshot := Snapshot{
		Timestamp: ts,
		Vendor:    detectorName,
		TotalGB:   totalGB,
		UsedGB:    usedGB,
		FreeGB:    freeGB,
		GPUCount:  p.countGPUs(detector),
		Detector:  sanitizeDetector(detectorName),
	}

	if err := p.upsertSnapshot(snapshot); err != nil {
		log.Printf("GPU poller: upsert failed: %v", err)
		return
	}

	log.Printf("GPU poller: captured snapshot — %.1f/%.1f GB used (%d GPUs, %s)",
		usedGB, totalGB, snapshot.GPUCount, detectorName)
}

// cachedUsedVRAM returns the current used VRAM using a 3-second cache window to
// avoid spawning CLI processes on every call within one poll cycle.
func (p *Poller) cachedUsedVRAM(detector Detector) (float64, error) {
	p.mu.Lock()
	defer p.mu.Unlock()

	// Return cached value if within 3 seconds.
	if time.Since(p.cachedAt) < 3*time.Second && p.cacheVRAM > 0 {
		return p.cacheVRAM, nil
	}

	usedGB, err := detector.UsedVRAMGB()
	if err != nil {
		return 0, err
	}

	p.cacheVRAM = usedGB
	p.cachedAt = time.Now()
	return usedGB, nil
}

// countGPUs estimates the number of GPUs by querying total VRAM and comparing to
// a typical single-GPU allocation. This is approximate — for precise counts use
// nvidia-smi --query-gpu=name format to enumerate.
func (p *Poller) countGPUs(detector Detector) int {
	totalGB, err := detector.TotalVRAMGB()
	if err != nil || totalGB <= 0 {
		return 1 // default if we can't detect
	}

	// Approximate: assume single GPU if total < 24 GB (RTX 4090 is 24 GB).
	if totalGB >= 24.0 && totalGB <= 48.0 {
		return 1
	} else if totalGB > 48.0 && totalGB <= 96.0 {
		return 2
	} else if totalGB > 96.0 {
		return int(totalGB / 24.0) // rough estimate based on 24 GB GPUs
	}
	return 1
}

// upsertSnapshot inserts a GPU snapshot row into request_logs using a synthetic
// request ID derived from the timestamp. This allows historical queries to join
// GPU data with LiteLLM spend logs via timestamp proximity. The format matches
// Prometheus scrape conventions: ISO-8601 UTC (e.g., 2024-06-04T15:30:00Z).
func (p *Poller) upsertSnapshot(s Snapshot) error {
	// Create a synthetic request ID for the snapshot. Format matches Prometheus
	// scrape conventions: "gpu-snapshot-{timestamp}" where timestamp uses the
	// same ISO-8601 UTC format as LiteLLM spend logs (RFC3339).
	syntheticID := fmt.Sprintf("gpu-snapshot-%s", s.Timestamp.UTC().Format(time.RFC3339))

	log := db.RequestLog{
		ID:            syntheticID,
		Ts:            s.Timestamp.UTC(), // UTC timestamp compatible with Prometheus queries
		Client:        "GPU-Poller",       // identifies this as native GPU poller data
		Model:         s.Vendor,           // GPU vendor as model context
		CallType:      "gpu-snapshot",     // distinguishes from LiteLLM spend logs
		TokensIn:      0,
		TokensOut:     0,
		TTFTMs:        0,
		Tools:         0,
		Status:        "ok",
		Spend:         0,
		DurationMs:    0,
		VRAMGB:        s.UsedGB,           // used VRAM for this snapshot
		ContextLength: int(s.TotalGB * 1e6), // approximate context in MB-equivalents for queries
		VRAMSource:    "native",            // native GPU detection source
	}

	return p.store.UpsertRequestLogs(p.ctx, []db.RequestLog{log})
}

// sanitizeDetector returns a lowercase detector name suitable for storage.
func sanitizeDetector(name string) string {
	switch name {
	case "NVIDIA":
		return "nvidia-smi"
	case "AMD ROCm":
		return "rocm-smi"
	default:
		return ""
	}
}
