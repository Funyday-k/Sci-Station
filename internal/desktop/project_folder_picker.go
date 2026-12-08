package desktop

import (
	"net/http"
	"os"
	"path/filepath"
	"runtime"

	"scistation.local/desktop/internal/research"
)

func (a *apiServer) pickProjectFolder(w http.ResponseWriter, r *http.Request) {
	var input struct {
		NewFolderName *string `json:"newFolderName"`
	}
	if r.Body != nil && r.ContentLength != 0 && !jsonBody(w, r, &input) {
		return
	}
	a.pickMu.RLock()
	pick, pickParent := a.pick, a.pickParent
	a.pickMu.RUnlock()
	if input.NewFolderName != nil {
		name := *input.NewFolderName
		if !research.ValidProjectFolderName(name) {
			reject(w, 400, "请输入有效的新文件夹名称")
			return
		}
		if a.research == nil {
			reject(w, 409, "科研工作区不可用")
			return
		}
		if pickParent != nil {
			pick = func() (string, error) { return pickParent(name) }
		}
	}
	if pick == nil {
		reject(w, 409, pickProjectBrowserModeMessage(runtime.GOOS))
		return
	}
	selected, err := pick()
	if err != nil {
		fail(w, err)
		return
	}
	if selected != "" {
		selected, err = filepath.EvalSymlinks(selected)
		if err != nil {
			fail(w, err)
			return
		}
		var grant research.DirectoryGrant
		if input.NewFolderName != nil {
			selected, grant, err = a.research.CreateExternalFolder(selected, *input.NewFolderName)
		} else {
			if lab := a.research; lab != nil {
				err = lab.ValidateExternalDirectory(selected)
			}
			if err == nil {
				grant, err = research.IdentifyDirectory(selected)
			}
		}
		if err != nil {
			fail(w, err)
			return
		}
		a.selectionMu.Lock()
		a.selectedPaths.Store(selected, grant)
		a.selectionMu.Unlock()
	}
	reply(w, 200, map[string]string{"path": selected})
}

func pickProjectBrowserModeMessage(goos string) string {
	if goos == "darwin" {
		return "当前在浏览器模式，请输入项目的绝对路径，也可打开 Mac App 选择文件夹。"
	}
	return "当前在浏览器模式，请输入项目的绝对路径，也可打开桌面端应用选择文件夹。"
}

// Check the entire selection before publication. Failed validation or storage
// leaves every outstanding selection usable for a corrected submission.
func (a *apiServer) commitDirectorySelections(grants map[string]research.DirectoryGrant, commit func() error) error {
	a.selectionMu.Lock()
	defer a.selectionMu.Unlock()
	for path, grant := range grants {
		current, exists := a.selectedPaths.Load(path)
		if !exists || current != grant {
			return os.ErrPermission
		}
	}
	if err := commit(); err != nil {
		return err
	}
	for path := range grants {
		a.selectedPaths.Delete(path)
	}
	return nil
}
