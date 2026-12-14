//go:build (darwin || windows) && !nogui

package desktop

import (
	"encoding/json"
	"net/http"
	"net/url"
	"runtime"
	"strings"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func (h *desktopHost) menu(language string, available workspaceMenuAvailability) {
	if h.menuLanguage.Load() == language && h.menuAvailability == available {
		return
	}
	copy := func(key string) string { return nativeMenuLabel(runtime.GOOS, language, key) }
	app := h.app
	menu := app.NewMenu()
	menu.AddRole(application.AppMenu)
	menu.AddRole(application.FileMenu)
	ws := menu.AddSubmenu(copy("toolbarWorkspace"))
	choose := func(create bool) {
		h.session.mu.Lock()
		live := h.session.active != nil && h.session.active.api != nil
		h.session.mu.Unlock()
		if !live {
			go h.choose(create, nil)
			return
		}
		command := "openWorkspace"
		if create {
			command = "createWorkspace"
		}
		h.menuCommand(command)
	}
	ws.Add(copy("toolbarCreateWorkspace") + "…").OnClick(func(*application.Context) { choose(true) })
	ws.Add(copy("toolbarOpenWorkspace") + "…").SetAccelerator("CmdOrCtrl+O").OnClick(func(*application.Context) { choose(false) })
	ws.AddSeparator()
	rename, forget := "重命名工作区…", "清除最近工作区"
	if language == "en" {
		rename, forget = "Rename workspace…", "Forget recent workspace"
	}
	ws.Add(rename).OnClick(func(*application.Context) { h.menuCommand("renameWorkspace") })
	ws.Add(forget).OnClick(func(*application.Context) { h.menuCommand("forgetWorkspace") })
	type entry struct{ label, command, key string }
	addItem := func(submenu *application.Menu, row entry) *application.MenuItem {
		label := row.label
		if runtime.GOOS == "windows" {
			// Win32 uses a single ampersand for a menu mnemonic.
			label = strings.ReplaceAll(label, "&", "&&")
		}
		item := submenu.Add(label)
		if row.key != "" {
			item.SetAccelerator(row.key)
		}
		item.OnClick(func(*application.Context) {
			h.menuCommand(row.command)
			h.window.Show().Focus()
		})
		return item
	}
	add := func(submenu *application.Menu, rows []entry) {
		for _, row := range rows {
			addItem(submenu, row)
		}
	}
	addItem(ws, entry{copy("toolbarNewProject") + "…", "newProject", "CmdOrCtrl+N"})
	addItem(ws, entry{copy("revealWorkspace"), "revealWorkspace", ""})
	ws.AddSeparator()
	addItem(ws, entry{copy("routeHome"), "home", "CmdOrCtrl+1"})
	addItem(ws, entry{copy("routeProjects"), "projects", ""}).SetEnabled(available.projects)
	addItem(ws, entry{copy("routeLibrary"), "library", ""}).SetEnabled(available.library)
	ai := ws.AddSubmenu(copy("routeAI"))
	addItem(ai, entry{copy("chat"), "lab", "CmdOrCtrl+2"}).SetEnabled(available.ai)
	addItem(ai, entry{copy("roundtable"), "roundtable", ""}).SetEnabled(available.ai)
	addItem(ws, entry{copy("routeCalendar"), "calendar", ""}).SetEnabled(available.calendar)
	// A native accelerator consumes the key before the WebView sees it.
	settingsKey := "CmdOrCtrl+,"
	if available.customSettingsShortcut {
		settingsKey = ""
	}
	addItem(ws, entry{copy("routeSettings") + "…", "settings", settingsKey})
	ws.AddSeparator()
	addItem(ws, entry{copy("pluginMarketplace"), "plugins", ""})
	add(menu.AddSubmenu(copy("libraryMenu")), []entry{{copy("toolbarImportPDF") + "…", "importPDF", ""}, {copy("toolbarAddByIdentifier") + "…", "importIdentifier", ""}, {copy("menuOpenInReader"), "reader", ""}, {copy("menuOpenExternalPDF"), "externalPDF", ""}, {copy("menuPreviewSelectedPDF"), "preview", ""}, {copy("menuRevealPaperInFinder"), "reveal", ""}, {copy("menuCopyCitation"), "copyCitation", ""}, {copy("menuCopyBibTeX"), "copyBibtex", ""}, {copy("menuExportBibTeX") + "…", "bibtex", ""}, {copy("menuDeleteSelectedPaper"), "deletePaper", "CmdOrCtrl+Backspace"}})
	add(menu.AddSubmenu(copy("menuView")), []entry{{copy("back"), "back", "CmdOrCtrl+["}, {copy("forward"), "forward", "CmdOrCtrl+]"}, {copy("find"), "find", "CmdOrCtrl+F"}, {copy("findNext"), "findNext", "CmdOrCtrl+G"}, {copy("findPrevious"), "findPrevious", "CmdOrCtrl+Shift+G"}, {copy("toolbarInspector"), "inspector", "CmdOrCtrl+I"}})
	add(menu.AddSubmenu("Wiki"), []entry{{copy("toolbarSave"), "save", "CmdOrCtrl+S"}})
	menu.AddRole(application.EditMenu)
	menu.AddRole(application.WindowMenu)
	installApplicationMenu(h, menu)
	h.menuLanguage.Store(language)
	h.menuAvailability = available
}

func (h *desktopHost) menuCommand(command string) {
	h.session.mu.Lock()
	current := h.session.active
	h.session.mu.Unlock()
	if current == nil {
		return
	}
	encoded, _ := json.Marshal(command)
	h.evaluateWorkstationScript(current, `window.SciStationNav?.command(`+string(encoded)+`)`)
}

var desktopLanguageClient = &http.Client{
	Timeout:       400 * time.Millisecond,
	Transport:     &http.Transport{Proxy: nil},
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (instance *workspaceInstance) interfaceChoice() string {
	if instance == nil {
		return "system"
	}
	if instance.api != nil {
		if service := instance.api.research; service != nil {
			if value, err := service.InterfaceLanguage(); err == nil {
				return value
			}
		}
		return "system"
	}
	response, err := desktopLanguageClient.Get(instance.address + "/api/research/interface")
	if err != nil {
		return "system"
	}
	defer response.Body.Close()
	var value struct {
		Language string `json:"language"`
	}
	if response.StatusCode == http.StatusOK && json.NewDecoder(response.Body).Decode(&value) == nil {
		return value.Language
	}
	return "system"
}

func (instance *workspaceInstance) appearanceChoice() string {
	if instance == nil {
		return "system"
	}
	if instance.api != nil {
		if instance.api.prefs != nil {
			if value := instance.api.prefs.get().Appearance; value != "" {
				return value
			}
		}
		return "system"
	}
	if instance.address == "" {
		return "system"
	}
	response, err := desktopLanguageClient.Get(instance.address + "/api/studio/settings")
	if err != nil {
		return "system"
	}
	defer response.Body.Close()
	var value struct {
		Appearance string `json:"appearance"`
	}
	if response.StatusCode == http.StatusOK && json.NewDecoder(response.Body).Decode(&value) == nil && value.Appearance != "" {
		return value.Appearance
	}
	return "system"
}

type workspaceMenuAvailability struct {
	library, calendar, projects, ai bool
	customSettingsShortcut          bool
}

func (instance *workspaceInstance) menuDestinations() workspaceMenuAvailability {
	if instance == nil || instance.dir == "" {
		return workspaceMenuAvailability{}
	}
	ai := url.URL{Path: "/lab"}
	var customSettingsShortcut bool
	if instance.api != nil {
		var project string
		project, customSettingsShortcut = instance.api.navigation.currentNativeScope()
		if project != "" {
			ai.RawQuery = url.Values{"project": {project}}.Encode()
		}
	}
	return workspaceMenuAvailability{
		customSettingsShortcut: customSettingsShortcut,
		library:                instance.routeAvailable(url.URL{Path: "/research", RawQuery: "view=papers"}),
		calendar:               instance.routeAvailable(url.URL{Path: "/research", RawQuery: "view=tasks&tab=calendar"}),
		projects:               instance.routeAvailable(url.URL{Path: "/research", RawQuery: "view=projects"}),
		ai:                     instance.routeAvailable(ai),
	}
}

func (instance *workspaceInstance) routeAvailable(target url.URL) bool {
	destination := target.RequestURI()
	if instance.api != nil {
		route, err := instance.api.resolveWorkspaceRoute(&target)
		return err == nil && route == destination
	}
	// A window attached to an existing service uses its ordinary route
	// decision, with redirects disabled on this bounded local client.
	response, err := desktopLanguageClient.Head(instance.address + destination)
	if err != nil {
		return false
	}
	defer response.Body.Close()
	return response.StatusCode == http.StatusOK
}

func (h *desktopHost) refreshMenu() {
	h.updateMenu(h.readMenu)
}

func (h *desktopHost) readMenu() func() {
	h.session.mu.Lock()
	current := h.session.active
	h.session.mu.Unlock()
	language := resolveInterfaceLanguage(current.interfaceChoice(), preferredSystemLanguage())
	available := current.menuDestinations()
	return func() {
		h.session.mu.Lock()
		active := h.session.active == current
		h.session.mu.Unlock()
		if active {
			h.menu(language, available)
		}
	}
}

func (h *desktopHost) currentLanguage() string {
	if value := h.menuLanguage.Load(); value != nil {
		return value.(string)
	}
	return resolveInterfaceLanguage("system", preferredSystemLanguage())
}
