package desktop

import (
	"net/http"
	"path/filepath"
	"strings"

	"scistation.local/desktop/internal/research"
)

func (a *apiServer) workspaceAPI(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/api/workspace/templates" && r.Method == http.MethodGet {
		reply(w, 200, research.CreationTemplates())
		return
	}
	if r.URL.Path == "/api/workspace" && r.Method == http.MethodGet {
		reply(w, 200, map[string]any{"id": a.rootIdentity(), "name": a.workspaceDisplay(), "folder": filepath.Base(a.workspaceDir), "desktop": a.desktop})
		return
	}
	if r.Method != http.MethodPost {
		reject(w, 405, "请使用工作区菜单")
		return
	}
	a.pickMu.RLock()
	choose := a.chooseWorkspace
	reveal := a.revealWorkspace
	changeStorage := a.changeStorage
	create, forget, rename := a.createWorkspace, a.forgetWorkspace, a.renameWorkspace
	a.pickMu.RUnlock()
	switch r.URL.Path {
	case "/api/workspace/choose-storage", "/api/workspace/default-storage":
		var body struct{}
		if !jsonBody(w, r, &body) {
			return
		}
		if changeStorage == nil {
			reject(w, 409, "请在桌面应用中更改数据位置 / Change the data location in the desktop app")
			return
		}
		opened, err := changeStorage(r.Context(), r.URL.Path == "/api/workspace/default-storage")
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, map[string]bool{"opened": opened})
		return
	case "/api/workspace/setup":
		var d rootSetup
		if !jsonBody(w, r, &d) {
			return
		}
		if err := d.validate(); err != nil {
			fail(w, err)
			return
		}
		if create == nil {
			reject(w, 409, "请在桌面应用中创建工作区")
			return
		}
		changed, err := create(d)
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, map[string]bool{"opened": changed})
		return
	case "/api/workspace/forget":
		var b struct{}
		if !jsonBody(w, r, &b) {
			return
		}
		if forget == nil {
			reject(w, 409, "请在桌面应用中管理最近工作区")
			return
		}
		if err := forget(); err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, map[string]bool{"forgotten": true})
		return
	case "/api/workspace/rename":
		var b struct {
			Name string `json:"name"`
		}
		if !jsonBody(w, r, &b) {
			return
		}
		b.Name = strings.TrimSpace(b.Name)
		if rename == nil || b.Name == "" || !validWorkspaceName(b.Name) || strings.HasPrefix(b.Name, ".") {
			reject(w, 400, "请选择有效的工作区文件夹名称")
			return
		}
		if err := rename(b.Name); err != nil {
			fail(w, err)
			return
		}
		reply(w, 202, map[string]bool{"renaming": true})
		return
	}
	if r.URL.Path == "/api/workspace/reveal" {
		if reveal == nil {
			reject(w, 409, "请在桌面窗口显示工作区")
			return
		}
		var body struct{}
		if !jsonBody(w, r, &body) {
			return
		}
		if err := reveal(); err != nil {
			fail(w, err)
			return
		}
		reply(w, 200, map[string]bool{"revealed": true})
		return
	}
	if choose == nil {
		reject(w, 409, "请在桌面窗口选择工作区")
		return
	}
	var body struct{}
	if !jsonBody(w, r, &body) {
		return
	}
	// The native chooser and navigation outlive the requesting WebView document.
	go choose(r.URL.Path == "/api/workspace/create")
	reply(w, 202, map[string]bool{"choosing": true})
}
