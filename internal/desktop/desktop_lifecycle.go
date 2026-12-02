package desktop

import (
	"sync"
	"sync/atomic"
)

type desktopLifecycle struct {
	closing atomic.Bool

	menuMu       sync.Mutex
	dispatchMenu func(func()) // installed after the first native navigation
	menuRevision atomic.Uint64
}

func (l *desktopLifecycle) beginClosing() bool {
	l.menuMu.Lock()
	defer l.menuMu.Unlock()
	l.dispatchMenu = nil
	return !l.closing.Swap(true)
}

func (l *desktopLifecycle) menuWindowNavigated(dispatch func(func()), readMenu func() func()) {
	l.menuMu.Lock()
	if !l.closing.Load() {
		l.dispatchMenu = dispatch
	}
	l.menuMu.Unlock()
	// Read the current workspace even if its last notification preceded startup.
	l.updateMenu(readMenu)
}

func (l *desktopLifecycle) updateMenu(readMenu func() func()) {
	l.menuMu.Lock()
	if l.dispatchMenu == nil {
		l.menuMu.Unlock()
		return
	}
	revision := l.menuRevision.Add(1)
	l.menuMu.Unlock()

	apply := readMenu()

	// Serialize the enqueue with shutdown, without holding the lock during I/O.
	l.menuMu.Lock()
	defer l.menuMu.Unlock()
	if l.dispatchMenu != nil && l.menuRevision.Load() == revision {
		l.dispatchMenu(func() {
			if !l.closing.Load() && l.menuRevision.Load() == revision {
				apply()
			}
		})
	}
}
