//go:build darwin && !nogui

package desktop

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func configureMaterialDesktop(host *apiServer, app *application.App, window application.Window, pickerMu *sync.Mutex) {
	actions := &projectMaterialActions{
		confirm: func(ctx context.Context, material materialLaunch) bool {
			result := make(chan bool, 1)
			dialog := app.Dialog.Question().AttachToWindow(window).
				SetTitle(materialConfirmationTitle(material.action)).SetMessage(material.confirmationDetails("工作目录"))
			dialog.AddButton("取消").SetAsCancel().OnClick(func() { result <- false })
			dialog.AddButton("继续").OnClick(func() { result <- true })
			dialog.Show()
			select {
			case confirmed := <-result:
				return confirmed
			case <-ctx.Done():
				return false
			}
		},
		pick: func() (string, error) {
			pickerMu.Lock()
			defer pickerMu.Unlock()
			return app.Dialog.OpenFile().AttachToWindow(window).
				CanChooseDirectories(true).CanChooseFiles(false).CanCreateDirectories(false).
				SetTitle("选择 Python 虚拟环境").SetMessage("请选择包含可执行 bin/python 的环境文件夹。").
				SetButtonText("选择环境").PromptForSingleSelection()
		},
		launch: launchProjectMaterial,
	}
	host.pickMu.Lock()
	host.materialActions = actions
	host.pickMu.Unlock()
}

func materialConfirmationTitle(action string) string {
	switch action {
	case "reveal":
		return "在 Finder 中打开"
	case "editor":
		return "在 VS Code 中打开"
	case "open":
		return "在默认应用中打开"
	case "create-venv":
		return "在终端创建 Python 虚拟环境"
	case "run-editor":
		return "准备 VS Code Python 任务"
	default:
		return "在终端运行 Python 文件"
	}
}

func launchProjectMaterial(ctx context.Context, m materialLaunch) error {
	path := m.project
	if m.file != "" {
		path = m.file
	}
	switch m.action {
	case "reveal":
		if m.file != "" {
			return openMaterialApplication(ctx, "-R", path)
		}
		return openMaterialApplication(ctx, "-b", "com.apple.finder", path)
	case "open":
		return openMaterialApplication(ctx, path)
	case "editor":
		return openMaterialVSCode(ctx, path)
	case "run-terminal", "create-venv":
		name, err := stageMaterialCommand(m)
		if err != nil {
			return err
		}
		if err := openMaterialApplication(ctx, "-b", "com.apple.Terminal", name); err != nil {
			_ = os.Remove(name)
			return err
		}
		return nil
	case "run-editor":
		name, err := stageMaterialVSCodeWorkspace(m)
		if err != nil {
			return err
		}
		if err := openMaterialVSCode(ctx, name, m.file); err != nil {
			_ = os.RemoveAll(filepath.Dir(name))
			return err
		}
		return nil
	default:
		return errors.New("未知的材料操作")
	}
}

func openMaterialApplication(ctx context.Context, args ...string) error {
	output, err := exec.CommandContext(ctx, "/usr/bin/open", args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("无法打开所选应用：%s", strings.TrimSpace(string(output)))
	}
	return nil
}

func openMaterialVSCode(ctx context.Context, paths ...string) error {
	for _, bundle := range []string{"com.microsoft.VSCode", "com.microsoft.VSCodeInsiders", "com.vscodium", "com.visualstudio.code.oss"} {
		args := append([]string{"-b", bundle}, paths...)
		if err := openMaterialApplication(ctx, args...); err == nil {
			return nil
		}
	}
	return errors.New("未找到可打开项目的 VS Code 或 VSCodium")
}

func materialShellQuote(path string) string {
	return "'" + strings.ReplaceAll(path, "'", "'\\''") + "'"
}

func stageMaterialCommand(m materialLaunch) (string, error) {
	command := "cd -- " + materialShellQuote(filepath.Dir(m.file)) + " && " +
		materialShellQuote(m.interpreter) + " " + materialShellQuote(m.file)
	if m.action == "create-venv" {
		command = "cd -- " + materialShellQuote(m.project) +
			" && /bin/mkdir -- .venv && " + materialShellQuote(m.interpreter) + " -m venv .venv"
	}
	script := "#!/bin/zsh\n/bin/rm -f -- \"$0\"\n" + command +
		"\nexit_code=$?\nprintf '\\nPython exited with status %s. Press Return to close.\\n' \"$exit_code\"\nread -r _\nexit \"$exit_code\"\n"
	file, err := os.CreateTemp("", "scistation-python-*.command")
	if err != nil {
		return "", err
	}
	name := file.Name()
	if _, err = file.WriteString(script); err == nil {
		err = file.Chmod(0700)
	}
	closeErr := file.Close()
	if err != nil || closeErr != nil {
		_ = os.Remove(name)
		return "", errors.Join(err, closeErr)
	}
	return name, nil
}
