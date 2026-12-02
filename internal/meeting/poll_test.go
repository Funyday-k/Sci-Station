package meeting

import (
	"context"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"scistation.local/desktop/internal/workspace"
)

func TestDiskRevisionChangesOnSameSizeReplacement(t *testing.T) {
	e := &Engine{dir: tempDir(t)}
	id := newID()
	path := filepath.Join(e.dir, id+".json")
	timestamp := time.Unix(1700000000, 0)
	write := func(content string) {
		t.Helper()
		if err := workspace.ManagedAtomicWrite(path, []byte(content)); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, timestamp, timestamp); err != nil {
			t.Fatal(err)
		}
	}
	revision := func() string {
		t.Helper()
		value, err := e.diskRevision(id)
		if err != nil {
			t.Fatal(err)
		}
		return value
	}

	write("saved revision 1")
	before := revision()
	if unchanged := revision(); unchanged != before {
		t.Fatalf("unchanged file produced a new revision: %q != %q", unchanged, before)
	}
	write("saved revision 2")
	if after := revision(); after == before {
		t.Fatalf("file replacement retained the same revision: %q", after)
	}
}

func TestRunningRoundWaitsForConcurrentJournalPublication(t *testing.T) {
	started := make(chan context.Context, 1)
	response := make(chan struct{})
	finish := sync.OnceFunc(func() { close(response) })
	model := func(ctx context.Context, _, _, _, _ string) (string, error) {
		started <- ctx
		select {
		case <-response:
			return say("The round completed."), nil
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}
	e, project := engine(t, model)
	t.Cleanup(func() {
		finish()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := e.Shutdown(ctx); err != nil {
			t.Error(err)
		}
	})
	other, err := New(e.dir, model, testSettings)
	if err != nil {
		t.Fatal(err)
	}
	session, err := createTestMeeting(e, "Concurrent journal update", project, "codex/main")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.Start(session.ID, "", "", 0); err != nil {
		t.Fatal(err)
	}
	var callCtx context.Context
	select {
	case callCtx = <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("model did not start")
	}

	path := filepath.Join(e.dir, session.ID+".json")
	staged := path + ".publishing"
	interrupted := false
	if err := other.locked(func() error {
		// Simulate a filesystem that cannot open the record while replacing
		// it. Readers must wait on the same cross-process lock as the writer.
		if err := workspace.ManagedRename(path, staged); err != nil {
			return err
		}
		select {
		case <-callCtx.Done():
			interrupted = true
		case <-time.After(250 * time.Millisecond):
			// The revision observer runs every 100 ms.
		}
		return workspace.ManagedRename(staged, path)
	}); err != nil {
		t.Fatal(err)
	}
	finish()
	session = settled(t, e, session.ID)
	turn := session.Rounds[0].Turns[0]
	if interrupted || session.Status != "ready" || turn.Status != "done" || turn.Text != "The round completed." {
		t.Fatalf("locked journal publication interrupted the round: status=%s turn=%+v", session.Status, turn)
	}
}
