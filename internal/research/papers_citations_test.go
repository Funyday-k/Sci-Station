package research

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestCitationFormatsFromSharedPaper(t *testing.T) {
	lib := testPaperLib(t)
	paper, _, err := lib.create(PaperMetadata{
		Title: "Study Title", Authors: []string{"Ana Silva", "Bo Ng"}, Year: 2021,
		DOI: "10.1000/fixture", PublicationTitle: "Study Journal", Citekey: "Test2021",
		PDFURL: "https://example.com/file.pdf", Abstract: "Line one\nLine two",
	}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	for format, want := range map[string]string{
		"apa":     "Ana Silva, Bo Ng (2021). Study Title. Study Journal https://doi.org/10.1000/fixture",
		"mla":     `Ana Silva, Bo Ng "Study Title." Study Journal 2021 https://doi.org/10.1000/fixture`,
		"chicago": `Ana Silva, Bo Ng "Study Title." Study Journal 2021 https://doi.org/10.1000/fixture`,
		"ieee":    `Ana Silva, Bo Ng "Study Title," Study Journal 2021 https://doi.org/10.1000/fixture`,
		"ris":     "TY  - JOUR\nTI  - Study Title\nAU  - Ana Silva\nAU  - Bo Ng\nPY  - 2021\nJO  - Study Journal\nDO  - 10.1000/fixture\nUR  - https://example.com/file.pdf\nAB  - Line one Line two\nER  -\n",
		"bibtex":  paperBibtex(paper),
	} {
		response := testPaperRequest(t, lib, http.MethodGet, "/"+paper.ID+"/citation?format="+strings.ToUpper(format), "")
		var result map[string]string
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &result) != nil ||
			result["format"] != format || result["text"] != want {
			t.Fatalf("%s: %d %s", format, response.Code, response.Body.String())
		}
	}
	response := testPaperRequest(t, lib, http.MethodGet, "/"+paper.ID+"/citation?format=invalid", "")
	if response.Code != http.StatusBadRequest {
		t.Fatal(response.Code, response.Body.String())
	}
}

func TestCitationSourcesRemainIndependentAndReadOnly(t *testing.T) {
	lib := testPaperLib(t)
	p, _, err := lib.create(PaperMetadata{
		Title: "Local title", Authors: []string{"Local Author"}, Year: 2026,
		DOI: "10.1000/fixture", Arxiv: "2404.12345v2", InspireID: "111",
		Notes: "Private notes", Citekey: "Edited", BibTeX: "@misc{Original, title={Local title}}",
	}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	providerFixture(t, func(req *http.Request) (*http.Response, error) {
		calls++
		if req.Method != "GET" || req.Body != nil || strings.Contains(req.URL.String(), "Local") {
			t.Fatalf("unexpected provider request %+v", req)
		}
		switch req.URL.String() {
		case "https://inspirehep.net/api/literature/111":
			return providerResponse(req, `{"metadata":{"control_number":111,"titles":[{"title":"INSPIRE title"}],"texkeys":["Upstream:Key"],"authors":[{"full_name":"Silva, Ana"}]}}`)
		case "https://api.crossref.org/works/10.1000%2Ffixture":
			return providerResponse(req, `{"message":{"DOI":"10.1000/fixture","title":["Crossref title"],"issued":{"date-parts":[[2024]]},"volume":"4","issue":"1","publisher":"Example"}}`)
		case "https://export.arxiv.org/api/query?id_list=2404.12345v2&max_results=1":
			return providerResponse(req, `<feed><entry><id>https://arxiv.org/abs/2404.12345v2</id><title>arXiv title</title></entry></feed>`)
		default:
			t.Fatalf("unexpected provider request %s", req.URL)
			return nil, nil
		}
	})
	for i, item := range []struct{ source, title, sourceKey, suggested string }{
		{"library", "Local title", "Original", "Original"},
		{"crossref", "Crossref title", "", "2024Crossref"},
		{"inspire", "INSPIRE title", "Upstream:Key", "Upstream:Key"},
		{"arxiv", "arXiv title", "", "arXiv"},
	} {
		r := testPaperRequest(t, lib, "POST", "/"+p.ID+"/citation",
			`{"revision":1,"source":"`+item.source+`","citekey_mode":"source"}`)
		if r.Code != 200 || calls != i {
			t.Fatalf("%d, calls=%d: %s", r.Code, calls, r.Body)
		}
		got := decodeResearch[citationPreview](t, r.Body.Bytes())
		if got.Source != item.source || got.SourceKey != item.sourceKey || got.SuggestedKey != item.suggested || got.Revision != 1 ||
			len(got.Formats) < 6 || !strings.Contains(got.Formats["bibtex"], "{Edited,") {
			t.Fatalf("%s preview: %+v", item.source, got)
		}
		if (item.source == "library" && got.Formats["original"] != p.BibTeX) || (item.source != "library" && got.Formats["original"] != "") {
			t.Fatal("mixed retained BibTeX with an external source", got)
		}
		for _, format := range []string{"bibtex", "ris", "apa", "mla", "chicago", "ieee"} {
			text := got.Formats[format]
			if !strings.Contains(text, item.title) || strings.Contains(text, "Private notes") || (i != 0 && strings.Contains(text, "Local")) {
				t.Fatalf("%s / %s: %s", item.source, format, text)
			}
		}
		if item.source == "arxiv" && !strings.Contains(got.Formats["ris"], "TY  - GEN") {
			t.Fatalf("preprint mislabeled as a journal: %s", got.Formats["ris"])
		}
	}
	if current, _ := lib.Snapshot(p.ID); current.Revision != 1 || current.Title != p.Title || current.Citekey != p.Citekey || current.BibTeX != p.BibTeX {
		t.Fatal(current)
	}
}

func TestCitationPreviewRejectsMissingIdentifiersAndChangedPapers(t *testing.T) {
	lib := testPaperLib(t)
	p, _, err := lib.create(PaperMetadata{Title: "Local", DOI: "10.1000/fixture"}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	providerFixture(t, func(req *http.Request) (*http.Response, error) {
		calls++
		if calls == 1 {
			return providerResponse(req, `{"message":{"DOI":"10.1000/different","title":["Different"]}}`)
		}
		if _, err := lib.SetNotes(p.ID, 1, "Changed during lookup"); err != nil {
			t.Fatal(err)
		}
		return providerResponse(req, `{"message":{"DOI":"10.1000/fixture","title":["Stale"]}}`)
	})
	for _, item := range []struct {
		body string
		code int
	}{
		{`{}`, 400},
		{`{"revision":1,"source":"inspire"}`, 400},
		{`{"revision":1,"source":"https://example.invalid/"}`, 400},
		{`{"revision":1,"source":"crossref","citekey_mode":"{year}()"}`, 400},
		{`{"revision":2,"source":"crossref"}`, 409},
		{`{"revision":1,"source":"crossref"}`, 502},
		{`{"revision":1,"source":"crossref"}`, 409},
	} {
		r := testPaperRequest(t, lib, "POST", "/"+p.ID+"/citation", item.body)
		if r.Code != item.code || strings.Contains(r.Body.String(), "formats") {
			t.Fatalf("request %s: %d %s", item.body, r.Code, r.Body)
		}
	}
	if calls != 2 {
		t.Fatal(calls)
	}
}

func TestCitationPreviewArticleStylesAndPagination(t *testing.T) {
	p := Paper{PaperMetadata: PaperMetadata{
		Title: "Orbital period", Authors: []string{"Ana Rosa Silva", "Ng, Bo"}, Year: 2026, Citekey: "Silva2026",
		PublicationTitle: "Study Journal", Volume: "17", Issue: "2", Pages: "10--19", DOI: "10.1000/study",
	}}
	formats := paperCitationFormats(p)
	for style, expected := range map[string]string{
		"apa":     "Silva, A. R., & Ng, B. (2026). Orbital period. Study Journal, 17(2), 10–19. https://doi.org/10.1000/study",
		"mla":     "Silva, Ana Rosa, and Bo Ng. “Orbital period.” Study Journal, vol. 17, no. 2, 2026, pp. 10–19, https://doi.org/10.1000/study.",
		"chicago": "Silva, Ana Rosa, and Bo Ng. 2026. “Orbital period.” Study Journal 17 (2): 10–19. https://doi.org/10.1000/study.",
		"ieee":    "A. R. Silva and B. Ng, “Orbital period,” Study Journal, vol. 17, no. 2, pp. 10–19, 2026, doi: 10.1000/study.",
	} {
		if formats[style] != expected {
			t.Errorf("%s:\n got %s\nwant %s", style, formats[style], expected)
		}
	}
	for _, field := range []string{"AU  - Ana Rosa Silva", "AU  - Ng, Bo", "VL  - 17", "IS  - 2", "SP  - 10", "EP  - 19", "DO  - 10.1000/study"} {
		if !strings.Contains(formats["ris"], field+"\n") {
			t.Errorf("missing %q in RIS: %s", field, formats["ris"])
		}
	}
	p.Pages = "061103"
	p.Authors = []string{"Solar Collaboration", "Ana Silva", "Bo Ng"}
	formats = paperCitationFormats(p)
	for _, style := range []string{"apa", "mla", "chicago", "ieee"} {
		text := formats[style]
		if !strings.Contains(text, "Solar Collaboration") || !strings.Contains(text, "061103") || strings.Contains(text, "pp. 061103") {
			t.Errorf("%s: %s", style, text)
		}
	}
	if !strings.Contains(formats["mla"], "Solar Collaboration, et al.") {
		t.Error(formats["mla"])
	}
}

func TestCitationPreviewPreprintWithoutPublicationMetadata(t *testing.T) {
	formats := paperCitationFormats(Paper{PaperMetadata: PaperMetadata{
		Title: "Early results", ItemType: "preprint", Arxiv: "2404.12345v3", Citekey: "Early",
	}})
	for _, style := range []string{"bibtex", "ris", "apa", "mla", "chicago", "ieee"} {
		text := formats[style]
		if !strings.Contains(text, "2404.12345v3") || !strings.Contains(text, "Early results") {
			t.Errorf("%s lost the title or version: %s", style, text)
		}
		for _, value := range []string{"Unknown", "JOUR", "journal =", "year =", "AU  -", "PY  -", "2024", "vol. ", "no. ", "pp. ", "doi.org", "doi: "} {
			if strings.Contains(text, value) {
				t.Errorf("%s fabricated missing publication data: %s", style, text)
			}
		}
	}
	if !strings.HasPrefix(formats["apa"], "Early results. (n.d.).") || formats["mla"] == formats["chicago"] {
		t.Fatal(formats)
	}
}

func TestCitationPreviewSeparatesRetainedBibtexFromCurrentMetadata(t *testing.T) {
	const original = "% Retain whitespace\n@misc{Original, title={Older title}, custom={value}}\n"
	lib := testPaperLib(t)
	p, _, err := lib.create(PaperMetadata{Title: "Older title", BibTeX: original, Citekey: "OldKey"}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	p.Title, p.Citekey, p.Year = "Current title", "Edited", 2025
	p, err = lib.update(p.ID, p.Revision, p.PaperMetadata)
	if err != nil {
		t.Fatal(err)
	}
	r := testPaperRequest(t, lib, "POST", "/"+p.ID+"/citation", `{"source":"library","revision":2}`)
	got := decodeResearch[citationPreview](t, r.Body.Bytes())
	if r.Code != 200 || got.SourceKey != "Original" || got.Formats["original"] != original ||
		!strings.Contains(got.Formats["bibtex"], "@misc{Edited,") || !strings.Contains(got.Formats["bibtex"], "year = {2025}") {
		t.Fatalf("%d %s", r.Code, r.Body)
	}
	for style, text := range got.Formats {
		if style != "original" && (!strings.Contains(text, "Current title") || strings.Contains(text, "Older title")) {
			t.Fatalf("stale %s preview: %s", style, text)
		}
		if got.Confirmations[style] != p.CitationConfirmation(style, text) {
			t.Fatal(style, got.Confirmations)
		}
	}
	if !strings.Contains(paperBibtex(p), "custom={value}") || !strings.Contains(paperBibtex(p), "@misc{Edited,") {
		t.Fatal("legacy source-preserving export changed", paperBibtex(p))
	}
}

func TestSelectedCitationsUseCurrentMetadataAndRejectPartialExports(t *testing.T) {
	lab, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	first, _, err := lab.papers.create(PaperMetadata{
		Title: "Current title", Year: 2025, Authors: []string{"Silva, Ana", "Bo Ng", "Lee, Jean-Luc", "E. Sun"},
		PublicationTitle: "Sample Journal", Volume: "8", Issue: "4", Pages: "61–83", DOI: "10.1000/example",
		BibTeX: "@book{old,title={Original text}}", Citekey: "Current",
	}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	second, _, err := lab.papers.create(PaperMetadata{Title: "预印本", Arxiv: "2401.12345v1", Authors: []string{"王明", "何安", "林晓", "李文"}}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	items := []CitationSelection{{second.ID, second.Revision}, {first.ID, first.Revision}}
	got, err := lab.SelectedCitations(items, "gb7714")
	if err != nil || !strings.HasPrefix(got, "[1] 王明, 何安, 林晓, 等. 预印本[PP/OL]. arXiv:2401.12345v1.") ||
		!strings.Contains(got, "[2] Silva A, Ng B, Lee J-L, et al. Current title[J]. Sample Journal, 2025, 8(4): 61-83. DOI: 10.1000/example.") {
		t.Fatalf("unexpected GB/T entries %q, %v", got, err)
	}
	for _, format := range []string{"bibtex", "ris", "apa", "ieee", "chicago", "mla"} {
		got, err = lab.SelectedCitations(items, format)
		if err != nil || !strings.Contains(got, "Current title") || !strings.Contains(got, "预印本") || strings.Contains(got, "Original text") {
			t.Fatal(format, got, err)
		}
	}
	for _, batch := range [][]CitationSelection{{items[0], items[0]}, {items[0], {first.ID, first.Revision + 1}}, {items[0], {"missing", 1}}} {
		if got, err = lab.SelectedCitations(batch, "bibtex"); err == nil || got != "" {
			t.Fatal("partial export", got, err)
		}
	}
}
