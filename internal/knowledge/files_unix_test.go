//go:build unix

package knowledge

import (
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"
)

func TestKnowledgeFilesRejectSpecialEntries(t *testing.T) {
	f := knowledgeFilesFixture(t, nil)
	if err := f.write("knowledge/atoms/ordinary.md", nil, false); err != nil {
		t.Fatal(err)
	}
	const rel = "knowledge/atoms/pipe.md"
	if err := unix.Mkfifo(filepath.Join(f.root, filepath.FromSlash(rel)), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := f.read(rel); !isUnsafePath(err) {
		t.Fatalf("read FIFO: %v", err)
	}
	if _, err := f.names("knowledge/atoms"); !isUnsafePath(err) {
		t.Fatalf("scan FIFO: %v", err)
	}
	if err := f.write(rel, []byte("replacement"), true); !isUnsafePath(err) {
		t.Fatalf("replace FIFO: %v", err)
	}
}
