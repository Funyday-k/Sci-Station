package desktop

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	stdpath "path"
	"path/filepath"
	"regexp"
	"strings"
)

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
