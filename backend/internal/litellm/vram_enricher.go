package litellm

import (
	"fmt"
	"sync"
	"time"

	"github.com/substrate-observe/backend/internal/gpu"
)

// VRAMEnricher detects the system's used VRAM with a short cache window to
// avoid spawning GPU CLI tools on every call. A single enricher instance can be
// reused across multiple requests within one poll cycle.
type VRAMEnricher struct {
	mu       sync.Mutex
	cacheVRAM float64
	cachedAt  time.Time
}

// NewVRAMEnricher creates a new VRAM enrichment instance.
func NewVRAMEnricher() *VRAMEnricher {
	return &VRAMEnricher{}
}

// DetectVRAM returns the current used VRAM in GB, using a 3-second cache
// window to avoid process spawning on every call.
func (e *VRAMEnricher) DetectVRAM() (float64, error) {
	e.mu.Lock()
	defer e.mu.Unlock()

	// Return cached value if within 3 seconds
	if time.Since(e.cachedAt) < 3*time.Second && e.cacheVRAM > 0 {
		return e.cacheVRAM, nil
	}

	// Detect using gpu package
	detector := gpu.Detect()
	if detector == nil {
		return 0, fmt.Errorf("gpu: no native GPU tool found")
	}

	usedGB, err := detector.UsedVRAMGB()
	if err != nil {
		return 0, err
	}

	e.cacheVRAM = usedGB
	e.cachedAt = time.Now()
	return usedGB, nil
}
