package research

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

const defaultCitekeyRule = "{author}{year}{title}"

// The only allowed syntax is a sequence of distinct tokens with optional
// one-character separators. There is no expression or script evaluator.
var citekeyToken = regexp.MustCompile(`([._:-]?)\{(author|year|title|journal)\}`)

func validCitekeyMode(mode string) bool {
	if mode == "" || mode == "source" {
		return true
	}
	if len(mode) > 40 || mode[0] != '{' {
		return false
	}
	mode = strings.ReplaceAll(mode, "{shorttitle}", "{title}")
	seen := map[string]bool{}
	for _, token := range citekeyToken.FindAllStringSubmatch(mode, -1) {
		if seen[token[2]] || !strings.HasPrefix(mode, token[0]) {
			return false
		}
		seen[token[2]] = true
		mode = mode[len(token[0]):]
	}
	return mode == ""
}

func originalPaperKey(bibtex, providerKey string) string {
	// A directive, malformed input or multiple entries cannot identify a
	// unique original key. Never synthesize an upstream key from a DOI.
	count := 0
	var original string
	err := walkBibtexKeys(bibtex, func(start, end int) {
		count++
		original = bibtex[start:end]
	})
	if err == nil && count == 1 && paperCitekeyPattern.MatchString(original) {
		return original
	}
	if key := strings.TrimSpace(providerKey); paperCitekeyPattern.MatchString(key) {
		return key
	}
	return ""
}

func paperKeyWord(text string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return r
		}
		return -1
	}, text)
}

func firstKeyWord(text string) string {
	for _, word := range strings.Fields(text) {
		if value := paperKeyWord(word); value != "" {
			return value
		}
	}
	return ""
}

func rulePaperKey(p Paper, rule string) string {
	rule = strings.ReplaceAll(rule, "{shorttitle}", "{title}")
	fields := map[string]string{
		"title": firstKeyWord(p.Title), "journal": firstKeyWord(p.PublicationTitle),
	}
	if len(p.Authors) > 0 {
		// INSPIRE returns "Family, Given". Other providers may return "Given Family".
		if family, _, ok := strings.Cut(p.Authors[0], ","); ok {
			fields["author"] = paperKeyWord(family)
		} else if words := strings.Fields(p.Authors[0]); len(words) > 0 {
			fields["author"] = paperKeyWord(words[len(words)-1])
		}
	}
	if p.Year > 0 {
		fields["year"] = strconv.Itoa(p.Year)
	}
	stem := ""
	for _, token := range citekeyToken.FindAllStringSubmatch(rule, -1) {
		if value := fields[token[2]]; value != "" {
			if stem != "" {
				stem += token[1]
			}
			stem += value
		}
	}
	if stem == "" {
		stem = fields["author"] + fields["year"] + fields["title"]
	}
	if stem == "" {
		// Punctuation-only titles and absent authors/dates still produce a
		// deterministic stem. Neither a random record ID nor a date is needed.
		stem = fmt.Sprintf("paper%.3x", sha256.Sum256([]byte(p.Title)))
	}
	rs := []rune(stem)
	return string(rs[:min(len(rs), 40)])
}

// Match the EqualFold conflict check even for Unicode simple-fold classes
// with more than two members, such as the two lowercase Greek sigmas.
func foldPaperKey(key string) string {
	return strings.Map(func(r rune) rune {
		for {
			next := unicode.SimpleFold(r)
			if next <= r {
				return next
			}
			r = next
		}
	}, key)
}

func paperKeyStem(p Paper, mode, providerKey string) string {
	stem := ""
	if mode == "source" {
		stem = originalPaperKey(p.BibTeX, providerKey)
	}
	if stem == "" {
		if mode == "" || mode == "source" {
			mode = defaultCitekeyRule
		}
		stem = rulePaperKey(p, mode)
	}
	return stem
}

// The bibliography retains user edits and entries for removed or renamed
// papers. Do not reassign their keys just because the live library no longer
// has a corresponding record. The current paper may keep its own key.
func availablePaperKey(p Paper, records map[string]Paper, stem, bibliography string) (string, error) {
	keys := make(map[string]bool, len(records))
	if err := walkBibtexKeys(bibliography, func(start, end int) {
		key := bibliography[start:end]
		if !strings.EqualFold(key, p.Citekey) {
			keys[foldPaperKey(key)] = true
		}
	}); err != nil {
		return "", errUnreadableBibliography
	}
	for _, item := range records {
		if item.ID != p.ID {
			keys[foldPaperKey(item.Citekey)] = true
		}
	}
	key := stem
	rs := []rune(stem)
	for i := 2; keys[foldPaperKey(key)]; i++ {
		suffix := strconv.Itoa(i)
		key = string(rs[:min(len(rs), 160-len(suffix))]) + suffix
	}
	return key, nil
}

// Caller holds the library mutex. For a committed edit the caller also
// holds the cross-process record lock. Import uses the append snapshot.
func (s *PaperLibrary) suggestKeyLocked(p Paper, mode, providerKey string) (string, error) {
	stem := paperKeyStem(p, mode, providerKey)
	dir, err := s.bibliographyDirectory(false)
	if errors.Is(err, os.ErrNotExist) {
		return availablePaperKey(p, s.records, stem, "")
	}
	if err != nil {
		return "", err
	}
	defer dir.Close()
	snapshot, err := readLibraryBibliography(dir)
	if err != nil {
		return "", err
	}
	return availablePaperKey(p, s.records, stem, string(snapshot.body))
}
