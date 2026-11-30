//go:build unix

package desktop

import (
	"fmt"
	"io/fs"
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

func lockFile(f *os.File, exclusive, nonblocking bool) error {
	if f == nil {
		return os.ErrInvalid
	}
	how := syscall.LOCK_SH
	if exclusive {
		how = syscall.LOCK_EX
	}
	if nonblocking {
		how |= syscall.LOCK_NB
	}
	err := syscall.Flock(int(f.Fd()), how)
	if err == syscall.EAGAIN || err == syscall.EWOULDBLOCK {
		return fmt.Errorf("%w: %w", errLockBusy, err)
	}
	return err
}

func unlockFile(f *os.File) error {
	if f == nil {
		return os.ErrInvalid
	}
	return syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
}

func fileIdentity(f *os.File) (FileID, error) {
	if f == nil {
		return FileID{}, os.ErrInvalid
	}
	var st unix.Stat_t
	if err := unix.Fstat(int(f.Fd()), &st); err != nil {
		return FileID{}, err
	}
	return FileID{Device: uint64(st.Dev), Inode: uint64(st.Ino), Links: uint64(st.Nlink)}, nil
}

func openIdentityHandle(path string) (*os.File, error) {
	return os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
}

func openAtNoFollow(dir *os.File, name string, flags int, mode fs.FileMode) (*os.File, error) {
	if dir == nil {
		return nil, os.ErrInvalid
	}
	openFlags := flags | unix.O_NOFOLLOW | unix.O_CLOEXEC
	if flags&(os.O_WRONLY|os.O_RDWR) == 0 {
		openFlags |= unix.O_NONBLOCK
	}
	fd, err := unix.Openat(int(dir.Fd()), name, openFlags, uint32(mode.Perm()))
	if err != nil {
		return nil, &os.PathError{Op: "open", Path: name, Err: err}
	}
	return os.NewFile(uintptr(fd), name), nil
}
