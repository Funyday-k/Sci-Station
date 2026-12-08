package research

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"

	"scistation.local/desktop/internal/platformfs"
	"scistation.local/desktop/internal/workspace"
)

// The original path and grant remain the sole primary directory. Additional
// folders have stable identities for file browser links, even after reordering.
type ProjectFolder struct {
	ID             string          `json:"id"`
	Path           string          `json:"path"`
	DirectoryGrant *DirectoryGrant `json:"directoryGrant,omitempty"`
}

type folderSelection struct {
	Path     string `json:"path"`
	Primary  bool   `json:"primary"`
	Repicked bool   `json:"repicked,omitempty"`
}

func (p Project) allFolders() []ProjectFolder {
	return append([]ProjectFolder{{Path: p.Path, DirectoryGrant: p.DirectoryGrant}}, p.AdditionalFolders...)
}

func (p Project) validAdditionalFolders() bool {
	ids := map[string]bool{}
	paths := map[string]bool{p.Path: true}
	for _, f := range p.AdditionalFolders {
		if !validID(f.ID) || ids[f.ID] || f.Path == "" || paths[f.Path] {
			return false
		}
		ids[f.ID], paths[f.Path] = true, true
	}
	return true
}

func (s *Service) openCurrentRoot() (*os.Root, error) {
	root, err := workspace.ManagedOpenDirectory(s.dir)
	if err != nil {
		return nil, err
	}
	id, err := DirectoryIdentity(root)
	if err != nil || id != s.rootIdentity {
		root.Close()
		return nil, os.ErrPermission
	}
	return root, nil
}

func (s *Service) folderInUse(except, path string, identity *DirectoryGrant) bool {
	for id, other := range s.projects {
		if id == except || other.Archived {
			continue
		}
		for _, f := range other.Project.allFolders() {
			if path != "" && f.Path == path || identity != nil && f.DirectoryGrant != nil && *identity == *f.DirectoryGrant {
				return true
			}
		}
	}
	return false
}

// SetDirectorySelectionCommit binds the desktop's one-use native picker
// selections to publication of one project record.
func (s *Service) SetDirectorySelectionCommit(commit func(map[string]DirectoryGrant, func() error) error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.commitSelections = commit
}

// The caller holds the service's write lock. Retaining or dropping an existing
// folder never renews its grant. Re-adding a removed folder requires a new pick.
func (s *Service) commitProjectFolders(d *projectData, selections []folderSelection, creating bool) error {
	p := &d.Project
	if p.ConversationResetPending {
		return errResetPending
	}
	if len(selections) == 0 || len(selections) > 64 {
		return fmt.Errorf("%w: 请选择 1–64 个项目文件夹", os.ErrInvalid)
	}
	primary := 0
	paths := map[string]bool{}
	ids := map[DirectoryGrant]bool{}
	grants := map[string]DirectoryGrant{}
	extras := []ProjectFolder{}
	for _, selected := range selections {
		path := selected.Path
		if paths[path] {
			return fmt.Errorf("%w: 项目文件夹不可重复", os.ErrInvalid)
		}
		paths[path] = true
		if selected.Primary {
			primary++
			if !creating {
				if path != p.Path && !(p.ManagedDirectory && path == "") {
					return fmt.Errorf("%w: 请使用目录切换操作变更主文件夹", os.ErrInvalid)
				}
				if p.DirectoryGrant != nil {
					if ids[*p.DirectoryGrant] {
						return fmt.Errorf("%w: 项目文件夹不可重复", os.ErrInvalid)
					}
					ids[*p.DirectoryGrant] = true
				}
				continue
			}
			if path == "" {
				p.Path, p.ManagedDirectory = s.managedDirectory(p.ID, false), true
				continue
			}
		}
		if path == "" || !creating && path == p.Path {
			return fmt.Errorf("%w: 附加目录必须是独立的外部文件夹", os.ErrInvalid)
		}
		old := slices.IndexFunc(p.AdditionalFolders, func(f ProjectFolder) bool { return f.Path == path })
		var folder ProjectFolder
		if !creating && old >= 0 && !selected.Repicked {
			folder = p.AdditionalFolders[old]
		} else {
			grant, err := s.externalDirectory(path)
			if err != nil {
				return fmt.Errorf("%w: 项目文件夹不可用", os.ErrInvalid)
			}
			if s.folderInUse(p.ID, path, &grant) {
				return fmt.Errorf("%w: 这个文件夹已关联科研项目", workspace.ErrConflict)
			}
			grants[path] = grant
			folder = ProjectFolder{ID: makeID(), Path: path, DirectoryGrant: &grant}
		}
		if folder.DirectoryGrant != nil {
			if ids[*folder.DirectoryGrant] {
				return fmt.Errorf("%w: 项目文件夹不可重复", os.ErrInvalid)
			}
			ids[*folder.DirectoryGrant] = true
		}
		if selected.Primary {
			p.Path, p.DirectoryGrant = path, folder.DirectoryGrant
		} else {
			extras = append(extras, folder)
		}
	}
	if primary != 1 {
		return fmt.Errorf("%w: 须选择一个主文件夹", os.ErrInvalid)
	}
	p.AdditionalFolders = extras
	save := func() error {
		current, err := s.openCurrentRoot()
		if err != nil {
			return err
		}
		defer current.Close()
		return s.publishProjectFolders(current, *d, creating)
	}
	if len(grants) == 0 {
		return save()
	}
	if s.commitSelections != nil {
		return s.commitSelections(grants, save)
	}
	// Older embedders supply a single-use validator for a single directory.
	if len(grants) == 1 && s.pathValidator != nil {
		for path, grant := range grants {
			if s.pathValidator(path, grant) {
				return save()
			}
		}
	}
	return os.ErrPermission
}

func (s *Service) publishProjectFolders(current *os.Root, d projectData, creating bool) error {
	id := d.Project.ID
	records, err := platformfs.OpenDirectoryAt(current, "records")
	if err != nil {
		return err
	}
	defer records.Close()
	dir, err := records.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	name := id + ".json"
	data, err := json.Marshal(projectRecord{SchemaVersion: researchRecordSchemaVersion, projectData: d})
	if err != nil {
		return err
	}
	if !creating {
		record, err := platformfs.OpenFile(records, name, os.O_RDONLY, 0)
		if err != nil {
			return err
		}
		disk, err := io.ReadAll(record)
		record.Close()
		if err != nil {
			return err
		}
		old := s.projects[id]
		if !bytes.Equal(old.disk, disk) {
			return errProjectRecordChanged
		}
		before, err := json.Marshal(old)
		if err != nil {
			return err
		}
		data = mergeRecordFields(disk, before, data)
	}
	temp := ".write-" + makeID()
	file, err := platformfs.OpenStagedFile(records, temp, name, 0600, !creating)
	if err != nil {
		return err
	}
	defer records.Remove(temp)
	if _, err = file.Write(data); err == nil {
		err = file.Sync()
	}
	if err = errors.Join(err, file.Close()); err != nil {
		return err
	}

	var workspaces *os.Root
	if creating && d.Project.ManagedDirectory {
		workspaces, err = platformfs.OpenDirectoryAt(current, "workspaces")
		if err != nil {
			return err
		}
		defer workspaces.Close()
		if err = platformfs.Mkdir(workspaces, id, 0700); err != nil {
			return err
		}
	}
	if creating {
		err = platformfs.RenameNoReplace(dir, temp, name)
		if errors.Is(err, os.ErrExist) {
			err = errProjectRecordChanged
		}
	} else {
		err = platformfs.Rename(dir, temp, dir, name)
	}
	if err != nil {
		if workspaces != nil {
			return errors.Join(err, workspaces.Remove(id))
		}
		return err
	}
	d.disk = data
	s.projects[id] = d
	return platformfs.SyncDirectory(dir)
}

func projectFoldersError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, os.ErrInvalid):
		jsonFail(w, 400, err.Error())
	case errors.Is(err, os.ErrPermission):
		jsonFail(w, 403, "请重新选择授权文件夹")
	case errors.Is(err, workspace.ErrConflict), errors.Is(err, errProjectRecordChanged):
		jsonFail(w, 409, err.Error())
	default:
		jsonFail(w, 500, "无法保存项目文件夹")
	}
}

// A directory picked as the parent authorizes creation of this one new child.
// Keep the new folder on cancellation just like a folder made in a native panel.
func (s *Service) CreateExternalFolder(parent, name string) (string, DirectoryGrant, error) {
	if !ValidProjectFolderName(name) {
		return "", DirectoryGrant{}, os.ErrInvalid
	}
	currentRoot, err := s.openCurrentRoot()
	if err != nil {
		return "", DirectoryGrant{}, err
	}
	defer currentRoot.Close()
	root, err := workspace.ManagedOpenDirectory(parent)
	if err != nil {
		return "", DirectoryGrant{}, err
	}
	defer root.Close()
	if err := s.checkExternalLocation(root, name); err != nil {
		return "", DirectoryGrant{}, err
	}
	if err := platformfs.Mkdir(root, name, 0700); err != nil {
		return "", DirectoryGrant{}, err
	}
	child, err := platformfs.OpenDirectoryAt(root, name)
	if err != nil {
		return "", DirectoryGrant{}, err
	}
	defer child.Close()
	created, err := DirectoryIdentity(child)
	if err != nil {
		return "", DirectoryGrant{}, err
	}
	path := filepath.Join(parent, name)
	current, err := s.externalDirectory(path)
	if err != nil || current != created {
		return "", DirectoryGrant{}, os.ErrPermission
	}
	return path, created, nil
}

func ValidProjectFolderName(name string) bool {
	return name == strings.TrimSpace(name) && platformfs.ValidName(name) && !strings.HasPrefix(name, ".") &&
		!strings.ContainsAny(name, "/\\:") && strings.IndexFunc(name, unicode.IsControl) < 0
}

// File browsing can explicitly select an additional directory. Conversations
// and all existing tools stay scoped to the primary directory.
func (s *Service) withProjectFolder(id, folderID string, use func(*os.Root) error) error {
	if folderID == "" {
		return s.WithProjectDirectory(id, use)
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	d, ok := s.projects[id]
	if !ok || d.Archived {
		return os.ErrNotExist
	}
	primary, err := s.openProjectRoot(d)
	if err != nil {
		return err
	}
	defer primary.Close()
	for _, f := range d.Project.AdditionalFolders {
		if f.ID == folderID && validID(f.ID) {
			root, err := s.openExternalFolder(f.Path, f.DirectoryGrant)
			if err != nil {
				return err
			}
			defer root.Close()
			return use(root)
		}
	}
	return os.ErrNotExist
}
