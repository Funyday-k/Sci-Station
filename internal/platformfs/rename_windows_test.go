package platformfs

import (
	"io"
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
