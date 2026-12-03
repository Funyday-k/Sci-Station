package knowledge

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"time"
	"unicode/utf8"

	"github.com/pdfcpu/pdfcpu/pkg/api"
	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu/model"
)

// ErrAccess means the operation has lost workspace or project authority.
var ErrAccess = errors.New("knowledge access unavailable")

// ErrHidden means a particular source is outside the requesting project's scope.
var ErrHidden = errors.New("knowledge source outside current project scope")

type Source struct {
	Representation string  `json:"representation"`
	Path           string  `json:"path"`
	SHA256         string  `json:"sha256"`
	PaperID        string  `json:"paper_id,omitempty"`
	Quote          string  `json:"quote,omitempty"`
	Locator        Locator `json:"locator"`
}

type Locator struct {
	Page      int    `json:"page,omitempty"`
	StartLine int    `json:"start_line,omitempty"`
	EndLine   int    `json:"end_line,omitempty"`
	Heading   string `json:"heading,omitempty"`
	Label     string `json:"label,omitempty"`
}

// Evaluate checks the current bytes and anchor of an authorized reference.
// Authorization and cancellation errors must stop the operation.
func Evaluate(source Source, read func(Source) ([]byte, error)) (string, error) {
	return evaluate(context.Background(), source, read)
}

func evaluate(ctx context.Context, source Source, read func(Source) ([]byte, error)) (string, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	data, err := read(source)
	switch {
	case errors.Is(err, ErrAccess), errors.Is(err, ErrHidden),
		errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return "", err
	case errors.Is(err, fs.ErrNotExist):
		return "missing", nil
	case err != nil:
		return "unreadable", nil
	}
	digest := sha256.Sum256(data)
	if hex.EncodeToString(digest[:]) != source.SHA256 {
		return "changed", nil
	}
	valid := source.Locator.resolves(ctx, source.Representation, data)
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if !valid {
		return "invalidLocator", nil
	}
	return "fresh", nil
}

func (loc Locator) resolves(ctx context.Context, representation string, data []byte) bool {
	switch representation {
	case "pdf":
		if loc.Page < 1 || loc.StartLine != 0 || loc.EndLine != 0 {
			return false
		}
		ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		config := model.NewStatelessConfiguration()
		config.Offline = true
		pages, err := api.PageCount(ctx, bytes.NewReader(data), config)
		return err == nil && loc.Page <= pages
	case "markdown":
		if loc.Page != 0 || loc.StartLine < 1 || loc.EndLine < loc.StartLine ||
			len(data) == 0 || !utf8.Valid(data) {
			return false
		}
		lines := bytes.Count(data, []byte{'\n'})
		if data[len(data)-1] != '\n' {
			lines++
		}
		return loc.EndLine <= lines
	default:
		return false
	}
}
