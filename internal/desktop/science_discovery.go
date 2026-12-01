package desktop

import (
	"net/http"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"scistation.local/desktop/internal/discovery"
	"scistation.local/desktop/internal/research"
)

var discoveryMu sync.Mutex

func (a *apiServer) serveDiscovery(lab *research.Service, w http.ResponseWriter, r *http.Request, route string) {
	if a.prefs == nil {
		reject(w, 503, "未打开工作区")
		return
	}
	serveDiscovery(lab, filepath.Dir(a.prefs.file), w, r, route, discovery.Dependencies{
		Search: research.SearchArxivCandidates,
		AI:     studioGateway(a.prefs),
	})
}

func saveDiscoveryDefaults(w http.ResponseWriter, r *http.Request, file, project string) {
	if r.Method != http.MethodPost {
		reject(w, 405, "不支持此请求")
		return
	}
	var defaults discovery.Defaults
	if !jsonBody(w, r, &defaults) {
		return
	}
	if err := defaults.Normalize(project); err != nil {
		reject(w, 400, err.Error())
		return
	}
	discoveryMu.Lock()
	defer discoveryMu.Unlock()
	state, err := discovery.Load(file)
	if err != nil {
		reject(w, 500, "发现记录无法读取")
		return
	}
	state.Defaults = &defaults
	saveDiscovery(w, file, state, "")
}

func serveDiscovery(lab *research.Service, dir string, w http.ResponseWriter, r *http.Request, route string, deps discovery.Dependencies) {
	project := r.URL.Query().Get("project")
	name := "discovery.json"
	if project != "" {
		if !lab.HasActiveProject(project) {
			reject(w, 404, "科研项目不存在或已归档")
			return
		}
		name = "discovery." + project + ".json"
	}
	file := filepath.Join(dir, name)

	if route == "discovery-defaults" {
		saveDiscoveryDefaults(w, r, file, project)
		return
	}

	if route == "discover" && r.Method == http.MethodPost {
		discoveryMu.Lock()
		state, err := discovery.Load(file)
		discoveryMu.Unlock()
		if err != nil {
			reject(w, 500, "发现记录无法读取")
			return
		}
		defaults := state.Settings()
		input := discovery.Request{Options: discovery.Options{
			Source: defaults.Source, CrossList: defaults.CrossList, TopK: defaults.TopK, Categories: defaults.Categories,
		}}
		if !jsonBody(w, r, &input) {
			return
		}
		options := input.Options
		if err := discovery.NormalizeOptions(&options); err != nil {
			reject(w, 400, err.Error())
			return
		}
		if options.TopK > defaults.MaxCandidates {
			reject(w, 400, "推荐篇数不能超过当前范围的候选上限")
			return
		}
		if options.Source == "graph" && project == "" {
			reject(w, 400, "请先选择项目以查看核心论文的图谱关系")
			return
		}
		if options.Source != "daily" && input.Feed != nil {
			reject(w, 400, "每日文献必须从文件入口导入")
			return
		}
		sources, err := lab.DiscoveryContext(project, options.References)
		if err != nil {
			reject(w, 400, err.Error())
			return
		}
		if options.Source == "daily" {
			items, provenance, err := discovery.ReadFeed(input.Feed, defaults.MaxCandidates)
			if err != nil {
				reject(w, 400, err.Error())
				return
			}
			deps.Feed, deps.FeedSource = items, provenance
		}
		run, err := discovery.BuildRun(r.Context(), options, sources, state, deps)
		if err != nil {
			reject(w, 502, err.Error())
			return
		}
		if r.Context().Err() != nil || (project != "" && !lab.HasActiveProject(project)) {
			reject(w, 409, "发现范围已关闭，请重新检索")
			return
		}
		discoveryMu.Lock()
		defer discoveryMu.Unlock()
		// Feedback may have changed while the external providers were working.
		// Reload before committing the new run so neither mutation can erase the other.
		state, err = discovery.Load(file)
		if err != nil {
			reject(w, 500, "发现记录无法读取")
			return
		}
		state.Add(run)
		saveDiscovery(w, file, state, "")
		return
	}

	if !(route == "discover" && r.Method == http.MethodGet) && !(route != "discover" && r.Method == http.MethodPost) {
		reject(w, 405, "不支持此请求")
		return
	}
	var edit discovery.Edit
	if r.Method == http.MethodPost && !jsonBody(w, r, &edit) {
		return
	}
	if route == "select-discovery" {
		discoveryMu.Lock()
		state, err := discovery.Load(file)
		discoveryMu.Unlock()
		if err != nil {
			reject(w, 500, "发现记录无法读取")
			return
		}
		candidate, ok := state.Selected(edit)
		if !ok {
			reject(w, 404, "推荐论文不在该检索记录中")
			return
		}
		paper, err := lab.ImportDiscoveryCandidate(r.Context(), project, candidate, edit.FetchPDF)
		if err != nil {
			reject(w, 409, err.Error())
			return
		}
		reply(w, 200, paper)
		return
	}
	discoveryMu.Lock()
	defer discoveryMu.Unlock()
	state, err := discovery.Load(file)
	if err != nil {
		reject(w, 500, "发现记录无法读取")
		return
	}
	switch route {
	case "discover":
		view, ok := state.View(r.URL.Query().Get("run"))
		if !ok {
			reject(w, 404, "检索记录不存在或已归档")
			return
		}
		reply(w, 200, view)
	case "feedback":
		if !slices.Contains([]string{"", "saved", "hidden", "liked", "disliked", "opened"}, edit.State) {
			reject(w, 400, "无效的推荐反馈")
			return
		}
		if edit.Run == "" && discovery.ValidArxivID.MatchString(edit.Arxiv) && edit.Key == "" {
			// Backward-compatible writes from the prototype.
			state.SetFeedback(research.ArxivWorkID(edit.Arxiv), edit.State, discovery.Feedback{})
			saveDiscovery(w, file, state, "")
			return
		}
		candidate, ok := state.Selected(edit)
		if !ok {
			reject(w, 404, "推荐论文不在该检索记录中")
			return
		}
		state.SetFeedback(candidate.Key(), edit.State, discovery.Feedback{
			DiscoveryCandidate: candidate, Run: edit.Run, Updated: time.Now().UTC().Format(time.RFC3339Nano),
		})
		saveDiscovery(w, file, state, edit.Run)
	case "archive-discovery":
		if !state.ArchiveRun(edit.Run) {
			reject(w, 404, "检索记录不存在")
			return
		}
		saveDiscovery(w, file, state, "")
	}
}

func saveDiscovery(w http.ResponseWriter, file string, state discovery.State, run string) {
	if err := state.Save(file); err != nil {
		reject(w, 500, "保存发现记录失败")
		return
	}
	view, _ := state.View(run)
	reply(w, 200, view)
}
