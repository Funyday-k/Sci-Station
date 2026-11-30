package platformfs

import (
	"golang.org/x/sys/unix"
	"io/fs"
	"os"
	"runtime"
)

func RenameNoReplaceAt(from *os.File, old string, to *os.File, next string) error {
	if !ValidName(old) || !ValidName(next) {
		return fs.ErrInvalid
	}
	err := unix.Renameat2(int(from.Fd()), old, int(to.Fd()), next, unix.RENAME_NOREPLACE)
	runtime.KeepAlive(from)
	runtime.KeepAlive(to)
	return err
}
