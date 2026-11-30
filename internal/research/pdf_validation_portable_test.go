//go:build windows || scistation_pdf_test

package research

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestWindowsPortablePDFParser(t *testing.T) {
	if err := validatePortablePDF(context.Background(), readerFixture(t)); err != nil {
		t.Fatalf("valid paper: %v", err)
	}
	file := filepath.Join(t.TempDir(), "损坏 [draft].pdf")
	if err := os.WriteFile(file, []byte("%PDF-1.7\ninvalid"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := validatePortablePDF(context.Background(), file); !errors.Is(err, errInvalidPaper) {
		t.Fatalf("invalid PDF: %v", err)
	}
}
