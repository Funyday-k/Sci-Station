package platformproc

import (
	"os/exec"
	"path/filepath"
	"testing"
)

func TestStartFailureReleasesProcessMapping(t *testing.T) {
	cmd := exec.CommandContext(t.Context(), filepath.Join(t.TempDir(), "missing-program"))
	if err := Start(cmd); err == nil {
		t.Fatal("started a nonexistent program")
	}
	if _, found := lookup(cmd); found {
		t.Fatal("failed start retained a process mapping")
	}
}
