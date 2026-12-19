package research

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

func paperListClean(values []string, maxCount, maxLen int) ([]string, error) {
	return cleanPaperItems(values, maxCount, maxLen, false)
}

func cleanPaperItems(values []string, maxCount, maxLen int, allowRepeats bool) ([]string, error) {
	result := []string{}
	seen := map[string]bool{}
	if len(values) > maxCount {
		return nil, errInvalidPaper
	}
	for _, value := range values {
		v := strings.TrimSpace(value)
		if utf8.RuneCountInString(v) > maxLen {
			return nil, errInvalidPaper
		}
		if v != "" && (allowRepeats || !seen[v]) {
			seen[v] = true
			result = append(result, v)
		}
	}
	return result, nil
}
func paperContains(values []string, key string) bool {
	for _, v := range values {
		if v == key {
			return true
		}
	}
	return false
}
func validatePaperLinks(m *PaperMetadata) error {
	for id, link := range m.ProjectLinks {
		if !paperContains(m.ProjectIDs, id) || utf8.RuneCountInString(link.FolderPath) > 512 {
			return fmt.Errorf("%w：项目文献设置无效", errInvalidPaper)
		}
		if link.SortOrder != nil && (*link.SortOrder < -9007199254740991 || *link.SortOrder > 9007199254740991) {
			return fmt.Errorf("%w：项目顺序超出范围", errInvalidPaper)
		}
		purposes, err := paperListClean(link.UseFor, 128, 256)
		if err != nil {
			return err
		}
		link.UseFor = purposes
		link.FolderPath = strings.TrimSpace(link.FolderPath)
		m.ProjectLinks[id] = link
	}
	return nil
}
func validatePaperMetadata(m *PaperMetadata) error {
	return validatePaperMetadataUpdate(m, nil)
}

func validatePaperMetadataUpdate(m, previous *PaperMetadata) error {
	if err := normalizeBibliography(m); err != nil {
		return err
	}
	m.Title = strings.TrimSpace(m.Title)
	m.DOI = normalizeDOI(m.DOI)
	m.Arxiv = normalizeArxiv(m.Arxiv)
	m.InspireID = normalizeInspire(m.InspireID)
	m.PDFURL = strings.TrimSpace(m.PDFURL)
	if alias := arxivDOIAlias(m.DOI); alias != "" && m.Arxiv != "" {
		if ArxivWorkID(alias) != ArxivWorkID(m.Arxiv) {
			return fmt.Errorf("%w：arXiv 与 DOI 指向不同论文", errInvalidPaper)
		}
		// An unchanged legacy pair must not prevent edits to other fields.
		if conflictingArxivRevisions(alias, m.Arxiv) &&
			(previous == nil || m.DOI != normalizeDOI(previous.DOI) || m.Arxiv != normalizeArxiv(previous.Arxiv)) {
			return errArxivDOIRevision
		}
	}
	if !validPaperDate(m.PublishedDate) || !validPaperDate(m.SourceUpdatedDate) {
		return fmt.Errorf("%w：日期须为有效的 YYYY、YYYY-MM 或 YYYY-MM-DD", errInvalidPaper)
	}
	m.inferPublicationYear()
	if len(m.Arxiv) > 128 || len(m.PDFURL) > 4096 || len(m.MetadataSource) > 32 || (m.PDFURL != "" && !paperHTTPURL(m.PDFURL)) ||
		(m.InspireID != "" && !inspirePattern.MatchString(m.InspireID)) {
		return errInvalidPaper
	}
	m.URL = strings.TrimSpace(m.URL)
	m.Citekey = strings.TrimSpace(m.Citekey)
	if m.Title == "" || len(m.Title) > 4096 || len(m.Abstract) > 256*1024 || len(m.Notes) > 2<<20 || len(m.URL) > 4096 || len(m.DOI) > 512 || m.Year < 0 || m.Year > 9999 || m.Rating < 0 || m.Rating > 5 || m.Priority < 0 || m.Priority > 5 {
		return errInvalidPaper
	}
	if m.DOI != "" && !doiPattern.MatchString(m.DOI) || m.Arxiv != "" && !arxivPattern.MatchString(m.Arxiv) || m.Citekey != "" && !paperCitekeyPattern.MatchString(m.Citekey) {
		return errInvalidPaper
	}
	if m.URL != "" && !paperHTTPURL(m.URL) {
		return fmt.Errorf("%w：链接须为 HTTP(S)", errInvalidPaper)
	}
	if m.Status == "" {
		m.Status = "unread"
	}
	if m.Status != "unread" && m.Status != "reading" && m.Status != "read" {
		return errInvalidPaper
	}
	var err error
	for _, v := range []struct {
		list        *[]string
		count, size int
	}{{&m.Authors, 10000, 512}, {&m.Tags, 256, 128}, {&m.ProjectIDs, 512, 256}, {&m.CoreProjectIDs, 512, 256}} {
		*v.list, err = paperListClean(*v.list, v.count, v.size)
		if err != nil {
			return err
		}
	}
	m.References, err = cleanPaperItems(m.References, 4096, 512, true)
	if err != nil {
		return err
	}
	for _, id := range m.CoreProjectIDs {
		if !paperContains(m.ProjectIDs, id) {
			m.ProjectIDs = append(m.ProjectIDs, id)
		}
	}
	return validatePaperLinks(m)
}

func (s *PaperLibrary) validateProjects(projectIDs, priorProjectIDs []string) error {
	for _, id := range projectIDs {
		if s.hasProject != nil && !paperContains(priorProjectIDs, id) && !s.hasProject(id) {
			return fmt.Errorf("%w：项目不存在或已归档", errInvalidPaper)
		}
	}
	return nil
}
