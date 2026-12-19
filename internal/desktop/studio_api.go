package desktop

import (
	"encoding/json"
	"net/http"
	"strings"

	"scistation.local/desktop/internal/cli"
	"scistation.local/desktop/internal/deliberation"
)

func (a *apiServer) studio(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/api/studio/")
	if path == "materials/transfer-check" {
		a.checkMaterialTransfer(w, r)
		return
	}
	if strings.HasPrefix(path, "materials/") {
		id := strings.TrimPrefix(path, "materials/")
		if materialID, match := strings.CutSuffix(id, "/save"); match {
			a.saveMaterial(w, r, materialID)
		} else {
			a.downloadMaterial(w, r, id)
		}
		return
	}
	switch path {
	case "usage":
		a.workspaceUsage(w, r)
		return
	case "materials":
		a.uploadMaterial(w, r)
		return
	case "plugins/save-output":
		a.savePluginOutput(w, r)
		return
	case "plugins":
		a.pluginMarket(w, r)
		return
	case "roundtable-plan":
		a.serveRoundtablePlan(w, r)
		return
	case "models":
		a.models(w, r)
		return
	case "model-favorites":
		a.modelFavorites(w, r)
		return
	case "magpie-agent":
		a.magpieAgent(w, r)
		return
	case "cli-health":
		a.cliHealth(w, r)
		return
	case "open-rules":
		a.openRules(w, r)
		return
	case "projects", "projects/import":
		a.projectsHandler(w, r)
		return
	case "projects/rules":
		a.projectRulesHandler(w, r)
		return
	}
	if path == "discussion-presets" {
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			reject(w, http.StatusMethodNotAllowed, "讨论规则仅供读取")
			return
		}
		reply(w, http.StatusOK, map[string]any{"presets": deliberation.Catalog()})
		return
	}
	if path == "clients" {
		a.clients(w, r)
		return
	}
	if path == "diagnostics" {
		a.diagnostics(w, r)
		return
	}
	if path == "prompt-settings" || strings.HasPrefix(path, "prompt-settings/") {
		a.servePromptSettings(w, r, path)
		return
	}
	if path == "settings" {
		if r.Method == "POST" {
			var patch map[string]json.RawMessage
			if !jsonBody(w, r, &patch) {
				return
			}
			changedAppearance, err := a.prefs.update(patch)
			if err != nil {
				fail(w, err)
				return
			}
			if changedAppearance != "" {
				a.pickMu.RLock()
				onAppearance := a.onAppearanceChanged
				a.pickMu.RUnlock()
				if onAppearance != nil {
					onAppearance(changedAppearance)
				}
			}
		} else if r.Method != "GET" {
			reject(w, 405, "不支持这个操作")
			return
		}
		p := a.prefs.get()
		p.PromptLibrary = nil // The prompt editor loads its library on demand.
		status := map[string]cli.Info{"codex": cli.Discover("codex", p.CLIPaths["codex"]), "cursor": cli.Discover("cursor", p.CLIPaths["cursor"])}
		reply(w, 200, struct {
			preferences
			Status map[string]cli.Info `json:"cli_status"`
		}{p, status})
		return
	}
	if path == "pick-project" && r.Method == "POST" {
		a.pickProjectFolder(w, r)
		return
	}
	a.studioSessions(w, r, path)
}
