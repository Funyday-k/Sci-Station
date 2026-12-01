package connectors

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"slices"
	"strings"
	"time"

	"scistation.local/desktop/internal/research"
)

// AuthError indicates an authentication or authorization failure from an MCP endpoint.
type AuthError struct{ Cause error }

func (e AuthError) Error() string { return e.Cause.Error() }

// TransportError indicates a transient HTTP or transport failure eligible for backoff.
type TransportError struct {
	Cause      error
	RetryAfter string
}

func (e TransportError) Error() string { return e.Cause.Error() }

// Resource describes an entry returned by MCP resources/list.
type Resource struct {
	URI  string `json:"uri"`
	Name string `json:"name"`
	MIME string `json:"mimeType"`
}

// ToolView describes an allowlisted read-only MCP tool returned by tools/list.
type ToolView struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Schema      json.RawMessage `json:"inputSchema"`
	Definition  string          `json:"definition"`
}

type mcpTool struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Schema      json.RawMessage `json:"inputSchema"`
	Annotations struct {
		ReadOnly    bool `json:"readOnlyHint"`
		Destructive bool `json:"destructiveHint"`
	} `json:"annotations"`
}

type rpcClient struct {
	target  string
	client  *http.Client
	version string
	session string
	bearer  string
	local   *stdioClient
}

type rpcMessage struct {
	ID      int             `json:"id"`
	Version string          `json:"jsonrpc"`
	Result  json.RawMessage `json:"result"`
	Error   *struct {
		Message string `json:"message"`
	} `json:"error"`
}

type capabilities struct {
	Resources *struct{} `json:"resources"`
	Tools     *struct{} `json:"tools"`
}

func (m *rpcClient) call(ctx context.Context, method string, id int, params any, out any) (callErr error) {
	if err := ctx.Err(); err != nil {
		return err
	}
	// Repeated remote discovery must not probe a failing service on every model
	// step. Authentication and cancelled requests do not enter the retry timer.
	defer func() {
		if callErr == nil || m.local != nil || ctx.Err() != nil {
			return
		}
		var auth AuthError
		var already TransportError
		if errors.As(callErr, &auth) || errors.As(callErr, &already) {
			return
		}
		switch method {
		case "initialize", "notifications/initialized", "resources/list", "tools/list":
			callErr = TransportError{Cause: callErr}
		}
	}()
	msg := map[string]any{"jsonrpc": "2.0", "method": method}
	if id > 0 {
		msg["id"] = id
	}
	if params != nil {
		msg["params"] = params
	}
	body, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	if m.local != nil {
		return m.local.call(body, id, out)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.target, bytes.NewReader(body))
	if err != nil {
		return err
	}
	if m.bearer != "" {
		req.Header.Set("Authorization", "Bearer "+m.bearer)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if m.version != "" {
		req.Header.Set("MCP-Protocol-Version", m.version)
	}
	if m.session != "" {
		req.Header.Set("Mcp-Session-Id", m.session)
	}
	res, err := m.client.Do(req)
	if err != nil {
		return TransportError{Cause: errors.New("无法连接公共 MCP 服务")}
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode > 299 {
		err := fmt.Errorf("MCP 服务返回 HTTP %d", res.StatusCode)
		if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
			return AuthError{err}
		}
		if res.StatusCode == http.StatusTooManyRequests || res.StatusCode >= http.StatusInternalServerError {
			return TransportError{Cause: err, RetryAfter: res.Header.Get("Retry-After")}
		}
		return err
	}
	if method == "initialize" {
		sid := res.Header.Get("Mcp-Session-Id")
		if len(sid) > 1024 {
			return errors.New("MCP 会话标识无效")
		}
		m.session = sid
	}
	if id == 0 {
		return nil
	}
	const limit = 1 << 20
	r := io.LimitReader(res.Body, limit+1)
	validate := func(data []byte) (bool, error) { return decodeRPC(data, id, out) }
	mt, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if mt == "text/event-stream" {
		scan := bufio.NewScanner(r)
		scan.Buffer(make([]byte, 4096), limit)
		var event []string
		for scan.Scan() {
			line := scan.Text()
			if strings.HasPrefix(line, "data:") {
				event = append(event, strings.TrimSpace(line[5:]))
			} else if line == "" && len(event) > 0 {
				ok, err := validate([]byte(strings.Join(event, "\n")))
				if err != nil || ok {
					return err
				}
				event = nil
			}
		}
		return errors.New("MCP 响应超限或未完成")
	}
	data, err := io.ReadAll(r)
	if err != nil || len(data) > limit {
		return errors.New("MCP 响应过大")
	}
	ok, err := validate(data)
	if err != nil {
		return err
	}
	if !ok {
		return errors.New("MCP 响应编号不匹配")
	}
	return nil
}

func decodeRPC(data []byte, id int, out any) (bool, error) {
	var env rpcMessage
	if json.Unmarshal(data, &env) != nil {
		return false, errors.New("MCP 消息不是有效 JSON")
	}
	if env.ID != id {
		return false, nil
	}
	if env.Version != "2.0" || env.Error != nil {
		return false, errors.New("MCP 服务未完成请求")
	}
	if err := json.Unmarshal(env.Result, out); err != nil {
		return false, errors.New("MCP 返回格式无效")
	}
	return true, nil
}

func (m *rpcClient) initialize(ctx context.Context) (capabilities, error) {
	var init struct {
		Version      string       `json:"protocolVersion"`
		Capabilities capabilities `json:"capabilities"`
	}
	if err := m.call(ctx, "initialize", 1, map[string]any{
		"protocolVersion": "2025-06-18",
		"capabilities":    map[string]any{},
		"clientInfo":      map[string]string{"name": "Sci-Station", "version": "1.0"},
	}, &init); err != nil {
		return init.Capabilities, err
	}
	if init.Version != "2025-06-18" && init.Version != "2025-03-26" {
		return init.Capabilities, errors.New("不支持对端的 MCP 协议版本")
	}
	m.version = init.Version
	return init.Capabilities, m.call(ctx, "notifications/initialized", 0, nil, nil)
}

func (m *rpcClient) close() {
	if m.local != nil {
		m.local.close()
		return
	}
	if m.session == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, m.target, nil)
	if err == nil {
		req.Header.Set("Mcp-Session-Id", m.session)
		req.Header.Set("MCP-Protocol-Version", m.version)
		if m.bearer != "" {
			req.Header.Set("Authorization", "Bearer "+m.bearer)
		}
		if resp, err := m.client.Do(req); err == nil {
			resp.Body.Close()
		}
	}
}

// ReadResources queries a public HTTPS MCP endpoint's resources/list or resources/read.
func ReadResources(ctx context.Context, client *http.Client, endpoint, uri string) (any, error) {
	if client == nil {
		client = research.PublicResourceClient()
	}
	m := rpcClient{target: endpoint, client: client}
	defer m.close()
	caps, err := m.initialize(ctx)
	if err != nil {
		return nil, err
	}
	if caps.Resources == nil {
		return nil, errors.New("此服务未开放资源读取")
	}
	return m.resources(ctx, uri, func() error { return nil })
}

func (m *rpcClient) resources(ctx context.Context, uri string, check func() error) (any, error) {
	index := []Resource{}
	cursor := ""
	for page := 0; page < 4; page++ {
		var out struct {
			Resources []Resource `json:"resources"`
			Next      string     `json:"nextCursor"`
		}
		params := map[string]string{}
		if cursor != "" {
			params["cursor"] = cursor
		}
		if err := m.call(ctx, "resources/list", 2+page, params, &out); err != nil {
			return nil, err
		}
		for _, entry := range out.Resources {
			if entry.URI != "" && len(entry.URI) <= 2048 && len(entry.Name) <= 512 {
				index = append(index, entry)
				if len(index) >= 128 {
					break
				}
			}
		}
		if len(index) >= 128 || out.Next == "" || out.Next == cursor {
			break
		}
		cursor = out.Next
	}
	if uri == "" {
		return index, nil
	}
	found := false
	for _, entry := range index {
		if entry.URI == uri {
			found = true
			break
		}
	}
	if !found {
		return nil, errors.New("该资源不在当前目录")
	}
	var out struct {
		Contents []struct {
			URI  string `json:"uri"`
			Text string `json:"text"`
		} `json:"contents"`
	}
	if err := check(); err != nil {
		return nil, err
	}
	if err := m.call(ctx, "resources/read", 9, map[string]string{"uri": uri}, &out); err != nil {
		return nil, err
	}
	for _, item := range out.Contents {
		if item.URI == uri && strings.TrimSpace(item.Text) != "" {
			if len(item.Text) > 60<<10 {
				return nil, errors.New("此资源超过 60 KiB 文本预览上限")
			}
			sum := sha256.Sum256([]byte(item.Text))
			return map[string]string{"uri": uri, "server": m.target, "sha256": hex.EncodeToString(sum[:]), "text": item.Text}, nil
		}
	}
	return nil, errors.New("此资源没有可预览的文字")
}

func (m *rpcClient) readOnlyTools(ctx context.Context, c research.LabConnector, in Request, check func() error) (any, error) {
	rows := []ToolView{}
	seen := map[string]bool{}
	cursor := ""
	for page := 0; page < 4; page++ {
		var out struct {
			Tools []mcpTool `json:"tools"`
			Next  string    `json:"nextCursor"`
		}
		params := map[string]string{}
		if cursor != "" {
			params["cursor"] = cursor
		}
		if err := m.call(ctx, "tools/list", 2+page, params, &out); err != nil {
			return nil, err
		}
		for _, tool := range out.Tools {
			if seen[tool.Name] {
				return nil, errors.New("工具目录包含重复名称，请检查科研服务")
			}
			seen[tool.Name] = true
			if !ValidReadToolName(tool.Name) || !tool.Annotations.ReadOnly || tool.Annotations.Destructive || !slices.Contains(c.Tools, tool.Name) || len(tool.Schema) > 12<<10 || len(tool.Description) > 2048 {
				continue
			}
			var schema struct {
				Type string `json:"type"`
			}
			if json.Unmarshal(tool.Schema, &schema) != nil || schema.Type != "object" {
				continue
			}
			rows = append(rows, ToolView{tool.Name, tool.Description, tool.Schema, JSONDigest(tool)})
			if len(rows) >= 128 {
				break
			}
		}
		if len(rows) >= 128 || out.Next == "" || out.Next == cursor {
			break
		}
		cursor = out.Next
	}
	if in.Action == "tools/list" {
		return rows, nil
	}
	allowed := slices.ContainsFunc(rows, func(t ToolView) bool { return t.Name == in.Target && t.Definition == in.Definition })
	if !allowed {
		return nil, errors.New("该工具的只读声明、参数定义或允许名单已改变，请重新列出工具")
	}
	if err := check(); err != nil {
		return nil, err
	}
	var out struct {
		IsError bool `json:"isError"`
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
	}
	if err := m.call(ctx, "tools/call", 9, map[string]any{"name": in.Target, "arguments": in.Arguments}, &out); err != nil {
		return nil, err
	}
	if out.IsError {
		return nil, errors.New("只读工具未完成请求")
	}
	var pieces []string
	for _, item := range out.Content {
		if item.Type == "text" && item.Text != "" {
			pieces = append(pieces, item.Text)
		}
	}
	text := strings.Join(pieces, "\n")
	if len(text) > 60<<10 || strings.TrimSpace(text) == "" {
		return nil, errors.New("只读工具未返回可预览的文本，或文本超过 60 KiB")
	}
	return map[string]string{"uri": fmt.Sprintf("mcp-tool:%s/%s", c.ID, in.Target), "server": m.target, "sha256": Digest([]byte(text)), "text": text}, nil
}
