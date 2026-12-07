package desktop

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"os/exec"
	stdpath "path"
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
	home, candidates := a.verifiedClientInventory()
	ctx, cancel := context.WithTimeout(r.Context(), 18*time.Second)
	defer cancel()
	clients := checkInstalledClients(ctx, home, candidates)
	reply(w, http.StatusOK, map[string]any{"clients": clients, "checked_at": time.Now().UTC().Format(time.RFC3339Nano)})
}

func (a *apiServer) verifiedClientInventory() (string, []installedClient) {
	home, dirs, overrides := a.clientInventorySources()
	if home != "" {
		for _, dir := range []string{".kimi-code/bin", ".local/lib/qwen-code/bin", ".local/share/gh/copilot", ".local/share/pipx/venvs/aider-chat/bin"} {
			dirs = append(dirs, filepath.Join(home, dir))
		}
	}
	return home, detectClientsBy(home, dirs, overrides, cli.Discover, installedCLIIdentity)
}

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

	if prefix, _, _ := brewInstallation(def, resolved); prefix != "" {
		return true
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

func canonicalizeExistingPath(p string) string {
	clean := filepath.Clean(p)
	if resolved, err := filepath.EvalSymlinks(clean); err == nil {
		return filepath.Clean(resolved)
	}
	// Resolve the nearest existing ancestor so symlinked roots (e.g. /var -> /private/var
	// on macOS) canonicalize consistently even when a candidate subdirectory does not exist.
	var tail []string
	cur := clean
	for {
		parent := filepath.Dir(cur)
		if parent == cur {
			return clean
		}
		tail = append(tail, filepath.Base(cur))
		cur = parent
		if resolved, err := filepath.EvalSymlinks(cur); err == nil {
			parts := make([]string, 0, 1+len(tail))
			parts = append(parts, resolved)
			for i := len(tail) - 1; i >= 0; i-- {
				parts = append(parts, tail[i])
			}
			return filepath.Clean(filepath.Join(parts...))
		}
	}
}

var (
	modernCmdShimPattern  = regexp.MustCompile(`(?i)^@?endlocal\s*&\s*goto\s+#_undefined_#\s+2>nul\s*\|\|\s*title\s+%comspec%\s*&\s*"%_prog%"\s+"([^"]+)"\s+%\*$`)
	classicCmdShimPattern = regexp.MustCompile(`(?i)^@?(?:"%_prog%"|"%~?dp0[\\/]node\.exe"|node(?:\.exe)?)\s+"([^"]+)"\s+%\*$`)
)

// isTrustedWindowsNPMDir restricts automatic Windows .cmd health probes to
// recognized global npm/Node installation directories rather than arbitrary PATH folders.
func isTrustedWindowsNPMDir(home, dir string) bool {
	if !filepath.IsAbs(dir) {
		return false
	}
	cleanDir := canonicalizeExistingPath(dir)
	exact := []string{}
	addExact := func(p string) {
		if !filepath.IsAbs(p) {
			return
		}
		exact = append(exact, canonicalizeExistingPath(p))
	}
	if appData := os.Getenv("APPDATA"); filepath.IsAbs(appData) {
		addExact(filepath.Join(appData, "npm"))
	}
	if local := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(local) {
		addExact(filepath.Join(local, "pnpm"))
		addExact(filepath.Join(local, "Programs", "nodejs"))
	}
	if home != "" {
		home = canonicalizeExistingPath(home)
		addExact(filepath.Join(home, "AppData", "Roaming", "npm"))
		addExact(filepath.Join(home, "AppData", "Local", "pnpm"))
		addExact(filepath.Join(home, "AppData", "Local", "Programs", "nodejs"))
	}
	addExact(os.Getenv("PNPM_HOME"))
	if nvm := os.Getenv("NVM_SYMLINK"); filepath.IsAbs(nvm) {
		if info, err := os.Stat(filepath.Join(nvm, "node.exe")); err == nil && info.Mode().IsRegular() {
			addExact(nvm)
		}
	}
	for _, envKey := range []string{"ProgramFiles", "ProgramFiles(x86)"} {
		if base := os.Getenv(envKey); filepath.IsAbs(base) {
			addExact(filepath.Join(base, "nodejs"))
		}
	}
	for _, allowed := range exact {
		if strings.EqualFold(cleanDir, allowed) {
			return true
		}
	}
	if home != "" {
		for _, pattern := range []string{
			filepath.Join("AppData", "Roaming", "nvm", "*"),
			filepath.Join("AppData", "Local", "fnm", "node-versions", "*", "installation"),
			filepath.Join("scoop", "apps", "nodejs", "*"),
		} {
			if matchesCLIPath(home, pattern, cleanDir) {
				return true
			}
		}
	}
	return false
}

// parseWindowsNPMCmdShim validates that raw strictly follows the standard
// npm cmd-shim launcher grammar (ignoring batch comments rather than matching
// substrings inside them) and returns the single normalized node_modules
// entrypoint invoked by the shim.
func parseWindowsNPMCmdShim(raw []byte) (string, bool) {
	if len(raw) == 0 || len(raw) > 4096 || bytes.IndexByte(raw, 0) >= 0 {
		return "", false
	}
	var target string
	hasProg := false
	hasDp0 := false
	lines := strings.Split(string(raw), "\n")
	for _, rawLine := range lines {
		line := strings.TrimSpace(strings.TrimSuffix(rawLine, "\r"))
		if line == "" {
			continue
		}
		if strings.HasSuffix(line, "^") {
			return "", false
		}
		lower := strings.ToLower(line)
		// Batch comments never contribute executable identity.
		if strings.HasPrefix(lower, "::") || lower == "rem" || lower == "@rem" ||
			strings.HasPrefix(lower, "rem ") || strings.HasPrefix(lower, "rem\t") ||
			strings.HasPrefix(lower, "@rem ") || strings.HasPrefix(lower, "@rem\t") {
			continue
		}
		if isKnownCmdShimBoilerplate(lower) {
			if lower == "set dp0=%~dp0" {
				hasDp0 = true
			} else if strings.Contains(lower, "%dp0%") && !hasDp0 {
				return "", false
			}
			if strings.HasPrefix(lower, `set "_prog=`) {
				hasProg = true
			}
			continue
		}
		var extracted string
		if m := modernCmdShimPattern.FindStringSubmatch(line); len(m) == 2 {
			if !hasProg {
				return "", false
			}
			extracted = m[1]
		} else if m := classicCmdShimPattern.FindStringSubmatch(line); len(m) == 2 {
			if strings.Contains(lower, `"%_prog%"`) && !hasProg {
				return "", false
			}
			extracted = m[1]
		} else {
			return "", false
		}
		if strings.HasPrefix(strings.ToLower(extracted), "%dp0%") && !hasDp0 {
			return "", false
		}
		rel, ok := normalizeCmdShimTarget(extracted)
		if !ok {
			return "", false
		}
		if target != "" && !strings.EqualFold(target, rel) {
			return "", false
		}
		target = rel
	}
	if target == "" {
		return "", false
	}
	return target, true
}

func isKnownCmdShimBoilerplate(lower string) bool {
	switch lower {
	case "@echo off", "echo off", "goto start", ":find_dp0", ":start", "exit /b",
		"setlocal", "@setlocal", "endlocal", "@endlocal", "call :find_dp0", ")", ") else (",
		`if exist "%dp0%\node.exe" (`, `if exist "%~dp0\node.exe" (`,
		`@if exist "%dp0%\node.exe" (`, `@if exist "%~dp0\node.exe" (`,
		`set dp0=%~dp0`,
		`set "_prog=%dp0%\node.exe"`, `set "_prog=%~dp0\node.exe"`,
		`set "_prog=node"`, `set "_prog=node.exe"`,
		`set pathext=%pathext:;.js;=;%`, `@set pathext=%pathext:;.js;=;%`:
		return true
	}
	return false
}

func normalizeCmdShimTarget(raw string) (string, bool) {
	lower := strings.ToLower(raw)
	var rest string
	switch {
	case strings.HasPrefix(lower, `%dp0%\`), strings.HasPrefix(lower, `%dp0%/`):
		rest = raw[len(`%dp0%\`):]
	case strings.HasPrefix(lower, `%~dp0\`), strings.HasPrefix(lower, `%~dp0/`):
		rest = raw[len(`%~dp0\`):]
	default:
		return "", false
	}
	if rest == "" || strings.ContainsAny(rest, "%:\"'&|><;`\r\n\x00^!") {
		return "", false
	}
	slash := strings.ReplaceAll(rest, `\`, "/")
	for _, seg := range strings.Split(slash, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return "", false
		}
	}
	cleaned := stdpath.Clean(slash)
	if !strings.HasPrefix(strings.ToLower(cleaned), "node_modules/") {
		return "", false
	}
	switch strings.ToLower(stdpath.Ext(cleaned)) {
	case ".js", ".cjs", ".mjs":
		return cleaned, true
	default:
		return "", false
	}
}

// verifiedWindowsNPMEntrypoint verifies that executable is a strict npm cmd-shim
// whose executed target exactly matches a declared package.json "bin" JS file
// located inside node_modules/<pkg> without symlink escapes.
func verifiedWindowsNPMEntrypoint(executable, commandName string, names []string) (string, bool) {
	if !strings.EqualFold(filepath.Ext(executable), ".cmd") {
		return "", false
	}
	if commandName == "" {
		base := strings.ToLower(filepath.Base(executable))
		commandName = strings.TrimSuffix(base, ".cmd")
	}
	info, err := os.Stat(executable)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 || info.Size() > 4096 {
		return "", false
	}
	f, err := os.Open(executable)
	if err != nil {
		return "", false
	}
	raw, err := io.ReadAll(io.LimitReader(f, 4097))
	f.Close()
	if err != nil || len(raw) == 0 || len(raw) > 4096 {
		return "", false
	}
	relTarget, ok := parseWindowsNPMCmdShim(raw)
	if !ok {
		return "", false
	}
	dir := filepath.Dir(executable)
	lowerTarget := strings.ToLower(relTarget)
	for _, name := range names {
		if name == "droid" || name == "kimi-cli" {
			continue
		}
		prefix := "node_modules/" + name + "/"
		if !strings.HasPrefix(lowerTarget, strings.ToLower(prefix)) {
			continue
		}
		shimRelBin := relTarget[len(prefix):]
		pkgDir := filepath.Join(dir, "node_modules", filepath.FromSlash(name))
		canonicalPkgDir, err := filepath.EvalSymlinks(pkgDir)
		if err != nil {
			continue
		}
		declaredRelBin, ok := packageJSONBinEntry(filepath.Join(canonicalPkgDir, "package.json"), name, commandName)
		if !ok || !strings.EqualFold(shimRelBin, declaredRelBin) {
			continue
		}
		entry := filepath.Join(canonicalPkgDir, filepath.FromSlash(declaredRelBin))
		resolvedEntry, err := filepath.EvalSymlinks(entry)
		if err != nil {
			continue
		}
		entryInfo, err := os.Stat(resolvedEntry)
		if err != nil || !entryInfo.Mode().IsRegular() {
			continue
		}
		relCheck, err := filepath.Rel(canonicalPkgDir, resolvedEntry)
		if err != nil || relCheck == "." || relCheck == ".." || strings.HasPrefix(relCheck, ".."+string(filepath.Separator)) {
			continue
		}
		return resolvedEntry, true
	}
	return "", false
}

func packageJSONBinEntry(metadata, wantPkg, commandName string) (string, bool) {
	stat, err := os.Stat(metadata)
	if err != nil || !stat.Mode().IsRegular() || stat.Size() > 65536 {
		return "", false
	}
	f, err := os.Open(metadata)
	if err != nil {
		return "", false
	}
	defer f.Close()
	var p struct {
		Name string          `json:"name"`
		Bin  json.RawMessage `json:"bin"`
	}
	if json.NewDecoder(io.LimitReader(f, 65536)).Decode(&p) != nil || p.Name != wantPkg || len(p.Bin) == 0 {
		return "", false
	}
	var rawBin string
	var single string
	if json.Unmarshal(p.Bin, &single) == nil && single != "" {
		unscoped := wantPkg
		if _, after, ok := strings.Cut(wantPkg, "/"); ok {
			unscoped = after
		}
		if strings.EqualFold(commandName, unscoped) {
			rawBin = single
		}
	} else {
		var mapped map[string]string
		if json.Unmarshal(p.Bin, &mapped) == nil {
			for k, v := range mapped {
				if strings.EqualFold(k, commandName) {
					rawBin = v
					break
				}
			}
		}
	}
	if rawBin == "" {
		return "", false
	}
	cleaned := stdpath.Clean(strings.TrimPrefix(strings.ReplaceAll(rawBin, `\`, "/"), "./"))
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, "/") || strings.HasPrefix(cleaned, "../") {
		return "", false
	}
	switch strings.ToLower(stdpath.Ext(cleaned)) {
	case ".js", ".cjs", ".mjs":
		return cleaned, true
	default:
		return "", false
	}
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
		"PATH=" + platformproc.ToolPathFor(executable),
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
