//go:build windows && !nogui

package desktop

import (
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func (h *desktopHost) handleWindowMessage(window application.Window, message string, source *application.OriginInfo) {
	if window != h.window || source == nil || (message != windowReadyMessage && !strings.HasPrefix(message, challengeReply)) {
		return
	}
	application.InvokeAsync(func() {
		h.session.mu.Lock()
		defer h.session.mu.Unlock()
		if h.closing.Load() {
			return
		}
		// The loopback UI doesn't load the Wails frontend runtime. Unblock
		// public ExecJS only after WebView2 identifies the active local page.
		h.windowDocument.handle(h.session.active, message, source.Origin, source.TopOrigin,
			func() { h.window.HandleMessage("wails:runtime:ready") }, h.window.ExecJS)
	})
}

func (h *desktopHost) evaluateWorkstationScript(current *workspaceInstance, script string) {
	application.InvokeAsync(func() {
		h.session.mu.Lock()
		defer h.session.mu.Unlock()
		if !h.closing.Load() && current == h.session.active {
			h.windowDocument.execute(current, script, h.window.ExecJS)
		}
	})
}
