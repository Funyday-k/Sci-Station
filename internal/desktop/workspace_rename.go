package desktop

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"scistation.local/desktop/internal/platformfs"
	"scistation.local/desktop/internal/workspace"
)

// This registry is installation-owned. A file supplied inside a research root
// cannot nominate another workspace's WebKit origin or Keychain account.
type rootBinding struct {
	disk      json.RawMessage
	ID        string   `json:"id"`
	Device    uint64   `json:"device"`
	Directory uint64   `json:"directory"`
	Marker    uint64   `json:"marker"`
	Paths     []string `json:"paths"`
}

type bindingIndex struct {
	records []rootBinding
	fields  map[string]json.RawMessage
}

func (r desktopRoots) bindingIndex() (bindingIndex, error) {
	index := bindingIndex{fields: map[string]json.RawMessage{"version": json.RawMessage("1")}}
	b, err := workspace.ManagedReadFile(filepath.Join(r.dir, "renamed-workspaces.json"))
	if errors.Is(err, os.ErrNotExist) {
		return index, nil
	}
	if err != nil {
		return index, err
	}
	var fields map[string]json.RawMessage
	var version int
	var list []json.RawMessage
	invalid := errors.New("invalid workspace relocation registry")
	if json.Unmarshal(b, &fields) != nil || json.Unmarshal(fields["version"], &version) != nil || version != 1 ||
		json.Unmarshal(fields["records"], &list) != nil || list == nil {
		return index, invalid
	}
	index.fields = fields
	for _, raw := range list {
		var record rootBinding
		if json.Unmarshal(raw, &record) != nil || record.Directory == 0 || record.Marker == 0 || len(record.Paths) == 0 {
			return index, invalid
		}
		id, err := hex.DecodeString(record.ID)
		if err != nil || len(id) != 32 {
			return index, invalid
		}
		for _, path := range record.Paths {
			if !filepath.IsAbs(path) || filepath.Clean(path) != path {
				return index, invalid
			}
		}
		record.disk = raw
		index.records = append(index.records, record)
	}
	return index, nil
}
func (r desktopRoots) saveBinding(index bindingIndex, record rootBinding) error {
	rows := make([]json.RawMessage, 0, len(index.records)+1)
	var prior json.RawMessage
	for _, item := range index.records {
		if item.matches(record) {
			prior = item.disk
		} else {
			rows = append(rows, item.disk)
		}
	}
	latest, err := overlayFields(prior, record)
	if err != nil {
		return err
	}
	rows = append(rows, latest)
	index.fields["records"], err = json.Marshal(rows)
	if err != nil {
		return err
	}
	data, err := json.Marshal(index.fields)
	if err != nil {
		return err
	}
	return workspace.ManagedAtomicWrite(filepath.Join(r.dir, "renamed-workspaces.json"), data)
}
func folderIdentity(path string) (rootBinding, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return rootBinding{}, err
	}
	if platformfs.IsLink(info) || !info.IsDir() {
		return rootBinding{}, os.ErrPermission
	}
	root, err := workspace.ManagedOpenDirectory(path)
	if err != nil {
		return rootBinding{}, err
	}
	defer root.Close()
	return readRootIdentity(root, info)
}

func folderIdentityAt(parent *os.Root, name string) (rootBinding, error) {
	info, err := parent.Lstat(name)
	if err != nil {
		return rootBinding{}, err
	}
	if platformfs.IsLink(info) || !info.IsDir() {
		return rootBinding{}, os.ErrPermission
	}
	root, err := platformfs.OpenDirectoryAt(parent, name)
	if err != nil {
		return rootBinding{}, err
	}
	defer root.Close()
	return readRootIdentity(root, info)
}

func directoryIdentity(path string) (platformfs.FileID, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return platformfs.FileID{}, err
	}
	if platformfs.IsLink(info) || !info.IsDir() {
		return platformfs.FileID{}, os.ErrPermission
	}
	root, err := workspace.ManagedOpenDirectory(path)
	if err != nil {
		return platformfs.FileID{}, err
	}
	defer root.Close()
	return readDirectoryIdentity(root, info)
}

func directoryIdentityAt(parent *os.Root, name string) (platformfs.FileID, error) {
	info, err := parent.Lstat(name)
	if err != nil {
		return platformfs.FileID{}, err
	}
	if platformfs.IsLink(info) || !info.IsDir() {
		return platformfs.FileID{}, os.ErrPermission
	}
	root, err := platformfs.OpenDirectoryAt(parent, name)
	if err != nil {
		return platformfs.FileID{}, err
	}
	defer root.Close()
	return readDirectoryIdentity(root, info)
}

func readDirectoryIdentity(root *os.Root, info os.FileInfo) (platformfs.FileID, error) {
	directory, err := root.Open(".")
	if err != nil {
		return platformfs.FileID{}, err
	}
	defer directory.Close()
	opened, err := directory.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return platformfs.FileID{}, os.ErrPermission
	}
	id, err := platformfs.Identity(directory)
	if err != nil {
		return platformfs.FileID{}, err
	}
	if id.Inode == 0 {
		return platformfs.FileID{}, os.ErrPermission
	}
	return id, nil
}

func readRootIdentity(root *os.Root, info os.FileInfo) (rootBinding, error) {
	id, err := readDirectoryIdentity(root, info)
	if err != nil {
		return rootBinding{}, err
	}
	identity := rootBinding{Device: id.Device, Directory: id.Inode}
	marker, err := platformfs.OpenFile(root, rootMarker, os.O_RDONLY, 0)
	if errors.Is(err, os.ErrNotExist) {
		return identity, nil
	}
	if err != nil {
		return rootBinding{}, err
	}
	defer marker.Close()
	markerID, err := platformfs.Identity(marker)
	if err != nil {
		return rootBinding{}, err
	}
	if markerID.Device != identity.Device || markerID.Inode == 0 {
		return rootBinding{}, os.ErrPermission
	}
	openedMarker, err := marker.Stat()
	current, checkErr := root.Lstat(rootMarker)
	if err != nil || checkErr != nil || platformfs.IsLink(current) || !os.SameFile(openedMarker, current) {
		return rootBinding{}, os.ErrPermission
	}
	identity.Marker = markerID.Inode
	return identity, nil
}
func (b rootBinding) matches(other rootBinding) bool {
	return b.Device == other.Device && b.Directory == other.Directory && b.Marker != 0 && b.Marker == other.Marker
}

var errWorkspaceReplaced = errors.New("记住的工作区已被替换 / Remembered workspace was replaced")

func (index bindingIndex) forEntity(actual rootBinding) (rootBinding, bool) {
	for _, record := range index.records {
		if record.matches(actual) {
			return record, true
		}
	}
	return rootBinding{}, false
}

func (r desktopRoots) authorize(path string, expected rootBinding) (rootBinding, error) {
	var bound rootBinding
	err := r.withRecentLock(func() error {
		index, err := r.bindingIndex()
		if err != nil {
			return err
		}
		actual, err := folderIdentity(path)
		if err != nil {
			return err
		}
		if actual.Marker == 0 || (expected.Marker != 0 && !expected.matches(actual)) {
			return errWorkspaceReplaced
		}
		if record, exists := index.forEntity(actual); exists {
			if expected.ID != "" && expected.ID != record.ID {
				return errWorkspaceReplaced
			}
			if !slices.Contains(record.Paths, path) {
				record.Paths = append(record.Paths, path)
				if err := r.saveBinding(index, record); err != nil {
					return err
				}
			}
			bound = record
			return nil
		}

		if expected.ID != "" {
			return errWorkspaceReplaced
		}
		var id [32]byte
		rand.Read(id[:])
		actual.ID, actual.Paths = hex.EncodeToString(id[:]), []string{path}
		if err := r.saveBinding(index, actual); err != nil {
			return err
		}
		bound = actual
		return nil
	})
	return bound, err
}

func (r desktopRoots) recordedRoot(recent recentWorkspace) (rootChoice, error) {
	index, err := r.bindingIndex()
	if err != nil {
		return rootChoice{}, err
	}
	var recorded rootBinding
	for _, record := range index.records {
		if record.ID == recent.Identity {
			recorded = record
			break
		}
	}
	if recorded.ID == "" {
		return rootChoice{}, errWorkspaceReplaced
	}
	path := recent.Path
	actual, err := folderIdentity(path)
	switch {
	case err == nil:
		if !recorded.matches(actual) {
			return rootChoice{}, errWorkspaceReplaced
		}
		return rootChoice{dir: path, expected: recorded}, nil
	case errors.Is(err, os.ErrNotExist):
		for i := len(recorded.Paths) - 1; i >= 0; i-- {
			p := recorded.Paths[i]
			if current, issue := folderIdentity(p); issue == nil && recorded.matches(current) {
				return rootChoice{dir: p, expected: recorded}, nil
			}
		}
		// Let normal opening report that the previously selected folder is
		// unavailable. A moved folder with an unknown path needs the picker.
		return rootChoice{dir: path, expected: recorded}, nil
	default:
		return rootChoice{}, errWorkspaceReplaced
	}
}

// Acquire the original process lock before moving (kept open across the rename
// on Unix; released right before an identity-checked rename on Windows, where
// NTFS rejects renaming a directory with open child handles). Record the
// directory identity before publishing its new name so a crash is recoverable.
func (r desktopRoots) moveRoot(from, to string, expected rootBinding) error {
	if filepath.Dir(from) != filepath.Dir(to) || from == to || !validWorkspaceName(filepath.Base(to)) || strings.HasPrefix(filepath.Base(to), ".") {
		return os.ErrInvalid
	}
	guard, err := workspace.ManagedOpenFile(filepath.Join(from, ".studio-process.lock"), os.O_RDWR, 0)
	if err != nil {
		return err
	}
	defer func() {
		if guard != nil {
			_ = guard.Close()
		}
	}()
	if err = platformfs.Lock(guard, true, true); err != nil {
		return err
	}
	return r.withRecentLock(func() error {
		current, err := folderIdentity(from)
		if err != nil {
			return err
		}
		if !current.matches(expected) {
			return errors.New("工作区文件夹已改变 / Workspace folder changed")
		}
		dir, err := workspace.ManagedOpenDirectory(filepath.Dir(from))
		if err != nil {
			return err
		}
		defer dir.Close()
		if _, err := dir.Lstat(filepath.Base(to)); !errors.Is(err, os.ErrNotExist) {
			return errors.New("目标文件夹已存在 / Destination already exists")
		}
		index, err := r.bindingIndex()
		if err != nil {
			return err
		}
		bind, exists := index.forEntity(current)
		if !exists || bind.ID != expected.ID {
			return errWorkspaceReplaced
		}
		current.ID = bind.ID
		current.Paths = append([]string(nil), bind.Paths...)
		for _, p := range []string{from, to} {
			if !slices.Contains(current.Paths, p) {
				current.Paths = append(current.Paths, p)
			}
		}
		if err := r.saveBinding(index, current); err != nil {
			return err
		}
		fd, err := dir.Open(".")
		if err != nil {
			return err
		}
		defer fd.Close()
		return renameWorkspaceRoot(dir, fd, from, to, current, &guard)
	})
}

func matchesDirectoryFileID(actual platformfs.FileID, expected rootBinding) bool {
	return expected.Directory != 0 && actual.Device == expected.Device && actual.Inode == expected.Directory
}

// resolveRenameRollbackLocation inspects actual directory identities after a
// failed reverse rename so the desktop shell neither strands an already-returned
// workspace on the Welcome screen nor claims the workspace remains at a missing
// path, even when the marker file inside the directory cannot be opened.
func resolveRenameRollbackLocation(oldDir, targetDir string, identity rootBinding, openErr, rollbackErr error) (reopenOld bool, err error) {
	if actual, statErr := folderIdentity(oldDir); statErr == nil && identity.matches(actual) {
		return true, errors.Join(openErr, rollbackErr)
	}
	if id, statErr := directoryIdentity(oldDir); statErr == nil && matchesDirectoryFileID(id, identity) {
		return false, errors.Join(openErr, fmt.Errorf("回滚重命名失败，工作区当前位于 %s / Rollback failed; workspace is at %s: %w", oldDir, oldDir, rollbackErr))
	}
	if id, statErr := directoryIdentity(targetDir); statErr == nil && matchesDirectoryFileID(id, identity) {
		return false, errors.Join(openErr, fmt.Errorf("回滚重命名失败，工作区当前位于 %s / Rollback failed; workspace remains at %s: %w", targetDir, targetDir, rollbackErr))
	}
	return false, errors.Join(openErr, fmt.Errorf("回滚重命名失败，工作区已不在 %s 或 %s / Rollback failed and workspace is no longer at %s or %s: %w", oldDir, targetDir, oldDir, targetDir, rollbackErr))
}
func (a *apiServer) rootIdentity() string {
	return a.boundRootID
}

func (a *apiServer) workspaceDisplay() string {
	return rootDisplay(a.workspaceDir)
}
func (s *workspaceInstance) displayName() string {
	if s.api != nil {
		return s.api.workspaceDisplay()
	}
	return rootDisplay(s.dir)
}
