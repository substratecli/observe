package api

import (
	"fmt"
	"math"
	"net/http"
	"time"

	"github.com/substrate-observe/backend/internal/db"
	"github.com/substrate-observe/backend/internal/gpu"
)

// gpuSummaryResponse is returned by GET /api/gpu/summary.
type gpuSummaryResponse struct {
	VRAMGB   vramStats `json:"vram_gb"`
	GPUCount int       `json:"gpu_count"`
	Source   string    `json:"source"`
}

// gpuLiveSnapshot represents a live GPU snapshot from direct CLI query.
type gpuLiveSnapshot struct {
	Timestamp string  `json:"timestamp"`
	Vendor    string  `json:"vendor"`
	GPUCount  int     `json:"gpu_count"`
	UsedGB    float64 `json:"used_gb"`
	TotalGB   float64 `json:"total_gb"`
	UsagePct  float64 `json:"usage_pct"`
}

// vramStats holds aggregated VRAM metrics from PostgreSQL request_logs.
type vramStats struct {
	Avg     float64 `json:"avg"`
	Max     float64 `json:"max"`
	Current float64 `json:"current"`
}

// handleGPUSummary returns aggregated VRAM stats over the last N hours from
// PostgreSQL request_logs (populated by the LiteLLM poller with native GPU
// detection). Returns 503 when the store is disabled so the frontend can fall
// back to its mock dataset.
func (h *Handler) handleGPUSummary(w http.ResponseWriter, r *http.Request) {
	if h.store == nil || !h.store.Enabled() {
		writeErr(w, http.StatusServiceUnavailable, "request log store is not configured")
		return
	}

	q := r.URL.Query()
	hoursStr := q.Get("hours")
	if hoursStr == "" {
		hoursStr = "24" // default 24h window
	}
	var hours float64
	fmt.Sscanf(hoursStr, "%f", &hours)
	if hours <= 0 || hours > 168 {
		hours = 24 // cap at 7 days
	}

	startTime := time.Now().Add(-time.Duration(hours * float64(time.Hour)))

	logs, _, err := h.store.ListRequestLogs(r.Context(), db.RequestLogFilter{Start: &startTime})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to query request logs: "+err.Error())
		return
	}

	// Single pass to collect VRAM stats from entries with data.
	var totalVRAM float64
	countWithVRAM := 0
	var source string
	for _, log := range logs {
		if log.VRAMGB > 0 && log.VRAMSource != "" {
			totalVRAM += log.VRAMGB
			countWithVRAM++
			if source == "" { // first (newest) match wins — ORDER BY ts DESC
				source = log.VRAMSource
			}
		}
	}

	// Current = latest snapshot (reverse iterate).
	var currentVRAM float64
	for i := len(logs) - 1; i >= 0 && countWithVRAM > 0; i-- {
		if logs[i].VRAMGB > 0 && logs[i].VRAMSource != "" {
			currentVRAM = logs[i].VRAMGB
			break
		}
	}

	// Get physical VRAM from GPU detector (nvidia-smi / rocm-smi).
	var maxVRAM float64
	if det := gpu.Detect(); det != nil {
		maxVRAM, _ = det.TotalVRAMGB()
	}

	resp := gpuSummaryResponse{
		VRAMGB: vramStats{
			Avg:     math.Round(totalVRAM/float64(countWithVRAM)*10) / 10,
			Max:     math.Round(maxVRAM*10) / 10,
			Current: math.Round(currentVRAM*10) / 10,
		},
		GPUCount: countWithVRAM,
		Source:   source,
	}

	writeJSON(w, http.StatusOK, resp)
}

// handleGPULive returns a real-time GPU snapshot by querying nvidia-smi/rocm-smi directly.
// This endpoint is used by the LiveScreen to show current VRAM utilization without database latency.
func (h *Handler) handleGPULive(w http.ResponseWriter, r *http.Request) {
	det := gpu.Detect()
	if det == nil {
		writeErr(w, http.StatusServiceUnavailable, "no GPU hardware detected — install nvidia-smi or rocm-smi")
		return
	}

	usedGB, errUsed := det.UsedVRAMGB()
	totalGB, errTotal := det.TotalVRAMGB()
	if errUsed != nil || errTotal != nil {
		writeErr(w, http.StatusInternalServerError, "failed to query GPU hardware")
		return
	}

	var usagePct float64
	if totalGB > 0 {
		usagePct = math.Round((usedGB / totalGB) * 1000) / 10
	}

	snapshot := gpuLiveSnapshot{
		Timestamp: time.Now().UTC().Format(time.RFC3339),
		Vendor:    det.Name(),
		GPUCount:  1, // single detector returned — could be multi-GPU query in future
		UsedGB:    math.Round(usedGB*10) / 10,
		TotalGB:   math.Round(totalGB*10) / 10,
		UsagePct:  usagePct,
	}

	writeJSON(w, http.StatusOK, snapshot)
}
