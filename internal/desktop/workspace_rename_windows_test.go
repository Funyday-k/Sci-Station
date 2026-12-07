//go:build windows

package desktop

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func replaceWorkspaceMarker(t *testing.T, dir string) {
	t.Helper()
	marker := filepath.Join(dir, rootMarker)
	data, err := os.ReadFile(marker)
	if err != nil {
		t.Fatalf("read marker: %v", err)
	}
	if err := os.Remove(marker); err != nil {
		t.Fatalf("remove marker: %v", err)
	}
	// Create a dummy file first so NTFS allocates a distinct file index for the
	// replacement marker rather than reusing the freed slot immediately.
	holder := filepath.Join(dir, ".marker-inode-holder")
	if err := os.WriteFile(holder, []byte("hold"), 0600); err != nil {
		t.Fatalf("write inode holder: %v", err)
	}
	if err := os.WriteFile(marker, data, 0600); err != nil {
		t.Fatalf("recreate marker: %v", err)
	}
}

func TestWindowsWorkspaceRenameMarkerChangeRollsBackAndReportsActualPath(t *testing.T) {
	t.Run("rolls back when marker changes before rename", func(t *testing.T) {
		parent, err := filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		oldDir := filepath.Join(parent, "original")
		nextDir := filepath.Join(parent, "renamed")
		roots := desktopRoots{filepath.Join(parent, "registry")}
		if err := os.Mkdir(oldDir, 0700); err != nil {
			t.Fatal(err)
		}
		inst, err := startRegisteredWorkspace(roots, rootChoice{dir: oldDir, create: true}, 0, false)
		if err != nil {
			t.Fatal(err)
		}
		binding := inst.binding
		inst.close()

		origBeforeRename := beforeWindowsWorkspaceRename
		t.Cleanup(func() { beforeWindowsWorkspaceRename = origBeforeRename })
		beforeWindowsWorkspaceRename = func() {
			replaceWorkspaceMarker(t, oldDir)
		}

		err = roots.moveRoot(oldDir, nextDir, binding)
		if !errors.Is(err, errWorkspaceReplaced) {
			t.Fatalf("moveRoot with replaced marker = %v, want errWorkspaceReplaced", err)
		}
		if _, statErr := os.Stat(oldDir); statErr != nil {
			t.Fatalf("expected workspace rolled back to %s: %v", oldDir, statErr)
		}
		if _, statErr := os.Stat(nextDir); !errors.Is(statErr, os.ErrNotExist) {
			t.Fatalf("expected %s absent after rollback, got %v", nextDir, statErr)
		}
	})

	t.Run("reports verified destination when post-mismatch rollback is blocked", func(t *testing.T) {
		parent, err := filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		oldDir := filepath.Join(parent, "original")
		nextDir := filepath.Join(parent, "renamed")
		roots := desktopRoots{filepath.Join(parent, "registry")}
		if err := os.Mkdir(oldDir, 0700); err != nil {
			t.Fatal(err)
		}
		inst, err := startRegisteredWorkspace(roots, rootChoice{dir: oldDir, create: true}, 0, false)
		if err != nil {
			t.Fatal(err)
		}
		binding := inst.binding
		inst.close()

		origBeforeRename := beforeWindowsWorkspaceRename
		origBeforeRollback := beforeWindowsWorkspaceRollback
		t.Cleanup(func() {
			beforeWindowsWorkspaceRename = origBeforeRename
			beforeWindowsWorkspaceRollback = origBeforeRollback
		})
		beforeWindowsWorkspaceRename = func() {
			replaceWorkspaceMarker(t, oldDir)
		}
		beforeWindowsWorkspaceRollback = func() {
			// Occupy the original name so rollback cannot overwrite it.
			if err := os.Mkdir(oldDir, 0700); err != nil {
				t.Errorf("occupy oldDir before rollback: %v", err)
			}
		}

		err = roots.moveRoot(oldDir, nextDir, binding)
		if !errors.Is(err, errWorkspaceReplaced) {
			t.Fatalf("moveRoot with blocked rollback = %v, want errWorkspaceReplaced", err)
		}
		if !strings.Contains(err.Error(), "remains at "+nextDir) {
			t.Fatalf("blocked rollback error %q does not report verified destination %q", err.Error(), nextDir)
		}
		if _, statErr := os.Stat(nextDir); statErr != nil {
			t.Fatalf("expected moved directory to remain at %s: %v", nextDir, statErr)
		}
	})

	t.Run("does not claim missing destination when workspace moves again before rollback", func(t *testing.T) {
		parent, err := filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		oldDir := filepath.Join(parent, "original")
		nextDir := filepath.Join(parent, "renamed")
		thirdDir := filepath.Join(parent, "relocated")
		roots := desktopRoots{filepath.Join(parent, "registry")}
		if err := os.Mkdir(oldDir, 0700); err != nil {
			t.Fatal(err)
		}
		inst, err := startRegisteredWorkspace(roots, rootChoice{dir: oldDir, create: true}, 0, false)
		if err != nil {
			t.Fatal(err)
		}
		binding := inst.binding
		inst.close()

		origBeforeRename := beforeWindowsWorkspaceRename
		origBeforeRollback := beforeWindowsWorkspaceRollback
		t.Cleanup(func() {
			beforeWindowsWorkspaceRename = origBeforeRename
			beforeWindowsWorkspaceRollback = origBeforeRollback
		})
		beforeWindowsWorkspaceRename = func() {
			replaceWorkspaceMarker(t, oldDir)
		}
		beforeWindowsWorkspaceRollback = func() {
			if err := os.Rename(nextDir, thirdDir); err != nil {
				t.Errorf("relocate nextDir before rollback: %v", err)
			}
		}

		err = roots.moveRoot(oldDir, nextDir, binding)
		if !errors.Is(err, errWorkspaceReplaced) {
			t.Fatalf("moveRoot after second move = %v, want errWorkspaceReplaced", err)
		}
		if strings.Contains(err.Error(), "remains at "+nextDir) {
			t.Fatalf("error %q falsely claimed workspace remains at missing %q", err.Error(), nextDir)
		}
		if !strings.Contains(err.Error(), "no longer at "+oldDir+" or "+nextDir) {
			t.Fatalf("error %q did not report workspace missing from both paths", err.Error())
		}
	})

	t.Run("reports original path when workspace already returned before rollback", func(t *testing.T) {
		parent, err := filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		oldDir := filepath.Join(parent, "original")
		nextDir := filepath.Join(parent, "renamed")
		roots := desktopRoots{filepath.Join(parent, "registry")}
		if err := os.Mkdir(oldDir, 0700); err != nil {
			t.Fatal(err)
		}
		inst, err := startRegisteredWorkspace(roots, rootChoice{dir: oldDir, create: true}, 0, false)
		if err != nil {
			t.Fatal(err)
		}
		binding := inst.binding
		inst.close()

		origBeforeRename := beforeWindowsWorkspaceRename
		origBeforeRollback := beforeWindowsWorkspaceRollback
		t.Cleanup(func() {
			beforeWindowsWorkspaceRename = origBeforeRename
			beforeWindowsWorkspaceRollback = origBeforeRollback
		})
		beforeWindowsWorkspaceRename = func() {
			replaceWorkspaceMarker(t, oldDir)
		}
		beforeWindowsWorkspaceRollback = func() {
			if err := os.Rename(nextDir, oldDir); err != nil {
				t.Errorf("move workspace back to oldDir before rollback: %v", err)
			}
		}

		err = roots.moveRoot(oldDir, nextDir, binding)
		if !errors.Is(err, errWorkspaceReplaced) {
			t.Fatalf("moveRoot after external return = %v, want errWorkspaceReplaced", err)
		}
		if !strings.Contains(err.Error(), "is at "+oldDir) || strings.Contains(err.Error(), "remains at "+nextDir) {
			t.Fatalf("error %q did not report verified original path %q", err.Error(), oldDir)
		}
	})

	t.Run("reports verified destination even when marker cannot be opened as a regular file", func(t *testing.T) {
		parent, err := filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		oldDir := filepath.Join(parent, "original")
		nextDir := filepath.Join(parent, "renamed")
		roots := desktopRoots{filepath.Join(parent, "registry")}
		if err := os.Mkdir(oldDir, 0700); err != nil {
			t.Fatal(err)
		}
		inst, err := startRegisteredWorkspace(roots, rootChoice{dir: oldDir, create: true}, 0, false)
		if err != nil {
			t.Fatal(err)
		}
		binding := inst.binding
		inst.close()

		origBeforeRename := beforeWindowsWorkspaceRename
		origBeforeRollback := beforeWindowsWorkspaceRollback
		t.Cleanup(func() {
			beforeWindowsWorkspaceRename = origBeforeRename
			beforeWindowsWorkspaceRollback = origBeforeRollback
		})
		beforeWindowsWorkspaceRename = func() {
			marker := filepath.Join(oldDir, rootMarker)
			if err := os.Remove(marker); err != nil {
				t.Errorf("remove marker: %v", err)
				return
			}
			// Replace the marker file with a directory so marker reading fails
			// with ErrPermission while the workspace directory identity still matches.
			if err := os.Mkdir(marker, 0700); err != nil {
				t.Errorf("create marker directory: %v", err)
			}
		}
		beforeWindowsWorkspaceRollback = func() {
			if err := os.Mkdir(oldDir, 0700); err != nil {
				t.Errorf("occupy oldDir before rollback: %v", err)
			}
		}

		err = roots.moveRoot(oldDir, nextDir, binding)
		if !errors.Is(err, errWorkspaceReplaced) {
			t.Fatalf("moveRoot with invalid marker = %v, want errWorkspaceReplaced", err)
		}
		if !strings.Contains(err.Error(), "remains at "+nextDir) {
			t.Fatalf("error %q did not report verified destination %q when marker is unreadable", err.Error(), nextDir)
		}
	})
}
