package desktop

import (
	"context"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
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
	"codex":       {"--version", "codex(?:-cli)?"},
	"cursor":      {"--version", "(?:cursor agent|cursor-agent|agent)"},
	"claude":      {"--version", "claude(?: code)?"},
	"antigravity": {"--version", "(?:agy|(?:google )?antigravity(?: cli)?)"},
	"gemini":      {"--version", "gemini(?: cli)?"},
	"copilot":     {"--version", "(?:github )?copilot(?: cli)?"},
	"opencode":    {"--version", "opencode"},
	"qwen":        {"--version", "qwen(?: code)?"},
	"aider":       {"--version", "aider(?:-chat)?"},
	"kimi":        {"--version", "kimi(?: code(?: cli)?)?"},
	"pi":          {"--version", "pi(?: coding agent)?"},
	"amp":         {"version", "amp(?: cli)?"},
	"droid":       {"--version", "droid(?: cli)?"},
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
