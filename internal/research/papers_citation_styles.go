package research

import (
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

// The library stores free-form names, not structured personal names. Keep
// mononyms, organizations and ambiguous forms intact rather than assigning
// synthetic given names. The two usual provider orders are "Family, Given"
// and "Given Family".
func citationName(raw string) (family, given string) {
	name := strings.Join(strings.Fields(raw), " ")
	lower := " " + strings.ToLower(name) + " "
	for _, group := range []string{"collaboration", "consortium", "team", "group", "committee", "university", "association", "organization", "institute"} {
		if strings.Contains(lower, " "+group+" ") {
			return name, ""
		}
	}
	if last, first, ok := strings.Cut(name, ","); ok {
		if last = strings.TrimSpace(last); last != "" && !strings.Contains(first, ",") {
			return last, strings.TrimSpace(first)
		}
		return name, ""
	}
	words := strings.Fields(name)
	if len(words) < 2 {
		return name, ""
	}
	i := len(words) - 1
	for i > 1 && strings.Contains(" de del der van von da di la le den ", " "+strings.ToLower(words[i-1])+" ") {
		i--
	}
	return strings.Join(words[i:], " "), strings.Join(words[:i], " ")
}

func citationInitials(given string) string {
	parts := strings.Fields(given)
	for i, part := range parts {
		names := strings.Split(part, "-")
		for j, name := range names {
			for _, r := range name {
				if unicode.IsLetter(r) {
					names[j] = string(unicode.ToUpper(r)) + "."
					break
				}
			}
		}
		parts[i] = strings.Join(names, "-")
	}
	return strings.Join(parts, " ")
}

func citationAuthors(authors []string, style string) string {
	var names []string
	for i, raw := range authors {
		if (style == "mla" && len(authors) > 2 && i == 1) ||
			(style == "chicago" && len(authors) > 6 && i == 3) ||
			(style == "ieee" && len(authors) > 6 && i == 1) {
			separator := ", "
			if style == "ieee" {
				separator = " "
			}
			return strings.Join(names, ", ") + separator + "et al."
		}
		if style == "apa" && len(authors) > 20 && i >= 19 && i != len(authors)-1 {
			continue
		}
		family, given := citationName(raw)
		name := family
		if given != "" {
			switch {
			case style == "gb7714":
				name = joinCitation(" ", family, strings.ReplaceAll(citationInitials(given), ".", ""))
			case style == "apa":
				name = family + ", " + citationInitials(given)
			case style == "ieee":
				name = citationInitials(given) + " " + family
			case i == 0:
				name = family + ", " + given
			default:
				name = given + " " + family
			}
		}
		names = append(names, name)
		if style == "gb7714" && len(names) == 3 && len(authors) > 3 {
			suffix := "et al."
			if strings.ContainsFunc(authors[0], func(r rune) bool { return unicode.Is(unicode.Han, r) }) {
				suffix = "等"
			}
			names = append(names, suffix)
			break
		}
	}
	if style == "gb7714" {
		return strings.Join(names, ", ")
	}
	if len(names) < 2 {
		return strings.Join(names, "")
	}
	separator := ", and "
	if style == "apa" {
		separator = ", & "
		if len(authors) > 20 {
			separator = ", … "
		}
	} else if style == "ieee" && len(names) == 2 {
		separator = " and "
	}
	return strings.Join(names[:len(names)-1], ", ") + separator + names[len(names)-1]
}

func joinCitation(sep string, values ...string) string {
	parts := values[:0]
	for _, value := range values {
		if s := strings.TrimSpace(value); s != "" {
			parts = append(parts, s)
		}
	}
	return strings.Join(parts, sep)
}

func citationSentence(s string) string {
	if s == "" || strings.HasSuffix(s, ".") || strings.HasSuffix(s, "?") || strings.HasSuffix(s, "!") {
		return s
	}
	return s + "."
}

var citationPageRange = regexp.MustCompile(`^([A-Za-z]?\d+)\s*(?:--?|–|—)\s*([A-Za-z]?\d+)$`)

// Plain-text approximations for article citations. Keep the original title
// case, scientific notation, journal name and article identifier. In
// particular, an INSPIRE article ID can occupy the same field as pagination.
func paperCitationFormats(p Paper) map[string]string {
	year, date := "", "n.d."
	if p.Year > 0 {
		year = strconv.Itoa(p.Year)
		date = year
	}
	title := strings.Join(strings.Fields(p.Title), " ")
	quoted := "“" + citationSentence(title) + "”"
	venue := p.PublicationTitle
	if venue == "" {
		switch {
		case p.Arxiv != "":
			venue = "arXiv:" + p.Arxiv
		case p.ItemType == "preprint":
			venue = "Preprint"
		}
	}
	link := firstPaperValue(p.URL, p.PDFURL)
	if p.Arxiv != "" {
		link = "https://arxiv.org/abs/" + p.Arxiv
	}
	ieeeLink := link
	if p.DOI != "" {
		link = "https://doi.org/" + p.DOI
		ieeeLink = "doi: " + p.DOI
	}
	volume, issue, apaVolume, chicagoVolume := "", "", p.Volume, p.Volume
	if p.Volume != "" {
		volume = "vol. " + p.Volume
	}
	if p.Issue != "" {
		issue = "no. " + p.Issue
		apaVolume += "(" + p.Issue + ")"
		chicagoVolume = joinCitation(" ", p.Volume, "("+p.Issue+")")
	}
	pages, labeledPages := p.Pages, p.Pages
	if span := citationPageRange.FindStringSubmatch(p.Pages); span != nil {
		pages = span[1] + "–" + span[2]
		labeledPages = "pp. " + pages
	}
	apaLead := joinCitation(" ", citationSentence(citationAuthors(p.Authors, "apa")), "("+date+").", citationSentence(title))
	if len(p.Authors) == 0 {
		apaLead = citationSentence(title) + " (" + date + ")."
	}
	chicagoPublication := joinCitation(": ", joinCitation(" ", venue, chicagoVolume), pages)
	ieeeDetails := joinCitation(", ", venue, volume, issue, labeledPages, year, ieeeLink)
	ieeeTitle := "“" + strings.TrimSuffix(title, ".") + ",”"
	if ieeeDetails == "" {
		ieeeTitle = quoted
	}
	ris, _ := paperCitation(p, "ris")
	gbKind, gbLink := "", link
	if p.DOI != "" {
		gbLink = "DOI: " + p.DOI
	}
	switch {
	case strings.Contains(p.ItemType, "proceedings"), strings.Contains(p.ItemType, "conference"):
		gbKind = "[C]"
	case strings.Contains(p.ItemType, "book"):
		gbKind = "[M]"
	case p.PublicationTitle != "", strings.Contains(p.ItemType, "article"):
		gbKind = "[J]"
	case p.Arxiv != "", p.ItemType == "preprint":
		gbKind = "[PP/OL]"
	}
	gbContainer := joinCitation(": ", joinCitation(", ", venue, year, apaVolume), strings.ReplaceAll(pages, "–", "-"))
	// The retained BibTeX can predate metadata corrections. Keep it as a
	// separate, exact source option. Generate the main preview from the
	// same current metadata used by all the other formats.
	original := p.BibTeX
	p.BibTeX = ""
	formats := map[string]string{
		"bibtex": paperBibtex(p),
		"ris":    ris,
		"gb7714": joinCitation(" ", citationSentence(citationAuthors(p.Authors, "gb7714")),
			citationSentence(title+gbKind), citationSentence(gbContainer), citationSentence(gbLink)),
		"apa": joinCitation(" ", apaLead, citationSentence(joinCitation(", ", venue, apaVolume, pages)), link),
		"mla": joinCitation(" ", citationSentence(citationAuthors(p.Authors, "mla")), quoted,
			citationSentence(joinCitation(", ", venue, volume, issue, year, labeledPages, link))),
		"chicago": joinCitation(" ", citationSentence(citationAuthors(p.Authors, "chicago")), citationSentence(date),
			quoted, citationSentence(chicagoPublication), citationSentence(link)),
		"ieee": joinCitation(" ", joinCitation(", ", citationAuthors(p.Authors, "ieee"), ieeeTitle), citationSentence(ieeeDetails)),
	}
	if strings.TrimSpace(original) != "" {
		formats["original"] = original
	}
	return formats
}
