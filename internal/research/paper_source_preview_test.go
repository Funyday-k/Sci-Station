package research

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestPaperSourceReviewRequiresLiveMatchingPreview(t *testing.T) {
	lib := testPaperLib(t)
	p, _, err := lib.create(PaperMetadata{Title: "Edited", DOI: "10.1000/fixture", Notes: "Local notes"}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	online := false
	providerFixture(t, func(req *http.Request) (*http.Response, error) {
		if req.URL.Host != "api.crossref.org" || req.URL.Path != "/works/10.1000/fixture" {
			t.Fatalf("unexpected lookup %v", req.URL)
		}
		if !online {
			return nil, errors.New("offline")
		}
		return providerResponse(req, `{"message":{"DOI":"10.1000/fixture","title":["Reviewed <title>"],"issued":{"date-parts":[[2025,3]]}}}`)
	})
	path := "/preview?paper=" + p.ID + "&revision=1"
	const input = `{"identifier":"doi:10.1000/fixture","skip_metadata_lookup":true,"title":"Injected","notes":"private"}`
	if res := testPaperRequest(t, lib, "POST", path, input); res.Code != 502 || len(lib.sourcePreviews) != 0 {
		t.Fatal("offline preview authorized an update", res.Body)
	}
	if res := testPaperRequest(t, lib, "POST", path, `{"identifier":"doi:10.1000/other"}`); res.Code != 400 {
		t.Fatal("queried an unrelated paper", res.Body)
	}
	online = true
	res := testPaperRequest(t, lib, "POST", path, input)
	review := decodeResearch[paperSourcePreview](t, res.Body.Bytes())
	if res.Code != 200 || review.Token == "" || review.Fields["title"] != "Reviewed <title>" ||
		review.Fields["published_date"] != "2025-03" || review.Fields["notes"] != nil {
		t.Fatal("incorrect source preview", res.Body)
	}
	for _, change := range []string{
		`"source_update":"doi:10.1000/fixture","title":"Injected"`,
		`"source_update":"doi:10.1000/fixture","abstract":"unseen"`,
		`"source_update":"doi:10.1000/fixture","tags":["not provider data"]`,
		`"source_update":"10.1000/fixture","title":"Reviewed <title>"`,
		`"title":"Reviewed <title>"`,
	} {
		res = testPaperRequest(t, lib, "PATCH", "/"+p.ID, `{"revision":1,"source_preview":"`+review.Token+`",`+change+"}")
		if res.Code != 400 {
			t.Fatal("unreviewed field accepted", change, res.Code, res.Body)
		}
	}
	payload := `{"revision":1,"source_preview":"` + review.Token + `","source_update":"doi:10.1000/fixture","published_date":"2025-03"}`
	// Expiry never invalidates a manual correction or writes an old preview.
	stale := lib.sourcePreviews[review.Token]
	stale.expires = time.Now().Add(-time.Minute)
	lib.sourcePreviews[review.Token] = stale
	res = testPaperRequest(t, lib, "PATCH", "/"+p.ID, payload)
	if res.Code != 409 || !strings.Contains(res.Body.String(), "source_preview_expired") {
		t.Fatal("expired receipt accepted", res.Code, res.Body)
	}
	next := decodeResearch[paperSourcePreview](t, testPaperRequest(t, lib, "POST", path, input).Body.Bytes())
	res = testPaperRequest(t, lib, "PATCH", "/"+p.ID, strings.Replace(payload, review.Token, next.Token, 1))
	got := decodeResearch[Paper](t, res.Body.Bytes())
	if res.Code != 200 || got.Title != p.Title || got.Notes != p.Notes || got.PublishedDate != "2025-03" || got.Year != 2025 {
		t.Fatal("could not apply only the reviewed date", res.Body)
	}
	res = testPaperRequest(t, lib, "PATCH", "/"+p.ID, `{"revision":2,"title":"Manual correction","doi":"10.1000/revised"}`)
	if res.Code != 200 {
		t.Fatal("manual correction blocked", res.Body)
	}
}

func TestPaperSourceVersionUpgradeKeepsExactPDFAndWiki(t *testing.T) {
	dir := t.TempDir()
	s := newResearch(t, dir)
	project := createResearchProject(t, s, "Source review fixture")
	pdf, err := os.ReadFile(readerFixture(t))
	if err != nil {
		t.Fatal(err)
	}
	providerFixture(t, func(req *http.Request) (*http.Response, error) {
		switch req.URL.Host {
		case "arxiv.org":
			if req.URL.Path != "/pdf/2401.10001v1" {
				t.Fatalf("unreviewed PDF download %s", req.URL)
			}
			return providerResponse(req, string(pdf))
		case "export.arxiv.org":
			return providerResponse(req, `<feed><entry><id>https://arxiv.org/abs/2401.10001v3</id>
				<updated>2025-10-15T05:15:03Z</updated><title>Later work</title></entry></feed>`)
		}
		t.Fatal(req.URL)
		return nil, nil
	})
	lib := s.papers
	p := decodeResearch[Paper](t, testPaperRequest(t, lib, "POST", "", `{"title":"My title","arxiv":"2401.10001v1","skip_metadata_lookup":true,"fetch_pdf":true}`).Body.Bytes())
	if p.PDFArxiv != p.Arxiv || !p.HasPDF || p.FileSHA256 == "" {
		t.Fatalf("missing exact PDF version %+v", p)
	}
	path := "/preview?paper=" + p.ID + "&revision=1"
	res := testPaperRequest(t, lib, "POST", path, `{"identifier":"arxiv:2401.10001"}`)
	review := decodeResearch[paperSourcePreview](t, res.Body.Bytes())
	if res.Code != 200 || len(review.Required) != 4 {
		t.Fatal("missing linked version fields", res.Code, res.Body)
	}
	patch := map[string]any{"revision": 1, "source_preview": review.Token, "source_update": review.Identifier, "title": "Later work"}
	raw, _ := json.Marshal(patch)
	if res := testPaperRequest(t, lib, "PATCH", "/"+p.ID, string(raw)); res.Code != 400 {
		t.Fatal("accepted detached revision", res.Body)
	}
	delete(patch, "title")
	for _, key := range review.Required {
		patch[key] = review.Fields[key]
	}
	raw, _ = json.Marshal(patch)
	res = testPaperRequest(t, lib, "PATCH", "/"+p.ID, string(raw))
	if res.Code != 200 {
		t.Fatal("version patch failed", res.Body)
	}
	s = newResearch(t, dir)
	saved, _ := s.papers.Snapshot(p.ID)
	if saved.Arxiv != "2401.10001v3" || saved.PDFArxiv != p.Arxiv || saved.FileSHA256 != p.FileSHA256 ||
		saved.Title != p.Title || !bytes.Equal(pdf, testPaperRequest(t, s.papers, "GET", "/"+p.ID+"/pdf", "").Body.Bytes()) {
		t.Fatalf("reopened source was mislabeled %+v", saved)
	}
	note := decodeResearch[Note](t, callResearch(t, s, "POST", "/projects/"+project.ID+"/notes/paper-template",
		map[string]any{"paperId": saved.ID, "revision": saved.Revision}, 201))
	meta, err := readWikiFrontmatter(note.Body)
	if err != nil || meta["arxiv"] != saved.Arxiv || meta["source_arxiv"] != p.Arxiv || meta["source_hash"] != saved.FileSHA256 {
		t.Fatalf("incorrect Wiki source %+v %v", meta, err)
	}
}

func TestPaperSourcePinnedVersionRejectsUnversionedPDF(t *testing.T) {
	lib := testPaperLib(t)
	p, _, err := lib.create(PaperMetadata{Title: "Pinned", Arxiv: "2401.00123v2"}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	providerFixture(t, func(req *http.Request) (*http.Response, error) {
		t.Fatalf("unexpected PDF fetch %s", req.URL)
		return nil, nil
	})
	for _, url := range []string{"https://arxiv.org/pdf/2401.00123", "https://www.arxiv.org/pdf/2401.00123.pdf?cache=1",
		"https://export.arxiv.org/pdf/2401.00123/", "https://arxiv.org./pdf/2401.00123.pdf",
		"https://arxiv.org/pdf/2401.00123v1", "https://arxiv.org/pdf/2401.00124v2"} {
		if res := testPaperRequest(t, lib, "POST", "/"+p.ID+"/pdf", `{"url":"`+url+`"}`); res.Code != 400 {
			t.Fatal(url, res.Code, res.Body)
		}
		if res := testPaperRequest(t, lib, "PATCH", "/"+p.ID, `{"revision":1,"pdf_url":"`+url+`"}`); res.Code != 400 {
			t.Fatal(url, res.Code, res.Body)
		}
	}
}

func TestPaperSourcePublicationDetailsStayTogether(t *testing.T) {
	lib := testPaperLib(t)
	providerFixture(t, func(req *http.Request) (*http.Response, error) {
		if req.URL.Host != "api.crossref.org" {
			t.Fatalf("unexpected request %s", req.URL)
		}
		return providerResponse(req, `{"message":{"DOI":"10.1000/example","type":"journal-article",
			"title":["Published later"],"published-online":{"date-parts":[[2024,5]]},"container-title":["Journal"],"volume":"8"}}`)
	})
	res := testPaperRequest(t, lib, "POST", "", `{"title":"Published later",
		"arxiv":"2101.10001v2","year":2021,"item_type":"preprint","doi":"10.1000/example","skip_metadata_lookup":true}`)
	if res.Code != http.StatusCreated {
		t.Fatalf("save discovery preprint: %d %s", res.Code, res.Body)
	}
	p := decodeResearch[Paper](t, res.Body.Bytes())
	res = testPaperRequest(t, lib, "POST", "", `{"identifier":"doi:10.1000/example"}`)
	retried := decodeResearch[Paper](t, res.Body.Bytes())
	if res.Code != http.StatusOK || !reflect.DeepEqual(retried, p) {
		t.Fatalf("duplicate import changed the preprint: %d %+v", res.Code, retried)
	}
	res = testPaperRequest(t, lib, "POST", "/preview?paper="+p.ID+"&revision=1", `{"identifier":"doi:10.1000/example"}`)
	review := decodeResearch[paperSourcePreview](t, res.Body.Bytes())
	if res.Code != 200 || len(review.PublicationGroup) != 5 {
		t.Fatalf("missing publication group %d %s", res.Code, res.Body)
	}
	payload := map[string]any{"revision": 1, "source_update": review.Identifier, "source_preview": review.Token,
		"published_date": "2024-05", "publication_title": "Journal", "volume": "8"}
	raw, _ := json.Marshal(payload)
	if res = testPaperRequest(t, lib, "PATCH", "/"+p.ID, string(raw)); res.Code != 400 {
		t.Fatal("mixed submission and publication details", res.Code, res.Body)
	}
	payload["year"], payload["item_type"] = 2024, "journal-article"
	raw, _ = json.Marshal(payload)
	res = testPaperRequest(t, lib, "PATCH", "/"+p.ID, string(raw))
	updated := decodeResearch[Paper](t, res.Body.Bytes())
	if res.Code != 200 || updated.ItemType != "journal-article" || updated.Year != 2024 ||
		updated.PublishedDate != "2024-05" || !strings.Contains(paperBibtex(updated), "year = {2024}") {
		t.Fatalf("wrong publication citation %+v", updated)
	}
}

func TestPaperSourceVersionClearsSupersededDateAndDOIAlias(t *testing.T) {
	const id = "2401.10001"
	for _, suffix := range []string{"v1", ""} {
		lib := testPaperLib(t)
		p, _, err := lib.create(PaperMetadata{Title: "Retained", Arxiv: id + "v1", SourceUpdatedDate: "2024-01-01",
			DOI: "10.48550/arXiv." + id + suffix}, "", "")
		if err != nil {
			t.Fatal(err)
		}
		review, err := lib.prepareSourcePreview(p, "arxiv:"+id, PaperMetadata{Title: "New title", Arxiv: id + "v3", MetadataSource: "arXiv"})
		if err != nil || review.Fields["source_updated_date"] != "" || !paperContains(review.Required, "source_updated_date") {
			t.Fatalf("missing required date removal %+v, %v", review, err)
		}
		if _, removing := review.Fields["doi"]; removing != (suffix != "") {
			t.Fatalf("unexpected DOI alias handling %+v", review)
		}
		payload := map[string]any{"revision": 1, "source_update": review.Identifier, "source_preview": review.Token, "arxiv": id + "v3"}
		wantDOI := p.DOI
		if suffix != "" {
			payload["doi"] = ""
			wantDOI = ""
		}
		raw, _ := json.Marshal(payload)
		if res := testPaperRequest(t, lib, "PATCH", "/"+p.ID, string(raw)); res.Code != 400 {
			t.Fatal("accepted stale date", res.Body)
		}
		payload["source_updated_date"] = ""
		raw, _ = json.Marshal(payload)
		res := testPaperRequest(t, lib, "PATCH", "/"+p.ID, string(raw))
		saved := decodeResearch[Paper](t, res.Body.Bytes())
		if res.Code != 200 || saved.Arxiv != id+"v3" || saved.Title != p.Title || saved.SourceUpdatedDate != "" || saved.DOI != wantDOI {
			t.Fatalf("incorrect version update %d %s", res.Code, res.Body)
		}
	}
}
