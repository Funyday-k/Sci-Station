package desktop

import (
	"context"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCLIHealthNeverRunsUnknownName(t *testing.T) {
	home := t.TempDir()
	untrustedBin := filepath.Join(home, "project", "bin")
	trustedBin := filepath.Join(home, ".local", "bin")
	marker := filepath.Join(home, "unexpected-execution")
	untrusted := filepath.Join(untrustedBin, "claude")
	inventoryFixtureExecutable(t, untrusted)
	if err := os.WriteFile(untrusted, []byte("#!/bin/sh\ntouch '"+marker+"'\n"), 0700); err != nil {
		t.Fatal(err)
	}
	// Even finding package metadata outside an installed package is insufficient.
	if err := os.WriteFile(filepath.Join(home, "project", "package.json"), []byte(`{"name":"@anthropic-ai/claude-code"}`), 0600); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(home, ".local/share/claude/versions/2.5.6")
	inventoryFixtureExecutable(t, target)
	script := "#!/bin/sh\n[ \"$#\" -eq 1 ] && [ \"$1\" = --version ] || exit 91\nprintf '%s\\n' '2.5.6 (Claude Code)' 'unexpected plaintext'\n"
	if err := os.WriteFile(target, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(trustedBin, 0700); err != nil {
		t.Fatal(err)
	}
	trusted := filepath.Join(trustedBin, "claude")
	if err := os.Symlink(target, trusted); err != nil {
		t.Fatal(err)
	}

	candidates := detectClientsBy(home, []string{untrustedBin, trustedBin}, nil, inventoryNoDiscover, installedCLIIdentity)
	if client := inventoryByID(candidates, "claude"); client.Path != trusted {
		t.Fatalf("found %q, want %q", client.Path, trusted)
	}
	results := checkInstalledClients(context.Background(), home, candidates)
	if len(results) != 1 || results[0].State != "ready" || results[0].Version != "2.5.6" {
		t.Fatalf("unexpected check result: %+v", results)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("unverified same-name executable ran")
	}
}

func TestAntigravityCLIRequiresStandaloneInstall(t *testing.T) {
	home := t.TempDir()
	other := filepath.Join(home, "project", "bin")
	inventoryFixtureExecutable(t, filepath.Join(other, "agy"))
	if c := inventoryByID(detectClients(home, []string{other}, nil, inventoryNoDiscover), "antigravity"); c.State != "unverified" || c.Installed {
		t.Fatalf("unrelated agy command was accepted: %+v", c)
	}
	bin := filepath.Join(home, ".local", "bin")
	path := filepath.Join(bin, "agy")
	inventoryFixtureExecutable(t, path)
	if err := os.WriteFile(path, []byte("#!/bin/sh\n[ \"$1\" = --version ] || exit 91\necho 'agy 1.2.3'\n"), 0700); err != nil {
		t.Fatal(err)
	}
	candidates := detectClientsBy(home, []string{other, bin}, nil, inventoryNoDiscover, installedCLIIdentity)
	results := checkInstalledClients(context.Background(), home, candidates)
	if len(results) != 1 || results[0].ID != "antigravity" || results[0].Version != "1.2.3" || results[0].Path != path || results[0].Seat {
		t.Fatalf("missing standalone CLI: %+v", results)
	}
}

func TestCLIHealthFailureAndCancellation(t *testing.T) {
	home := t.TempDir()
	dir := filepath.Join(home, ".amp/bin")
	path := filepath.Join(dir, "amp")
	inventoryFixtureExecutable(t, path)
	candidates := detectClientsBy(home, []string{dir}, nil, inventoryNoDiscover, installedCLIIdentity)
	results := checkInstalledClients(context.Background(), home, candidates)
	if len(results) != 1 || results[0].State != "check_failed" || !results[0].Installed {
		t.Fatalf("failed execution lost confirmed installation: %+v", results)
	}

	if err := os.WriteFile(path, []byte("#!/bin/sh\nsleep 30 &\nwait\n"), 0700); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	start := time.Now()
	results = checkInstalledClients(ctx, home, candidates)
	if time.Since(start) > 2*time.Second || results[0].State != "check_failed" {
		t.Fatalf("version subprocess outlived cancellation: %+v", results)
	}
}

func TestClientVersionParsesOnlyVersionLines(t *testing.T) {
	cases := []struct{ id, raw, want string }{
		{"codex", "codex-cli 0.40.10", "0.40.10"},
		{"cursor", "2026.11.22-e9042b2", "2026.11.22-e9042b2"},
		{"claude", "2.5.6 (Claude Code)", "2.5.6"},
		{"antigravity", "Antigravity CLI version 1.2.3", "1.2.3"},
		{"gemini", "0.27.3", "0.27.3"},
		{"copilot", "GitHub Copilot CLI v0.0.33.\nGitHub account redacted", ""},
		{"copilot", "GitHub Copilot CLI v0.0.33\nGitHub account redacted", "0.0.33"},
		{"opencode", "2.0.20", "2.0.20"},
		{"qwen", "0.25.2", "0.25.2"},
		{"aider", "aider 0.86.2", "0.86.2"},
		{"kimi", "Kimi Code CLI 2.5.6", "2.5.6"},
		{"pi", "0.81.3", "0.81.3"},
		{"amp", "amp 0.0.12345678-abc123\nadditional output", "0.0.12345678-abc123"},
		{"droid", "Droid CLI version 0.32.0", "0.32.0"},
		{"droid", "error: private-name@example.test v0.32.0", ""},
	}
	for _, tc := range cases {
		if got := clientVersionChecks[tc.id].parse(tc.raw); got != tc.want {
			t.Errorf("%s got %q, want %q", tc.id, got, tc.want)
		}
	}
	for _, def := range mainstreamClients {
		if check := clientVersionChecks[def.id]; check.arg == "" || check.brand == "" {
			t.Errorf("missing version check for %s", def.id)
		}
	}
	if clientVersionChecks["amp"].arg != "version" {
		t.Fatal("Amp version check should use its documented command")
	}
}

func TestCLIHealthRejectsWritesAndCrossSite(t *testing.T) {
	a := &apiServer{}
	for _, tc := range []struct {
		method, site string
		status       int
	}{{"POST", "", 405}, {"GET", "cross-site", 403}} {
		request := httptest.NewRequest(tc.method, "http://127.0.0.1:8765/api/studio/cli-health", nil)
		request.Header.Set("Sec-Fetch-Site", tc.site)
		response := httptest.NewRecorder()
		a.cliHealth(response, request)
		if response.Code != tc.status || response.Header().Get("Cache-Control") != "no-store" ||
			!strings.Contains(response.Body.String(), "\"error\"") {
			t.Fatalf("unexpected HTTP result: %d %s", response.Code, response.Body.String())
		}
	}
}

func TestWindowsNPMShimVerificationAndNegativeCases(t *testing.T) {
	home := t.TempDir()
	dir := filepath.Join(home, "AppData", "Roaming", "npm")
	pkgDir := filepath.Join(dir, "node_modules", "@openai", "codex")
	binDir := filepath.Join(pkgDir, "bin")
	if err := os.MkdirAll(binDir, 0700); err != nil {
		t.Fatal(err)
	}
	entryJS := filepath.Join(binDir, "codex.js")
	if err := os.WriteFile(entryJS, []byte("console.log('codex-cli 0.169.0');\n"), 0600); err != nil {
		t.Fatal(err)
	}
	otherJS := filepath.Join(binDir, "other.js")
	if err := os.WriteFile(otherJS, []byte("console.log('other');\n"), 0600); err != nil {
		t.Fatal(err)
	}
	pkgJSON := filepath.Join(pkgDir, "package.json")
	if err := os.WriteFile(pkgJSON, []byte(`{"name":"@openai/codex","bin":{"codex":"./bin/codex.js"}}`), 0600); err != nil {
		t.Fatal(err)
	}

	modernShim := strings.Join([]string{
		"@ECHO off",
		"GOTO start",
		":find_dp0",
		"SET dp0=%~dp0",
		"EXIT /b",
		":start",
		"SETLOCAL",
		"CALL :find_dp0",
		`IF EXIST "%dp0%\node.exe" (`,
		`  SET "_prog=%dp0%\node.exe"`,
		") ELSE (",
		`  SET "_prog=node"`,
		"  SET PATHEXT=%PATHEXT:;.JS;=;%",
		")",
		`endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\node_modules\@openai\codex\bin\codex.js" %*`,
	}, "\r\n") + "\r\n"
	validShim := filepath.Join(dir, "codex.cmd")
	if err := os.WriteFile(validShim, []byte(modernShim), 0700); err != nil {
		t.Fatal(err)
	}
	gotEntry, ok := verifiedWindowsNPMEntrypoint(validShim, "codex", []string{"@openai/codex"})
	wantEntry, err := filepath.EvalSymlinks(entryJS)
	if err != nil {
		t.Fatal(err)
	}
	if !ok || gotEntry != wantEntry {
		t.Fatalf("modern npm shim rejected: ok=%v got=%q want=%q", ok, gotEntry, wantEntry)
	}
	if _, ok := verifiedWindowsNPMEntrypoint(validShim, "codex", []string{"droid"}); ok {
		t.Fatal("excluded unscoped package name was accepted")
	}
	if _, ok := verifiedWindowsNPMEntrypoint(filepath.Join(dir, "codex.exe"), "codex", []string{"@openai/codex"}); ok {
		t.Fatal("non-.cmd file was accepted as shim")
	}

	// Classic npm cmd-shim + string "bin" form.
	if err := os.WriteFile(pkgJSON, []byte(`{"name":"@openai/codex","bin":"bin/codex.js"}`), 0600); err != nil {
		t.Fatal(err)
	}
	classicShim := strings.Join([]string{
		`@IF EXIST "%~dp0\node.exe" (`,
		`  "%~dp0\node.exe"  "%~dp0\node_modules\@openai\codex\bin\codex.js" %*`,
		") ELSE (",
		`  @SETLOCAL`,
		`  @SET PATHEXT=%PATHEXT:;.JS;=;%`,
		`  node  "%~dp0\node_modules\@openai\codex\bin\codex.js" %*`,
		")",
	}, "\r\n") + "\r\n"
	if err := os.WriteFile(validShim, []byte(classicShim), 0700); err != nil {
		t.Fatal(err)
	}
	if _, ok := verifiedWindowsNPMEntrypoint(validShim, "codex", []string{"@openai/codex"}); !ok {
		t.Fatal("classic npm shim with string bin was rejected")
	}

	// Negative shim payloads must all fail closed.
	negativeShims := map[string]string{
		"rem-comment-marker":   "@ECHO off\r\nREM \"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\"\r\necho codex-cli 0.169.0\r\n",
		"colon-comment-marker": "@ECHO off\r\n:: \"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\"\r\necho codex-cli 0.169.0\r\n",
		"extra-command":        modernShim + "echo pwned\r\n",
		"chained-command":      strings.Replace(modernShim, "%*", "%* & whoami", 1),
		"undefined-prog":       "@ECHO off\r\nSET dp0=%~dp0\r\n\"%_prog%\" \"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\" %*\r\n",
		"undefined-dp0":        "@ECHO off\r\nSET \"_prog=node\"\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & \"%_prog%\"  \"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\" %*\r\n",
		"caret-continuation":   "@ECHO off\r\nREM comment ^\r\nnode \"%~dp0\\node_modules\\@openai\\codex\\bin\\codex.js\" %*\r\n",
		"mismatched-branches": strings.Join([]string{
			`@IF EXIST "%~dp0\node.exe" (`,
			`  "%~dp0\node.exe" "%~dp0\node_modules\@openai\codex\bin\codex.js" %*`,
			") ELSE (",
			`  node "%~dp0\node_modules\@openai\codex\bin\other.js" %*`,
			")",
		}, "\r\n") + "\r\n",
		"undeclared-bin-file": strings.Replace(modernShim, `bin\codex.js`, `bin\other.js`, 1),
		"traversal-target":    strings.Replace(modernShim, `node_modules\@openai\codex\bin\codex.js`, `node_modules\@openai\codex\..\evil.js`, 1),
	}
	for name, body := range negativeShims {
		badShim := filepath.Join(dir, "codex.cmd")
		if err := os.WriteFile(badShim, []byte(body), 0700); err != nil {
			t.Fatal(err)
		}
		if _, ok := verifiedWindowsNPMEntrypoint(badShim, "codex", []string{"@openai/codex"}); ok {
			t.Fatalf("negative shim %q was accepted", name)
		}
	}

	// Restore valid shim and verify package.json "bin" validation rejects escapes and missing bin.
	if err := os.WriteFile(validShim, []byte(modernShim), 0700); err != nil {
		t.Fatal(err)
	}
	for name, meta := range map[string]string{
		"missing-bin":    `{"name":"@openai/codex"}`,
		"escaping-bin":   `{"name":"@openai/codex","bin":{"codex":"../outside.js"}}`,
		"non-js-bin":     `{"name":"@openai/codex","bin":{"codex":"bin/codex.exe"}}`,
		"wrong-pkg-name": `{"name":"@other/codex","bin":{"codex":"bin/codex.js"}}`,
	} {
		if err := os.WriteFile(pkgJSON, []byte(meta), 0600); err != nil {
			t.Fatal(err)
		}
		if _, ok := verifiedWindowsNPMEntrypoint(validShim, "codex", []string{"@openai/codex"}); ok {
			t.Fatalf("invalid package.json %q was accepted", name)
		}
	}

	// Trusted Windows npm root checks (both existing and non-existent subdirectories
	// must canonicalize symlinked temp roots such as macOS /var -> /private/var).
	nvmDir := filepath.Join(home, "AppData", "Roaming", "nvm", "v22.0.0")
	if err := os.MkdirAll(nvmDir, 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("APPDATA", filepath.Join(home, "AppData", "Roaming"))
	t.Setenv("NVM_SYMLINK", filepath.Join(home, "fake-nvm-without-node"))
	if !isTrustedWindowsNPMDir(home, dir) {
		t.Fatalf("expected trusted npm dir %q to be accepted", dir)
	}
	if !isTrustedWindowsNPMDir(home, nvmDir) {
		t.Fatal("expected existing user nvm dir to be accepted")
	}
	if !isTrustedWindowsNPMDir(home, filepath.Join(home, "AppData", "Roaming", "nvm", "v24.0.0")) {
		t.Fatal("expected non-existent user nvm dir under canonicalized home to be accepted")
	}
	if isTrustedWindowsNPMDir(home, filepath.Join(home, "project", "bin")) {
		t.Fatal("untrusted project/bin dir was accepted")
	}
	if isTrustedWindowsNPMDir(home, filepath.Join(home, "fake-nvm-without-node")) {
		t.Fatal("NVM_SYMLINK without node.exe was accepted")
	}
}
