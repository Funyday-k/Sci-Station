package knowledge

import (
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"strings"

	"scistation.local/desktop/internal/platformfs"
	"scistation.local/desktop/internal/workspace"
)

var errUnsafePath = fmt.Errorf("unsafe Knowledge path: %w", fs.ErrPermission)

func isUnsafePath(err error) bool { return errors.Is(err, errUnsafePath) }

type files struct {
	root        string
	check       func() error
	identity    fs.FileInfo
	workspaceID string
}

// newFiles binds future accesses to the authorized Research Root's identity.
// Each operation opens and pins that directory anew, so there is no handle to
// retain when the service or its authorization goes away.
func newFiles(root string, check func() error) (files, error) {
	f := files{root: root, check: check}
	handle, err := f.openRoot()
	if err != nil {
		return files{}, err
	}
	defer handle.Close()
	directory, err := handle.Open(".")
	if err != nil {
		return files{}, err
	}
	defer directory.Close()
	f.identity, err = directory.Stat()
	if err != nil {
		return files{}, err
	}
	id, err := platformfs.Identity(directory)
	if err != nil {
		return files{}, err
	}
	// Relocating the same workspace retains its receipts. A different
	// directory installed at the old spelling cannot inherit its operations.
	f.workspaceID = ByteDigest([]byte(fmt.Sprintf("%d/%d", id.Device, id.Inode)))
	return f, nil
}

type knowledgePath struct {
	parts      []string
	collection string
	depth      int
}

func parseKnowledgePath(rel string) (knowledgePath, error) {
	if !fs.ValidPath(rel) || strings.ContainsRune(rel, '\\') {
		return knowledgePath{}, errUnsafePath
	}
	parts := strings.Split(rel, "/")
	for _, part := range parts {
		if !platformfs.ValidName(part) {
			return knowledgePath{}, errUnsafePath
		}
	}
	if len(parts) >= 2 && parts[0] == "knowledge" {
		switch parts[1] {
		case "atoms", "relations", "archive", "history":
			return knowledgePath{parts, parts[1], 2}, nil
		}
	}
	if len(parts) >= 3 && parts[0] == ".sci-station" && parts[1] == "knowledge" && parts[2] == "recovery" {
		return knowledgePath{parts, "recovery", 3}, nil
	}
	return knowledgePath{}, errUnsafePath
}

func (p knowledgePath) hasEntry() bool { return len(p.parts) > p.depth }

func (p knowledgePath) primary() bool {
	return p.hasEntry() && (p.collection == "atoms" || p.collection == "relations" || p.collection == "archive")
}

func (p knowledgePath) parent() []string { return p.parts[:len(p.parts)-1] }
func (p knowledgePath) name() string     { return p.parts[len(p.parts)-1] }

func (f files) authorize() error {
	if f.check == nil {
		return fs.ErrPermission
	}
	return f.check()
}

func (f files) openRoot() (*os.Root, error) {
	if err := f.authorize(); err != nil {
		return nil, err
	}
	root, err := workspace.ManagedOpenDirectory(f.root)
	if err != nil {
		// The Research Root itself is required. Only a missing collection or
		// record under that root can be treated as absent.
		if errors.Is(err, fs.ErrNotExist) {
			return nil, fmt.Errorf("%w: Research Root disappeared", errUnsafePath)
		}
		return nil, err
	}
	if f.identity != nil {
		info, err := root.Stat(".")
		if err != nil || !os.SameFile(f.identity, info) {
			root.Close()
			return nil, fmt.Errorf("%w: Research Root changed", errUnsafePath)
		}
	}
	return root, nil
}

func (f files) openDirectory(parts []string, create bool) (*os.Root, error) {
	root, err := f.openRoot()
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return f.directory(root, parts, create)
}

// confirm rejects a directory moved away from the current authorized root
// or replaced at its managed relative path during an operation.
func (f files) confirm(dir *os.Root, parts []string) error {
	current, err := f.openDirectory(parts, false)
	if errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("%w: directory disappeared during access", errUnsafePath)
	}
	if err != nil {
		return err
	}
	defer current.Close()
	before, err := dir.Stat(".")
	if err != nil {
		return err
	}
	after, err := current.Stat(".")
	if err != nil {
		return err
	}
	if !os.SameFile(before, after) {
		return fmt.Errorf("%w: directory changed during access", errUnsafePath)
	}
	return nil
}

// directory opens each component without links. A newly created directory
// entry is synced in its parent before anything is published beneath it.
func (f files) directory(root *os.Root, parts []string, create bool) (*os.Root, error) {
	current, err := root.OpenRoot(".")
	if err != nil {
		return nil, err
	}
	for i, name := range parts {
		info, err := current.Lstat(name)
		if create && errors.Is(err, fs.ErrNotExist) {
			if err = f.confirm(current, parts[:i]); err == nil {
				err = platformfs.Mkdir(current, name, 0700)
			}
			if err == nil || errors.Is(err, fs.ErrExist) {
				err = syncFilesDirectory(current)
			}
			if err == nil {
				info, err = current.Lstat(name)
			}
		}
		if err == nil && (!info.IsDir() || platformfs.IsLink(info)) {
			err = fmt.Errorf("%w: invalid directory entry %q", errUnsafePath, name)
		}
		if err != nil {
			current.Close()
			return nil, err
		}
		next, err := platformfs.OpenDirectoryAt(current, name)
		current.Close()
		if errors.Is(err, fs.ErrNotExist) {
			return nil, fmt.Errorf("%w: directory entry %q disappeared", errUnsafePath, name)
		}
		if err != nil {
			return nil, err
		}
		opened, err := next.Stat(".")
		if err != nil || !os.SameFile(info, opened) {
			next.Close()
			return nil, fmt.Errorf("%w: directory entry %q changed during access", errUnsafePath, name)
		}
		current = next
	}
	return current, nil
}

func syncFilesDirectory(root *os.Root) error {
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	return platformfs.SyncDirectory(dir)
}

// managedEntry returns the identity of a regular single-link file or, for
// cleanup, a directory. Inspection never follows links or opens special files.
func managedEntry(root *os.Root, name string, allowDirectory bool) (fs.FileInfo, error) {
	info, err := root.Lstat(name)
	if err != nil {
		return nil, err
	}
	if platformfs.IsLink(info) {
		return nil, fmt.Errorf("%w: linked entry %q", errUnsafePath, name)
	}
	if allowDirectory && info.IsDir() {
		return info, nil
	}
	file, err := openKnowledgeFile(root, name, info)
	if err != nil {
		return nil, err
	}
	return info, file.Close()
}

func openKnowledgeFile(root *os.Root, name string, info fs.FileInfo) (*os.File, error) {
	if platformfs.IsLink(info) || !info.Mode().IsRegular() {
		return nil, fmt.Errorf("%w: invalid file entry %q", errUnsafePath, name)
	}
	file, err := platformfs.OpenFile(root, name, os.O_RDONLY, 0)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, fmt.Errorf("%w: file entry %q disappeared", errUnsafePath, name)
	}
	if err != nil {
		return nil, err
	}
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) {
		file.Close()
		return nil, fmt.Errorf("%w: file entry %q changed during access", errUnsafePath, name)
	}
	id, err := platformfs.Identity(file)
	if err != nil {
		file.Close()
		return nil, err
	}
	if id.Links != 1 {
		file.Close()
		return nil, fmt.Errorf("%w: hard-linked file entry %q", errUnsafePath, name)
	}
	return file, nil
}

func (f files) read(rel string) ([]byte, error) {
	p, err := parseKnowledgePath(rel)
	if err != nil || !p.hasEntry() {
		return nil, errUnsafePath
	}
	dir, err := f.openDirectory(p.parent(), false)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	if err := f.confirm(dir, p.parent()); err != nil {
		return nil, err
	}
	info, err := dir.Lstat(p.name())
	if err != nil {
		return nil, err
	}
	file, err := openKnowledgeFile(dir, p.name(), info)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	data, err := io.ReadAll(file)
	if err != nil {
		return nil, err
	}
	if err := f.confirm(dir, p.parent()); err != nil {
		return nil, err
	}
	return data, nil
}

func (f files) names(rel string) ([]string, error) {
	p, err := parseKnowledgePath(rel)
	if err != nil {
		return nil, err
	}
	dir, err := f.openDirectory(p.parts, false)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	if err := f.confirm(dir, p.parts); err != nil {
		return nil, err
	}
	entries, err := fs.ReadDir(dir.FS(), ".")
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if !fs.ValidPath(name) || !platformfs.ValidName(name) || strings.ContainsRune(name, '\\') {
			return nil, fmt.Errorf("%w: invalid entry %q", errUnsafePath, name)
		}
		if _, err := managedEntry(dir, name, true); err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return nil, fmt.Errorf("%w: listed entry %q disappeared", errUnsafePath, name)
			}
			return nil, err
		}
		names = append(names, name)
	}
	if err := f.confirm(dir, p.parts); err != nil {
		return nil, err
	}
	return names, nil
}

func (f files) write(rel string, data []byte, replace bool) error {
	return f.writeChecked(rel, data, replace, nil)
}

func (f files) writeChecked(rel string, data []byte, replace bool, verify func() error) error {
	p, err := parseKnowledgePath(rel)
	if err != nil || !p.hasEntry() || (replace && p.collection == "history") {
		return errUnsafePath
	}
	dir, err := f.openDirectory(p.parent(), !replace)
	if err != nil {
		return err
	}
	defer dir.Close()
	if err := f.confirm(dir, p.parent()); err != nil {
		return err
	}
	name := p.name()
	before, err := managedEntry(dir, name, false)
	if !replace && err == nil {
		return fs.ErrExist
	}
	if err != nil && (replace || !errors.Is(err, fs.ErrNotExist)) {
		return err
	}
	temp := ".knowledge-write-" + rand.Text() + ".tmp"
	staged, err := platformfs.OpenStagedFile(dir, temp, name, 0600, replace)
	if err != nil {
		return err
	}
	stageInfo, err := staged.Stat()
	if err != nil {
		staged.Close()
		return err
	}
	defer removeStaged(dir, temp, stageInfo)
	if _, err = staged.Write(data); err == nil {
		err = staged.Sync()
	}
	if closeErr := staged.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if verify != nil {
		if err := verify(); err != nil {
			return err
		}
	}
	if err := f.confirm(dir, p.parent()); err != nil {
		return err
	}
	if err := entryUnchanged(dir, temp, stageInfo); err != nil {
		return err
	}
	if replace {
		if err := entryUnchanged(dir, name, before); err != nil {
			return err
		}
	}
	parent, err := dir.Open(".")
	if err != nil {
		return err
	}
	defer parent.Close()
	if replace {
		err = platformfs.Rename(parent, temp, parent, name)
	} else {
		err = platformfs.RenameNoReplace(parent, temp, name)
	}
	if err != nil {
		return err
	}
	syncErr := platformfs.SyncDirectory(parent)
	if err := f.confirm(dir, p.parent()); err != nil {
		return errors.Join(syncErr, err)
	}
	return errors.Join(syncErr, entryUnchanged(dir, name, stageInfo))
}

func entryUnchanged(dir *os.Root, name string, before fs.FileInfo) error {
	current, err := managedEntry(dir, name, before.IsDir())
	if err != nil {
		return err
	}
	if !os.SameFile(before, current) {
		return fmt.Errorf("%w: entry %q changed during access", errUnsafePath, name)
	}
	return nil
}

func removeStaged(dir *os.Root, name string, owned fs.FileInfo) {
	// Clean up only the entry created for this attempt, even if final
	// verification rejected publication or the request lost authorization.
	info, err := dir.Lstat(name)
	if err == nil && !platformfs.IsLink(info) && os.SameFile(owned, info) {
		_ = dir.Remove(name)
	}
}

func (f files) move(from, to string) error {
	return f.moveChecked(from, to, nil)
}

func (f files) moveChecked(from, to string, verify func() error) error {
	srcPath, err := parseKnowledgePath(from)
	if err != nil || !srcPath.primary() {
		return errUnsafePath
	}
	dstPath, err := parseKnowledgePath(to)
	if err != nil || !dstPath.primary() {
		return errUnsafePath
	}
	root, err := f.openRoot()
	if err != nil {
		return err
	}
	defer root.Close()
	src, err := f.directory(root, srcPath.parent(), false)
	if err != nil {
		return err
	}
	defer src.Close()
	if err := f.confirm(src, srcPath.parent()); err != nil {
		return err
	}
	before, err := managedEntry(src, srcPath.name(), false)
	if err != nil {
		return err
	}
	dst, err := f.directory(root, dstPath.parent(), true)
	if err != nil {
		return err
	}
	defer dst.Close()
	if verify != nil {
		if err := verify(); err != nil {
			return err
		}
	}
	if err := f.confirm(src, srcPath.parent()); err != nil {
		return err
	}
	if err := f.confirm(dst, dstPath.parent()); err != nil {
		return err
	}
	if err := entryUnchanged(src, srcPath.name(), before); err != nil {
		return err
	}
	if _, err := managedEntry(dst, dstPath.name(), false); !errors.Is(err, fs.ErrNotExist) {
		if err == nil {
			return fs.ErrExist
		}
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
	if err := platformfs.RenameNoReplaceAt(a, srcPath.name(), b, dstPath.name()); err != nil {
		return err
	}
	syncErr := errors.Join(platformfs.SyncDirectory(a), platformfs.SyncDirectory(b))
	if err := f.confirm(dst, dstPath.parent()); err != nil {
		return errors.Join(syncErr, err)
	}
	return errors.Join(syncErr, entryUnchanged(dst, dstPath.name(), before))
}

func (f files) remove(rel string) error {
	return f.removeChecked(rel, nil)
}

func (f files) removeChecked(rel string, verify func() error) error {
	p, err := parseKnowledgePath(rel)
	if err != nil || !p.hasEntry() || p.collection != "recovery" {
		return errUnsafePath
	}
	dir, err := f.openDirectory(p.parent(), false)
	if err != nil {
		return err
	}
	defer dir.Close()
	if err := f.confirm(dir, p.parent()); err != nil {
		return err
	}
	before, err := managedEntry(dir, p.name(), true)
	if err != nil {
		return err
	}
	if verify != nil {
		if err := verify(); err != nil {
			return err
		}
	}
	if err := f.confirm(dir, p.parent()); err != nil {
		return err
	}
	if err := entryUnchanged(dir, p.name(), before); err != nil {
		return err
	}
	if err := dir.Remove(p.name()); err != nil {
		return err
	}
	return syncFilesDirectory(dir)
}

// syncParent is for reconciliation after a rename may have succeeded but
// its directory sync failed or the caller lost the response.
func (f files) syncParent(rel string) error {
	p, err := parseKnowledgePath(rel)
	if err != nil || !p.hasEntry() {
		return errUnsafePath
	}
	dir, err := f.openDirectory(p.parent(), false)
	if err != nil {
		return err
	}
	defer dir.Close()
	if err := f.confirm(dir, p.parent()); err != nil {
		return err
	}
	return syncFilesDirectory(dir)
}
