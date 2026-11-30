package desktop

import (
	"context"
	"net/http"
	"time"

	"scistation.local/desktop/internal/connectors"
	"scistation.local/desktop/internal/research"
)

func (a *apiServer) serveLabResources(w http.ResponseWriter, r *http.Request, path string, client *http.Client) {
	if r.Method != "POST" {
		reject(w, 405, "请从实验室读取资源")
		return
	}
	var input struct {
		Endpoint  string `json:"endpoint"`
		URI       string `json:"uri"`
		ProjectID string `json:"projectId"`
		Scope     string `json:"scope"`
		Revision  int    `json:"revision"`
		Confirmed bool   `json:"confirmed"`
	}
	if !jsonBody(w, r, &input) {
		return
	}
	if !connectors.ValidEndpoint(input.Endpoint) || path == "resources/read" && (input.URI == "" || len(input.URI) > 2048) || path == "resources/list" && input.URI != "" {
		reject(w, 400, "请输入公开 HTTPS MCP 地址，地址不应包含查询参数或凭据")
		return
	}
	if !input.Confirmed {
		reject(w, 403, "访问公共资源前请明确确认")
		return
	}
	lab := a.research
	if lab == nil {
		reject(w, 503, "未打开科研工作区")
		return
	}
	if input.Scope == "global" && input.ProjectID == "" {
		if !checkLabModule(w, lab, "") {
			return
		}
	} else {
		if input.Scope != "" {
			reject(w, 400, "无效的实验室资源范围")
			return
		}
		if !checkLabProject(w, lab, input.ProjectID) {
			return
		}
		config, err := lab.LabSettings(input.ProjectID)
		if err != nil {
			labContextError(w, err)
			return
		}
		if config.Revision != input.Revision {
			labContextError(w, research.ErrLabSettingsConflict)
			return
		}
		if !config.MCPEnabled || input.Endpoint != config.Endpoint {
			reject(w, 403, "请先确认并启用此项目的公开 MCP 服务")
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 18*time.Second)
	defer cancel()
	res, err := connectors.ReadResources(ctx, client, input.Endpoint, input.URI)
	if err != nil {
		reject(w, 422, err.Error())
		return
	}
	reply(w, 200, res)
}
