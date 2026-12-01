package cliedit

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestCodexChangesForReviewSubdirectoryAndValidation(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	scope := Scope{Directory: dir, Paths: []string{"notes/paper.md", "root.md"}}
	makeChange := func(p string) codexChange {
		c := codexChange{Path: p, Diff: "-old\n+new\n"}
		c.Kind.Type = "update"
		return c
	}

	accepted := []string{
		"notes/paper.md",
		filepath.Join(dir, "notes", "paper.md"),
	}
	if runtime.GOOS == "windows" {
		abs := filepath.Join(dir, "notes", "paper.md")
		lowerDrive := strings.ToLower(abs[:1]) + abs[1:]
		accepted = append(accepted,
			`notes\paper.md`,
			filepath.ToSlash(abs),
			filepath.ToSlash(lowerDrive),
			strings.ToUpper(abs),
		)
	}
	for _, candidate := range accepted {
		got, err := changesForReview(scope, []codexChange{makeChange(candidate)})
		if err != nil || len(got) != 1 || got[0].Path != "notes/paper.md" {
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
	} {
		if _, err := changesForReview(scope, []codexChange{makeChange(bad)}); err == nil {
			t.Fatalf("changesForReview accepted invalid path %q", bad)
		}
	}
}

func TestClaudeProbeEnvAndDirectoryPathMatching(t *testing.T) {
	tmp := t.TempDir()
	env := claudeProbeEnv(tmp)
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
	if runtime.GOOS == "windows" {
		lowerDrive := strings.ToLower(dir[:1]) + dir[1:]
		if !sameDirectoryPath(lowerDrive, dir) || !sameDirectoryPath(filepath.ToSlash(lowerDrive), dir) {
			t.Fatalf("Windows drive/slash variant rejected: %q vs %q", lowerDrive, dir)
		}
		if sameDirectoryPath(dir+`\..\`+filepath.Base(dir), dir) {
			t.Fatal("uncleaned traversal accepted")
		}

		sub := filepath.Join(dir, "notes")
		if err := os.MkdirAll(sub, 0700); err != nil {
			t.Fatal(err)
		}
		doc := filepath.Join(sub, "paper.md")
		if err := os.WriteFile(doc, []byte("hello\n"), 0600); err != nil {
			t.Fatal(err)
		}
		scope := Scope{Directory: dir, Paths: []string{"notes/paper.md"}}
		raw, _ := json.Marshal(map[string]string{"file_path": filepath.ToSlash(strings.ToLower(doc[:1]) + doc[1:])})
		rel, _, err := selectedClaudeFile(scope, raw)
		if err != nil || rel != "notes/paper.md" {
			t.Fatalf("selectedClaudeFile failed for Windows slash/case variant: rel=%q err=%v", rel, err)
		}
	}
}
