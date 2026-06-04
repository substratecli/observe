package gpu

import (
	"fmt"
	"os/exec"
	"strconv"
	"strings"
)

// amdDetector implements Detector for AMD GPUs using the rocm-smi CLI.
type amdDetector struct{}

// Name returns "AMD ROCm" as a human-readable vendor identifier.
func (d *amdDetector) Name() string {
	return "AMD ROCm"
}

// TotalVRAMGB runs rocm-smi --showmeminfo and parses the total VRAM reported
// by the driver. It converts from MiB to GB by dividing by 1024.0.
func (d *amdDetector) TotalVRAMGB() (float64, error) {
	out, err := exec.Command("rocm-smi", "--showmeminfo").Output()
	if err != nil {
		return 0, fmt.Errorf("gpu: rocm-smi --showmeminfo failed: %w", err)
	}

	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimSpace(line)
		if !strings.Contains(strings.ToLower(line), "vram total") {
			continue
		}
		// Expected format (example):  "VRAM Total:          8192 MiB"
		parts := strings.Fields(line)
		for i, p := range parts {
			if i+1 < len(parts) && p == "Total:" {
				mbStr := parts[i+1]
				mb, err := strconv.ParseFloat(mbStr, 64)
				if err != nil {
					return 0, fmt.Errorf("gpu: parse VRAM total MB value: %w", err)
				}
				return mb / 1024.0, nil
			}
		}
	}

	return 0, fmt.Errorf("gpu: could not find VRAM Total line in rocm-smi output")
}

// UsedVRAMGB runs rocm-smi --showmemused and parses the "Used VRAM:" summary
// line to extract currently used memory in megabytes, then converts to gigabytes.
func (d *amdDetector) UsedVRAMGB() (float64, error) {
	out, err := exec.Command("rocm-smi", "--showmemused").Output()
	if err != nil {
		return 0, fmt.Errorf("gpu: rocm-smi --showmemused failed: %w", err)
	}

	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "Used VRAM:") {
			continue
		}
		// Expected format (example):  "Used VRAM: 139392 MB"
		parts := strings.Fields(line)
		if len(parts) < 4 {
			return 0, fmt.Errorf("gpu: unexpected Used VRAM line format")
		}
		mbStr := parts[3]
		mb, err := strconv.ParseFloat(mbStr, 64)
		if err != nil {
			return 0, fmt.Errorf("gpu: parse used VRAM MB value: %w", err)
		}
		return mb / 1024.0, nil
	}

	return 0, fmt.Errorf("gpu: could not find Used VRAM line in rocm-smi output")
}
