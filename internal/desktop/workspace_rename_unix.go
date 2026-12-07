//go:build !windows

package desktop

import (
	"os"
	"path/filepath"

	"scistation.local/desktop/internal/platformfs"
)

func renameWorkspaceRoot(_ *os.Root, parent *os.File, from, to string, _ rootBinding, _ **os.File) error {
	// Unix permits renaming a directory while holding its process lock open.
	return platformfs.RenameNoReplace(parent, filepath.Base(from), filepath.Base(to))
}
