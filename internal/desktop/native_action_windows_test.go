//go:build windows

package desktop

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestWindowsRevealAllowsCommaAndRejectsUnsafePaths(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "Workspace, 2026")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	pdf := filepath.Join(dir, "Smith, Jane - 2026.pdf")
	if err := os.WriteFile(pdf, []byte("%PDF-1.4\n"), 0600); err != nil {
		t.Fatal(err)
	}

	var revealed []string
	previous := revealWindowsItem
	revealWindowsItem = func(path string) error {
		revealed = append(revealed, path)
		return nil
	}
	t.Cleanup(func() { revealWindowsItem = previous })

	if err := openWindowsPath(t.Context(), pdf, true); err != nil {
		t.Fatalf("reveal file with comma failed: %v", err)
	}
	if err := openWindowsPath(t.Context(), dir, true); err != nil {
		t.Fatalf("reveal directory with comma failed: %v", err)
	}
	if len(revealed) != 2 || revealed[0] != filepath.Clean(pdf) || revealed[1] != filepath.Clean(dir) {
		t.Fatalf("unexpected revealed paths: %v", revealed)
	}

	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	if err := openWindowsPath(canceled, pdf, true); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled context error = %v, want context.Canceled", err)
	}

	for _, bad := range []string{
		"relative.pdf",
		`\\server\share\paper.pdf`,
		filepath.Join(dir, "CON.txt"),
		filepath.Join(dir, "NUL"),
		filepath.Join(dir, "NUL") + `\.`,
		filepath.Join(dir, "NUL", "paper.pdf"),
		pdf + "\n",
		pdf + "\x00",
	} {
		if err := openWindowsPath(t.Context(), bad, true); !errors.Is(err, os.ErrInvalid) {
			t.Fatalf("expected os.ErrInvalid for %q, got %v", bad, err)
		}
	}

	missing := filepath.Join(dir, "missing.pdf")
	if err := openWindowsPath(t.Context(), missing, true); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected os.ErrNotExist for missing path, got %v", err)
	}
	if len(revealed) != 2 {
		t.Fatalf("invalid paths invoked native reveal: %v", revealed)
	}
}
