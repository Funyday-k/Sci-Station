//go:build !darwin || !cgo

package research

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestBrowserPDFReaderFallback(t *testing.T) {
	dir := t.TempDir()
	pdf := []byte("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n")
	plain := filepath.Join(dir, "note.pdf")
	if err := os.WriteFile(plain, pdf, 0600); err != nil {
		t.Fatal(err)
	}
	info, err := nativePDFPage(plain, "info", 0, "")
	if err != nil {
		t.Fatal(err)
	}
	var described browserPDFInfo
	if err := json.Unmarshal(info, &described); err != nil {
		t.Fatal(err)
	}
	if described.Renderer != "browser" || described.Pages != 0 || described.TextLayer || described.OCR || described.Search || described.Annotations {
		t.Fatalf("info %+v", described)
	}
	for _, op := range []string{"page", "image", "ocr", "search", "text"} {
		if _, err := nativePDFPage(plain, op, 1, "evidence"); err == nil || !strings.Contains(err.Error(), "macOS PDFKit") {
			t.Fatalf("%s: %v", op, err)
		}
	}
	if _, err := nativePDFPage(plain, "import-metadata", 0, ""); err == nil || !strings.Contains(err.Error(), "未从 PDF 提取") {
		t.Fatal(err)
	}
	if err := os.WriteFile(plain, []byte("not a pdf"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := nativePDFPage(plain, "info", 0, ""); err == nil {
		t.Fatal("accepted a non-PDF")
	}
	outside := filepath.Join(dir, "outside.pdf")
	if err := os.WriteFile(outside, pdf, 0600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "linked.pdf")
	if err := os.Symlink(outside, link); err != nil {
		t.Fatal(err)
	}
	if _, err := nativePDFPage(link, "info", 0, ""); err == nil {
		t.Fatal("accepted a symlink")
	}
	body, err := documentMarkdownBytes(pdf)
	if err == nil || body != nil || !strings.Contains(err.Error(), "macOS PDFKit") || !strings.Contains(err.Error(), "PDF 原件") {
		t.Fatalf("markdown %q %v", body, err)
	}

	lib, err := NewPaperLibrary(dir)
	if err != nil {
		t.Fatal(err)
	}
	id := "0123456789abcdef0123456789abcdef"
	if err := os.WriteFile(filepath.Join(dir, "pdf", id+".pdf"), pdf, 0600); err != nil {
		t.Fatal(err)
	}
	record, err := json.Marshal(paperRecord{SchemaVersion: researchRecordSchemaVersion, Paper: Paper{
		ID: id, Revision: 1, HasPDF: true, FileSHA256: strings.Repeat("ab", 32),
		CreatedAt: time.Now().UTC(), PaperMetadata: PaperMetadata{Title: "Local original"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "records", id+".json"), record, 0600); err != nil {
		t.Fatal(err)
	}
	lib, err = NewPaperLibrary(dir)
	if err != nil {
		t.Fatal(err)
	}
	pages := httptest.NewRecorder()
	lib.ServeHTTP(pages, httptest.NewRequest(http.MethodGet, "/api/research/papers/"+id+"/pages", nil))
	if pages.Code != http.StatusOK || !strings.Contains(pages.Body.String(), `"renderer":"browser"`) {
		t.Fatalf("pages %d %s", pages.Code, pages.Body)
	}
	original := httptest.NewRecorder()
	lib.ServeHTTP(original, httptest.NewRequest(http.MethodGet, "/api/research/papers/"+id+"/pdf?url=https://example.invalid/remote.pdf", nil))
	if original.Code != http.StatusOK || original.Header().Get("Content-Type") != "application/pdf" ||
		original.Header().Get("Content-Disposition") != "inline" ||
		!strings.Contains(original.Header().Get("Content-Security-Policy"), "frame-ancestors 'self'") ||
		strings.Contains(original.Header().Get("Content-Security-Policy"), "example.invalid") ||
		original.Body.String() != string(pdf) {
		t.Fatalf("original %d %q %s", original.Code, original.Header(), original.Body)
	}
	layer := httptest.NewRecorder()
	lib.ServeHTTP(layer, httptest.NewRequest(http.MethodGet, "/api/research/papers/"+id+"/pages/1/ocr", nil))
	if layer.Code != http.StatusUnprocessableEntity || !strings.Contains(layer.Body.String(), "macOS PDFKit") {
		t.Fatalf("ocr %d %s", layer.Code, layer.Body)
	}
}
