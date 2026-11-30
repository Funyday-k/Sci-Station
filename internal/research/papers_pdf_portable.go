//go:build windows || scistation_pdf_test

package research

import (
	"context"
	"fmt"
	"os"
	"time"

	"github.com/pdfcpu/pdfcpu/pkg/api"
	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu/model"
	"scistation.local/desktop/internal/workspace"
)

// Windows validates the same staged file the library will archive. Use the
// parser's built-in configuration so imports neither read user settings nor
// contact external servers to check links in a paper.
func validatePortablePDF(ctx context.Context, path string) error {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	f, err := workspace.ManagedOpenFile(path, os.O_RDONLY, 0)
	if err != nil {
		return err
	}
	defer f.Close()
	config := model.NewStatelessConfiguration()
	config.Offline = true
	count, err := api.PageCount(ctx, f, config)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil || count < 1 {
		return fmt.Errorf("%w：PDF 无法打开或没有可读页面", errInvalidPaper)
	}
	return nil
}
