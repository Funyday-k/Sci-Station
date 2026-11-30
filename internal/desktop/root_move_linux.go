package desktop

import (
	"os"

	"golang.org/x/sys/unix"
)

// renameRootExclusive is the local stand-in for platformfs.RenameNoReplace.
func renameRootExclusive(dir *os.File, from, to string) error {
	if dir == nil || !safeRelativeName(from) || !safeRelativeName(to) {
		return os.ErrInvalid
	}
	return unix.Renameat2(int(dir.Fd()), from, int(dir.Fd()), to, unix.RENAME_NOREPLACE)
}
