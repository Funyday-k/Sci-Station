package platformfs

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
)

func TestWindowsRenameReadOnlyRulesWithOpenReader(t *testing.T) {
	r, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	dir, err := r.Open(".")
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()
	const name = "discussion-rules.md"
	for path, body := range map[string]string{name: "first edition", "staged": "second edition"} {
		if err := r.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		if err := r.Chmod(path, 0444); err != nil {
			t.Fatal(err)
		}
	}
	old, err := OpenFile(r, name, os.O_RDONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer old.Close()
	if err := RenameNoReplace(dir, "staged", name); err == nil {
		t.Fatal("no-replace overwrote an existing read-only target")
	}
	if err := Rename(dir, "staged", dir, name); err != nil {
		t.Fatal(err)
	}
	defer r.Chmod(name, 0600)
	if got, err := r.ReadFile(name); err != nil || string(got) != "second edition" {
		t.Fatalf("published data: %q %v", got, err)
	}
	if got, err := io.ReadAll(old); err != nil || string(got) != "first edition" {
		t.Fatalf("old reader: %q %v", got, err)
	}
	if info, err := r.Stat(name); err != nil || info.Mode().Perm()&0200 != 0 {
		t.Fatalf("lost read-only attribute after publication: %v %v", info, err)
	}
}

func TestWindowsRenameRespectsDeniedDeleteSharing(t *testing.T) {
	r, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	if err := r.WriteFile("existing", []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := r.WriteFile("staged", []byte("replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	p, err := windows.UTF16PtrFromString(filepath.Join(r.Name(), "existing"))
	if err != nil {
		t.Fatal(err)
	}
	h, err := windows.CreateFile(p, windows.GENERIC_READ, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(h)
	dir, err := r.Open(".")
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()
	if err := Rename(dir, "staged", dir, "existing"); err == nil {
		t.Fatal("writer bypassed a reader denying delete sharing")
	}
	for path, want := range map[string]string{"existing": "original", "staged": "replacement"} {
		if got, err := r.ReadFile(path); err != nil || string(got) != want {
			t.Fatalf("after failed rename %s: %q %v", path, got, err)
		}
	}
}

func TestWindowsRenameNoReplaceIdentity(t *testing.T) {
	r, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	if err := Mkdir(r, "src", 0700); err != nil {
		t.Fatal(err)
	}
	if err := r.WriteFile(filepath.Join("src", "marker.txt"), []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	parent, err := r.Open(".")
	if err != nil {
		t.Fatal(err)
	}
	defer parent.Close()
	srcDir, err := r.Open("src")
	if err != nil {
		t.Fatal(err)
	}
	srcID, err := Identity(srcDir)
	_ = srcDir.Close()
	if err != nil {
		t.Fatal(err)
	}

	// Zero inode must be rejected immediately.
	if err := RenameNoReplaceIdentity(parent, "src", "dst", FileID{Device: srcID.Device, Inode: 0}); !errors.Is(err, fs.ErrInvalid) {
		t.Fatalf("zero inode = %v, want fs.ErrInvalid", err)
	}

	// Mismatched inode or device must fail with fs.ErrPermission without renaming.
	for _, wrong := range []FileID{
		{Device: srcID.Device, Inode: srcID.Inode ^ 1},
		{Device: srcID.Device ^ 1, Inode: srcID.Inode},
	} {
		if err := RenameNoReplaceIdentity(parent, "src", "dst", wrong); !errors.Is(err, fs.ErrPermission) {
			t.Fatalf("wrong identity %+v = %v, want fs.ErrPermission", wrong, err)
		}
	}
	if _, err := r.Stat("dst"); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("mismatched identity created dst: %v", err)
	}

	// An open handle inside src prevents directory rename on NTFS and must fail closed.
	openChild, err := OpenFile(r, filepath.Join("src", "marker.txt"), os.O_RDONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := RenameNoReplaceIdentity(parent, "src", "dst", srcID); !errors.Is(err, windows.ERROR_ACCESS_DENIED) {
		_ = openChild.Close()
		t.Fatalf("rename with open child handle = %v, want ERROR_ACCESS_DENIED", err)
	}
	if err := openChild.Close(); err != nil {
		t.Fatal(err)
	}

	// Existing target must never be replaced.
	if err := Mkdir(r, "existing", 0700); err != nil {
		t.Fatal(err)
	}
	if err := RenameNoReplaceIdentity(parent, "src", "existing", srcID); !errors.Is(err, fs.ErrExist) {
		t.Fatalf("existing target = %v, want fs.ErrExist", err)
	}

	// Matching identity with no open child handles and free destination must succeed.
	if err := RenameNoReplaceIdentity(parent, "src", "dst", srcID); err != nil {
		t.Fatalf("matching identity rename failed: %v", err)
	}
	if _, err := r.Stat("src"); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("src still exists after rename: %v", err)
	}
	got, err := r.ReadFile(filepath.Join("dst", "marker.txt"))
	if err != nil || string(got) != "keep" {
		t.Fatalf("dst content = %q %v", got, err)
	}
}
