//go:build windows && !nogui

package desktop

import (
	"context"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func configureMaterialDesktop(
	host *apiServer,
	app *application.App,
	window application.Window,
	pickerMu *sync.Mutex,
	currentLanguage func() string,
	confirm func(context.Context, string, string) bool,
) {
	actions := &projectMaterialActions{
		confirm: func(ctx context.Context, material materialLaunch) bool {
			title, detail := material.windowsConfirmation(currentLanguage())
			return confirm(ctx, title, detail)
		},
		pick: func() (string, error) {
			pickerMu.Lock()
			defer pickerMu.Unlock()
			return app.Dialog.OpenFile().AttachToWindow(window).
				CanChooseDirectories(true).CanChooseFiles(false).CanCreateDirectories(false).
				SetTitle("选择 Python 虚拟环境").SetMessage(`请选择包含可执行 Scripts\python.exe 的环境文件夹。`).
				SetButtonText("选择环境").PromptForSingleSelection()
		},
		launch: launchProjectMaterialWindows,
	}
	host.pickMu.Lock()
	host.materialActions = actions
	host.pickMu.Unlock()
}
