package research

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"reflect"
	"strconv"
	"strings"
	"time"
)

// The library keeps pending reviews in memory only. A stale revision or
// restart requires another lookup.
type paperSourcePreview struct {
	Source           string         `json:"source"`
	Identifier       string         `json:"source_update"`
	Token            string         `json:"source_preview"`
	Fields           map[string]any `json:"fields"`
	Required         []string       `json:"required,omitempty"`
	PublicationGroup []string       `json:"publication_group,omitempty"`
	paperID          string
	revision         int
	expires          time.Time
}

func (s *PaperLibrary) previewSourceHTTP(w http.ResponseWriter, r *http.Request) {
	p, ok := s.Snapshot(r.URL.Query().Get("paper"))
	if !ok {
		paperError(w, os.ErrNotExist)
		return
	}
	revision, err := strconv.Atoi(r.URL.Query().Get("revision"))
	if err != nil || revision != p.Revision {
		paperError(w, errPaperConflict)
		return
	}
	var request struct {
		Identifier string `json:"identifier"`
	}
	if err := paperDecode(http.MaxBytesReader(w, r.Body, 8<<10), &request); err != nil {
		paperError(w, err)
		return
	}
	// Do not merge caller-supplied titles, links or offline placeholders into
	// the preview. The provider must verify an identifier on this paper.
	in := paperImport{Identifier: request.Identifier, requireIdentity: true}
	if in.prepare() != nil ||
		!((in.Arxiv != "" && ArxivWorkID(in.Arxiv) == arxivPaperIdentity(p.PaperMetadata)) ||
			(in.DOI != "" && in.DOI == p.DOI) || (in.InspireID != "" && in.InspireID == p.InspireID)) {
		paperError(w, errPaperIdentifier)
		return
	}
	warning, err := enrichPaper(r.Context(), &in)
	if err != nil || warning != "" || in.MetadataSource == "" {
		paperReply(w, http.StatusBadGateway, map[string]string{"error": "无法核实来源的文献记录，请稍后重试"})
		return
	}
	if err := validatePaperMetadata(&in.PaperMetadata); err != nil {
		paperError(w, err)
		return
	}
	review, err := s.prepareSourcePreview(p, request.Identifier, in.PaperMetadata)
	if err != nil {
		paperError(w, err)
		return
	}
	paperReply(w, http.StatusOK, review)
}

func (s *PaperLibrary) prepareSourcePreview(p Paper, identifier string, candidate PaperMetadata) (paperSourcePreview, error) {
	var empty paperSourcePreview
	if candidate.MetadataSource == "" || candidate.Title == "" {
		return empty, errInvalidPaper
	}
	// A catalogue may return an unversioned alias for an already-pinned PDF.
	// Keep the precise identifier and URL instead of stripping that version.
	if candidate.MetadataSource != "arXiv" && p.Arxiv != "" && candidate.Arxiv == ArxivWorkID(p.Arxiv) {
		if normalizeArxiv(candidate.PDFURL) == candidate.Arxiv {
			candidate.PDFURL = ""
		}
		candidate.Arxiv = ""
	}
	if candidate.MetadataSource == "arXiv" && (p.PublishedDate != "" || p.PublicationTitle != "") {
		candidate.Year, candidate.ItemType = 0, ""
	}
	review := paperSourcePreview{
		Source: candidate.MetadataSource, Identifier: identifier, Token: paperID(),
		Fields: make(map[string]any), paperID: p.ID, revision: p.Revision,
		expires: time.Now().Add(10 * time.Minute),
	}
	values := func(m PaperMetadata) map[string]any {
		raw, _ := json.Marshal(m)
		var fields map[string]any
		_ = json.Unmarshal(raw, &fields)
		return fields
	}
	current, incoming := values(p.PaperMetadata), values(candidate)
	for _, key := range []string{"title", "authors", "year", "doi", "arxiv", "url", "abstract", "references", "inspire_id", "pdf_url",
		"publication_title", "publisher", "volume", "issue", "pages", "item_type", "categories", "published_date", "source_updated_date"} {
		value := incoming[key]
		if value == nil || value == "" || value == float64(0) || reflect.DeepEqual(current[key], value) {
			continue
		}
		if list, ok := value.([]any); ok && len(list) == 0 {
			continue
		}
		review.Fields[key] = value
	}
	// Publication details must not silently turn a preprint into a journal
	// article that still cites the submission year or preprint type.
	if candidate.PublishedDate != "" {
		if candidate.ItemType == "" {
			switch strings.ToLower(p.ItemType) {
			case "preprint", "posted-content", "pending-publication", "unpublished", "working-paper":
				review.Fields["item_type"] = ""
			}
		}
		if (p.Year > 0 && review.Fields["year"] != nil) || (p.ItemType != "" && review.Fields["item_type"] != nil) ||
			(p.PublishedDate != "" && review.Fields["published_date"] != nil) {
			for _, key := range []string{"published_date", "year", "item_type", "publication_title", "publisher", "volume", "issue", "pages"} {
				if _, exists := review.Fields[key]; exists {
					review.PublicationGroup = append(review.PublicationGroup, key)
				}
			}
		}
	}
	if _, changed := review.Fields["arxiv"]; changed && candidate.MetadataSource == "arXiv" {
		if p.SourceUpdatedDate != "" && candidate.SourceUpdatedDate == "" {
			review.Fields["source_updated_date"] = ""
		}
		review.Required = append(review.Required, "arxiv")
		if conflictingArxivRevisions(arxivDOIAlias(p.DOI), candidate.Arxiv) {
			// An unversioned DOI identifies the work across versions. An exact
			// alias identifies only the old revision, so show its removal.
			review.Fields["doi"] = candidate.DOI
			review.Required = append(review.Required, "doi")
		}
		for _, key := range []string{"source_updated_date", "url", "pdf_url"} {
			if _, exists := review.Fields[key]; !exists {
				continue
			}
			prior, _ := current[key].(string)
			if key == "source_updated_date" || prior == "" || arxivPattern.MatchString(normalizeArxiv(prior)) || arxivDOIAlias(prior) != "" {
				review.Required = append(review.Required, key)
			}
		}
	}
	proposed := clonePaper(p).PaperMetadata
	data, _ := json.Marshal(review.Fields)
	if err := json.Unmarshal(data, &proposed); err != nil || !matchesPaperSource(identifier, p.PaperMetadata, proposed) {
		return empty, fmt.Errorf("%w：来源与文献版本不符", errInvalidPaper)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if current, ok := s.records[p.ID]; !ok || current.Revision != p.Revision {
		return empty, errPaperConflict
	}
	if s.sourcePreviews == nil {
		s.sourcePreviews = make(map[string]paperSourcePreview)
	}
	var oldest string
	for token, item := range s.sourcePreviews {
		if time.Now().After(item.expires) {
			delete(s.sourcePreviews, token)
		} else if oldest == "" || item.expires.Before(s.sourcePreviews[oldest].expires) {
			oldest = token
		}
	}
	if len(s.sourcePreviews) >= 16 {
		delete(s.sourcePreviews, oldest)
	}
	s.sourcePreviews[review.Token] = review
	return review, nil
}

func (s *PaperLibrary) verifySourcePreview(w http.ResponseWriter, p Paper, identifier, token string, fields map[string]json.RawMessage) bool {
	s.mu.RLock()
	review, ok := s.sourcePreviews[token]
	s.mu.RUnlock()
	if !ok || time.Now().After(review.expires) {
		paperReply(w, http.StatusConflict, map[string]string{"code": "source_preview_expired", "error": "来源预览已过期，请重新查询"})
		return false
	}
	valid := identifier == review.Identifier && p.ID == review.paperID && p.Revision == review.revision && len(fields) > 0
	for _, key := range review.Required {
		valid = valid && fields[key] != nil
	}
	for _, key := range review.PublicationGroup {
		valid = valid && (fields[key] != nil) == (fields[review.PublicationGroup[0]] != nil)
	}
	for key, raw := range fields {
		var value any
		original, included := review.Fields[key]
		valid = valid && included && json.Unmarshal(raw, &value) == nil && reflect.DeepEqual(original, value)
	}
	if !valid {
		paperError(w, fmt.Errorf("%w：请按预览内容选择来源更新", errInvalidPaper))
	}
	return valid
}
