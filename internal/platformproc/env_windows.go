//go:build windows

package platformproc

import (
	"os"
	"path/filepath"
	"strings"
)

// ToolPath is the explicit system search path for a supervised CLI.
// The workstation PATH is not inherited.
func ToolPath() string {
	root := os.Getenv("SystemRoot")
	if !filepath.IsAbs(root) {
		root = `C:\Windows`
	}
	return filepath.Join(root, "System32") + string(os.PathListSeparator) + root
}

// ToolPathFor returns the constrained search path for a supervised executable.
// For Node-backed npm shims or packages, it adds only verified Node.js runtime
// directories from fixed installation roots without inheriting arbitrary PATH.
func ToolPathFor(executable string) string {
	base := ToolPath()
	if !needsNodeRuntime(executable) {
		return base
	}
	dirs := []string{}
	seen := map[string]bool{}
	add := func(dir string) {
		if !filepath.IsAbs(dir) {
			return
		}
		clean := filepath.Clean(dir)
		key := strings.ToLower(clean)
		if seen[key] {
			return
		}
		seen[key] = true
		dirs = append(dirs, clean)
	}
	addNodeDir := func(dir string) {
		if !filepath.IsAbs(dir) {
			return
		}
		clean := filepath.Clean(dir)
		if hasRegularNodeExe(clean) {
			add(clean)
		}
	}

	resolved := executable
	if realPath, err := filepath.EvalSymlinks(executable); err == nil {
		resolved = realPath
	}
	home, _ := os.UserHomeDir()
	if realHome, err := filepath.EvalSymlinks(home); err == nil {
		home = realHome
	}
	if home != "" {
		lower := strings.ToLower(resolved)
		needle := string(filepath.Separator) + "node_modules" + string(filepath.Separator)
		candidates := []string{filepath.Dir(resolved)}
		if idx := strings.Index(lower, needle); idx > 0 {
			candidates = append([]string{resolved[:idx]}, candidates...)
		}
		patterns := []string{
			filepath.Join("AppData", "Roaming", "nvm", "*"),
			filepath.Join("AppData", "Local", "fnm", "node-versions", "*", "installation"),
			filepath.Join("scoop", "apps", "nodejs", "*"),
		}
		for _, prefix := range candidates {
			matched := false
			for _, pattern := range patterns {
				if ok, _ := filepath.Match(strings.ToLower(filepath.Join(home, pattern)), strings.ToLower(prefix)); ok {
					addNodeDir(filepath.Join(prefix, "bin"))
					addNodeDir(prefix)
					matched = true
					break
				}
			}
			if matched {
				break
			}
		}
	}
	for _, entry := range filepath.SplitList(base) {
		add(entry)
	}
	addNodeDir(os.Getenv("NVM_SYMLINK"))
	for _, envKey := range []string{"ProgramFiles", "ProgramFiles(x86)"} {
		if root := os.Getenv(envKey); filepath.IsAbs(root) {
			addNodeDir(filepath.Join(root, "nodejs"))
		}
	}
	if local := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(local) {
		addNodeDir(filepath.Join(local, "Programs", "nodejs"))
	}
	return strings.Join(dirs, string(os.PathListSeparator))
}

func needsNodeRuntime(executable string) bool {
	if executable == "" {
		return false
	}
	ext := strings.ToLower(filepath.Ext(executable))
	if ext == ".cmd" || ext == ".bat" {
		return true
	}
	lower := strings.ToLower(filepath.ToSlash(executable))
	return strings.Contains(lower, "/node_modules/")
}

func hasRegularNodeExe(dir string) bool {
	info, err := os.Stat(filepath.Join(dir, "node.exe"))
	return err == nil && info.Mode().IsRegular()
}

// SessionEnv copies only the Windows profile variables a CLI needs to locate
// its own user configuration. PATH and secret variables are omitted. HOME is
// set from USERPROFILE when the process does not already have HOME, because
// the supported CLIs look there for their login.
func SessionEnv() []string {
	var env []string
	for _, key := range []string{"USERPROFILE", "HOMEDRIVE", "HOMEPATH", "USERNAME", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "SystemRoot", "COMSPEC", "PATHEXT", "HOME", "LANG"} {
		if value := os.Getenv(key); value != "" {
			env = append(env, key+"="+value)
		}
	}
	if os.Getenv("HOME") == "" {
		if profile := os.Getenv("USERPROFILE"); profile != "" {
			env = append(env, "HOME="+profile)
		}
	}
	return env
}
