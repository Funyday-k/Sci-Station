//go:build windows && !nogui

package desktop

import (
	"sync/atomic"
	"testing"
	"time"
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
