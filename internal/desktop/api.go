package desktop

import (
	"context"
	"fmt"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"path/filepath"
	"strings"
	"sync"

	"scistation.local/desktop/internal/meeting"
	"scistation.local/desktop/internal/mineru"
	"scistation.local/desktop/internal/plugins"
	"scistation.local/desktop/internal/research"
	"scistation.local/desktop/web"
)

type apiServer struct {
	labConnect          labConnectorAccess
	cliEdits            cliEditAPI
	navigation          workspaceNavigation
	calendar            calendarBridge
	workspaceDir        string
	boundRootID         string
	chooseWorkspace     func(bool)
	createWorkspace     func(rootSetup) (bool, error)
	forgetWorkspace     func() error
	renameWorkspace     func(string) error
	revealWorkspace     func() error
	onAppearanceChanged func(string)
	changeStorage       func(context.Context, bool) (bool, error)
	savePick            func(filename, extension string) (string, error)
	saveDialog          sync.Mutex
	plugins             *plugins.Store
	pluginErr           error
	desktop             bool
	diag                diagnosticStore
	prefs               *settingsStore
	meetings            *meeting.Engine
	research            *research.Service
	selectionMu         sync.Mutex
	selectedPaths       sync.Map
	pickMu              sync.RWMutex
	pickParent          func(string) (string, error)
	pick                func() (string, error)
	projectAccess       sync.Once
	materialActions     *projectMaterialActions
	minerCreds          *minerCredentials
	mineru              mineru.Coordinator
}

func (a *apiServer) setPicker(p func() (string, error)) {
	a.pickMu.Lock()
	defer a.pickMu.Unlock()
	a.pick = p
}
func (a *apiServer) serve(port int) http.Handler {
	knowledgeRoutes := a.knowledgeRoutes()
	if a.meetings != nil && a.research != nil {
		a.projectAccess.Do(func() {
			a.meetings.SetProjectAccess(a.research.WithProjectDirectory)
			a.meetings.SetConversationGenerationCheck(a.research.CheckConversationGeneration)
			a.meetings.SetConversationAccessCheck(func(id string) error {
				if a.research.CheckConversationAccess(id) != nil {
					return meeting.ErrConversationResetPending
				}
				return nil
			}, a.research.AnyConversationResetPending)
			a.research.SetConversationHistoryCheck(a.meetings.WithProjectConversationHistory)
			a.research.SetConversationReset(a.resetProjectConversations)
			if err := a.research.RecoverConversationResets(); err != nil {
				log.Printf("项目对话清理等待恢复：%v", err)
			}
		})
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		if host != fmt.Sprintf("127.0.0.1:%d", port) && host != fmt.Sprintf("localhost:%d", port) {
			reject(w, 403, "使用本机圆桌地址访问")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		stylePolicy := "style-src 'self'"
		if r.URL.Path == "/" || r.URL.Path == "/research" || r.URL.Path == "/reader" || r.URL.Path == "/tools" {
			// KaTeX and the PDF reader position glyphs and marks dynamically.
			stylePolicy += " 'unsafe-inline'"
		}
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; "+stylePolicy+"; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
		if r.Method != "GET" && r.Method != "HEAD" {
			isResearch := strings.HasPrefix(r.URL.Path, "/api/research/")
			if r.Method != "POST" && !(isResearch && (r.Method == "PATCH" || r.Method == "PUT" || r.Method == "DELETE")) {
				reject(w, 405, "不支持这个操作")
				return
			}
			contentType := strings.ToLower(strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0]))
			expectedType := "application/json"
			if r.URL.Path == materialUploadPath || (isResearch && !strings.HasPrefix(r.URL.Path, knowledgeAPIPath) && contentType == "multipart/form-data") {
				expectedType = "multipart/form-data"
			}
			if !trustedLocalRequest(r) ||
				(contentType != expectedType && !(isResearch && r.Method == "DELETE" && r.ContentLength == 0)) {
				reject(w, 403, "请从本机圆桌发起操作")
				return
			}
		}
		path := r.URL.Path
		switch {
		case strings.HasPrefix(path, "/api/workspace/symbol/"):
			serveProjectSymbol(w, r)
		case path == "/api/workspace/navigation" || path == "/resume":
			a.serveNavigation(w, r)
		case path == "/api/health" && r.Method == "GET":
			reply(w, 200, map[string]any{"name": "sci-station", "version": 2, "desktop": "wails-v3", "workspace": a.rootIdentity()})
		case path == "/api/workspace" || path == "/api/workspace/open" || path == "/api/workspace/create" || path == "/api/workspace/reveal" || path == "/api/workspace/templates" || path == "/api/workspace/setup" || path == "/api/workspace/forget" || path == "/api/workspace/rename" || path == "/api/workspace/choose-storage" || path == "/api/workspace/default-storage":
			a.workspaceAPI(w, r)
		case strings.HasPrefix(path, "/api/research/lab/"):
			a.serveAILab(w, r)
		case strings.HasPrefix(path, knowledgeAPIPath):
			knowledgeRoutes.ServeHTTP(w, r)
		case path == projectMaterialActionPath:
			a.serveProjectMaterial(w, r)
		case path == "/api/cli/action":
			a.cliAction(w, r)
		case strings.HasPrefix(path, "/api/research/tools/"):
			a.serveScienceTools(w, r)
		case path == "/api/research/papers/bibtex/save" && a.research != nil:
			a.saveLibraryBibtex(w, r)
		case path == "/api/research/papers/citations/export" && a.research != nil:
			a.exportSelectedCitations(w, r)
		case strings.HasPrefix(path, "/api/research/papers/") && strings.HasSuffix(path, "/citation/save") && a.research != nil:
			a.savePaperCitation(w, r)
		case strings.HasPrefix(path, "/api/research/papers/") && strings.HasSuffix(path, "/native-file") && a.research != nil:
			a.openLibraryPDF(w, r)
		case path == "/api/research/dashboard/projects" && (r.Method == http.MethodGet || r.Method == http.MethodHead) && a.research != nil:
			a.serveResearchDashboard(w, r)
		case isProjectGraphRoute(path) && !localRequestOriginAllowed(r):
			reject(w, http.StatusForbidden, "请从本机工作区发起操作 / Use the local workspace")
		case strings.HasPrefix(path, "/api/research/") && a.research != nil:
			a.research.ServeHTTP(w, r)
		case path == "/api/settings/provider-profiles":
			a.manageProviderProfiles(w, r)
		case strings.HasPrefix(path, "/api/studio/"):
			a.studio(w, r)
		case strings.HasPrefix(path, "/api/"):
			http.NotFound(w, r)
		default:
			if r.Method != "GET" && r.Method != "HEAD" {
				reject(w, 405, "仅支持读取")
				return
			}
			if a.serveWorkspaceSurface(w, r) {
				return
			}
			switch path {
			case "/openapi.json":
				path = "/static/openapi.json"
			case "/favicon.ico":
				path = "/static/roundtable-mark.png"
			}
			name := strings.TrimPrefix(path, "/")
			isStaticAsset := strings.HasPrefix(path, "/static/")
			isModernAsset := strings.HasPrefix(path, "/app/assets/")
			if (!isStaticAsset && !isModernAsset) || !fs.ValidPath(name) || filepath.Ext(name) == ".html" {
				http.NotFound(w, r)
				return
			}
			body, err := web.ReadAsset(name)
			if err != nil {
				http.NotFound(w, r)
				return
			}
			if kind := mime.TypeByExtension(filepath.Ext(name)); kind != "" {
				w.Header().Set("Content-Type", kind)
			}
			switch {
			case strings.HasSuffix(name, ".js"):
				w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
			case strings.HasSuffix(name, ".css"):
				w.Header().Set("Content-Type", "text/css; charset=utf-8")
			case strings.HasSuffix(name, ".png"):
				w.Header().Set("Content-Type", "image/png")
			case strings.HasSuffix(name, ".svg"):
				w.Header().Set("Content-Type", "image/svg+xml")
			case strings.HasSuffix(name, ".json"):
				w.Header().Set("Content-Type", "application/json; charset=utf-8")
			case strings.HasSuffix(name, ".woff2"):
				w.Header().Set("Content-Type", "font/woff2")
			case strings.HasSuffix(name, ".woff"):
				w.Header().Set("Content-Type", "font/woff")
			case strings.HasSuffix(name, ".ttf"):
				w.Header().Set("Content-Type", "font/ttf")
			}
			w.WriteHeader(200)
			if r.Method != "HEAD" {
				_, _ = w.Write(body)
			}
		}
	})
}

func isProjectGraphRoute(path string) bool {
	project, ok := strings.CutPrefix(path, "/api/research/projects/")
	if !ok {
		return false
	}
	_, resource, _ := strings.Cut(project, "/")
	return resource == "graph" || strings.HasPrefix(resource, "graph/")
}

// A picker result belongs to this live root. A successful grant consumes the
// selection so revocation or reassignment always requires a new user action.
func (a *apiServer) approvedResearchPath(path string, grant research.DirectoryGrant) bool {
	a.selectionMu.Lock()
	defer a.selectionMu.Unlock()
	return a.selectedPaths.CompareAndDelete(path, grant)
}
