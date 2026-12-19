package desktop

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"scistation.local/desktop/internal/research"
)

func TestLibraryBibtexUsesNativePickerAndFilteredSnapshot(t *testing.T) {
	lib, err := research.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	host := &apiServer{research: lib, desktop: true}
	handler := host.serve(9881)
	request := func(method, path, body, userAgent string, code int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "http://127.0.0.1:9881/api/research/papers"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set(localRequestHeader, "1")
		r.Header.Set("User-Agent", userAgent)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatal(w.Code, w.Body.String())
		}
		return w
	}
	first := request(http.MethodPost, "", `{"title":"Solar Capture","tags":["test tag"]}`, "", http.StatusCreated)
	var paper research.Paper
	if err = json.Unmarshal(first.Body.Bytes(), &paper); err != nil {
		t.Fatal(err)
	}
	request(http.MethodPost, "", `{"title":"Other Paper"}`, "", http.StatusCreated)
	output := filepath.Join(t.TempDir(), "references.bib")
	if err = os.WriteFile(output, []byte("old export"), 0600); err != nil {
		t.Fatal(err)
	}
	selection := output
	calls := 0
	host.setSavePicker(func(name, ext string) (string, error) {
		calls++
		if name != "references.bib" || ext != "bib" {
			t.Fatalf("unexpected save suggestion %q (%q)", name, ext)
		}
		return selection, nil
	})
	query := "?tag=test+tag&paper=" + paper.ID
	export := request(http.MethodGet, "/bibtex"+query, "", "", http.StatusOK)
	if !strings.Contains(export.Body.String(), paper.Citekey) || strings.Contains(export.Body.String(), "Other Paper") {
		t.Fatal(export.Body.String())
	}
	fallback := request(http.MethodPost, "/bibtex/save"+query, "{}", "", http.StatusOK)
	if !strings.Contains(fallback.Body.String(), "browser_download") || calls != 0 {
		t.Fatal(fallback.Body.String(), calls)
	}
	request(http.MethodPost, "/bibtex/save"+query, `{"path":"outside.bib"}`, desktopUserAgent, http.StatusBadRequest)
	request(http.MethodPost, "/bibtex/save?tag=missing", "{}", desktopUserAgent, http.StatusNotFound)
	if calls != 0 {
		t.Fatal("invalid request opened a save panel")
	}
	selection = ""
	cancel := request(http.MethodPost, "/bibtex/save"+query, "{}", desktopUserAgent, http.StatusOK)
	previous, err := os.ReadFile(output)
	if err != nil || string(previous) != "old export" || !strings.Contains(cancel.Body.String(), `"saved":false`) {
		t.Fatal(cancel.Body.String(), string(previous), err)
	}
	selection = output
	saved := request(http.MethodPost, "/bibtex/save"+query, "{}", desktopUserAgent, http.StatusOK)
	actual, err := os.ReadFile(output)
	if err != nil || string(actual) != export.Body.String() || !strings.Contains(saved.Body.String(), `"saved":true`) {
		t.Fatal(saved.Body.String(), string(actual), err)
	}
}

func TestNativeLibraryPDFPathRejectsSymlinks(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(root, "original.pdf")
	if err = os.WriteFile(file, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = regularLibraryPDF(file); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(root, "link.pdf")
	if err = os.Symlink(file, link); err != nil {
		t.Fatal(err)
	}
	if err = regularLibraryPDF(link); err == nil {
		t.Fatal("symlink accepted as a native PDF resource")
	}
}

func TestWindowsRegularLibraryPDFCaseAndJunction(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows-specific case and junction test")
	}
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	realDir := filepath.Join(base, "RealLibrary")
	if err := os.MkdirAll(realDir, 0700); err != nil {
		t.Fatal(err)
	}
	pdf := filepath.Join(realDir, "Original.PDF")
	if err := os.WriteFile(pdf, []byte("%PDF-1.4\n"), 0600); err != nil {
		t.Fatal(err)
	}
	// Case variants of a real non-linked Windows path must be accepted.
	if err := regularLibraryPDF(strings.ToLower(pdf)); err != nil {
		t.Fatalf("lowercase real PDF path rejected: %v", err)
	}
	// Directory junctions anywhere in the path must be rejected.
	junction := filepath.Join(base, "LinkedLibrary")
	if out, err := exec.Command("cmd.exe", "/d", "/c", "mklink", "/J", junction, realDir).CombinedOutput(); err != nil {
		t.Fatalf("create fixture junction: %s: %v", out, err)
	}
	if err := regularLibraryPDF(filepath.Join(junction, "Original.PDF")); err == nil {
		t.Fatal("PDF accessed through an NTFS directory junction was accepted")
	}
}

func TestRejectLinkedAncestorsAcceptsRegularPath(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	pdf := filepath.Join(dir, "paper.pdf")
	if err := os.WriteFile(pdf, []byte("%PDF-1.4\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := rejectLinkedAncestors(pdf); err != nil {
		t.Fatalf("rejectLinkedAncestors rejected regular path: %v", err)
	}
	if err := rejectLinkedAncestors(filepath.Join(dir, "missing.pdf")); err == nil {
		t.Fatal("rejectLinkedAncestors accepted missing path")
	}
}

func TestPaperCitationExportPreservesPreviewAndRequiresPicker(t *testing.T) {
	lib, err := research.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	host := &apiServer{research: lib, desktop: true}
	handler := host.serve(9881)
	request := func(suffix, body, agent string, code int) string {
		t.Helper()
		r := httptest.NewRequest("POST", "http://127.0.0.1:9881/api/research/papers"+suffix, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set(localRequestHeader, "1")
		r.Header.Set("User-Agent", agent)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatal(w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	created := request("", `{"title":"Fixture 引文","bibtex":"@misc{Orig, title={Stored}}\n"}`, "", 201)
	var p research.Paper
	if err := json.Unmarshal([]byte(created), &p); err != nil {
		t.Fatal(err)
	}
	path := "/" + p.ID + "/citation/save"
	var preview struct {
		Formats       map[string]string
		Confirmations map[string]string
	}
	if err := json.Unmarshal([]byte(request("/"+p.ID+"/citation", `{"revision":1,"source":"library"}`, "", 200)), &preview); err != nil {
		t.Fatal(err)
	}
	payload := func(format, text string) string {
		data, _ := json.Marshal(map[string]any{"revision": 1, "format": format, "text": text, "confirmation": preview.Confirmations[format]})
		return string(data)
	}
	input := payload("ris", preview.Formats["ris"])
	calls, target := 0, ""
	host.setSavePicker(func(name, ext string) (string, error) {
		calls++
		if name != "references."+ext {
			t.Fatalf("unexpected picker name %s", name)
		}
		return target, nil
	})
	request(path, `{"revision":1,"format":"ris","text":"bad","path":"outside.ris"}`, desktopUserAgent, 400)
	request(path, `{"revision":1,"format":"html","text":"bad"}`, desktopUserAgent, 400)
	request(path, `{"revision":1,"format":"bibtex","text":" "}`, desktopUserAgent, 400)
	request(path, `{"revision":2,"format":"ris","text":"old"}`, desktopUserAgent, 409)
	request(path, payload("ris", "changed text"), desktopUserAgent, 409)
	request(path, strings.Replace(input, `"format":"ris"`, `"format":"apa"`, 1), desktopUserAgent, 409)
	var other research.Paper
	if err := json.Unmarshal([]byte(request("", `{"title":"Other"}`, "", 201)), &other); err != nil {
		t.Fatal(err)
	}
	request("/"+other.ID+"/citation/save", input, desktopUserAgent, 409)
	request("/unknown/citation/save", input, desktopUserAgent, 404)
	if !strings.Contains(request(path, input, "", 200), "browser_download") || calls != 0 {
		t.Fatal("invalid request or browser export opened the native picker")
	}
	if !strings.Contains(request(path, input, desktopUserAgent, 200), `"saved":false`) {
		t.Fatal("cancel did not propagate")
	}
	target = filepath.Join(t.TempDir(), "previous.txt")
	if err := os.WriteFile(target, []byte("previous"), 0600); err != nil {
		t.Fatal(err)
	}
	request(path, input, desktopUserAgent, 400)
	if prior, err := os.ReadFile(target); err != nil || string(prior) != "previous" {
		t.Fatal("incompatible extension overwrote an existing file")
	}
	for format, ext := range map[string]string{"bibtex": "bib", "original": "bib", "ris": "ris", "apa": "txt", "chicago": "txt", "ieee": "txt", "mla": "txt", "gb7714": "txt"} {
		target = filepath.Join(t.TempDir(), "preview."+ext)
		text := preview.Formats[format]
		if !strings.Contains(request(path, payload(format, text), desktopUserAgent, 200), `"saved":true`) {
			t.Fatal("save did not propagate")
		}
		if data, err := os.ReadFile(target); err != nil || string(data) != text {
			t.Fatalf("%s: %q %v", format, data, err)
		}
	}
}

func TestCurrentBibtexMatchesPreviewAfterMetadataRefresh(t *testing.T) {
	library, err := research.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	host := &apiServer{research: library, desktop: true}
	handler := host.serve(9881)
	call := func(method, suffix, body string, native bool, code int) string {
		t.Helper()
		r := httptest.NewRequest(method, "http://127.0.0.1:9881/api/research/papers"+suffix, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set(localRequestHeader, "1")
		if native {
			r.Header.Set("User-Agent", desktopUserAgent)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s %s: %d, %s", method, suffix, w.Code, w.Body)
		}
		return w.Body.String()
	}
	data := call("POST", "", `{"title":"First version","arxiv":"2401.12345v1","citekey":"Edited","bibtex":"@misc{Original,title={First version},eprint={2401.12345v1}}","skip_metadata_lookup":true}`, false, 201)
	var p research.Paper
	if err = json.Unmarshal([]byte(data), &p); err != nil {
		t.Fatal(err)
	}
	path := "/" + p.ID
	// Changing the identifier alone would leave the original v1 PDF URL.
	call("PATCH", path, `{"revision":1,"title":"Second version","arxiv":"2401.12345v2","year":2026}`, false, 400)
	call("PATCH", path, `{"revision":1,"title":"Second version","arxiv":"2401.12345v2","url":"https://arxiv.org/abs/2401.12345v2","pdf_url":"https://arxiv.org/pdf/2401.12345v2","year":2026}`, false, 200)
	var preview struct{ Formats map[string]string }
	if err = json.Unmarshal([]byte(call("POST", path+"/citation", `{"revision":2,"source":"library"}`, false, 200)), &preview); err != nil {
		t.Fatal(err)
	}
	want := preview.Formats["bibtex"]
	if !strings.Contains(want, "Second version") || !strings.Contains(want, "2401.12345v2") || !strings.Contains(want, "{Edited,") || preview.Formats["original"] != p.BibTeX {
		t.Fatal(preview.Formats)
	}
	var batch struct{ Text string }
	if err = json.Unmarshal([]byte(call("POST", "/citations/export", `{"format":"bibtex","papers":[{"id":"`+p.ID+`","revision":2}]}`, false, 200)), &batch); err != nil || batch.Text != want {
		t.Fatal(batch, err)
	}
	for _, suffix := range []string{"/bibtex?current=true", "/bibtex?current=true&paper=" + p.ID, path + "/bibtex?current=true"} {
		if text := call("GET", suffix, "", false, 200); text != want {
			t.Fatalf("inconsistent %s: %s", suffix, text)
		}
	}
	for _, suffix := range []string{"/bibtex", path + "/bibtex", "/bibtex?current=false"} {
		if text := call("GET", suffix, "", false, 200); !strings.Contains(text, "2401.12345v1") {
			t.Fatalf("legacy export lost original: %s", text)
		}
	}
	output := filepath.Join(t.TempDir(), "current.bib")
	count := 0
	host.setSavePicker(func(name, ext string) (string, error) { count++; return output, nil })
	query := "?current=true&paper=" + p.ID
	if fallback := call("POST", "/bibtex/save"+query, "{}", false, 200); !strings.Contains(fallback, "browser_download") || count != 0 {
		t.Fatal(fallback, count)
	}
	call("POST", "/bibtex/save"+query, "{}", true, 200)
	if content, err := os.ReadFile(output); err != nil || string(content) != want {
		t.Fatal(string(content), err)
	}
	for _, changed := range []string{query + "&paper=" + strings.Repeat("1", 32), query + "&project=elsewhere"} {
		call("GET", "/bibtex"+changed, "", false, 409)
		call("POST", "/bibtex/save"+changed, "{}", true, 409)
	}
	if count != 1 {
		t.Fatal("stale selection reached picker", count)
	}
}
