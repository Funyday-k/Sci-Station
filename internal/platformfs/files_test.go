package platformfs

import (
	"errors"
	"io/fs"
	"os"
	"testing"
)

func TestPinnedFilesAndAtomicRename(t *testing.T) {
	r, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	dir, err := WalkDirectory(r, "one/two", 0700)
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()
	f, err := OpenFile(r, "one/two/first", os.O_RDWR|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		t.Fatal(err)
	}
	id, err := Identity(f)
	if err != nil || id.Inode == 0 || id.Links != 1 {
		t.Fatalf("file identity: %+v %v", id, err)
	}
	f.Close()
	if err := dir.WriteFile("second", []byte("preserve"), 0600); err != nil {
		t.Fatal(err)
	}
	d, err := dir.Open(".")
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if err := RenameNoReplace(d, "first", "second"); !errors.Is(err, fs.ErrExist) {
		t.Fatalf("rename must report existing target: %v", err)
	}
	if got, err := dir.ReadFile("second"); err != nil || string(got) != "preserve" {
		t.Fatalf("target: %s %v", got, err)
	}
	if err := RenameNoReplace(d, "first", "moved"); err != nil {
		t.Fatal(err)
	}
	ref, err := OpenFile(dir, "moved", os.O_RDONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	moved, err := Identity(ref)
	ref.Close()
	if err != nil || id != moved {
		t.Fatalf("rename changed identity: %+v %v", moved, err)
	}
	rootDir, err := r.Open(".")
	if err != nil {
		t.Fatal(err)
	}
	defer rootDir.Close()
	if err := r.WriteFile("published", []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := RenameNoReplaceAt(d, "moved", rootDir, "published"); !errors.Is(err, fs.ErrExist) {
		t.Fatalf("cross-directory collision: %v", err)
	}
	if data, err := r.ReadFile("published"); err != nil || string(data) != "keep" {
		t.Fatalf("cross-directory destination changed: %q %v", data, err)
	}
	if err := Rename(d, "moved", rootDir, "published"); err != nil {
		t.Fatal(err)
	}
	ref, err = OpenFile(r, "published", os.O_RDONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer ref.Close()
	if got, err := Identity(ref); got != id || err != nil {
		t.Fatalf("publication: %+v %v", got, err)
	}
	for _, path := range []string{"../first", "one/../published", "/published", "one//two/first", "one/two"} {
		if f, err := OpenFile(r, path, os.O_RDONLY, 0); err == nil {
			f.Close()
			t.Fatalf("accepted %q", path)
		}
	}
}
func TestFileLockReadersAndExclusiveWriter(t *testing.T) {
	r, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	first, err := OpenFile(r, "lock", os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	second, err := OpenFile(r, "lock", os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	if err := Lock(first, false, false); err != nil {
		t.Fatal(err)
	}
	if err := Lock(second, false, true); err != nil {
		t.Fatal(err)
	}
	if err := Unlock(second); err != nil {
		t.Fatal(err)
	}
	if err := Lock(second, true, true); !errors.Is(err, ErrLockBusy) {
		t.Fatalf("exclusive contention: %v", err)
	}
	if err := Unlock(first); err != nil {
		t.Fatal(err)
	}
	if _, err := first.Write([]byte("snapshot")); err != nil {
		t.Fatal(err)
	}
	if err := Lock(second, true, true); err != nil {
		t.Fatal(err)
	}
	if data, err := r.ReadFile("lock"); err != nil || string(data) != "snapshot" {
		t.Fatalf("metadata read under lock: %q %v", data, err)
	}
	if err := Lock(first, false, true); !errors.Is(err, ErrLockBusy) {
		t.Fatalf("reader contention: %v", err)
	}
	if err := Unlock(second); err != nil {
		t.Fatal(err)
	}
}
