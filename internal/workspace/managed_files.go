package workspace

import (
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"scistation.local/desktop/internal/platformfs"
)

// macOS presents the system temporary directories via /var and /tmp. Accept
// only these system aliases and pin every remaining directory without links.
func managedPath(path string) (string, error) {
	if path == "" {
		return "", fs.ErrInvalid
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	if runtime.GOOS == "darwin" {
		for _, alias := range []string{"/tmp", "/var"} {
			if path == alias || strings.HasPrefix(path, alias+"/") {
				if link, err := os.Readlink(alias); err == nil && (link == "private"+alias || link == "/private"+alias) {
					path = "/private" + path
				}
			}
		}
	}
	return path, nil
}

func ManagedOpenDirectory(path string) (*os.Root, error) {
	absolute, err := managedPath(path)
	if err != nil {
		return nil, err
	}
	return openDirectoryNoLinks(absolute)
}

func ManagedMkdirAll(path string, mode fs.FileMode) error {
	absolute, err := managedPath(path)
	if err != nil {
		return err
	}
	root, err := openDirectory(absolute, mode)
	if err != nil {
		return err
	}
	return root.Close()
}

func managedParent(path string) (*os.Root, string, error) {
	absolute, err := managedPath(path)
	if err != nil {
		return nil, "", err
	}
	name := filepath.Base(absolute)
	if !platformfs.ValidName(name) {
		return nil, "", fs.ErrInvalid
	}
	root, err := openDirectoryNoLinks(filepath.Dir(absolute))
	return root, name, err
}

func ManagedMkdir(path string, mode fs.FileMode) error {
	dir, name, err := managedParent(path)
	if err != nil {
		return err
	}
	defer dir.Close()
	return platformfs.Mkdir(dir, name, mode)
}

func validManagedEntry(dir *os.Root, name string, allowMissing bool) error {
	info, err := dir.Lstat(name)
	if allowMissing && errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if platformfs.IsLink(info) || !info.Mode().IsRegular() && !info.IsDir() {
		return fmt.Errorf("%w: invalid managed entry %s", fs.ErrPermission, name)
	}
	return nil
}

func ManagedOpenFile(path string, flags int, mode fs.FileMode) (*os.File, error) {
	dir, name, err := managedParent(path)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	return platformfs.OpenFile(dir, name, flags, mode)
}

func ManagedReadFile(path string) ([]byte, error) {
	f, err := ManagedOpenFile(path, os.O_RDONLY, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(f)
}

func managedTemp(root *os.Root, pattern string) (*os.File, error) {
	var key [16]byte
	if _, err := rand.Read(key[:]); err != nil {
		return nil, err
	}
	name := strings.TrimSuffix(pattern, "*") + fmt.Sprintf("%x", key[:])
	return platformfs.OpenFile(root, name, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
}

func ManagedCreateTemp(dir, pattern string) (*os.File, error) {
	root, err := ManagedOpenDirectory(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return managedTemp(root, pattern)
}

func ManagedAtomicWrite(path string, data []byte) error {
	root, name, err := managedParent(path)
	if err != nil {
		return err
	}
	defer root.Close()
	return ManagedAtomicWriteAt(root, name, data)
}

// ManagedAtomicWriteAt publishes a direct child of an already verified root.
func ManagedAtomicWriteAt(root *os.Root, name string, data []byte) error {
	if !platformfs.ValidName(name) {
		return fs.ErrInvalid
	}
	if err := validManagedEntry(root, name, true); err != nil {
		return err
	}
	f, err := managedTemp(root, ".write-")
	if err != nil {
		return err
	}
	temporary := filepath.Base(f.Name())
	defer root.Remove(temporary)
	if _, err = f.Write(data); err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	d, err := root.Open(".")
	if err != nil {
		return err
	}
	defer d.Close()
	if err = platformfs.Rename(d, temporary, d, name); err != nil {
		return err
	}
	return platformfs.SyncDirectory(d)
}

// Pin both parents for cross-directory publication (PDF import, project trash).
func ManagedRename(from, to string) error {
	src, old, err := managedParent(from)
	if err != nil {
		return err
	}
	defer src.Close()
	dst, next, err := managedParent(to)
	if err != nil {
		return err
	}
	defer dst.Close()
	if err := validManagedEntry(src, old, false); err != nil {
		return err
	}
	if err := validManagedEntry(dst, next, true); err != nil {
		return err
	}
	a, err := src.Open(".")
	if err != nil {
		return err
	}
	defer a.Close()
	b, err := dst.Open(".")
	if err != nil {
		return err
	}
	defer b.Close()
	return platformfs.Rename(a, old, b, next)
}

func ManagedRemove(path string) error {
	dir, name, err := managedParent(path)
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Remove(name)
}

func ManagedRemoveAll(path string) error {
	dir, name, err := managedParent(path)
	if err != nil {
		return err
	}
	defer dir.Close()
	return removeManagedTree(dir, name)
}

func ManagedReadDir(path string) ([]fs.DirEntry, error) {
	dir, err := ManagedOpenDirectory(path)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	return fs.ReadDir(dir.FS(), ".")
}
