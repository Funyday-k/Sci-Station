package desktop

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

type cliActionRequest struct {
	ID     string `json:"id"`
	Action string `json:"action"`
}

type cliActionResponse struct {
	OK      bool             `json:"ok"`
	Message string           `json:"message"`
	Command string           `json:"command,omitempty"`
	Client  *installedClient `json:"client,omitempty"`
}

// Resolve the package owner of this executable before choosing an updater.
func cliUpdater(def clientDefinition, home, path string) []string {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return nil
	}
	if prefix, name, cask := brewInstallation(def, resolved); prefix != "" {
		cmd := []string{filepath.Join(prefix, "bin", "brew"), "upgrade"}
		if cask {
			cmd = append(cmd, "--cask")
		}
		return append(cmd, name)
	}
	if def.id == "aider" {
		for _, layout := range []string{".local/pipx", ".local/share/pipx"} {
			if matchesCLIPath(canonicalizeExistingPath(home), layout+"/venvs/aider-chat/bin/aider", resolved) {
				return []string{filepath.Join(filepath.Dir(resolved), "python"), "-m", "pip", "install", "--upgrade", "aider-chat"}
			}
		}
	}
	// npm's global bin must point to this package in the same prefix.
	for _, pkg := range def.packages {
		prefix, _, global := strings.Cut(filepath.ToSlash(resolved), "/lib/node_modules/"+pkg+"/")
		if !global || !filepath.IsAbs(prefix) || strings.Contains(prefix, "/Cellar/") || strings.Contains(prefix, "/Caskroom/") {
			continue
		}
		bin, err := os.Stat(filepath.Join(prefix, "bin", filepath.Base(path)))
		if err != nil {
			continue
		}
		entry, err := os.Stat(resolved)
		if err == nil && os.SameFile(bin, entry) && hasInstalledNPMPackage(resolved, []string{pkg}) {
			return []string{"npm", "install", "-g", "--prefix", prefix, pkg}
		}
	}
	return nil
}

var cliActionRunner = func(ctx context.Context, program string, args ...string) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	output, err := exec.CommandContext(ctx, program, args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("%w: %s", err, strings.TrimSpace(string(output)))
	}
	return nil
}
var cliActionOS = runtime.GOOS
var cliActionCanLaunch = cliActionGUIBuild

func (a *apiServer) cliAction(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		reject(w, http.StatusMethodNotAllowed, "仅支持 POST")
		return
	}
	if !a.canUseDesktopCredentials(r) {
		reject(w, http.StatusForbidden, "请从 Sci-Station 桌面窗口发起 CLI 操作")
		return
	}
	var input cliActionRequest
	if !jsonBody(w, r, &input) {
		return
	}
	if input.Action != "open_terminal" && input.Action != "update" {
		reject(w, http.StatusBadRequest, "不支持的 CLI 操作")
		return
	}
	var definition *clientDefinition
	for i := range mainstreamClients {
		if mainstreamClients[i].id == input.ID {
			definition = &mainstreamClients[i]
			break
		}
	}
	if definition == nil {
		reject(w, http.StatusBadRequest, "未知的 CLI")
		return
	}
	home, clients := a.verifiedClientInventory()
	var client *installedClient
	for i := range clients {
		if clients[i].ID == input.ID && clients[i].Installed {
			client = &clients[i]
			break
		}
	}
	if client == nil {
		reply(w, http.StatusNotFound, cliActionResponse{OK: false, Message: "未找到经过验证的 CLI 安装路径"})
		return
	}
	if cliActionOS != "darwin" || !cliActionCanLaunch {
		reply(w, http.StatusOK, cliActionResponse{OK: false, Message: "此操作目前仅支持 macOS", Client: client})
		return
	}
	command := ""
	if input.Action == "open_terminal" {
		command = "cd " + shellQuote(filepath.Dir(client.Path)) + " && " + shellQuote(client.Path)
	} else {
		update := cliUpdater(*definition, home, client.Path)
		if len(update) == 0 {
			reply(w, http.StatusOK, cliActionResponse{OK: false, Message: "没有此安装方式的安全更新命令", Client: client})
			return
		}
		command = shellCommand(update)
	}
	args := []string{"-e", "tell application \"Terminal\" to do script " + strconv.Quote(command), "-e", "tell application \"Terminal\" to activate"}
	if err := cliActionRunner(r.Context(), "/usr/bin/osascript", args...); err != nil {
		reply(w, http.StatusInternalServerError, cliActionResponse{OK: false, Message: "无法启动 Terminal: " + err.Error(), Command: command, Client: client})
		return
	}
	message := "已在 Terminal 中打开 " + client.Name
	if input.Action == "update" {
		message = "已在 Terminal 中启动更新命令；完成后请重新检查版本"
	}
	reply(w, http.StatusOK, cliActionResponse{OK: true, Message: message, Command: command, Client: client})
}

func shellQuote(value string) string { return "'" + strings.ReplaceAll(value, "'", "'\\''") + "'" }

func shellCommand(args []string) string {
	parts := make([]string, 0, len(args))
	for _, arg := range args {
		parts = append(parts, shellQuote(arg))
	}
	return strings.Join(parts, " ")
}
