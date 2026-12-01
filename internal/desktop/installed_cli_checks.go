package desktop

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"scistation.local/desktop/internal/cli"
	"scistation.local/desktop/internal/platformproc"
)

type clientHealth struct {
	installedClient
	Version string `json:"version,omitempty"`
}

type clientVersionCheck struct {
	arg   string
	brand string
}

var clientVersionChecks = map[string]clientVersionCheck{
	"codex":    {"--version", "codex(?:-cli)?"},
	"cursor":   {"--version", "(?:cursor agent|cursor-agent|agent)"},
	"claude":   {"--version", "claude(?: code)?"},
	"gemini":   {"--version", "gemini(?: cli)?"},
	"copilot":  {"--version", "(?:github )?copilot(?: cli)?"},
	"opencode": {"--version", "opencode"},
	"qwen":     {"--version", "qwen(?: code)?"},
	"aider":    {"--version", "aider(?:-chat)?"},
	"kimi":     {"--version", "kimi(?: code(?: cli)?)?"},
	"pi":       {"--version", "pi(?: coding agent)?"},
	"amp":      {"version", "amp(?: cli)?"},
	"droid":    {"--version", "droid(?: cli)?"},
}

var versionWorkers = make(chan struct{}, 4)

func (a *apiServer) cliHealth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		reject(w, http.StatusMethodNotAllowed, "仅支持读取")
		return
	}
	origin := r.Header.Get("Origin")
	if r.Header.Get("Sec-Fetch-Site") == "cross-site" || (origin != "" && origin != "http://"+r.Host) {
		reject(w, http.StatusForbidden, "请从本机圆桌检查")
		return
	}
	home, dirs, overrides := a.clientInventorySources()
	if home != "" {
		for _, dir := range []string{".kimi-code/bin", ".local/lib/qwen-code/bin", ".local/share/gh/copilot", ".local/share/pipx/venvs/aider-chat/bin"} {
			dirs = append(dirs, filepath.Join(home, dir))
		}
	}
	candidates := detectClientsBy(home, dirs, overrides, cli.Discover, installedCLIIdentity)
	ctx, cancel := context.WithTimeout(r.Context(), 18*time.Second)
	defer cancel()
	clients := checkInstalledClients(ctx, home, candidates)
	reply(w, http.StatusOK, map[string]any{"clients": clients, "checked_at": time.Now().UTC().Format(time.RFC3339Nano)})
}

// Unlike the compatibility inventory, a runnable candidate needs evidence
// from a recognized installation layout or a matching installed package.
func installedCLIIdentity(def clientDefinition, home, path, resolved string) bool {
	if !slices.Contains(def.commands, commandBase(path)) {
		return false
	}
	if hasInstalledNPMPackage(resolved, def.packages) || (runtime.GOOS == "windows" && windowsNPMShimMatches(resolved, def.packages)) {
		return true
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
				"codex":  {"OpenAI/Codex/codex.exe", "OpenAI/Codex/bin/*/codex.exe"},
				"cursor": {"cursor-agent/agent.exe", "cursor-agent/versions/*/agent.exe", "Programs/cursor/resources/app/bin/agent.exe", "Programs/cursor/resources/app/bin/agent.cmd", "Programs/cursor/resources/app/bin/cursor-agent.cmd"},
				"claude": {"Programs/claude/claude.exe"},
			}
			for _, pattern := range winLocal[def.id] {
				if matchesCLIPath(local, filepath.FromSlash(pattern), resolved) {
					return true
				}
			}
		}
	}

	brewName := map[string][]string{
		"codex": {"codex"}, "claude": {"claude-code"}, "gemini": {"gemini-cli"},
		"copilot": {"copilot-cli", "copilot-cli@prerelease"}, "opencode": {"opencode", "opencode-v2"},
		"qwen": {"qwen-code"}, "aider": {"aider"}, "pi": {"pi-coding-agent"},
		"amp": {"amp"}, "droid": {"droid"},
	}
	for _, name := range brewName[def.id] {
		for _, brew := range []string{"/opt/homebrew", "/usr/local"} {
			if matchesCLIPath(brew, "Cellar/"+name+"/*/bin/"+def.commands[0], resolved) ||
				matchesCLIPath(brew, "Cellar/"+name+"/*/libexec/bin/"+def.commands[0], resolved) ||
				matchesCLIPath(brew, "Caskroom/"+name+"/*/"+def.commands[0], resolved) {
				return true
			}
		}
	}

	if realHome, err := filepath.EvalSymlinks(home); err == nil {
		home = realHome
	}
	native := map[string][]string{
		"cursor":   {".local/share/cursor-agent/versions/*/agent", ".local/share/cursor-agent/versions/*/cursor-agent", ".cursor-agent/versions/*/cursor-agent"},
		"claude":   {".local/share/claude/versions/*"},
		"copilot":  {".local/share/gh/copilot/copilot"},
		"opencode": {".opencode/bin/opencode"},
		"qwen":     {".local/lib/qwen-code/bin/qwen"},
		"aider":    {".local/pipx/venvs/aider-chat/bin/aider", ".local/share/pipx/venvs/aider-chat/bin/aider", ".local/share/uv/tools/aider-chat/bin/aider"},
		"kimi":     {".local/share/kimi-code/versions/*/kimi", ".local/share/kimi-code/bin/kimi", ".kimi-code/bin/kimi", ".local/share/uv/tools/kimi-cli/bin/kimi"},
		"amp":      {".amp/bin/amp"},
		"droid":    {".factory/bin/droid", ".factory/versions/*/droid"},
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

func windowsNPMShimMatches(executable string, names []string) bool {
	if !strings.EqualFold(filepath.Ext(executable), ".cmd") {
		return false
	}
	info, err := os.Stat(executable)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 || info.Size() > 4096 {
		return false
	}
	f, err := os.Open(executable)
	if err != nil {
		return false
	}
	raw, err := io.ReadAll(io.LimitReader(f, 4097))
	f.Close()
	if err != nil || len(raw) == 0 || len(raw) > 4096 {
		return false
	}
	lower := strings.ToLower(string(raw))
	if !strings.Contains(lower, "%dp0%") && !strings.Contains(lower, "%~dp0") {
		return false
	}
	dir := filepath.Dir(executable)
	for _, name := range names {
		if name == "droid" || name == "kimi-cli" {
			continue
		}
		winRef := strings.ToLower(`node_modules\` + filepath.FromSlash(name) + `\`)
		posixRef := strings.ToLower("node_modules/" + name + "/")
		if !strings.Contains(lower, winRef) && !strings.Contains(lower, posixRef) {
			continue
		}
		pkgJSON := filepath.Join(dir, "node_modules", filepath.FromSlash(name), "package.json")
		if packageJSONMatchesName(pkgJSON, name) {
			return true
		}
	}
	return false
}

func packageJSONMatchesName(metadata, want string) bool {
	stat, err := os.Stat(metadata)
	if err != nil || !stat.Mode().IsRegular() || stat.Size() > 65536 {
		return false
	}
	f, err := os.Open(metadata)
	if err != nil {
		return false
	}
	defer f.Close()
	var p struct {
		Name string `json:"name"`
	}
	return json.NewDecoder(io.LimitReader(f, 65536)).Decode(&p) == nil && p.Name == want
}

func checkInstalledClients(ctx context.Context, home string, candidates []installedClient) []clientHealth {
	definitions := make(map[string]clientDefinition, len(mainstreamClients))
	for _, def := range mainstreamClients {
		definitions[def.id] = def
	}
	results := make([]clientHealth, 0, len(candidates))
	for _, candidate := range candidates {
		if candidate.Installed && candidate.State == "installed" {
			results = append(results, clientHealth{installedClient: candidate})
		}
	}
	var checks sync.WaitGroup
	for i := range results {
		checks.Add(1)
		go func(result *clientHealth) {
			defer checks.Done()
			def := definitions[result.ID]
			versionCheck, known := clientVersionChecks[result.ID]
			path, err := filepath.EvalSymlinks(result.Path)
			if err != nil || !filepath.IsAbs(path) || !inventoryExecutable(path) ||
				!known || !installedCLIIdentity(def, home, result.Path, path) {
				result.State = "unverified"
				return
			}
			// The last archived Python Kimi CLI release redirects entry points
			// into an installer. Leave that version unchecked.
			if result.ID == "kimi" && strings.Contains(filepath.ToSlash(path), "/tools/kimi-cli/") {
				result.State = "unverified"
				return
			}
			result.State = "check_failed"
			select {
			case versionWorkers <- struct{}{}:
				defer func() { <-versionWorkers }()
			case <-ctx.Done():
				return
			}
			output, err := runClientVersion(ctx, path, versionCheck.arg)
			if err == nil {
				result.Version = versionCheck.parse(output)
				if result.Version != "" {
					result.State = "ready"
				}
			}
		}(&results[i])
	}
	checks.Wait()
	return results
}

func (check clientVersionCheck) parse(raw string) string {
	// Only lift a tightly shaped version from a line on its own. Raw stdout
	// and stderr can contain account details, paths and arbitrary warnings.
	pattern := regexp.MustCompile(`(?im)^(?:(?:` + check.brand + `)(?: version)?[ :]+)?v?([0-9]{1,4}\.[0-9]{1,5}(?:\.[0-9]{1,8})?(?:[-+][a-z0-9.-]{1,32})?)(?:[ \t]+\((?:` + check.brand + `)\))?[ \t\r]*$`)
	match := pattern.FindStringSubmatch(strings.TrimSpace(raw))
	if len(match) == 2 {
		return match[1]
	}
	return ""
}

func commandBase(path string) string {
	base := filepath.Base(path)
	if runtime.GOOS != "windows" {
		return base
	}
	base = strings.ToLower(base)
	switch strings.ToLower(filepath.Ext(base)) {
	case ".exe", ".cmd", ".bat", ".com":
		return strings.TrimSuffix(base, strings.ToLower(filepath.Ext(base)))
	}
	return base
}

func versionRuntimePath(home, executable string) string {
	dirs := versionRuntimeDirs()
	needle := string(filepath.Separator) + "lib" + string(filepath.Separator) + "node_modules" + string(filepath.Separator)
	prefix, _, insideNode := strings.Cut(executable, needle)
	if !insideNode && runtime.GOOS == "windows" {
		prefix, _, insideNode = strings.Cut(executable, string(filepath.Separator)+"node_modules"+string(filepath.Separator))
	}
	if realHome, err := filepath.EvalSymlinks(home); err == nil {
		home = realHome
	}
	if insideNode && home != "" {
		patterns := []string{".nvm/versions/node/*", ".fnm/node-versions/*/installation", "Library/Application Support/fnm/node-versions/*/installation", ".local/share/fnm/node-versions/*/installation", ".local/share/mise/installs/node/*"}
		if runtime.GOOS == "windows" {
			patterns = append(patterns, filepath.Join("AppData", "Roaming", "nvm", "*"), filepath.Join("AppData", "Local", "fnm", "node-versions", "*", "installation"), filepath.Join("scoop", "apps", "nodejs", "*"))
		}
		for _, pattern := range patterns {
			if matchesCLIPath(home, pattern, prefix) {
				nodePath := []string{filepath.Join(prefix, "bin")}
				if runtime.GOOS == "windows" {
					nodePath = append(nodePath, prefix)
				}
				dirs = append(nodePath, dirs...)
				break
			}
		}
	}
	return strings.Join(dirs, string(os.PathListSeparator))
}

func versionRuntimeDirs() []string {
	if runtime.GOOS == "windows" {
		system := os.Getenv("SystemRoot")
		if !filepath.IsAbs(system) {
			return nil
		}
		dirs := []string{filepath.Join(system, "System32"), system}
		addExisting := func(dir string) {
			if !filepath.IsAbs(dir) {
				return
			}
			if info, err := os.Stat(dir); err == nil && info.IsDir() {
				dirs = append(dirs, dir)
			}
		}
		for _, envKey := range []string{"ProgramFiles", "ProgramFiles(x86)"} {
			if base := os.Getenv(envKey); filepath.IsAbs(base) {
				addExisting(filepath.Join(base, "nodejs"))
			}
		}
		if local := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(local) {
			addExisting(filepath.Join(local, "Programs", "nodejs"))
		}
		addExisting(os.Getenv("NVM_SYMLINK"))
		return dirs
	}
	return []string{"/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/usr/bin", "/bin"}
}

func runClientVersion(parent context.Context, executable, arg string) (string, error) {
	ctx, cancel := context.WithTimeout(parent, 5*time.Second)
	defer cancel()
	dir, err := os.MkdirTemp("", "roundtable-cli-check-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)

	cmd := exec.CommandContext(ctx, executable, arg)
	cmd.Dir = dir
	home, _ := os.UserHomeDir()
	cmd.Env = []string{
		"PATH=" + versionRuntimePath(home, executable),
		"NO_COLOR=1", "NO_OPEN_BROWSER=1", "DO_NOT_TRACK=1", "DISABLE_AUTOUPDATER=1",
		"COPILOT_AUTO_UPDATE=false", "DISABLE_TELEMETRY=1", "PI_OFFLINE=1",
		"OPENCODE_DISABLE_AUTOUPDATE=true", "AIDER_CHECK_UPDATE=false",
		"XDG_CONFIG_HOME=" + dir, "XDG_CACHE_HOME=" + dir, "XDG_STATE_HOME=" + dir, "XDG_DATA_HOME=" + dir,
	}
	if home != "" {
		cmd.Env = append(cmd.Env, "HOME="+home)
		if runtime.GOOS == "windows" {
			cmd.Env = append(cmd.Env, "USERPROFILE="+home)
		}
	}
	if runtime.GOOS == "windows" {
		if system := os.Getenv("SystemRoot"); filepath.IsAbs(system) {
			cmd.Env = append(cmd.Env, "SystemRoot="+system)
			comspec := os.Getenv("COMSPEC")
			if !filepath.IsAbs(comspec) {
				comspec = filepath.Join(system, "System32", "cmd.exe")
			}
			cmd.Env = append(cmd.Env, "COMSPEC="+comspec)
		}
		pathext := os.Getenv("PATHEXT")
		if pathext == "" {
			pathext = ".COM;.EXE;.BAT;.CMD"
		}
		cmd.Env = append(cmd.Env,
			"PATHEXT="+pathext,
			"TEMP="+dir,
			"TMP="+dir,
			"APPDATA="+dir,
			"LOCALAPPDATA="+dir,
		)
	}
	var out diagnosticBuffer
	cmd.Stdout, cmd.Stderr = &out, &out
	if err := platformproc.Run(cmd); err != nil {
		return "", err
	}
	if out.overflow {
		return "", nil
	}
	return out.String(), nil
}
