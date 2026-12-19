package research

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

func TestPaperSourceDatesUseProviderPrecision(t *testing.T) {
	var crossref string
	providerFixture(t, func(req *http.Request) (*http.Response, error) {
		switch req.URL.Host {
		case "api.crossref.org":
			if req.URL.Path != "/works/10.1000/fixture" {
				t.Fatal(req.URL)
			}
			return providerResponse(req, `{"message":{"DOI":"10.1000/fixture","title":["Fixture"],`+crossref+`}}`)
		case "inspirehep.net":
			return providerResponse(req, `{"updated":"2025-02-04T04:37:00+00:00","metadata":{
				"control_number":87,"earliest_date":"2017-08-09","titles":[{"title":"Fixture"}],
				"texkeys":["Fixture:2023abc"],"publication_info":[{"year":2023,"journal_title":"Fixture Review"}]}}`)
		case "export.arxiv.org":
			if req.URL.Query().Get("id_list") != "2401.12001" {
				t.Fatal(req.URL)
			}
			return providerResponse(req, `<feed><entry><id>https://arxiv.org/abs/2401.12001v3</id>
				<published>2024-01-02T10:07:01Z</published><updated>2025-03-04T23:00:00Z</updated>
				<title>Fixture source</title></entry></feed>`)
		}
		t.Fatalf("unexpected request %s", req.URL)
		return nil, nil
	})
	for _, tc := range []struct {
		record, date string
		year         int
	}{
		{`"type":"journal-article","published-print":{"date-parts":[[2024,2,29]]}`, "2024-02-29", 2024},
		{`"published-online":{"date-parts":[[2024,3]]}`, "2024-03", 2024},
		{`"published":{"date-parts":[[2024]]}`, "2024", 2024},
		{`"issued":{"date-parts":[[2025,2,29]]},"created":{"date-parts":[[2002]]}`, "", 0},
		{`"type":"posted-content","issued":{"date-parts":[[2024,10,22]]}`, "", 2024},
	} {
		crossref = tc.record
		m, err := lookupCrossref(t.Context(), "10.1000/fixture")
		if err != nil || m.PublishedDate != tc.date || m.Year != tc.year || m.SourceUpdatedDate != "" {
			t.Fatalf("%s: %+v, %v", crossref, m, err)
		}
	}
	in := paperImport{Identifier: "inspire:87"}
	if warning, err := enrichPaper(t.Context(), &in); err != nil || warning != "" ||
		in.PublishedDate != "2023" || in.SourceUpdatedDate != "2025-02-04" ||
		in.providerKey != "Fixture:2023abc" || in.Citekey != "" {
		t.Fatalf("INSPIRE %+v %s %v", in, warning, err)
	}
	lib := testPaperLib(t)
	p, _, err := lib.create(PaperMetadata{Title: "Keep my title", Arxiv: "2401.12001v1"}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	before, _ := lib.Snapshot(p.ID)
	response := testPaperRequest(t, lib, "POST", "/preview", `{"identifier":"arxiv:2401.12001","fetch_pdf":false}`)
	got := decodeResearch[paperImportPreview](t, response.Body.Bytes())
	if response.Code != 200 || got.ExistingPaperID != p.ID || got.Arxiv != "2401.12001v3" ||
		got.PublishedDate != "" || got.SourceUpdatedDate != "2025-03-04" || got.Year != 2024 {
		t.Fatalf("arXiv preview %d %s", response.Code, response.Body)
	}
	if saved, _ := lib.Snapshot(p.ID); !reflect.DeepEqual(saved, before) {
		t.Fatal("preview modified the library")
	}
	recoverPaperMetadata(&p, got.PaperMetadata)
	if p.SourceUpdatedDate != "" || p.Arxiv != "2401.12001v1" {
		t.Fatal("ordinary duplicate import assigned the date of a different revision")
	}
}

func TestPaperSourceUpdateRejectsWrongIdentityAndInvalidFields(t *testing.T) {
	lib := testPaperLib(t)
	p, _, err := lib.create(PaperMetadata{
		Title: "Fixture", Arxiv: "2401.12001v2", InspireID: "87", DOI: "10.1000/fixture",
	}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	before, _ := lib.Snapshot(p.ID)
	for _, request := range []string{
		`"source_update":"arxiv:2401.12002","year":2026`,
		`"source_update":"doi:10.1000/other","title":"Wrong"`,
		`"source_update":"inspire:88","title":"Wrong"`,
		`"source_update":"inspire:87","inspire_id":"88"`,
		`"source_update":"doi:10.1000/fixture","doi":"10.1000/other"`,
		`"source_update":"arxiv:2401.12001","arxiv":"2401.12002v3"`,
		`"source_update":"arxiv:2401.12001","arxiv":"2401.12001v1"`,
		`"source_update":"arxiv:2401.12001v1","title":"Stale","source_updated_date":"2017"`,
		`"source_update":"arxiv:2401.12001v3","arxiv":"2401.12001v4"`,
		`"source_update":"doi:10.1000/fixture","url":"https://doi.org/10.1000/unrelated"`,
		`"source_update":"inspire:87","url":"https://inspirehep.net/literature/88"`,
		`"source_update":"arxiv:2401.12001","arxiv":"2401.12001"`,
		`"source_update":"arxiv:2401.12001","pdf_url":"https://arxiv.org/pdf/2401.12001v1"`,
		`"source_update":"arxiv:2401.12001","pdf_url":"https://arxiv.org/pdf/2401.12001"`,
		`"source_update":"arxiv:2401.12001","notes":"overwrite"`,
		`"source_update":"arxiv:2401.12001","project_links":{}`,
		`"source_update":"https://example.test/private","year":2020`,
		`"doi":"10.48550/arXiv.2401.12002"`,
		`"published_date":"2025-02-29"`, `"published_date":"2024-3"`, `"published_date":null`,
		`"source_updated_date":"0000"`, `"source_updated_date":"2024-13"`, `"source_updated_date":"2024-01-01T00:00:00Z"`,
		`"metadata_source":"INSPIRE"`, `"inspire_id":"invalid"`, `"pdf_url":"file:///private/file.pdf"`,
	} {
		if strings.Contains(request, `"source_update"`) {
			request += `,"source_preview":"test-invalid"`
		}
		if res := testPaperRequest(t, lib, "PATCH", "/"+p.ID, `{"revision":1,`+request+"}"); res.Code != 400 {
			t.Fatalf("expected rejection for %s, got %d %s", request, res.Code, res.Body)
		}
	}
	if saved, _ := lib.Snapshot(p.ID); !reflect.DeepEqual(saved, before) {
		t.Fatal("invalid updates changed the paper")
	}
	withoutArxiv := PaperMetadata{DOI: p.DOI, InspireID: p.InspireID}
	for _, source := range []string{"inspire:87", "doi:10.1000/fixture"} {
		next := p.PaperMetadata
		next.PDFURL = "https://arxiv.org/pdf/2401.12002v2"
		if matchesPaperSource(source, withoutArxiv, next) {
			t.Fatal("new identifier conflicts with a different paper's PDF")
		}
		next.PDFURL = "https://arxiv.org/pdf/2401.12001v2"
		if !matchesPaperSource(source, withoutArxiv, next) {
			t.Fatal("matching identifiers rejected")
		}
	}
}

func TestPaperSourcePreviewRequiresReturnedIdentity(t *testing.T) {
	lib := testPaperLib(t)
	var body string
	providerFixture(t, func(req *http.Request) (*http.Response, error) {
		return providerResponse(req, body)
	})
	for _, tc := range []struct {
		id, record string
		valid      bool
	}{
		{"doi:10.1000/test", `{"message":{"title":["Fixture"]}}`, false},
		{"doi:10.1000/test", `{"message":{"DOI":"10.1000/other","title":["Fixture"]}}`, false},
		{"inspire:87", `{"metadata":{"titles":[{"title":"Fixture"}]}}`, false},
		{"inspire:87", `{"id":88,"metadata":{"control_number":87,"titles":[{"title":"Fixture"}]}}`, false},
		{"inspire:87", `{"id":"87","metadata":{"control_number":88,"titles":[{"title":"Fixture"}]}}`, false},
		{"inspire:87", `{"id":"87","metadata":{"titles":[{"title":"Fixture"}]}}`, true},
		{"inspire:87", `{"id":87,"metadata":{"titles":[{"title":"Fixture"}]}}`, true},
	} {
		body = tc.record
		res := testPaperRequest(t, lib, "POST", "/preview", `{"identifier":"`+tc.id+`"}`)
		got := decodeResearch[paperImportPreview](t, res.Body.Bytes())
		if res.Code != 200 || (got.MetadataWarning == "") != tc.valid || (got.Title == "Fixture") != tc.valid ||
			(got.MetadataSource != "") != tc.valid || len(lib.all()) != 0 {
			t.Fatalf("unverified preview %s: %s", body, res.Body)
		}
	}
	body = `{"message":{"title":["Fixture"]}}`
	if _, err := lookupCrossref(t.Context(), "10.1000/test"); err == nil {
		t.Fatal("accepted a citation without a returned DOI")
	}
}

func TestManualPaperUpdateRejectsConflictingArxivDOIRevision(t *testing.T) {
	lib := testPaperLib(t)
	p, _, err := lib.create(PaperMetadata{
		Title: "Revision two", Arxiv: "2401.10001v2", DOI: "10.48550/arXiv.2401.10001",
	}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	path := "/" + p.ID
	before, _ := lib.Snapshot(p.ID)
	res := testPaperRequest(t, lib, "PATCH", path, `{"revision":1,"doi":"10.48550/arXiv.2401.10001v1"}`)
	if res.Code != http.StatusBadRequest {
		t.Fatalf("conflicting revision: %d %s", res.Code, res.Body)
	}
	if saved, _ := lib.Snapshot(p.ID); !reflect.DeepEqual(saved, before) {
		t.Fatal("invalid update changed the paper")
	}

	// Simulate a record persisted before versioned DOI aliases were checked.
	p = before
	p.DOI = "10.48550/arxiv.2401.10001v1"
	if err := lib.saveLocked(p); err != nil {
		t.Fatal(err)
	}
	lib, err = NewPaperLibrary(lib.dir)
	if err != nil {
		t.Fatal(err)
	}
	res = testPaperRequest(t, lib, "PATCH", path, `{"revision":1,"notes":"Keep the reading notes"}`)
	if res.Code != http.StatusOK {
		t.Fatalf("edit legacy paper: %d %s", res.Code, res.Body)
	}
	updated := decodeResearch[Paper](t, res.Body.Bytes())
	if updated.DOI != p.DOI || updated.Arxiv != p.Arxiv || updated.Notes != "Keep the reading notes" {
		t.Fatalf("unrelated edit changed the identifiers: %+v", updated)
	}
	res = testPaperRequest(t, lib, "PATCH", path, `{"revision":2,"doi":"10.48550/arXiv.2401.10001"}`)
	if res.Code != http.StatusOK {
		t.Fatalf("correct legacy DOI: %d %s", res.Code, res.Body)
	}
	updated = decodeResearch[Paper](t, res.Body.Bytes())
	if updated.DOI != "10.48550/arxiv.2401.10001" || updated.Arxiv != p.Arxiv {
		t.Fatalf("unversioned DOI was not retained: %+v", updated)
	}
}

func TestPaperSourceRecoveryDoesNotMixArxivVersions(t *testing.T) {
	lib := testPaperLib(t)
	first, _, err := lib.create(PaperMetadata{Title: "arXiv 2401.00001v1", Arxiv: "2401.00001v1"}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	candidate := PaperMetadata{
		Arxiv: "2401.00001v3", MetadataSource: "arXiv", Title: "Revision three", Authors: []string{"Other author"},
		Year: 2025, Abstract: "Later text", DOI: "10.1000/three", Categories: []string{"astro-ph"}, SourceUpdatedDate: "2025-01-02",
	}
	retained, _, err := lib.create(candidate, "", "")
	if err != nil || retained.ID != first.ID || !reflect.DeepEqual(retained.PaperMetadata, first.PaperMetadata) || retained.Revision != first.Revision {
		t.Fatalf("later revision changed placeholder: %+v, %v", retained, err)
	}
	candidate.Arxiv, candidate.Title, candidate.Abstract, candidate.DOI = first.Arxiv, "Revision one", "Original text", ""
	candidate.Authors, candidate.Year, candidate.SourceUpdatedDate = []string{"Original author"}, 2024, "2024-01-02"
	recovered, _, err := lib.create(candidate, "", "")
	if err != nil || recovered.ID != first.ID || recovered.Revision != first.Revision+1 || recovered.Title != candidate.Title ||
		recovered.Abstract != candidate.Abstract || !reflect.DeepEqual(recovered.Authors, candidate.Authors) ||
		recovered.Year != 2024 || recovered.SourceUpdatedDate != candidate.SourceUpdatedDate || recovered.MetadataSource != "arXiv" {
		t.Fatalf("same-version retry: %+v, %v", recovered, err)
	}
}

func TestPaperSourceDiscoveryPreservesAndRecoversDates(t *testing.T) {
	s := newResearch(t, t.TempDir())
	candidate := DiscoveryCandidate{PaperMetadata: PaperMetadata{
		Arxiv: "2401.00002v1", Title: "Initial paper", ItemType: "preprint", MetadataSource: "arxiv",
		SourceUpdatedDate: "2025-03-07",
	}}
	stored, err := s.ImportDiscoveryCandidate(t.Context(), "", candidate, false)
	if err != nil || stored.SourceUpdatedDate != candidate.SourceUpdatedDate || stored.ItemType != "preprint" || stored.Year != 0 {
		t.Fatalf("discovery save %+v %v", stored, err)
	}
	legacy := candidate.PaperMetadata
	legacy.Arxiv, legacy.SourceUpdatedDate, legacy.Title = "2401.00003v1", "", "My title"
	original, _, err := s.papers.create(legacy, "", "")
	if err != nil {
		t.Fatal(err)
	}
	candidate.Arxiv, candidate.MetadataSource = legacy.Arxiv, "arXiv"
	recovered, err := s.ImportDiscoveryCandidate(t.Context(), "", candidate, false)
	if err != nil || recovered.ID != original.ID || recovered.Title != original.Title || recovered.SourceUpdatedDate != "2025-03-07" {
		t.Fatalf("legacy discovery retry %+v %v", recovered, err)
	}
	candidate.SourceUpdatedDate = "2026-08-01"
	retried, err := s.ImportDiscoveryCandidate(t.Context(), "", candidate, false)
	if err != nil || retried.Revision != recovered.Revision || retried.SourceUpdatedDate != recovered.SourceUpdatedDate {
		t.Fatalf("retry changed existing source date %+v %v", retried, err)
	}
	legacy.Arxiv = "2401.00004v1"
	original, _, err = s.papers.create(legacy, "", "")
	if err != nil {
		t.Fatal(err)
	}
	res := testPaperRequest(t, s.papers, "POST", "", `{"arxiv":"2401.00004v1","title":"Discovered","source_updated_date":"2026-02","skip_metadata_lookup":true}`)
	saved := decodeResearch[Paper](t, res.Body.Bytes())
	if res.Code != 200 || saved.ID != original.ID || saved.Title != original.Title || saved.SourceUpdatedDate != "2026-02" {
		t.Fatalf("offline discovery retry %+v", saved)
	}
}

func TestPaperSourcePublicationYearFallback(t *testing.T) {
	lib := testPaperLib(t)
	paper, _, err := lib.create(PaperMetadata{Title: "Fixture", PublishedDate: "2024-08", SourceUpdatedDate: "2026-01-04"}, "", "")
	if err != nil || paper.Year != 2024 {
		t.Fatal(paper, err)
	}
	path := filepath.Join(lib.dir, "records", paper.ID+".json")
	raw := bytes.Replace(readRecordFixture(t, path), []byte(`"year":2024`), []byte(`"year":0`), 1)
	if err = os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	reopened, err := NewPaperLibrary(lib.dir)
	if err != nil {
		t.Fatal(err)
	}
	if saved, _ := reopened.Snapshot(paper.ID); saved.Year != 2024 || !bytes.Equal(raw, readRecordFixture(t, path)) {
		t.Fatal("reopen must infer year without rewriting the file")
	}
}

func TestPaperSourceUpdatePreservesOldRecordAndLocalAttachments(t *testing.T) {
	lib := testPaperLib(t)
	pdf, err := os.ReadFile(readerFixture(t))
	if err != nil {
		t.Fatal(err)
	}
	p := uploadTestPDF(t, lib, string(pdf), `{"title":"My edited title","arxiv":"2401.12001v1","skip_metadata_lookup":true,
		"authors":["A, B"],"tags":["my tag"],"notes":"keep","project_ids":["one"],"project_links":{"one":{"is_pinned":true}},
		"bibtex":"@misc{original}","references":["same","same"]}`)
	if res := testPaperRequest(t, lib, "POST", "/"+p.ID+"/annotations", `{"page":1,"note":"bound to v1","kind":"note"}`); res.Code != 201 {
		t.Fatal(res.Code, res.Body)
	}
	if err := lib.savePDFReadingPosition(p.ID, PDFReadingPosition{SourceHash: p.FileSHA256, Page: 1, Zoom: 1.25}); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(lib.dir, "records", p.ID+".json")
	data := readRecordFixture(t, path)
	if bytes.Contains(data, []byte("published_date")) || bytes.Contains(data, []byte("source_updated_date")) {
		t.Fatal("legacy paper must not infer dates from the library timestamp")
	}
	var fields map[string]json.RawMessage
	if err = json.Unmarshal(data, &fields); err != nil {
		t.Fatal(err)
	}
	fields["future_metadata"] = json.RawMessage(`{"v":2}`)
	data, err = json.Marshal(fields)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	lib, err = NewPaperLibrary(lib.dir)
	if err != nil {
		t.Fatal(err)
	}
	before, _ := lib.Snapshot(p.ID)
	if !bytes.Equal(data, readRecordFixture(t, path)) {
		t.Fatal("reopening changed the old record")
	}
	review, err := lib.prepareSourcePreview(before, "arxiv:2401.12001", PaperMetadata{
		MetadataSource: "arXiv", Title: before.Title, Arxiv: "2401.12001v10", SourceUpdatedDate: "2025-06-01",
		URL: "https://arxiv.org/abs/2401.12001v10", PDFURL: "https://arxiv.org/pdf/2401.12001v10",
	})
	if err != nil {
		t.Fatal(err)
	}
	patch := `{"revision":2,"source_preview":"` + review.Token + `","source_update":"arxiv:2401.12001","arxiv":"2401.12001v10",
		"url":"https://arxiv.org/abs/2401.12001v10","pdf_url":"https://arxiv.org/pdf/2401.12001v10","source_updated_date":"2025-06-01"}`
	if res := testPaperRequest(t, lib, "PATCH", "/"+p.ID, patch); res.Code != 200 {
		t.Fatal(res.Code, res.Body)
	}
	if res := testPaperRequest(t, lib, "PATCH", "/"+p.ID, patch); res.Code != 409 {
		t.Fatal("stale revision accepted", res.Code)
	}
	if res := testPaperRequest(t, lib, "PATCH", "/"+p.ID, `{"revision":3,"inspire_id":"87","published_date":"2026-03"}`); res.Code != 200 {
		t.Fatal(res.Code, res.Body)
	}
	reopened, err := NewPaperLibrary(lib.dir)
	if err != nil {
		t.Fatal(err)
	}
	saved, _ := reopened.Snapshot(p.ID)
	if saved.Revision != 4 || saved.Arxiv != "2401.12001v10" || saved.InspireID != "87" || saved.PublishedDate != "2026-03" ||
		saved.SourceUpdatedDate != "2025-06-01" || !strings.HasSuffix(saved.PDFURL, "v10") ||
		saved.Title != before.Title || saved.Notes != before.Notes || saved.BibTeX != before.BibTeX || saved.Citekey != before.Citekey ||
		!reflect.DeepEqual(saved.Authors, before.Authors) || !reflect.DeepEqual(saved.Tags, before.Tags) ||
		!reflect.DeepEqual(saved.References, before.References) || !reflect.DeepEqual(saved.ProjectLinks, before.ProjectLinks) ||
		!reflect.DeepEqual(saved.Annotations, before.Annotations) || !reflect.DeepEqual(saved.ReadingPosition, before.ReadingPosition) ||
		saved.FileSHA256 != before.FileSHA256 || !saved.HasPDF || saved.PDFArxiv != "" {
		t.Fatalf("unexpected edit %+v", saved)
	}
	raw := readRecordFixture(t, path)
	if !bytes.Contains(raw, []byte(`"future_metadata":{"v":2}`)) || bytes.Contains(raw, []byte(`"source_update"`)) ||
		!bytes.Equal(pdf, testPaperRequest(t, reopened, "GET", "/"+p.ID+"/pdf", "").Body.Bytes()) {
		t.Fatal("source update modified original bytes or leaked request state")
	}
}

func TestPaperMetadataFailedWriteCanRetry(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("fixture requires POSIX directory permissions")
	}
	lib := testPaperLib(t)
	p, _, err := lib.create(PaperMetadata{Title: "Fixture", DOI: "10.1000/fixture"}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	before, _ := lib.Snapshot(p.ID)
	dir := filepath.Join(lib.dir, "records")
	path := filepath.Join(dir, p.ID+".json")
	data := readRecordFixture(t, path)
	if err = os.Chmod(dir, 0500); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(dir, 0700)
	review, err := lib.prepareSourcePreview(before, "doi:10.1000/fixture", PaperMetadata{
		MetadataSource: "Crossref", Title: before.Title, DOI: before.DOI, PublishedDate: "2026",
	})
	if err != nil {
		t.Fatal(err)
	}
	payload := `{"revision":1,"source_preview":"` + review.Token + `","source_update":"doi:10.1000/fixture","published_date":"2026"}`
	res := testPaperRequest(t, lib, "PATCH", "/"+p.ID, payload)
	if saved, _ := lib.Snapshot(p.ID); res.Code != 500 || !reflect.DeepEqual(saved, before) || !bytes.Equal(data, readRecordFixture(t, path)) {
		t.Fatalf("failed write did not preserve original: %d %+v", res.Code, saved)
	}
	if err = os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if res := testPaperRequest(t, lib, "PATCH", "/"+p.ID, payload); res.Code != 200 {
		t.Fatal(res.Code, res.Body)
	}
}
