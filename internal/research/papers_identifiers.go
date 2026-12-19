package research

import (
	"fmt"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
)

var inspirePattern = regexp.MustCompile(`^[0-9]{1,12}$`)
var errPaperIdentifier = fmt.Errorf("%w：请输入 DOI、arXiv 编号、INSPIRE 链接或 HTTP(S) 网址", errInvalidPaper)
var errArxivDOIRevision = fmt.Errorf("%w：arXiv 与 DOI 指向同一论文的不同版本", errInvalidPaper)
var publisherDOIPath = regexp.MustCompile(`(?i)/(?:doi(?:/(?:abs|full|epdf))?|articles?|abstract|fulltext)/(10\.[0-9]{4,9}/[-._;()/:a-z0-9]+)$`)

func normalizeDOI(value string) string {
	value = strings.TrimSpace(value)
	if u, err := url.Parse(value); err == nil && paperHTTPURL(value) && (strings.EqualFold(u.Hostname(), "doi.org") || strings.EqualFold(u.Hostname(), "dx.doi.org")) {
		value = strings.TrimPrefix(u.Path, "/")
	}
	return strings.TrimSpace(strings.TrimPrefix(strings.ToLower(value), "doi:"))
}

func normalizeArxiv(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	value = strings.TrimSpace(strings.TrimPrefix(value, "arxiv:"))
	value = strings.TrimSpace(strings.TrimPrefix(value, "arxiv "))
	if u, err := url.Parse(value); err == nil && paperHTTPURL(value) {
		switch strings.TrimSuffix(u.Hostname(), ".") {
		case "arxiv.org", "www.arxiv.org", "export.arxiv.org":
			for _, prefix := range []string{"/abs/", "/pdf/"} {
				if id, ok := strings.CutPrefix(path.Clean(u.Path), prefix); ok {
					value = id
					break
				}
			}
		}
	}
	return strings.TrimSuffix(value, ".pdf")
}

func normalizeInspire(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	if u, err := url.Parse(value); err == nil && paperHTTPURL(value) && u.Hostname() == "inspirehep.net" {
		if id, ok := strings.CutPrefix(u.Path, "/literature/"); ok {
			value = strings.TrimSuffix(id, "/")
		}
	}
	return strings.TrimSpace(strings.TrimPrefix(value, "inspire:"))
}

func arxivDOIAlias(doi string) string {
	if id, ok := strings.CutPrefix(normalizeDOI(doi), "10.48550/arxiv."); ok && arxivPattern.MatchString(id) {
		return id
	}
	return ""
}

func arxivPaperIdentity(metadata PaperMetadata) string {
	if metadata.Arxiv != "" {
		return ArxivWorkID(metadata.Arxiv)
	}
	return ArxivWorkID(arxivDOIAlias(metadata.DOI))
}

func conflictingArxivRevisions(first, second string) bool {
	first, second = normalizeArxiv(first), normalizeArxiv(second)
	id := ArxivWorkID(first)
	return id != "" && id == ArxivWorkID(second) && first != id && second != id && first != second
}

// A reviewed source update is anchored to an identifier already on this paper.
// Manual corrections use the ordinary metadata PATCH without this precondition.
func matchesPaperSource(identifier string, before, after PaperMetadata) bool {
	query := paperImport{Identifier: identifier}
	if query.prepare() != nil {
		return false
	}
	work := arxivPaperIdentity(before)
	next := firstPaperValue(normalizeArxiv(after.Arxiv), arxivDOIAlias(after.DOI))
	if conflictingArxivRevisions(arxivDOIAlias(after.DOI), next) {
		return false
	}
	switch {
	case query.Arxiv != "":
		if ArxivWorkID(query.Arxiv) != work || (query.Arxiv != work && query.Arxiv != next) {
			return false
		}
	case query.DOI != "":
		if query.DOI != before.DOI {
			return false
		}
	case query.InspireID != "":
		if query.InspireID != before.InspireID {
			return false
		}
	default:
		return false
	}
	if before.InspireID != "" && before.InspireID != normalizeInspire(after.InspireID) {
		return false
	}
	if before.DOI != "" && before.DOI != normalizeDOI(after.DOI) && arxivDOIAlias(before.DOI) == "" {
		return false
	}
	// Cross-check a newly learned arXiv ID even when the original record
	// only carried a DOI or an INSPIRE ID. A source may propose several links.
	for _, link := range []string{after.URL, after.PDFURL} {
		if link == "" {
			continue
		}
		var target paperImport
		if target.identifyTarget(link) != nil {
			return false
		}
		id := firstPaperValue(target.Arxiv, arxivDOIAlias(target.DOI))
		if id != "" && (ArxivWorkID(id) != ArxivWorkID(next) || conflictingArxivRevisions(id, next) ||
			(link == after.PDFURL && next != ArxivWorkID(next) && id != next)) {
			return false
		}
		if target.InspireID != "" && target.InspireID != normalizeInspire(after.InspireID) {
			return false
		}
		if target.DOI != "" && id == "" && target.DOI != normalizeDOI(after.DOI) {
			return false
		}
	}
	if work != "" {
		if ArxivWorkID(next) != work {
			return false
		}
		if current := firstPaperValue(before.Arxiv, arxivDOIAlias(before.DOI)); current != work && current != next {
			previous, err := strconv.ParseUint(strings.TrimPrefix(current, work+"v"), 10, 64)
			version, nextErr := strconv.ParseUint(strings.TrimPrefix(next, work+"v"), 10, 64)
			if err != nil || nextErr != nil || version < previous {
				return false
			}
		}
	}
	return true
}

func addPaperImportAliases(existing *Paper, incoming PaperMetadata) {
	if conflictingArxivRevisions(existing.Arxiv, incoming.Arxiv) {
		return
	}
	if existing.DOI == "" {
		existing.DOI = incoming.DOI
	}
	if existing.Arxiv == "" {
		existing.Arxiv = incoming.Arxiv
	}
	if existing.InspireID == "" {
		existing.InspireID = incoming.InspireID
	}
	if existing.PDFURL == "" && !existing.HasPDF {
		existing.PDFURL = incoming.PDFURL
	}
}

func (p *paperImport) prepare() error {
	if !validCitekeyMode(p.CitekeyMode) {
		return fmt.Errorf("%w：引用键规则无效", errInvalidPaper)
	}
	p.Identifier = strings.TrimSpace(p.Identifier)
	p.URL = strings.TrimSpace(p.URL)
	p.PDFURL = strings.TrimSpace(p.PDFURL)
	if len(p.Identifier) > 4096 || len(p.URL) > 4096 || len(p.PDFURL) > 4096 ||
		len(p.DOI) > 512 || len(p.Arxiv) > 128 || len(p.InspireID) > 4096 {
		return errInvalidPaper
	}
	p.Arxiv = normalizeArxiv(p.Arxiv)
	p.DOI = normalizeDOI(p.DOI)
	p.InspireID = normalizeInspire(p.InspireID)
	if p.Identifier != "" {
		if p.Arxiv != "" || p.DOI != "" || p.InspireID != "" || p.URL != "" {
			return fmt.Errorf("%w：每行请输入一个标识符或链接", errInvalidPaper)
		}
		if err := p.identifyTarget(p.Identifier); err != nil {
			return err
		}
		p.Identifier = ""
	} else if p.URL != "" && p.DOI == "" && p.Arxiv == "" && p.InspireID == "" {
		if err := p.identifyTarget(p.URL); err != nil {
			return err
		}
	}
	alias := arxivDOIAlias(p.DOI)
	if p.Arxiv == "" || p.Arxiv == ArxivWorkID(alias) {
		// A revision-specific DOI can pin an otherwise unversioned lookup.
		p.Arxiv = alias
	}
	switch {
	case p.Arxiv != "" && !arxivPattern.MatchString(p.Arxiv),
		p.DOI != "" && !doiPattern.MatchString(p.DOI),
		p.InspireID != "" && !inspirePattern.MatchString(p.InspireID),
		p.URL != "" && !paperHTTPURL(p.URL),
		p.PDFURL != "" && !paperHTTPURL(p.PDFURL):
		return errInvalidPaper
	case alias != "" && ArxivWorkID(alias) != ArxivWorkID(p.Arxiv):
		return fmt.Errorf("%w：arXiv 与 DOI 指向不同论文", errInvalidPaper)
	case conflictingArxivRevisions(alias, p.Arxiv):
		return errArxivDOIRevision
	}
	return nil
}

func (p *paperImport) identifyTarget(value string) error {
	if id := normalizeArxiv(value); arxivPattern.MatchString(id) {
		p.Arxiv = id
		return nil
	}
	if doi := normalizeDOI(value); doiPattern.MatchString(doi) {
		p.DOI = doi
		return nil
	}
	if id := normalizeInspire(value); value != id && inspirePattern.MatchString(id) {
		p.InspireID = id
		return nil
	}
	if paperHTTPURL(value) {
		p.URL = value
		link, _ := url.Parse(value)
		if !strings.HasSuffix(strings.ToLower(link.Path), ".pdf") {
			if match := publisherDOIPath.FindStringSubmatch(link.Path); len(match) > 1 && len(match[1]) <= 512 {
				p.DOI = normalizeDOI(match[1])
			}
		}
		return nil
	}
	return errPaperIdentifier
}
