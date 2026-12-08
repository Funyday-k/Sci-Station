package research

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"

	"scistation.local/desktop/internal/workspace"
)

type taskCollection struct {
	Tasks    map[string]Task   `json:"tasks"`
	TaskKeys map[string]string `json:"taskKeys"`
}

type workspaceTaskData struct {
	taskCollection
	Version        int                          `json:"version"`
	TagRevision    int                          `json:"tagRevision,omitempty"`
	TagDefinitions map[string]taskTagDefinition `json:"tagDefinitions,omitempty"`
	disk           []byte
}

func (s *Service) workspaceTaskPath() string { return filepath.Join(s.dir, "tasks.json") }

func (s *Service) readWorkspaceTasks() ([]byte, error) {
	path := s.workspaceTaskPath()
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("工作区任务文件无效")
	}
	return workspace.ManagedReadFile(path)
}

func (s *Service) loadWorkspaceTasks() error {
	data, err := s.readWorkspaceTasks()
	if errors.Is(err, os.ErrNotExist) {
		s.workspaceTasks = workspaceTaskData{Version: 1, taskCollection: taskCollection{map[string]Task{}, map[string]string{}}}
		return nil
	}
	if err != nil {
		return err
	}
	var record workspaceTaskData
	if json.Unmarshal(data, &record) != nil || record.Version != 1 || record.Tasks == nil || record.TaskKeys == nil || !record.validTaskTags() {
		return errors.New("工作区任务文件无法读取或版本不支持")
	}
	for id, task := range record.Tasks {
		if !validID(id) || task.ID != id || task.Revision < 1 || task.ProjectID != "" {
			return errors.New("工作区任务记录无效")
		}
	}
	record.disk = data
	s.workspaceTasks = record
	return nil
}

func (s *Service) taskCollectionLocked(owner string) taskCollection {
	if owner == "" {
		return s.workspaceTasks.taskCollection
	}
	return taskCollection{s.projects[owner].Tasks, s.projects[owner].TaskKeys}
}

func (s *Service) saveTasks(w http.ResponseWriter, owner string, collection taskCollection) bool {
	return savedTaskData(w, s.commitTasks(owner, collection))
}

func savedTaskData(w http.ResponseWriter, err error) bool {
	if err != nil {
		if errors.Is(err, errProjectRecordChanged) {
			jsonFail(w, 409, "任务文件已更改，请重新打开工作区")
		} else {
			jsonFail(w, 500, "无法保存科研任务")
		}
		return false
	}
	return true
}

func (s *Service) commitTasks(owner string, collection taskCollection) error {
	if owner != "" {
		project := s.projects[owner]
		project.Tasks, project.TaskKeys = collection.Tasks, collection.TaskKeys
		return s.commit(project)
	}
	record := s.workspaceTasks
	record.taskCollection = collection
	return s.commitWorkspaceTaskData(record)
}

func (s *Service) commitWorkspaceTaskData(record workspaceTaskData) error {
	old := s.workspaceTasks
	disk, err := s.readWorkspaceTasks()
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if !bytes.Equal(old.disk, disk) {
		return errProjectRecordChanged
	}
	data, err := json.Marshal(record)
	if err == nil && disk != nil {
		var before []byte
		if before, err = json.Marshal(old); err == nil {
			data = mergeRecordFields(disk, before, data)
		}
	}
	if err == nil {
		err = atomicWrite(s.workspaceTaskPath(), data)
	}
	if err != nil {
		return err
	}
	record.disk = data
	s.workspaceTasks = record
	return nil
}
