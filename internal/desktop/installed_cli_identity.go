package desktop

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
)

// Unlike the compatibility inventory, a runnable candidate needs evidence
// from a recognized installation layout or a matching installed package.
func installedCLIIdentity(def clientDefinition, home, path, resolved string) bool {
	if !slices.Contains(def.commands, commandBase(path)) {
		return false
	}
	if hasInstalledNPMPackage(resolved, def.packages) {
		return true
	}
	if runtime.GOOS == "windows" && isTrustedWindowsNPMDir(home, filepath.Dir(resolved)) {
		if _, ok := verifiedWindowsNPMEntrypoint(resolved, commandBase(path), def.packages); ok {
			return true
		}
	}
	if def.id == "codex" && (resolved == "/Applications/Codex.app/Contents/Resources/codex" ||
		resolved == "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex") {
		return true
	}
	if runtime.GOOS == "windows" {
		if local := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(local) {
			if realLocal, err := filepath.EvalSymlinks(local); err == nil {
				local = realLocal
			}
			winLocal := map[string][]string{
				"antigravity": {"agy/bin/agy.exe"},
				"codex":       {"OpenAI/Codex/codex.exe", "OpenAI/Codex/bin/*/codex.exe"},
				"cursor":      {"cursor-agent/agent.exe", "cursor-agent/versions/*/agent.exe", "Programs/cursor/resources/app/bin/agent.exe", "Programs/cursor/resources/app/bin/agent.cmd", "Programs/cursor/resources/app/bin/cursor-agent.cmd"},
				"claude":      {"Programs/claude/claude.exe"},
			}
			for _, pattern := range winLocal[def.id] {
				if matchesCLIPath(local, filepath.FromSlash(pattern), resolved) {
					return true
				}
			}
		}
	}

	if prefix, _, _ := brewInstallation(def, resolved); prefix != "" {
		return true
	}

	if realHome, err := filepath.EvalSymlinks(home); err == nil {
		home = realHome
	}
	native := map[string][]string{
		"cursor":      {".local/share/cursor-agent/versions/*/agent", ".local/share/cursor-agent/versions/*/cursor-agent", ".cursor-agent/versions/*/cursor-agent"},
		"antigravity": {".local/bin/agy"},
		"claude":      {".local/share/claude/versions/*"},
		"copilot":     {".local/share/gh/copilot/copilot"},
		"opencode":    {".opencode/bin/opencode"},
		"qwen":        {".local/lib/qwen-code/bin/qwen"},
		"aider":       {".local/pipx/venvs/aider-chat/bin/aider", ".local/share/pipx/venvs/aider-chat/bin/aider", ".local/share/uv/tools/aider-chat/bin/aider"},
		"kimi":        {".local/share/kimi-code/versions/*/kimi", ".local/share/kimi-code/bin/kimi", ".kimi-code/bin/kimi", ".local/share/uv/tools/kimi-cli/bin/kimi"},
		"amp":         {".amp/bin/amp"},
		"droid":       {".factory/bin/droid", ".factory/versions/*/droid"},
	}
	if runtime.GOOS == "windows" {
		native = map[string][]string{
			"cursor":   {".local/share/cursor-agent/versions/*/agent.exe", ".local/share/cursor-agent/versions/*/cursor-agent.exe", ".cursor-agent/versions/*/cursor-agent.exe"},
			"claude":   {".local/bin/claude.exe", ".local/share/claude/versions/*.exe", ".local/share/claude/versions/*/claude.exe"},
			"copilot":  {".local/share/gh/copilot/copilot.exe"},
			"opencode": {".opencode/bin/opencode.exe"},
			"qwen":     {".local/lib/qwen-code/bin/qwen.exe"},
			"aider":    {".local/pipx/venvs/aider-chat/Scripts/aider.exe", ".local/share/pipx/venvs/aider-chat/Scripts/aider.exe", ".local/share/uv/tools/aider-chat/Scripts/aider.exe", "AppData/Roaming/uv/tools/aider-chat/Scripts/aider.exe"},
			"kimi":     {".local/share/kimi-code/versions/*/kimi.exe", ".local/share/kimi-code/bin/kimi.exe", ".kimi-code/bin/kimi.exe"},
			"amp":      {".amp/bin/amp.exe"},
			"droid":    {".factory/bin/droid.exe", ".factory/versions/*/droid.exe"},
		}
	}
	for _, pattern := range native[def.id] {
		if home != "" && matchesCLIPath(home, filepath.FromSlash(pattern), resolved) {
			return true
		}
	}
	return false
}

func brewInstallation(def clientDefinition, resolved string) (prefix, packageName string, cask bool) {
	brewName := map[string][]string{
		"codex": {"codex"}, "claude": {"claude-code"}, "gemini": {"gemini-cli"},
		"copilot": {"copilot-cli", "copilot-cli@prerelease"}, "opencode": {"opencode", "opencode-v2"},
		"qwen": {"qwen-code"}, "aider": {"aider"}, "pi": {"pi-coding-agent"},
		"amp": {"amp"}, "droid": {"droid"},
	}
	for _, name := range brewName[def.id] {
		for _, brew := range []string{"/opt/homebrew", "/usr/local"} {
			if matchesCLIPath(brew, "Cellar/"+name+"/*/bin/"+def.commands[0], resolved) ||
				matchesCLIPath(brew, "Cellar/"+name+"/*/libexec/bin/"+def.commands[0], resolved) {
				return brew, name, false
			}
			if matchesCLIPath(brew, "Caskroom/"+name+"/*/"+def.commands[0], resolved) {
				return brew, name, true
			}
		}
	}

	return "", "", false
}

func matchesCLIPath(root, pattern, executable string) bool {
	fullPattern := filepath.Join(root, pattern)
	if runtime.GOOS == "windows" {
		fullPattern = strings.ToLower(fullPattern)
		executable = strings.ToLower(executable)
	}
	ok, _ := filepath.Match(fullPattern, executable)
	return ok
}

func hasInstalledNPMPackage(executable string, names []string) bool {
	if runtime.GOOS == "windows" {
		switch strings.ToLower(filepath.Ext(executable)) {
		case ".cmd", ".bat":
			// Every Windows batch shim must pass trusted-root and cmd-shim verification.
			return false
		}
	}
	slash := filepath.ToSlash(executable)
	if runtime.GOOS == "windows" {
		slash = strings.ToLower(slash)
	}
	var candidates []string
	for _, name := range names {
		// Avoid accepting an unrelated unscoped npm package called droid.
		needle := "/node_modules/" + name + "/"
		if runtime.GOOS == "windows" {
			needle = strings.ToLower(needle)
		}
		if name != "droid" && name != "kimi-cli" && strings.Contains(slash, needle) {
			candidates = append(candidates, name)
		}
	}
	return len(candidates) > 0 && inventoryPackageMatches(executable, candidates)
}
