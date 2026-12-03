package knowledge

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"testing"
)

func knowledgeFilesFixture(t *testing.T, check func() error) files {
	t.Helper()
	if check == nil {
		check = func() error { return nil }
	}
	f, err := newFiles(t.TempDir(), check)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func TestKnowledgeFilesLifecycle(t *testing.T) {
	f := knowledgeFilesFixture(t, nil)
	const (
		primary  = "knowledge/atoms/b.md"
		archived = "knowledge/archive/atoms/b.md"
		history  = "knowledge/history/claim/revision.yaml"
		pending  = ".sci-station/knowledge/recovery/op"
		manifest = pending + "/operation.json"
	)
	if _, err := f.names("knowledge/atoms"); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("missing collection: %v", err)
	}
	if _, err := os.Stat(filepath.Join(f.root, "knowledge")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("read created a collection: %v", err)
	}
	if err := f.write(primary, []byte("first"), true); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("replace missing file: %v", err)
	}
	if err := f.write(primary, []byte("first"), false); err != nil {
		t.Fatal(err)
	}
	if err := f.write(primary, []byte("collision"), false); !errors.Is(err, fs.ErrExist) {
		t.Fatalf("create collision: %v", err)
	}
	if err := f.write("knowledge/atoms/a.md", []byte("second"), false); err != nil {
		t.Fatal(err)
	}
	if names, err := f.names("knowledge/atoms"); err != nil || !reflect.DeepEqual(names, []string{"a.md", "b.md"}) {
		t.Fatalf("sorted entries: %q, %v", names, err)
	}
	if err := f.write(primary, []byte("replacement"), true); err != nil {
		t.Fatal(err)
	}
	if err := f.write(history, []byte("accepted"), false); err != nil {
		t.Fatal(err)
	}
	if err := f.write(history, nil, true); !isUnsafePath(err) {
		t.Fatalf("replaced immutable history: %v", err)
	}
	if err := f.remove(history); !isUnsafePath(err) {
		t.Fatalf("removed immutable history: %v", err)
	}
	if err := f.move(primary, archived); err != nil {
		t.Fatal(err)
	}
	if _, err := f.read(primary); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("former primary path: %v", err)
	}
	if got, err := f.read(archived); err != nil || string(got) != "replacement" {
		t.Fatalf("archived bytes: %q, %v", got, err)
	}
	if err := f.move(archived, "knowledge/atoms/a.md"); !errors.Is(err, fs.ErrExist) {
		t.Fatalf("move collision: %v", err)
	}
	if err := f.move(archived, primary); err != nil {
		t.Fatal(err)
	}
	if err := f.syncParent(primary); err != nil {
		t.Fatal(err)
	}
	if err := f.write(manifest, []byte("recovery"), false); err != nil {
		t.Fatal(err)
	}
	if err := f.remove(pending); err == nil {
		t.Fatal("removed nonempty recovery directory")
	}
	declined := errors.New("cleanup declined")
	if err := f.removeChecked(manifest, func() error { return declined }); !errors.Is(err, declined) {
		t.Fatalf("cleanup decision: %v", err)
	}
	if got, err := f.read(manifest); err != nil || string(got) != "recovery" {
		t.Fatalf("recovery bytes: %q, %v", got, err)
	}
	if err := f.remove(manifest); err != nil {
		t.Fatal(err)
	}
	if err := f.remove(pending); err != nil {
		t.Fatal(err)
	}
	if got, err := f.read(history); err != nil || string(got) != "accepted" {
		t.Fatalf("history after cleanup: %q, %v", got, err)
	}
}

func TestKnowledgeFilesRejectOutOfScopePaths(t *testing.T) {
	f := knowledgeFilesFixture(t, nil)
	for _, rel := range []string{
		"", ".", "/knowledge/atoms/claim.md", "knowledge/atoms/../claim.md",
		"knowledge/atoms//claim.md", `knowledge/atoms/..\claim.md`, "knowledge/atoms/./claim.md",
		"knowledge/atomss/claim.md", "knowledge/atoms/claim\x00.md", "papers/article.md",
		".sci-station/knowledge/recovery-old/item",
	} {
		if err := f.write(rel, nil, false); !isUnsafePath(err) {
			t.Errorf("write %q: %v", rel, err)
		}
		if _, err := f.read(rel); !isUnsafePath(err) {
			t.Errorf("read %q: %v", rel, err)
		}
	}
	if rel := ".sci-station/knowledge/recovery"; !isUnsafePath(f.remove(rel)) {
		t.Fatal("recovery cleanup accepted the collection root")
	}
}

func TestKnowledgeFilesRejectLinks(t *testing.T) {
	f := knowledgeFilesFixture(t, nil)
	const rel = "knowledge/atoms/linked.md"
	original := filepath.Join(t.TempDir(), "original.md")
	if err := os.WriteFile(original, []byte("untouched"), 0600); err != nil {
		t.Fatal(err)
	}
	parent := filepath.Join(f.root, "knowledge", "atoms")
	if err := os.MkdirAll(parent, 0700); err != nil {
		t.Fatal(err)
	}
	t.Run("hard link", func(t *testing.T) {
		link := filepath.Join(parent, "linked.md")
		if err := os.Link(original, link); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Remove(link) })
		if _, err := f.read(rel); !isUnsafePath(err) {
			t.Fatalf("read hard link: %v", err)
		}
		if _, err := f.names("knowledge/atoms"); !isUnsafePath(err) {
			t.Fatalf("scan hard link: %v", err)
		}
		if err := f.write(rel, []byte("replacement"), true); !isUnsafePath(err) {
			t.Fatalf("replace hard link: %v", err)
		}
		if err := f.move(rel, "knowledge/archive/linked.md"); !isUnsafePath(err) {
			t.Fatalf("move hard link: %v", err)
		}
	})
	t.Run("file symlink", func(t *testing.T) {
		link := filepath.Join(parent, "linked.md")
		if err := os.Symlink(original, link); err != nil {
			if runtime.GOOS == "windows" {
				t.Skipf("symlink creation unavailable: %v", err)
			}
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Remove(link) })
		if _, err := f.read(rel); !isUnsafePath(err) {
			t.Fatalf("read symlink: %v", err)
		}
		if err := f.write(rel, []byte("replacement"), true); !isUnsafePath(err) {
			t.Fatalf("replace symlink: %v", err)
		}
	})
	t.Run("directory symlink", func(t *testing.T) {
		link := filepath.Join(f.root, "knowledge", "relations")
		if err := os.Symlink(filepath.Dir(original), link); err != nil {
			if runtime.GOOS == "windows" {
				t.Skipf("symlink creation unavailable: %v", err)
			}
			t.Fatal(err)
		}
		if _, err := f.names("knowledge/relations"); !isUnsafePath(err) {
			t.Fatalf("scan symlink directory: %v", err)
		}
		if err := f.write("knowledge/relations/next.yaml", nil, false); !isUnsafePath(err) {
			t.Fatalf("write through symlink: %v", err)
		}
	})
	if got, err := os.ReadFile(original); err != nil || string(got) != "untouched" {
		t.Fatalf("linked original changed: %q, %v", got, err)
	}
}

func TestKnowledgeFilesRecheckAuthorityAndTargetsBeforePublication(t *testing.T) {
	denied := errors.New("authorization revoked")
	var revoked bool
	f := knowledgeFilesFixture(t, func() error {
		if revoked {
			return denied
		}
		return nil
	})
	const rel = "knowledge/atoms/claim.md"
	if err := f.write(rel, []byte("unchanged"), false); err != nil {
		t.Fatal(err)
	}
	if err := f.writeChecked(rel, []byte("denied"), true, func() error {
		revoked = true
		return nil
	}); !errors.Is(err, denied) {
		t.Fatalf("revocation at publication: %v", err)
	}
	if got, err := f.read(rel); got != nil || !errors.Is(err, denied) {
		t.Fatalf("revoked read: %q, %v", got, err)
	}
	revoked = false
	if got, err := f.read(rel); err != nil || string(got) != "unchanged" {
		t.Fatalf("denied replacement changed target: %q, %v", got, err)
	}
	if names, err := f.names("knowledge/atoms"); err != nil || !reflect.DeepEqual(names, []string{"claim.md"}) {
		t.Fatalf("staged file leaked: %q, %v", names, err)
	}
	const newRel = "knowledge/atoms/new.md"
	if err := f.writeChecked(newRel, []byte("proposed"), false, func() error {
		return os.WriteFile(filepath.Join(f.root, filepath.FromSlash(newRel)), []byte("concurrent"), 0600)
	}); !errors.Is(err, fs.ErrExist) {
		t.Fatalf("create raced a concurrent file: %v", err)
	}
	if got, err := f.read(newRel); err != nil || string(got) != "concurrent" {
		t.Fatalf("create clobbered concurrent file: %q, %v", got, err)
	}
	if err := f.moveChecked(rel, "knowledge/archive/claim.md", func() error {
		revoked = true
		return nil
	}); !errors.Is(err, denied) {
		t.Fatalf("revocation at archive: %v", err)
	}
	revoked = false
	if got, err := f.read(rel); err != nil || string(got) != "unchanged" {
		t.Fatalf("denied archive changed source: %q, %v", got, err)
	}
}

func TestKnowledgeFilesRejectReplacementDirectories(t *testing.T) {
	base := t.TempDir()
	root := filepath.Join(base, "research")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	f, err := newFiles(root, func() error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	const rel = "knowledge/atoms/claim.md"
	if err := f.write(rel, []byte("original"), false); err != nil {
		t.Fatal(err)
	}
	parent := filepath.Join(root, "knowledge", "atoms")
	displaced := filepath.Join(base, "displaced")
	if err := f.writeChecked(rel, []byte("proposed"), true, func() error {
		if err := os.Rename(parent, displaced); err != nil {
			return err
		}
		return os.Mkdir(parent, 0700)
	}); !isUnsafePath(err) {
		t.Fatalf("replacement parent: %v", err)
	}
	if got, err := os.ReadFile(filepath.Join(displaced, "claim.md")); err != nil || string(got) != "original" {
		t.Fatalf("displaced file changed: %q, %v", got, err)
	}
	if err := os.Rename(root, filepath.Join(base, "relocated")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := f.names("knowledge/atoms"); !isUnsafePath(err) {
		t.Fatalf("replacement Research Root: %v", err)
	}
}
