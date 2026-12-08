//go:build (darwin || windows) && !nogui

package desktop

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"scistation.local/desktop/internal/workspace"
)

type desktopHost struct {
	desktopLifecycle
	drained          atomic.Bool
	appReady         atomic.Bool
	webviewReady     atomic.Bool
	windowDocument   webViewDocument // Windows main thread only
	panelMu          sync.Mutex
	app              *application.App
	window           *application.WebviewWindow
	roots            desktopRoots
	session          rootSession
	appearanceUpdate atomic.Uint64
	appliedTheme     atomic.Uint32
	menuDarkBrush    atomic.Uintptr
	menuLanguage     atomic.Value
	menuAvailability workspaceMenuAvailability // accessed on the main thread
}

func (h *desktopHost) onNavigated() {
	h.session.mu.Lock()
	current := h.session.active
	h.session.mu.Unlock()
	go h.refreshMenuAfterNavigation()
	current.deliverWindowCapabilities(func(script string) {
		h.evaluateWorkstationScript(current, script)
	})
}

func (h *desktopHost) shutdown() {
	h.beginClosing()
	h.session.shutdown()
}

func (h *desktopHost) refreshMenuAfterNavigation() {
	h.menuWindowNavigated(application.InvokeAsync, h.readMenu)
}

func (h *desktopHost) start(choice rootChoice, port int, setup ...rootSetup) (*workspaceInstance, error) {
	return startRegisteredWorkspace(h.roots, choice, port, true, setup...)
}
func (h *desktopHost) choose(create bool, expected *apiServer) {
	_, err := h.selectWorkspace(create, expected, nil)
	if err != nil && !h.closing.Load() {
		h.app.Dialog.Error().AttachToWindow(h.window).SetTitle(interfaceText(h.currentLanguage(), "rootOpenError")).SetMessage(err.Error()).Show()
	}
}

func (h *desktopHost) selectWorkspace(create bool, expected *apiServer, setup *rootSetup) (bool, error) {
	token := h.session.beginFor(expected)
	if token == 0 {
		return false, nil
	}
	h.panelMu.Lock()
	if h.closing.Load() {
		h.panelMu.Unlock()
		return false, nil
	}
	panel := h.app.Dialog.OpenFile().CanChooseDirectories(true).CanChooseFiles(false).CanCreateDirectories(create).AttachToWindow(h.window)
	language := h.currentLanguage()
	copy := func(key string) string { return interfaceText(language, key) }
	if setup != nil && !setup.UseEmptyFolder {
		message := "请选择新工作区文件夹的存放位置。"
		if language == "en" {
			message = "Select the parent folder for the new workspace."
		}
		panel.SetTitle(copy("rootCreateTitle")).SetMessage(message).SetButtonText(copy("chooseFolder"))
	} else if create {
		panel.SetTitle(copy("rootCreateTitle")).SetMessage(copy("rootCreatePrompt")).SetButtonText(copy("toolbarCreateWorkspace"))
	} else {
		panel.SetTitle(copy("rootOpenTitle")).SetMessage(copy("rootOpenPrompt")).SetButtonText(copy("toolbarOpenWorkspace"))
	}
	path, err := panel.PromptForSingleSelection()
	h.panelMu.Unlock()
	if err != nil || path == "" || h.closing.Load() {
		return false, err
	}
	if setup == nil {
		return h.openSelectedRoot(token, rootChoice{dir: path, create: create})
	}
	return h.switchRoot(token, func() (*workspaceInstance, error) {
		dir, err := prepareWorkspaceTarget(path, *setup)
		if err != nil {
			return nil, err
		}
		next, err := h.start(rootChoice{dir: dir, create: true}, 0, *setup)
		if err != nil && !setup.UseEmptyFolder {
			// Only remove an empty folder we created. A published or externally
			// populated folder stays available for a subsequent open.
			_ = workspace.ManagedRemove(dir)
		}
		return next, err
	})
}

func (h *desktopHost) changeDataLocation(ctx context.Context, host *apiServer, useDefault bool) (bool, error) {
	token := h.session.beginFor(host)
	if token == 0 {
		return false, nil
	}
	lang := h.currentLanguage()
	copy := func(key string) string { return interfaceText(lang, key) }
	var choice rootChoice
	var err error
	// A loopback request may prompt, but only a native user decision can
	// change the remembered location. Requests never supply a filesystem path.
	h.panelMu.Lock()
	if h.closing.Load() {
		h.panelMu.Unlock()
		return false, nil
	}
	if useDefault {
		confirmed := h.confirmDefaultStorage(ctx, lang, h.roots.defaultDataDir()+"\n\n"+copy("storageSwitchHint"))
		h.panelMu.Unlock()
		if !confirmed || h.closing.Load() {
			return false, nil
		}
		choice, err = h.roots.initial(h.roots.defaultDataDir())
	} else {
		path, issue := h.app.Dialog.OpenFile().AttachToWindow(h.window).
			CanChooseDirectories(true).CanChooseFiles(false).CanCreateDirectories(true).
			SetTitle(copy("storageChoose")).SetMessage(copy("storageChooseHint")).
			SetButtonText(copy("chooseFolder")).PromptForSingleSelection()
		h.panelMu.Unlock()
		if issue != nil || path == "" || h.closing.Load() {
			return false, issue
		}
		choice, err = storageFolderChoice(path)
	}
	if err != nil {
		return false, err
	}
	return h.openSelectedRoot(token, choice)
}

func (h *desktopHost) openSelectedRoot(token uint64, choice rootChoice) (bool, error) {
	dir, _, err := inspectRoot(choice.dir, choice.create)
	if err != nil {
		return false, err
	}
	choice.dir = dir
	if !choice.create {
		choice.expected, err = folderIdentity(dir)
		if err != nil {
			return false, err
		}
		h.session.mu.Lock()
		current := h.session.active
		if !h.session.closed && token == h.session.generation && current != nil && current.dir == dir && current.binding.matches(choice.expected) {
			err = h.roots.remember(dir, current.binding)
			h.session.mu.Unlock()
			return err == nil, err
		}
		h.session.mu.Unlock()
	}
	return h.switchRoot(token, func() (*workspaceInstance, error) { return h.start(choice, 0) })
}

func (h *desktopHost) switchRoot(token uint64, open func() (*workspaceInstance, error)) (bool, error) {
	opened := false
	err := h.session.switchTo(token, open, func(next *workspaceInstance) error {
		if err := h.roots.remember(next.dir, next.binding); err != nil {
			return err
		}
		if previous := h.session.active; previous != nil {
			previous.api.forgetCLIEditWindow()
		}
		h.presentRoot(next)
		opened = true
		return nil
	})
	if opened {
		go h.refreshMenu()
	}
	return opened, err
}

func (h *desktopHost) presentRoot(next *workspaceInstance) {
	h.installPickers(next.api)
	h.presentRootWindow(next, h.roots.windowTitle(next))
}

func (h *desktopHost) installPickers(host *apiServer) {
	if host == nil {
		return
	}
	app, window := h.app, h.window
	host.navigation.onNativeMenuChanged(func() { go h.refreshMenu() })
	if service := host.research; service != nil {
		service.OnWorkspaceMenuChanged(func() { go h.refreshMenu() })
	}
	configureDesktopMaterials(h, host)
	configureDesktopAppearance(h, host)
	host.pickMu.Lock()
	host.changeStorage = func(ctx context.Context, useDefault bool) (bool, error) {
		return h.changeDataLocation(ctx, host, useDefault)
	}
	host.createWorkspace = func(d rootSetup) (bool, error) { return h.selectWorkspace(true, host, &d) }
	startupStamp := h.roots.recentStamp()
	host.forgetWorkspace = func() error {
		h.session.mu.Lock()
		defer h.session.mu.Unlock()
		if h.session.active == nil || h.session.active.api != host {
			return errors.New("工作区已切换 / Workspace changed")
		}
		return h.roots.forget(h.session.active.dir, startupStamp)
	}
	if host.workspaceDir != "" {
		host.renameWorkspace = func(name string) error { return h.rename(host, name) }
	}
	host.chooseWorkspace = func(create bool) { h.choose(create, host) }
	host.revealWorkspace = func() error { return revealWorkspaceDirectory(host.workspaceDir) }
	host.pickMu.Unlock()
	// PromptForSingleSelection dispatches the panel creation to the UI thread
	// itself. Do not wrap this entire blocking call in InvokeSync: the native
	// completion callback must be free to run on that same thread.
	pickProjectFolder := func(child string) (string, error) {
		h.panelMu.Lock()
		defer h.panelMu.Unlock()
		if h.closing.Load() {
			return "", context.Canceled
		}
		language := h.currentLanguage()
		message := interfaceText(language, "pickProjectPrompt")
		if child != "" {
			if language == "en" {
				message = "Choose where to create “" + child + "”."
			} else {
				message = "选择新文件夹「" + child + "」的上级目录。"
			}
		}
		return app.Dialog.OpenFile().
			CanChooseDirectories(true).
			CanChooseFiles(false).
			CanCreateDirectories(true).
			AttachToWindow(window).
			SetTitle(interfaceText(language, "pickProjectFolder")).
			SetMessage(message).
			SetButtonText(interfaceText(language, "chooseFolder")).
			PromptForSingleSelection()
	}
	host.setPicker(func() (string, error) { return pickProjectFolder("") })
	host.pickMu.Lock()
	host.pickParent = pickProjectFolder
	host.pickMu.Unlock()
	host.setSavePicker(func(filename, _ string) (string, error) {
		h.panelMu.Lock()
		defer h.panelMu.Unlock()
		if h.closing.Load() {
			return "", context.Canceled
		}
		// The plugin export endpoint validates its own file extensions.
		language := h.currentLanguage()
		return app.Dialog.SaveFile().AttachToWindow(window).
			SetFilename(filename).
			HideExtension(false).AllowsOtherFileTypes(true).CanCreateDirectories(true).
			SetMessage(interfaceText(language, "chooseSaveLocation")).SetButtonText(interfaceText(language, "toolbarSave")).
			PromptForSingleSelection()
	})
}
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
	addItem(ws, entry{copy("routeSettings") + "…", "settings", "CmdOrCtrl+,"})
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

func (h *desktopHost) rename(expected *apiServer, name string) error {
	h.session.mu.Lock()
	current := h.session.active
	if h.session.closed || h.session.moving || current == nil || current.api != expected || current.dir == "" {
		h.session.mu.Unlock()
		return errors.New("工作区已切换 / Workspace changed")
	}
	target := filepath.Join(filepath.Dir(current.dir), name)
	if target == current.dir {
		h.session.mu.Unlock()
		return nil
	}
	if _, err := os.Lstat(target); !errors.Is(err, os.ErrNotExist) {
		h.session.mu.Unlock()
		return errors.New("目标已存在 / Destination already exists")
	}
	identity := current.binding
	if actual, err := folderIdentity(current.dir); err != nil || !identity.matches(actual) {
		h.session.mu.Unlock()
		return errWorkspaceReplaced
	}
	h.session.moving = true
	h.session.generation++
	h.session.draining.Add(1)
	h.session.mu.Unlock()
	go func() {
		defer h.session.draining.Done()
		defer func() { h.session.mu.Lock(); h.session.moving = false; h.session.mu.Unlock() }()
		// Let the requesting POST release its normal HTTP read lease.
		deadline := time.Now().Add(2 * time.Second)
		for !current.freeze() {
			if time.Now().After(deadline) {
				h.renameError(errors.New("请等待当前请求或会议结束 / Wait for active requests or meetings to finish"))
				return
			}
			time.Sleep(25 * time.Millisecond)
		}
		current.close()
		dir := current.dir
		moveErr := h.roots.moveRoot(dir, target, identity)
		if moveErr == nil {
			dir = target
		}
		next, openErr := h.start(rootChoice{dir: dir, expected: identity}, 0)
		if openErr != nil && moveErr == nil {
			if rollbackErr := h.roots.moveRoot(target, current.dir, identity); rollbackErr != nil {
				var reopenOld bool
				reopenOld, moveErr = resolveRenameRollbackLocation(current.dir, target, identity, openErr, rollbackErr)
				if reopenOld {
					next, openErr = h.start(rootChoice{dir: current.dir, expected: identity}, 0)
				}
			} else {
				moveErr = openErr
				next, openErr = h.start(rootChoice{dir: current.dir, expected: identity}, 0)
			}
		}
		h.session.mu.Lock()
		if h.session.closed {
			h.session.mu.Unlock()
			if next != nil {
				next.close()
			}
			return
		}
		if openErr == nil {
			h.session.active = next
			if moveErr == nil {
				moveErr = h.roots.afterRename(next.dir, next.binding)
			}
			h.presentRoot(next)
		} else {
			welcome, werr := startWorkspaceWelcome(h.roots, h.currentLanguage(), errors.Join(openErr, moveErr).Error())
			if werr == nil {
				h.session.active = welcome
				h.installPickers(welcome.api)
				h.presentWelcomeWindow(welcome)
			}
			moveErr = errors.Join(moveErr, openErr, werr)
		}
		h.session.mu.Unlock()
		if moveErr != nil {
			h.renameError(moveErr)
		}
	}()
	return nil
}
func (h *desktopHost) renameError(err error) {
	if !h.closing.Load() {
		h.app.Dialog.Error().AttachToWindow(h.window).SetTitle("重命名工作区 / Rename workspace").SetMessage(err.Error()).Show()
	}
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
}

func (instance *workspaceInstance) menuDestinations() workspaceMenuAvailability {
	if instance == nil || instance.dir == "" {
		return workspaceMenuAvailability{}
	}
	ai := url.URL{Path: "/lab"}
	if instance.api != nil {
		if project := instance.api.navigation.currentNativeProject(); project != "" {
			ai.RawQuery = url.Values{"project": {project}}.Encode()
		}
	}
	return workspaceMenuAvailability{
		library:  instance.routeAvailable(url.URL{Path: "/research", RawQuery: "view=papers"}),
		calendar: instance.routeAvailable(url.URL{Path: "/research", RawQuery: "view=tasks&tab=calendar"}),
		projects: instance.routeAvailable(url.URL{Path: "/research", RawQuery: "view=projects"}),
		ai:       instance.routeAvailable(ai),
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
