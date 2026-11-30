package workspace

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	"golang.org/x/sys/windows"
	"scistation.local/desktop/internal/platformfs"
)

// LocalAppData is the OS-selected per-user location. All processes opening
// the same physical project use the same lock, including case variants.
func openProjectLock(_ string, project *os.Root) (*os.File, error) {
	f, err := project.Open(".")
	if err != nil {
		return nil, err
	}
	id, err := platformfs.Identity(f)
	f.Close()
	if err != nil {
		return nil, err
	}
	base, err := windows.KnownFolderPath(windows.FOLDERID_LocalAppData, 0)
	if err != nil {
		return nil, err
	}
	root, err := ManagedOpenDirectory(base)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	locks, err := platformfs.WalkDirectory(root, "Sci-Station/workspace-locks", 0700)
	if err != nil {
		return nil, err
	}
	defer locks.Close()
	return platformfs.OpenFile(locks, fmt.Sprintf("%x-%x.lock", id.Device, id.Inode), os.O_CREATE|os.O_RDWR, 0600)
}

// Resolve drive aliases against the selected handle before accepting a grant.
func checkGrantLocation(project *os.Root, home string) error {
	dir, err := project.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	projectPath, err := platformfs.FinalPath(dir)
	if err != nil {
		return err
	}
	profile, err := os.Open(home)
	if err != nil {
		return err
	}
	defer profile.Close()
	homePath, err := platformfs.FinalPath(profile)
	if err != nil {
		return err
	}
	if filepath.Dir(projectPath) == projectPath || containsDirectory(projectPath, homePath) {
		return invalid("select one project, not a filesystem root or the whole home directory")
	}
	return nil
}

// os.Root.RemoveAll recognizes Windows name-surrogate tags. Stop at every
// reparse tag, including filter-defined directory entries.
func removeManagedTree(parent *os.Root, name string) error {
	if !platformfs.ValidName(name) {
		return fs.ErrInvalid
	}
	info, err := parent.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if info.IsDir() && !platformfs.IsLink(info) {
		dir, err := platformfs.OpenDirectoryAt(parent, name)
		if err != nil {
			return err
		}
		defer dir.Close()
		children, err := fs.ReadDir(dir.FS(), ".")
		if err != nil {
			return err
		}
		for _, child := range children {
			if err := removeManagedTree(dir, child.Name()); err != nil {
				return err
			}
		}
	}
	err = parent.Remove(name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}
