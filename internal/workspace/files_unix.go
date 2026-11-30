//go:build unix

package workspace

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"

	"scistation.local/desktop/internal/platformfs"
)

func openProjectLock(project string, _ *os.Root) (*os.File, error) {
	path := filepath.Join(os.TempDir(), fmt.Sprintf("roundtable-workspace-locks-%d", os.Getuid()))
	if err := os.Mkdir(path, 0700); err != nil && !errors.Is(err, fs.ErrExist) {
		return nil, err
	}
	dir, err := ManagedOpenDirectory(path)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	info, err := dir.Stat(".")
	if err != nil || !info.IsDir() || info.Mode().Perm() != 0700 {
		return nil, invalid("workspace lock directory is unsafe")
	}
	if st, ok := info.Sys().(*syscall.Stat_t); !ok || st.Uid != uint32(os.Getuid()) {
		return nil, invalid("workspace lock directory has an unexpected owner")
	}
	sum := sha256.Sum256([]byte(project))
	name := hex.EncodeToString(sum[:]) + ".lock"
	file, err := platformfs.OpenFile(dir, name, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if errors.Is(err, fs.ErrExist) {
		return platformfs.OpenFile(dir, name, os.O_RDWR, 0)
	}
	return file, err
}

func checkGrantLocation(_ *os.Root, _ string) error { return nil }

func removeManagedTree(dir *os.Root, name string) error { return dir.RemoveAll(name) }
