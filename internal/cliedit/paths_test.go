package cliedit

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"scistation.local/desktop/internal/platformproc"
)

func TestCodexChangesForReviewSubdirectoryAndValidation(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	sub := filepath.Join(dir, "notes")
	if err := os.MkdirAll(sub, 0700); err != nil {
		t.Fatal(err)
	}
	paper := filepath.Join(sub, "paper.md")
	if err := os.WriteFile(paper, []byte("old\n"), 0600); err != nil {
		t.Fatal(err)
	}
	scope := Scope{Directory: dir, Paths: []string{"notes/paper.md", "root.md", "notes/new.md"}}
	makeChange := func(p string) codexChange {
		c := codexChange{Path: p, Diff: "-old\n+new\n"}
		c.Kind.Type = "update"
		return c
	}

	accepted := []string{
		"notes/paper.md",
		filepath.Join(dir, "notes", "paper.md"),
		"notes/new.md", // Exact spelling succeeds even for a not-yet-created file.
	}
	if runtime.GOOS == "windows" {
		lowerDrive := strings.ToLower(paper[:1]) + paper[1:]
		accepted = append(accepted,
			`notes\paper.md`,
			filepath.ToSlash(paper),
			filepath.ToSlash(lowerDrive),
			strings.ToUpper(paper),
		)
	}
	for _, candidate := range accepted {
		got, err := changesForReview(scope, []codexChange{makeChange(candidate)})
		want := "notes/paper.md"
		if candidate == "notes/new.md" {
			want = "notes/new.md"
		}
		if err != nil || len(got) != 1 || got[0].Path != want {
			t.Fatalf("changesForReview(%q) = %+v, %v", candidate, got, err)
		}
	}

	for _, bad := range []string{
		"",
		"notes/../root.md",
		"./root.md",
		"notes/unselected.md",
		dir + string(os.PathSeparator) + ".." + string(os.PathSeparator) + filepath.Base(dir) + string(os.PathSeparator) + "root.md",
		dir + "/../" + filepath.Base(dir) + "/root.md",
		// Nonexistent target with non-exact case must fail closed even on Windows.
		"notes/NEW.MD",
		filepath.Join(dir, "notes", "NEW.MD"),
	} {
		if _, err := changesForReview(scope, []codexChange{makeChange(bad)}); err == nil {
			t.Fatalf("changesForReview accepted invalid path %q", bad)
		}
	}

	// Ambiguous scope entries that fold to the same name must fail closed for case-variant requests.
	ambiguous := Scope{Directory: dir, Paths: []string{"notes/paper.md", "notes/PAPER.md"}}
	if _, err := changesForReview(ambiguous, []codexChange{makeChange("notes/Paper.md")}); err == nil {
		t.Fatal("changesForReview accepted ambiguous case-variant path")
	}
}

func TestClaudeProbeEnvAndDirectoryPathMatching(t *testing.T) {
	tmp := t.TempDir()
	env := claudeProbeEnv(tmp, "/usr/bin/true")
	hasKey := func(prefix string) bool {
		for _, item := range env {
			if strings.HasPrefix(item, prefix) {
				return true
			}
		}
		return false
	}
	if !hasKey("HOME="+tmp) || !hasKey("CLAUDE_CONFIG_DIR=") {
		t.Fatalf("probe env missing isolated config keys: %v", env)
	}
	if runtime.GOOS == "windows" {
		for _, prefix := range []string{"USERPROFILE=" + tmp, "APPDATA=", "LOCALAPPDATA=", "TEMP=" + tmp, "TMP=" + tmp, "PATHEXT="} {
			if !hasKey(prefix) {
				t.Fatalf("Windows probe env missing %q: %v", prefix, env)
			}
		}
	}

	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if !sameDirectoryPath(dir, dir) {
		t.Fatalf("exact directory match rejected: %q", dir)
	}
	if sameDirectoryPath("", dir) || sameDirectoryPath(dir, "") {
		t.Fatal("empty directory accepted")
	}
	if sameDirectoryPath(filepath.Join(dir, "missing-a"), filepath.Join(dir, "MISSING-A")) {
		t.Fatal("nonexistent case-variant directory accepted")
	}

	sub := filepath.Join(dir, "notes")
	if err := os.MkdirAll(sub, 0700); err != nil {
		t.Fatal(err)
	}
	doc := filepath.Join(sub, "paper.md")
	if err := os.WriteFile(doc, []byte("hello\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if id, err := directoryIdentity(dir); err != nil || id.Inode == 0 {
		t.Fatalf("directoryIdentity(%q) = %+v, %v", dir, id, err)
	}
	if id, err := fileIdentityAt(doc); err != nil || id.Inode == 0 || id.Links != 1 {
		t.Fatalf("fileIdentityAt(%q) = %+v, %v", doc, id, err)
	}

	raw, _ := json.Marshal(map[string]any{"file_path": "/other/path.md", "old_string": "a", "new_string": "b"})
	rewritten, err := canonicalizeClaudeInput(raw, doc)
	if err != nil {
		t.Fatalf("canonicalizeClaudeInput failed: %v", err)
	}
	var parsed map[string]string
	if err := json.Unmarshal(rewritten, &parsed); err != nil || parsed["file_path"] != doc || parsed["old_string"] != "a" || parsed["new_string"] != "b" {
		t.Fatalf("canonicalizeClaudeInput corrupted input: %s %v", rewritten, err)
	}

	if runtime.GOOS == "windows" {
		lowerDrive := strings.ToLower(dir[:1]) + dir[1:]
		if !sameDirectoryPath(lowerDrive, dir) || !sameDirectoryPath(filepath.ToSlash(lowerDrive), dir) {
			t.Fatalf("Windows drive/slash variant rejected: %q vs %q", lowerDrive, dir)
		}
		if sameDirectoryPath(dir+`\..\`+filepath.Base(dir), dir) {
			t.Fatal("uncleaned traversal accepted")
		}

		scope := Scope{Directory: dir, Paths: []string{"notes/paper.md"}}
		variantPath := filepath.ToSlash(strings.ToLower(doc[:1]) + doc[1:])
		variantRaw, _ := json.Marshal(map[string]string{"file_path": variantPath})
		rel, canonical, _, err := selectedClaudeFile(scope, variantRaw)
		if err != nil || rel != "notes/paper.md" || canonical != doc {
			t.Fatalf("selectedClaudeFile failed for Windows slash/case variant: rel=%q canonical=%q err=%v", rel, canonical, err)
		}

		// Verify Claude Read control_response rewrites updatedInput.file_path to the canonical authorized path.
		var out bytes.Buffer
		initLine, _ := json.Marshal(map[string]any{"type": "system", "subtype": "init", "session_id": "s", "cwd": filepath.ToSlash(lowerDrive), "tools": []string{"Read", "Edit"}, "permissionMode": "default"})
		assistantLine, _ := json.Marshal(map[string]any{"type": "assistant", "session_id": "s", "message": map[string]any{"id": "turn", "content": []map[string]string{{"type": "tool_use", "name": "Read", "id": "t1"}}}})
		reqLine, _ := json.Marshal(map[string]any{"type": "control_request", "request_id": "r1", "request": map[string]any{"subtype": "can_use_tool", "tool_name": "Read", "tool_use_id": "t1", "input": map[string]string{"file_path": variantPath}}})
		resultLine, _ := json.Marshal(map[string]any{"type": "result", "session_id": "s"})
		lines := strings.Join([]string{string(initLine), string(assistantLine), string(reqLine), string(resultLine)}, "\n")
		pipe := claudePipe{bufio.NewScanner(strings.NewReader(lines)), json.NewEncoder(&out)}
		_ = pipe.review(t.Context(), scope, &fixtureClaudeSink{})
		var resp struct {
			Response struct {
				Response struct {
					Behavior     string `json:"behavior"`
					UpdatedInput struct {
						FilePath string `json:"file_path"`
					} `json:"updatedInput"`
				} `json:"response"`
			} `json:"response"`
		}
		if err := json.Unmarshal(out.Bytes(), &resp); err != nil {
			t.Fatalf("decode response %q: %v", out.String(), err)
		}
		if resp.Response.Response.Behavior != "allow" || resp.Response.Response.UpdatedInput.FilePath != doc {
			t.Fatalf("expected canonicalized allow for %q, got %+v", doc, resp)
		}

		// Verify Claude Edit control_response rewrites updatedInput.file_path to the canonical authorized path
		// and aborts without sending allow if the file changes during approval.
		editInput := map[string]any{"file_path": variantPath, "old_string": "hello", "new_string": "updated"}
		editInit, _ := json.Marshal(map[string]any{"type": "system", "subtype": "init", "session_id": "s2", "cwd": filepath.ToSlash(lowerDrive), "tools": []string{"Read", "Edit"}, "permissionMode": "default"})
		editAssistant, _ := json.Marshal(map[string]any{"type": "assistant", "session_id": "s2", "message": map[string]any{"id": "turn2", "content": []map[string]string{{"type": "tool_use", "name": "Edit", "id": "e1"}}}})
		editReq, _ := json.Marshal(map[string]any{"type": "control_request", "request_id": "r2", "request": map[string]any{"subtype": "can_use_tool", "tool_name": "Edit", "tool_use_id": "e1", "matched_ask_rule": map[string]string{"source": "flagSettings", "tool_name": "Edit"}, "input": editInput}})
		editResult, _ := json.Marshal(map[string]any{"type": "result", "session_id": "s2"})
		editLines := strings.Join([]string{string(editInit), string(editAssistant), string(editReq), string(editResult)}, "\n")

		var editOut bytes.Buffer
		editPipe := claudePipe{bufio.NewScanner(strings.NewReader(editLines)), json.NewEncoder(&editOut)}
		_ = editPipe.review(t.Context(), scope, callbackSink{approval: func(context.Context, Request) (bool, error) {
			return true, nil
		}})
		var editResp struct {
			Response struct {
				Response struct {
					Behavior     string `json:"behavior"`
					UpdatedInput struct {
						FilePath string `json:"file_path"`
					} `json:"updatedInput"`
				} `json:"response"`
			} `json:"response"`
		}
		if err := json.Unmarshal(editOut.Bytes(), &editResp); err != nil {
			t.Fatalf("decode edit response %q: %v", editOut.String(), err)
		}
		if editResp.Response.Response.Behavior != "allow" || editResp.Response.Response.UpdatedInput.FilePath != doc {
			t.Fatalf("expected canonicalized Edit allow for %q, got %+v", doc, editResp)
		}

		// Verify Claude Edit aborts without allowing if the target changes during approval.
		var staleOut bytes.Buffer
		stalePipe := claudePipe{bufio.NewScanner(strings.NewReader(editLines)), json.NewEncoder(&staleOut)}
		if err := stalePipe.review(t.Context(), scope, callbackSink{approval: func(context.Context, Request) (bool, error) {
			if err := os.WriteFile(doc, []byte("concurrently-modified\n"), 0600); err != nil {
				t.Fatal(err)
			}
			return true, nil
		}}); err == nil {
			t.Fatal("Claude Edit allowed approval after file changed during review")
		}
		if staleOut.Len() != 0 {
			t.Fatalf("Claude Edit unexpectedly sent response after concurrent file change: %q", staleOut.String())
		}
		if err := os.WriteFile(doc, []byte("hello\n"), 0600); err != nil {
			t.Fatal(err)
		}

		// Verify Codex reviewEvents re-verifies original raw request paths before forwarding "accept".
		ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
		defer cancel()
		ch := make(chan packet, 2)
		var codexOut strings.Builder
		c := conn{ctx: ctx, out: json.NewEncoder(&codexOut), messages: ch}
		toJSON := func(v any) json.RawMessage { b, _ := json.Marshal(v); return b }
		ch <- packet{Method: "item/started", Params: toJSON(map[string]any{
			"threadId": "t", "turnId": "u",
			"item": map[string]any{
				"id": "i", "type": "fileChange", "status": "inProgress",
				"changes": []any{map[string]any{
					"path": "notes/PAPER.MD",
					"kind": map[string]string{"type": "update"},
					"diff": "-hello\n+changed\n",
				}},
			},
		})}
		ch <- packet{Method: "item/fileChange/requestApproval", ID: toJSON("9"), Params: toJSON(map[string]string{
			"threadId": "t", "turnId": "u", "itemId": "i",
		})}
		sink := callbackSink{approval: func(context.Context, Request) (bool, error) {
			if err := os.Remove(doc); err != nil {
				t.Fatal(err)
			}
			return true, nil
		}}
		if err := c.reviewEvents(scope, sink, "t", "u"); err == nil {
			t.Fatal("Codex reviewEvents forwarded accept after target disappeared")
		}
		if codexOut.Len() != 0 {
			t.Fatalf("Codex reviewEvents unexpectedly sent approval response: %q", codexOut.String())
		}
	}
}

type callbackSink struct {
	approval func(context.Context, Request) (bool, error)
}

func (callbackSink) Running(string, string) error { return nil }
func (callbackSink) Result(string)                {}
func (s callbackSink) Approval(ctx context.Context, req Request) (bool, error) {
	return s.approval(ctx, req)
}

func TestCodexSessionEnvUsesConstrainedToolPathAndDropsSecrets(t *testing.T) {
	t.Setenv("OPENAI_API_KEY", "fixture-secret-key")
	t.Setenv("CODEX_API_KEY", "fixture-codex-secret")
	customHome := filepath.Join(t.TempDir(), "codex-home")
	t.Setenv("CODEX_HOME", customHome)
	t.Setenv("PATH", filepath.Join(t.TempDir(), "untrusted-bin"))

	exe := "/usr/bin/true"
	if runtime.GOOS == "windows" {
		exe = `C:\Users\fixture\AppData\Roaming\npm\codex.cmd`
	}
	env := codexSessionEnv(exe)
	wantPath := "PATH=" + platformproc.ToolPathFor(exe)
	if len(env) == 0 || env[0] != wantPath {
		t.Fatalf("codexSessionEnv PATH = %v, want %q", env, wantPath)
	}
	foundCodexHome := false
	for _, item := range env {
		if strings.HasPrefix(item, "OPENAI_API_KEY=") || strings.HasPrefix(item, "CODEX_API_KEY=") {
			t.Fatalf("secret leaked into codexSessionEnv: %q", item)
		}
		if strings.Contains(item, "untrusted-bin") {
			t.Fatalf("arbitrary ambient PATH leaked into codexSessionEnv: %q", item)
		}
		if item == "CODEX_HOME="+customHome {
			foundCodexHome = true
		}
	}
	if !foundCodexHome {
		t.Fatalf("codexSessionEnv dropped CODEX_HOME: %v", env)
	}
}
