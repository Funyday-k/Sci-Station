package desktop

import "net/http"

func (a *apiServer) pathOnlySessionsVisible() bool {
	if a.research == nil {
		return true
	}
	enabled, err := a.research.ModuleEnabled("", "ai-lab")
	return err == nil && enabled
}

func (a *apiServer) workspaceUsage(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		reject(w, http.StatusMethodNotAllowed, "请通过 GET 读取工作区用量")
		return
	}
	if a.meetings == nil {
		reject(w, http.StatusServiceUnavailable, "未打开会话存档")
		return
	}
	result, err := a.meetings.WorkspaceUsage(a.pathOnlySessionsVisible())
	if err != nil {
		reject(w, http.StatusInternalServerError, "无法读取工作区用量，请检查本机会话存档")
		return
	}
	reply(w, http.StatusOK, result)
}
