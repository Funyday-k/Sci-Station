//go:build windows && !nogui

package desktop

import (
	"context"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

const nativeDesktopRenderer = "WebView2"

func runDesktop(explicit string, port int) error {
	roots, err := rootRegistry()
	if err != nil {
		return err
	}
	h := &desktopHost{roots: roots}
	shouldQuit := func() bool { return h.drainWindowsSession(func() { h.app.Quit() }) }
	h.app = application.New(application.Options{Name: "Sci-Station", Description: "A local workspace for research conversations",
		OnShutdown:        h.shutdown,
		ShouldQuit:        shouldQuit,
		RawMessageHandler: h.handleWindowMessage,
		Windows:           application.WindowsOptions{AdditionalBrowserArgs: []string{"--user-agent=Mozilla/5.0 " + desktopUserAgent}},
	})
	choice, issue := roots.desktopInitial(explicit)
	options := application.WebviewWindowOptions{Hidden: true, Name: "Sci-Station", Title: "Sci-Station", Width: 1380, Height: 900, MinWidth: 900, MinHeight: 620,
		BackgroundColour: application.NewRGB(246, 247, 249),
		Permissions: map[application.PermissionType]application.Permission{
			application.PermissionMicrophone:    application.PermissionDeny,
			application.PermissionCamera:        application.PermissionDeny,
			application.PermissionGeolocation:   application.PermissionDeny,
			application.PermissionNotifications: application.PermissionDeny,
			application.PermissionClipboardRead: application.PermissionDeny,
		}}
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
	h.window.OnWindowEvent(events.Windows.WebViewNavigationCompleted, func(*application.WindowEvent) {
		go h.refreshMenuAfterNavigation()
	})
	// Intercept the title-bar close before Wails destroys the last window.
	// Both this path and Quit drain the workspace and then re-enter Quit.
	h.window.RegisterHook(events.Common.WindowClosing, func(event *application.WindowEvent) {
		if !shouldQuit() {
			event.Cancel()
		}
	})
	h.window.OnWindowEvent(events.Common.WindowFocus, func(*application.WindowEvent) {
		go h.refreshMenu()
	})
	configureNativeLaunch(h.app, h.window)
	h.menu(language, h.session.active.menuDestinations())
	defer h.shutdown()
	return h.app.Run()
}

func (h *desktopHost) drainWindowsSession(quit func()) bool {
	if h.drained.Load() {
		return true
	}
	if h.beginClosing() {
		go func() {
			h.session.shutdown()
			h.drained.Store(true)
			quit()
		}()
	}
	return false
}

func installApplicationMenu(h *desktopHost, menu *application.Menu) {
	if h.window != nil {
		h.window.SetMenu(menu)
	}
	h.app.Menu.Set(menu)
}

func configureDesktopMaterials(h *desktopHost, host *apiServer) {
	configureMaterialDesktop(host, h.app, h.window, &h.panelMu, h.currentLanguage, h.confirmQuestion)
}

func revealWorkspaceDirectory(dir string) error {
	return openWindowsPath(context.Background(), dir, true)
}

func resolveWindowsConfirmation(ctx context.Context, show func(onConfirm, onCancel func())) bool {
	if ctx.Err() != nil {
		return false
	}
	confirmed := false
	show(
		func() { confirmed = true },
		func() { confirmed = false },
	)
	return confirmed && ctx.Err() == nil
}

func (h *desktopHost) confirmDefaultStorage(ctx context.Context, language, message string) bool {
	return h.confirmQuestion(ctx, interfaceText(language, "storageUseDefaultQuestion"), message)
}

func (h *desktopHost) confirmQuestion(ctx context.Context, title, message string) bool {
	confirm, cancel := wailsWindowsQuestionButtons()
	return resolveWindowsConfirmation(ctx, func(onConfirm, onCancel func()) {
		panel := h.app.Dialog.Question().AttachToWindow(h.window).SetTitle(title).SetMessage(message)
		panel.AddButton(cancel).SetAsCancel().OnClick(onCancel)
		panel.AddButton(confirm).SetAsDefault().OnClick(onConfirm)
		panel.Show()
	})
}
