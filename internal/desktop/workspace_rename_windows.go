//go:build windows

package desktop

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"scistation.local/desktop/internal/platformfs"
)

// Test hooks used by Windows unit tests to deterministically exercise concurrent
// marker changes during the lock-release window and rollback failures. Nil in
// production.
var (
	beforeWindowsWorkspaceRename   func()
	beforeWindowsWorkspaceRollback func()
)

func renameWorkspaceRoot(parentRoot *os.Root, parent *os.File, from, to string, current rootBinding, guard **os.File) error {
	// NTFS refuses to rename a directory while any handle inside it is open.
	// Release our own verified process lock immediately before an identity-checked
	// rename under r.withRecentLock; if any other process opens a handle inside
	// the workspace in the interim, NTFS rejects the rename with ACCESS_DENIED.
	if guard != nil && *guard != nil {
		lockFile := *guard
		*guard = nil
		unlockErr := platformfs.Unlock(lockFile)
		closeErr := lockFile.Close()
		if err := errors.Join(unlockErr, closeErr); err != nil {
			return err
		}
	}
	if beforeWindowsWorkspaceRename != nil {
		beforeWindowsWorkspaceRename()
	}
	oldName, nextName := filepath.Base(from), filepath.Base(to)
	expectedID := platformfs.FileID{
		Device: current.Device,
		Inode:  current.Directory,
	}
	if err := platformfs.RenameNoReplaceIdentity(parent, oldName, nextName, expectedID); err != nil {
		return err
	}
	// Re-verify the full binding (including marker inode) while the parent
	// directory handle is still pinned under r.withRecentLock. If an external
	// writer replaced the marker before the rename completed, roll back using
	// the pinned parent and directory identity, or verify and report the actual
	// location before failing.
	moved, verifyErr := folderIdentityAt(parentRoot, nextName)
	if verifyErr == nil && current.matches(moved) {
		return nil
	}
	if beforeWindowsWorkspaceRollback != nil {
		beforeWindowsWorkspaceRollback()
	}
	rollbackErr := platformfs.RenameNoReplaceIdentity(parent, nextName, oldName, expectedID)
	if rollbackErr == nil {
		return errors.Join(errWorkspaceReplaced, verifyErr)
	}
	detail := errors.Join(verifyErr, rollbackErr)
	if id, err := directoryIdentityAt(parentRoot, nextName); err == nil && matchesDirectoryFileID(id, current) {
		return fmt.Errorf("%w: 工作区文件夹当前位于 %s，回滚失败 / Workspace folder remains at %s because rollback failed: %w", errWorkspaceReplaced, to, to, detail)
	}
	if id, err := directoryIdentityAt(parentRoot, oldName); err == nil && matchesDirectoryFileID(id, current) {
		return fmt.Errorf("%w: 工作区文件夹当前位于 %s / Workspace folder is at %s: %w", errWorkspaceReplaced, from, from, detail)
	}
	return fmt.Errorf("%w: 回滚失败，工作区已不在 %s 或 %s / Rollback failed and workspace is no longer at %s or %s: %w", errWorkspaceReplaced, from, to, from, to, detail)
}
