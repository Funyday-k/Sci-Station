package desktop

import (
	"sync"
	"sync/atomic"
)

type desktopLifecycle struct {
	closing atomic.Bool

	dispatchMu   sync.Mutex
	dispatchMenu func(func()) // installed after the first native navigation
	menuRevision atomic.Uint64
}

func (l *desktopLifecycle) beginClosing() bool {
	l.dispatchMu.Lock()
	defer l.dispatchMu.Unlock()
	l.dispatchMenu = nil
	return !l.closing.Swap(true)
}

func (l *desktopLifecycle) menuWindowNavigated(dispatch func(func()), readMenu func() func()) {
	l.dispatchMu.Lock()
	if !l.closing.Load() {
		l.dispatchMenu = dispatch
	}
	l.dispatchMu.Unlock()
	// Read the current workspace even if its last notification preceded startup.
	l.updateMenu(readMenu)
}

func (l *desktopLifecycle) updateMenu(readMenu func() func()) {
	l.dispatchMu.Lock()
	if l.dispatchMenu == nil {
		l.dispatchMu.Unlock()
		return
	}
	revision := l.menuRevision.Add(1)
	l.dispatchMu.Unlock()

	apply := readMenu()

	// Serialize the enqueue with shutdown, without holding the lock during I/O.
	l.dispatchMu.Lock()
	defer l.dispatchMu.Unlock()
	if l.dispatchMenu != nil && l.menuRevision.Load() == revision {
		l.dispatchMenu(func() {
			if !l.closing.Load() && l.menuRevision.Load() == revision {
				apply()
			}
		})
	}
}
