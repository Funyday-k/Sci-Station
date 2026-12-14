package desktop

import (
	"bytes"
	"encoding/json"
	"errors"
	"html/template"
	"math"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"scistation.local/desktop/internal/knowledge"
	"scistation.local/desktop/internal/meeting"
	"scistation.local/desktop/internal/workspace"
	"scistation.local/desktop/web"
)

type workspaceSurface struct {
	name  string
	title string
	pane  bool
	page  *template.Template
}

var workspaceSurfaces = func() map[string]workspaceSurface {
	surfaces := map[string]workspaceSurface{
		"/research": {name: "research", title: "科研工作台"},
		"/studio":   {name: "studio", title: "科研圆桌", pane: true},
		"/settings": {name: "settings", title: "设置"},
		"/prompts":  {name: "prompts", title: "提示词管理"},
		"/reader":   {name: "reader", title: "论文阅读", pane: true},
		"/lab":      {name: "lab", title: "AI", pane: true},
		"/tools":    {name: "science-tools", title: "科研工具"},
		"/api-docs": {name: "api", title: "本机 API"},
	}
	for path, surface := range surfaces {
		patterns := []string{"static/workspace-shell.html", "static/" + surface.name + ".html"}
		if surface.name == "studio" {
			patterns = append(patterns, "static/partials/studio-*.html")
		}
		surface.page = template.Must(template.ParseFS(web.Assets, patterns...))
		surfaces[path] = surface
	}
	return surfaces
}()

var transcriptPage = template.Must(template.ParseFS(web.Assets, "static/workspace-shell.html", "static/session-transcript.html"))

func wantsModernSurface(path string, r *http.Request) bool {
	if r.URL.Query().Get("ui") == "classic" || os.Getenv("SCI_STATION_MODERN_UI") == "0" {
		return false
	}
	_, registered := workspaceSurfaces[path]
	return registered
}

// Supply workspace-specific appearance and runtime details without baking them
// into the shared frontend bundle or exposing the rest of studio settings.
var modernShellMeta = template.Must(template.New("meta").Parse(`<meta name="sci-station-runtime" content="{{.About.Platform}}" data-version="{{.About.Version}}" data-build="{{.About.Build}}" data-apple="{{.About.AppleIntegrations}}" data-suite="{{.Suite}}"{{with .ArchiveID}} data-archive-id="{{.}}"{{end}}>`))

func (a *apiServer) writeModernShell(w http.ResponseWriter, body []byte, archiveID string) {
	var suite string
	if a.prefs != nil {
		// A fresh settings store also returns terracotta through the legacy API.
		if file, err := os.Lstat(a.prefs.file); err == nil && file.Mode().IsRegular() {
			suite = a.prefs.get().ColorTheme
		}
	}
	var head bytes.Buffer
	head.WriteString("<head>")
	_ = modernShellMeta.Execute(&head, struct {
		About     settingsAbout
		Suite     string
		ArchiveID string
	}{a.settingsAbout(), suite, archiveID})
	_, _ = w.Write(bytes.Replace(body, []byte("<head>"), head.Bytes(), 1))
}

func (a *apiServer) serveWorkspaceSurface(w http.ResponseWriter, r *http.Request) bool {
	path := r.URL.Path
	switch path {
	case "/":
		path = "/research"
	case "/api.html":
		path = "/api-docs"
	default:
		if canonical, found := strings.CutPrefix(path, "/app"); found {
			if _, registered := workspaceSurfaces[canonical]; registered {
				link := *r.URL
				link.Path = canonical
				http.Redirect(w, r, link.RequestURI(), http.StatusTemporaryRedirect)
				return true
			}
		}
	}
	if path == "/dev/ui-kit" || path == "/dev/ui-kit-modern" {
		if os.Getenv("SCI_STATION_DEV_UI_KIT") != "1" {
			http.NotFound(w, r)
			return true
		}
		asset := "static/ui-kit.html"
		if path == "/dev/ui-kit-modern" {
			asset = "app/index.html"
		}
		body, err := web.ReadAsset(asset)
		if err != nil {
			http.NotFound(w, r)
			return true
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = w.Write(body)
		}
		return true
	}
	surface, ok := workspaceSurfaces[path]
	if !ok {
		return false
	}
	link := *r.URL
	link.Path = path
	resolved, archive, err := a.workspacePageRoute(&link)
	if err != nil {
		reject(w, http.StatusInternalServerError, "无法读取工作区导航设置")
		return true
	}
	if resolved != link.RequestURI() {
		http.Redirect(w, r, resolved, http.StatusTemporaryRedirect)
		return true
	}
	if wantsModernSurface(path, r) {
		if body, err := web.ReadAsset("app/index.html"); err == nil {
			if r.URL.Path == "/api.html" {
				http.Redirect(w, r, link.RequestURI(), http.StatusTemporaryRedirect)
				return true
			}
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			if r.Method != http.MethodHead {
				// Route historical records to the read-only viewer. Do not embed
				// the saved project path or session contents in the shell.
				var archiveID string
				if archive != nil {
					archiveID = archive.ID
				}
				a.writeModernShell(w, body, archiveID)
			}
			return true
		}
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if r.Method != http.MethodHead {
		var storage storageLocations
		var about settingsAbout
		if archive != nil {
			surface = workspaceSurface{name: "session-transcript", title: "会话记录", page: transcriptPage}
		} else if surface.name == "settings" {
			storage = a.storageLocations()
			about = a.settingsAbout()
		}
		_ = surface.page.Execute(w, struct {
			Title, Surface              string
			Desktop, Pane, AI, Settings bool
			Storage                     storageLocations
			About                       settingsAbout
			Archive                     *meeting.Session
		}{
			Title: surface.title, Surface: surface.name, Desktop: a.desktop, Pane: surface.pane,
			AI:       surface.name == "lab" || surface.name == "studio",
			Settings: surface.name == "settings" || surface.name == "prompts",
			Storage:  storage, About: about, Archive: archive,
		})
	}
	return true
}

// Scope and module checks also apply to a restored route or a copied link.
func (a *apiServer) resolveWorkspaceRoute(link *url.URL) (string, error) {
	route, _, err := a.workspacePageRoute(link)
	return route, err
}

func (a *apiServer) workspacePageRoute(link *url.URL) (string, *meeting.Session, error) {
	var archive *meeting.Session
	q := link.Query()
	project := q.Get("project")
	service := a.research
	module := routeModule(link.Path, q.Get("view"), q.Get("tab"))
	if module == "ai-lab" && service == nil {
		return "", nil, errors.New("AI module settings unavailable")
	}
	if service != nil {
		if project != "" && !service.HasActiveProject(project) {
			return "/research?view=projects", nil, nil
		}
		if id := q.Get("paper"); link.Path == "/reader" && id != "" && !service.HasWorkspacePaper(id, project) {
			return libraryRoute(project), nil, nil
		}
		sessionID := ""
		if link.Path == "/studio" && module == "ai-lab" {
			sessionID = q.Get("session")
		} else if link.Path == "/lab" {
			sessionID = q.Get("run")
		}
		canonical := *link
		if sessionID != "" {
			if a.meetings == nil {
				return "", nil, errors.New("AI session archive unavailable")
			}
			session, err := a.meetings.Stored(sessionID)
			if err != nil && !errors.Is(err, os.ErrNotExist) {
				return "", nil, err
			}
			if err != nil ||
				project != "" && session.ProjectID != project || q.Get("scope") == "global" && (session.ProjectID != "" || session.PathOnly()) ||
				link.Path == "/lab" && len(session.Seats) != 1 {
				return researchFallback(project), nil, nil
			}
			if session.PathOnly() {
				if link.Path == "/lab" {
					canonical.Path = "/studio"
					canonical.RawQuery = url.Values{"session": {sessionID}}.Encode()
				}
				archive = session
			}
			if project == "" && session.ProjectID != "" {
				project = session.ProjectID
				if !service.HasActiveProject(project) {
					return "/research?view=projects", nil, nil
				}
				q.Set("project", project)
				canonical.RawQuery = q.Encode()
			}
		}
		if link.Path == "/research" && q.Get("view") == "" && project != "" {
			module = "projects"
		}
		if module != "" {
			enabled, err := service.ModuleEnabled(project, module)
			if err != nil {
				return "", nil, err
			}
			if !enabled {
				if module == "projects" {
					return "/research", nil, nil
				}
				return researchFallback(project), nil, nil
			}
		}
		return canonical.RequestURI(), archive, nil
	}
	return link.RequestURI(), nil, nil
}

func researchFallback(project string) string {
	if project != "" {
		return "/research?project=" + url.QueryEscape(project)
	}
	return "/research"
}

func libraryRoute(project string) string {
	if project == "" {
		return "/research?view=papers"
	}
	return "/research?view=papers&project=" + url.QueryEscape(project)
}

func routeModule(path, view, tab string) string {
	switch path {
	case "/reader":
		return "pdf-reader"
	case "/studio", "/lab":
		return "ai-lab"
	case "/tools":
		if tab == "calendar" {
			return "calendar"
		}
		if tab == "convert" {
			return "paper-library"
		}
		return "recommendation"
	case "/research":
		if view == "knowledge" {
			return "citation-graph"
		}
		if view == "meetings" {
			return "ai-lab"
		}
		if view == "tasks" && tab == "calendar" {
			return "calendar"
		}
		return map[string]string{"projects": "projects", "papers": "paper-library", "library": "paper-library", "tasks": "tasks", "notes": "wiki", "graph": "citation-graph", "materials": "materials", "code": "code", "data": "datasets", "experiments": "experiments", "writing": "writing", "theory": "theory-notes"}[view]
	default:
		return ""
	}
}

// The URL is the per-window navigation state. Preserve only known workstation
// locators in the active root, so /resume can never open another host or an API.
func workspaceLocation(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.IsAbs() || u.Host != "" || u.User != nil || u.RawPath != "" || len(raw) > 49152 {
		return nil, errors.New("invalid workspace route")
	}
	switch u.Path {
	case "/":
		u.Path = "/research"
	case "/api.html":
		u.Path = "/api-docs"
	default:
		if strings.HasPrefix(u.Path, "/app/") {
			u.Path = strings.TrimPrefix(u.Path, "/app")
		}
	}
	if _, ok := workspaceSurfaces[u.Path]; !ok {
		return nil, errors.New("unknown workspace route")
	}
	q := u.Query()
	for key := range q {
		switch key {
		case "record":
			if u.Path != "/research" || q.Get("view") != "knowledge" || q.Get("project") == "" ||
				len(q[key]) != 1 || !knowledge.ValidUUID(q.Get(key)) {
				q.Del(key)
			}
		case "date":
			value := q.Get(key)
			date, err := time.Parse(time.DateOnly, value)
			if u.Path != "/tools" || q.Get("tab") != "calendar" || len(q[key]) != 1 ||
				err != nil || date.Year() < 1 || date.Format(time.DateOnly) != value {
				q.Del(key)
			}
		case "project", "view", "section", "session", "roundtable", "paper", "page", "annotation", "fingerprint", "quote",
			"start", "end", "offset", "ocr", "note", "material", "task", "tab",
			"citation", "ordinal", "line", "column", "endLine", "revision", "run", "review", "scope":
		default:
			q.Del(key)
		}
	}
	u.RawQuery = q.Encode()
	return u, nil
}

type workspaceNavigation struct {
	mu        sync.Mutex
	lastEvent float64 // Only compares browser events delivered during this process.

	// Native menu scope follows the WebView tab. Browser tabs share the saved
	// resume route, but their navigation should not change the window menu.
	nativeEvent            float64
	nativeProject          string
	customSettingsShortcut bool // Transient. The WebView owns the actual key binding.
	nativeMenuChanged      func()
}

func (n *workspaceNavigation) onNativeMenuChanged(listener func()) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.nativeMenuChanged = listener
}

func (n *workspaceNavigation) currentNativeScope() (project string, customSettingsShortcut bool) {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.nativeProject, n.customSettingsShortcut
}

func (a *apiServer) navigationPath() string {
	return filepath.Join(filepath.Dir(a.prefs.file), "workspace-navigation.json")
}

func (a *apiServer) savedNavigation() (map[string]json.RawMessage, error) {
	data, err := workspace.ManagedReadFile(a.navigationPath())
	if errors.Is(err, os.ErrNotExist) {
		return map[string]json.RawMessage{"version": json.RawMessage("1")}, nil
	}
	if err != nil {
		return nil, err
	}
	var record map[string]json.RawMessage
	if json.Unmarshal(data, &record) != nil || string(record["version"]) != "1" {
		return nil, errors.New("unknown or damaged workspace navigation")
	}
	if encoded, exists := record["route"]; exists {
		var raw string
		if json.Unmarshal(encoded, &raw) != nil {
			return nil, errors.New("damaged workspace route")
		}
		if _, err := workspaceLocation(raw); err != nil {
			return nil, err
		}
	}
	return record, nil
}

func (a *apiServer) serveNavigation(w http.ResponseWriter, r *http.Request) {
	if a.prefs == nil {
		reject(w, 503, "工作区不可用")
		return
	}
	var nativeMenuChanged func()
	a.navigation.mu.Lock()
	defer func() {
		a.navigation.mu.Unlock()
		if nativeMenuChanged != nil {
			nativeMenuChanged()
		}
	}()
	record, err := a.savedNavigation()
	if err != nil {
		if r.URL.Path == "/resume" && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
			http.Redirect(w, r, "/research", http.StatusSeeOther)
			return
		}
		reject(w, 500, "无法读取已保存的工作区位置")
		return
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		raw := "/research"
		if value, ok := record["route"]; ok && json.Unmarshal(value, &raw) != nil {
			reject(w, 500, "已保存的工作区位置无效")
			return
		}
		link, err := workspaceLocation(raw)
		if err != nil {
			reject(w, 500, "已保存的工作区位置无效")
			return
		}
		next, err := a.resolveWorkspaceRoute(link)
		if err != nil {
			reject(w, 500, "无法恢复工作区导航")
			return
		}
		if link.RequestURI() == next && link.Fragment != "" {
			next = link.String()
		}
		if r.URL.Path == "/resume" {
			http.Redirect(w, r, next, http.StatusSeeOther)
			return
		}
		reply(w, 200, map[string]string{"route": next})
		return
	}
	if r.Method != http.MethodPost || r.URL.Path == "/resume" {
		reject(w, 405, "不支持这个操作")
		return
	}
	var in struct {
		Route                  string  `json:"route"`
		Event                  float64 `json:"event"`
		CustomSettingsShortcut bool    `json:"customSettingsShortcut"`
	}
	if !jsonBody(w, r, &in) {
		return
	}
	link, err := workspaceLocation(in.Route)
	if err != nil || in.Event <= 0 || math.IsInf(in.Event, 0) || math.IsNaN(in.Event) {
		reject(w, 400, "工作区位置无效")
		return
	}
	if in.Event > a.navigation.lastEvent {
		route, _ := json.Marshal(link.String())
		if string(record["route"]) != string(route) {
			record["route"] = route
			data, _ := json.Marshal(record)
			if err := atomicFile(a.navigationPath(), data); err != nil {
				reject(w, 500, "无法保存工作区位置")
				return
			}
		}
		a.navigation.lastEvent = in.Event
	}
	if a.desktop && strings.Contains(r.UserAgent(), desktopUserAgent) && in.Event > a.navigation.nativeEvent {
		a.navigation.nativeEvent = in.Event
		project := link.Query().Get("project")
		if a.navigation.nativeProject != project || a.navigation.customSettingsShortcut != in.CustomSettingsShortcut {
			a.navigation.customSettingsShortcut = in.CustomSettingsShortcut
			a.navigation.nativeProject = project
			nativeMenuChanged = a.navigation.nativeMenuChanged
		}
	}
	w.WriteHeader(http.StatusNoContent)
}
