//go:build windows && !nogui

package desktop

import (
	"testing"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/sys/windows"
)

func TestWebViewPrefixMatchesPinnedWailsLayout(t *testing.T) {
	var prefix windowsWebViewPrefix
	var chromium chromiumPrefix
	if unsafe.Offsetof(prefix.parent) != 16 || unsafe.Offsetof(prefix.hwnd) != 24 || unsafe.Offsetof(prefix.chromium) != 104 {
		t.Fatalf("window prefix offsets parent=%d hwnd=%d chromium=%d", unsafe.Offsetof(prefix.parent), unsafe.Offsetof(prefix.hwnd), unsafe.Offsetof(prefix.chromium))
	}
	if unsafe.Offsetof(chromium.webview) != 48 {
		t.Fatalf("webview offset %d", unsafe.Offsetof(chromium.webview))
	}
}

func TestCurrentWindowWebViewRejectsMismatchedWindow(t *testing.T) {
	window := &application.WebviewWindow{}
	native := unsafe.Pointer(window)
	prefix := windowsWebViewPrefix{parent: window, hwnd: uintptr(native) + 1, chromium: unsafe.Pointer(window)}
	if webViewFromWindowMemory(unsafe.Pointer(&prefix), window, native) != nil {
		t.Fatal("hwnd mismatch still resolved a webview")
	}
	prefix.hwnd = uintptr(native)
	prefix.parent = nil
	if webViewFromWindowMemory(unsafe.Pointer(&prefix), window, native) != nil {
		t.Fatal("parent mismatch still resolved a webview")
	}
	if webViewFromWindowMemory(nil, window, native) != nil {
		t.Fatal("missing window memory resolved a webview")
	}
}

func TestExecuteScriptSlotSkipsForeignDocument(t *testing.T) {
	const secret = `window.sciStationCredentialSession="secret-bearer"`
	source := "https://evil.example/lab"
	var executed string
	var created int
	webview := newFakeWebView(&source, &executed, &created)
	loaded, err := webViewSource(webview)
	if err != nil || loaded != source {
		t.Fatalf("source = %q %v", loaded, err)
	}
	guarded, ok := authorizeWorkstationInjection("http://127.0.0.1:18765", secret, loaded, true, true)
	if ok {
		executeMainFrameScript(webview, guarded)
	}
	if executed != "" || created != 0 || ok {
		t.Fatalf("foreign document received %q created=%d ok=%v", executed, created, ok)
	}

	source = "http://127.0.0.1:18765/lab"
	loaded, err = webViewSource(webview)
	if err != nil {
		t.Fatal(err)
	}
	guarded, ok = authorizeWorkstationInjection("http://127.0.0.1:18765", secret, loaded, true, true)
	if !ok {
		t.Fatal("authorized origin rejected")
	}
	executeMainFrameScript(webview, guarded)
	if executed == "" || created != 0 {
		t.Fatalf("main frame script = %q document-created calls = %d", executed, created)
	}
}

var coTaskMemAlloc = windows.NewLazySystemDLL("ole32.dll").NewProc("CoTaskMemAlloc")

func newFakeWebView(source, executed *string, created *int) unsafe.Pointer {
	view := &fakeWebView{vtbl: &[40]uintptr{}, source: source, executed: executed, created: created}
	view.vtbl[webViewSourceSlot] = windows.NewCallback(fakeWebViewSource)
	view.vtbl[webViewDocumentCreatedSlot] = windows.NewCallback(fakeWebViewCreated)
	view.vtbl[webViewMainFrameScriptSlot] = windows.NewCallback(fakeWebViewExecute)
	return unsafe.Pointer(view)
}

type fakeWebView struct {
	vtbl     *[40]uintptr
	source   *string
	executed *string
	created  *int
}

func fakeWebViewSource(this, out uintptr) uintptr {
	view := (*fakeWebView)(unsafe.Pointer(this))
	text, err := windows.UTF16FromString(*view.source)
	if err != nil {
		return uintptr(windows.E_FAIL)
	}
	mem, _, _ := coTaskMemAlloc.Call(uintptr(len(text) * 2))
	if mem == 0 {
		return uintptr(windows.E_OUTOFMEMORY)
	}
	for i, value := range text {
		*(*uint16)(unsafe.Add(unsafe.Pointer(mem), i*2)) = value
	}
	*(*uintptr)(unsafe.Pointer(out)) = mem
	return uintptr(windows.S_OK)
}

func fakeWebViewCreated(this, _, _ uintptr) uintptr {
	view := (*fakeWebView)(unsafe.Pointer(this))
	*view.created++
	return uintptr(windows.S_OK)
}

func fakeWebViewExecute(this, script, _ uintptr) uintptr {
	view := (*fakeWebView)(unsafe.Pointer(this))
	*view.executed = windows.UTF16PtrToString((*uint16)(unsafe.Pointer(script)))
	return uintptr(windows.S_OK)
}
