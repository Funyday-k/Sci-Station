//go:build !darwin || !cgo || nogui

package meeting

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMaterialVisualExcerptStatesStayLocal(t *testing.T) {
	dir := t.TempDir()
	pdf := filepath.Join(dir, "paper.pdf")
	if err := os.WriteFile(pdf, []byte("%PDF-1.4\n%%EOF"), 0600); err != nil {
		t.Fatal(err)
	}
	got, err := nativeMaterialVisualExcerpt(pdf, "application/pdf", ".pdf")
	if err == nil || got != "" || !strings.Contains(err.Error(), "was not uploaded") || !strings.Contains(err.Error(), "PDFKit") {
		t.Fatalf("pdf %q %v", got, err)
	}
	image := filepath.Join(dir, "scan.png")
	if err := os.WriteFile(image, []byte{0x89, 'P', 'N', 'G'}, 0600); err != nil {
		t.Fatal(err)
	}
	got, err = nativeMaterialVisualExcerpt(image, "image/png", ".png")
	if err == nil || got != "" || !strings.Contains(err.Error(), "Vision") || !strings.Contains(err.Error(), "was not uploaded") {
		t.Fatalf("image %q %v", got, err)
	}
	missing := filepath.Join(dir, "gone.pdf")
	got, err = nativeMaterialVisualExcerpt(missing, "application/pdf", ".pdf")
	if err == nil || got != "" || !strings.Contains(err.Error(), "could not be read") {
		t.Fatalf("missing %q %v", got, err)
	}
}
