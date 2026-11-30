package desktop

import (
	"context"
	"errors"
	"os/exec"
	"runtime"
)

var errNativeUnsupported = errors.New("此操作需要 macOS 或 Windows 桌面应用")

func supportedNativeDesktop() bool {
	return runtime.GOOS == "darwin" || runtime.GOOS == "windows"
}

func openNativePath(ctx context.Context, path string, reveal bool) error {
	switch runtime.GOOS {
	case "darwin":
		args := []string{path}
		if reveal {
			args = []string{"-R", path}
		}
		return exec.CommandContext(ctx, "/usr/bin/open", args...).Run()
	case "windows":
		return openWindowsPath(ctx, path, reveal)
	default:
		return errNativeUnsupported
	}
}

func openNativeText(path string) error {
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("/usr/bin/open", "-t", path).Run()
	case "windows":
		return openWindowsText(path)
	default:
		return errors.New("打开规则文件需要 macOS 或 Windows 桌面应用；可直接查看文件：" + path)
	}
}

func launchNativeApp(ctx context.Context, app string) error {
	switch runtime.GOOS {
	case "darwin":
		return exec.CommandContext(ctx, "/usr/bin/open", "-a", app).Run()
	case "windows":
		return startWindowsProgram(app)
	default:
		return errNativeUnsupported
	}
}
