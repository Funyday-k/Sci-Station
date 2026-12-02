//go:build windows && !nogui

package desktop

import (
	"context"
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
