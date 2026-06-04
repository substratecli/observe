# VRAM Statistics — Design Document

## Problem Statement

LiteLLM does not export GPU/VRAM metrics. The Substrate Observe dashboard needs to show VRAM utilization trends for local LLM deployments (e.g., "What's my average VRAM usage across all models this week?"). Users running on **NVIDIA desktop GPUs** or **AMD ROCm Linux systems** typically have native GPU tools available (`nvidia-smi`, `rocm-smi`). We use these to capture real VRAM measurements — lightweight, zero-config when the tool is already installed.

## Design Goals

1. **Native measurement only at MVP** — use OS-level CLI tools that are already present on local GPU workstations
2. **Lightweight & zero-dependency** — call existing `nvidia-smi` / `rocm-smi`, no external Go libraries or drivers needed
3. **Graceful degradation** — if native tool not found, the VRAM enrichment is silently skipped; dashboard still functions (data will show as unavailable)
4. **Transparent about source** — UI always labels data as "Native" when from real measurement
5. **Caching to avoid process spam** — 3-second cache window prevents spawning CLI processes hundreds of times per polling cycle
6. **Hybrid data sourcing for near-real-time feeds** — Live screen uses direct GPU detection on each request; historical reporting aggregates PostgreSQL-enriched logs via the background poller
7. **Deferred: formula estimation for non-native platforms** — Apple Silicon, Intel Arc, and cloud GPUs use model metadata formulas (post-MVP)

## Architecture Overview — Hybrid Approach (MVP)

```
                    ┌──────────────┐   scrape    ┌─────────────┐
                    │  LiteLLM     │ ──────────► │ Prometheus   │
                    │  Proxy       │             │              │
                    └──────────────┘             └─────────────┘
                          │
                          │ poll /spend/logs (every 30s)
                          ▼
                  ┌─────────────────────────────────────────────────┐
                  │ Go Backend                                      │
                  │                                                 │
                  │  ┌──────────────────┐     ┌──────────────────┐ │
                  │  │ Background Poller│     │ Live Endpoint    │ │
                  │  │ (every 30s)      │     │ /api/gpu/live    │ │
                  │  │                  │     │ (on-demand)      │ │
                  │  │ SpendLog →       │     │                  │ │
                  │  │ ToRequestLog()   │     │ nvidia-smi/      │ │
                  │  │ └→ DetectVRAM()  │     │ rocm-smi query   │ │
                  │  │                  │     │ → return live    │ │
                  │  │ └→ upsert DB     │     │ snapshot         │ │
                  │  └────────┬─────────┘     └────────┬─────────┘ │
                  │           │                         │          │
                  │           ▼                         ▼          │
                  │   PostgreSQL                  Go handler       │
                  │   request_logs                (no DB needed)   │
                  │                                                 │
                  │  GPU Detection:                                 │
                  │    ┌──────────────────────────────────────┐    │
                  │    │ Tier 0: Native GPU Detection          │   │
                  │    │   NVIDIA → nvidia-smi query           │   │
                  │    │   AMD ROCm → rocm-smi / sysfs query   │   │
                  │    └──────────────────────────────────────┘    │
                  └─────────────────────────┬─────────────────────┘
                                           │
                     ┌──────────────────────┴──────────────────────┐
                     │                                             │
                     ▼                                             ▼
        ┌────────────────────────┐         ┌──────────────────────────┐
        │ request_logs table     │         │ /api/gpu/summary (DB)    │
        │                        │         │                          │
        │ vram_gb DOUBLE PREC  ←─┘         │ Returns:                 │
        │ vram_source TEXT               │   • avg VRAM used/request  │
        │ context_length INTEGER       │   • max physical VRAM (from │
        │ model TEXT                   │     nvidia-smi TotalVRAMGB)│
        └──────────────┬───────────────┘   • current latest request │
                      │ query             │   GPU count             │
                      ▼                  └───────────┬─────────────┘
        ┌────────────────────────┐                    │
        │ Frontend screens       │                    │
        │                        │                    │
        │ LiveScreen  ──→ GET    │                    │
        │   /api/gpu/live (real-│                    │
        │    time, per-request)  │                    │
        │                        │                    │
        │ Models/Overview ──→   │                    │
        │   GET /api/gpu/summary │                    │
        │   from PostgreSQL      │                    │
        └────────────────────────┘                    │
                                                     ▼
                                        ┌────────────────────┐
                                        │ VRAMCard + Live    │
                                        │ gauge (real-time)  │
                                        └────────────────────┘
```

### Data Flow Summary

| Screen | Endpoint | Data Source | Latency | Freshness |
|--------|----------|-------------|---------|-----------|
| **LiveScreen** | `GET /api/gpu/live` | Direct GPU detection (nvidia-smi/rocm-smi) | ~50-200ms per call | Real-time on each request |
| **Models Screen** | `GET /api/gpu/summary` | PostgreSQL request_logs + Live GPU detection for physical max | DB query time | Enriched every 30s by poller |

### Field Semantics (Hybrid)

| Field | Source | Meaning |
|-------|--------|---------|
| `avg` | PostgreSQL request_logs | Average VRAM *used* per LLM inference request (from enriched logs) |
| `current` | PostgreSQL request_logs | Most recent VRAM used in a single request (latest row, reverse order) |
| **`max`** | **Direct GPU detection** (`nvidia-smi --query-gpu=memory.total`) | **Total physical VRAM on the GPU card** — hardware ceiling reported by nvidia-smi/rocm-smi at query time. NOT calculated from logs. |

### Detection Scope (MVP)

| Platform | CLI / API | Detection Method | Output | Status |
|----------|-----------|-----------------|--------|--------|
| **NVIDIA** | `nvidia-smi` (Linux/Windows) | Query `GPU memory.used/total` via CLI | `total_gb`, `used_gb` per GPU | **MVP** |
| **AMD ROCm** | `rocm-smi` or `/sys/class/drm/*/device/hwmon/*/power1_*` | Read VRAM via AMD sysfs interface | `total_gb`, `used_gb` per GPU | **MVP** |

### Platform Support Summary

```go
// Detection priority order (first available wins):
// 1. NVIDIA: nvidia-smi --query-gpu=memory.used,--memory.total --format=csv,noheader,nounits
// 2. AMD: rocm-smi --showmemused (or fall back to /sysfs)
```

**Key design principle:** Native detection is **optional**. If the GPU tool (`nvidia-smi` or `rocm-smi`) is not found on PATH, VRAM enrichment is silently skipped — the system continues operating normally without VRAM data. The `vram_source` column distinguishes measured rows from unmeasured ones.

**Deferred to post-MVP:** Apple Silicon (unified memory), Intel Arc (shared GT memory), and cloud GPU providers with opaque allocation — these require formula estimation via model metadata, which is deferred as a separate capability.

## Tier 0: Native GPU Detection (Go)

### Package Structure

```go
// backend/internal/gpu/detect.go — Entry point, platform detection

package gpu

type Detector interface {
    // TotalVRAMGB returns total VRAM in GB for this platform
    TotalVRAMGB() (float64, error)
    // UsedVRAMGB returns currently used VRAM in GB
    UsedVRAMGB() (float64, error)
    // Name returns the GPU vendor name for labeling
    Name() string
}

func Detect() Detector {
    if nvidia := NewNVIDIADetector(); nvidia != nil {
        return nvidia
    }
    if amd := NewAMDDetector(); amd != nil {
        return amd
    }
    // No native detector available — VRAM enrichment will be skipped
    return nil
}
```

### NVIDIA Detection (nvidia-smi)

```go
// backend/internal/gpu/nvidia.go

type NVIDIADetector struct{}

func NewNVIDIADetector() Detector {
    // Check if nvidia-smi is available on PATH
    _, err := exec.LookPath("nvidia-smi")
    if err != nil {
        return nil  // No NVIDIA tools → no native detection
    }
    return &NVIDIADetector{}
}

func (d *NVIDIADetector) TotalVRAMGB() (float64, error) {
    out, err := exec.Command("nvidia-smi", "--query-gpu=memory.total", "--format=csv,noheader,nounits").Output()
    if err != nil { return 0, err }
    
    // Parse first GPU's total (sum across GPUs for local deployments)
    var totalMB float64
    scanner := bufio.NewScanner(bytes.NewReader(out))
    for scanner.Scan() {
        val, _ := strconv.ParseFloat(strings.TrimSpace(scanner.Text()), 64)
        totalMB += val
    }
    return totalMB / 1024.0, nil
}

func (d *NVIDIADetector) UsedVRAMGB() (float64, error) {
    out, err := exec.Command("nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits").Output()
    if err != nil { return 0, err }
    
    var usedMB float64
    scanner := bufio.NewScanner(bytes.NewReader(out))
    for scanner.Scan() {
        val, _ := strconv.ParseFloat(strings.TrimSpace(scanner.Text()), 64)
        usedMB += val
    }
    return usedMB / 1024.0, nil
}

func (d *NVIDIADetector) Name() string { return "NVIDIA" }
```

### AMD Detection (rocm-smi / sysfs fallback)

```go
// backend/internal/gpu/amd.go — AMD ROCm detection via rocm-smi or /sysfs

type AMDDetector struct{}

func NewAMDDetector() Detector {
    // Primary: rocm-smi on PATH (Linux with ROCm installed)
    if _, err := exec.LookPath("rocm-smi"); err == nil {
        return &AMDDetector{}
    }
    // Fallback: /sys/class/drm/card*/device/hwmon/ power1_* attributes
    if detectAMD_SYSFS() {
        return &AMDDetector{}
    }
    return nil
}

func (d *AMDDetector) UsedVRAMGB() (float64, error) {
    // Attempt rocm-smi first
    out, err := exec.Command("rocm-smi", "--showmemused").Output()
    if err == nil {
        // Parse output — format: "VBIOS pages used / total"
        return parseROCMUsed(out), nil
    }
    
    // Fallback to /sysfs (AMD GPU sysfs interface)
    return readAMDSysFSVRAM()
}

func (d *AMDDetector) Name() string { return "AMD ROCm" }
```

## Deferred: Formula Estimation (Post-MVP)

The following sections describe **formula estimation** as a deferred capability. Not implemented at MVP — kept for reference when supporting Apple Silicon, Intel Arc, and cloud GPU providers without native tools.

### Core Equation (Deferred)

```
estimated_vram_gb = model_weights_gb + kv_cache_gb + overhead_gb
```

#### Component Details (Deferred)

| Component | Formula | Notes |
|-----------|---------|-------|
| `model_weights_gb` | `(parameter_count × bytes_per_param) / 1024³` | FP16 = 2 bytes/param. Quantized models: Q4 = 0.5, Q8 = 1.0 |
| `kv_cache_gb` | `(context_len × num_layers × hidden_size × 2 × num_heads) / (1024³ × head_dim)` | KV cache grows linearly with context window |

### Model Metadata Table (Deferred)

```go
// backend/internal/litellm/vram.go — DEFERRED: post-MVP only
var ModelMetadata = map[string]ModelMeta{
    "llama3-8b":     {28.0, 32, 4096, 32, 128},
    "llama3-70b":    {140.0, 80, 8192, 64, 128},
    "mistral-7b":    {14.0, 32, 4096, 32, 128},
    // ... see full table below in deferred section
}
```

### Example Calculations (Deferred Reference)

| Model | Context Length | Weights GB | KV Cache GB | Total Estimated VRAM |
|-------|---------------|------------|-------------|---------------------|
| llama3-8b | 4K (1024 tokens) | 28.0 | 0.6 | **~30.1 GB** |
| llama3-70b | 32K (8192 tokens) | 140.0 | 30.4 | **~171.9 GB** |

## Database Schema

### Columns (Enhancement — MVP)

The `request_logs` table gains new columns:

```sql
ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS vram_gb DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS context_length INTEGER NOT NULL DEFAULT 0;
ALTER TABLE request_logs ADD COLUMN IF NOT EXISTS vram_source TEXT NOT NULL DEFAULT '';
```

### Column Semantics (MVP)

| Column | Type | Values | Description |
|--------|------|--------|-------------|
| `vram_gb` | DOUBLE PRECISION | Any float ≥ 0 | VRAM in GB when native detection available; 0 otherwise |
| `vram_source` | TEXT | `"native"` or `""` (empty) | How the value was produced — empty means no native measurement |

### Poller Enrichment (Go, MVP)

In `backend/internal/litellm/litellm.go`, the `ToRequestLog` mapper is enhanced:

```go
func ToRequestLog(s SpendLog, enricher *VRAMEnricher) db.RequestLog {
    rl := RequestLog{ /* ... existing mapping ... */ }
    
    rl.ContextLength = int64(s.PromptTokens + s.CompletionTokens)
    
    // Tier 0: Try native detection (fire-and-forget, max 500ms timeout)
    vramGB, err := enricher.DetectVRAM()
    
    if err == nil {
        rl.VRAMGB = vramGB
        rl.VRAMSource = "native"
    } else {
        // Native tool not available — enrichment skipped gracefully
        rl.VRAMGB = 0
        rl.VRAMSource = ""
    }

    return rl
}
```

### Native Detection Enricher Design

The VRAM enrichment uses a **caching detector** to avoid spawning processes on every insert:

```go
// backend/internal/litellm/vram_enricher.go — VRAM detection with caching

type VRAMEnricher struct {
    detector gpu.Detector        // Platform detector (nvidia-smi, rocm-smi, or nil)
    cache    struct {
        vramGB   float64
        detectedAt time.Time
    }
    formula  *VRAMFormulaEstimator     // Always available fallback
}

func (e *VRAMEnricher) DetectVRAM() (float64, time.Time, error) {
    if e.detector == nil {
        return 0, time.Time{}, errors.New("no native detector")
    }
    
    // Cache for 3 seconds to avoid process spawning on every insert
    if time.Since(e.cache.detectedAt) < 3*time.Second {
        return e.cache.vramGB, e.cache.detectedAt, nil
    }
    
    vramGB, err := e.detector.UsedVRAMGB()
    if err != nil {
        // Detection failed — fall back to formula in the caller
        return 0, time.Time{}, err
    }
    
    e.cache.vramGB = vramGB
    e.cache.detectedAt = time.Now()
    return vramGB, e.cache.detectedAt, nil
}
```

This ensures native detection adds at most one process spawn per ~3 seconds during active polling, not per request. The cache prevents the poller from spawning `nvidia-smi` hundreds of times in a single 30-second cycle.

### Querying VRAM Data (MVP)

#### Per-Request Drilldown (Job Drawer)

```sql
SELECT id, model, ts, vram_gb, context_length, tokens_in, tokens_out, vram_source
FROM request_logs
WHERE id = $1;
```

#### Daily VRAM Averages (VRAM Trend Chart)

```sql
SELECT date_trunc('day', ts) AS day,
       ROUND(AVG(vram_gb), 1) AS avg_vram_gb,
       ROUND(MAX(vram_gb), 1) AS max_vram_gb,
       COUNT(*) AS requests
FROM request_logs
WHERE ts >= now() - interval '30 days'
  AND vram_source = 'native'  -- only native measurements at MVP
GROUP BY 1
ORDER BY 1 DESC;
```

#### VRAM by Model (Models Screen Breakdown)

```sql
SELECT model,
       ROUND(AVG(vram_gb), 1) AS avg_vram_gb,
       ROUND(MAX(vram_gb), 1) AS max_vram_gb,
       COUNT(*) AS requests
FROM request_logs
WHERE ts >= now() - interval '7 days'
  AND vram_source = 'native'
GROUP BY model
ORDER BY avg_vram_gb DESC;
```

## Frontend Integration

### Source-Aware Badges

Every VRAM metric displays a badge indicating how the value was obtained:

| Badge | Label | Color | Meaning |
|-------|-------|-------|---------|
| 🟢 **Native** | Green pill | GPU tools detected (nvidia-smi / rocm-smi) | High confidence measurement |
| 🟡 **Inferred** | Yellow pill | Platform heuristic (Intel Arc, Apple Silicon) | Approximate platform-specific estimate |
| 🔵 **Estimated** | Blue pill | Formula estimation (Tier 1 fallback) | Based on model parameters + context length |

### Models Screen — VRAM Gauge Cards

Each model card in the Models screen shows:
- **VRAM value** with source badge: "8.2 GB 🟢 Native" or "14.0 GB 🔵 Estimated"
- **Average and max** over selected range, stratified by source (native values shown separately from estimated)
- **Context utilization:** average context length vs. model's max context window
- **Per-request scatter or bar chart** of VRAM usage over time

```tsx
// frontend/src/components/VRAMCard.tsx (new)
import { Panel, Kpi } from '.';
import { Sparkline } from './charts';
import { CC } from '../lib/tokens';

type VRAMSource = 'native' | 'inferred' | 'estimated';

interface VRAMBadgeProps {
  source: VRAMSource;
}

export function VRAMBadge({ source }: VRAMBadgeProps) {
  const labels = { native: 'Native', inferred: 'Inferred', estimated: 'Estimated' };
  const colors = { native: '#2ECC71', inferred: '#F39C12', estimated: CC.cyan };
  
  return (
    <span 
      className="obs-badge"
      style={{ backgroundColor: `${colors[source]}20`, color: colors[source], padding: '2px 6px' }}
      data-tooltip={getTooltipForSource(source)}
    >
      {labels[source]}
    </span>
  );
}

export function VRAMCard({ model, avgVram, maxVram, sparkData, source }: {
  model: string;
  avgVram: number;
  maxVram: number;
  sparkData: number[];
  source: VRAMSource;
}) {
  return (
    <Panel>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Kpi label="VRAM" value={`${avgVram.toFixed(1)} GB`} unit={`model: ${model}`} />
        <VRAMBadge source={source} />
      </div>
      <div style={{ marginTop: 8, fontSize: 12, color: CC.frostSoft }}>
        Max recorded: {maxVram.toFixed(1)} GB
      </div>
      <Sparkline data={sparkData} width={200} height={40} color={CC.cyan} fill={true} />
    </Panel>
  );
}

function getTooltipForSource(source: VRAMSource): string {
  const tooltips = {
    native: 'VRAM measured from GPU tools (nvidia-smi / rocm-smi). High confidence.',
    inferred: 'VRAM derived from platform-specific heuristics. Approximate value.',
    estimated: 'VRAM estimated from model parameters + context length using FP16 assumptions.'
  };
  return tooltips[source];
}
```

### New VRAM Screen (Post-MVP)

A dedicated VRAM trends screen showing:
- Daily average/max VRAM line chart across all models, stratified by source badge
- Stacked area chart of VRAM by model (which models consume most GPU memory)
- Context length vs. VRAM correlation scatter plot
- **Detection coverage indicator:** percentage of requests with native detection vs estimated

**Screen route:** `/vram` (post-MVP; for MVP, VRAM data appears on Models screen and Overview KPIs only).

### API Endpoints

#### Live Endpoint — Real-Time Snapshot

```json
// GET /api/gpu/live
{
  "total_vram_gb": 16.0,
  "used_vram_gb": 4.2,
  "free_vram_gb": 11.8,
  "gpu_name": "NVIDIA GeForce RTX 4090",
  "detector": "nvidia-smi"
}
```

Used by **LiveScreen** for real-time GPU gauges and sparklines. Always calls nvidia-smi/rocm-smi fresh on each request — no caching, no database dependency. Returns 503 if no GPU CLI tools found (frontend falls back to mock data).

#### Summary Endpoint — Aggregated from PostgreSQL

```json
// GET /api/gpu/summary?hours=24
{
  "vram_gb": {
    "avg": 8.4,
    "max": 16.0,
    "current": 5.1
  },
  "gpu_count": 3,
  "source": "native"
}
```

Used by **ModelsScreen** and **OverviewScreen**. `max` comes from direct GPU detection (physical VRAM), not calculated. `avg`/`current` come from PostgreSQL request_logs enriched by the background poller every 30 seconds. Returns 503 if database unavailable.

---

### Platform Info Banner

The `platform_info` field in historical responses tells the frontend which GPU tools are available and whether native detection is active — enabling dynamic UI (e.g., show/hide source filter).

## Upgrade Path: Enhanced Detection (Post-MVP)

### Prometheus GPU Exporter Integration (Optional Enhancement)

For users deploying full monitoring stacks alongside LiteLLM:

1. **Prometheus scrape config** adds new jobs for GPU metrics:
   ```yaml
   # prometheus/prometheus.yml — optional additional jobs
   
   - job_name: 'nvidia-gpu'
     static_configs:
       - targets: ['node-exporter-host:9835']  # DCGM exporter default port
   
   - job_name: 'amd-gpu'
     file_sd_configs:
       - files: ['amd-gpu-sd-config.yml']  # AMD GPU metrics endpoint
   
   - job_name: 'intel-gpu'
     static_configs:
       - targets: ['node-exporter-host:9100']  # intel_gpu_top → prometheus_exporter
   ```

2. **Relevant Prometheus metrics** by vendor:
   | Vendor | Metric | Description |
   |--------|--------|-------------|
   | NVIDIA | `nv_gpu_memory_used_bytes` | Per-GPU VRAM usage |
   | NVIDIA | `nv_gpu_utilization_percentage` | GPU compute utilization |
   | AMD | `rocm_smi_mem_used_bytes` | Per-GPU VRAM (AMD ROCm) |
   | Intel | `intel_gpu_memory_used_bytes` | GT memory pressure |

3. **Query swap** (zero schema change needed):
   ```sql
   -- Current: from request_logs estimated_vram_gb (PostgreSQL)
   SELECT date_trunc('day', ts), AVG(estimated_vram_gb) FROM request_logs GROUP BY 1;
   
   -- Future: from Prometheus via Go proxy swap
   -- Same /api/vram endpoint, same response shape, different data source behind the scenes.
   ```

4. **Correlation logic:** Match GPU metrics to models by time-window JOIN on timestamp + model metadata (which model was loaded during each time window). This requires a lightweight "model loading" event table or inference from the LiteLLM request logs (model name + active requests → infer which GPU is serving which model).

### Migration Path

| Phase | Source | Accuracy | Infra Required |
|-------|--------|----------|----------------|
| **MVP** | Tier 1: Formula estimation (universal) | ~80–90% for known models | None — works with existing data |
| **Pre-MVP optional** | Tier 0: Native detection (nvidia-smi / rocm-smi) | ~95%+ on NVIDIA/AMD desktops | GPU tools installed, auto-detected |
| **Post-MVP v1** | Prometheus exporter integration | ~98%+ (actual measurements) | Deploy exporter, add scrape config |
| **Post-MVP v2** | Hybrid: real metrics in retention window + estimates beyond | Best of both | Transparent source router (deferred) |

## Known Limitations

### Tier 0: Native Detection

1. **nvidia-smi availability** — requires NVIDIA driver with management interface enabled. WSL2 users may need `nvidia-smi` from Windows host accessible via WSL interop. Containerized deployments without GPU access to container get no native detection.
2. **AMD ROCm support** — `rocm-smi` is Linux-only and requires ROCm installation. No macOS/Windows AMD GPU tools available yet. Fallback to sysfs reads works on Linux but needs root-level permissions in some configurations.
3. **Apple Silicon unified memory** — Apple has no separate VRAM concept. The GPU shares system RAM dynamically. Always falls back to formula estimation. This is expected behavior, not a bug.
4. **Process spawning overhead** — each native detection spawns a CLI process (nvidia-smi / rocm-smi). Caching mitigates this (3-second cache window), but users with very high request rates (>100 req/sec) should monitor for CPU overhead from process creation.

### Tier 1: Formula Estimation

5. **Quantization not detected** — the formula assumes FP16. A Q4 model uses ~1/4 the VRAM but the estimator won't know without explicit metadata. Solution: add `quantization` field to ModelMetadata or dashboard config per-model override.
6. **Multi-GPU setups** — native detection reports total across all GPUs. Formula estimation is per-model total VRAM, not per-GPU. If a 70B model is split across 4 GPUs, each sees ~36GB, but the estimator reports 140GB total. Solution: add `num_gpus` to dashboard config; divide estimate for native detection.
7. **Batch inference** — if multiple requests are batched, VRAM per-request is shared. The per-row estimate doesn't account for batching. Acceptable for MVP (batching is uncommon in agentic single-request workflows).
8. **Context length proxy** — we use `tokens_in + tokens_out` as a proxy for context_length because LiteLLM spend-logs don't include the actual context window sent to the model. This is accurate enough: the model sees at most this many tokens.

## Testing Strategy

### Unit Tests

1. Verify `EstimateVRAMGB()` returns expected values for known models (llama3-8b, llama3-70b, mistral-7b)
2. Test Tier 0 detection mock — verify detector interface works with fake nvidia-smi output
3. Test cache expiration logic in VRAMEnricher — detect staleness after 3 seconds

### Integration Tests

4. Seed database with requests across multiple models and platforms, verify daily average queries produce reasonable numbers stratified by `vram_source`
5. Verify native detection fallback: simulate nvidia-smi failure → confirm formula estimation kicks in gracefully

### UI Smoke Tests

6. VRAM cards render on Models screen with all three badge types (native/inferred/estimated)
7. Source filter dropdown correctly filters by vram_source values
8. Platform info banner displays correct GPU vendor or "Formula estimation active" when no native detection available

## References

- NVIDIA DCGM Exporter: https://github.com/NVIDIA/dcgm-exporter
- AMD ROCm SMI tools: https://rocm.docs.amd.com/en/latest/how-to/system-tools/rocmsmi.html
- Apple Metal Performance Shaders (GPU memory): https://developer.apple.com/documentation/metalperformanceshaders
- Intel GPU Top: https://cgit.freedesktop.org/intel/gpu-tools/tree/src/intel_gpu_top.c
- Transformer KV cache theory: attention mechanism memory complexity O(context × layers × hidden_size)
- Model parameter sizes: publicly available from model cards (meta-llama, mistralai, google-deepmind)

## Implementation Phases

### Phase A — Live GPU Endpoint (Immediate)
1. Implement `GET /api/gpu/live` handler in Go backend that calls nvidia-smi/rocm-smi on each request and returns live snapshot
2. Wire `LiveScreen` to use real `/api/gpu/live` data instead of mock gauges
3. Add graceful degradation: 503 when GPU tools missing → frontend shows "No GPU hardware detected" badge

### Phase B — Background Poller (Implemented)
4. **DONE:** Standalone GPU poller in `backend/internal/gpu/poller.go` runs independently of LiteLLM — starts whenever database is available, queries nvidia-smi/rocm-smi every 30s, upserts snapshots to PostgreSQL request_logs table. See `NewPoller()` + `Start()` pattern.
5. **DONE:** 3-second cache window implemented in poller's `cachedUsedVRAM()` method — prevents process spawning spam during active polling cycles (same pattern as VRAMEnricher).
6. **DONE:** `GET /api/gpu/summary` endpoint implemented in `backend/api/gpu.go` (`handleGPUSummary`) — queries request_logs for avg/current stats + calls nvidia-smi TotalVRAMGB() for physical max via `gpu.Detect().TotalVRAMGB()`.
7. **DONE:** Poller wired into `main.go` at server startup (line 45-46) — runs independently of LITELLM_URL configuration. Graceful shutdown stops GPU poller first (line 68).

**Implementation details:**
- Poller creates synthetic request IDs in format `gpu-snapshot-{RFC3339-timestamp}` for Prometheus-compatible timestamp correlation with LiteLLM spend logs
- Each snapshot row stored with `Client: "GPU-Poller"`, `CallType: "gpu-snapshot"`, `VRAMSource: "native"` for easy filtering
- Timestamp format uses UTC RFC3339 (e.g., `2024-06-04T15:30:00Z`) matching Prometheus scrape conventions and LiteLLM spend log timestamp format for like-for-like historic reporting queries

### Phase C — Frontend Integration (Phase B)
7. Wire VRAMCard into ModelsScreen and OverviewScreen with real `/api/gpu/summary` data
8. Replace all mock VRAM badges in screens that say "VRAM comes from local GPU exporter" with live data calls
9. Add VRAM trend chart on LiveScreen showing historical enrichment from PostgreSQL

### Phase D — Prometheus Integration (Post-MVP)
10. Add optional GPU exporter scrape configs to prometheus.yml templates
11. Implement Prometheus-based VRAM query path in Go backend proxy
12. Source router: prefer Prometheus data when available, fall back to PostgreSQL estimates
