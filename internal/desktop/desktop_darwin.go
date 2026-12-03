//go:build darwin && !nogui

package desktop

import (
	"context"
	"os/exec"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

const nativeDesktopRenderer = "WKWebView"

func runDesktop(explicit string, port int) error {
	roots, err := rootRegistry()
	if err != nil {
		return err
	}
	h := &desktopHost{roots: roots}
	h.app = application.New(application.Options{Name: "Sci-Station", Description: "A local workspace for research conversations",
		OnShutdown: h.shutdown,
		ShouldQuit: func() bool {
			if h.drained.Load() {
				return true
			}
			if h.beginClosing() {
				prepareNativeQuit()
				go func() { h.session.shutdown(); h.drained.Store(true); h.app.Quit() }()
			}
			return false
		}, Mac: application.MacOptions{ApplicationShouldTerminateAfterLastWindowClosed: true}})
	choice, issue := roots.desktopInitial(explicit)
	options := application.WebviewWindowOptions{Hidden: true, Name: "Sci-Station", Title: "Sci-Station", Width: 1380, Height: 900, MinWidth: 900, MinHeight: 620,
		BackgroundColour: application.NewRGB(246, 247, 249), Mac: application.MacWindow{WebviewPreferences: application.MacWebviewPreferences{ApplicationNameForUserAgent: desktopUserAgent}}}
	if issue == nil && choice.dir != "" {
		var instance *workspaceInstance
		instance, issue = h.start(choice, port)
		if issue == nil {
			h.session.active = instance
			options.URL = instance.address + "/resume"
			options.Title = roots.windowTitle(instance)
		}
	}
	language := resolveInterfaceLanguage(h.session.active.interfaceChoice(), preferredSystemLanguage())
	if options.URL == "" {
		message := ""
		if issue != nil {
			message = issue.Error()
		}
		welcome, err := startWorkspaceWelcome(roots, language, message)
		if err != nil {
			return err
		}
		h.session.active = welcome
		options.URL = welcome.address + "/welcome"
	}
	h.window = h.app.Window.NewWithOptions(options)
	if h.session.active != nil {
		h.installPickers(h.session.active.api)
	}
	h.window.OnWindowEvent(events.Mac.WebViewDidFinishNavigation, func(*application.WindowEvent) {
		h.onNavigated()
	})
	configureNativeLaunch(h.app, h.window)
	h.menu(language, h.session.active.menuDestinations())
	h.app.Event.OnApplicationEvent(events.Mac.ApplicationDidBecomeActive, func(*application.ApplicationEvent) {
		go h.refreshMenu()
	})
	defer h.shutdown()
	return h.app.Run()
}

func installApplicationMenu(h *desktopHost, menu *application.Menu) {
	h.app.Menu.Set(menu)
}

func configureDesktopMaterials(h *desktopHost, host *apiServer) {
	configureMaterialDesktop(host, h.app, h.window, &h.panelMu)
}

func configureDesktopAppearance(*desktopHost, *apiServer) {}

func (h *desktopHost) presentRootWindow(next *workspaceInstance, title string) {
	application.InvokeAsync(func() { h.window.SetTitle(title); h.window.SetURL(next.address + "/resume") })
}

func (h *desktopHost) presentWelcomeWindow(welcome *workspaceInstance) {
	application.InvokeAsync(func() {
		h.window.SetTitle("Sci-Station")
		h.window.SetURL(welcome.address + "/welcome")
	})
}

func revealWorkspaceDirectory(dir string) error {
	return exec.Command("/usr/bin/open", "-R", dir).Run()
}

func (h *desktopHost) confirmDefaultStorage(ctx context.Context, language, message string) bool {
	action := interfaceText(language, "storageUseDefault")
	answer := make(chan bool, 1)
	panel := h.app.Dialog.Question().AttachToWindow(h.window).SetTitle(action).SetMessage(message)
	panel.AddButton(interfaceText(language, "storageCancel")).SetAsCancel().OnClick(func() { answer <- false })
	panel.AddButton(action).SetAsDefault().OnClick(func() { answer <- true })
	panel.Show()
	select {
	case confirmed := <-answer:
		return confirmed
	case <-ctx.Done():
		return false
	}
}
