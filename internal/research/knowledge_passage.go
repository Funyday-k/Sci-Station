package research

import (
	"context"
	"time"

	"scistation.local/desktop/internal/knowledge"
)

// PreviewKnowledgeSource uses the supplied grant-bound access to read evidence.
// PDF text extraction is optional and uses only the already checked bytes.
func PreviewKnowledgeSource(access knowledge.Access, source knowledge.Source) (knowledge.SourcePreview, error) {
	return knowledge.PreviewSource(access, source, knowledgePDFPageText)
}

func knowledgePDFPageText(ctx context.Context, data []byte, page int) string {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	select {
	case pageWorkers <- struct{}{}:
		defer func() { <-pageWorkers }()
	case <-ctx.Done():
		return ""
	}
	text, err := readPDFEvidenceText(ctx, data, Evidence{Page: page})
	if err != nil || ctx.Err() != nil {
		return ""
	}
	return text
}
