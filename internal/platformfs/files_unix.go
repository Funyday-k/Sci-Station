//go:build unix

package platformfs

import (
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"syscall"

	"golang.org/x/sys/unix"
)

const ErrLockBusy = syscall.EWOULDBLOCK

func FinalPath(f *os.File) (string, error) { return f.Name(), nil }

func validOSName(name string) bool { return true }
func IsLink(info fs.FileInfo) bool { return info.Mode()&fs.ModeSymlink != 0 }

func openEntry(root *os.Root, name string, flags int, mode fs.FileMode, directory bool) (*os.File, error) {
	dir, err := root.Open(".")
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	if directory {
		flags |= unix.O_DIRECTORY
	}
	fd, err := unix.Openat(int(dir.Fd()), name, flags|unix.O_CLOEXEC|unix.O_NOFOLLOW|unix.O_NONBLOCK, uint32(mode.Perm()))
	if err != nil {
		return nil, &os.PathError{Op: "openat", Path: name, Err: err}
	}
	return os.NewFile(uintptr(fd), filepath.Join(root.Name(), name)), nil
}

func Identity(f *os.File) (FileID, error) {
	info, err := f.Stat()
	if err != nil {
		return FileID{}, err
	}
	st := info.Sys().(*syscall.Stat_t)
	return FileID{Device: uint64(st.Dev), Inode: uint64(st.Ino), Links: uint64(st.Nlink)}, nil
}

func flock(f *os.File, op int) error {
	for {
		err := unix.Flock(int(f.Fd()), op)
		runtime.KeepAlive(f)
		if err != unix.EINTR {
			return err
		}
	}
}
func Lock(f *os.File, exclusive, nonblocking bool) error {
	op := unix.LOCK_SH
	if exclusive {
		op = unix.LOCK_EX
	}
	if nonblocking {
		op |= unix.LOCK_NB
	}
	return flock(f, op)
}
func Unlock(f *os.File) error        { return flock(f, unix.LOCK_UN) }
func SyncDirectory(f *os.File) error { return f.Sync() }

func Rename(from *os.File, old string, to *os.File, next string) error {
	if !ValidName(old) || !ValidName(next) {
		return fs.ErrInvalid
	}
	err := unix.Renameat(int(from.Fd()), old, int(to.Fd()), next)
	runtime.KeepAlive(from)
	runtime.KeepAlive(to)
	return err
}

func Mkdir(root *os.Root, name string, mode fs.FileMode) error {
	if !ValidName(name) {
		return fs.ErrInvalid
	}
	return root.Mkdir(name, mode)
}

func OpenStagedFile(root *os.Root, name, target string, mode fs.FileMode, exists bool) (*os.File, error) {
	return OpenFile(root, name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
}
