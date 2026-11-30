package research

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/windows"
)

//go:embed pdf-validation-windows.ps1
var windowsPDFValidationScript string

// Windows PowerShell projects Windows.Data.Pdf into .NET. Pass only the
// staged local filename on stdin. The script and executable path are fixed.
func validatePaperPDF(ctx context.Context, path string) error {
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, filepath.Join(system, "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", windowsPDFValidationScript)
	cmd.Stdin = strings.NewReader(path)
	cmd.Env = []string{"SystemRoot=" + filepath.Dir(system), "PATH=" + system}
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	cmd.WaitDelay = time.Second
	err = cmd.Run()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err == nil {
		return nil
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() == 2 {
		return fmt.Errorf("%w：PDF 无法打开或没有可读页面", errInvalidPaper)
	}
	return fmt.Errorf("%w：Windows PDF 服务无法验证此文件", errPDFReaderUnavailable)
}
