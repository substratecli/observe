package gpu

import (
	"os/exec"
	"testing"
)

// TestDetectReturnsNilWhenNoGPUsAvailable verifies that Detect() returns nil
// when neither nvidia-smi nor rocm-smi is on PATH. It temporarily overrides
// LookPathFunc to simulate missing tooling, then restores it after the test.
func TestDetectReturnsNilWhenNoGPUsAvailable(t *testing.T) {
	original := LookPathFunc
	defer func() { LookPathFunc = original }()

	LookPathFunc = func(name string) (string, error) {
		return "", &exec.Error{Name: name, Err: exec.ErrNotFound}
	}

	detector := Detect()
	if detector != nil {
		t.Errorf("Detect() expected nil when no GPU tools are available; got %T", detector)
	}
}

// TestDetectNVIDIAReturnsNilWhenMissing verifies that DetectNVIDIA returns nil
// when nvidia-smi is not found on PATH.
func TestDetectNVIDIAReturnsNilWhenMissing(t *testing.T) {
	original := LookPathFunc
	defer func() { LookPathFunc = original }()

	LookPathFunc = func(name string) (string, error) {
		return "", &exec.Error{Name: name, Err: exec.ErrNotFound}
	}

	if d := DetectNVIDIA(); d != nil {
		t.Errorf("DetectNVIDIA() expected nil; got %T", d)
	}
}

// TestDetectAMDReturnsNilWhenMissing verifies that DetectAMD returns nil when
// rocm-smi is not found on PATH.
func TestDetectAMDReturnsNilWhenMissing(t *testing.T) {
	original := LookPathFunc
	defer func() { LookPathFunc = original }()

	LookPathFunc = func(name string) (string, error) {
		return "", &exec.Error{Name: name, Err: exec.ErrNotFound}
	}

	if d := DetectAMD(); d != nil {
		t.Errorf("DetectAMD() expected nil; got %T", d)
	}
}

// TestDetectNVIDIAReturnsDetectorWhenPresent verifies that DetectNVIDIA returns
// a non-nil detector when nvidia-smi exists on PATH. This test requires the
// actual binary and may be skipped in CI environments without NVIDIA drivers.
func TestDetectNVIDIAReturnsDetectorWhenPresent(t *testing.T) {
	original := LookPathFunc
	defer func() { LookPathFunc = original }()

	LookPathFunc = func(name string) (string, error) {
		return "/usr/bin/nvidia-smi", nil
	}

	detector := DetectNVIDIA()
	if detector == nil {
		t.Fatal("DetectNVIDIA() expected non-nil when nvidia-smi is available")
	}

	if detector.Name() != "NVIDIA" {
		t.Errorf("Expected Name to be \"NVIDIA\"; got %q", detector.Name())
	}
}

// TestDetectAMDReturnsDetectorWhenPresent verifies that DetectAMD returns a
// non-nil detector when rocm-smi exists on PATH. This test requires the actual
// binary and may be skipped in CI environments without ROCm drivers.
func TestDetectAMDReturnsDetectorWhenPresent(t *testing.T) {
	original := LookPathFunc
	defer func() { LookPathFunc = original }()

	LookPathFunc = func(name string) (string, error) {
		return "/opt/rocm/bin/rocm-smi", nil
	}

	detector := DetectAMD()
	if detector == nil {
		t.Fatal("DetectAMD() expected non-nil when rocm-smi is available")
	}

	if detector.Name() != "AMD ROCm" {
		t.Errorf("Expected Name to be \"AMD ROCm\"; got %q", detector.Name())
	}
}
