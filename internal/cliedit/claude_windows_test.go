//go:build windows

package cliedit

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWindowsCaseSensitiveNTFSPathAuthorization(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	csDir := filepath.Join(base, "cs-root")
	if err := os.MkdirAll(csDir, 0700); err != nil {
		t.Fatal(err)
	}
	systemRoot := os.Getenv("SystemRoot")
	if !filepath.IsAbs(systemRoot) {
		t.Skip("SystemRoot is unavailable")
	}
	fsutil := filepath.Join(systemRoot, "System32", "fsutil.exe")
	if out, err := exec.Command(fsutil, "file", "setCaseSensitiveInfo", csDir, "enable").CombinedOutput(); err != nil {
		t.Skipf("NTFS per-directory case sensitivity could not be enabled on this host: %v (%s)", err, strings.TrimSpace(string(out)))
	}

	// Verify distinct case-variant directories are never treated as equivalent.
	dirA := filepath.Join(csDir, "Project")
	dirB := filepath.Join(csDir, "project")
	if err := os.MkdirAll(dirA, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dirB, 0700); err != nil {
		t.Fatal(err)
	}
	if sameDirectoryPath(dirB, dirA) {
		t.Fatal("distinct case-variant directories in a case-sensitive NTFS folder were treated as identical")
	}
	if !sameDirectoryPath(dirA, dirA) {
		t.Fatal("exact directory spelling was rejected")
	}

	// Enable case sensitivity on the notes subdirectory inside dirA and create
	// two distinct files differing only in letter case.
	notes := filepath.Join(dirA, "notes")
	if err := os.MkdirAll(notes, 0700); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command(fsutil, "file", "setCaseSensitiveInfo", notes, "enable").CombinedOutput(); err != nil {
		t.Skipf("could not enable case sensitivity on subdirectory: %v (%s)", err, strings.TrimSpace(string(out)))
	}
	authorized := filepath.Join(notes, "paper.md")
	unselected := filepath.Join(notes, "Paper.md")
	if err := os.WriteFile(authorized, []byte("authorized\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(unselected, []byte("unselected-secret\n"), 0600); err != nil {
		t.Fatal(err)
	}
	// Sanity-check that NTFS actually created two separate files.
	if b1, _ := os.ReadFile(authorized); string(b1) != "authorized\n" {
		t.Skip("filesystem did not preserve distinct case-variant files")
	}

	scope := Scope{Directory: dirA, Paths: []string{"notes/paper.md"}}

	// Claude: exact spelling succeeds; distinct case-variant file is rejected.
	exactRaw, _ := json.Marshal(map[string]string{"file_path": authorized})
	if rel, canonical, _, err := selectedClaudeFile(scope, exactRaw); err != nil || rel != "notes/paper.md" || canonical != authorized {
		t.Fatalf("Claude rejected exact authorized file: rel=%q canonical=%q err=%v", rel, canonical, err)
	}
	unselectedRaw, _ := json.Marshal(map[string]string{"file_path": unselected})
	if _, _, _, err := selectedClaudeFile(scope, unselectedRaw); err == nil {
		t.Fatal("Claude authorized a distinct case-variant file in a case-sensitive NTFS directory")
	}
	missingVariantRaw, _ := json.Marshal(map[string]string{"file_path": filepath.Join(notes, "PAPER.md")})
	if _, _, _, err := selectedClaudeFile(scope, missingVariantRaw); err == nil {
		t.Fatal("Claude authorized a nonexistent case-variant file in a case-sensitive NTFS directory")
	}

	// Codex: exact spelling succeeds; distinct or nonexistent case variants are rejected.
	makeChange := func(p string) codexChange {
		c := codexChange{Path: p, Diff: "-a\n+b\n"}
		c.Kind.Type = "update"
		return c
	}
	if got, err := changesForReview(scope, []codexChange{makeChange("notes/paper.md")}); err != nil || len(got) != 1 || got[0].Path != "notes/paper.md" {
		t.Fatalf("Codex rejected exact authorized file: %+v %v", got, err)
	}
	for _, bad := range []string{"notes/Paper.md", `notes\Paper.md`, unselected, "notes/PAPER.md", filepath.Join(notes, "PAPER.md")} {
		if _, err := changesForReview(scope, []codexChange{makeChange(bad)}); err == nil {
			t.Fatalf("Codex authorized %q in a case-sensitive NTFS directory", bad)
		}
	}
}

func TestWindowsPathAuthorizationRejectsJunctions(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	realDir := filepath.Join(base, "RealProject")
	notes := filepath.Join(realDir, "notes")
	if err := os.MkdirAll(notes, 0700); err != nil {
		t.Fatal(err)
	}
	paper := filepath.Join(notes, "paper.md")
	if err := os.WriteFile(paper, []byte("hello\n"), 0600); err != nil {
		t.Fatal(err)
	}
	junction := filepath.Join(base, "LinkedProject")
	if out, err := exec.Command("cmd.exe", "/d", "/c", "mklink", "/J", junction, realDir).CombinedOutput(); err != nil {
		t.Fatalf("create fixture junction: %s: %v", out, err)
	}
	if sameDirectoryPath(junction, realDir) {
		t.Fatal("sameDirectoryPath accepted an NTFS junction")
	}
	scope := Scope{Directory: realDir, Paths: []string{"notes/paper.md"}}
	raw, _ := json.Marshal(map[string]string{"file_path": filepath.Join(junction, "notes", "paper.md")})
	if _, _, _, err := selectedClaudeFile(scope, raw); err == nil {
		t.Fatal("selectedClaudeFile accepted a file behind an NTFS junction")
	}
	c := codexChange{Path: filepath.Join(junction, "notes", "paper.md"), Diff: "-a\n+b\n"}
	c.Kind.Type = "update"
	if _, err := changesForReview(scope, []codexChange{c}); err == nil {
		t.Fatal("changesForReview accepted a file behind an NTFS junction")
	}
}

func TestWindowsSupervisedClaudeNPMShimInvokesRealNode(t *testing.T) {
	// Require a real installed Node.js binary in one of the fixed Windows roots
	// resolved by platformproc.ToolPathFor (without inheriting PATH).
	hasFixedNode := false
	for _, dir := range []string{
		os.Getenv("NVM_SYMLINK"),
		filepath.Join(os.Getenv("ProgramFiles"), "nodejs"),
		filepath.Join(os.Getenv("ProgramFiles(x86)"), "nodejs"),
		filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs", "nodejs"),
	} {
		if filepath.IsAbs(dir) {
			if info, err := os.Stat(filepath.Join(dir, "node.exe")); err == nil && info.Mode().IsRegular() {
				hasFixedNode = true
				break
			}
		}
	}
	if !hasFixedNode {
		t.Skip("no fixed-location Windows node.exe found for npm shim integration test")
	}

	home := t.TempDir()
	npmDir := filepath.Join(home, "AppData", "Roaming", "npm")
	pkgDir := filepath.Join(npmDir, "node_modules", "@anthropic-ai", "claude-code")
	if err := os.MkdirAll(pkgDir, 0700); err != nil {
		t.Fatal(err)
	}
	jsPath := filepath.Join(pkgDir, "cli.js")
	jsBody := `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request" && msg.request && msg.request.subtype === "initialize") {
    process.stdout.write(JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: msg.request_id,
        response: { claude_code_version: "2.5.6", current_permission_mode: "manual" }
      }
    }) + "\n", () => process.exit(0));
  }
});
`
	if err := os.WriteFile(jsPath, []byte(jsBody), 0600); err != nil {
		t.Fatal(err)
	}
	shimPath := filepath.Join(npmDir, "claude.cmd")
	shimBody := strings.Join([]string{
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
		`endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\node_modules\@anthropic-ai\claude-code\cli.js" %*`,
	}, "\r\n") + "\r\n"
	if err := os.WriteFile(shimPath, []byte(shimBody), 0700); err != nil {
		t.Fatal(err)
	}

	// Clear PATH so the supervised launch can only succeed via platformproc.ToolPathFor.
	t.Setenv("PATH", "")

	if ok, detail := ClaudeAvailable(shimPath); !ok {
		t.Fatalf("ClaudeAvailable failed for genuine npm shim invoking node.exe: %s", detail)
	}

	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	cmd := claudeCommand(ctx, shimPath)
	cmd.Dir = t.TempDir()
	if err := withClaude(cmd, func(claudePipe) error { return nil }); err != nil {
		t.Fatalf("supervised claudeCommand failed for genuine npm shim invoking node.exe: %v", err)
	}
}

func TestWindowsCodexNPMShimInvokesRealNode(t *testing.T) {
	hasFixedNode := false
	for _, dir := range []string{
		os.Getenv("NVM_SYMLINK"),
		filepath.Join(os.Getenv("ProgramFiles"), "nodejs"),
		filepath.Join(os.Getenv("ProgramFiles(x86)"), "nodejs"),
		filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs", "nodejs"),
	} {
		if filepath.IsAbs(dir) {
			if info, err := os.Stat(filepath.Join(dir, "node.exe")); err == nil && info.Mode().IsRegular() {
				hasFixedNode = true
				break
			}
		}
	}
	if !hasFixedNode {
		t.Skip("no fixed-location Windows node.exe found for Codex npm shim integration test")
	}

	home := t.TempDir()
	npmDir := filepath.Join(home, "AppData", "Roaming", "npm")
	pkgDir := filepath.Join(npmDir, "node_modules", "@openai", "codex", "bin")
	if err := os.MkdirAll(pkgDir, 0700); err != nil {
		t.Fatal(err)
	}
	jsPath := filepath.Join(pkgDir, "codex.js")
	jsBody := `
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");

if (process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY) {
  process.exit(91);
}

const args = process.argv.slice(2);
if (args[0] === "mcp" && args[1] === "list") {
  process.stdout.write("No MCP servers configured\n");
  process.exit(0);
}
if (args[0] === "app-server" && args[1] === "generate-json-schema") {
  const outIdx = args.indexOf("--out");
  const outDir = outIdx >= 0 ? args[outIdx + 1] : ".";
  fs.mkdirSync(path.join(outDir, "v2"), { recursive: true });
  fs.writeFileSync(path.join(outDir, "FileChangeRequestApprovalParams.json"), JSON.stringify({ properties: { itemId: {}, turnId: {}, threadId: {} } }));
  fs.writeFileSync(path.join(outDir, "FileChangeRequestApprovalResponse.json"), JSON.stringify({ properties: { decision: {} } }));
  fs.writeFileSync(path.join(outDir, "v2", "ItemStartedNotification.json"), JSON.stringify({ properties: { item: {}, turnId: {}, threadId: {} } }));
  process.exit(0);
}
if (args[0] === "app-server") {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      process.stdout.write(JSON.stringify({ id: msg.id, result: { userAgent: "codex-fixture/1" } }) + "\n");
    } else if (msg.method === "thread/start") {
      process.stdout.write(JSON.stringify({
        id: msg.id,
        result: {
          thread: { id: "th_1" },
          cwd: msg.params.cwd,
          approvalPolicy: "on-request",
          approvalsReviewer: "user",
          sandbox: { type: "readOnly", networkAccess: false }
        }
      }) + "\n");
    } else if (msg.method === "mcpServerStatus/list") {
      process.stdout.write(JSON.stringify({ id: msg.id, result: { data: [] } }) + "\n");
    } else if (msg.method === "turn/start") {
      process.stdout.write(JSON.stringify({ id: msg.id, result: { turn: { id: "tu_1" } } }) + "\n");
      process.stdout.write(JSON.stringify({ method: "turn/completed", params: { threadId: "th_1", turn: { id: "tu_1", status: "completed" } } }) + "\n");
      process.exit(0);
    }
  });
}
`
	if err := os.WriteFile(jsPath, []byte(jsBody), 0600); err != nil {
		t.Fatal(err)
	}
	shimPath := filepath.Join(npmDir, "codex.cmd")
	shimBody := strings.Join([]string{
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
	if err := os.WriteFile(shimPath, []byte(shimBody), 0700); err != nil {
		t.Fatal(err)
	}

	// Clear PATH and plant ambient secrets so ProbeCodex and RunCodex must
	// resolve node.exe via platformproc.ToolPathFor while dropping secrets.
	t.Setenv("PATH", "")
	t.Setenv("OPENAI_API_KEY", "fixture-secret-must-not-leak")
	t.Setenv("CODEX_API_KEY", "fixture-secret-must-not-leak")

	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	if err := ProbeCodex(ctx, shimPath); err != nil {
		t.Fatalf("ProbeCodex failed for genuine npm shim invoking node.exe: %v", err)
	}

	projectDir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projectDir, "paper.md"), []byte("hello\n"), 0600); err != nil {
		t.Fatal(err)
	}
	scope := Scope{Directory: projectDir, Paths: []string{"paper.md"}, Prompt: "check"}
	if err := RunCodex(ctx, shimPath, scope, callbackSink{}); err != nil {
		t.Fatalf("RunCodex failed for genuine npm shim invoking node.exe: %v", err)
	}
}
