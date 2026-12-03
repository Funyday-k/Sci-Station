package desktop

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"

	"scistation.local/desktop/internal/platformfs"
	"scistation.local/desktop/internal/research"
	"scistation.local/desktop/internal/workspace"
)

// Newly selected roots require an explicit workstation format marker.
const rootMarker = workspace.RootMarker
const rootFormat = workspace.RootFormat

func inspectRoot(path string, create bool) (string, bool, error) {
	if path == "" {
		return "", false, errors.New("请选择一个工作区文件夹")
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return "", false, err
	}
	path, err = filepath.EvalSymlinks(path)
	if err != nil {
		return "", false, err
	}
	if err := workspace.CheckRootAncestors(path); err != nil {
		return "", false, err
	}
	entries, err := workspace.ManagedReadDir(path)
	if err != nil {
		return "", false, err
	}
	names := make(map[string]os.DirEntry, len(entries))
	for _, e := range entries {
		if !ignorableWorkspaceEntry(e.Name()) {
			names[e.Name()] = e
		}
	}
	if create {
		if len(names) != 0 {
			return "", false, errors.New("新工作区需要空文件夹。已有科研工作区请使用“打开工作区”。")
		}
		return path, true, nil
	}
	if _, ok := names[".sci-station"]; ok {
		return "", false, errors.New("这是旧版 Swift 科研根，请另选新版工作区；此目录不会被转换。")
	}
	if entry, ok := names[rootMarker]; ok {
		if !entry.Type().IsRegular() {
			return "", false, errors.New("工作区标记无效")
		}
		data, err := workspace.ManagedReadFile(filepath.Join(path, rootMarker))
		if err != nil {
			return "", false, err
		}
		if string(data) != rootFormat {
			return "", false, errors.New("无法读取此版本的工作区标记")
		}
	} else {
		return "", false, errors.New("未识别为已创建的桌面工作区。请在空文件夹中新建工作区。")
	}
	for _, name := range []string{"projects.json", "studio", "research", "research/records", "research/library", "research/library/pdf", "research/library/records", "research/workspaces", "research/trash", "research/blobs", "plugins", "settings.json", ".studio-process.lock"} {
		fi, err := os.Lstat(filepath.Join(path, name))
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return "", false, err
		}
		if platformfs.IsLink(fi) {
			return "", false, fmt.Errorf("工作区的受管路径是符号链接：%s", name)
		}
	}
	for _, name := range []string{"studio", "research", "plugins"} {
		base := filepath.Join(path, name)
		if _, err := os.Lstat(base); os.IsNotExist(err) {
			continue
		}
		err := filepath.WalkDir(base, func(loc string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			info, err := entry.Info()
			if err != nil {
				return err
			}
			if platformfs.IsLink(info) || !info.IsDir() && !info.Mode().IsRegular() {
				return fmt.Errorf("受管记录类型异常：%s", entry.Name())
			}
			if entry.IsDir() && (filepath.Dir(loc) == filepath.Join(path, "research", "workspaces") || filepath.Dir(loc) == filepath.Join(path, "research", "trash")) {
				return fs.SkipDir
			}
			return nil
		})
		if err != nil {
			return "", false, err
		}
	}
	if _, err := readRootDescription(path); err != nil {
		return "", false, err
	}
	return path, false, nil
}

func markNewRoot(dir string) error {
	f, err := workspace.ManagedOpenFile(filepath.Join(dir, rootMarker), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	if _, err = f.WriteString(rootFormat); err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = workspace.ManagedRemove(filepath.Join(dir, rootMarker))
	}
	return err
}

// A local immutable port reservation keeps WebKit's origin and local storage
// attached to one canonical root across switches and relaunches. No process
// can acquire a port previously assigned to another root through the chooser.
type desktopRoots struct{ dir string }

func (r desktopRoots) reserve(binding rootBinding, requested int) (int, error) {
	if err := workspace.ManagedMkdirAll(r.dir, 0700); err != nil {
		return 0, err
	}
	lock, err := workspace.ManagedOpenFile(filepath.Join(r.dir, ".ports.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return 0, err
	}
	defer lock.Close()
	if err = platformfs.Lock(lock, true, false); err != nil {
		return 0, err
	}
	key := binding.ID + "\n"
	if requested == 0 {
		if reserved, err := r.reservedPort(binding.ID); err != nil || reserved != 0 {
			return reserved, err
		}
	}
	// Ring selection is deterministic. The small ticket files resolve collisions
	// and remain reserved even while a volume is unmounted.
	start := int(sha256.Sum256([]byte(binding.ID))[0]) * 128
	for i := -1; i < 32768; i++ {
		port := requested
		if port == 0 {
			if i < 0 {
				port = 18765
			} else {
				port = 20000 + (start+i)%32768
			}
		}
		file := filepath.Join(r.dir, fmt.Sprintf("port-%d", port))
		occupied, err := workspace.ManagedReadFile(file)
		if err == nil {
			if string(occupied) == key {
				return port, nil
			}
			if requested != 0 {
				return 0, fmt.Errorf("端口 %d 已属于另一个工作区", port)
			}
			continue
		}
		if !os.IsNotExist(err) {
			return 0, err
		}
		if requested == 0 {
			// A prototype or unrelated application may already own the default
			// address. Reserve a fresh origin only if it is currently usable.
			probe, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", port))
			if errors.Is(err, syscall.EADDRINUSE) {
				continue
			}
			if err != nil {
				return 0, err
			}
			defer probe.Close()
		}
		if err := atomicFile(file, []byte(key)); err != nil {
			return 0, err
		}
		return port, nil
	}
	return 0, errors.New("没有可用的工作区端口")
}

func (r desktopRoots) reservedPort(identity string) (int, error) {
	entries, err := workspace.ManagedReadDir(r.dir)
	if err != nil {
		return 0, err
	}
	for _, entry := range entries {
		raw, ok := strings.CutPrefix(entry.Name(), "port-")
		if !ok || !entry.Type().IsRegular() {
			continue
		}
		port, err := strconv.Atoi(raw)
		if err != nil || port < 1 || port > 65535 {
			continue
		}
		data, err := workspace.ManagedReadFile(filepath.Join(r.dir, entry.Name()))
		if err != nil {
			return 0, err
		}
		if string(data) == identity+"\n" {
			return port, nil
		}
	}
	return 0, nil
}

type recentWorkspace struct {
	Version  int    `json:"version"`
	Path     string `json:"path"`
	Identity string `json:"identity"`
	Bound    bool   `json:"bound"`
}

func (r desktopRoots) readRecent() (recentWorkspace, error) {
	data, err := workspace.ManagedReadFile(filepath.Join(r.dir, "last-workspace.json"))
	if errors.Is(err, os.ErrNotExist) {
		return recentWorkspace{}, nil
	}
	if err != nil {
		return recentWorkspace{}, err
	}
	return decodeRecent(data)
}

func decodeRecent(data []byte) (recentWorkspace, error) {
	var recent recentWorkspace
	if json.Unmarshal(data, &recent) != nil || recent.Version != 1 || !recent.Bound || recent.Identity == "" ||
		!filepath.IsAbs(recent.Path) || filepath.Clean(recent.Path) != recent.Path || strings.ContainsRune(recent.Path, 0) {
		return recentWorkspace{}, errors.New("上次工作区的位置记录无法读取 / Unrecognized recent-workspace record")
	}
	return recent, nil
}

func (r desktopRoots) last() (string, error) {
	choice, err := r.initial("")
	return choice.dir, err
}

func (r desktopRoots) remember(path string, binding rootBinding) error {
	return r.withRecentLock(func() error { return r.writeRecent(path, binding) })
}

func overlayFields(raw json.RawMessage, value any) (json.RawMessage, error) {
	known, err := json.Marshal(value)
	if err != nil || len(raw) == 0 {
		return known, err
	}
	var original, fields map[string]json.RawMessage
	if err = json.Unmarshal(raw, &original); err != nil {
		return nil, err
	}
	if original == nil {
		return known, nil
	}
	if err = json.Unmarshal(known, &fields); err != nil {
		return nil, err
	}
	for key, value := range fields {
		original[key] = value
	}
	return json.Marshal(original)
}

func (r desktopRoots) writeRecent(path string, binding rootBinding) error {
	actual, err := folderIdentity(path)
	if err != nil || binding.ID == "" || !binding.matches(actual) {
		return errWorkspaceReplaced
	}
	file := filepath.Join(r.dir, "last-workspace.json")
	data, err := workspace.ManagedReadFile(file)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err == nil {
		if _, err := decodeRecent(data); err != nil {
			return err
		}
	}
	raw, err := overlayFields(data, recentWorkspace{Version: 1, Path: path, Identity: binding.ID, Bound: true})
	if err != nil {
		return err
	}
	return atomicFile(file, raw)
}

func (r desktopRoots) refreshRecent(choice rootChoice, instance *workspaceInstance) error {
	prior := choice.recent
	if (prior.Path == "" && !choice.rememberDefault) || prior.Path == instance.dir {
		return nil
	}
	return r.withRecentLock(func() error {
		current, err := r.readRecent()
		if err != nil || current != prior {
			return err
		}
		return r.writeRecent(instance.dir, instance.binding)
	})
}

func (r desktopRoots) afterRename(path string, binding rootBinding) error {
	return r.withRecentLock(func() error {
		recent, err := r.readRecent()
		if err != nil || recent.Path == "" {
			return err
		}
		if recent.Identity == binding.ID {
			return r.writeRecent(path, binding)
		}
		return nil
	})
}
func (r desktopRoots) recentStamp() string {
	data, err := workspace.ManagedReadFile(filepath.Join(r.dir, "last-workspace.json"))
	if err != nil {
		return ""
	}
	return fmt.Sprintf("%x", sha256.Sum256(data))
}

// Serialize recent-root mutations across desktop processes; an older window
// cannot clear the newer window's remembered selection.
func (r desktopRoots) withRecentLock(operation func() error) error {
	if err := workspace.ManagedMkdirAll(r.dir, 0700); err != nil {
		return err
	}
	f, err := workspace.ManagedOpenFile(filepath.Join(r.dir, ".recent.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	if err = platformfs.Lock(f, true, false); err != nil {
		return err
	}
	return operation()
}
func (r desktopRoots) forget(expected string, stamp ...string) error {
	return r.withRecentLock(func() error {
		if len(stamp) > 0 && stamp[0] != r.recentStamp() {
			return errors.New("最近工作区已改变 / Recent workspace changed")
		}
		path, err := r.last()
		if err != nil && expected != "" {
			return err
		}
		if expected != "" && path != expected {
			return nil
		}
		err = workspace.ManagedRemove(filepath.Join(r.dir, "last-workspace.json"))
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	})
}

type rootChoice struct {
	dir             string
	create          bool
	expected        rootBinding
	recent          recentWorkspace
	rememberDefault bool
}

type storageLocations struct {
	Data, Library, Default string
	AtDefault              bool
}

func (a *apiServer) storageLocations() storageLocations {
	locations := storageLocations{Data: a.workspaceDir}
	if locations.Data != "" {
		locations.Library = filepath.Join(locations.Data, "research", "library")
	}
	roots, err := rootRegistry()
	if err == nil {
		locations.Default = roots.defaultDataDir()
		locations.AtDefault = roots.isDefaultDataDir(a.workspaceDir)
	}
	return locations
}

func (r desktopRoots) defaultDataDir() string { return filepath.Join(r.dir, "Data") }

func (r desktopRoots) isDefaultDataDir(dir string) bool {
	current, err := os.Lstat(dir)
	defaultDir, issue := os.Lstat(r.defaultDataDir())
	return err == nil && issue == nil && os.SameFile(current, defaultDir)
}

func (r desktopRoots) windowTitle(instance *workspaceInstance) string {
	if r.isDefaultDataDir(instance.dir) {
		return "Sci-Station"
	}
	return "Sci-Station · " + instance.displayName()
}

// Only desktop first launch selects a default. An unreadable or missing
// remembered folder goes to recovery without initializing another directory.
func (r desktopRoots) desktopInitial(explicit string) (rootChoice, error) {
	choice, err := r.initial(explicit)
	if err != nil || choice.dir != "" {
		return choice, err
	}
	choice, err = r.initial(r.defaultDataDir())
	choice.rememberDefault = true
	return choice, err
}

func (r desktopRoots) initial(explicit string) (rootChoice, error) {
	if explicit == "" {
		recent, err := r.readRecent()
		if err != nil || recent.Path == "" {
			return rootChoice{}, err
		}
		choice, err := r.recordedRoot(recent)
		choice.recent = recent
		return choice, err
	}
	explicit, err := filepath.Abs(explicit)
	if err != nil {
		return rootChoice{}, err
	}
	if err = workspace.CheckRootAncestors(explicit); err != nil {
		return rootChoice{}, err
	}
	if err := workspace.ManagedMkdirAll(explicit, 0700); err != nil {
		return rootChoice{}, err
	}
	return storageFolderChoice(explicit)
}

// A user-selected folder must still exist after the native picker closes.
func storageFolderChoice(path string) (rootChoice, error) {
	entries, err := workspace.ManagedReadDir(path)
	if err != nil {
		return rootChoice{}, err
	}
	kept := 0
	for _, entry := range entries {
		if !ignorableWorkspaceEntry(entry.Name()) {
			kept++
		}
	}
	return rootChoice{dir: path, create: kept == 0}, nil
}

func ignorableWorkspaceEntry(name string) bool {
	if runtime.GOOS == "windows" {
		switch strings.ToLower(name) {
		case "desktop.ini", "thumbs.db":
			return true
		}
		return false
	}
	return name == ".DS_Store"
}

// A new selection invalidates older pending loads. The live service and origin
// are changed together only after the target has opened and can be restored.
type rootSession struct {
	mu         sync.Mutex
	generation uint64
	active     *workspaceInstance
	closed     bool
	moving     bool
	draining   sync.WaitGroup
}

func (s *rootSession) beginFor(expected *apiServer) uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.moving || expected != nil && (s.active == nil || s.active.api != expected) {
		return 0
	}
	s.generation++
	return s.generation
}
func (s *rootSession) switchTo(token uint64, open func() (*workspaceInstance, error), publish func(*workspaceInstance) error) error {
	// Track pending opens as well as draining instances when the app quits.
	s.mu.Lock()
	if s.closed || token != s.generation {
		s.mu.Unlock()
		return nil
	}
	s.draining.Add(1)
	s.mu.Unlock()
	defer s.draining.Done()
	candidate, err := open()
	if err != nil {
		return err
	}
	s.mu.Lock()
	if s.closed || token != s.generation {
		s.mu.Unlock()
		candidate.close()
		return nil
	}
	previous := s.active
	if err = publish(candidate); err != nil {
		s.mu.Unlock()
		candidate.close()
		return err
	}
	s.active = candidate
	if previous != nil {
		if previous.cancelRequests != nil {
			previous.cancelRequests()
		}
		s.draining.Add(1)
		go func() { defer s.draining.Done(); previous.close() }()
	}
	s.mu.Unlock()
	return nil
}
func (s *rootSession) shutdown() {
	s.mu.Lock()
	s.closed = true
	old := s.active
	s.active = nil
	if old != nil && old.cancelRequests != nil {
		old.cancelRequests()
	}
	s.mu.Unlock()
	if old != nil {
		old.close()
	}
	s.draining.Wait()
}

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
