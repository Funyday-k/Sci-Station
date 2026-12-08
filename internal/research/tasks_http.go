package research

import (
	"maps"
	"net/http"
	"slices"
)

func (s *Service) registerTasks() {
	s.mux.HandleFunc("GET "+prefix+"/task-tags", s.taskTags)
	s.mux.HandleFunc("PATCH "+prefix+"/task-tags", s.taskTags)
	for _, base := range []string{prefix + "/tasks", prefix + "/projects/{project}/tasks"} {
		for _, m := range []string{"GET", "POST"} {
			s.mux.HandleFunc(m+" "+base, s.tasks)
		}
		for _, m := range []string{"GET", "PATCH", "DELETE"} {
			s.mux.HandleFunc(m+" "+base+"/{task}", s.tasks)
		}
	}
}
func (s *Service) tasks(w http.ResponseWriter, r *http.Request) {
	pid, id := r.PathValue("project"), r.PathValue("task")
	if r.Method == "GET" || r.Method == "HEAD" {
		s.mu.RLock()
		defer s.mu.RUnlock()
		if project, ok := s.projects[pid]; pid != "" && !found(w, ok && !project.Archived) {
			return
		}
		if id == "" {
			jsonReply(w, 200, valuesBy(s.visibleTasksLocked(pid), taskBefore))
			return
		}
		_, t, ok := s.findTaskLocked(pid, id)
		if found(w, ok) {
			view, _ := s.taskInScope(t, pid)
			jsonReply(w, 200, view)
		}
		return
	}
	var in taskInput
	if r.Method != "DELETE" {
		if !payload(w, r, &in) {
			return
		}
		if !validKey(in.IdempotencyKey) || !s.resolveTaskPapers(&in) {
			jsonFail(w, 400, "关联论文或请求标识无效")
			return
		}
	}
	var created *Task
	s.mu.Lock()
	defer func() {
		publisher := s.newTaskReminder
		s.mu.Unlock()
		if created != nil {
			s.replyNewTask(w, pid, *created, publisher)
		}
	}()
	if project, ok := s.projects[pid]; pid != "" && !found(w, ok && !project.Archived) {
		return
	}
	if r.Method == "POST" {
		d := s.taskCollectionLocked(pid)
		if existing, seen := d.TaskKeys[in.IdempotencyKey]; seen && in.IdempotencyKey != "" {
			_, t, ok := s.findTaskLocked(pid, existing)
			if !ok {
				jsonFail(w, 410, "该任务已移除")
				return
			}
			view, _ := s.taskInScope(t, pid)
			jsonReply(w, 200, view)
			return
		}
		t := newTask(pid)
		if err := s.updateTaskLocked(&t, in); err != nil {
			jsonFail(w, 400, err.Error())
			return
		}
		if pid != "" && !slices.Contains(t.ProjectIDs, pid) {
			jsonFail(w, 400, "新任务必须关联当前项目")
			return
		}
		if existing, ok := s.existingReadingTaskLocked(pid, t, in.IdempotencyKey); ok {
			d.TaskKeys = maps.Clone(d.TaskKeys)
			d.TaskKeys[in.IdempotencyKey] = existing.ID
			if s.saveTasks(w, pid, d) {
				jsonReply(w, 200, existing)
			}
			return
		}
		d.Tasks = maps.Clone(d.Tasks)
		d.Tasks[t.ID] = t
		if in.IdempotencyKey != "" {
			d.TaskKeys = maps.Clone(d.TaskKeys)
			d.TaskKeys[in.IdempotencyKey] = t.ID
		}
		if s.saveTasks(w, pid, d) {
			created = &t
		}
		return
	}
	owner, t, ok := s.findTaskLocked(pid, id)
	if !found(w, ok) {
		return
	}
	d := s.taskCollectionLocked(owner)
	if r.Method == "DELETE" {
		if !revisionOK(w, t.Revision, queryRevision(r.URL.Query())) {
			return
		}
		d.Tasks = maps.Clone(d.Tasks)
		delete(d.Tasks, id)
		if s.saveTasks(w, owner, d) {
			w.WriteHeader(204)
		}
		return
	}
	if !revisionOK(w, t.Revision, in.Revision) {
		return
	}
	if err := s.updateTaskLocked(&t, in); err != nil {
		jsonFail(w, 400, err.Error())
		return
	}
	t.bump()
	d.Tasks = maps.Clone(d.Tasks)
	d.Tasks[id] = t
	if s.saveTasks(w, owner, d) {
		view, visible := s.taskInScope(t, pid)
		if !visible {
			view, _ = s.taskInScope(t, "")
		}
		jsonReply(w, 200, view)
	}
}
