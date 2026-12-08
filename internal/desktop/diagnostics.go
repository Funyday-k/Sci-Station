package desktop

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// diagnosticStore belongs to one apiServer. Its zero value is ready to use.
// GET never runs commands or sends requests, including on an empty cache.
type diagnosticStore struct {
	mu   sync.Mutex
	busy bool
	last diagnosticResult
}

type diagnosticSource struct {
	State       string   `json:"state"`
	Title       string   `json:"title"`
	Detail      string   `json:"detail"`
	CheckedAt   string   `json:"checked_at,omitempty"`
	Version     string   `json:"version,omitempty"`
	Transport   string   `json:"transport,omitempty"`
	Model       string   `json:"model,omitempty"`
	LoginState  string   `json:"login_state,omitempty"`
	AuthMethod  string   `json:"auth_method,omitempty"`
	Port        int      `json:"port,omitempty"`
	ModelsCount int      `json:"models_count,omitempty"`
	Models      []string `json:"models,omitempty"`
	configKey   string
}

type diagnosticResult struct {
	CheckedAt string                      `json:"checked_at"`
	Sources   map[string]diagnosticSource `json:"sources"`
	Preview   bool                        `json:"preview"`
}

func diagnosticConfigKey(name string, p preferences, bridgePort int) string {
	if name == "magpie" {
		return strconv.Itoa(bridgePort)
	}
	cliPath := p.CLIPaths[name]
	if cliPath != "" {
		cliPath = filepath.Clean(cliPath)
	}
	b, _ := json.Marshal([2]string{cliPath, p.Models[name]})
	return string(b)
}

func (d *diagnosticStore) snapshot(p preferences, bridgePort int) diagnosticResult {
	d.mu.Lock()
	defer d.mu.Unlock()
	out := diagnosticResult{CheckedAt: d.last.CheckedAt, Preview: d.last.Preview, Sources: map[string]diagnosticSource{}}
	for _, name := range []string{"magpie", "codex", "cursor"} {
		if name == "magpie" && bridgePort == 0 {
			out.Sources[name] = disabledMagpieDiagnostic()
			continue
		}
		if s, ok := d.last.Sources[name]; ok {
			if s.configKey != "" && s.configKey != diagnosticConfigKey(name, p, bridgePort) {
				s = diagnosticSource{State: "unchecked", Title: "设置已变化，尚未重检", Detail: "上次检测针对不同端口、模型或程序路径；请刷新检测。", CheckedAt: s.CheckedAt}
			}
			out.Sources[name] = s
		} else {
			out.Sources[name] = diagnosticSource{State: "unchecked", Title: "尚未检测", Detail: "只显示已主动检测的结果；刷新后检查连接与登录，不发送模型请求。"}
		}
	}
	return out
}

type diagnosticRequest struct {
	Target   string            `json:"target"`
	Models   map[string]string `json:"models"`
	CLIPaths map[string]string `json:"cli_paths"`
}

func diagnosticRequestAllowed(w http.ResponseWriter, r *http.Request) bool {
	host, port, err := net.SplitHostPort(r.Host)
	number, _ := strconv.Atoi(port)
	if err != nil || (host != "127.0.0.1" && host != "localhost") || number < 1 || number > 65535 {
		reject(w, 403, "请通过本机圆桌地址检测")
		return false
	}
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		reject(w, 405, "仅支持读取或刷新检测")
		return false
	}
	if r.Method == http.MethodPost {
		if !trustedLocalRequest(r) ||
			strings.ToLower(strings.TrimSpace(strings.Split(r.Header.Get("Content-Type"), ";")[0])) != "application/json" {
			reject(w, 403, "请从本机圆桌刷新检测")
			return false
		}
	}
	return true
}

func (a *apiServer) diagnostics(w http.ResponseWriter, r *http.Request) {
	if !diagnosticRequestAllowed(w, r) {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	bridgePort := a.prefs.externalMagpiePort()
	if r.Method == http.MethodGet {
		reply(w, 200, a.diag.snapshot(a.prefs.get(), bridgePort))
		return
	}
	var request *diagnosticRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&request); err != nil || request == nil {
		reject(w, 400, "检测参数须为单个有效 JSON 对象")
		return
	}
	var extra any
	if dec.Decode(&extra) != io.EOF {
		reject(w, 400, "检测参数须为单个 JSON 对象")
		return
	}
	if request.Target == "" {
		request.Target = "all"
	}
	if request.Target != "all" && request.Target != "magpie" && request.Target != "codex" && request.Target != "cursor" {
		reject(w, 400, "未知检测目标")
		return
	}
	encoded, _ := json.Marshal(a.prefs.get())
	var p preferences
	_ = json.Unmarshal(encoded, &p) // Detach immutable preference maps before preview patches.
	preview := request.Models != nil || request.CLIPaths != nil
	if p.Models == nil {
		p.Models = map[string]string{}
	}
	if p.CLIPaths == nil {
		p.CLIPaths = map[string]string{}
	}
	for seat, model := range request.Models {
		p.Models[seat] = model
	}
	for seat, path := range request.CLIPaths {
		p.CLIPaths[seat] = path
	}
	if err := validatePrefs(p, false); err != nil {
		reject(w, 400, "检测设置的模型标识无效")
		return
	}
	for seat, path := range p.CLIPaths {
		if path == "" {
			continue
		}
		if !validateOfficialCLIPath(seat, path) {
			reject(w, 400, "检测 CLI 路径须为官方程序名的绝对路径")
			return
		}
		p.CLIPaths[seat] = filepath.Clean(path)
	}
	a.diag.mu.Lock()
	if a.diag.busy {
		a.diag.mu.Unlock()
		reject(w, 409, "已有连接检测正在运行")
		return
	}
	a.diag.busy = true
	a.diag.mu.Unlock()
	defer func() { a.diag.mu.Lock(); a.diag.busy = false; a.diag.mu.Unlock() }()
	ctx, cancel := context.WithTimeout(r.Context(), 18*time.Second)
	defer cancel()
	result := a.diag.snapshot(p, bridgePort)
	result.Preview = preview
	result.CheckedAt = time.Now().UTC().Format(time.RFC3339Nano)
	selected := map[string]diagnosticSource{}
	if request.Target == "all" || request.Target == "magpie" {
		selected["magpie"] = disabledMagpieDiagnostic()
		if bridgePort != 0 {
			selected["magpie"] = diagnoseMagpie(ctx, bridgePort)
		}
	}
	var wg sync.WaitGroup
	var codex, cursor diagnosticSource
	if request.Target == "all" || request.Target == "codex" {
		wg.Add(1)
		go func() { defer wg.Done(); codex = diagnoseCLI(ctx, "codex", p) }()
	}
	if request.Target == "all" || request.Target == "cursor" {
		wg.Add(1)
		go func() { defer wg.Done(); cursor = diagnoseCLI(ctx, "cursor", p) }()
	}
	wg.Wait()
	if request.Target == "all" || request.Target == "codex" {
		selected["codex"] = codex
	}
	if request.Target == "all" || request.Target == "cursor" {
		selected["cursor"] = cursor
	}
	if r.Context().Err() != nil {
		reject(w, 408, "检测已取消；保留上次结果")
		return
	}
	for name, source := range selected {
		source.CheckedAt = result.CheckedAt
		source.configKey = diagnosticConfigKey(name, p, bridgePort)
		result.Sources[name] = source
	}
	a.diag.mu.Lock()
	a.diag.last = result
	a.diag.mu.Unlock()
	reply(w, 200, result)
}
