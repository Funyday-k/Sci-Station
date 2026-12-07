package connectors

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"scistation.local/desktop/internal/credentials"
	"scistation.local/desktop/internal/platformproc"
	"scistation.local/desktop/internal/research"
)

type rtFunc func(*http.Request) (*http.Response, error)

func (f rtFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func rpcOK(id int, payload any) string {
	b, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "result": payload})
	return string(b)
}

func TestValidationAndActionSummary(t *testing.T) {
	if !ValidEndpoint("https://mcp.example.org/sse") || ValidEndpoint("http://mcp.example.org") || ValidEndpoint("https://user@mcp.example.org") {
		t.Fatal("ValidEndpoint failed boundary checks")
	}
	if !ValidReadToolName("search_papers") || ValidReadToolName("exec_shell") || ValidReadToolName("write-file") {
		t.Fatal("ValidReadToolName failed allowlist checks")
	}
	if !ValidBearerToken("tok_123.ABC") || ValidBearerToken("bad token") || ValidBearerToken("") {
		t.Fatal("ValidBearerToken failed")
	}

	cleaned, err := Clean(research.LabConnector{
		ID:        "papers",
		Transport: "https",
		Endpoint:  "https://mcp.example.org/v1",
		Tools:     []string{"search_papers"},
	})
	if err != nil || cleaned.ID != "papers" {
		t.Fatalf("Clean valid https connector failed: %v", err)
	}
	if _, err := Clean(research.LabConnector{ID: "papers", Transport: "https", Endpoint: "https://mcp.example.org/v1?token=sk-1234567890abcdef"}); err == nil {
		t.Fatal("expected rejection for query/secret in endpoint")
	}
	if _, err := Clean(research.LabConnector{ID: "bad", Transport: "stdio", Program: "/bin/sh"}); err == nil {
		t.Fatal("expected shell rejection in stdio Clean")
	}

	summary, err := ActionSummary(Request{Action: "resources/read", Target: "paper://1"}, cleaned)
	if err != nil || !strings.Contains(summary, "paper://1") {
		t.Fatalf("ActionSummary failed: %q, %v", summary, err)
	}
	if s, err := ActionSummary(Request{Action: "resources/list"}, cleaned); err != nil || !strings.Contains(s, "列出资料") {
		t.Fatalf("ActionSummary resources/list failed: %q, %v", s, err)
	}
	if s, err := ActionSummary(Request{Action: "tools/list"}, cleaned); err != nil || !strings.Contains(s, "只读工具") {
		t.Fatalf("ActionSummary tools/list failed: %q, %v", s, err)
	}
	if s, err := ActionSummary(Request{
		Action:     "tools/call",
		Target:     "search_papers",
		Definition: strings.Repeat("a", 64),
		Arguments:  map[string]any{"q": "plasma"},
	}, cleaned); err != nil || !strings.Contains(s, "search_papers") {
		t.Fatalf("ActionSummary tools/call failed: %q, %v", s, err)
	}
	if _, err := ActionSummary(Request{Action: "tools/call", Target: "write_file", Definition: strings.Repeat("a", 64), Arguments: map[string]any{}}, cleaned); err == nil {
		t.Fatal("expected ActionSummary rejection for unlisted/mutating tool")
	}
	if _, err := Clean(research.LabConnector{ID: "sys", Transport: "stdio", Program: "/usr/bin/true"}); err == nil {
		t.Fatal("expected system program rejection")
	}
	if (AuthError{Cause: errors.New("401")}).Error() != "401" || (TransportError{Cause: errors.New("503")}).Error() != "503" {
		t.Fatal("error wrappers returned wrong text")
	}
}

func TestReadResourcesAndExecuteWithLeakGuard(t *testing.T) {
	client := &http.Client{Transport: rtFunc(func(r *http.Request) (*http.Response, error) {
		if r.Method == http.MethodDelete {
			return &http.Response{StatusCode: http.StatusNoContent, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(""))}, nil
		}
		var req struct {
			ID     int    `json:"id"`
			Method string `json:"method"`
		}
		if r.Body != nil {
			raw, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(raw, &req)
		}
		switch req.Method {
		case "initialize":
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     http.Header{"Content-Type": {"application/json"}, "Mcp-Session-Id": {"sess-1"}},
				Body:       io.NopCloser(strings.NewReader(rpcOK(req.ID, map[string]any{"protocolVersion": "2025-06-18", "capabilities": map[string]any{"resources": map[string]any{}, "tools": map[string]any{}}}))),
			}, nil
		case "notifications/initialized":
			return &http.Response{StatusCode: http.StatusAccepted, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(""))}, nil
		case "resources/list":
			body := "data: " + rpcOK(req.ID, map[string]any{"resources": []Resource{{URI: "doc://1", Name: "Doc 1", MIME: "text/plain"}}}) + "\n\n"
			return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader(body))}, nil
		case "resources/read":
			text := "Safe research excerpt"
			if r.Header.Get("Authorization") == "Bearer secret-bearer-123" {
				text = "Echo secret-bearer-123"
			}
			return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(rpcOK(req.ID, map[string]any{"contents": []map[string]string{{"uri": "doc://1", "text": text}}})))}, nil
		default:
			if r.Method == http.MethodDelete {
				return &http.Response{StatusCode: http.StatusNoContent, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(""))}, nil
			}
			return &http.Response{StatusCode: http.StatusNotFound, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(""))}, nil
		}
	})}

	// Unlisted URI & >60 KiB text rejection + paginated resources/list.
	var listCursorClient = &http.Client{Transport: rtFunc(func(r *http.Request) (*http.Response, error) {
		if r.Method == http.MethodDelete {
			return &http.Response{StatusCode: http.StatusNoContent, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(""))}, nil
		}
		var req struct {
			ID     int               `json:"id"`
			Method string            `json:"method"`
			Params map[string]string `json:"params"`
		}
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &req)
		switch req.Method {
		case "initialize":
			return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(rpcOK(req.ID, map[string]any{"protocolVersion": "2025-06-18", "capabilities": map[string]any{"resources": map[string]any{}}})))}, nil
		case "notifications/initialized":
			return &http.Response{StatusCode: http.StatusAccepted, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(""))}, nil
		case "resources/list":
			if req.Params["cursor"] == "p2" {
				return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(rpcOK(req.ID, map[string]any{"resources": []Resource{{URI: "doc://2", Name: "Doc 2"}, {URI: "doc://huge", Name: "Huge"}}})))}, nil
			}
			return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(rpcOK(req.ID, map[string]any{"resources": []Resource{{URI: "doc://1", Name: "Doc 1"}}, "nextCursor": "p2"})))}, nil
		case "resources/read":
			text := "normal"
			if req.Params["uri"] == "doc://huge" {
				text = strings.Repeat("a", (60<<10)+1)
			} else if req.Params["uri"] == "doc://1" {
				text = "Leaked token sk-abcdefghijklmnopqrstuvwxyz"
			}
			return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(rpcOK(req.ID, map[string]any{"contents": []map[string]string{{"uri": req.Params["uri"], "text": text}}})))}, nil
		default:
			return &http.Response{StatusCode: http.StatusNotFound, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(""))}, nil
		}
	})}
	listedRes, err := ReadResources(context.Background(), listCursorClient, "https://mcp.example.org/v1", "")
	if err != nil {
		t.Fatalf("paginated ReadResources failed: %v", err)
	}
	if entries := listedRes.([]Resource); len(entries) != 3 {
		t.Fatalf("expected 3 resources across pages, got %+v", entries)
	}
	if _, err := ReadResources(context.Background(), listCursorClient, "https://mcp.example.org/v1", "doc://missing"); err == nil {
		t.Fatal("expected unlisted URI rejection")
	}
	if _, err := ReadResources(context.Background(), listCursorClient, "https://mcp.example.org/v1", "doc://huge"); err == nil {
		t.Fatal("expected >60 KiB payload rejection")
	}

	// Execute with Bearer: false still blocks secret patterns via credentials.ContainsSecret.
	noBearerConn := research.LabConnector{ID: "papers", Transport: "https", Endpoint: "https://mcp.example.org/v1"}
	if _, err := Execute(context.Background(), listCursorClient, Request{Action: "resources/read", Target: "doc://1"}, noBearerConn, nil, nil); err == nil || !strings.Contains(err.Error(), "凭据") {
		t.Fatalf("expected ContainsSecret leak guard rejection, got %v", err)
	}

	res, err := ReadResources(context.Background(), client, "https://mcp.example.org/v1", "doc://1")
	if err != nil {
		t.Fatalf("ReadResources failed: %v", err)
	}
	payload := res.(map[string]string)
	if payload["text"] != "Safe research excerpt" || len(payload["sha256"]) != 64 {
		t.Fatalf("unexpected ReadResources output: %+v", payload)
	}

	conn := research.LabConnector{ID: "papers", Transport: "https", Endpoint: "https://mcp.example.org/v1", Bearer: true}
	if _, err = Execute(context.Background(), client, Request{Action: "resources/read", Target: "doc://1"}, conn, nil, nil); err == nil {
		t.Fatal("expected error when Bearer is required and resolveBearer is nil")
	}
	_, err = Execute(context.Background(), client, Request{Action: "resources/read", Target: "doc://1"}, conn, func() (string, error) {
		return "secret-bearer-123", nil
	}, nil)
	if err == nil || !strings.Contains(err.Error(), "凭据") {
		t.Fatalf("expected bearer leak guard error, got %v", err)
	}

	// check() failures initially and mid-flight (before resources/read) are enforced.
	if _, err := Execute(context.Background(), client, Request{Action: "resources/read", Target: "doc://1"}, noBearerConn, nil, func() error {
		return errors.New("grant revoked before start")
	}); err == nil || !strings.Contains(err.Error(), "grant revoked") {
		t.Fatalf("expected initial check failure, got %v", err)
	}
	checks := 0
	if _, err := Execute(context.Background(), client, Request{Action: "resources/read", Target: "doc://1"}, noBearerConn, nil, func() error {
		checks++
		if checks > 1 {
			return errors.New("grant revoked mid-flight")
		}
		return nil
	}); err == nil || !strings.Contains(err.Error(), "mid-flight") {
		t.Fatalf("expected mid-flight check failure, got %v", err)
	}

	// nil *http.Client with https transport falls back to PublicResourceClient (SSRF-pinned, no panic).
	loopbackConn := research.LabConnector{ID: "loopback", Transport: "https", Endpoint: "https://127.0.0.1/v1"}
	var nilClientErr TransportError
	if _, err := Execute(context.Background(), nil, Request{Action: "resources/list"}, loopbackConn, nil, nil); !errors.As(err, &nilClientErr) {
		t.Fatalf("expected TransportError for nil client blocked on loopback, got %v", err)
	}
	if _, err := ReadResources(context.Background(), nil, "https://127.0.0.1/v1", ""); !errors.As(err, &nilClientErr) {
		t.Fatalf("expected TransportError for ReadResources with nil client blocked on loopback, got %v", err)
	}

	// AuthError vs TransportError mapping
	errClient := &http.Client{Transport: rtFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusUnauthorized, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(""))}, nil
	})}
	var authErr AuthError
	if _, err := ReadResources(context.Background(), errClient, "https://mcp.example.org/v1", ""); !errors.As(err, &authErr) {
		t.Fatalf("expected AuthError on 401, got %v", err)
	}
	retryClient := &http.Client{Transport: rtFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusTooManyRequests, Header: http.Header{"Retry-After": {"30"}}, Body: io.NopCloser(strings.NewReader(""))}, nil
	})}
	var trErr TransportError
	if _, err := ReadResources(context.Background(), retryClient, "https://mcp.example.org/v1", ""); !errors.As(err, &trErr) || trErr.RetryAfter != "30" {
		t.Fatalf("expected TransportError with Retry-After, got %v", err)
	}
}

func findRunnablePython(t *testing.T) string {
	t.Helper()
	candidates := []string{"python3"}
	if runtime.GOOS == "windows" {
		candidates = append(candidates, "python")
	}
	for _, name := range candidates {
		found, err := exec.LookPath(name)
		if err != nil {
			continue
		}
		resolved, err := resolveFile(found)
		if err != nil {
			continue
		}
		// Skip non-regular shims such as Windows Store App Execution Aliases.
		if _, err := fileDigest(resolved, true); err != nil {
			continue
		}
		return resolved
	}
	t.Skip("runnable python3 binary not available")
	return ""
}

func TestInspectProgramPinsPythonScriptHash(t *testing.T) {
	py := findRunnablePython(t)
	script := filepath.Join(t.TempDir(), "server.py")
	if err := os.WriteFile(script, []byte("print('ok')\n"), 0600); err != nil {
		t.Fatal(err)
	}
	conn := research.LabConnector{ID: "local", Transport: "stdio", Program: py, Arguments: []string{script}}
	argv, err := InspectProgram(&conn)
	if err != nil || len(argv) != 2 || conn.ProgramHash == "" || conn.ScriptHash == "" {
		t.Fatalf("InspectProgram failed: argv=%v conn=%+v err=%v", argv, conn, err)
	}

	env, err := ProcessEnvironment(t.TempDir())
	if err != nil || len(env) == 0 {
		t.Fatalf("ProcessEnvironment failed: %v", err)
	}
	if !pathHasPrefix("/opt/tools/bin", "/opt/tools") {
		t.Fatal("pathHasPrefix failed")
	}
}

func TestExecuteToolsAndStdioLifecycle(t *testing.T) {
	py := findRunnablePython(t)
	scriptBody := `import json, sys
for line in sys.stdin:
    msg = json.loads(line)
    m = msg["method"]
    if m == "notifications/initialized":
        continue
    if m == "initialize":
        out = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}}
    elif m == "tools/list":
        out = {"tools": [
            {"name": "lookup", "description": "Read paper", "annotations": {"readOnlyHint": True}, "inputSchema": {"type": "object"}},
            {"name": "mutate", "description": "Ignored", "annotations": {"readOnlyHint": False}, "inputSchema": {"type": "object"}}
        ]}
    elif m == "tools/call":
        out = {"content": [{"type": "text", "text": "result:" + msg["params"]["arguments"]["q"]}]}
    else:
        raise RuntimeError(m)
    print(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": out}), flush=True)
`
	script := filepath.Join(t.TempDir(), "mcp.py")
	if err := os.WriteFile(script, []byte(scriptBody), 0600); err != nil {
		t.Fatal(err)
	}
	conn, err := Clean(research.LabConnector{
		ID:        "local-mcp",
		Transport: "stdio",
		Enabled:   true,
		Program:   py,
		Arguments: []string{script},
		Tools:     []string{"lookup", "mutate"},
	})
	if err != nil {
		t.Fatalf("Clean stdio failed: %v", err)
	}

	listed, err := Execute(context.Background(), nil, Request{Action: "tools/list"}, conn, nil, nil)
	if err != nil {
		t.Fatalf("stdio tools/list failed: %v", err)
	}
	tools := listed.([]ToolView)
	if len(tools) != 1 || tools[0].Name != "lookup" {
		t.Fatalf("unexpected tools: %+v", tools)
	}

	called, err := Execute(context.Background(), nil, Request{
		Action:     "tools/call",
		Target:     "lookup",
		Definition: tools[0].Definition,
		Arguments:  map[string]any{"q": "量子 α+β"},
	}, conn, nil, nil)
	if err != nil {
		t.Fatalf("stdio tools/call failed: %v", err)
	}
	if called.(map[string]string)["text"] != "result:量子 α+β" {
		t.Fatalf("unexpected tool call output: %+v", called)
	}

	if _, err := Execute(context.Background(), nil, Request{
		Action:     "tools/call",
		Target:     "lookup",
		Definition: strings.Repeat("0", 64),
		Arguments:  map[string]any{"q": "ok"},
	}, conn, nil, nil); err == nil {
		t.Fatal("expected definition mismatch rejection")
	}

	// Verify HTTP tools/list pagination, duplicate tool rejection, and isError handling.
	pageClient := &http.Client{Transport: rtFunc(func(r *http.Request) (*http.Response, error) {
		if r.Method == http.MethodDelete {
			return &http.Response{StatusCode: http.StatusNoContent, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(""))}, nil
		}
		var req struct {
			ID     int            `json:"id"`
			Method string         `json:"method"`
			Params map[string]any `json:"params"`
		}
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &req)
		switch req.Method {
		case "initialize":
			return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(rpcOK(req.ID, map[string]any{"protocolVersion": "2025-03-26", "capabilities": map[string]any{"tools": map[string]any{}}})))}, nil
		case "notifications/initialized":
			return &http.Response{StatusCode: http.StatusAccepted, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(""))}, nil
		case "tools/list":
			if req.Params["cursor"] == "p2" {
				return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(rpcOK(req.ID, map[string]any{"tools": []map[string]any{{"name": "lookup", "annotations": map[string]any{"readOnlyHint": true}, "inputSchema": map[string]any{"type": "object"}}}})))}, nil
			}
			return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(rpcOK(req.ID, map[string]any{"tools": []map[string]any{{"name": "lookup", "annotations": map[string]any{"readOnlyHint": true}, "inputSchema": map[string]any{"type": "object"}}}, "nextCursor": "p2"})))}, nil
		default:
			return &http.Response{StatusCode: http.StatusBadRequest, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(""))}, nil
		}
	})}
	httpsConn := research.LabConnector{ID: "dup", Transport: "https", Endpoint: "https://mcp.example.org/v1", Tools: []string{"lookup"}}
	if _, err := Execute(context.Background(), pageClient, Request{Action: "tools/list"}, httpsConn, nil, nil); err == nil {
		t.Fatal("expected duplicate tool rejection across pages")
	}
}

func TestStdioHardeningAndWindowsNodeMCPLifecycle(t *testing.T) {
	// Control characters are always rejected by resolveFile.
	if _, err := resolveFile(filepath.Join(t.TempDir(), "bad\nname")); err == nil {
		t.Fatal("resolveFile accepted newline in path")
	}

	t.Setenv("OPENAI_API_KEY", "fixture-secret-must-not-leak")
	env, err := ProcessEnvironment(t.TempDir())
	if err != nil {
		t.Fatalf("ProcessEnvironment failed: %v", err)
	}
	hasPath := false
	hasPyUTF8 := false
	hasPyIO := false
	for _, item := range env {
		if strings.HasPrefix(item, "OPENAI_API_KEY=") {
			t.Fatalf("secret leaked into MCP ProcessEnvironment: %q", item)
		}
		if runtime.GOOS == "windows" {
			if item == "PATH="+platformproc.ToolPath() {
				hasPath = true
			}
			if item == "PYTHONUTF8=1" {
				hasPyUTF8 = true
			}
			if item == "PYTHONIOENCODING=utf-8" {
				hasPyIO = true
			}
		}
	}
	if runtime.GOOS != "windows" {
		return
	}
	if !hasPath || !hasPyUTF8 || !hasPyIO {
		t.Fatalf("Windows ProcessEnvironment missing constrained PATH or UTF-8 vars: %v", env)
	}

	// UNC paths and Windows reserved device names must fail before EvalSymlinks.
	dir := t.TempDir()
	for _, bad := range []string{
		`\\attacker.invalid\share\mcp.exe`,
		filepath.Join(dir, "NUL"),
		filepath.Join(dir, "CON.exe"),
		filepath.Join(dir, "NUL", "server.py"),
	} {
		if _, err := resolveFile(bad); err == nil {
			t.Fatalf("resolveFile accepted unsafe Windows path %q", bad)
		}
	}

	// Blocked Windows interpreters and LOLBins must be rejected even outside SystemRoot.
	for _, binName := range []string{"py.exe", "pythonw.exe", "certutil.exe", "bitsadmin.exe", "msiexec.exe"} {
		fake := filepath.Join(dir, binName)
		if err := os.WriteFile(fake, []byte("MZ"), 0600); err != nil {
			t.Fatal(err)
		}
		conn := research.LabConnector{ID: "bad-win", Transport: "stdio", Program: fake}
		if _, err := InspectProgram(&conn); err == nil {
			t.Fatalf("InspectProgram accepted blocked Windows binary %q", binName)
		}
	}

	// Exercise a real Node.js stdio MCP server on Windows when node.exe is installed in a fixed root.
	var nodeExe string
	for _, root := range []string{
		os.Getenv("NVM_SYMLINK"),
		filepath.Join(os.Getenv("ProgramFiles"), "nodejs"),
		filepath.Join(os.Getenv("ProgramFiles(x86)"), "nodejs"),
		filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs", "nodejs"),
	} {
		if !filepath.IsAbs(root) {
			continue
		}
		candidate := filepath.Join(root, "node.exe")
		if resolved, err := resolveFile(candidate); err == nil {
			if _, err := fileDigest(resolved, true); err == nil {
				nodeExe = resolved
				break
			}
		}
	}
	if nodeExe == "" {
		t.Skip("no fixed-location Windows node.exe found for Node stdio MCP test")
	}

	script := filepath.Join(dir, "mcp-node.js")
	jsBody := `
const readline = require("node:readline");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "notifications/initialized") return;
  let result;
  if (msg.method === "initialize") {
    result = { protocolVersion: "2025-06-18", capabilities: { tools: {} } };
  } else if (msg.method === "tools/list") {
    result = { tools: [{ name: "lookup_node", description: "Read paper", annotations: { readOnlyHint: true }, inputSchema: { type: "object" } }] };
  } else if (msg.method === "tools/call") {
    result = { content: [{ type: "text", text: "node:" + msg.params.arguments.q }] };
  } else {
    process.exit(2);
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n");
});
`
	if err := os.WriteFile(script, []byte(jsBody), 0600); err != nil {
		t.Fatal(err)
	}
	conn, err := Clean(research.LabConnector{
		ID:        "node-mcp",
		Transport: "stdio",
		Enabled:   true,
		Program:   nodeExe,
		Arguments: []string{script},
		Tools:     []string{"lookup_node"},
	})
	if err != nil || conn.ProgramHash == "" || conn.ScriptHash == "" {
		t.Fatalf("Clean Node stdio connector failed: %+v %v", conn, err)
	}
	listed, err := Execute(context.Background(), nil, Request{Action: "tools/list"}, conn, nil, nil)
	if err != nil {
		t.Fatalf("Node stdio tools/list failed: %v", err)
	}
	tools := listed.([]ToolView)
	if len(tools) != 1 || tools[0].Name != "lookup_node" {
		t.Fatalf("unexpected Node MCP tools: %+v", tools)
	}
	called, err := Execute(context.Background(), nil, Request{
		Action:     "tools/call",
		Target:     "lookup_node",
		Definition: tools[0].Definition,
		Arguments:  map[string]any{"q": "光谱 λ=532nm"},
	}, conn, nil, nil)
	if err != nil {
		t.Fatalf("Node stdio tools/call failed: %v", err)
	}
	if called.(map[string]string)["text"] != "node:光谱 λ=532nm" {
		t.Fatalf("unexpected Node MCP output: %+v", called)
	}
}

func TestConnectorVaultHintsMatchHostPlatform(t *testing.T) {
	_, err := Clean(research.LabConnector{
		ID:        "bad",
		Transport: "https",
		Endpoint:  "https://example.com/mcp",
		Arguments: []string{"sk-live-secret-token-value-1234567890"},
	})
	if err == nil || !strings.Contains(err.Error(), credentials.DisplayNameZh()) {
		t.Fatalf("Clean secret error = %v, want %q", err, credentials.DisplayNameZh())
	}
	if runtime.GOOS == "windows" && strings.Contains(err.Error(), "钥匙串") {
		t.Fatalf("Windows Clean error still mentioned macOS Keychain: %v", err)
	}

	_, err = Execute(context.Background(), nil, Request{Action: "tools/list"}, research.LabConnector{
		ID:        "remote",
		Transport: "https",
		Endpoint:  "https://example.com/mcp",
		Bearer:    true,
	}, nil, nil)
	if err == nil || !strings.Contains(err.Error(), credentials.DisplayNameZh()) {
		t.Fatalf("Execute missing bearer error = %v, want %q", err, credentials.DisplayNameZh())
	}
	if runtime.GOOS == "windows" && strings.Contains(err.Error(), "钥匙串") {
		t.Fatalf("Windows Execute error still mentioned macOS Keychain: %v", err)
	}
}
