//go:build windows && !nogui

package desktop

import (
	"context"
	"errors"
	"log"
	"sync"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/wailsapp/wails/v3/pkg/w32"
	"scistation.local/desktop/web"
)

const nativeDesktopRenderer = "WebView2"

func runDesktop(explicit string, port int) error {
	var startupErrorOnce sync.Once
	reportOnce := func(err error) {
		if err == nil {
			return
		}
		startupErrorOnce.Do(func() {
			language := resolveInterfaceLanguage("system", preferredSystemLanguage())
			reportWindowsStartupError(language, err)
		})
	}
	err := runDesktopHost(explicit, port, reportOnce)
	if err != nil {
		reportOnce(err)
	}
	return err
}

func windowsAppIcon() []byte {
	data, err := web.Assets.ReadFile("static/roundtable-mark.png")
	if err != nil {
		return nil
	}
	return data
}

func windowsBackgroundColour(dark bool) application.RGBA {
	r, g, b := windowsCanvasRGB(dark)
	return application.NewRGB(r, g, b)
}

func windowsThemeForDarkMode(dark bool) application.Theme {
	if dark {
		return application.Dark
	}
	return application.Light
}

func (h *desktopHost) handleWindowsHostError(err error, reportStartupError func(error)) {
	if err == nil || h.closing.Load() {
		return
	}
	// Wails routes both fatal errors (from (*Chromium).errorCallback or
	// (*App).handleFatalError, which wraps *application.FatalError and then
	// calls os.Exit(1)) and recoverable host errors (from (*App).handleError,
	// e.g. display enumeration or drag-drop errors) here.
	var fatalErr *application.FatalError
	fatal := errors.As(err, &fatalErr)
	if !fatal {
		switch classifyWindowsHostErrorStack() {
		case windowsHostErrorFatalChromium:
			fatal = true
		case windowsHostErrorRecoverableApp:
			fatal = false
		default:
			fatal = !h.webviewReady.Load() && isFatalWebView2Error(err)
		}
	}
	if !fatal {
		log.Printf("windows desktop error: %v", err)
		return
	}
	h.shutdown()
	if reportStartupError != nil {
		reportStartupError(err)
	}
}

func runDesktopHost(explicit string, port int, reportStartupError func(error)) error {
	if !hasWebView2Runtime() {
		return errWebView2RuntimeMissing
	}
	roots, err := rootRegistry()
	if err != nil {
		return err
	}
	h := &desktopHost{roots: roots}
	shouldQuit := func() bool { return h.drainWindowsSession(func() { h.app.Quit() }) }
	h.app = application.New(application.Options{Name: "Sci-Station", Description: "A local workspace for research conversations",
		Icon:              windowsAppIcon(),
		OnShutdown:        h.shutdown,
		ShouldQuit:        shouldQuit,
		ErrorHandler:      func(err error) { h.handleWindowsHostError(err, reportStartupError) },
		RawMessageHandler: h.handleWindowMessage,
		Windows: application.WindowsOptions{
			AdditionalBrowserArgs: []string{"--user-agent=Mozilla/5.0 " + desktopUserAgent},
			WndProcInterceptor: func(_ uintptr, msg uint32, wParam, _ uintptr) (uintptr, bool) {
				if shouldSyncWindowsAppearanceMessage(msg, wParam) {
					go h.syncActiveWindowAppearance()
				}
				return 0, false
			},
		},
	})
	choice, issue := roots.desktopInitial(explicit)
	options := application.WebviewWindowOptions{Hidden: true, Name: "Sci-Station", Title: "Sci-Station", Width: 1380, Height: 900, MinWidth: 900, MinHeight: 620,
		BackgroundColour: windowsBackgroundColour(false),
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
	initialInstance := h.session.active
	initialAppearance := initialInstance.appearanceChoice()
	_, _, _, r, g, b := resolveWindowsWindowAppearance(initialAppearance)
	options.BackgroundColour = application.NewRGB(r, g, b)
	// Always initialize Wails with Light so Wails does not retain an immutable
	// internal dark menubarTheme that re-applies a dark menu brush after live
	// switches to Light or High Contrast. WebViewNavigationCompleted applies the
	// exact title bar, menu theme, and menu brush once WebView2's controller is
	// initialized and before the hidden window is shown.
	options.Windows.Theme = application.Light
	h.window = h.app.Window.NewWithOptions(options)
	if h.session.active != nil {
		h.installPickers(h.session.active.api)
	}
	h.app.Event.OnApplicationEvent(events.Windows.ApplicationStarted, func(*application.ApplicationEvent) {
		h.appReady.Store(true)
	})
	h.app.Event.OnApplicationEvent(events.Windows.SystemThemeChanged, func(*application.ApplicationEvent) {
		go h.syncActiveWindowAppearance()
	})
	h.window.OnWindowEvent(events.Windows.WebViewNavigationCompleted, func(*application.WindowEvent) {
		h.appReady.Store(true)
		h.webviewReady.Store(true)
		go h.refreshMenuAfterNavigation()
		go h.syncActiveWindowAppearance()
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
		go h.syncActiveWindowAppearance()
	})
	h.configureNativeLaunch(func() {
		h.appReady.Store(true)
		h.webviewReady.Store(true)
		h.session.mu.Lock()
		current := h.session.active
		h.session.mu.Unlock()
		switch {
		case current != nil && current.api != nil:
			h.applyWindowsAppearanceChoice(current.appearanceChoice())
		case current == initialInstance:
			h.applyWindowsAppearanceChoice(initialAppearance)
		default:
			h.applyWindowsAppearanceChoice("system")
		}
	})
	h.menu(language, h.session.active.menuDestinations())
	defer func() {
		h.shutdown()
		// Wails runs OnShutdown before it closes the windows using this brush.
		deleteWindowsGDIObject(h.menuDarkBrush.Swap(0))
	}()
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
		h.applyCurrentMenuBarBrush()
	}
	h.app.Menu.Set(menu)
}

func configureDesktopMaterials(h *desktopHost, host *apiServer) {
	configureMaterialDesktop(host, h.app, h.window, &h.panelMu, h.currentLanguage, h.confirmQuestion)
}

func configureDesktopAppearance(h *desktopHost, host *apiServer) {
	if host == nil {
		return
	}
	host.pickMu.Lock()
	host.onAppearanceChanged = func(string) {
		h.applyWindowAppearanceForAPI(host)
	}
	host.pickMu.Unlock()
}

// Window event and workspace goroutines enqueue on the same side of the
// shutdown boundary as native menus, including after a slow settings read.
func (h *desktopHost) invokeWhileOpen(apply func()) {
	h.dispatchMu.Lock()
	defer h.dispatchMu.Unlock()
	if !h.closing.Load() {
		application.InvokeAsync(func() {
			if !h.closing.Load() {
				apply()
			}
		})
	}
}

func (h *desktopHost) presentRootWindow(next *workspaceInstance, title string) {
	targetURL := next.address + "/resume"
	if next.api != nil {
		h.appearanceUpdate.Add(1)
		h.invokeWhileOpen(func() {
			h.session.mu.Lock()
			active := h.session.active == next
			h.session.mu.Unlock()
			if !active || h.window == nil {
				return
			}
			// Always apply the destination workspace's current theme before navigating,
			// even if an unrelated focus or theme event advanced appearanceUpdate.
			h.applyWindowsAppearanceChoice(next.appearanceChoice())
			h.window.SetTitle(title)
			h.window.SetURL(targetURL)
		})
		return
	}
	h.appearanceUpdate.Add(1)
	go func() {
		appearance := next.appearanceChoice()
		h.invokeWhileOpen(func() {
			h.session.mu.Lock()
			active := h.session.active == next
			h.session.mu.Unlock()
			if !active || h.window == nil {
				return
			}
			h.applyWindowsAppearanceChoice(appearance)
			h.window.SetTitle(title)
			h.window.SetURL(targetURL)
		})
	}()
}

func (h *desktopHost) presentWelcomeWindow(welcome *workspaceInstance) {
	h.appearanceUpdate.Add(1)
	h.invokeWhileOpen(func() {
		h.session.mu.Lock()
		active := h.session.active == welcome
		h.session.mu.Unlock()
		if !active || h.window == nil {
			return
		}
		h.applyWindowsAppearanceChoice("system")
		h.window.SetTitle("Sci-Station")
		h.window.SetURL(welcome.address + "/welcome")
	})
}

func (h *desktopHost) syncActiveWindowAppearance() {
	if h.closing.Load() || !h.appReady.Load() || !h.webviewReady.Load() || h.window == nil {
		return
	}
	h.session.mu.Lock()
	current := h.session.active
	ticket := h.appearanceUpdate.Add(1)
	h.session.mu.Unlock()
	appearance := current.appearanceChoice()
	h.scheduleWindowsAppearance(ticket, current, appearance)
}

func (h *desktopHost) applyWindowAppearanceForAPI(host *apiServer) {
	if h.closing.Load() || !h.appReady.Load() || !h.webviewReady.Load() || h.window == nil {
		return
	}
	h.session.mu.Lock()
	current := h.session.active
	if current == nil || current.api != host {
		h.session.mu.Unlock()
		return
	}
	ticket := h.appearanceUpdate.Add(1)
	h.session.mu.Unlock()
	h.scheduleWindowsAppearance(ticket, current, current.appearanceChoice())
}

func (h *desktopHost) scheduleWindowsAppearance(ticket uint64, expected *workspaceInstance, fetchedAppearance string) {
	h.invokeWhileOpen(func() {
		h.session.mu.Lock()
		active := h.session.active == expected
		h.session.mu.Unlock()
		if !active || h.window == nil || h.appearanceUpdate.Load() != ticket {
			return
		}
		appearance := fetchedAppearance
		if expected != nil && expected.api != nil {
			appearance = expected.appearanceChoice()
		}
		h.applyWindowsAppearanceChoice(appearance)
	})
}

var windowsNativeWindowHandle = func(w *application.WebviewWindow) uintptr {
	return uintptr(w.NativeWindow())
}

// applyWindowsAppearanceChoice must run on the Windows UI thread.
func (h *desktopHost) applyWindowsAppearanceChoice(appearance string) {
	if h.window == nil || !h.webviewReady.Load() {
		// Wails' Chromium.SetBackgroundColour dereferences ICoreWebView2Controller
		// without a nil check. Defer appearance updates until WebView2 finishes
		// initializing (WebViewNavigationCompleted sets webviewReady before Show).
		return
	}
	hwnd := windowsNativeWindowHandle(h.window)
	if hwnd == 0 {
		// Do not cache appliedTheme before Wails creates the HWND, otherwise a
		// later retry with a valid HWND would skip DWM and menu brush updates.
		return
	}
	dark, highContrast, systemDark, r, g, b := resolveWindowsWindowAppearance(appearance)
	desired := encodeWindowsThemeState(dark, highContrast, systemDark, r, g, b)
	if h.appliedTheme.Swap(desired) == desired {
		return
	}
	replaceWindowsBackgroundBrush(hwnd, func() {
		h.window.SetBackgroundColour(application.NewRGB(r, g, b))
	})
	if highContrast {
		_ = setWindowsWindowDarkTitleBar(hwnd, false)
		w32.SetMenuTheme(hwnd, false)
		h.applyWindowsMenuBarBrush(hwnd, false)
		return
	}
	_ = setWindowsWindowDarkTitleBar(hwnd, dark)
	w32.SetMenuTheme(hwnd, dark)
	// Match Wails' readability rule: only paint a dark native menu background
	// when Windows' process-level app theme policy is dark.
	h.applyWindowsMenuBarBrush(hwnd, dark && systemDark)
}

func (h *desktopHost) applyCurrentMenuBarBrush() {
	if h.window == nil {
		return
	}
	state := h.appliedTheme.Load()
	if state == 0 {
		return
	}
	dark := state&(1<<1) != 0
	highContrast := state&(1<<2) != 0
	systemDark := state&(1<<3) != 0
	h.applyWindowsMenuBarBrush(uintptr(h.window.NativeWindow()), !highContrast && dark && systemDark)
}

func (h *desktopHost) applyWindowsMenuBarBrush(hwnd uintptr, darkMenu bool) {
	hmenu := getWindowsMenu(hwnd)
	if hmenu == 0 {
		return
	}
	var brush w32.HBRUSH
	if darkMenu {
		raw := h.menuDarkBrush.Load()
		if raw == 0 {
			raw = createWindowsSolidBrush(33, 33, 33)
			if raw != 0 && !h.menuDarkBrush.CompareAndSwap(0, raw) {
				deleteWindowsGDIObject(raw)
				raw = h.menuDarkBrush.Load()
			}
		}
		brush = w32.HBRUSH(raw)
	}
	var mi w32.MENUINFO
	mi.CbSize = uint32(unsafe.Sizeof(mi))
	mi.FMask = w32.MIIM_BACKGROUND | w32.MIIM_APPLYTOSUBMENUS
	mi.HbrBack = brush
	w32.SetMenuInfo(w32.HMENU(hmenu), &mi)
	w32.DrawMenuBar(hwnd)
	w32.InvalidateRect(hwnd, nil, true)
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
