package meeting

import (
	"context"
	"fmt"
	"os"
	"path/filepath"

	"scistation.local/desktop/internal/platformfs"
	"scistation.local/desktop/internal/sessionstore"
	"scistation.local/desktop/internal/workspace"
)

// Saves publish a new file with rename. Its identity, size and timestamps
// let readers detect changes without decoding the complete meeting journal.
func (e *Engine) diskRevision(id string) (string, error) {
	if !sessionstore.ValidID(id) {
		return "", fmt.Errorf("invalid session ID: %w", os.ErrNotExist)
	}
	path := filepath.Join(e.dir, id+".json")
	file, err := workspace.ManagedOpenFile(path, os.O_RDONLY, 0)
	if err != nil {
		if info, statErr := os.Lstat(path); statErr == nil && (!info.Mode().IsRegular() || platformfs.IsLink(info)) {
			return "", sessionstore.UnreadableFile(e.dir, id, "存档位置应为普通文件。")
		}
		return "", err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return "", err
	}
	identity, err := platformfs.Identity(file)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%x-%x-%x-%x", identity.Device, identity.Inode, info.Size(), info.ModTime().UnixNano()), nil
}

// Snapshot evaluates the client's revision and reads its matching content
// under the same cross-process lock. A nil session means unchanged.
func (e *Engine) Snapshot(id string, current func(string) bool) (*Session, string, error) {
	var result *Session
	var revision string
	err := e.locked(func() error {
		var err error
		revision, err = e.diskRevision(id)
		if err != nil {
			return err
		}
		if current != nil && current(revision) {
			return e.checkPollAccess(id)
		}
		result, err = e.load(id)
		if err != nil {
			return err
		}
		if err = e.recover(result); err != nil {
			return err
		}
		result.ConversationMode = result.historyMode()
		revision, err = e.diskRevision(id)
		return err
	})
	return result, revision, err
}

func (e *Engine) checkRevision(ctx context.Context, id string, previous *string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	// Open the revision under the same lock as publication. In particular,
	// Windows verifies the opened handle's name, which can change if the
	// writer replaces the journal between opening it and inspecting it.
	return e.locked(func() error {
		if err := ctx.Err(); err != nil {
			return err
		}
		current, err := e.diskRevision(id)
		if err != nil || current == *previous {
			return err
		}
		if _, err := e.loadCheckedSession(id); err != nil {
			return err
		}
		*previous = current
		return nil
	})
}
