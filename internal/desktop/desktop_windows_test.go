//go:build windows && !nogui

package desktop

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestWindowCloseDrainsBeforeAllowingQuit(t *testing.T) {
	h := new(desktopHost)
	h.session.draining.Add(1)
	var attempts atomic.Uint32
	done := make(chan struct{}, 1)
	quit := func() {
		attempts.Add(1)
		done <- struct{}{}
	}
	if h.drainWindowsSession(quit) || h.drainWindowsSession(quit) || !h.closing.Load() || h.drained.Load() {
		t.Fatal("closing and Quit must both defer while a workspace operation is active")
	}
	h.session.draining.Done()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("window never retried Quit after workspace shutdown")
	}
	if !h.drainWindowsSession(quit) || attempts.Load() != 1 {
		t.Fatal("drained window must allow final Quit without launching another drain")
	}
}

func TestWindowsConfirmQuestionDoesNotBlockWhenDismissed(t *testing.T) {
	if !resolveWindowsConfirmation(context.Background(), func(onConfirm, _ func()) { onConfirm() }) {
		t.Fatal("confirm callback should return true")
	}
	if resolveWindowsConfirmation(context.Background(), func(_, onCancel func()) { onCancel() }) {
		t.Fatal("cancel callback should return false")
	}

	// Dismissing the native MessageBox without matching either callback must fail
	// closed immediately rather than deadlocking while holding h.panelMu.
	done := make(chan bool, 1)
	go func() {
		done <- resolveWindowsConfirmation(context.Background(), func(_, _ func()) {})
	}()
	select {
	case got := <-done:
		if got {
			t.Fatal("dismissed dialog without callback must return false")
		}
	case <-time.After(time.Second):
		t.Fatal("resolveWindowsConfirmation blocked when neither callback fired")
	}

	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	called := false
	if resolveWindowsConfirmation(canceled, func(onConfirm, _ func()) {
		called = true
		onConfirm()
	}) {
		t.Fatal("canceled context must return false")
	}
	if called {
		t.Fatal("canceled context must not open dialog")
	}

	ctx2, cancel2 := context.WithCancel(context.Background())
	if resolveWindowsConfirmation(ctx2, func(onConfirm, _ func()) {
		cancel2()
		onConfirm()
	}) {
		t.Fatal("context canceled while dialog was open must return false")
	}
}

func TestWindowsAppIconAndThemeMapping(t *testing.T) {
	icon := windowsAppIcon()
	if len(icon) < 8 || !bytes.Equal(icon[:8], []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}) {
		t.Fatalf("windowsAppIcon did not return embedded PNG bytes (len=%d)", len(icon))
	}
	if got := windowsThemeForDarkMode(true); got != application.Dark {
		t.Fatalf("dark theme = %v, want application.Dark", got)
	}
	if got := windowsThemeForDarkMode(false); got != application.Light {
		t.Fatalf("light theme = %v, want application.Light", got)
	}
	darkBG := windowsBackgroundColour(true)
	if darkBG.Red != 27 || darkBG.Green != 29 || darkBG.Blue != 33 {
		t.Fatalf("dark background = %+v, want RGB(27,29,33)", darkBG)
	}
	lightBG := windowsBackgroundColour(false)
	if lightBG.Red != 247 || lightBG.Green != 247 || lightBG.Blue != 248 {
		t.Fatalf("light background = %+v, want RGB(247,247,248)", lightBG)
	}
}

func TestWindowsAppearanceReadinessAndAttachedWorkspace(t *testing.T) {
	// Appearance updates before App.Run marks appReady or before WebView2
	// initializes its controller (webviewReady) must be safe no-ops so Wails
	// never invokes SetBackgroundColour on a nil ICoreWebView2Controller.
	origHandle := windowsNativeWindowHandle
	var handleLookups int
	windowsNativeWindowHandle = func(*application.WebviewWindow) uintptr {
		handleLookups++
		return 0
	}
	t.Cleanup(func() { windowsNativeWindowHandle = origHandle })

	h := new(desktopHost)
	api := &apiServer{}
	staleAPI := &apiServer{}
	h.window = new(application.WebviewWindow)
	h.session.active = &workspaceInstance{api: api}
	h.applyWindowAppearanceForAPI(api)
	h.syncActiveWindowAppearance()
	h.appReady.Store(true)
	h.appearanceUpdate.Store(7)
	h.applyWindowAppearanceForAPI(api)
	h.syncActiveWindowAppearance()
	h.applyWindowsAppearanceChoice("dark")
	if handleLookups != 0 {
		t.Fatalf("pre-webviewReady appearance update queried native window %d times, want 0", handleLookups)
	}
	if got := h.appearanceUpdate.Load(); got != 7 {
		t.Fatalf("pre-webviewReady appearance update mutated ticket: got %d want 7", got)
	}
	if got := h.appliedTheme.Load(); got != 0 {
		t.Fatalf("pre-webviewReady appearance update cached appliedTheme: got %d want 0", got)
	}

	// Once WebView2 is ready, direct appearance updates reach the native window
	// check and a late settings callback from a previous workspace must still
	// not invalidate an active appearanceUpdate ticket.
	h.webviewReady.Store(true)
	h.applyWindowsAppearanceChoice("dark")
	if handleLookups != 1 {
		t.Fatalf("post-webviewReady appearance update queried native window %d times, want 1", handleLookups)
	}
	h.applyWindowAppearanceForAPI(staleAPI)
	if got := h.appearanceUpdate.Load(); got != 7 {
		t.Fatalf("stale workspace callback mutated appearanceUpdate ticket: got %d want 7", got)
	}

	// Recoverable Wails host errors must not close the workspace session or invoke
	// the fatal startup error dialog.
	closed := false
	reported := 0
	h.session.active = &workspaceInstance{api: api, close: func() { closed = true }}
	h.handleWindowsHostError(errors.New("display enumeration failed"), func(error) { reported++ })
	if closed || h.session.closed || reported != 0 {
		t.Fatalf("recoverable error shut down workspace: closed=%v sessionClosed=%v reported=%d", closed, h.session.closed, reported)
	}

	// Even a WebView2 error after the first navigation completes must not kill the workspace.
	h.webviewReady.Store(true)
	h.handleWindowsHostError(errors.New("error calling Webview2Loader: late"), func(error) { reported++ })
	if closed || h.session.closed || reported != 0 {
		t.Fatalf("post-ready error shut down workspace: closed=%v sessionClosed=%v reported=%d", closed, h.session.closed, reported)
	}

	// A confirmed fatal WebView2 startup failure (including a raw COM HRESULT like
	// E_FAIL 0x80004005 from controller creation) before first navigation must close
	// the workspace and invoke the startup dialog reporter.
	h.webviewReady.Store(false)
	h.handleWindowsHostError(syscall.Errno(0x80004005), func(error) { reported++ })
	if !closed || !h.session.closed || !h.closing.Load() || reported != 1 {
		t.Fatalf("fatal COM HRESULT startup error did not shut down and report: closed=%v sessionClosed=%v reported=%d", closed, h.session.closed, reported)
	}
	// A settings read that finishes after shutdown must not enqueue on the
	// destroyed Wails dispatcher. This fixture never starts one.
	h.scheduleWindowsAppearance(h.appearanceUpdate.Load(), nil, "light")

	// A Wails *application.FatalError (emitted by App.handleFatalError right before
	// os.Exit(1)) must always shut down and report, even after webviewReady.
	h2 := new(desktopHost)
	closed2 := false
	reported2 := 0
	h2.webviewReady.Store(true)
	h2.session.active = &workspaceInstance{api: api, close: func() { closed2 = true }}
	h2.handleWindowsHostError(&application.FatalError{}, func(error) { reported2++ })
	if !closed2 || !h2.session.closed || reported2 != 1 {
		t.Fatalf("application.FatalError did not shut down and report: closed=%v sessionClosed=%v reported=%d", closed2, h2.session.closed, reported2)
	}

	// An attached headless workspace (api == nil) resolves live preference changes over HTTP.
	var current atomic.Value
	current.Store("dark")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/studio/settings" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"appearance":"` + current.Load().(string) + `"}`))
	}))
	defer srv.Close()

	attached := &workspaceInstance{address: srv.URL}
	if got := attached.appearanceChoice(); got != "dark" {
		t.Fatalf("attached initial appearanceChoice = %q, want dark", got)
	}
	current.Store("light")
	if got := attached.appearanceChoice(); got != "light" {
		t.Fatalf("attached updated appearanceChoice = %q, want light", got)
	}
}
