package sessionstore

import (
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"scistation.local/desktop/internal/platformfs"
	"scistation.local/desktop/internal/workspace"
)

func TestValidIDAndUnreadableHelpers(t *testing.T) {
	valid := "0123456789abcdef0123456789abcdef"
	if !ValidID(valid) {
		t.Fatalf("expected %q to be valid", valid)
	}
	for _, invalid := range []string{
		"",
		"0123456789ABCDEF0123456789ABCDEF",
		"0123456789abcdef0123456789abcde",
		"0123456789abcdef0123456789abcdef0",
		"../0123456789abcdef0123456789abcd",
		"0123456789abcdef0123456789abcdeg",
	} {
		if ValidID(invalid) {
			t.Fatalf("expected %q to be invalid", invalid)
		}
	}

	u := UnreadableFile("/tmp/sessions", valid, "bad format")
	if u.ID != valid || u.Path != filepath.Join("/tmp/sessions", valid+".json") || u.Reason != "bad format" {
		t.Fatalf("unexpected Unreadable: %+v", u)
	}
	if u.Error() == "" {
		t.Fatal("expected non-empty Unreadable error message")
	}
}

func TestIDsFiltersValidSessionJSONFiles(t *testing.T) {
	dir := t.TempDir()
	validA := "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	validB := "0123456789abcdef0123456789abcdef"

	for _, name := range []string{
		validA + ".json",
		validB + ".json",
		"not-a-session-id.json",
		"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.json",
		validA + ".tmp",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(`{}`), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(dir, "nested"), 0700); err != nil {
		t.Fatal(err)
	}

	ids, err := IDs(dir)
	if err != nil {
		t.Fatalf("IDs failed: %v", err)
	}
	if len(ids) != 2 {
		t.Fatalf("got %d IDs (%v), want 2", len(ids), ids)
	}

	if _, err := IDs(filepath.Join(dir, "missing")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected os.ErrNotExist for missing dir, got %v", err)
	}
}

func TestReadHandlesValidCorruptSymlinkAndConcurrency(t *testing.T) {
	dir := t.TempDir()
	valid := "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	type payload struct {
		Title string `json:"title"`
		Round int    `json:"round"`
	}

	var out payload
	if err := Read(dir, "invalid-id", &out); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected os.ErrNotExist for invalid ID, got %v", err)
	}
	if err := Read(dir, valid, &out); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected os.ErrNotExist for missing file, got %v", err)
	}

	// Corrupt JSON returns *Unreadable.
	corruptID := "cccccccccccccccccccccccccccccccc"
	if err := os.WriteFile(filepath.Join(dir, corruptID+".json"), []byte("{not-json"), 0600); err != nil {
		t.Fatal(err)
	}
	var unreadable *Unreadable
	if err := Read(dir, corruptID, &out); !errors.As(err, &unreadable) {
		t.Fatalf("expected *Unreadable for corrupt JSON, got %v", err)
	}

	// Directory or symlink at session path returns *Unreadable.
	dirID := "dddddddddddddddddddddddddddddddd"
	if err := os.Mkdir(filepath.Join(dir, dirID+".json"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := Read(dir, dirID, &out); !errors.As(err, &unreadable) {
		t.Fatalf("expected *Unreadable for directory, got %v", err)
	}

	symTarget := filepath.Join(dir, "target.json")
	if err := os.WriteFile(symTarget, []byte(`{"title":"linked","round":1}`), 0600); err != nil {
		t.Fatal(err)
	}
	t.Run("symlink", func(t *testing.T) {
		symID := "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
		if err := os.Symlink(symTarget, filepath.Join(dir, symID+".json")); err != nil {
			t.Skip(err)
		}
		if err := Read(dir, symID, &out); !errors.As(err, &unreadable) {
			t.Fatalf("expected *Unreadable for symlink, got %v", err)
		}
	})

	t.Run("concurrent_read_write", func(t *testing.T) {
		// Atomic writes and serialized readers succeed without tearing across platforms.
		var mu sync.Mutex
		lockPath := filepath.Join(dir, ".session.lock")
		withLock := func(fn func() error) error {
			mu.Lock()
			defer mu.Unlock()
			f, err := workspace.ManagedOpenFile(lockPath, os.O_CREATE|os.O_RDWR, 0600)
			if err != nil {
				return err
			}
			defer f.Close()
			if err = platformfs.Lock(f, true, false); err != nil {
				return err
			}
			defer platformfs.Unlock(f)
			return fn()
		}

		path := filepath.Join(dir, valid+".json")
		if err := withLock(func() error {
			return workspace.ManagedAtomicWrite(path, []byte(`{"title":"alpha","round":1}`))
		}); err != nil {
			t.Fatal(err)
		}
		if err := withLock(func() error {
			return Read(dir, valid, &out)
		}); err != nil || out.Title != "alpha" || out.Round != 1 {
			t.Fatalf("Read failed: %+v, %v", out, err)
		}

		var wg sync.WaitGroup
		errs := make(chan error, 16)
		for g := 0; g < 4; g++ {
			wg.Go(func() {
				for i := 0; i < 10; i++ {
					var got payload
					err := withLock(func() error {
						return Read(dir, valid, &got)
					})
					if err != nil {
						errs <- err
						return
					}
					if got.Title != "alpha" && got.Title != "beta" {
						errs <- errors.New("unexpected torn read: " + got.Title)
						return
					}
				}
			})
		}
		wg.Go(func() {
			for i := 0; i < 10; i++ {
				body := []byte(`{"title":"beta","round":2}`)
				if i%2 == 0 {
					body = []byte(`{"title":"alpha","round":1}`)
				}
				if err := withLock(func() error {
					return workspace.ManagedAtomicWrite(path, body)
				}); err != nil {
					errs <- err
					return
				}
			}
		})
		wg.Wait()
		close(errs)
		for err := range errs {
			t.Fatalf("concurrent read/write error: %v", err)
		}
	})
}
