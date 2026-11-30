//go:build windows && !nogui

package desktop

import (
	"errors"
	"syscall"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/sys/windows"
)

// The workstation serves its own loopback documents, which don't initialize
// the Wails frontend runtime. Queued ExecJS cannot deliver native window
// capabilities. Read this window's top-level WebView2 source and call
// ExecuteScript only when that document is still the authorized origin.
func evaluateWorkstationScript(window *application.WebviewWindow, address, script string) {
	origin, guarded, ok := workstationScript(address, script)
	if !ok || window == nil {
		return
	}
	application.InvokeAsync(func() {
		webview := currentWindowWebView(window)
		if webview == nil {
			return
		}
		loaded, err := webViewSource(webview)
		if err != nil || !loadedDocumentAllowed(loaded, origin) {
			return
		}
		executeMainFrameScript(webview, guarded)
	})
}

type wailsWindowProbe struct {
	options application.WebviewWindowOptions
	impl    [2]unsafe.Pointer
}

type windowsWebViewPrefix struct {
	requestCancellation      uintptr
	windowImpl               unsafe.Pointer
	parent                   *application.WebviewWindow
	hwnd                     uintptr
	menu                     uintptr
	currentlyOpenContextMenu uintptr
	ignoreDPIChangeResizing  bool
	isCurrentlyFullscreen    bool
	previousWindowStyle      uint32
	previousWindowExStyle    uint32
	previousWindowPlacement  windowPlacement
	chromium                 unsafe.Pointer
}

type windowPlacement struct {
	length, flags, showCmd uint32
	minX, minY             int32
	maxX, maxY             int32
	left, top, right, bot  int32
}

type chromiumPrefix struct {
	hwnd                   uintptr
	padLeft, padTop        int32
	padRight, padBottom    int32
	controller             unsafe.Pointer
	compositionController  unsafe.Pointer
	compositionController4 unsafe.Pointer
	webview                unsafe.Pointer
}

func currentWindowWebView(window *application.WebviewWindow) unsafe.Pointer {
	if window == nil || unsafe.Sizeof(uintptr(0)) != 8 {
		return nil
	}
	probe := (*wailsWindowProbe)(unsafe.Pointer(window))
	return webViewFromWindowMemory(probe.impl[1], window, window.NativeWindow())
}

func webViewFromWindowMemory(impl unsafe.Pointer, window *application.WebviewWindow, native unsafe.Pointer) unsafe.Pointer {
	if impl == nil || window == nil || native == nil {
		return nil
	}
	prefix := (*windowsWebViewPrefix)(impl)
	if prefix.parent != window || prefix.hwnd != uintptr(native) || prefix.chromium == nil {
		return nil
	}
	view := (*chromiumPrefix)(prefix.chromium).webview
	if view == nil || *(*unsafe.Pointer)(view) == nil {
		return nil
	}
	return view
}

func webViewProc(webview unsafe.Pointer, slot int) uintptr {
	vtbl := *(*unsafe.Pointer)(webview)
	return *(*uintptr)(unsafe.Add(vtbl, slot*int(unsafe.Sizeof(uintptr(0)))))
}

func webViewSource(webview unsafe.Pointer) (string, error) {
	var source *uint16
	hr, _, _ := syscall.SyscallN(webViewProc(webview, webViewSourceSlot), uintptr(webview), uintptr(unsafe.Pointer(&source)))
	if hr != 0 {
		return "", errors.New("webview source unavailable")
	}
	defer windows.CoTaskMemFree(unsafe.Pointer(source))
	return windows.UTF16PtrToString(source), nil
}

//go:uintptrescapes
func executeMainFrameScript(webview unsafe.Pointer, script string) {
	ptr, err := windows.UTF16PtrFromString(script)
	if err != nil {
		return
	}
	_, _, _ = syscall.SyscallN(webViewProc(webview, webViewMainFrameScriptSlot), uintptr(webview), uintptr(unsafe.Pointer(ptr)), 0)
}
