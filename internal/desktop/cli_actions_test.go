package desktop

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
)

func cliActionFixture(t *testing.T) (*apiServer, string) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	name := "claude"
	if runtime.GOOS == "windows" {
		name = "claude.exe"
	}
	path := filepath.Join(home, ".local", "share", "claude", "versions", name)
	inventoryFixtureExecutable(t, path)
	prefs := &settingsStore{}
	prefs.prefs.CLIPaths = map[string]string{"claude": path}
	return &apiServer{prefs: prefs, desktop: true, minerCreds: newMinerCredentials(nil)}, path
}

func callCLIAction(a *apiServer, method, body, marker, proof string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "http://127.0.0.1:8765/api/cli/action", strings.NewReader(body))
	r.Host = "127.0.0.1:8765"
	if marker != "" {
		r.Header.Set(localRequestHeader, marker)
	}
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set(desktopCredentialHeader, proof)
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
		w := callCLIAction(a, tc.method, tc.body, tc.marker, a.minerCreds.proof)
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
	cliActionRunner = func(_ context.Context, p string, a ...string) error { program, args = p, a; return nil }
	t.Cleanup(func() { cliActionOS, cliActionRunner, cliActionCanLaunch = oldOS, oldRunner, oldCanLaunch })
	w := callCLIAction(a, "POST", `{"id":"claude","action":"open_terminal"}`, "1", a.minerCreds.proof)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"ok":true`) {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	if program != "/usr/bin/osascript" || len(args) != 4 || !strings.Contains(args[1], strconv.Quote("cd "+shellQuote(filepath.Dir(path))+" && "+shellQuote(path))) || args[3] != `tell application "Terminal" to activate` {
		t.Fatalf("runner received %q %#v", program, args)
	}
}

func TestCLIActionUpdateUsesStaticCommandAndReturnsClient(t *testing.T) {
	a, _ := cliActionFixture(t)
	oldOS, oldRunner, oldCanLaunch := cliActionOS, cliActionRunner, cliActionCanLaunch
	cliActionOS = "darwin"
	cliActionCanLaunch = true
	var args []string
	cliActionRunner = func(_ context.Context, program string, got ...string) error { args = got; return nil }
	t.Cleanup(func() { cliActionOS, cliActionRunner, cliActionCanLaunch = oldOS, oldRunner, oldCanLaunch })
	update := func() cliActionResponse {
		t.Helper()
		w := callCLIAction(a, "POST", `{"id":"claude","action":"update"}`, "1", a.minerCreds.proof)
		var result cliActionResponse
		if err := json.Unmarshal(w.Body.Bytes(), &result); w.Code != http.StatusOK || err != nil {
			t.Fatalf("%d %s: %v", w.Code, w.Body, err)
		}
		return result
	}
	if result := update(); result.OK || len(args) != 0 || result.Message != "没有此安装方式的安全更新命令" {
		t.Fatalf("native installation: %+v, args %v", result, args)
	}

	prefix := t.TempDir()
	pkg := "@anthropic-ai/claude-code"
	pkgDir := filepath.Join(prefix, "lib", "node_modules", filepath.FromSlash(pkg))
	entry := filepath.Join(pkgDir, filepath.Base(a.prefs.prefs.CLIPaths["claude"]))
	inventoryFixtureExecutable(t, entry)
	if err := os.WriteFile(filepath.Join(pkgDir, "package.json"), []byte(`{"name":"@anthropic-ai/claude-code"}`), 0600); err != nil {
		t.Fatal(err)
	}
	a.prefs.prefs.CLIPaths["claude"] = entry
	if result := update(); result.OK || len(args) != 0 {
		t.Fatal("package without a global launcher accepted", result)
	}
	bin := filepath.Join(prefix, "bin")
	if err := os.Mkdir(bin, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(entry, filepath.Join(bin, filepath.Base(entry))); err != nil {
		t.Fatal(err)
	}
	command := shellCommand([]string{"npm", "install", "-g", "--prefix", filepath.ToSlash(canonicalizeExistingPath(prefix)), pkg})
	if result := update(); !result.OK || result.Client.ID != "claude" || result.Command != command || len(args) != 4 || !strings.Contains(args[1], strconv.Quote(command)) {
		t.Fatalf("npm installation: %+v, args %v", result, args)
	}
}

func TestCLIActionRequiresDesktopAndWindowProof(t *testing.T) {
	a, _ := cliActionFixture(t)
	oldOS, oldRunner, oldCanLaunch := cliActionOS, cliActionRunner, cliActionCanLaunch
	cliActionOS, cliActionCanLaunch = "darwin", true
	t.Cleanup(func() { cliActionOS, cliActionRunner, cliActionCanLaunch = oldOS, oldRunner, oldCanLaunch })
	cliActionRunner = func(context.Context, string, ...string) error { return errors.New("automation denied") }
	for _, action := range []string{"open_terminal", "update"} {
		body := `{"id":"claude","action":"` + action + `"}`
		a.desktop = false
		if w := callCLIAction(a, "POST", body, "1", a.minerCreds.proof); w.Code != http.StatusForbidden {
			t.Fatalf("headless %s: %d", action, w.Code)
		}
		a.desktop = true
		if w := callCLIAction(a, "POST", body, "1", ""); w.Code != http.StatusForbidden {
			t.Fatalf("missing proof %s: %d", action, w.Code)
		}
	}
	w := callCLIAction(a, "POST", `{"id":"claude","action":"open_terminal"}`, "1", a.minerCreds.proof)
	if w.Code != http.StatusInternalServerError || !strings.Contains(w.Body.String(), "automation denied") {
		t.Fatalf("automation failure: %d %s", w.Code, w.Body)
	}
}

func TestCLIActionNonDarwinDoesNotRunCommand(t *testing.T) {
	a, _ := cliActionFixture(t)
	oldOS, oldRunner, oldCanLaunch := cliActionOS, cliActionRunner, cliActionCanLaunch
	cliActionOS = "linux"
	cliActionCanLaunch = true
	called := false
	cliActionRunner = func(context.Context, string, ...string) error { called = true; return nil }
	t.Cleanup(func() { cliActionOS, cliActionRunner, cliActionCanLaunch = oldOS, oldRunner, oldCanLaunch })
	w := callCLIAction(a, "POST", `{"id":"claude","action":"update"}`, "1", a.minerCreds.proof)
	if w.Code != http.StatusOK || called || !strings.Contains(w.Body.String(), `"ok":false`) {
		t.Fatalf("%d %t %s", w.Code, called, w.Body)
	}
}

func TestCLIActionDoesNotAcceptUnverifiedExplicitPath(t *testing.T) {
	a, native := cliActionFixture(t)
	path := filepath.Join(t.TempDir(), filepath.Base(native))
	inventoryFixtureExecutable(t, path)
	a.prefs.prefs.CLIPaths["claude"] = path
	w := callCLIAction(a, "POST", `{"id":"claude","action":"open_terminal"}`, "1", a.minerCreds.proof)
	if w.Code != http.StatusNotFound {
		t.Fatalf("got %d: %s", w.Code, w.Body)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatal(err)
	}
}
