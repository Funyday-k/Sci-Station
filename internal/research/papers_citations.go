package research

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// These plain-text variants follow the existing desktop formatter. BibTeX
// stays on the shared formatter used by export and the workspace bibliography.
func paperCitation(p Paper, format string) (string, bool) {
	authors := strings.Join(p.Authors, ", ")
	if authors == "" {
		authors = "Unknown"
	}
	year := ""
	if p.Year > 0 {
		year = strconv.Itoa(p.Year)
	}
	url := p.URL
	if url == "" {
		url = p.PDFURL
	}
	locator := url
	switch {
	case p.DOI != "":
		locator = "https://doi.org/" + p.DOI
	case p.Arxiv != "":
		locator = "https://arxiv.org/abs/" + p.Arxiv
	}
	var fields []string
	switch format {
	case "bibtex":
		return paperBibtex(p), true
	case "apa":
		if year == "" {
			year = "n.d."
		}
		fields = []string{authors, "(" + year + ").", p.Title + ".", p.PublicationTitle, locator}
	case "mla", "chicago":
		fields = []string{authors, `"` + p.Title + `."`, p.PublicationTitle, year, locator}
	case "ieee":
		fields = []string{authors, `"` + p.Title + `,"`, p.PublicationTitle, year, locator}
	case "ris":
		kind := "GEN"
		switch {
		case strings.Contains(p.ItemType, "book"):
			kind = "BOOK"
		case strings.Contains(p.ItemType, "proceedings"), strings.Contains(p.ItemType, "conference"):
			kind = "CONF"
		case strings.Contains(p.ItemType, "thesis"), strings.Contains(p.ItemType, "dissertation"):
			kind = "THES"
		case strings.Contains(p.ItemType, "article"), p.PublicationTitle != "":
			kind = "JOUR"
		}
		output := []string{"TY  - " + kind}
		add := func(key, value string) {
			if cleaned := strings.Join(strings.Fields(value), " "); cleaned != "" {
				output = append(output, key+"  - "+cleaned)
			}
		}
		add("TI", p.Title)
		for _, author := range p.Authors {
			add("AU", author)
		}
		add("PY", year)
		add("JO", p.PublicationTitle)
		add("VL", p.Volume)
		add("IS", p.Issue)
		add("PB", p.Publisher)
		if span := citationPageRange.FindStringSubmatch(p.Pages); span != nil {
			add("SP", span[1])
			add("EP", span[2])
		} else {
			add("SP", p.Pages)
		}
		add("DO", p.DOI)
		if p.Arxiv != "" && url == "" {
			url = "https://arxiv.org/abs/" + p.Arxiv
		}
		add("UR", url)
		add("AB", p.Abstract)
		return strings.Join(append(output, "ER  -"), "\n") + "\n", true
	default:
		return "", false
	}
	parts := fields[:0]
	for _, field := range fields {
		if part := strings.TrimSpace(field); part != "" {
			parts = append(parts, part)
		}
	}
	return strings.Join(parts, " "), true
}

func (s *PaperLibrary) citationHTTP(w http.ResponseWriter, r *http.Request, paper Paper) {
	// The existing GET is always local. Looking up an external record requires
	// an explicit POST subject to the desktop listener's local request checks.
	if r.Method == http.MethodPost {
		s.previewCitation(w, r, paper)
		return
	}
	if r.Method != http.MethodGet {
		paperMethod(w, "GET, POST")
		return
	}
	format := strings.ToLower(r.URL.Query().Get("format"))
	if format == "" {
		format = "bibtex"
	}
	if format == "bibtex" && !paperCitekeyPattern.MatchString(paper.Citekey) {
		paperError(w, ErrPaperCitekeys)
		return
	}
	text, ok := paperCitation(paper, format)
	if !ok {
		paperError(w, errInvalidPaper)
		return
	}
	paperReply(w, http.StatusOK, map[string]string{"format": format, "text": text})
}

type citationPreview struct {
	Source        string            `json:"source"`
	SourceKey     string            `json:"source_key,omitempty"`
	SuggestedKey  string            `json:"suggested_key"`
	Revision      int               `json:"revision"`
	Formats       map[string]string `json:"formats"`
	Confirmations map[string]string `json:"confirmations"`
}

// CitationConfirmation binds the reviewed bytes to a specific paper, revision
// and format, like the removal preview. It detects a mismatched preview, not
// an untrusted client. The local request checks and native picker still apply.
func (p Paper) CitationConfirmation(format, text string) string {
	data, _ := json.Marshal([4]string{p.ID, strconv.Itoa(p.Revision), format, text})
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func (s *PaperLibrary) previewCitation(w http.ResponseWriter, r *http.Request, p Paper) {
	var input struct {
		Revision int    `json:"revision"`
		Source   string `json:"source"`
		Mode     string `json:"citekey_mode"`
	}
	if err := paperDecode(http.MaxBytesReader(w, r.Body, 1024), &input); err != nil ||
		input.Revision < 1 || !validCitekeyMode(input.Mode) {
		paperError(w, errInvalidPaper)
		return
	}
	if p.Revision != input.Revision {
		paperError(w, errPaperConflict)
		return
	}

	providerKey := ""
	if input.Source != "library" {
		// Send only the saved identifier to one supported provider. Never
		// forward a supplied URL, local title, notes or project data.
		var id, link string
		var lookup func(context.Context, string) (PaperMetadata, error)
		switch input.Source {
		case "crossref":
			id, lookup = p.DOI, lookupCrossref
			link = "https://doi.org/" + id
		case "inspire":
			id, lookup = p.InspireID, lookupInspire
			link = "https://inspirehep.net/literature/" + id
		case "arxiv":
			id, lookup = p.Arxiv, lookupArxiv
			link = "https://arxiv.org/abs/" + id
		}
		if id == "" || lookup == nil {
			paperError(w, errInvalidPaper)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 7*time.Second)
		m, err := lookup(ctx, id)
		cancel()
		if r.Context().Err() != nil {
			return
		}
		providerKey = m.Citekey
		m.Citekey = p.Citekey
		m.URL = firstPaperValue(m.URL, link)
		// Never relabel a local fallback or an inconsistent remote record
		// as a successful provider result.
		if err != nil || validatePaperMetadata(&m) != nil ||
			(p.Arxiv != "" && m.Arxiv != "" && ArxivWorkID(p.Arxiv) != ArxivWorkID(m.Arxiv)) ||
			(p.DOI != "" && m.DOI != "" && arxivDOIAlias(p.DOI) == "" && arxivDOIAlias(m.DOI) == "" && !strings.EqualFold(p.DOI, m.DOI)) {
			paperReply(w, http.StatusBadGateway, map[string]string{"error": "引用来源不可用或返回了不匹配的文献"})
			return
		}
		p.PaperMetadata = m
	}
	s.mu.RLock()
	if current := s.records[p.ID]; current.Revision != input.Revision {
		s.mu.RUnlock()
		paperError(w, errPaperConflict)
		return
	}
	key, keyErr := s.suggestKeyLocked(p, input.Mode, providerKey)
	s.mu.RUnlock()
	// A damaged user-maintained bibliography prevents key suggestions, but
	// the current saved key and formatted citations remain available.
	if keyErr != nil {
		key = ""
	}
	if !paperCitekeyPattern.MatchString(p.Citekey) {
		// This is only the preview copy. Explicitly saving the key still
		// requires a revision-checked paper edit.
		p.Citekey = key
	}

	result := citationPreview{
		Source: input.Source, Revision: p.Revision, SourceKey: originalPaperKey(p.BibTeX, providerKey),
		SuggestedKey: key, Formats: paperCitationFormats(p),
		Confirmations: make(map[string]string),
	}
	if p.Citekey == "" {
		delete(result.Formats, "bibtex")
	}
	for format, text := range result.Formats {
		result.Confirmations[format] = p.CitationConfirmation(format, text)
	}
	paperReply(w, http.StatusOK, result)
}

type CitationSelection struct {
	ID       string `json:"id"`
	Revision int    `json:"revision"`
}

// SelectedCitations captures the entire selection from one library snapshot.
// A stale or removed item fails the export before opening a save panel.
func (s *Service) SelectedCitations(items []CitationSelection, format string) (string, error) {
	seen := make(map[string]bool, len(items))
	papers := make([]Paper, 0, len(items))
	s.papers.mu.RLock()
	for _, item := range items {
		p, ok := s.papers.records[item.ID]
		if !ok || seen[p.ID] || p.Revision != item.Revision {
			s.papers.mu.RUnlock()
			return "", errPaperConflict
		}
		seen[p.ID] = true
		// Metadata fields are replaced, never mutated in place by the service.
		p.Authors = append([]string(nil), p.Authors...)
		p.Categories = append([]string(nil), p.Categories...)
		p.BibTeX = ""
		papers = append(papers, p)
	}
	s.papers.mu.RUnlock()

	if format == "bibtex" {
		if err := checkExportCitekeys(papers); err != nil {
			return "", err
		}
	}
	var out strings.Builder
	for i, p := range papers {
		var text string
		switch format {
		case "bibtex":
			text = paperBibtex(p)
		case "ris":
			text, _ = paperCitation(p, "ris")
		default:
			text = paperCitationFormats(p)[format]
		}
		if text == "" {
			return "", errInvalidPaper
		}
		if i > 0 && format != "ris" {
			out.WriteByte('\n')
		}
		if format == "gb7714" || format == "ieee" {
			out.WriteString("[" + strconv.Itoa(i+1) + "] ")
		}
		out.WriteString(text)
		if out.Len() > maxLibraryBibliography {
			return "", errInvalidPaper
		}
	}
	return out.String(), nil
}
