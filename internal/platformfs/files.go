// Package platformfs implements operations relative to pinned directories.
package platformfs

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// FileID describes an opened object, including its hard link count.
type FileID struct {
	Device, Inode, Links uint64
}

// ValidName reports whether name is an unambiguous single filesystem entry.
func ValidName(name string) bool {
	return name != "." && name != ".." && filepath.IsLocal(name) &&
		filepath.Base(name) == name && !strings.ContainsRune(name, 0) && validOSName(name)
}

// OpenDirectoryAt pins every component. Its result remains scoped to the
// opened directory if an ancestor is renamed during the operation.
func OpenDirectoryAt(root *os.Root, path string) (*os.Root, error) {
	return WalkDirectory(root, path, 0)
}

// WalkDirectory optionally creates missing components with mode.
func WalkDirectory(root *os.Root, path string, mode fs.FileMode) (*os.Root, error) {
	if path == "." {
		return root.OpenRoot(".")
	}
	current := root
	for _, name := range strings.Split(filepath.FromSlash(path), string(filepath.Separator)) {
		next, err := openDirectoryEntry(current, name, mode)
		if current != root {
			current.Close()
		}
		if err != nil {
			return nil, err
		}
		current = next
	}
	return current, nil
}

func openDirectoryEntry(root *os.Root, name string, mode fs.FileMode) (*os.Root, error) {
	if !ValidName(name) {
		return nil, fs.ErrInvalid
	}
	pinned, err := openEntry(root, name, os.O_RDONLY, 0, true)
	if os.IsNotExist(err) && mode != 0 {
		if err = Mkdir(root, name, mode); err == nil || os.IsExist(err) {
			pinned, err = openEntry(root, name, os.O_RDONLY, 0, true)
		}
	}
	if err != nil {
		return nil, err
	}
	defer pinned.Close()
	info, err := pinned.Stat()
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || IsLink(info) {
		return nil, fs.ErrPermission
	}
	next, err := root.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	opened, err := next.Stat(".")
	entry, entryErr := root.Lstat(name)
	if err == nil && entryErr == nil && !IsLink(entry) && os.SameFile(info, opened) && os.SameFile(info, entry) {
		return next, nil
	}
	next.Close()
	if err != nil {
		return nil, err
	}
	return nil, fs.ErrPermission
}

// OpenFile opens regular files without following links at any component.
// Truncation only occurs after inspecting the opened object.
func OpenFile(root *os.Root, path string, flags int, mode fs.FileMode) (*os.File, error) {
	path = filepath.FromSlash(path)
	parts := strings.Split(path, string(filepath.Separator))
	name := parts[len(parts)-1]
	if !ValidName(name) {
		return nil, fs.ErrInvalid
	}
	if len(parts) > 1 {
		parent, err := OpenDirectoryAt(root, strings.Join(parts[:len(parts)-1], string(filepath.Separator)))
		if err != nil {
			return nil, err
		}
		defer parent.Close()
		root = parent
	}
	f, err := openEntry(root, name, flags&^os.O_TRUNC, mode, false)
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err == nil && (IsLink(info) || !info.Mode().IsRegular()) {
		err = fs.ErrPermission
	}
	if err == nil && flags&os.O_TRUNC != 0 {
		err = f.Truncate(0)
	}
	if err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

func RenameNoReplace(dir *os.File, old, next string) error {
	return RenameNoReplaceAt(dir, old, dir, next)
}
