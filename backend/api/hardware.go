package api

import (
	_ "embed"
	"net/http"
)

//go:embed gpu-catalog.json
var hardwareCatalogJSON []byte

// NOTE TO MAINTAINERS: GPU TDP values are sourced from official manufacturer
// specification sheets (NVIDIA, AMD, Apple). The typicalLoadW values are
// representative estimates based on published benchmarks and community measurements
// under LLM inference workloads. This is a hand-curated catalog, not a copy of
// any third-party database. To add or update entries, edit gpu-catalog.json
// directly and update the corresponding frontend copy at
// frontend/src/data/gpu-catalog.json.

// handleHardwareCatalog serves the bundled GPU catalog as JSON. No external API
// call — this is a static file embedded at compile time via Go's embed directive.
func (h *Handler) handleHardwareCatalog(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(hardwareCatalogJSON)
}
