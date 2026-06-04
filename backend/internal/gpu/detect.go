// Package gpu provides hardware GPU VRAM detection for LLM usage monitoring.
// It discovers available GPUs (NVIDIA via nvidia-smi, AMD via rocm-smi) and
// reports total and used VRAM so the dashboard can correlate inference load
// with available accelerator memory.
package gpu

import "os/exec"

// Detector abstracts a single GPU vendor's command-line tool. Callers inspect
// TotalVRAMGB() to know how much VRAM is available, UsedVRAMGB() for current
// usage, and Name() for human-readable identification.
type Detector interface {
	TotalVRAMGB() (float64, error)
	UsedVRAMGB() (float64, error)
	Name() string
}

// LookPathFunc is the function variable used to locate GPU CLI tools. It defaults
// to exec.LookPath so production code works unchanged; tests can override it to
// simulate missing or present tools without spawning processes.
var LookPathFunc = exec.LookPath

// Detect returns a Detector for the first available GPU vendor, trying NVIDIA
// (nvidia-smi) before AMD ROCm (rocm-smi). If neither tool is on PATH, Detect
// returns nil — this is not an error, it simply means no GPU CLI is installed.
func Detect() Detector {
	if d := DetectNVIDIA(); d != nil {
		return d
	}
	if d := DetectAMD(); d != nil {
		return d
	}
	return nil
}

// DetectNVIDIA attempts to create an NVIDIA detector by locating nvidia-smi on
// PATH. It returns nil when the binary is unavailable, never an error — callers
// should treat a nil result as "no GPU detected" rather than a failure.
func DetectNVIDIA() Detector {
	if _, err := LookPathFunc("nvidia-smi"); err != nil {
		return nil
	}
	return &nvidiaDetector{}
}

// DetectAMD attempts to create an AMD ROCm detector by locating rocm-smi on
// PATH. It returns nil when the binary is unavailable.
func DetectAMD() Detector {
	if _, err := LookPathFunc("rocm-smi"); err != nil {
		return nil
	}
	return &amdDetector{}
}
