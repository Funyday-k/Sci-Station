package research

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func testPaperLib(t *testing.T) *PaperLibrary {
	t.Helper()
	s, e := NewPaperLibrary(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	return s
}
func testPaperRequest(t *testing.T, s *PaperLibrary, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, "/api/research/papers"+path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	return w
}
func uploadTestPDF(t *testing.T, s *PaperLibrary, paper string, metadata string) Paper {
	t.Helper()
	b := new(bytes.Buffer)
	form := multipart.NewWriter(b)
	f, err := form.CreateFormFile("file", "sample.pdf")
	if err != nil {
		t.Fatal(err)
	}
	io.WriteString(f, paper)
	if err = form.WriteField("metadata", metadata); err != nil {
		t.Fatal(err)
	}
	form.Close()
	r := httptest.NewRequest("POST", "/api/research/papers", b)
	r.Header.Set("Content-Type", form.FormDataContentType())
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	if w.Code != 201 && w.Code != 200 {
		t.Fatalf("import %d: %s", w.Code, w.Body.String())
	}
	var rec Paper
	if e := json.Unmarshal(w.Body.Bytes(), &rec); e != nil {
		t.Fatal(e)
	}
	return rec
}
func TestPaperLibraryDurableSharedPDFNotesAndAnnotations(t *testing.T) {
	s := testPaperLib(t)
	s.SetProjectValidator(func(id string) bool { return id == "one" || id == "two" })
	pdfBytes, err := os.ReadFile(readerFixture(t))
	if err != nil {
		t.Fatal(err)
	}
	pdf := string(pdfBytes)
	p := uploadTestPDF(t, s, pdf, `{"title":"Solar Capture","authors":["Ada Jones"],"year":2026,"project_ids":["one"]}`)
	if !p.HasPDF || len(p.FileSHA256) != 64 || p.Revision != 1 || p.Citekey != "Jones2026Solar" {
		t.Fatalf("unexpected paper %+v", p)
	}
	again := uploadTestPDF(t, s, pdf, `{"title":"another name","core_project_ids":["two"]}`)
	if again.ID != p.ID || again.Revision != 2 || len(again.ProjectIDs) != 2 || !paperContains(again.CoreProjectIDs, "two") {
		t.Fatalf("unexpected duplicate %+v", again)
	}
	rangeRequest := httptest.NewRequest("GET", "/api/research/papers/"+p.ID+"/pdf", nil)
	rangeRequest.Header.Set("Range", "bytes=0-4")
	w := httptest.NewRecorder()
	s.ServeHTTP(w, rangeRequest)
	if w.Code != 206 || w.Body.String() != "%PDF-" {
		t.Fatalf("range=%d: %s", w.Code, w.Body.String())
	}
	a := testPaperRequest(t, s, "POST", "/"+p.ID+"/annotations", `{"kind":"highlight","page":1,"selected_text":"sample","rects":[{"x":0.1,"y":0.2,"width":0.4,"height":0.1}]}`)
	if a.Code != 201 {
		t.Fatalf("annotation: %d %s", a.Code, a.Body.String())
	}
	stale := testPaperRequest(t, s, "PUT", "/"+p.ID, `{"notes":"stale","revision":2}`)
	if stale.Code != 409 {
		t.Fatal(stale.Code)
	}
	good := testPaperRequest(t, s, "PUT", "/"+p.ID, `{"notes":"local note","revision":3}`)
	if good.Code != 200 {
		t.Fatal(good.Code, good.Body.String())
	}
	fresh, e := NewPaperLibrary(s.dir)
	if e != nil {
		t.Fatal(e)
	}
	stored, ok := fresh.Snapshot(p.ID)
	if !ok || stored.Notes != "local note" || len(stored.Annotations) != 1 || stored.FileSHA256 != p.FileSHA256 || len(stored.ProjectIDs) != 2 {
		t.Fatalf("reopen=%+v", stored)
	}
	path, e := fresh.PDFPath(p.ID)
	if e != nil {
		t.Fatal(e)
	}
	actual, e := os.ReadFile(path)
	if e != nil || string(actual) != pdf {
		t.Fatalf("pdf changed %v", e)
	}
	export := testPaperRequest(t, s, "GET", "/bibtex?project=two", "")
	if export.Code != 200 || !strings.Contains(export.Body.String(), "@misc{Jones2026Solar,") {
		t.Fatal(export.Body.String())
	}
	annotationURL := "/" + p.ID + "/annotations/" + stored.Annotations[0].ID
	for _, query := range []string{"", "?revision=no", "?revision=0", "?revision=1"} {
		for _, method := range []string{"PUT", "DELETE"} {
			payload := ""
			if method == "PUT" {
				payload = `{"page":1,"note":"competing edit"}`
			}
			if got := testPaperRequest(t, s, method, annotationURL+query, payload); got.Code != 409 {
				t.Fatalf("unguarded %s %s: %d", method, query, got.Code)
			}
		}
	}
	del := testPaperRequest(t, s, "DELETE", annotationURL+"?revision="+strconv.Itoa(stored.Revision), "")
	if del.Code != 204 {
		t.Fatal(del.Code)
	}
}
func TestPaperCitationGraphAndConflictPreservation(t *testing.T) {
	s := testPaperLib(t)
	one, _, e := s.create(PaperMetadata{Title: "Paper One", DOI: "10.1000/first", References: []string{"10.1000/next", "doi:10.1000/MISSING"}}, "", "")
	if e != nil {
		t.Fatal(e)
	}
	two, _, e := s.create(PaperMetadata{Title: "Paper Two", DOI: "10.1000/next"}, "", "")
	if e != nil {
		t.Fatal(e)
	}
	g := paperGraph(s.all())
	if len(g.Nodes) != 3 || len(g.Edges) != 2 {
		t.Fatal(g)
	}
	found := false
	for _, edge := range g.Edges {
		if edge.Source == one.ID && edge.Target == two.ID {
			found = true
		}
	}
	if !found {
		t.Fatal("citation not resolved", g)
	}
	paper2 := two.PaperMetadata
	paper2.Citekey = one.Citekey
	if _, e = s.update(two.ID, two.Revision, paper2); !errors.Is(e, errPaperExists) {
		t.Fatal(e)
	}
	if got, _ := s.Snapshot(two.ID); got.Citekey != two.Citekey {
		t.Fatal("state overwritten")
	}
	bad := testPaperRequest(t, s, "GET", "/../not-a-paper", "")
	if bad.Code != 404 {
		t.Fatal(bad.Code)
	}
}
func TestPaperUnsafeDownloadRejectedAndPredictableMetadata(t *testing.T) {
	for _, addr := range []string{"127.0.0.1", "::ffff:127.0.0.1", "10.0.0.2", "169.254.2.17", "64:ff9b::7f00:1", "fd00::1"} {
		if safePaperAddress(netip.MustParseAddr(addr)) {
			t.Fatal(addr)
		}
	}
	u, _ := url.Parse("https://a.example:22/paper.pdf")
	if validPaperFetchURL(u) {
		t.Fatal("accepted non-web port")
	}
	r := httptest.NewRequest(http.MethodPost, "/", nil)
	if _, err := fetchPaperURL(r.Context(), "file:///tmp/doc", "application/pdf"); err == nil {
		t.Fatal("accepted file URL")
	}
	s := testPaperLib(t)
	if _, _, e := s.stagePDF(context.Background(), strings.NewReader("not a PDF")); !errors.Is(e, errInvalidPaper) {
		t.Fatal(e)
	}
	q := testPaperRequest(t, s, "POST", "", `{"title":"Plain link","url":"https://example.org/paper","status":"reading"}`)
	if q.Code != 201 {
		t.Fatal(q.Body.String())
	}
}

type paperTestRoundTrip func(*http.Request) (*http.Response, error)

func (f paperTestRoundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestUnreadablePDFsDoNotPublishOrLeaveStagingFiles(t *testing.T) {
	lib := testPaperLib(t)
	valid, err := os.ReadFile(readerFixture(t))
	if err != nil {
		t.Fatal(err)
	}
	empty := bytes.Replace(valid, []byte("/Kids [3 0 R 4 0 R] /Count 2"), []byte("/Kids []            /Count 0"), 1)
	for _, data := range [][]byte{[]byte("%PDF-1.7\nnot a document"), empty} {
		var buf bytes.Buffer
		w := multipart.NewWriter(&buf)
		part, err := w.CreateFormFile("file", "unreadable.pdf")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = part.Write(data); err != nil {
			t.Fatal(err)
		}
		if err = w.Close(); err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest("POST", "/api/research/papers", &buf)
		req.Header.Set("Content-Type", w.FormDataContentType())
		res := httptest.NewRecorder()
		lib.ServeHTTP(res, req)
		if res.Code != http.StatusBadRequest {
			t.Fatalf("bad import = %d %s", res.Code, res.Body)
		}
		for _, dir := range []string{"pdf", "records"} {
			files, err := os.ReadDir(filepath.Join(lib.dir, dir))
			if err != nil || len(files) != 0 {
				t.Fatalf("%s after failed import = %v, %v", dir, files, err)
			}
		}
	}
}

func TestRemotePDFRequiresExplicitLinkFallback(t *testing.T) {
	original := paperHTTPClient
	defer func() { paperHTTPClient = original }()
	mimeType := "application/pdf"
	contents := "%PDF-1.7\nnot a document"
	paperHTTPClient = &http.Client{Transport: paperTestRoundTrip(func(req *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {mimeType}}, Body: io.NopCloser(strings.NewReader(contents)), Request: req}, nil
	})}
	lib := testPaperLib(t)
	const url = "https://example.org/paper.pdf"
	importPaper := func(allow bool) *httptest.ResponseRecorder {
		return testPaperRequest(t, lib, "POST", "", fmt.Sprintf(`{"url":%q,"fetch_pdf":true,"allow_link_only":%t}`, url, allow))
	}
	if r := importPaper(false); r.Code != 400 || len(lib.all()) != 0 {
		t.Fatalf("implicit fallback = %d %s", r.Code, r.Body)
	}
	r := importPaper(true)
	papers := lib.all()
	if r.Code != 201 || len(papers) != 1 || papers[0].HasPDF || papers[0].URL != url || !strings.Contains(r.Body.String(), "import_warning") {
		t.Fatalf("explicit fallback = %d %s", r.Code, r.Body)
	}
	valid, err := os.ReadFile(readerFixture(t))
	if err != nil {
		t.Fatal(err)
	}
	contents = string(valid)
	mimeType = "text/html"
	if r = testPaperRequest(t, lib, "POST", "/"+papers[0].ID+"/pdf", `{"url":"https://example.org/a.pdf"}`); r.Code != 400 {
		t.Fatalf("bad attachment MIME = %d %s", r.Code, r.Body)
	}
	files, err := os.ReadDir(filepath.Join(lib.dir, "pdf"))
	if err != nil || len(files) != 0 {
		t.Fatalf("staged files = %v, %v", files, err)
	}
	mimeType = "application/pdf; version=1.5"
	if r = importPaper(false); r.Code != 200 || len(lib.all()) != 1 || !lib.all()[0].HasPDF || lib.all()[0].ID != papers[0].ID {
		t.Fatalf("retry with valid PDF = %d %s", r.Code, r.Body)
	}
}

func TestPaperOnlineProvidersPreserveSourceMetadata(t *testing.T) {
	original := paperHTTPClient
	defer func() { paperHTTPClient = original }()
	paperHTTPClient = &http.Client{Transport: paperTestRoundTrip(func(req *http.Request) (*http.Response, error) {
		var body string
		switch req.URL.Host {
		case "api.crossref.org":
			body = `{"message":{"title":["Solar Findings"],"author":[{"given":"A.","family":"Li"}],"issued":{"date-parts":[[2024,1,2]]},"link":[{"URL":"https://example.org/doc.pdf","content-type":"application/pdf"}],"reference":[{"DOI":"10.1234/source"}]}}`
		case "export.arxiv.org":
			if req.URL.Query().Get("sortBy") != "submittedDate" || req.URL.Query().Get("max_results") != "24" {
				t.Fatalf("unexpected search: %s", req.URL)
			}
			body = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/abs/2404.10066v1</id><published>2024-04-15T15:15:00Z</published><title>Additional results</title><summary>A summary</summary><author><name>A. Lee</name></author><category term="hep-ph"/><category term="hep-ex"/><arxiv:primary_category xmlns:arxiv="http://arxiv.org/schemas/atom" term="hep-ex"/></entry></feed>`
		default:
			t.Fatalf("unexpected URL %s", req.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header), Request: req}, nil
	})}
	p := paperImport{PaperMetadata: PaperMetadata{DOI: "doi:10.1234/abc"}}
	enrichPaper(context.Background(), &p)
	if p.Title != "Solar Findings" || p.DOI != "10.1234/abc" || p.Year != 2024 || p.PDFURL != "https://example.org/doc.pdf" || len(p.Authors) != 1 || len(p.References) != 1 {
		t.Fatalf("incomplete metadata %+v", p)
	}
	results, err := SearchArxiv(context.Background(), "cat:astro-ph.HE")
	if err != nil || len(results) != 1 || results[0].Arxiv != "2404.10066v1" || results[0].Year != 2024 || results[0].URL != "https://arxiv.org/abs/2404.10066v1" {
		t.Fatalf("%+v %v", results, err)
	}
	if got := strings.Join(results[0].Tags, ","); got != "hep-ex,hep-ph" {
		t.Fatalf("wrong primary or cross-list categories: %s", got)
	}
}

func TestArchivedProjectMembershipAndDeletePrecondition(t *testing.T) {
	lib := testPaperLib(t)
	open := map[string]bool{"a": true, "b": true}
	lib.SetProjectValidator(func(id string) bool { return open[id] })
	paper, _, err := lib.create(PaperMetadata{Title: "Shared Paper", ProjectIDs: []string{"a", "b"}, CoreProjectIDs: []string{"b"}}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	open["b"] = false
	ok := testPaperRequest(t, lib, "PUT", "/"+paper.ID, `{"title":"Updated","revision":1}`)
	if ok.Code != 200 {
		t.Fatalf("archived membership blocked edit: %d %s", ok.Code, ok.Body)
	}
	stored, _ := lib.Snapshot(paper.ID)
	if !paperContains(stored.CoreProjectIDs, "b") || !paperContains(stored.ProjectIDs, "b") {
		t.Fatal("archived link lost")
	}
	bad := testPaperRequest(t, lib, "PUT", "/"+paper.ID, `{"revision":2,"project_ids":["a","b","inactive"]}`)
	if bad.Code != 400 {
		t.Fatal("accepted inactive new membership:", bad.Code)
	}
	if _, _, err := lib.create(PaperMetadata{Title: "New", ProjectIDs: []string{"b"}}, "", ""); !errors.Is(err, errInvalidPaper) {
		t.Fatal(err)
	}
	for _, suffix := range []string{"", "?revision=0", "?revision=-1", "?revision=fake", "?revision=1"} {
		r := testPaperRequest(t, lib, "DELETE", "/"+paper.ID+suffix, "")
		if r.Code != 409 {
			t.Fatal(suffix, r.Code)
		}
		if _, exists := lib.Snapshot(paper.ID); !exists {
			t.Fatal("stale delete removed paper")
		}
	}
	if r := testPaperRequest(t, lib, "DELETE", "/"+paper.ID+"?revision=2", ""); r.Code != 204 {
		t.Fatal(r.Code)
	}
}

func TestDiscoveryReusesArxivPaperAcrossVersionsAndScopesQueue(t *testing.T) {
	s := newResearch(t, t.TempDir())
	project := createResearchProject(t, s, "Scope")
	other := createResearchProject(t, s, "Other")
	first, created, err := s.papers.create(PaperMetadata{Title: "A", Arxiv: "2404.00001v1", ProjectIDs: []string{other.ID}}, "", "")
	if err != nil || !created {
		t.Fatal(first, created, err)
	}
	both, created, err := s.papers.create(PaperMetadata{Title: "A, revised", Arxiv: "2404.00001v2", ProjectIDs: []string{project.ID}}, "", "")
	if err != nil || created || first.ID != both.ID || len(both.ProjectIDs) != 2 {
		t.Fatal(both, created, err)
	}
	if _, _, err := s.papers.create(PaperMetadata{Title: "Other only", ProjectIDs: []string{other.ID}}, "", ""); err != nil {
		t.Fatal(err)
	}
	queue := decodeResearch[[]Paper](t, callResearch(t, s, "GET", "/papers/recommendations?project="+project.ID, nil, 200))
	if len(queue) != 1 || queue[0].ID != first.ID {
		t.Fatal(queue)
	}
}

// PDF numbered objects and xref positions are generated here so both rotation
// and a non-zero crop origin are known independently of PDFKit.
func readerFixture(t *testing.T) string {
	return readerFixtureWithOutline(t, false)
}

func readerFixtureWithOutline(t *testing.T, outline bool) string {
	t.Helper()
	return readerFixtureWithText(t, outline, "BT /F1 24 Tf 55 148 Td (Evidence sample) Tj ET\n")
}

func readerFixtureWithText(t *testing.T, outline bool, stream string) string {
	t.Helper()
	page := "/Type /Page /Parent 2 0 R /MediaBox [0 0 300 260] /CropBox [20 30 270 220] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R"
	objects := []string{
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
		"<< " + page + " >>",
		"<< " + page + " /Rotate 90 >>",
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
		fmt.Sprintf("<< /Length %d >>\nstream\n%sendstream", len(stream), stream),
	}
	if outline {
		objects[0] = "<< /Type /Catalog /Pages 2 0 R /Outlines 7 0 R >>"
		objects = append(objects,
			"<< /Type /Outlines /First 8 0 R /Last 10 0 R /Count 3 >>",
			"<< /Title (Intro) /Parent 7 0 R /Dest [3 0 R /Fit] /First 9 0 R /Last 9 0 R /Count 1 /Next 10 0 R >>",
			"<< /Title (Results) /Parent 8 0 R /A << /S /GoTo /D [4 0 R /Fit] >> >>",
			"<< /Title (External) /Parent 7 0 R /Prev 8 0 R /A << /S /URI /URI (https://example.invalid/) >> >>",
		)
	}
	var pdf strings.Builder
	pdf.WriteString("%PDF-1.5\n")
	offsets := []int{0}
	for i, o := range objects {
		offsets = append(offsets, pdf.Len())
		fmt.Fprintf(&pdf, "%d 0 obj\n%s\nendobj\n", i+1, o)
	}
	start := pdf.Len()
	fmt.Fprintf(&pdf, "xref\n0 %d\n0000000000 65535 f \n", len(offsets))
	for _, pos := range offsets[1:] {
		fmt.Fprintf(&pdf, "%010d 00000 n \n", pos)
	}
	fmt.Fprintf(&pdf, "trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(offsets), start)
	file := filepath.Join(t.TempDir(), "cropped-rotated.pdf")
	if err := os.WriteFile(file, []byte(pdf.String()), 0600); err != nil {
		t.Fatal(err)
	}
	return file
}
