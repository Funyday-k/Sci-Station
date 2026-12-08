package research

import (
	"net/http"
	"sort"
	"strings"
)

func (s *Service) listProjects(w http.ResponseWriter, r *http.Request) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := []Project{}
	archived, trashed := r.URL.Query().Get("archived") == "1", r.URL.Query().Get("trashed") == "1"
	for _, d := range s.projects {
		if d.Trashed == trashed && (d.Trashed || d.Archived == archived) {
			out = append(out, d.Project)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Name == out[j].Name {
			return out[i].ID < out[j].ID
		}
		return out[i].Name < out[j].Name
	})
	jsonReply(w, 200, out)
}

func (s *Service) ActiveProject(id string) (Project, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	d, ok := s.projects[id]
	return d.Project, ok && !d.Archived
}

type projectInput struct {
	Folders     *[]folderSelection `json:"folders"`
	BadgeShape  *string            `json:"badgeShape"`
	BadgeLabel  *string            `json:"badgeLabel"`
	ColorHex    *string            `json:"colorHex"`
	IconName    *string            `json:"iconName"`
	Name        *string            `json:"name"`
	Description *string            `json:"description"`
	Path        *string            `json:"path"`
	Revision    int                `json:"revision"`
}

func updateProject(p *Project, in projectInput) bool {
	if in.Name != nil {
		p.Name = strings.TrimSpace(*in.Name)
	}
	if in.Description != nil {
		p.Description = *in.Description
	}
	return label(p.Name, 200) && len(p.Description) <= 128<<10 && updateAppearance(p, in)
}
func (s *Service) createProject(w http.ResponseWriter, r *http.Request) {
	var in projectInput
	if !payload(w, r, &in) {
		return
	}
	p := newProject()
	if !updateProject(&p, in) {
		jsonFail(w, 400, "项目名称、说明、颜色或图标无效")
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var folders []folderSelection
	if in.Folders == nil {
		primary := folderSelection{Primary: true}
		if in.Path != nil {
			primary.Path = strings.TrimSpace(*in.Path)
		}
		folders = []folderSelection{primary}
	} else {
		if in.Path != nil {
			jsonFail(w, 400, "请仅提供一组项目文件夹")
			return
		}
		folders = *in.Folders
	}
	d := newProjectData(p)
	if err := s.commitProjectFolders(&d, folders, true); err != nil {
		projectFoldersError(w, err)
		return
	}
	jsonReply(w, 201, d.Project)
}
func (s *Service) project(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("project")
	if r.Method == "GET" || r.Method == "HEAD" {
		s.mu.RLock()
		defer s.mu.RUnlock()
		if d, ok := s.loadProject(w, id); ok {
			jsonReply(w, 200, d.Project)
		}
		return
	}
	var in projectInput
	if r.Method == "PATCH" && !payload(w, r, &in) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	d, ok := s.loadProject(w, id)
	if !ok {
		return
	}
	if r.Method == "DELETE" {
		if !revisionOK(w, d.Project.Revision, queryRevision(r.URL.Query())) {
			return
		}
		d.Archived = true
		d.Project.bump()
		if s.save(w, d) {
			w.WriteHeader(204)
		}
		return
	}
	if !revisionOK(w, d.Project.Revision, in.Revision) {
		return
	}
	if in.Path != nil && *in.Path != d.Project.Path {
		jsonFail(w, 400, "已绑定的目录不可直接修改")
		return
	}
	if !updateProject(&d.Project, in) {
		jsonFail(w, 400, "项目名称、说明、颜色或图标无效")
		return
	}
	d.Project.bump()
	if in.Folders != nil {
		if err := s.commitProjectFolders(&d, *in.Folders, false); err != nil {
			projectFoldersError(w, err)
			return
		}
		jsonReply(w, 200, d.Project)
		return
	}
	if s.save(w, d) {
		jsonReply(w, 200, d.Project)
	}
}

// restoreProject reactivates a project without creating or rewriting its working folder.
func (s *Service) restoreProject(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Revision int `json:"revision"`
	}
	if !payload(w, r, &in) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	d, ok := s.projects[r.PathValue("project")]
	if !found(w, ok && d.Archived) || !revisionOK(w, d.Project.Revision, in.Revision) {
		return
	}
	for _, folder := range d.Project.allFolders() {
		if s.folderInUse(d.Project.ID, folder.Path, folder.DirectoryGrant) {
			jsonFail(w, 409, "同一目录已被另一个活动项目使用")
			return
		}
	}
	d.Archived = false
	d.Project.bump()
	if s.moveLifecycle(w, d, false) {
		jsonReply(w, 200, s.projects[d.Project.ID].Project)
	}
}
