package platformfs

import (
	"golang.org/x/sys/unix"
	"io/fs"
	"os"
	"runtime"
)

func RenameNoReplace(dir *os.File, old, next string) error {
	if !ValidName(old) || !ValidName(next) {
		return fs.ErrInvalid
	}
	fd := int(dir.Fd())
	err := unix.RenameatxNp(fd, old, fd, next, unix.RENAME_EXCL)
	runtime.KeepAlive(dir)
	return err
}
