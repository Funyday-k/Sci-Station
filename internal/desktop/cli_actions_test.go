package desktop

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func cliActionFixture(t *testing.T) (*apiServer, string) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	path := filepath.Join(home, ".local", "share", "claude", "versions", "claude")
	inventoryFixtureExecutable(t, path)
	prefs := &settingsStore{}
	prefs.prefs.CLIPaths = map[string]string{"claude": path}
	return &apiServer{prefs: prefs}, path
}

func callCLIAction(a *apiServer, method, body, marker, contentType string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "http://127.0.0.1:8765/api/cli/action", strings.NewReader(body))
	r.Host = "127.0.0.1:8765"
	if marker != "" {
		r.Header.Set(localRequestHeader, marker)
	}
	if contentType != "" {
		r.Header.Set("Content-Type", contentType)
	}
	w := httptest.NewRecorder()
	a.serve(8765).ServeHTTP(w, r)
	return w
}

func TestCLIActionRejectsMethodHeaderAndInput(t *testing.T) {
	a, _ := cliActionFixture(t)
	for _, tc := range []struct {
		method, body, marker string
		status               int
	}{
		{"GET", "", "1", http.StatusMethodNotAllowed},
		{"POST", `{"id":"claude","action":"open_terminal"}`, "", http.StatusForbidden},
		{"POST", `{"id":"claude","action":"exec"}`, "1", http.StatusBadRequest},
		{"POST", `{"id":"unknown","action":"update"}`, "1", http.StatusBadRequest},
	} {
		w := callCLIAction(a, tc.method, tc.body, tc.marker, "application/json")
		if w.Code != tc.status {
			t.Fatalf("%s %s: got %d: %s", tc.method, tc.body, w.Code, w.Body)
		}
	}
}

func TestCLIActionOpenTerminalUsesVerifiedPathAndRunner(t *testing.T) {
	a, path := cliActionFixture(t)
	oldOS, oldRunner, oldCanLaunch := cliActionOS, cliActionRunner, cliActionCanLaunch
	cliActionOS = "darwin"
	cliActionCanLaunch = true
	var program string
	var args []string
	cliActionRunner = func(p string, a ...string) error { program, args = p, a; return nil }
	t.Cleanup(func() { cliActionOS, cliActionRunner, cliActionCanLaunch = oldOS, oldRunner, oldCanLaunch })
	w := callCLIAction(a, "POST", `{"id":"claude","action":"open_terminal"}`, "1", "application/json")
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"ok":true`) {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	if program != "/usr/bin/osascript" || len(args) != 4 || !strings.Contains(args[1], filepath.Dir(path)) || !strings.Contains(args[1], path) || args[3] != `tell application "Terminal" to activate` {
		t.Fatalf("runner received %q %#v", program, args)
	}
}

func TestCLIActionUpdateUsesStaticCommandAndReturnsClient(t *testing.T) {
	a, _ := cliActionFixture(t)
	oldOS, oldRunner, oldCanLaunch := cliActionOS, cliActionRunner, cliActionCanLaunch
	cliActionOS = "darwin"
	cliActionCanLaunch = true
	var args []string
	cliActionRunner = func(program string, got ...string) error { args = got; return nil }
	t.Cleanup(func() { cliActionOS, cliActionRunner, cliActionCanLaunch = oldOS, oldRunner, oldCanLaunch })
	w := callCLIAction(a, "POST", `{"id":"claude","action":"update"}`, "1", "application/json")
	var result cliActionResponse
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusOK || !result.OK || result.Client == nil || result.Client.ID != "claude" || result.Command != "npm install -g @anthropic-ai/claude-code" {
		t.Fatalf("%d %#v", w.Code, result)
	}
	if len(args) != 4 || !strings.Contains(args[1], shellCommand(cliUpdateCommands["claude"].program, cliUpdateCommands["claude"].args)) || args[3] != `tell application "Terminal" to activate` {
		t.Fatalf("runner args %#v", args)
	}
}

func TestCLIActionNonDarwinDoesNotRunCommand(t *testing.T) {
	a, _ := cliActionFixture(t)
	oldOS, oldRunner, oldCanLaunch := cliActionOS, cliActionRunner, cliActionCanLaunch
	cliActionOS = "linux"
	cliActionCanLaunch = true
	called := false
	cliActionRunner = func(string, ...string) error { called = true; return nil }
	t.Cleanup(func() { cliActionOS, cliActionRunner, cliActionCanLaunch = oldOS, oldRunner, oldCanLaunch })
	w := callCLIAction(a, "POST", `{"id":"claude","action":"update"}`, "1", "application/json")
	if w.Code != http.StatusOK || called || !strings.Contains(w.Body.String(), `"ok":false`) {
		t.Fatalf("%d %t %s", w.Code, called, w.Body)
	}
}

func TestCLIActionDoesNotAcceptUnverifiedExplicitPath(t *testing.T) {
	a, _ := cliActionFixture(t)
	path := filepath.Join(t.TempDir(), "claude")
	inventoryFixtureExecutable(t, path)
	a.prefs.prefs.CLIPaths["claude"] = path
	w := callCLIAction(a, "POST", `{"id":"claude","action":"open_terminal"}`, "1", "application/json")
	if w.Code != http.StatusNotFound {
		t.Fatalf("got %d: %s", w.Code, w.Body)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatal(err)
	}
}
