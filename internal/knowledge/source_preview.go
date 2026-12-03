package knowledge

import (
	"bytes"
	"context"
	"strings"
	"unicode/utf8"
)

const maxSourcePreviewBytes = 32 << 10

type SourcePreview struct {
	Health    string `json:"health"`
	SHA256    string `json:"sha256,omitempty"`
	Text      string `json:"text,omitempty"`
	Truncated bool   `json:"truncated,omitempty"`
}

// PreviewSource reads a single snapshot under the caller's document access.
// The fingerprint and excerpt describe the same bytes. An empty fingerprint
// requests a fresh binding, and an existing fingerprint is never replaced.
func PreviewSource(a Access, source Source, pdfText func(context.Context, []byte, int) string) (SourcePreview, error) {
	if source.SHA256 != "" && !ValidDigest(source.SHA256) {
		return SourcePreview{}, ErrInvalid
	}
	if err := a.AuthorizeSource(source); err != nil {
		return SourcePreview{}, err
	}
	data, health, digest, err := loadSource(a.Context, source, a.ReadSource, true)
	if err != nil {
		return SourcePreview{}, err
	}
	result := SourcePreview{Health: health, SHA256: digest}
	if health != "fresh" {
		return result, nil
	}
	var text string
	if source.Representation == "markdown" {
		text = markdownPassage(data, source.Locator)
	} else if pdfText != nil {
		text = pdfText(a.Context, data, source.Locator.Page)
		if !utf8.ValidString(text) || strings.TrimSpace(text) == "" {
			text = ""
		}
	}
	result.Text, result.Truncated = boundedPassage(text)
	return result, nil
}

func markdownPassage(data []byte, locator Locator) string {
	start, end := 0, 0
	for line := 1; line <= locator.EndLine; line++ {
		if line == locator.StartLine {
			start = end
		}
		newline := bytes.IndexByte(data[end:], '\n')
		if newline < 0 {
			end = len(data)
			break
		}
		end += newline + 1
	}
	return string(data[start:end])
}

func boundedPassage(text string) (string, bool) {
	if len(text) <= maxSourcePreviewBytes {
		return text, false
	}
	end := maxSourcePreviewBytes
	for !utf8.RuneStart(text[end]) {
		end--
	}
	return text[:end], true
}
