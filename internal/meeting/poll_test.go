package meeting

import (
	"os"
	"path/filepath"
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
