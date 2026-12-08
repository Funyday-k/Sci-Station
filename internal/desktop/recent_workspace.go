package desktop

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"scistation.local/desktop/internal/platformfs"
	"scistation.local/desktop/internal/workspace"
)

type recentWorkspace struct {
	Version  int    `json:"version"`
	Path     string `json:"path"`
	Identity string `json:"identity"`
	Bound    bool   `json:"bound"`
}

func (r desktopRoots) readRecent() (recentWorkspace, error) {
	data, err := workspace.ManagedReadFile(filepath.Join(r.dir, "last-workspace.json"))
	if errors.Is(err, os.ErrNotExist) {
		return recentWorkspace{}, nil
	}
	if err != nil {
		return recentWorkspace{}, err
	}
	return decodeRecent(data)
}

func decodeRecent(data []byte) (recentWorkspace, error) {
	var recent recentWorkspace
	if json.Unmarshal(data, &recent) != nil || recent.Version != 1 || !recent.Bound || recent.Identity == "" ||
		!filepath.IsAbs(recent.Path) || filepath.Clean(recent.Path) != recent.Path || strings.ContainsRune(recent.Path, 0) {
		return recentWorkspace{}, errors.New("上次工作区的位置记录无法读取 / Unrecognized recent-workspace record")
	}
	return recent, nil
}

func (r desktopRoots) last() (string, error) {
	choice, err := r.initial("")
	return choice.dir, err
}

func (r desktopRoots) remember(path string, binding rootBinding) error {
	return r.withRecentLock(func() error { return r.writeRecent(path, binding) })
}

func overlayFields(raw json.RawMessage, value any) (json.RawMessage, error) {
	known, err := json.Marshal(value)
	if err != nil || len(raw) == 0 {
		return known, err
	}
	var original, fields map[string]json.RawMessage
	if err = json.Unmarshal(raw, &original); err != nil {
		return nil, err
	}
	if original == nil {
		return known, nil
	}
	if err = json.Unmarshal(known, &fields); err != nil {
		return nil, err
	}
	for key, value := range fields {
		original[key] = value
	}
	return json.Marshal(original)
}

func (r desktopRoots) writeRecent(path string, binding rootBinding) error {
	actual, err := folderIdentity(path)
	if err != nil || binding.ID == "" || !binding.matches(actual) {
		return errWorkspaceReplaced
	}
	file := filepath.Join(r.dir, "last-workspace.json")
	data, err := workspace.ManagedReadFile(file)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err == nil {
		if _, err := decodeRecent(data); err != nil {
			return err
		}
	}
	raw, err := overlayFields(data, recentWorkspace{Version: 1, Path: path, Identity: binding.ID, Bound: true})
	if err != nil {
		return err
	}
	return atomicFile(file, raw)
}

func (r desktopRoots) refreshRecent(choice rootChoice, instance *workspaceInstance) error {
	prior := choice.recent
	if (prior.Path == "" && !choice.rememberDefault) || prior.Path == instance.dir {
		return nil
	}
	return r.withRecentLock(func() error {
		current, err := r.readRecent()
		if err != nil || current != prior {
			return err
		}
		return r.writeRecent(instance.dir, instance.binding)
	})
}

func (r desktopRoots) afterRename(path string, binding rootBinding) error {
	return r.withRecentLock(func() error {
		recent, err := r.readRecent()
		if err != nil || recent.Path == "" {
			return err
		}
		if recent.Identity == binding.ID {
			return r.writeRecent(path, binding)
		}
		return nil
	})
}
func (r desktopRoots) recentStamp() string {
	data, err := workspace.ManagedReadFile(filepath.Join(r.dir, "last-workspace.json"))
	if err != nil {
		return ""
	}
	return fmt.Sprintf("%x", sha256.Sum256(data))
}

// Serialize recent-root mutations across desktop processes; an older window
// cannot clear the newer window's remembered selection.
func (r desktopRoots) withRecentLock(operation func() error) error {
	if err := workspace.ManagedMkdirAll(r.dir, 0700); err != nil {
		return err
	}
	f, err := workspace.ManagedOpenFile(filepath.Join(r.dir, ".recent.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	if err = platformfs.Lock(f, true, false); err != nil {
		return err
	}
	return operation()
}
func (r desktopRoots) forget(expected string, stamp ...string) error {
	return r.withRecentLock(func() error {
		if len(stamp) > 0 && stamp[0] != r.recentStamp() {
			return errors.New("最近工作区已改变 / Recent workspace changed")
		}
		path, err := r.last()
		if err != nil && expected != "" {
			return err
		}
		if expected != "" && path != expected {
			return nil
		}
		err = workspace.ManagedRemove(filepath.Join(r.dir, "last-workspace.json"))
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	})
}
