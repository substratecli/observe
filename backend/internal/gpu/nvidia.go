package gpu

import (
	"bufio"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
)

// nvidiaDetector implements Detector for NVIDIA GPUs using the nvidia-smi CLI.
type nvidiaDetector struct{}

// Name returns "NVIDIA" as a human-readable vendor identifier.
func (d *nvidiaDetector) Name() string {
	return "NVIDIA"
}

// TotalVRAMGB queries every GPU visible to nvidia-smi and sums their total
// memory, converting from megabytes to gigabytes by dividing each reading by
// 1024.0. The return value is the combined VRAM across all NVIDIA GPUs in GB.
func (d *nvidiaDetector) TotalVRAMGB() (float64, error) {
	return queryGPU("--query-gpu=memory.total", "MiB")
}

// UsedVRAMGB queries every GPU visible to nvidia-smi and sums their currently
// used memory, converting from megabytes to gigabytes. The return value is the
// combined VRAM usage across all NVIDIA GPUs in GB.
func (d *nvidiaDetector) UsedVRAMGB() (float64, error) {
	return queryGPU("--query-gpu=memory.used", "MiB")
}

// queryGPU runs nvidia-smi with the given --query-gpu flag and format options,
// reads the CSV output line-by-line, parses each MB value, converts to GB by
// dividing by 1024.0, and returns the sum across all GPU rows. The unit suffix
// (e.g., "MiB") is accepted for API compatibility but is not used in conversion
// because NVIDIA reports memory exclusively in MiB regardless of format string.
func queryGPU(queryFlag string, _ /* unit */ string) (float64, error) {
	cmd := exec.Command("nvidia-smi",
		queryFlag,
		"--format=csv,noheader,nounits")

	out, err := cmd.Output()
	if err != nil {
		return 0, fmt.Errorf("gpu: nvidia-smi %s failed: %w", queryFlag, err)
	}

	var totalGB float64
	scanner := bufio.NewScanner(strings.NewReader(string(out)))
	lineNum := 0
	for scanner.Scan() {
		lineNum++
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue // skip blank trailing lines
		}

		// nvidia-smi CSV has the value first, then a unit suffix (e.g. "5120 MiB").
		parts := strings.Fields(line)
		if len(parts) < 1 {
			return 0, fmt.Errorf("gpu: unexpected empty line %d from nvidia-smi", lineNum)
		}

		mbStr := parts[0]
		mb, err := strconv.ParseFloat(mbStr, 64)
		if err != nil {
			return 0, fmt.Errorf("gpu: parse MB value at line %d: %w", lineNum, err)
		}

		totalGB += mb / 1024.0
	}

	if err := scanner.Err(); err != nil {
		return 0, fmt.Errorf("gpu: error reading nvidia-smi output: %w", err)
	}

	return totalGB, nil
}
