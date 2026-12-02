package workspace

import (
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

func TestWindowsJunctionAndReservedNames(t *testing.T) {
	project := projectDir(t)
	outside := projectDir(t)
	put(t, outside, "keep.txt", "keep", 0600)
	junction := filepath.Join(project, "mounted")
	// Directory junction creation does not require symlink privileges.
	output, err := exec.Command("cmd.exe", "/d", "/c", "mklink", "/J", junction, outside).CombinedOutput()
	if err != nil {
		t.Fatalf("create fixture junction: %s: %v", output, err)
	}
	if _, err := Validate(junction); err == nil {
		t.Fatal("granted junction")
	}
	if _, err := Read(project, "mounted/keep.txt"); err == nil {
		t.Fatal("read through junction")
	}
	if _, err := ManagedOpenFile(filepath.Join(junction, "keep.txt"), os.O_WRONLY|os.O_TRUNC, 0); err == nil {
		t.Fatal("opened through junction")
	}
	if err := ManagedRemoveAll(junction); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(filepath.Join(outside, "keep.txt")); string(got) != "keep" || err != nil {
		t.Fatalf("lost destination: %s %v", got, err)
	}
	for _, name := range []string{"doc.md:stream.txt", "CON.txt", "nUl.more.txt", "AUX .txt", "cOm¹.txt", "LPT9.txt", "base./note.txt", "cache /note.txt"} {
		if _, err := cleanPath(name); err == nil {
			t.Fatalf("accepted %q", name)
		}
	}
	for _, name := range []string{"console.txt", "auxiliary.md", "COM10.txt"} {
		if _, err := cleanPath(name); err != nil {
			t.Fatalf("rejected ordinary file %q: %v", name, err)
		}
	}
	if _, err := Validate(filepath.VolumeName(project) + `\`); err == nil {
		t.Fatal("granted volume root")
	}
}

func TestWindowsAtomicWritePreservesProtectedDACL(t *testing.T) {
	project := projectDir(t)
	path := filepath.Join(project, "write.txt")
	put(t, project, "write.txt", "old", 0600)
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatal(err)
	}
	sd, err := windows.SecurityDescriptorFromString("D:P(D;;FW;;;BG)(A;;FA;;;" + user.User.Sid.String() + ")(A;;FR;;;SY)")
	if err != nil {
		t.Fatal(err)
	}
	acl, _, err := sd.DACL()
	if err != nil {
		t.Fatal(err)
	}
	if err = windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, acl, nil); err != nil {
		t.Fatal(err)
	}
	type fileDACL struct {
		control windows.SECURITY_DESCRIPTOR_CONTROL
		aces    string
	}
	readDACL := func() fileDACL {
		current, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
		if err != nil {
			t.Fatal(err)
		}
		control, _, err := current.Control()
		if err != nil {
			t.Fatal(err)
		}
		const required = windows.SE_DACL_PRESENT | windows.SE_DACL_PROTECTED
		if control&required != required {
			t.Fatalf("expected a present, protected DACL: %s", current.String())
		}
		_, aces, ok := strings.Cut(current.String(), "(")
		if !ok {
			t.Fatalf("missing access entries: %s", current.String())
		}
		// AUTO_INHERITED describes propagation to child objects. This is a
		// protected regular file. Match every other flag and every ordered ACE.
		return fileDACL{control: control &^ windows.SE_DACL_AUTO_INHERITED, aces: aces}
	}
	before := readDACL()
	doc, err := Read(project, "write.txt")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = Write(project, "write.txt", "new", doc.Version); err != nil {
		t.Fatal(err)
	}
	if got := readDACL(); got != before {
		t.Fatalf("DACL changed: %+v -> %+v", before, got)
	}
}

func TestWindowsManagedAtomicWriteReplacesReadOnlyFileWithOpenReader(t *testing.T) {
	dir := projectDir(t)
	target := filepath.Join(dir, "settings.json")
	if err := ManagedAtomicWrite(target, []byte("first\n")); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(target, 0444); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(target, 0600) })

	reader, err := ManagedOpenFile(target, os.O_RDONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()

	if err := ManagedAtomicWrite(target, []byte("second\n")); err != nil {
		t.Fatalf("ManagedAtomicWrite failed against read-only open file: %v", err)
	}
	got, err := ManagedReadFile(target)
	if err != nil || string(got) != "second\n" {
		t.Fatalf("updated contents = %q, %v", got, err)
	}
	old, err := io.ReadAll(reader)
	if err != nil || string(old) != "first\n" {
		t.Fatalf("open reader contents = %q, %v", old, err)
	}
}
