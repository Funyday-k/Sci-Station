package research

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

func (m *PaperMetadata) inferPublicationYear() {
	if m.Year == 0 && m.PublishedDate != "" && validPaperDate(m.PublishedDate) {
		m.Year, _ = strconv.Atoi(m.PublishedDate[:4])
	}
}

// Paper dates retain the precision of the source. Missing dates remain empty
// even when the library has a local creation or modification timestamp.
func validPaperDate(value string) bool {
	if value == "" {
		return true
	}
	var layout string
	switch len(value) {
	case 4:
		layout = "2006"
	case 7:
		layout = "2006-01"
	case 10:
		layout = time.DateOnly
	default:
		return false
	}
	date, err := time.Parse(layout, value)
	return err == nil && date.Year() > 0
}

func providerUpdateDate(value string) string {
	value = strings.TrimSpace(value)
	if validPaperDate(value) {
		return value
	}
	if t, err := time.Parse(time.RFC3339, value); err == nil && t.Year() > 0 {
		return t.Format(time.DateOnly)
	}
	return ""
}

func (d crossrefDate) publicationDate() string {
	if len(d.Parts) == 0 || len(d.Parts[0]) == 0 || len(d.Parts[0]) > 3 {
		return ""
	}
	parts := d.Parts[0]
	result := fmt.Sprintf("%04d", parts[0])
	for _, number := range parts[1:] {
		result += fmt.Sprintf("-%02d", number)
	}
	if !validPaperDate(result) {
		return ""
	}
	return result
}
