//go:build darwin && cgo

package research

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image/png"
	"mime/multipart"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestReaderOutlineKeepsOnlyLocalDestinations(t *testing.T) {
	type bookmark struct {
		Title       string
		Page, Depth int
	}
	for _, outline := range []bool{true, false} {
		data, err := nativePDFPage(readerFixtureWithOutline(t, outline), "info", 0, "")
		var info struct {
			Pages   int
			Outline []bookmark
		}
		if err != nil || json.Unmarshal(data, &info) != nil || info.Pages != 2 {
			t.Fatalf("info %q %v", data, err)
		}
		if !outline && info.Outline != nil || outline && (len(info.Outline) != 2 ||
			info.Outline[0] != (bookmark{"Intro", 1, 0}) || info.Outline[1] != (bookmark{"Results", 2, 1})) {
			t.Fatalf("unexpected outline: %s", data)
		}
	}
}

func TestReaderGlyphsStayInsideTheirWordAfterLineBreaks(t *testing.T) {
	var stream strings.Builder
	for line := 0; line < 8; line++ {
		fmt.Fprintf(&stream, "BT /F1 11 Tf 35 %d Td (Entry %d. The first ledger lists a sample.) Tj ET\n", 202-18*line, line)
	}
	file := readerFixtureWithText(t, false, stream.String())
	for _, page := range []int{1, 2} {
		data, err := nativePDFPage(file, "page", page, "")
		var result struct {
			Words []struct {
				Text   string
				Box    struct{ X, Y, Width, Height float64 }
				Glyphs [][5]float64
			}
		}
		if err != nil || json.Unmarshal(data, &result) != nil {
			t.Fatalf("page %d: %v", page, err)
		}
		ledgers := 0
		for _, word := range result.Words {
			if word.Text == "ledger" {
				ledgers++
				if len(word.Glyphs) != len(word.Text) {
					t.Fatalf("missing glyphs on page %d: %+v", page, word)
				}
			}
			const eps = 1e-5
			b := word.Box
			for _, g := range word.Glyphs {
				if g[1] < b.X-eps || g[2] < b.Y-eps || g[1]+g[3] > b.X+b.Width+eps || g[2]+g[4] > b.Y+b.Height+eps {
					t.Fatalf("glyph outside word on page %d: %+v", page, word)
				}
			}
		}
		if ledgers != 8 {
			t.Fatalf("expected all eight lines on page %d, got %d", page, ledgers)
		}
	}
}

func TestReaderCropRotateSearchAndRasterAlignment(t *testing.T) {
	file := readerFixture(t)
	info, err := nativePDFPage(file, "info", 0, "")
	if err != nil || !bytes.Contains(info, []byte(`"pages":2`)) {
		t.Fatalf("info %q %v", info, err)
	}
	for page := 1; page <= 2; page++ {
		result, err := nativePDFPage(file, "page", page, "")
		if err != nil {
			t.Fatal(err)
		}
		var d struct {
			Width, Height float64
			Rotation      int
			Text          string
			Words         []struct {
				Text   string
				Box    struct{ X, Y, Width, Height float64 }
				Glyphs [][5]float64
			}
		}
		if err := json.Unmarshal(result, &d); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(d.Text, "Evidence") || len(d.Words) != 2 {
			t.Fatalf("unexpected text %s", result)
		}
		if page == 1 && (d.Width != 250 || d.Height != 190) || page == 2 && (d.Width != 190 || d.Height != 250) {
			t.Fatalf("wrong rotated size %+v", d)
		}
		word := d.Words[0]
		if len(word.Glyphs) != len("Evidence") || d.Rotation != (page-1)*90 {
			t.Fatalf("missing character geometry: %+v", d)
		}
		first, last := word.Glyphs[0], word.Glyphs[len(word.Glyphs)-1]
		if first[0] != 1 || last[0] != 8 ||
			page == 1 && (first[1] >= last[1] || first[3] >= word.Box.Width) ||
			page == 2 && (first[2] >= last[2] || first[4] >= word.Box.Height) {
			t.Fatalf("glyphs do not follow display direction: %+v", word)
		}
		rendered, err := nativePDFPage(file, "image", page, "")
		if err != nil {
			t.Fatal(err)
		}
		image, err := png.Decode(bytes.NewReader(rendered))
		if err != nil {
			t.Fatal(err)
		}
		for _, word := range d.Words {
			b := word.Box
			x := float64(image.Bounds().Dx())
			y := float64(image.Bounds().Dy())
			if b.X < 0 || b.Y < 0 || b.X+b.Width > 1.0001 || b.Y+b.Height > 1.0001 {
				t.Fatalf("out of page: %+v", b)
			}
			ink := 0
			for py := int(b.Y * y); py < int((b.Y+b.Height)*y); py++ {
				for px := int(b.X * x); px < int((b.X+b.Width)*x); px++ {
					r, _, _, _ := image.At(px, py).RGBA()
					if r < 12000 {
						ink++
					}
				}
			}
			if ink < 100 {
				minX, minY, maxX, maxY := image.Bounds().Dx(), image.Bounds().Dy(), 0, 0
				for yy := 0; yy < image.Bounds().Dy(); yy += 3 {
					for xx := 0; xx < image.Bounds().Dx(); xx += 3 {
						r, _, _, _ := image.At(xx, yy).RGBA()
						if r < 12000 {
							minX = min(minX, xx)
							minY = min(minY, yy)
							maxX = max(maxX, xx)
							maxY = max(maxY, yy)
						}
					}
				}
				t.Logf("image %v detected ink at %d %d %d %d", image.Bounds(), minX, minY, maxX, maxY)
				t.Fatalf("word %q page %d missing text at displayed position %+v; ink %d", word.Text, page, b, ink)
			}
		}
	}
	b, err := nativePDFPage(file, "search", 0, "evidence")
	if err != nil {
		t.Fatal(err)
	}
	var matches struct {
		Items []struct{ Page, Start, End int }
	}
	if err := json.Unmarshal(b, &matches); err != nil || len(matches.Items) != 2 || matches.Items[1].Page != 2 || matches.Items[0].End-matches.Items[0].Start != 8 {
		t.Fatalf("search %q %v", b, err)
	}
	if _, err := nativePDFPage(file, "page", 3, ""); err == nil {
		t.Fatal("accepted missing page")
	}
}

func TestReaderRoutesReopenAndLocateEvidence(t *testing.T) {
	directory := t.TempDir()
	library, err := NewPaperLibrary(directory)
	if err != nil {
		t.Fatal(err)
	}
	var upload bytes.Buffer
	form := multipart.NewWriter(&upload)
	part, err := form.CreateFormFile("file", "Evidence.pdf")
	if err != nil {
		t.Fatal(err)
	}
	pdf, err := os.ReadFile(readerFixture(t))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = part.Write(pdf); err != nil {
		t.Fatal(err)
	}
	if err = form.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("POST", "/api/research/papers", &upload)
	req.Header.Set("Content-Type", form.FormDataContentType())
	out := httptest.NewRecorder()
	library.ServeHTTP(out, req)
	if out.Code != 201 {
		t.Fatalf("import: %d %s", out.Code, out.Body.String())
	}
	var record Paper
	if err = json.Unmarshal(out.Body.Bytes(), &record); err != nil {
		t.Fatal(err)
	}
	base := "/api/research/papers/" + record.ID
	call := func(method, path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, base+path, strings.NewReader(body))
		w := httptest.NewRecorder()
		library.ServeHTTP(w, r)
		return w
	}
	out = call("GET", "/pages/2", "")
	if out.Code != 200 || !strings.Contains(out.Body.String(), "Evidence") {
		t.Fatalf("page: %d %s", out.Code, out.Body.String())
	}
	out = call("GET", "/pages/2/image", "")
	if out.Code != 200 || out.Header().Get("Content-Type") != "image/png" {
		t.Fatalf("raster: %d", out.Code)
	}
	out = call("GET", "/pages/search?q=Evidence", "")
	if out.Code != 200 || !strings.Contains(out.Body.String(), `"page":2`) {
		t.Fatalf("search: %d", out.Code)
	}
	out = call("POST", "/annotations", `{"page":2,"kind":"highlight","selected_text":"Evidence","selectionStart":0,"selectionEnd":8,"note":"evaluate","rects":[{"x":0.1,"y":0.2,"width":0.2,"height":0.1}]}`)
	if out.Code != 201 {
		t.Fatalf("save annotation: %d %s", out.Code, out.Body.String())
	}
	p, _ := library.Snapshot(record.ID)
	position := fmt.Sprintf(`{"sourceHash":%q,"page":2,"zoom":1.4,"scroll":0.42}`, record.FileSHA256)
	if out = call("POST", "/reading-position", position); out.Code != 204 {
		t.Fatalf("save reading position: %d %s", out.Code, out.Body.String())
	}
	withPosition, _ := library.Snapshot(record.ID)
	if withPosition.Revision != p.Revision || withPosition.UpdatedAt != p.UpdatedAt {
		t.Fatal("reading position changed the content revision or updated timestamp")
	}
	if out = call("POST", "/reading-position", strings.Replace(position, record.FileSHA256, "other", 1)); out.Code != 409 {
		t.Fatalf("stale reading source was accepted: %d", out.Code)
	}
	out = call("PUT", "", fmt.Sprintf(`{"revision":%d,"notes":"study the assumptions"}`, p.Revision))
	if out.Code != 200 {
		t.Fatalf("save notes: %d %s", out.Code, out.Body.String())
	}
	out = call("PUT", "", fmt.Sprintf(`{"revision":%d,"notes":"stale tabs"}`, p.Revision))
	if out.Code != 409 {
		t.Fatalf("overwrote concurrent note: %d", out.Code)
	}
	library, err = NewPaperLibrary(directory)
	if err != nil {
		t.Fatal(err)
	}
	p, _ = library.Snapshot(record.ID)
	if len(p.Annotations) != 1 || p.Annotations[0].Page != 2 || p.Notes != "study the assumptions" || p.FileSHA256 != record.FileSHA256 ||
		p.ReadingPosition == nil || p.ReadingPosition.Page != 2 || p.ReadingPosition.Zoom != 1.4 || p.ReadingPosition.Scroll != 0.42 {
		t.Fatalf("reopened values: %+v", p)
	}
	ann := p.Annotations[0]
	evidence := Evidence{
		PaperID: p.ID, Page: ann.Page, Quote: ann.SelectedText, SourceHash: p.FileSHA256,
		AnnotationID: ann.ID, SelectionStart: ann.SelectionStart, SelectionEnd: ann.SelectionEnd,
	}
	if ann.SelectionStart == nil || ann.SelectionEnd == nil {
		t.Fatalf("source range not restored: %+v", ann)
	}
	if err := library.VerifyPDFEvidence(context.Background(), evidence); err != nil {
		t.Fatalf("verify reopened source: %v", err)
	}
	encoded, err := json.Marshal(evidence)
	if err != nil {
		t.Fatal(err)
	}
	if out = call("POST", "/verify-evidence", string(encoded)); out.Code != 204 {
		t.Fatalf("verify endpoint: %d %s", out.Code, out.Body.String())
	}
	wrongOffset := 1
	evidence.SelectionStart = &wrongOffset
	if err := library.VerifyPDFEvidence(context.Background(), evidence); err == nil {
		t.Fatal("accepted correct quote with wrong offset")
	}
	evidence.SelectionStart, evidence.SelectionEnd = nil, nil
	if err := library.VerifyPDFEvidence(context.Background(), evidence); err != nil {
		t.Fatalf("verify legacy quote-only evidence: %v", err)
	}
	out = call("GET", "/pdf", "")
	if out.Code != 200 || !bytes.Equal(out.Body.Bytes(), pdf) {
		t.Fatal("annotating changed the source PDF")
	}
	path := filepath.Join(directory, "pdf", record.ID+".pdf")
	if err := os.WriteFile(path, append(pdf, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
	if err := library.VerifyPDFEvidence(context.Background(), evidence); err == nil || !strings.Contains(err.Error(), "PDF 指纹不同") {
		t.Fatalf("edited file with same extract must fail at digest check: %v", err)
	}
}
