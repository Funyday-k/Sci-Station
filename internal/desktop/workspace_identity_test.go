package desktop

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func identityTestRoot(t *testing.T) (desktopRoots, string) {
	t.Helper()
	parent, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(parent, "Research")
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	return desktopRoots{filepath.Join(parent, "registry")}, path
}

func TestRememberedWorkspaceMoveAndReplacement(t *testing.T) {
	roots, path := identityTestRoot(t)
	first, err := startRegisteredWorkspace(roots, rootChoice{dir: path, create: true}, 0, false)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(first.close)
	if err := roots.remember(path, first.binding); err != nil {
		t.Fatal(err)
	}
	remembered, err := roots.initial("")
	if err != nil || remembered.expected.ID != first.binding.ID || remembered.dir != path {
		t.Fatal(remembered, err)
	}
	moved := filepath.Join(filepath.Dir(path), "Relocated")
	if err := os.Rename(path, moved); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	// Model a normally initialized workspace from a different installation.
	if err := markNewRoot(path); err != nil {
		t.Fatal(err)
	}
	if choice, err := roots.initial(""); !errors.Is(err, errWorkspaceReplaced) || choice.dir != "" {
		t.Fatal("startup selected a different directory entity", choice, err)
	}
	if _, err := startRegisteredWorkspace(roots, remembered, 0, false); !errors.Is(err, errWorkspaceReplaced) {
		t.Fatal("a pending startup changed directory identity", err)
	}
	if _, err := os.Stat(filepath.Join(path, ".studio-process.lock")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("the rejected folder was initialized", err)
	}
	response, err := http.Get(first.address + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, response.Body)
	_ = response.Body.Close()
	if response.StatusCode != http.StatusConflict {
		t.Fatal("old listener accepted a changed folder", response.StatusCode)
	}
	first.close()

	replacement, err := startRegisteredWorkspace(roots, rootChoice{dir: path}, 0, false)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(replacement.close)
	if replacement.binding.ID == first.binding.ID || replacement.address == first.address {
		t.Fatal("the selected replacement shared the previous scope or origin")
	}
	if err := roots.remember(path, replacement.binding); err != nil {
		t.Fatal(err)
	}
	choice, err := roots.initial("")
	if err != nil || choice.expected.ID != replacement.binding.ID {
		t.Fatal(choice, err)
	}

	recovered, err := startRegisteredWorkspace(roots, rootChoice{dir: moved}, 0, false)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(recovered.close)
	if recovered.binding.ID != first.binding.ID || recovered.address != first.address ||
		!slices.Contains(recovered.binding.Paths, path) || !slices.Contains(recovered.binding.Paths, moved) {
		t.Fatal("explicitly choosing the moved root lost its original scope or origin", recovered.binding, recovered.address)
	}
}

func TestUnboundRecentWorkspaceRequiresRecovery(t *testing.T) {
	for _, format := range []string{"path", "versioned"} {
		t.Run(format, func(t *testing.T) {
			roots, path := identityTestRoot(t)
			if err := markNewRoot(path); err != nil {
				t.Fatal(err)
			}
			oldDigest := sha256.Sum256([]byte(path))
			oldID := hex.EncodeToString(oldDigest[:])
			port, err := roots.reserve(rootBinding{ID: oldID}, 18801)
			if err != nil {
				t.Fatal(err)
			}
			var legacy any = path
			if format == "versioned" {
				legacy = recentWorkspace{Version: 1, Path: path, Identity: oldID}
			}
			body, err := json.Marshal(legacy)
			if err != nil {
				t.Fatal(err)
			}
			file := filepath.Join(roots.dir, "last-workspace.json")
			if err := atomicFile(file, body); err != nil {
				t.Fatal(err)
			}
			if choice, err := roots.desktopInitial(""); err == nil || choice.dir != "" {
				t.Fatal("startup accepted an unbound recent workspace", choice, err)
			}
			if data, err := os.ReadFile(file); err != nil || !bytes.Equal(data, body) {
				t.Fatal("recovery changed the unsupported record", string(data), err)
			}
			opened, err := roots.authorize(path, rootBinding{})
			if err != nil {
				t.Fatal(err)
			}
			if opened.ID == oldID {
				t.Fatal("explicit selection adopted the old path-only credential scope", opened)
			}
			if _, err := roots.reserve(opened, port); err == nil {
				t.Fatal("explicit selection reused the old path-only origin")
			}
			if err := roots.remember(path, opened); err == nil {
				t.Fatal("overwrote an unsupported recent record")
			}
			if data, err := os.ReadFile(file); err != nil || !bytes.Equal(data, body) {
				t.Fatal("remembering changed the unsupported record", string(data), err)
			}
			if err := roots.forget("", roots.recentStamp()); err != nil {
				t.Fatal(err)
			}
			if err := roots.remember(path, opened); err != nil {
				t.Fatal(err)
			}
			if recent, err := roots.readRecent(); err != nil || !recent.Bound || recent.Identity != opened.ID {
				t.Fatal(recent, err)
			}
		})
	}
}

func TestRecentBindingRecoversRenameBeforeRecentPathIsUpdated(t *testing.T) {
	roots, path := identityTestRoot(t)
	if err := markNewRoot(path); err != nil {
		t.Fatal(err)
	}
	binding, err := roots.authorize(path, rootBinding{})
	if err != nil {
		t.Fatal(err)
	}
	if err := roots.remember(path, binding); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(path, ".studio-process.lock"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	next := filepath.Join(filepath.Dir(path), "Renamed")
	if err := roots.moveRoot(path, next, binding); err != nil {
		t.Fatal(err)
	}
	// Startup can be interrupted between moving the folder and updating the recent record.
	choice, err := roots.initial("")
	if err != nil || choice.dir != next || choice.expected.ID != binding.ID || choice.recent.Path != path {
		t.Fatal(choice, err)
	}
	if err := roots.refreshRecent(choice, &workspaceInstance{dir: next, binding: choice.expected}); err != nil {
		t.Fatal(err)
	}
	if recent, err := roots.readRecent(); err != nil || recent.Path != next || recent.Identity != binding.ID {
		t.Fatal(recent, err)
	}
	// A remembered path alone cannot restore an identity after loss of the installation binding.
	if err := os.Remove(filepath.Join(roots.dir, "renamed-workspaces.json")); err != nil {
		t.Fatal(err)
	}
	if _, err := roots.initial(""); !errors.Is(err, errWorkspaceReplaced) {
		t.Fatalf("opened a workspace with a missing installation binding: %v", err)
	}
}
