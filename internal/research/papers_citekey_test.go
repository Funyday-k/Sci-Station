package research

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestCitationKeyRulesAndCollisions(t *testing.T) {
	suggestedPaperKey := func(p Paper, records map[string]Paper, mode, providerKey string) string {
		t.Helper()
		key, err := availablePaperKey(p, records, paperKeyStem(p, mode, providerKey), "")
		if err != nil {
			t.Fatal(err)
		}
		return key
	}
	for _, mode := range []string{"", "source", "{author}", "{year}_{title}:{author}.{journal}", "{author}{year}{title}"} {
		if !validCitekeyMode(mode) {
			t.Errorf("rejected valid rule %q", mode)
		}
	}
	for _, mode := range []string{"Source", "1", "{author}.{author}", "{author}--{year}", "_{year}", "{title}/", "{n}", "{author} ${year}", "{year}()"} {
		if validCitekeyMode(mode) {
			t.Errorf("accepted malformed rule %q", mode)
		}
	}
	p := Paper{ID: "fixture", PaperMetadata: PaperMetadata{
		Title: "— Stellar evolution", Authors: []string{"de Silva, Ana"}, Year: 2026, PublicationTitle: "Study Journal",
	}}
	for rule, want := range map[string]string{
		"":                                  "deSilva2026Stellar",
		"{author}_{year}.{journal}-{title}": "deSilva_2026.Study-Stellar",
		"{title}:{year}":                    "Stellar:2026",
	} {
		if got := suggestedPaperKey(p, nil, rule, "Website"); got != want {
			t.Errorf("rule %s: got %q, want %q", rule, got, want)
		}
	}
	p.Year = 0
	if got := suggestedPaperKey(p, nil, "{author}.{year}-{title}", ""); got != "deSilva-Stellar" {
		t.Error(got)
	}
	p.Authors, p.PublicationTitle = nil, ""
	if got := suggestedPaperKey(p, nil, "{year}-{author}", ""); got != "Stellar" {
		t.Error(got)
	}
	p.Title = "!"
	stem := suggestedPaperKey(p, nil, "source", "invalid key")
	p.ID = "other"
	if !regexp.MustCompile(`^paper[0-9a-f]{6}$`).MatchString(stem) || suggestedPaperKey(p, nil, "", "") != stem {
		t.Fatalf("unstable missing-field fallback %q", stem)
	}
	first := strings.Repeat("文", 159)
	keys := map[string]Paper{
		"one": {ID: "one", PaperMetadata: PaperMetadata{Citekey: first + "ς"}},
		"two": {ID: "two", PaperMetadata: PaperMetadata{Citekey: first + "2"}},
	}
	if got := suggestedPaperKey(p, keys, "source", first+"σ"); got != first+"3" || !paperCitekeyPattern.MatchString(got) {
		t.Fatalf("Unicode case folding and key length %q", got)
	}
}

func TestCitationKeyImportPreservesSourceAndManualEdits(t *testing.T) {
	lib := testPaperLib(t)
	requests := 0
	providerFixture(t, func(r *http.Request) (*http.Response, error) {
		requests++
		if r.URL.Host != "inspirehep.net" || r.URL.Path != "/api/literature/222" {
			t.Fatalf("unexpected provider request %s", r.URL)
		}
		return providerResponse(r, `{"metadata":{"control_number":222,"titles":[{"title":"Solar paper"}],"texkeys":["Researcher:2026abc"]}}`)
	})
	post := func(body string, code int) Paper {
		t.Helper()
		r := testPaperRequest(t, lib, "POST", "", body)
		if r.Code != code {
			t.Fatalf("%d: %s", r.Code, r.Body)
		}
		return decodeResearch[Paper](t, r.Body.Bytes())
	}
	post(`{"identifier":"inspire:222","citekey_mode":"{author}.foo()"}`, 400)
	p := post(`{"identifier":"inspire:222","citekey_mode":"source"}`, 201)
	if p.Citekey != "Researcher:2026abc" || requests != 1 {
		t.Fatal(p, requests)
	}
	text := `@comment{ignore} @book{researcher:2026abc, title={Book}}`
	second := post(fmt.Sprintf(`{"title":"Book","citekey_mode":"source","bibtex":%q}`, text), 201)
	if second.Citekey != "researcher:2026abc2" || second.BibTeX != text || !strings.Contains(paperBibtex(second), "researcher:2026abc2,") {
		t.Fatalf("automatic duplicate: %+v", second)
	}
	if third := post(`{"title":"Manual","citekey_mode":"source","citekey":"Mine","bibtex":"@misc{ignore, title={Fixture}}"}`, 201); third.Citekey != "Mine" {
		t.Fatal(third)
	}
	post(`{"title":"Other","citekey_mode":"{year}","citekey":"mINe"}`, 409)
	manual := testPaperRequest(t, lib, "PATCH", "/"+p.ID, `{"revision":1,"citekey":"Edited" }`)
	if manual.Code != 200 {
		t.Fatal(manual.Code, manual.Body)
	}
	reused := post(`{"identifier":"inspire:222","citekey_mode":"{title}","citekey":"Different"}`, 200)
	if reused.Citekey != "Edited" || reused.ID != p.ID || reused.Revision != 2 {
		t.Fatalf("unexpected overwrite on reimport: %+v", reused)
	}
	post(`{"title":"Misleading","citekey_mode":"source","citekey":"edited"}`, 409)
	res := testPaperRequest(t, lib, "POST", "", `{"title":"Fallback Test","bibtex":"@misc{x,a=1} @misc{y,b=2}","citekey_mode":"source"}`)
	if res.Code != 201 || !strings.Contains(res.Body.String(), `"citekey_fallback":true`) || !strings.Contains(res.Body.String(), `"citekey":"Fallback"`) {
		t.Fatal(res.Code, res.Body)
	}
	body, err := os.ReadFile(readerFixture(t))
	if err != nil {
		t.Fatal(err)
	}
	local := uploadTestPDF(t, lib, string(body), `{"title":"Original","authors":["Ada Jones"],"year":2025,"citekey_mode":"{year}_{author}"}`)
	if local.Citekey != "2025_Jones" || requests != 2 {
		t.Fatalf("PDF import: %+v, provider requests=%d", local, requests)
	}
	reopened, err := NewPaperLibrary(lib.dir)
	if err != nil {
		t.Fatal(err)
	}
	if stored, _ := reopened.Snapshot(p.ID); stored.Citekey != "Edited" {
		t.Fatal(stored)
	}
}

func TestCitationKeyRespectsWorkspaceAfterRenameRemovalAndReimport(t *testing.T) {
	lib := testPaperLib(t)
	create := func(title string) Paper {
		t.Helper()
		p, created, err := lib.createWithKey(PaperMetadata{Title: title, Year: 2024}, "", "", "{year}", "")
		if err != nil || !created {
			t.Fatal(p, err)
		}
		return p
	}
	preview := func(p Paper, want string) {
		t.Helper()
		r := testPaperRequest(t, lib, "POST", "/"+p.ID+"/citation",
			fmt.Sprintf(`{"revision":%d,"source":"library","citekey_mode":"{year}"}`, p.Revision))
		if r.Code != 200 || decodeResearch[citationPreview](t, r.Body.Bytes()).SuggestedKey != want {
			t.Fatalf("expected %q, got %d %s", want, r.Code, r.Body)
		}
	}
	a := create("First")
	preview(a, "2024")
	a.Citekey = "Edited"
	a, err := lib.update(a.ID, a.Revision, a.PaperMetadata)
	if err != nil {
		t.Fatal(err)
	}
	preview(a, "20242")
	b := create("Second")
	if b.Citekey != "20242" {
		t.Fatal("reused old key", b)
	}
	preview(b, "20242")
	if err := lib.remove(b.ID, b.Revision); err != nil {
		t.Fatal(err)
	}
	lib, err = NewPaperLibrary(lib.dir)
	if err != nil {
		t.Fatal(err)
	}
	reimported := create("Second")
	preview(reimported, "20243")
	if reimported.Citekey != "20243" {
		t.Fatal("reused a key after deletion", reimported)
	}
	bib := testPaperRequest(t, lib, "GET", "/bibliography", "").Body.String()
	for _, want := range []string{"@misc{2024,\n  title = {First}", "@misc{20242,\n  title = {Second}", "@misc{20243,\n  title = {Second}"} {
		if strings.Count(bib, want) != 1 {
			t.Fatalf("missing %q: %s", want, bib)
		}
	}
}

func TestCitationKeyReservesUserBibliographyDuringImportAndRegeneration(t *testing.T) {
	lib := testPaperLib(t)
	other, err := NewPaperLibrary(lib.dir)
	if err != nil {
		t.Fatal(err)
	}
	p, _, err := lib.create(PaperMetadata{Title: "Solar sample"}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	// This other instance has no in-memory knowledge of the first import.
	second, _, err := other.create(PaperMetadata{Title: "solar observations"}, "", "")
	if err != nil || second.Citekey != "solar2" {
		t.Fatal(second, err)
	}
	path := filepath.Join(lib.dir, "refs", libraryBibliographyName)
	user := []byte("% authored by user\n@book{Solar, title={Original}}\n@article{SOlar2,title={Second}}\n@misc{Source,title={User title}}\n")
	if err := os.WriteFile(path, user, 0600); err != nil {
		t.Fatal(err)
	}
	p.Title, p.Citekey = "Source record", ""
	p, err = lib.update(p.ID, p.Revision, p.PaperMetadata)
	if err != nil || p.Citekey != "Source2" {
		t.Fatal(p, err)
	}
	next, _, err := lib.createWithKey(PaperMetadata{Title: "Saved", BibTeX: "@misc{source, title={Saved}}"}, "", "", "source", "")
	if err != nil || next.Citekey != "source3" {
		t.Fatal(next, err)
	}
	if current, err := os.ReadFile(path); err != nil || !strings.HasPrefix(string(current), string(user)) || !strings.Contains(string(current), "@misc{source3,") {
		t.Fatalf("user bibliography overwritten: %q, %v", current, err)
	}
}

func TestCitationLegacyKeySuggestionIsReadOnlyAndInvalidExportsAreAtomic(t *testing.T) {
	lab, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	lib := lab.papers
	p, _, err := lib.create(PaperMetadata{Title: "Sample article", Year: 2024, Citekey: "Old", Authors: []string{"Ada Jones"}}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	q, _, err := lib.create(PaperMetadata{Title: "Separate paper", Citekey: "Jones2024"}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(lib.dir, "records", p.ID+".json")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	record := decodeResearch[map[string]any](t, data)
	delete(record, "citekey")
	data, err = json.Marshal(record)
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
	lab.papers = lib
	preview := testPaperRequest(t, lib, "POST", "/"+p.ID+"/citation", `{"revision":1,"source":"library","citekey_mode":"{author}{year}"}`)
	result := decodeResearch[citationPreview](t, preview.Body.Bytes())
	if result.SuggestedKey != "Jones20242" || !strings.Contains(result.Formats["bibtex"], "{Jones20242,") {
		t.Fatal(preview.Body.String())
	}
	if after, err := os.ReadFile(path); err != nil || string(after) != string(data) {
		t.Fatal("preview changed the original record", err)
	}
	if _, err = lib.SetNotes(p.ID, 1, "New note"); err != nil {
		t.Fatal(err)
	}
	if saved, _ := lib.Snapshot(p.ID); saved.Citekey != "" {
		t.Fatal("unrelated edit silently generated a key", saved.Citekey)
	}
	items := []CitationSelection{{p.ID, 2}, {q.ID, q.Revision}}
	check := func() {
		t.Helper()
		if text, err := lab.SelectedCitations(items, "bibtex"); err != ErrPaperCitekeys || text != "" {
			t.Fatal(text, err)
		}
		if text, err := lab.SelectedCitations(items, "ris"); err != nil || !strings.Contains(text, "Sample article") {
			t.Fatal(text, err)
		}
		res := testPaperRequest(t, lib, "GET", "/bibtex?current=true", "")
		if res.Code != 422 || strings.Contains(res.Body.String(), "@misc") {
			t.Fatal(res.Code, res.Body)
		}
	}
	check()
	saved, _ := lib.Snapshot(p.ID)
	saved.Citekey = "jOnEs2024"
	lib.records[p.ID] = saved
	check()
	saved.Citekey = ""
	lib.records[p.ID] = saved
	res := testPaperRequest(t, lib, "PATCH", "/"+p.ID, `{"revision":2,"citekey":"Jones20242"}`)
	if res.Code != 200 {
		t.Fatal(res.Code, res.Body)
	}
	items[0].Revision = 3
	if output, err := lab.SelectedCitations(items, "bibtex"); err != nil || !strings.Contains(output, "{Jones20242,") {
		t.Fatal(output, err)
	}
}
