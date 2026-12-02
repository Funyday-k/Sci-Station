package knowledge

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io/fs"
	"strings"
	"testing"
)

func TestEvaluateMarkdownSource(t *testing.T) {
	for _, tt := range []struct {
		name, body, status string
		locator            Locator
	}{
		{"CRLF with terminator", "# Heading\r\na claim\r\n", "fresh", Locator{StartLine: 1, EndLine: 2}},
		{"final terminator adds no line", "# Heading\r\na claim\r\n", "invalidLocator", Locator{StartLine: 3, EndLine: 3}},
		{"trailing blank line", "first\n\n", "fresh", Locator{StartLine: 2, EndLine: 2}},
		{"unterminated final line", "# Heading\nφ😀", "fresh", Locator{StartLine: 2, EndLine: 2}},
		{"empty document", "", "invalidLocator", Locator{StartLine: 1, EndLine: 1}},
		{"invalid UTF-8", "\xff", "invalidLocator", Locator{StartLine: 1, EndLine: 1}},
		{"zero first line", "a claim", "invalidLocator", Locator{EndLine: 1}},
		{"reversed line range", "first\nnext", "invalidLocator", Locator{StartLine: 2, EndLine: 1}},
		{"heading alone", "# Heading\n", "invalidLocator", Locator{Heading: "Heading"}},
		{"mixed page and lines", "a claim", "invalidLocator", Locator{Page: 1, StartLine: 1, EndLine: 1}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			data := []byte(tt.body)
			src := Source{Representation: "markdown", SHA256: fmt.Sprintf("%x", sha256.Sum256(data)), Locator: tt.locator}
			got, err := Evaluate(src, func(Source) ([]byte, error) { return data, nil })
			if err != nil || got != tt.status {
				t.Fatalf("got %q, %v, want %q", got, err, tt.status)
			}
		})
	}
	t.Run("compare exact bytes before the locator", func(t *testing.T) {
		src := Source{Representation: "markdown", SHA256: fmt.Sprintf("%x", sha256.Sum256([]byte("a claim\r\n")))}
		got, err := Evaluate(src, func(Source) ([]byte, error) { return []byte("a claim\n"), nil })
		if err != nil || got != "changed" {
			t.Fatalf("got %q, %v", got, err)
		}
	})
}

func TestEvaluatePDFSourcePhysicalPages(t *testing.T) {
	pdf := twoPageEvidencePDF()
	for _, tt := range []struct {
		name   string
		data   []byte
		page   int
		status string
	}{
		{"first physical page", pdf, 1, "fresh"},
		{"last physical page", pdf, 2, "fresh"},
		{"page zero", pdf, 0, "invalidLocator"},
		{"past last physical page", pdf, 3, "invalidLocator"},
		{"PDF lookalike", []byte("%PDF-1.5\n/Type /Page\n%%EOF"), 1, "invalidLocator"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			src := Source{
				Representation: "pdf",
				SHA256:         fmt.Sprintf("%x", sha256.Sum256(tt.data)),
				Locator:        Locator{Page: tt.page, Label: "iv"},
			}
			got, err := Evaluate(src, func(Source) ([]byte, error) { return tt.data, nil })
			if err != nil || got != tt.status {
				t.Fatalf("got %q, %v, want %q", got, err, tt.status)
			}
		})
	}
}

func twoPageEvidencePDF() []byte {
	const node = "/Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources <<>>"
	objects := []string{
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
		"<< " + node + " >>",
		"<< " + node + " >>",
		// This object resembles a page but is not part of the page tree.
		"<< " + node + " >>",
	}
	var pdf strings.Builder
	pdf.WriteString("%PDF-1.4\n")
	offsets := make([]int, len(objects))
	for i, object := range objects {
		offsets[i] = pdf.Len()
		fmt.Fprintf(&pdf, "%d 0 obj\n%s\nendobj\n", i+1, object)
	}
	xref := pdf.Len()
	fmt.Fprintf(&pdf, "xref\n0 %d\n0000000000 65535 f \n", len(objects)+1)
	for _, offset := range offsets {
		fmt.Fprintf(&pdf, "%010d 00000 n \n", offset)
	}
	fmt.Fprintf(&pdf, "trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(objects)+1, xref)
	return []byte(pdf.String())
}

func TestEvaluateSourceErrors(t *testing.T) {
	for _, tt := range []struct {
		name, status string
		input, want  error
	}{
		{"missing", "missing", fs.ErrNotExist, nil},
		{"file permission", "unreadable", fs.ErrPermission, nil},
		{"outside scope", "", ErrHidden, ErrHidden},
		{"revoked", "", fmt.Errorf("%w: %w", ErrAccess, fs.ErrPermission), ErrAccess},
		{"canceled", "", context.Canceled, context.Canceled},
		{"deadline", "", context.DeadlineExceeded, context.DeadlineExceeded},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, err := Evaluate(Source{}, func(Source) ([]byte, error) { return nil, tt.input })
			if !errors.Is(err, tt.want) || got != tt.status {
				t.Fatalf("got %q, %v, want %q, %v", got, err, tt.status, tt.want)
			}
		})
	}
}
