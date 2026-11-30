package research

import "context"

func validatePaperPDF(ctx context.Context, path string) error {
	return validatePortablePDF(ctx, path)
}
