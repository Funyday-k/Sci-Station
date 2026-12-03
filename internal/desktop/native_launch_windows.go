//go:build windows && !nogui

package desktop

import (
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// configureNativeLaunch shows the real WebView2 window after its first
// navigation. The window is created hidden so the shell does not flash an
// empty frame. There is no second desktop server behind this window.
func (h *desktopHost) configureNativeLaunch(beforeShow func()) {
	var first sync.Once
	h.window.OnWindowEvent(events.Windows.WebViewNavigationCompleted, func(*application.WindowEvent) {
		first.Do(func() {
			h.invokeWhileOpen(func() {
				beforeShow()
				h.window.Show().Focus()
			})
		})
	})
}
