package knowledge

import (
	"bytes"
	"context"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestKnowledgeSourcePreviewPreservesVerifiedRange(t *testing.T) {
	content := []byte("Before.\r\nφ and 😀\r\n\r\nAfter.")
	source := Source{Representation: "markdown", Locator: Locator{StartLine: 2, EndLine: 3}}
	reads := 0
	access := Access{
		Context: context.Background(), AuthorizeSource: func(Source) error { return nil },
		ReadSource: func(Source) ([]byte, error) {
			reads++
			return content, nil
		},
	}
	got, err := PreviewSource(access, source, nil)
	want := SourcePreview{Health: "fresh", SHA256: ByteDigest(content), Text: "φ and 😀\r\n\r\n"}
	if err != nil || got != want || reads != 1 {
		t.Fatalf("preview used %d reads: %+v, %v", reads, got, err)
	}
	source.SHA256 = got.SHA256
	content = bytes.ReplaceAll(content, []byte("\r\n"), []byte("\n"))
	got, err = PreviewSource(access, source, nil)
	if err != nil || got != (SourcePreview{Health: "changed"}) {
		t.Fatalf("preview on different bytes: %+v, %v", got, err)
	}
	content = []byte(strings.Repeat("x", maxSourcePreviewBytes-1) + "😀\nAfter.\n")
	source.SHA256 = ""
	got, err = PreviewSource(access, source, nil)
	if err != nil || got != (SourcePreview{Health: "invalidLocator"}) {
		t.Fatalf("preview for an invalid line range: %+v, %v", got, err)
	}
	source.Locator = Locator{StartLine: 1, EndLine: 1}
	got, err = PreviewSource(access, source, nil)
	if err != nil || !got.Truncated || len(got.Text) != maxSourcePreviewBytes-1 || !utf8.ValidString(got.Text) {
		t.Fatalf("invalid truncation (length %d, truncated %t): %v", len(got.Text), got.Truncated, err)
	}
}

func TestKnowledgeSourcePreviewPDFUsesCheckedPageAndBytes(t *testing.T) {
	content := twoPageEvidencePDF()
	source := Source{Representation: "pdf", Locator: Locator{Page: 2}, Quote: "Reviewer's quote"}
	access := Access{
		Context: context.Background(), AuthorizeSource: func(Source) error { return nil },
		ReadSource: func(Source) ([]byte, error) { return content, nil },
	}
	got, err := PreviewSource(access, source, func(_ context.Context, data []byte, page int) string {
		if page != source.Locator.Page || !bytes.Equal(data, content) {
			t.Fatalf("extractor got page %d from different bytes", page)
		}
		return "Extracted page text."
	})
	if err != nil || got != (SourcePreview{Health: "fresh", SHA256: ByteDigest(content), Text: "Extracted page text."}) {
		t.Fatalf("unexpected PDF preview: %+v, %v", got, err)
	}
	got, err = PreviewSource(access, source, nil)
	if err != nil || got != (SourcePreview{Health: "fresh", SHA256: ByteDigest(content)}) {
		t.Fatalf("PDF without an extractor should not show a supplied quote: %+v, %v", got, err)
	}
}
