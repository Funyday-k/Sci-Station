//go:build (!darwin || !cgo) && !windows

package research

import (
	"context"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
)

// Headless and Linux builds without PDFKit validate with Poppler's PDF parser.
// Windows uses windowsPDFPageCount instead of an optional pdfinfo on PATH.
func validatePaperPDF(ctx context.Context, path string) error {
	executable, err := exec.LookPath("pdfinfo")
	if err != nil {
		return fmt.Errorf("%w：请安装 Poppler 的 pdfinfo", errPDFReaderUnavailable)
	}
	cmd := exec.CommandContext(ctx, executable, "-f", "1", "-l", "1", path)
	cmd.Env = append(cmd.Environ(), "LC_ALL=C")
	output, err := cmd.Output()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err == nil {
		for _, line := range strings.Split(string(output), "\n") {
			if pages, ok := strings.CutPrefix(line, "Pages:"); ok {
				if n, e := strconv.Atoi(strings.TrimSpace(pages)); e == nil && n > 0 {
					return nil
				}
			}
		}
	}
	return fmt.Errorf("%w：PDF 无法打开或没有可读页面", errInvalidPaper)
}
