package desktop

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"scistation.local/desktop/internal/cli"
	"scistation.local/desktop/internal/credentials"
	"scistation.local/desktop/internal/magpieconfig"
	"scistation.local/desktop/internal/platformproc"
)

var diagnosticVersion = regexp.MustCompile(`(?m)^(?:(?:codex(?:-cli)?|Cursor Agent|cursor-agent|agent)[ :vV]*)?([0-9]+\.[0-9]+(?:\.[0-9]+)?(?:[-+][A-Za-z0-9.-]+)?)\s*$`)

func cleanDiagnosticVersion(raw string) string {
	if len(raw) > 1024 {
		return ""
	}
	match := diagnosticVersion.FindStringSubmatch(strings.TrimSpace(raw))
	if len(match) != 2 || len(match[1]) > 80 {
		return ""
	}
	return match[1]
}

func diagnosticHTTP(ctx context.Context, port int, path string, out any) error {
	client := http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true, DialContext: (&net.Dialer{Timeout: 2 * time.Second}).DialContext}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("http://127.0.0.1:%d%s", port, path), nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+magpieconfig.LoopbackIdentity)
	req.Header.Set("User-Agent", "SciStation/2")
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return errors.New("unexpected gateway status")
	}
	dec := json.NewDecoder(io.LimitReader(res.Body, (2<<20)+1))
	if err = dec.Decode(out); err != nil {
		return err
	}
	var extra any
	if dec.Decode(&extra) != io.EOF {
		return errors.New("invalid gateway JSON")
	}
	return nil
}

func disabledMagpieDiagnostic() diagnosticSource {
	return diagnosticSource{State: "disabled", Title: "独立 Magpie 未启用", Detail: externalMagpieDisabled}
}

func diagnoseMagpie(ctx context.Context, port int) diagnosticSource {
	s := diagnosticSource{State: "error", Title: "网关无法连接", Detail: "未能读取本机 Magpie 身份；请确认已启动且端口正确。未发送模型请求。", Port: port}
	var hello struct {
		Name    string `json:"name"`
		Version string `json:"version"`
	}
	if err := diagnosticHTTP(ctx, port, "/api/hello", &hello); err != nil {
		if ctx.Err() != nil {
			s.State, s.Title, s.Detail = "warning", "检测未完成", "检测已取消或超时，无法核实网关。"
		}
		return s
	}
	if hello.Name != "magpie" {
		s.Title, s.Detail = "端口服务不符", "该端口没有返回 Magpie 身份，未继续读取模型目录。"
		return s
	}
	s.Version = cleanDiagnosticVersion(hello.Version)
	var catalog struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := diagnosticHTTP(ctx, port, "/v1/models", &catalog); err != nil {
		s.Title, s.Detail = "模型目录无法核实", "已确认 Magpie 身份，但未取得有效模型目录。"
		return s
	}
	if catalog.Data == nil {
		s.State, s.Title, s.Detail = "warning", "网关已连接，目录待核实", "已确认 Magpie 身份，但模型目录未返回有效列表。没有发送模型请求。"
		return s
	}
	if len(catalog.Data) > 10000 {
		s.Title, s.Detail = "模型目录无效", "网关目录过大，无法核实目录。"
		return s
	}
	seen := map[string]bool{}
	invalidEntries := false
	for _, entry := range catalog.Data {
		if strings.TrimSpace(entry.ID) == "" || credentials.ContainsSecret(entry.ID) || len(entry.ID) > 500 || strings.ContainsFunc(entry.ID, func(r rune) bool { return r < 32 || r == 127 }) {
			invalidEntries = true
			continue
		}
		if seen[entry.ID] {
			continue
		}
		seen[entry.ID] = true
		s.Models = append(s.Models, entry.ID)
	}
	s.ModelsCount = len(s.Models)
	s.State, s.Title, s.Detail = "ready", "网关与目录已检查", "已确认本机 Magpie 身份并读取模型目录。没有发送模型请求，未验证推理、额度或工具兼容性。"
	switch {
	case s.ModelsCount == 0:
		s.State, s.Title, s.Detail = "warning", "网关已连接，目录为空", "已确认 Magpie 身份。目录没有有效的模型标识，没有发送模型请求。"
	case s.Version == "":
		s.State, s.Title = "warning", "目录已检查，版本未知"
		s.Detail += " 未能核实 Magpie 版本。"
	}
	if invalidEntries {
		s.State = "warning"
		s.Detail += " 目录中的无效条目已忽略。"
	}
	return s
}

func diagnoseCLI(ctx context.Context, seat string, p preferences) diagnosticSource {
	name := "Codex"
	if seat == "cursor" {
		name = "Cursor"
	}
	s := diagnosticSource{State: "error", Title: name + " 未安装", Detail: "未找到可执行的官方 CLI。", Transport: "direct", Model: p.Models[seat], LoginState: "unknown"}
	info := cli.Discover(seat, p.CLIPaths[seat])
	if !info.Available {
		return s
	}
	version, versionErr := diagnosticCommand(ctx, seat, info.Path, "--version")
	if versionErr == nil {
		s.Version = cleanDiagnosticVersion(version)
	}
	args := []string{"login", "status"}
	if seat == "cursor" {
		args = []string{"status", "--format", "json"}
	}
	status, statusErr := diagnosticCommand(ctx, seat, info.Path, args...)
	if seat == "cursor" {
		var auth struct {
			Status          string `json:"status"`
			IsAuthenticated bool   `json:"isAuthenticated"`
			HasAccessToken  bool   `json:"hasAccessToken"`
			HasRefreshToken bool   `json:"hasRefreshToken"`
			Message         string `json:"message"`
		}
		if statusErr == nil && json.Unmarshal([]byte(status), &auth) == nil {
			switch auth.Status {
			case "authenticated":
				if auth.IsAuthenticated && auth.HasAccessToken && auth.HasRefreshToken {
					s.LoginState, s.AuthMethod = "logged_in", "account"
					s.State, s.Title, s.Detail = "ready", "Cursor 登录状态已检查", "官方 CLI 报告本机登录完整；没有发送模型请求，未验证所选模型、实时额度或推理。"
					if strings.Contains(strings.ToLower(auth.Message), "unable") || strings.Contains(strings.ToLower(auth.Message), "not available") {
						s.State, s.Title, s.Detail = "warning", "登录缓存存在，联网未核实", "官方 CLI 发现本机登录，但未能取得账户详情；不能确认实时连接。没有发送模型请求。"
					}
				}
			case "unauthenticated", "partially-authenticated":
				s.LoginState = "not_logged_in"
				s.State, s.Title, s.Detail = "error", "Cursor 未登录或登录不完整", "请在官方 Cursor CLI 登录；检测不会改用环境 API key，也不执行登录。"
			}
		}
	} else {
		text := strings.ToLower(status)
		switch {
		case strings.Contains(text, "not logged in"), strings.Contains(text, "not authenticated"), strings.Contains(text, "authentication required"):
			s.LoginState = "not_logged_in"
		case statusErr == nil && (strings.Contains(text, "api key configured") || strings.Contains(text, "logged in using api key")):
			s.LoginState, s.AuthMethod = "logged_in", "api_key"
		case statusErr == nil && strings.Contains(text, "logged in using chatgpt"):
			s.LoginState, s.AuthMethod = "logged_in", "chatgpt"
		case statusErr == nil && strings.Contains(text, "logged in using"):
			s.LoginState, s.AuthMethod = "logged_in", "account"
		}
		switch s.LoginState {
		case "not_logged_in":
			s.State, s.Title, s.Detail = "error", "Codex 未登录", "请在官方 Codex CLI 登录；检测不会改用环境 API key，也不执行登录。"
		case "logged_in":
			s.State, s.Title, s.Detail = "ready", "Codex 登录状态已检查", "官方 CLI 报告已登录；没有发送模型请求，未验证直连网络、所选模型或额度。"
			if s.AuthMethod == "api_key" {
				s.State, s.Title, s.Detail = "warning", "Codex 当前为 API key 登录", "官方 CLI 报告其已保存身份为 API key；这不是已核实的 ChatGPT 订阅登录。请在官方客户端自行切换，检测不会退出账户。"
			}
		}
	}
	if s.LoginState == "unknown" {
		s.State, s.Title, s.Detail = "warning", name+" 登录无法核实", "官方状态命令未给出可确认的登录结果，或检查超时／取消。未返回厂商原始输出，也没有发送模型请求。"
	}
	if versionErr != nil || s.Version == "" {
		if s.State == "ready" {
			s.State = "warning"
		}
		if s.State != "error" {
			s.Title = name + " 版本待核实"
		}
		s.Detail += " CLI 版本命令未完成或格式无法识别。"
	}
	return s
}

type diagnosticBuffer struct {
	bytes.Buffer
	overflow bool
}

func (b *diagnosticBuffer) Write(p []byte) (int, error) {
	n := len(p)
	left := (64 << 10) - b.Len()
	if left < n {
		b.overflow = true
		if left > 0 {
			_, _ = b.Buffer.Write(p[:left])
		}
	} else {
		_, _ = b.Buffer.Write(p)
	}
	return n, nil
}

func diagnosticEnvironment(seat string) []string {
	home, _ := os.UserHomeDir()
	dirs := filepath.SplitList(os.Getenv("PATH"))
	if home != "" {
		dirs = append(dirs, filepath.Join(home, ".local", "bin"))
	}
	if runtime.GOOS == "windows" {
		if system := os.Getenv("SystemRoot"); filepath.IsAbs(system) {
			dirs = append(dirs, filepath.Join(system, "System32"))
		}
	} else {
		dirs = append(dirs, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin")
	}
	env := []string{"PATH=" + strings.Join(dirs, string(os.PathListSeparator)), "NO_COLOR=1", "NO_OPEN_BROWSER=1"}

	// Status checks use the CLI's locally saved login. Inherit only runtime
	// settings and paths needed to find that login.
	keys := []string{"HOME", "CFFIXED_USER_HOME", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"}
	if runtime.GOOS == "windows" {
		keys = append(keys, "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "COMSPEC", "TEMP", "TMP", "PATHEXT", "HOMEDRIVE", "HOMEPATH")
	}
	switch seat {
	case "codex":
		keys = append(keys, "CODEX_HOME")
	case "cursor":
		keys = append(keys, "CURSOR_CONFIG_DIR")
	}
	for _, key := range keys {
		if value, ok := os.LookupEnv(key); ok {
			env = append(env, key+"="+value)
		}
	}
	return env
}

// Only --version, codex login status, and cursor status are supplied by callers.
// The user cannot supply command arguments; raw output stays in process memory.
func diagnosticCommand(parent context.Context, seat, executable string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(parent, 5*time.Second)
	defer cancel()
	if err := ctx.Err(); err != nil {
		return "", err
	}
	dir, err := os.MkdirTemp("", "roundtable-diagnostic-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	cmd := exec.CommandContext(context.WithoutCancel(ctx), executable, args...)
	cmd.Dir = dir
	cmd.Env = diagnosticEnvironment(seat)
	var out diagnosticBuffer
	cmd.Stdout = &out
	cmd.Stderr = &out // os/exec serializes copies to the same comparable writer.
	if err = platformproc.Start(cmd); err != nil {
		return "", err
	}
	done := make(chan error, 1)
	go func() { done <- platformproc.Wait(cmd) }()
	select {
	case err = <-done:
	case <-ctx.Done():
		_ = platformproc.Stop(cmd)
		finished := false
		select {
		case <-done:
			finished = true
		case <-time.After(150 * time.Millisecond):
		}
		_ = platformproc.Cancel(cmd)
		// WaitDelay closes inherited output pipes when descendants keep them open.
		if !finished {
			select {
			case <-done:
			case <-time.After(1200 * time.Millisecond):
			}
		}
		return "", ctx.Err()
	}
	if out.overflow {
		return "", errors.New("diagnostic output exceeded limit")
	}
	return out.String(), err
}
