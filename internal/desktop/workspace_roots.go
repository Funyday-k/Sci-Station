package desktop

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"scistation.local/desktop/internal/platformfs"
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
