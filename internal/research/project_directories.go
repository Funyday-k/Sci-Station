package research

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"

	"scistation.local/desktop/internal/platformfs"
	"scistation.local/desktop/internal/workspace"
)

// A grant is tied to the selected directory, including its filesystem identity.
// Replacing a directory at the same spelling requires a new explicit selection.
type DirectoryGrant struct {
	Device uint64 `json:"device"`
	Inode  uint64 `json:"inode"`
}

func IdentifyDirectory(path string) (DirectoryGrant, error) {
	root, err := openGrantDirectory(path)
	if err != nil {
		return DirectoryGrant{}, err
	}
	defer root.Close()
	return DirectoryIdentity(root)
}

func openGrantDirectory(path string) (*os.Root, error) {
	if path == "" || filepath.Clean(path) != path {
		return nil, os.ErrPermission
	}
	root, err := workspace.OpenProject(path)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", os.ErrPermission, err)
	}
	return root, nil
}

// DirectoryIdentity reads the identity of an already-open directory.
func DirectoryIdentity(root *os.Root) (DirectoryGrant, error) {
	dir, err := root.Open(".")
	if err != nil {
		return DirectoryGrant{}, err
	}
	defer dir.Close()
	id, err := platformfs.Identity(dir)
	if err != nil {
		return DirectoryGrant{}, err
	}
	return DirectoryGrant{Device: id.Device, Inode: id.Inode}, nil
}

func (s *Service) managedDirectory(id string, trashed bool) string {
	if trashed {
		return filepath.Join(s.dir, "trash", id)
	}
	return filepath.Join(s.dir, "workspaces", id)
}

func (s *Service) externalDirectory(path string) (DirectoryGrant, error) {
	selected, err := openGrantDirectory(path)
	if err != nil {
		return DirectoryGrant{}, err
	}
	defer selected.Close()
	return s.checkExternalDirectory(selected)
}

func (s *Service) checkExternalDirectory(selected *os.Root) (DirectoryGrant, error) {
	if err := s.checkExternalLocation(selected, ""); err != nil {
		return DirectoryGrant{}, err
	}
	return DirectoryIdentity(selected)
}

// child is either empty or a validated single name to be created below selected.
func (s *Service) checkExternalLocation(selected *os.Root, child string) error {
	path := selected.Name()
	root := s.dir
	if filepath.Base(s.dir) == "research" {
		root = filepath.Dir(s.dir)
	}
	// Compare Windows paths using their physical volume so mapped drive letters
	// cannot hide a workspace or its markers during an ancestor scan.
	if runtime.GOOS == "windows" {
		var err error
		path, err = finalDirectoryPath(selected)
		if err != nil {
			return err
		}
		active, err := workspace.ManagedOpenDirectory(root)
		if err != nil {
			return err
		}
		defer active.Close()
		root, err = finalDirectoryPath(active)
		if err != nil {
			return err
		}
	}
	// A grant must exclude managed workspace data, its ancestors and other
	// marked workspaces.
	path = filepath.Join(path, child)
	if pathContains(root, path) || pathContains(path, root) {
		return os.ErrPermission
	}
	for curr := path; ; curr = filepath.Dir(curr) {
		for _, marker := range []string{workspace.RootMarker, ".sci-station"} {
			if _, err := os.Lstat(filepath.Join(curr, marker)); !os.IsNotExist(err) {
				return os.ErrPermission
			}
		}
		if filepath.Dir(curr) == curr {
			break
		}
	}
	return nil
}

func finalDirectoryPath(root *os.Root) (string, error) {
	dir, err := root.Open(".")
	if err != nil {
		return "", err
	}
	defer dir.Close()
	return platformfs.FinalPath(dir)
}

func pathContains(parent, child string) bool {
	rel, err := filepath.Rel(parent, child)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func (s *Service) openProjectRoot(d projectData) (*os.Root, error) {
	if d.Project.ConversationResetPending {
		return nil, errResetPending
	}
	root, err := s.openCurrentRoot()
	if err != nil {
		return nil, err
	}
	defer root.Close()
	if d.Project.ManagedDirectory {
		return platformfs.OpenDirectoryAt(root, filepath.Join("workspaces", d.Project.ID))
	}
	return s.openExternalFolder(d.Project.Path, d.Project.DirectoryGrant)
}

func (s *Service) openExternalFolder(path string, saved *DirectoryGrant) (*os.Root, error) {
	if saved == nil {
		return nil, os.ErrPermission
	}
	selected, err := openGrantDirectory(path)
	if err != nil {
		return nil, err
	}
	grant, err := s.checkExternalDirectory(selected)
	if err == nil && grant != *saved {
		err = os.ErrPermission
	}
	if err != nil {
		selected.Close()
		return nil, err
	}
	return selected, nil
}

// directory checks scope for callers that only need a project identity or path.
func (s *Service) directory(d projectData) (string, error) {
	root, err := s.openProjectRoot(d)
	if err != nil {
		return "", err
	}
	defer root.Close()
	return root.Name(), nil
}

// WithProjectDirectory lends the verified directory handle to the operation
// while the project grant is current. The handle must not escape the callback.
func (s *Service) WithProjectDirectory(id string, operation func(*os.Root) error) error {
	s.mu.RLock()
	defer s.mu.RUnlock()
	d, ok := s.projects[id]
	if !ok || d.Archived {
		return os.ErrNotExist
	}
	root, err := s.openProjectRoot(d)
	if err != nil {
		return err
	}
	defer root.Close()
	return operation(root)
}

func (s *Service) ProjectDirectory(id string) (string, error) {
	var path string
	err := s.WithProjectDirectory(id, func(root *os.Root) error { path = root.Name(); return nil })
	return path, err
}

func (s *Service) ProjectForDirectory(path string) (Project, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var match Project
	for _, d := range s.projects {
		if d.Archived || d.Project.Path != path {
			continue
		}
		if _, err := s.directory(d); err == nil {
			if match.ID != "" {
				return Project{}, false
			}
			match = d.Project
		}
	}
	return match, match.ID != ""

}

func newProjectData(p Project) projectData {
	return projectData{Project: p, Notes: map[string]Note{}, Tasks: map[string]Task{}, Materials: map[string]Material{}, NoteKeys: map[string]string{}, TaskKeys: map[string]string{}}
}

// Resolve an explicit Add/Import selection. A prior project at this path
// must pass its current grant; historical rows cannot reactivate it.
func (s *Service) selectedRuleFolder(path, expectedID string) (projectData, DirectoryGrant, error) {
	var owner projectData
	known := false
	for _, d := range s.projects {
		for _, folder := range d.Project.AdditionalFolders {
			if folder.Path == path {
				if !d.Archived {
					return projectData{}, DirectoryGrant{}, fmt.Errorf("%w: 此目录已作为附加目录关联科研项目", workspace.ErrConflict)
				}
				known = true
			}
		}
		if d.Project.Path != path {
			continue
		}
		known = true
		if d.Archived || (expectedID != "" && d.Project.ID != expectedID) {
			continue
		}
		if owner.Project.ID != "" {
			return projectData{}, DirectoryGrant{}, fmt.Errorf("%w: 请选择明确的科研项目", workspace.ErrConflict)
		}
		owner = d
	}
	if owner.Project.ID != "" {
		current, err := s.directory(owner)
		if err != nil {
			return projectData{}, DirectoryGrant{}, err
		}
		if !owner.Project.ManagedDirectory {
			return owner, *owner.Project.DirectoryGrant, nil
		}
		grant, err := IdentifyDirectory(current)
		return owner, grant, err
	}
	if known || expectedID != "" {
		return projectData{}, DirectoryGrant{}, os.ErrNotExist
	}
	grant, err := s.externalDirectory(path)
	if err == nil && s.folderInUse("", path, &grant) {
		return projectData{}, DirectoryGrant{}, workspace.ErrConflict
	}
	return projectData{}, grant, err
}

// Hold the current authorization during an explicit preview or import. The
// file reader gets a pinned directory, scoped only to this invocation.
func (s *Service) WithRuleImportDirectory(path, id string, read func(*os.Root, string, DirectoryGrant, []RoundtableRule) error) error {
	s.mu.RLock()
	defer s.mu.RUnlock()
	d, grant, err := s.selectedRuleFolder(path, id)
	if err != nil {
		return err
	}
	root, err := openGrantDirectory(path)
	if err != nil {
		return err
	}
	defer root.Close()
	identity, err := DirectoryIdentity(root)
	if err != nil {
		return err
	}
	if grant != identity {
		return os.ErrPermission
	}
	return read(root, d.Project.ID, grant, slices.Clone(d.RoundtableRules))
}

func (s *Service) RegisterDirectoryProject(path, id string, selected DirectoryGrant, rules ...RoundtableRule) (Project, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, grant, err := s.selectedRuleFolder(path, id)
	if err != nil {
		return Project{}, err
	}
	if grant != selected {
		return Project{}, os.ErrPermission
	}
	combined, err := MergeRoundtableRules(d.RoundtableRules, rules)
	if err != nil {
		return Project{}, err
	}
	if d.Project.ID == "" {
		p := newProject()
		p.Name, p.Path, p.DirectoryGrant = filepath.Base(path), path, &grant
		d = newProjectData(p)
	} else {
		if slices.Equal(combined, d.RoundtableRules) {
			return d.Project, nil
		}
		d.Project.bump()
	}
	d.RoundtableRules = combined
	if err := s.commit(d); err != nil {
		return Project{}, err
	}
	return d.Project, nil
}

// Recover the data directory if a filesystem move completed before its record
// replacement. The durable project state selects exactly one location.
func (s *Service) recoverManagedDirectory(d *projectData) error {
	p := &d.Project
	if !p.ManagedDirectory {
		return nil
	}
	target := s.managedDirectory(p.ID, d.Trashed)
	other := s.managedDirectory(p.ID, !d.Trashed)
	info, err := os.Lstat(target)
	if err == nil && (!info.IsDir() || platformfs.IsLink(info)) {
		return fmt.Errorf("invalid managed directory for %s", p.ID)
	}
	if os.IsNotExist(err) {
		old, issue := os.Lstat(other)
		if issue != nil {
			return fmt.Errorf("cannot recover managed directory: %w", issue)
		}
		if !old.IsDir() || platformfs.IsLink(old) {
			return os.ErrPermission
		}
		if err = workspace.ManagedRename(other, target); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	p.Path = target
	return nil
}

func (s *Service) moveLifecycle(w http.ResponseWriter, d projectData, trash bool) bool {
	if d.Project.ManagedDirectory && d.Trashed != trash {
		from, to := s.managedDirectory(d.Project.ID, d.Trashed), s.managedDirectory(d.Project.ID, trash)
		src, err := os.Lstat(from)
		if err != nil || !src.IsDir() || platformfs.IsLink(src) {
			jsonFail(w, 409, "无法找到项目的受管文件夹")
			return false
		}
		if _, err := os.Lstat(to); !os.IsNotExist(err) {
			jsonFail(w, 409, "目标目录已存在或不可访问")
			return false
		}
		if err := workspace.ManagedRename(from, to); err != nil {
			jsonFail(w, 500, "无法移动项目目录")
			return false
		}
		d.Project.Path = to
		d.Trashed = trash
		if !s.save(w, d) {
			_ = workspace.ManagedRename(to, from)
			return false
		}
		return true
	}
	d.Trashed = trash
	return s.save(w, d)
}

func (s *Service) trashProject(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Revision int `json:"revision"`
	}
	if !payload(w, r, &in) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	d, ok := s.projects[r.PathValue("project")]
	if !found(w, ok && !d.Trashed) || !revisionOK(w, d.Project.Revision, in.Revision) {
		return
	}
	d.Archived = true
	d.Project.bump()
	if s.moveLifecycle(w, d, true) {
		w.WriteHeader(204)
	}
}

// ValidateExternalDirectory checks a proposed external grant before previewing
// its rules or storing a path registration.
func (s *Service) ValidateExternalDirectory(path string) error {
	_, err := s.externalDirectory(path)
	if errors.Is(err, os.ErrPermission) {
		return fmt.Errorf("%w: 请选择独立的外部项目目录", err)
	}
	return err
}
