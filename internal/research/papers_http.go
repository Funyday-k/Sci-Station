package research

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"scistation.local/desktop/internal/workspace"
)

func paperReply(w http.ResponseWriter, status int, obj any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(obj)
}
func paperError(w http.ResponseWriter, err error) {
	code := http.StatusInternalServerError
	msg := "无法完成文献操作"
	switch {
	case errors.Is(err, errPDFReaderUnavailable):
		code = 503
		msg = err.Error()
	case errors.Is(err, errRemotePDF):
		code = 502
		msg = err.Error()
	case errors.Is(err, errUnreadablePaperOrganization):
		code = http.StatusUnprocessableEntity
		msg = err.Error()
	case errors.Is(err, errUnreadableBibliography):
		code = http.StatusUnprocessableEntity
		msg = errUnreadableBibliography.Error()
	case errors.Is(err, errInvalidPaper):
		code = 400
		msg = err.Error()
	case errors.Is(err, os.ErrNotExist):
		code = 404
		msg = "未找到文献或文件"
	case errors.Is(err, errPaperConflict) || errors.Is(err, errPaperExists) || errors.Is(err, errPaperOrganizationConflict) ||
		errors.Is(err, errBibliographyConflict):
		code = 409
		msg = err.Error()
	}
	response := map[string]string{"error": msg}
	switch {
	case errors.Is(err, errPaperIdentifier):
		response["code"] = "invalid_paper_identifier"
	case errors.Is(err, errInvalidPaperPDF):
		response["code"] = "invalid_paper_pdf"
	}
	paperReply(w, code, response)
}
func paperDecode(r io.Reader, into any) error {
	d := json.NewDecoder(r)
	if err := d.Decode(into); err != nil {
		return fmt.Errorf("%w：请求格式错误", errInvalidPaper)
	}
	var trailing any
	if d.Decode(&trailing) != io.EOF {
		return errInvalidPaper
	}
	return nil
}
func paperMethod(w http.ResponseWriter, allow string) {
	w.Header().Set("Allow", allow)
	paperReply(w, 405, map[string]string{"error": "请求方法不适用"})
}
func (s *PaperLibrary) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	base := "/api/research/papers"
	if r.URL.Path != base && !strings.HasPrefix(r.URL.Path, base+"/") {
		http.NotFound(w, r)
		return
	}
	path := strings.Trim(strings.TrimPrefix(r.URL.Path, base), "/")
	if path == "" {
		switch r.Method {
		case "GET":
			papers, err := s.libraryPapers(r.URL.Query())
			if err != nil {
				paperError(w, err)
				return
			}
			paperReply(w, 200, papers)
		case "POST":
			s.importHTTP(w, r, false)
		default:
			paperMethod(w, "GET, POST")
		}
		return
	}
	chunks := strings.Split(path, "/")
	if len(chunks) == 1 {
		switch chunks[0] {
		case "preview":
			if r.Method != "POST" {
				paperMethod(w, "POST")
				return
			}
			s.importHTTP(w, r, true)
			return
		case "organization":
			s.organizationHTTP(w, r)
			return
		case "bibliography":
			s.workspaceBibliographyHTTP(w, r)
			return
		case "bibtex":
			if r.Method != "GET" {
				paperMethod(w, "GET")
				return
			}
			papers, err := s.libraryPapers(r.URL.Query())
			if err != nil {
				paperError(w, err)
				return
			}
			sendBibtex(w, papers)
			return
		case "graph":
			if r.Method != "GET" {
				paperMethod(w, "GET")
				return
			}
			paperReply(w, 200, paperGraph(filterPapers(s.all(), r.URL.Query().Get("project"), "", "")))
			return
		case "recommendations":
			if r.Method != "GET" {
				paperMethod(w, "GET")
				return
			}
			s.recommendHTTP(w, r)
			return
		}
	}
	id := chunks[0]
	p, ok := s.Snapshot(id)
	if !ok {
		paperError(w, os.ErrNotExist)
		return
	}
	if len(chunks) == 1 {
		switch r.Method {
		case "GET":
			paperReply(w, 200, p)
		case "PUT", "PATCH":
			var fields map[string]json.RawMessage
			if err := paperDecode(http.MaxBytesReader(w, r.Body, 4<<20), &fields); err != nil {
				paperError(w, err)
				return
			}
			var rev int
			if json.Unmarshal(fields["revision"], &rev) != nil || rev < 1 {
				paperError(w, fmt.Errorf("%w：缺少论文版本", errInvalidPaper))
				return
			}
			delete(fields, "revision")
			if updates, present := fields["project_links"]; present {
				if err := applyPaperLinkPatch(&p.PaperMetadata, updates); err != nil {
					paperError(w, err)
					return
				}
				delete(fields, "project_links")
			}
			for key := range fields {
				switch key {
				case "title", "authors", "year", "doi", "arxiv", "url", "abstract", "tags", "project_ids", "core_project_ids", "citekey", "status", "notes", "references", "priority", "rating":
				case "collection_id", "publication_title", "publisher", "volume", "issue", "pages", "item_type", "categories", "bibtex":
				default:
					paperError(w, fmt.Errorf("%w：不支持字段 %s", errInvalidPaper, key))
					return
				}
			}
			fieldsJSON, _ := json.Marshal(fields)
			if err := json.Unmarshal(fieldsJSON, &p.PaperMetadata); err != nil {
				paperError(w, errInvalidPaper)
				return
			}
			updated, err := s.update(id, rev, p.PaperMetadata)
			if err != nil {
				paperError(w, err)
				return
			}
			paperReply(w, 200, updated)
		case "DELETE":
			releaseProjects := s.holdProjects()
			defer releaseProjects()
			rev, _ := strconv.Atoi(r.URL.Query().Get("revision"))
			if err := s.remove(id, rev); err != nil {
				paperError(w, err)
				return
			}
			w.WriteHeader(204)
		default:
			paperMethod(w, "GET, PUT, PATCH, DELETE")
		}
		return
	}
	switch chunks[1] {
	case "citation":
		if len(chunks) == 2 {
			citationHTTP(w, r, p)
			return
		}
	case "verify-evidence":
		if len(chunks) == 2 {
			s.verifyPDFEvidenceHTTP(w, r, p)
			return
		}
	case "reading-position":
		if len(chunks) == 2 {
			s.updatePDFReadingPositionHTTP(w, r, p.ID)
			return
		}
	case "pages":
		readerPages(w, r, s, id, chunks[2:])
		return
	case "annotations":
		if len(chunks) > 3 {
			http.NotFound(w, r)
			return
		}
		s.annotationsHTTP(w, r, p, chunks[2:])
		return
	case "bibtex":
		if len(chunks) == 2 {
			if r.Method != "GET" {
				paperMethod(w, "GET")
				return
			}
			sendBibtex(w, []Paper{p})
			return
		}
	case "pdf":
		if len(chunks) == 2 {
			s.paperPDF(w, r, p)
			return
		}
	case "body":
		if len(chunks) == 2 {
			s.bodyHTTP(w, r, p)
			return
		}
		if len(chunks) == 3 && chunks[2] == "preview" {
			s.bodyPreviewHTTP(w, r, p)
			return
		}
		if len(chunks) == 5 && chunks[2] == "figures" {
			s.paperAssetHTTP(w, r, p, chunks[3], chunks[4])
			return
		}
	case "markdown":
		if len(chunks) == 2 {
			s.downloadMarkdown(w, r, p)
			return
		}

	}
	http.NotFound(w, r)
}

// Updates name only the projects and fields the caller edited. Archived or
// hidden links stay intact when a different project's reading choices change.
func applyPaperLinkPatch(metadata *PaperMetadata, raw json.RawMessage) error {
	var patch map[string]json.RawMessage
	if json.Unmarshal(raw, &patch) != nil || patch == nil || len(patch) > 512 {
		return errInvalidPaper
	}
	if metadata.ProjectLinks == nil {
		metadata.ProjectLinks = map[string]PaperProjectLink{}
	}
	for project, values := range patch {
		var fields map[string]json.RawMessage
		if json.Unmarshal(values, &fields) != nil || fields == nil {
			return errInvalidPaper
		}
		for key := range fields {
			switch key {
			case "is_pinned", "sort_order", "folder_path", "use_for":
			default:
				return fmt.Errorf("%w：不支持的项目文献字段 %s", errInvalidPaper, key)
			}
		}
		link := metadata.ProjectLinks[project]
		if err := json.Unmarshal(values, &link); err != nil {
			return errInvalidPaper
		}
		metadata.ProjectLinks[project] = link
	}
	return nil
}

func (s *PaperLibrary) remove(id string, revision int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.records[id]
	if !ok {
		return os.ErrNotExist
	}
	if revision < 1 || revision != p.Revision {
		return errPaperConflict
	}
	unlock, err := s.lockRecords()
	if err != nil {
		return err
	}
	defer unlock()
	if _, err = s.currentRecord(id); err != nil {
		return err
	}
	if err := workspace.ManagedRemove(filepath.Join(s.dir, "records", id+".json")); err != nil {
		return err
	}
	delete(s.records, id)
	if p.Markdown != nil && validID(p.Markdown.BlobID) {
		if err := s.removeBodyBlob(id, p.Markdown); err != nil {
			return err
		}
	}
	if p.HasPDF {
		if err := workspace.ManagedRemove(filepath.Join(s.dir, "pdf", id+".pdf")); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}
func (s *PaperLibrary) recommendHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("source") == "arxiv" {
		q := strings.TrimSpace(r.URL.Query().Get("q"))
		if q == "" || len(q) > 512 {
			paperError(w, fmt.Errorf("%w：请输入检索词", errInvalidPaper))
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
		defer cancel()
		items, err := arxivPaperSearch(ctx, url.Values{"search_query": {"all:" + q}, "start": {"0"}, "max_results": {"20"}, "sortBy": {"relevance"}})
		if err != nil {
			paperReply(w, 502, map[string]string{"error": "arXiv 搜索暂时不可用"})
			return
		}
		paperReply(w, 200, items)
		return
	}
	project := r.URL.Query().Get("project")
	paperReply(w, 200, rankPapers(filterPapers(s.all(), project, "", ""), project))
}
