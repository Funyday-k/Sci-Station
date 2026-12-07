package desktop

import (
	"net/http"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"scistation.local/desktop/internal/cli"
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

type cliActionCommand struct {
	program string
	args    []string
	label   string
}

// These are fixed package-manager commands. Request data can select only an
// inventory ID and action; it can never supply a command or shell fragment.
var cliUpdateCommands = map[string]cliActionCommand{
	"claude":   {"npm", []string{"install", "-g", "@anthropic-ai/claude-code"}, "npm install -g @anthropic-ai/claude-code"},
	"codex":    {"npm", []string{"install", "-g", "@openai/codex"}, "npm install -g @openai/codex"},
	"cursor":   {"brew", []string{"upgrade", "--cask", "cursor"}, "brew upgrade --cask cursor"},
	"pi":       {"npm", []string{"install", "-g", "@earendil-works/pi-coding-agent"}, "npm install -g @earendil-works/pi-coding-agent"},
	"gemini":   {"npm", []string{"install", "-g", "@google/gemini-cli"}, "npm install -g @google/gemini-cli"},
	"copilot":  {"npm", []string{"install", "-g", "@github/copilot"}, "npm install -g @github/copilot"},
	"opencode": {"npm", []string{"install", "-g", "opencode-ai"}, "npm install -g opencode-ai"},
	"aider":    {"python3", []string{"-m", "pip", "install", "--upgrade", "aider-chat"}, "python3 -m pip install --upgrade aider-chat"},
	"amp":      {"npm", []string{"install", "-g", "@sourcegraph/amp"}, "npm install -g @sourcegraph/amp"},
	"kimi":     {"npm", []string{"install", "-g", "@moonshot-ai/kimi-code"}, "npm install -g @moonshot-ai/kimi-code"},
	"qwen":     {"npm", []string{"install", "-g", "@qwen-code/qwen-code"}, "npm install -g @qwen-code/qwen-code"},
	"droid":    {"npm", []string{"install", "-g", "@factory-ai/cli"}, "npm install -g @factory-ai/cli"},
}

var cliActionRunner = func(program string, args ...string) error {
	return exec.Command(program, args...).Start()
}
var cliActionOS = runtime.GOOS
var cliActionCanLaunch = cliActionGUIBuild

func (a *apiServer) cliAction(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		reject(w, http.StatusMethodNotAllowed, "仅支持 POST")
		return
	}
	if !trustedLocalRequest(r) {
		reject(w, http.StatusForbidden, "请从本机圆桌发起操作")
		return
	}
	if strings.ToLower(strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0])) != "application/json" {
		reject(w, http.StatusBadRequest, "请求必须使用 JSON")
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
	client := a.detectActionClient(input.ID)
	if client == nil || !client.Installed || !filepath.IsAbs(client.Path) {
		reply(w, http.StatusNotFound, cliActionResponse{OK: false, Message: "未找到经过验证的 CLI 安装路径"})
		return
	}
	if cliActionOS != "darwin" || !cliActionCanLaunch {
		reply(w, http.StatusOK, cliActionResponse{OK: false, Message: "此操作目前仅支持 macOS", Client: client})
		return
	}
	command := ""
	var args []string
	if input.Action == "open_terminal" {
		command = "cd " + shellQuote(filepath.Dir(client.Path)) + " && " + shellQuote(client.Path)
		args = []string{"-e", "tell application \"Terminal\" to do script " + strconv.Quote(command), "-e", "tell application \"Terminal\" to activate"}
	} else {
		update, exists := cliUpdateCommands[input.ID]
		if !exists {
			reply(w, http.StatusOK, cliActionResponse{OK: false, Message: "没有此 CLI 的安全更新命令", Client: client})
			return
		}
		command = update.label
		shellLine := "cd " + shellQuote(filepath.Dir(client.Path)) + " && " + shellCommand(update.program, update.args)
		args = []string{"-e", "tell application \"Terminal\" to do script " + strconv.Quote(shellLine), "-e", "tell application \"Terminal\" to activate"}
	}
	if err := cliActionRunner("/usr/bin/osascript", args...); err != nil {
		reply(w, http.StatusInternalServerError, cliActionResponse{OK: false, Message: "无法启动 Terminal: " + err.Error(), Command: command, Client: client})
		return
	}
	message := "已在 Terminal 中打开 " + client.Name
	if input.Action == "update" {
		message = "已在 Terminal 中启动更新命令；完成后请重新检查版本"
	}
	reply(w, http.StatusOK, cliActionResponse{OK: true, Message: message, Command: command, Client: client})
}

func (a *apiServer) detectActionClient(id string) *installedClient {
	home, dirs, overrides := a.clientInventorySources()
	for _, extra := range []string{".kimi-code/bin", ".local/lib/qwen-code/bin", ".local/share/gh/copilot", ".local/share/pipx/venvs/aider-chat/bin"} {
		if home != "" {
			dirs = append(dirs, filepath.Join(home, extra))
		}
	}
	for _, client := range detectClientsBy(home, dirs, overrides, cli.Discover, installedCLIIdentity) {
		if client.ID == id {
			return &client
		}
	}
	return nil
}

func shellQuote(value string) string { return "'" + strings.ReplaceAll(value, "'", "'\\''") + "'" }

func shellCommand(program string, args []string) string {
	parts := make([]string, 0, len(args)+1)
	parts = append(parts, shellQuote(program))
	for _, arg := range args {
		parts = append(parts, shellQuote(arg))
	}
	return strings.Join(parts, " ")
}
