package research

import (
	"fmt"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

func (s *PaperLibrary) all() []Paper {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Paper, 0, len(s.records))
	for _, p := range s.records {
		out = append(out, clonePaper(p))
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].UpdatedAt.Equal(out[j].UpdatedAt) {
			return out[i].ID < out[j].ID
		}
		return out[i].UpdatedAt.After(out[j].UpdatedAt)
	})
	return out
}
func filterPapers(items []Paper, project, query, status string) []Paper {
	out := []Paper{}
	q := strings.ToLower(strings.TrimSpace(query))
	for _, p := range items {
		if project != "" && !paperContains(p.ProjectIDs, project) {
			continue
		}
		if status != "" && p.Status != status {
			continue
		}
		if q != "" {
			link := p.ProjectLinks[project]
			text := strings.Join([]string{p.Title, strings.Join(p.Authors, " "), strconv.Itoa(p.Year), p.DOI,
				p.Arxiv, p.InspireID, p.URL, p.Citekey, strings.Join(p.Tags, " "), p.PublicationTitle, p.Abstract,
				link.FolderPath, strings.Join(link.UseFor, " ")}, " ")
			if !strings.Contains(strings.ToLower(text), q) {
				continue
			}
		}
		out = append(out, p)
	}
	if project != "" {
		sort.SliceStable(out, func(i, j int) bool {
			a, b := out[i].ProjectLinks[project], out[j].ProjectLinks[project]
			if a.IsPinned != b.IsPinned {
				return a.IsPinned
			}
			if a.SortOrder == nil {
				return false
			}
			return b.SortOrder == nil || *a.SortOrder < *b.SortOrder
		})
	}
	return out
}
func changePaper(p *Paper) { p.Revision++; p.UpdatedAt = time.Now().UTC() }

var arxivVersion = regexp.MustCompile(`(?i)v[0-9]+$`)

// ArxivWorkID identifies the publication across revisions while its original
// versioned ID remains available to retrieve and cite the exact source.
func ArxivWorkID(id string) string {
	return arxivVersion.ReplaceAllString(strings.ToLower(id), "")
}

func samePaper(a, b Paper) bool {
	aArxiv, bArxiv := arxivPaperIdentity(a.PaperMetadata), arxivPaperIdentity(b.PaperMetadata)
	return a.DOI != "" && strings.EqualFold(a.DOI, b.DOI) ||
		aArxiv != "" && aArxiv == bArxiv ||
		a.InspireID != "" && a.InspireID == b.InspireID ||
		a.FileSHA256 != "" && a.FileSHA256 == b.FileSHA256 ||
		a.URL != "" && a.URL == b.URL
}
func (s *PaperLibrary) create(m PaperMetadata, tempFile, digest string) (Paper, bool, error) {
	return s.createWithKey(m, tempFile, digest, "", "")
}

func (s *PaperLibrary) createWithKey(m PaperMetadata, tempFile, digest, mode, providerKey string) (Paper, bool, error) {
	if err := validatePaperMetadata(&m); err != nil {
		return Paper{}, false, err
	}
	collectionExplicit := m.collectionExplicit || m.CollectionID != ""
	m.collectionExplicit = false
	attachmentArxiv := m.attachmentArxiv
	m.attachmentArxiv = ""
	if tempFile != "" && !compatiblePDFVersion(m.Arxiv, attachmentArxiv) {
		return Paper{}, false, fmt.Errorf("%w：附件的 arXiv 版本不符", errInvalidPaper)
	}
	p := Paper{PaperMetadata: m, ID: paperID(), CreatedAt: time.Now().UTC(), HasPDF: tempFile != "", FileSHA256: digest, Annotations: []PaperAnnotation{}}
	releaseProjects := s.holdProjects()
	defer releaseProjects()
	s.mu.Lock()
	defer s.mu.Unlock()
	other, err := s.findImportLocked(p)
	if err != nil {
		return Paper{}, false, err
	}
	isNew := other.ID == ""
	recovered := false
	if !isNew {
		existing := clonePaper(other)
		if tempFile != "" && !existing.HasPDF &&
			(!compatiblePDFVersion(existing.Arxiv, m.Arxiv) || !compatiblePDFVersion(existing.Arxiv, attachmentArxiv)) {
			return Paper{}, false, fmt.Errorf("%w：已有不同版本的 arXiv 记录，请使用该版本的 PDF", errPaperExists)
		}
		recovered = recoverPaperMetadata(&existing, m)
		addPaperImportAliases(&existing, m)
		for _, id := range m.ProjectIDs {
			if !paperContains(existing.ProjectIDs, id) {
				existing.ProjectIDs = append(existing.ProjectIDs, id)
				if link, ok := m.ProjectLinks[id]; ok {
					if existing.ProjectLinks == nil {
						existing.ProjectLinks = map[string]PaperProjectLink{}
					}
					existing.ProjectLinks[id] = link
				}
			}
		}
		for _, id := range m.CoreProjectIDs {
			if !paperContains(existing.CoreProjectIDs, id) {
				existing.CoreProjectIDs = append(existing.CoreProjectIDs, id)
			}
		}
		p = existing
	}
	if tempFile != "" && !other.HasPDF {
		p.PDFArxiv = attachmentArxiv
	}
	if !isNew && p.HasPDF && digest != "" && p.FileSHA256 != digest {
		return Paper{}, false, fmt.Errorf("%w：同一文献已有不同 PDF", errPaperExists)
	}
	if !isNew && (p.HasPDF || tempFile == "") {
		old := s.records[p.ID]
		if !recovered && len(old.ProjectIDs) == len(p.ProjectIDs) && len(old.CoreProjectIDs) == len(p.CoreProjectIDs) &&
			old.DOI == p.DOI && old.Arxiv == p.Arxiv && old.InspireID == p.InspireID && old.PDFURL == p.PDFURL {
			return clonePaper(old), false, nil
		}
	}
	if err := validatePaperMetadataUpdate(&p.PaperMetadata, &other.PaperMetadata); err != nil {
		return Paper{}, false, err
	}
	if err := s.validateProjects(p.ProjectIDs, other.ProjectIDs); err != nil {
		return Paper{}, false, err
	}
	stem := ""
	if isNew && p.Citekey == "" {
		stem = paperKeyStem(p, mode, providerKey)
	}
	for _, other := range s.records {
		if other.ID != p.ID && (samePaper(p, other) || (p.Citekey != "" && strings.EqualFold(other.Citekey, p.Citekey))) {
			return Paper{}, false, errPaperExists
		}
	}
	changePaper(&p)
	if err := s.saveImportLocked(&p, tempFile, digest, collectionExplicit, stem); err != nil {
		return Paper{}, false, err
	}
	return clonePaper(p), isNew, nil
}
func (s *PaperLibrary) update(id string, revision int, meta PaperMetadata) (Paper, error) {
	releaseProjects := s.holdProjects()
	defer releaseProjects()
	current, exists := s.Snapshot(id)
	if !exists {
		return Paper{}, os.ErrNotExist
	}
	if current.Revision != revision {
		return Paper{}, errPaperConflict
	}
	// A project may have been archived since this paper was linked to it.
	// Its retained membership should not block unrelated paper edits.
	for id := range meta.ProjectLinks {
		if paperContains(current.ProjectIDs, id) && !paperContains(meta.ProjectIDs, id) && !paperContains(meta.CoreProjectIDs, id) {
			delete(meta.ProjectLinks, id)
		}
	}
	if err := validatePaperMetadataUpdate(&meta, &current.PaperMetadata); err != nil {
		return Paper{}, err
	}
	if err := s.validateProjects(meta.ProjectIDs, current.ProjectIDs); err != nil {
		return Paper{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.records[id]
	if !ok {
		return Paper{}, os.ErrNotExist
	}
	if revision != p.Revision {
		return Paper{}, errPaperConflict
	}
	p.PaperMetadata = meta
	unlock, err := s.lockRecords()
	if err != nil {
		return Paper{}, err
	}
	defer unlock()
	if p.Citekey == "" && current.Citekey != "" {
		p.Citekey = current.Citekey
		p.Citekey, err = s.suggestKeyLocked(p, "", "")
		if err != nil {
			return Paper{}, err
		}
	}
	for otherID, other := range s.records {
		if otherID != id && (samePaper(p, other) || (p.Citekey != "" && strings.EqualFold(p.Citekey, other.Citekey))) {
			return Paper{}, errPaperExists
		}
	}
	changePaper(&p)
	err = s.saveWithRecordLock(p)
	return clonePaper(p), err
}
func (s *PaperLibrary) SetNotes(id string, revision int, notes string) (Paper, error) {
	p, ok := s.Snapshot(id)
	if !ok {
		return Paper{}, os.ErrNotExist
	}
	p.Notes = notes
	return s.update(id, revision, p.PaperMetadata)
}
