package connectors

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"scistation.local/desktop/internal/credentials"
	"scistation.local/desktop/internal/research"
)

func vaultSecretHint() string {
	vault := credentials.DisplayNameZh()
	if strings.HasPrefix(vault, "Windows ") {
		return "连接信息含有无效字符或疑似凭据。请使用 " + vault + "保存令牌"
	}
	return "连接信息含有无效字符或疑似凭据。请使用" + vault + "保存令牌"
}

func vaultMissingTokenHint() string {
	vault := credentials.DisplayNameZh()
	if strings.HasPrefix(vault, "Windows ") {
		return "请在 " + vault + "中设置此连接的令牌"
	}
	return "请在" + vault + "中设置此连接的令牌"
}

var (
	connectorIDPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$`)
	bearerTokenPattern = regexp.MustCompile(`^[A-Za-z0-9._~+/-]+=*$`)
	// ErrNotFound reports a missing or invalidated connector configuration.
	ErrNotFound = errors.New("科研连接不存在或设置已改变")
)

// Request represents an MCP connector management or execution payload.
type Request struct {
	ProjectID  string                 `json:"projectId"`
	Revision   int                    `json:"revision"`
	ID         string                 `json:"id"`
	Connection *research.LabConnector `json:"connection,omitempty"`
	Confirmed  bool                   `json:"confirmed,omitempty"`
	Token      string                 `json:"token,omitempty"`
	Action     string                 `json:"action,omitempty"`
	Target     string                 `json:"target,omitempty"`
	Definition string                 `json:"definition,omitempty"`
	Arguments  map[string]any         `json:"arguments,omitempty"`
	Ticket     string                 `json:"ticket,omitempty"`
}

// Digest returns the lowercase hex SHA-256 of b.
func Digest(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// JSONDigest returns the SHA-256 digest of v marshaled as JSON.
func JSONDigest(v any) string {
	b, _ := json.Marshal(v)
	return Digest(b)
}

// ValidEndpoint reports whether value is an HTTPS MCP endpoint without credentials or query strings.
func ValidEndpoint(value string) bool {
	u, err := url.Parse(value)
	return err == nil && len(value) <= 2048 && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.RawQuery == "" && u.Fragment == "" && (u.Port() == "" || u.Port() == "443")
}

// ValidBearerToken checks that token is a well-formed HTTP Bearer token within length bounds.
func ValidBearerToken(token string) bool {
	if len(token) == 0 || len(token) > 4096 {
		return false
	}
	if strings.IndexFunc(token, func(r rune) bool { return r < '!' || r > '~' }) != -1 {
		return false
	}
	return bearerTokenPattern.MatchString(token)
}

// UnsafeText reports whether text contains ASCII control or Unicode format characters.
func UnsafeText(text string) bool {
	return strings.IndexFunc(text, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) }) >= 0
}

// ValidReadToolName enforces an allowlist-safe read-only tool identifier.
// Explicit trust and a user allowlist are required even when the service
// declares a tool read-only. General command and file-mutation interfaces
// are not research tools and cannot be enabled by their read-only annotation.
func ValidReadToolName(name string) bool {
	if !connectorIDPattern.MatchString(name) {
		return false
	}
	tokens := strings.FieldsFunc(strings.ToLower(name), func(r rune) bool { return r == '-' || r == '_' || r == '.' })
	for _, token := range tokens {
		switch token {
		case "exec", "execute", "shell", "bash", "powershell", "terminal", "command", "write", "patch", "delete", "edit", "overwrite", "remove", "rename":
			return false
		}
	}
	return true
}

// Clean validates a connector configuration and pins local stdio program hashes.
func Clean(c research.LabConnector) (research.LabConnector, error) {
	c.ProgramHash, c.ScriptHash = "", ""
	if !connectorIDPattern.MatchString(c.ID) || len(c.Tools) > 64 || len(c.Arguments) > 24 {
		return c, errors.New("连接名称、工具名单或启动参数无效")
	}
	for _, tool := range c.Tools {
		if !connectorIDPattern.MatchString(tool) {
			return c, errors.New("工具名单需要逐项填写有效名称")
		}
	}
	for _, s := range append(slices.Clone(c.Arguments), c.ID, c.Endpoint, c.Program) {
		if UnsafeText(s) || len(s) > 2048 || credentials.ContainsSecret(s) {
			return c, errors.New(vaultSecretHint())
		}
	}
	switch c.Transport {
	case "https":
		if !ValidEndpoint(c.Endpoint) || c.Program != "" || len(c.Arguments) != 0 {
			return c, errors.New("远程连接需要不含查询参数及凭据的公开 HTTPS 服务地址")
		}
	case "stdio":
		if c.Endpoint != "" || c.Bearer {
			return c, errors.New("本机 stdio 连接不接受远程地址或令牌")
		}
		if _, err := InspectProgram(&c); err != nil {
			return c, err
		}
	default:
		return c, errors.New("请选择 HTTPS 或本机 stdio 连接")
	}
	return c, nil
}

// ActionSummary validates a connector execution request and builds its human-readable approval summary.
func ActionSummary(in Request, c research.LabConnector) (string, error) {
	if in.Connection != nil || in.Token != "" {
		return "", errors.New("科研操作仅接受已保存的连接")
	}
	var detail string
	switch in.Action {
	case "resources/list", "tools/list":
		if in.Target != "" || in.Definition != "" || in.Arguments != nil {
			return "", errors.New("目录查询参数无效")
		}
		detail = map[string]string{"resources/list": "列出资料", "tools/list": "列出已允许的只读工具"}[in.Action]
	case "resources/read":
		if in.Target == "" || len(in.Target) > 2048 || UnsafeText(in.Target) || in.Definition != "" || in.Arguments != nil {
			return "", errors.New("资料标识无效")
		}
		detail = "读取资料 " + in.Target
	case "tools/call":
		if !slices.Contains(c.Tools, in.Target) || !ValidReadToolName(in.Target) || len(in.Definition) != 64 || in.Arguments == nil {
			return "", errors.New("请选择已允许且声明为只读的工具，并填写 JSON 对象参数")
		}
		args, _ := json.Marshal(in.Arguments)
		if len(args) > 8192 || credentials.ContainsSecret(string(args)) {
			return "", errors.New("工具参数超限或疑似含有凭据")
		}
		detail = "调用只读工具 " + in.Target + "\n参数 " + string(args)
	default:
		return "", errors.New("科研连接只允许列出、读取资料或调用所选只读工具")
	}
	destination := c.Endpoint
	if c.Transport == "stdio" {
		args, _ := json.Marshal(c.Arguments)
		destination = c.Program + " " + string(args) + "\n程序 SHA-256 " + c.ProgramHash
	}
	return detail + "\n连接 " + c.ID + "\n" + destination, nil
}

// Execute runs an approved read-only MCP operation while rechecking grants and blocking secret leaks.
func Execute(ctx context.Context, client *http.Client, in Request, c research.LabConnector, resolveBearer func() (string, error), check func() error) (any, error) {
	if check == nil {
		check = func() error { return nil }
	}
	if err := check(); err != nil {
		return nil, err
	}
	m := rpcClient{target: c.Endpoint, client: client}
	switch c.Transport {
	case "https":
		if !ValidEndpoint(c.Endpoint) {
			return nil, errors.New("保存的远程 MCP 地址无效")
		}
		if m.client == nil {
			m.client = research.PublicResourceClient()
		}
		if c.Bearer {
			if resolveBearer == nil {
				return nil, errors.New(vaultMissingTokenHint())
			}
			value, err := resolveBearer()
			if err != nil || !ValidBearerToken(value) {
				return nil, errors.New(vaultMissingTokenHint())
			}
			m.bearer = value
		}
	case "stdio":
		stdio, err := startStdio(ctx, c)
		if err != nil {
			return nil, err
		}
		m.local = stdio
		m.target = "MCP · " + c.ID
	default:
		return nil, ErrNotFound
	}
	defer m.close()
	caps, err := m.initialize(ctx)
	if err != nil {
		return nil, err
	}
	var result any
	if strings.HasPrefix(in.Action, "resources/") {
		if caps.Resources == nil {
			return nil, errors.New("此连接未提供资料目录")
		}
		result, err = m.resources(ctx, in.Target, check)
	} else {
		if caps.Tools == nil {
			return nil, errors.New("此连接未提供工具目录")
		}
		result, err = m.readOnlyTools(ctx, c, in, check)
	}
	if err != nil {
		return nil, err
	}
	data, _ := json.Marshal(result)
	if m.bearer != "" && strings.Contains(string(data), m.bearer) || credentials.ContainsSecret(string(data)) {
		return nil, errors.New("返回内容疑似包含凭据，已停止预览")
	}
	return result, nil
}
