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

func TestWindowsInventoryAcceptsCmdShimsAndNPMIdentity(t *testing.T) {
	home := t.TempDir()
	appData := filepath.Join(home, "AppData", "Roaming")
	localAppData := filepath.Join(home, "AppData", "Local")
	npmDir := filepath.Join(appData, "npm")
	codexBinDir := filepath.Join(localAppData, "OpenAI", "Codex", "bin", "0.169.0")
	for _, dir := range []string{
		npmDir,
		codexBinDir,
		filepath.Join(npmDir, "node_modules", "@openai", "codex"),
		filepath.Join(npmDir, "node_modules", "@earendil-works", "pi-coding-agent"),
	} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}

	codexCmd := filepath.Join(npmDir, "codex.cmd")
	codexShim := "@ECHO off\r\nREM \"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\"\r\necho codex-cli 0.169.0\r\n"
	if err := os.WriteFile(codexCmd, []byte(codexShim), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(npmDir, "node_modules", "@openai", "codex", "package.json"), []byte(`{"name":"@openai/codex"}`), 0600); err != nil {
		t.Fatal(err)
	}

	piCmd := filepath.Join(npmDir, "pi.cmd")
	piShim := "@ECHO off\r\nREM \"%dp0%\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\cli.js\"\r\necho 0.81.3\r\n"
	if err := os.WriteFile(piCmd, []byte(piShim), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(npmDir, "node_modules", "@earendil-works", "pi-coding-agent", "package.json"), []byte(`{"name":"@earendil-works/pi-coding-agent"}`), 0600); err != nil {
		t.Fatal(err)
	}

	// Untrusted loose .cmd next to a project package.json must be rejected.
	untrustedDir := filepath.Join(home, "project", "bin")
	if err := os.MkdirAll(untrustedDir, 0700); err != nil {
		t.Fatal(err)
	}
	untrustedClaude := filepath.Join(untrustedDir, "claude.cmd")
	if err := os.WriteFile(untrustedClaude, []byte("@echo off\r\necho 9.9.9\r\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "project", "package.json"), []byte(`{"name":"@anthropic-ai/claude-code"}`), 0600); err != nil {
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

	// Verify strict installedCLIIdentity accepts the npm shim and Codex Desktop,
	// rejects the untrusted loose claude.cmd, and runs version checks cleanly.
	t.Setenv("LOCALAPPDATA", localAppData)
	codexExe := filepath.Join(codexBinDir, "codex.exe")
	if err := os.WriteFile(codexExe, []byte("MZ"), 0700); err != nil {
		t.Fatal(err)
	}
	var codexDef, claudeDef clientDefinition
	for _, def := range mainstreamClients {
		if def.id == "codex" {
			codexDef = def
		}
		if def.id == "claude" {
			claudeDef = def
		}
	}
	if !installedCLIIdentity(codexDef, home, codexExe, codexExe) {
		t.Fatal("Codex Desktop versioned binary was rejected")
	}
	if installedCLIIdentity(claudeDef, home, untrustedClaude, untrustedClaude) {
		t.Fatal("untrusted loose claude.cmd was accepted")
	}

	candidates := detectClientsBy(home, []string{untrustedDir, npmDir}, nil, inventoryNoDiscover, installedCLIIdentity)
	results := checkInstalledClients(context.Background(), home, candidates)
	gotVersions := map[string]string{}
	for _, item := range results {
		if item.State == "ready" {
			gotVersions[item.ID] = item.Version
		}
	}
	if gotVersions["codex"] != "0.169.0" || gotVersions["pi"] != "0.81.3" {
		t.Fatalf("expected verified Windows .cmd shims to report versions, got %+v (results=%+v)", gotVersions, results)
	}
	if _, leaked := gotVersions["claude"]; leaked {
		t.Fatalf("untrusted claude.cmd executed: %+v", results)
	}
}
