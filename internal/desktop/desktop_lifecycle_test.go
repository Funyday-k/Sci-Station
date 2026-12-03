package desktop

import "testing"

func TestNativeMenuRefreshLifecycle(t *testing.T) {
	var lifecycle desktopLifecycle
	var queued []func()
	dispatch := func(update func()) { queued = append(queued, update) }
	var workspace, menu string
	reads := 0
	readMenu := func() func() {
		reads++
		current := workspace
		return func() { menu = current }
	}

	workspace = "en"
	lifecycle.updateMenu(readMenu)
	workspace = "zh-Hans"
	lifecycle.updateMenu(readMenu)
	if reads != 0 || len(queued) != 0 {
		t.Fatal("workspace notification reached the native menu before startup")
	}
	lifecycle.menuWindowNavigated(dispatch, readMenu)
	if reads != 1 || len(queued) != 1 {
		t.Fatal("first navigation did not schedule a fresh read of the workspace")
	}
	queued[0]()
	if menu != "zh-Hans" {
		t.Fatalf("first menu used %q, want latest workspace language", menu)
	}

	workspace = "en"
	lifecycle.updateMenu(readMenu)
	workspace = "system"
	lifecycle.updateMenu(readMenu)
	if len(queued) != 3 {
		t.Fatal("running window did not receive its menu update")
	}
	queued[2]()
	queued[1]()
	if menu != "system" {
		t.Fatal("older callback replaced the current workspace language")
	}

	workspace = "zh-Hans"
	lifecycle.updateMenu(readMenu)
	if len(queued) != 4 {
		t.Fatal("expected a pending main-thread callback at shutdown")
	}
	lifecycle.beginClosing()
	queued[3]()
	lifecycle.updateMenu(readMenu)
	lifecycle.menuWindowNavigated(dispatch, readMenu)
	if reads != 4 || len(queued) != 4 || menu != "system" {
		t.Fatalf("shutdown allowed a menu update: reads=%d queued=%d menu=%q", reads, len(queued), menu)
	}
}

func TestNativeMenuRefreshStopsDuringWorkspaceRead(t *testing.T) {
	var lifecycle desktopLifecycle
	// Stop while another notification is reading workspace state off-thread.
	reading, resume, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		lifecycle.menuWindowNavigated(func(func()) {
			t.Error("dispatched to the native window after shutdown")
		}, func() func() {
			close(reading)
			<-resume
			return func() {}
		})
	}()
	<-reading
	lifecycle.beginClosing()
	close(resume)
	<-done
}
