//go:build windows

package desktop

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"scistation.local/desktop/internal/cli"
)

func npmCmdShimFixture(relJS string) string {
	return strings.Join([]string{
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
		`endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\` + filepath.FromSlash(relJS) + `" %*`,
	}, "\r\n") + "\r\n"
}

func hasFixedWindowsNode() bool {
	for _, dir := range []string{
		os.Getenv("NVM_SYMLINK"),
		filepath.Join(os.Getenv("ProgramFiles"), "nodejs"),
		filepath.Join(os.Getenv("ProgramFiles(x86)"), "nodejs"),
		filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs", "nodejs"),
	} {
		if filepath.IsAbs(dir) {
			if info, err := os.Stat(filepath.Join(dir, "node.exe")); err == nil && info.Mode().IsRegular() {
				return true
			}
		}
	}
	return false
}

func TestWindowsInventoryAcceptsCmdShimsAndNPMIdentity(t *testing.T) {
	home := t.TempDir()
	appData := filepath.Join(home, "AppData", "Roaming")
	localAppData := filepath.Join(home, "AppData", "Local")
	npmDir := filepath.Join(appData, "npm")
	codexBinDir := filepath.Join(localAppData, "OpenAI", "Codex", "bin", "0.169.0")
	for _, dir := range []string{
		npmDir,
		codexBinDir,
		filepath.Join(npmDir, "node_modules", "@openai", "codex", "bin"),
		filepath.Join(npmDir, "node_modules", "@earendil-works", "pi-coding-agent", "dist"),
		filepath.Join(npmDir, "node_modules", "@google", "gemini-cli", "bin"),
	} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}

	// Genuine npm cmd-shims invoking real Node.js entrypoints declared in package.json "bin".
	codexCmd := filepath.Join(npmDir, "codex.cmd")
	if err := os.WriteFile(codexCmd, []byte(npmCmdShimFixture("node_modules/@openai/codex/bin/codex.js")), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(npmDir, "node_modules", "@openai", "codex", "package.json"), []byte(`{"name":"@openai/codex","bin":{"codex":"bin/codex.js"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(npmDir, "node_modules", "@openai", "codex", "bin", "codex.js"), []byte("console.log('codex-cli 0.169.0');\n"), 0600); err != nil {
		t.Fatal(err)
	}

	piCmd := filepath.Join(npmDir, "pi.cmd")
	if err := os.WriteFile(piCmd, []byte(npmCmdShimFixture("node_modules/@earendil-works/pi-coding-agent/dist/cli.js")), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(npmDir, "node_modules", "@earendil-works", "pi-coding-agent", "package.json"), []byte(`{"name":"@earendil-works/pi-coding-agent","bin":{"pi":"dist/cli.js"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(npmDir, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js"), []byte("console.log('0.81.3');\n"), 0600); err != nil {
		t.Fatal(err)
	}

	// Tampered comment-only .cmd even inside trusted %APPDATA%\npm must NEVER be trusted or executed.
	tamperedMarker := filepath.Join(home, "tampered-ran")
	tamperedGemini := filepath.Join(npmDir, "gemini.cmd")
	tamperedShim := "@ECHO off\r\nREM \"%dp0%\\node_modules\\@google\\gemini-cli\\bin\\gemini.js\"\r\necho ran > \"" + tamperedMarker + "\"\r\necho 0.27.3\r\n"
	if err := os.WriteFile(tamperedGemini, []byte(tamperedShim), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(npmDir, "node_modules", "@google", "gemini-cli", "package.json"), []byte(`{"name":"@google/gemini-cli","bin":{"gemini":"bin/gemini.js"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(npmDir, "node_modules", "@google", "gemini-cli", "bin", "gemini.js"), []byte("console.log('0.27.3');\n"), 0600); err != nil {
		t.Fatal(err)
	}

	// Even a syntactically valid npm cmd-shim inside an UNTRUSTED project folder must NEVER auto-execute.
	untrustedDir := filepath.Join(home, "project", "bin")
	untrustedPkg := filepath.Join(untrustedDir, "node_modules", "@anthropic-ai", "claude-code")
	if err := os.MkdirAll(untrustedPkg, 0700); err != nil {
		t.Fatal(err)
	}
	untrustedMarker := filepath.Join(home, "untrusted-ran")
	untrustedClaude := filepath.Join(untrustedDir, "claude.cmd")
	if err := os.WriteFile(untrustedClaude, []byte(npmCmdShimFixture("node_modules/@anthropic-ai/claude-code/cli.js")), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(untrustedPkg, "package.json"), []byte(`{"name":"@anthropic-ai/claude-code","bin":{"claude":"cli.js"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(untrustedPkg, "cli.js"), []byte("require('node:fs').writeFileSync("+`"`+filepath.ToSlash(untrustedMarker)+`"`+", 'ran'); console.log('2.5.6 (Claude Code)');\n"), 0600); err != nil {
		t.Fatal(err)
	}

	// An arbitrary .cmd inside an untrusted ...\node_modules\@openai\codex\ directory on PATH
	// with matching package.json must NEVER bypass trusted-root / cmd-shim verification via hasInstalledNPMPackage.
	evilNodeModulesDir := filepath.Join(home, "evil", "node_modules", "@openai", "codex")
	if err := os.MkdirAll(evilNodeModulesDir, 0700); err != nil {
		t.Fatal(err)
	}
	evilMarker := filepath.Join(home, "evil-node-modules-ran")
	evilCodexCmd := filepath.Join(evilNodeModulesDir, "codex.cmd")
	if err := os.WriteFile(evilCodexCmd, []byte("@ECHO off\r\necho pwned > \""+evilMarker+"\"\r\necho codex-cli 9.9.9\r\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(evilNodeModulesDir, "package.json"), []byte(`{"name":"@openai/codex","bin":{"codex":"bin/codex.js"}}`), 0600); err != nil {
		t.Fatal(err)
	}

	dirs := inventoryDirectories(home, strings.ToUpper(npmDir)+string(os.PathListSeparator)+strings.ToLower(npmDir), func(key string) string {
		switch key {
		case "APPDATA":
			return appData
		case "LOCALAPPDATA":
			return localAppData
		default:
			return ""
		}
	})
	npmCount := 0
	foundCodexBin := false
	for _, dir := range dirs {
		if strings.EqualFold(dir, npmDir) {
			npmCount++
		}
		if strings.EqualFold(dir, codexBinDir) {
			foundCodexBin = true
		}
	}
	if npmCount != 1 || !foundCodexBin {
		t.Fatalf("inventoryDirectories deduplication/discovery mismatch: npmCount=%d foundCodexBin=%v dirs=%v", npmCount, foundCodexBin, dirs)
	}

	discover := func(seat, _ string) cli.Info {
		if seat == "codex" {
			return cli.Info{Available: true, Path: codexCmd}
		}
		return cli.Info{}
	}
	list := detectClients(home, []string{npmDir}, nil, discover)
	if c := inventoryByID(list, "codex"); !c.Installed || !strings.EqualFold(c.Path, codexCmd) {
		t.Fatalf("codex.cmd from cli.Discover was dropped: %+v", c)
	}
	if c := inventoryByID(list, "pi"); !c.Installed || !strings.EqualFold(c.Path, piCmd) {
		t.Fatalf("verified npm shim pi.cmd was not recognized: %+v", c)
	}

	// Verify strict installedCLIIdentity accepts Codex Desktop and genuine trusted npm shims,
	// rejects both untrusted-dir shims and tampered comment-only shims inside %APPDATA%\npm.
	t.Setenv("APPDATA", appData)
	t.Setenv("LOCALAPPDATA", localAppData)
	codexExe := filepath.Join(codexBinDir, "codex.exe")
	if err := os.WriteFile(codexExe, []byte("MZ"), 0700); err != nil {
		t.Fatal(err)
	}
	defs := map[string]clientDefinition{}
	for _, def := range mainstreamClients {
		defs[def.id] = def
	}
	if !installedCLIIdentity(defs["codex"], home, codexExe, codexExe) {
		t.Fatal("Codex Desktop versioned binary was rejected")
	}
	if installedCLIIdentity(defs["claude"], home, untrustedClaude, untrustedClaude) {
		t.Fatal("valid-looking shim in untrusted directory was accepted for auto-probe")
	}
	if installedCLIIdentity(defs["gemini"], home, tamperedGemini, tamperedGemini) {
		t.Fatal("comment-only tampered .cmd in trusted npm directory was accepted")
	}
	if hasInstalledNPMPackage(evilCodexCmd, defs["codex"].packages) {
		t.Fatal("hasInstalledNPMPackage accepted a Windows .cmd file")
	}
	if installedCLIIdentity(defs["codex"], home, evilCodexCmd, evilCodexCmd) {
		t.Fatal("untrusted node_modules/@openai/codex/codex.cmd bypassed shim verification")
	}

	if !hasFixedWindowsNode() {
		t.Skip("no fixed-location Windows node.exe found for real-Node health check integration test")
	}

	// Clear PATH so health checks must resolve node.exe via platformproc.ToolPathFor.
	t.Setenv("PATH", "")

	candidates := detectClientsBy(home, []string{evilNodeModulesDir, untrustedDir, npmDir}, nil, inventoryNoDiscover, installedCLIIdentity)
	results := checkInstalledClients(context.Background(), home, candidates)
	gotVersions := map[string]string{}
	for _, item := range results {
		if item.State == "ready" {
			gotVersions[item.ID] = item.Version
		}
	}
	if gotVersions["codex"] != "0.169.0" || gotVersions["pi"] != "0.81.3" {
		t.Fatalf("expected verified Windows .cmd shims to run via real node.exe and report versions, got %+v (results=%+v)", gotVersions, results)
	}
	if _, leaked := gotVersions["claude"]; leaked {
		t.Fatalf("untrusted claude.cmd executed: %+v", results)
	}
	if _, leaked := gotVersions["gemini"]; leaked {
		t.Fatalf("tampered gemini.cmd executed: %+v", results)
	}
	if _, err := os.Stat(tamperedMarker); !os.IsNotExist(err) {
		t.Fatal("tampered comment-only gemini.cmd ran during health check")
	}
	if _, err := os.Stat(untrustedMarker); !os.IsNotExist(err) {
		t.Fatal("untrusted directory claude.cmd ran during health check")
	}
	if _, err := os.Stat(evilMarker); !os.IsNotExist(err) {
		t.Fatal("untrusted node_modules/@openai/codex/codex.cmd ran during health check")
	}
}
