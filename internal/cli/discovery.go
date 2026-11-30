// Package cli discovers installed command-line clients for the diagnostic panel.
package cli

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

type Info struct {
	Available bool   `json:"available"`
	Path      string `json:"path"`
	Version   string `json:"version,omitempty"`
}

// Discover checks executable locations without starting a client or inspecting
// its account state. An explicit override never silently falls back elsewhere.
func Discover(seat, override string) Info {
	seat = strings.ToLower(strings.TrimSpace(seat))
	if seat != "codex" && seat != "cursor" {
		return Info{}
	}
	if override != "" {
		return executableInfo(override)
	}
	names := []string{"codex"}
	if seat == "cursor" {
		names = []string{"agent", "cursor-agent"}
	}
	for _, dir := range filepath.SplitList(clientPath()) {
		if dir == "" {
			continue
		}
		for _, name := range names {
			for _, candidate := range programNames(name) {
				if info := executableInfo(filepath.Join(dir, candidate)); info.Available {
					return info
				}
			}
		}
	}
	for _, path := range knownCLIPaths(seat) {
		if info := executableInfo(path); info.Available {
			return info
		}
	}
	return Info{}
}

func executableInfo(path string) Info {
	if strings.HasPrefix(path, "~/") {
		home, _ := os.UserHomeDir()
		path = filepath.Join(home, path[2:])
	}
	if !strings.ContainsRune(path, os.PathSeparator) {
		for _, dir := range filepath.SplitList(clientPath()) {
			if dir == "" {
				continue
			}
			for _, name := range programNames(path) {
				if info := executableInfo(filepath.Join(dir, name)); info.Available {
					return info
				}
			}
		}
		return Info{Path: path}
	}
	absolute, err := filepath.Abs(path)
	if err != nil {
		return Info{Path: path}
	}
	stat, err := os.Stat(absolute)
	return Info{Available: err == nil && executableFile(absolute, stat), Path: absolute}
}

func programNames(name string) []string {
	if runtime.GOOS != "windows" {
		return []string{name}
	}
	switch strings.ToLower(filepath.Ext(name)) {
	case ".exe", ".cmd", ".bat", ".com":
		return []string{name}
	default:
		return []string{name + ".exe", name + ".cmd"}
	}
}

func executableFile(path string, stat os.FileInfo) bool {
	if stat == nil || !stat.Mode().IsRegular() {
		return false
	}
	if runtime.GOOS != "windows" {
		return stat.Mode().Perm()&0111 != 0
	}
	switch strings.ToLower(filepath.Ext(path)) {
	case ".exe", ".cmd", ".bat", ".com":
		return true
	default:
		return false
	}
}

func knownCLIPaths(seat string) []string {
	if runtime.GOOS == "windows" {
		local := os.Getenv("LOCALAPPDATA")
		if local == "" {
			return nil
		}
		if seat == "codex" {
			return []string{filepath.Join(local, "OpenAI", "Codex", "codex.exe")}
		}
		return []string{
			filepath.Join(local, "cursor-agent", "agent.exe"),
			filepath.Join(local, "Programs", "cursor", "resources", "app", "bin", "agent.exe"),
		}
	}
	if seat == "codex" {
		return []string{
			"/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
			"/Applications/Codex.app/Contents/Resources/codex",
		}
	}
	return nil
}

func clientPath() string {
	home, _ := os.UserHomeDir()
	if runtime.GOOS == "windows" {
		local := os.Getenv("LOCALAPPDATA")
		// A GUI launch may not have a developer shell PATH. Keep the inherited
		// PATH first, then the usual per-user installer locations.
		return strings.Join([]string{
			os.Getenv("PATH"),
			filepath.Join(home, ".local", "bin"),
			filepath.Join(local, "Programs"),
			filepath.Join(local, "Microsoft", "WinGet", "Links"),
			filepath.Join(home, "scoop", "shims"),
		}, string(os.PathListSeparator))
	}
	// Finder does not load a login shell's PATH. Keep the inherited PATH first,
	// then add standard official installers and Homebrew locations.
	return strings.Join([]string{os.Getenv("PATH"), filepath.Join(home, ".local", "bin"),
		"/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"}, string(os.PathListSeparator))
}
