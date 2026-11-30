package desktop

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// File locking, identity, rooted opens, and no-replace renames follow the
// shared internal/platformfs contract. That package is owned by another
// worktree and is not in this checkout, so the helpers below are the
// temporary local implementation:
//
//	Lock(f *os.File, exclusive, nonblocking bool) error
//	Unlock(f *os.File) error
//	ErrLockBusy
//	Identity(f *os.File) (FileID, error)
//	OpenFile(root *os.Root, path string, flags int, mode fs.FileMode) (*os.File, error)
//	RenameNoReplace(dir *os.File, old, new string) error
//
// FileID.Device and FileID.Inode keep the macOS stat dev/ino values already
// stored in workspace records. RenameNoReplace is renameRootExclusive.
// Integrators should forward these helpers to internal/platformfs and drop
// the local bodies once that package is present.

// FileID is the stable identity of an open file.
type FileID struct {
	Device uint64
	Inode  uint64
	Links  uint64
}

// errLockBusy is the local stand-in for platformfs.ErrLockBusy.
var errLockBusy = errors.New("file lock busy")

func isLockBusy(err error) bool {
	return errors.Is(err, errLockBusy) || errors.Is(err, syscall.EWOULDBLOCK) || errors.Is(err, syscall.EAGAIN)
}

func singlePathElement(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsRune(name, 0) && !strings.ContainsAny(name, `/\`)
}

// safeRelativeName accepts a directory-relative rename operand. It rejects
// absolute paths and any "." or ".." component so a rename cannot escape the
// directory handle. A nested final component such as "stage/research" remains
// valid for an exclusive publication inside that directory.
func safeRelativeName(name string) bool {
	if name == "" || strings.ContainsRune(name, 0) || filepath.IsAbs(name) || name == "." {
		return false
	}
	if strings.HasPrefix(name, "/") || strings.HasPrefix(name, `\`) {
		return false
	}
	parts := strings.FieldsFunc(name, func(r rune) bool { return r == '/' || r == '\\' })
	if len(parts) == 0 {
		return false
	}
	for _, part := range parts {
		if part == "" || part == "." || part == ".." {
			return false
		}
	}
	return filepath.Clean(name) == name
}

// openRootFile opens one final path component inside root and does not follow
// a symlink at that component.
func openRootFile(root *os.Root, path string, flags int, mode fs.FileMode) (*os.File, error) {
	const allowed = os.O_WRONLY | os.O_RDWR | os.O_APPEND | os.O_CREATE | os.O_EXCL | os.O_SYNC | os.O_TRUNC
	if root == nil || !singlePathElement(path) || flags&^allowed != 0 || mode&^0o777 != 0 {
		return nil, os.ErrInvalid
	}
	dir, err := root.Open(".")
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	return openAtNoFollow(dir, path, flags, mode)
}
