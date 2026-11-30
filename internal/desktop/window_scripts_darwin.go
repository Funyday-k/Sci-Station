//go:build darwin && cgo && !nogui

package desktop

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework AppKit -framework WebKit
#include <stdlib.h>
void sciEvaluateWindowScript(void *window, const char *origin, const char *script);
*/
import "C"

import (
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// The workstation serves its own loopback documents, which don't initialize
// the Wails frontend runtime. Its queued ExecJS cannot deliver native window
// capabilities or menu commands to those pages.
func (h *desktopHost) evaluateWorkstationScript(current *workspaceInstance, script string) {
	origin, guarded, ok := workstationScript(current.address, script)
	if !ok {
		return
	}
	application.InvokeAsync(func() {
		native := h.window.NativeWindow()
		if native == nil {
			return
		}
		uiOrigin, js := C.CString(origin), C.CString(guarded)
		defer C.free(unsafe.Pointer(uiOrigin))
		defer C.free(unsafe.Pointer(js))
		C.sciEvaluateWindowScript(native, uiOrigin, js)
	})
}
