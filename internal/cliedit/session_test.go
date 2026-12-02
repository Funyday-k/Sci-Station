package cliedit

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"scistation.local/desktop/internal/workspace"
)

func TestSingleDecisionScopeAndShutdown(t *testing.T) {
	for _, mode := range []string{"accept", "decline", "stale", "shutdown", "scope", "directory"} {
		t.Run(mode, func(t *testing.T) {
			dir, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			file := filepath.Join(dir, "paper.md")
			if err := os.WriteFile(file, []byte("a\n"), 0600); err != nil {
				t.Fatal(err)
			}
			manager := new(Manager)
			valid := true
			scope := Scope{Directory: dir, MeetingID: "meeting", ProjectID: "project", Paths: []string{"paper.md"}}
			final := make(chan bool, 1)
			adapter := func(ctx context.Context, _ string, _ Scope, s Sink) error {
				if err := s.Running("thread", "turn"); err != nil {
					return err
				}
				allowed, err := s.Approval(ctx, Request{RequestID: "2", ThreadID: "thread", TurnID: "turn", ItemID: "item", Changes: []Change{{"paper.md", "update", "-a\n+b"}}})
				final <- allowed
				if err == nil {
					s.Result("CLI receipt")
				}
				return err
			}
			run, err := manager.Start(scope, "fixture", "", adapter, func(scope Scope, use func(*os.Root) error) error {
				if !valid {
					return errors.New("grant revoked")
				}
				return fixtureProjectAccess(scope, use)
			})
			if err != nil {
				t.Fatal(err)
			}
			waitState(t, run, "pending")
			if err := run.Decide("other", "turn", "item", "2", true); err == nil {
				t.Fatal("mixed thread identity")
			}
			if _, err = manager.Start(scope, "fixture", "", adapter, fixtureProjectAccess); err == nil {
				t.Fatal("overlapping run")
			}
			switch mode {
			case "shutdown":
				manager.Close(t.Context())
			default:
				if mode == "stale" {
					if err := os.WriteFile(file, []byte("changed\n"), 0600); err != nil {
						t.Fatal(err)
					}
				}
				if mode == "directory" {
					if err := os.Rename(dir, dir+"-moved"); err != nil {
						t.Fatal(err)
					}
					t.Cleanup(func() { _ = os.RemoveAll(dir + "-moved") })
					if err := os.Mkdir(dir, 0700); err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(file, []byte("a\n"), 0600); err != nil {
						t.Fatal(err)
					}
				}
				if mode == "scope" {
					valid = false
				}
				err = run.Decide("thread", "turn", "item", "2", mode != "decline")
				if (mode == "stale" || mode == "scope" || mode == "directory") != (err != nil) {
					t.Fatalf("unexpected decision error %v", err)
				}
			}
			select {
			case accepted := <-final:
				if accepted != (mode == "accept") {
					t.Fatal("wrong decision", accepted)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("CLI did not receive closure or decision")
			}
			<-run.done
			if err := run.Decide("thread", "turn", "item", "2", true); err == nil {
				t.Fatal("replayed response accepted")
			}
			if mode == "shutdown" || mode == "stale" || mode == "scope" || mode == "directory" {
				if run.Snapshot().Status != "cancelled" {
					t.Fatal(run.Snapshot())
				}
			} else if run.Snapshot().Detail != "CLI receipt" {
				t.Fatal("missing CLI result")
			}
		})
	}
}
func fixtureProjectAccess(scope Scope, use func(*os.Root) error) error {
	return workspace.WithProjectRoot(scope.Directory, use)
}

func waitState(t *testing.T, r *Run, status string) {
	t.Helper()
	for deadline := time.Now().Add(2 * time.Second); time.Now().Before(deadline); {
		if r.Snapshot().Status == status {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("run did not reach", status, r.Snapshot())
}
func TestMCPOverridesUseOnlyDisabledRegistrationNames(t *testing.T) {
	fixture := "Name   Command Args Env Status Auth\nlocal-one   /fixture/path secret-placeholder ENV=***** enabled none\n\nName Url Bearer Token Env Var Status Auth\nother_2   https://example.invalid/private secret-placeholder enabled none\n"
	want := `mcp_servers={local-one={enabled=false,command=` + strconv.Quote(disabledMCPCommand()) + `},other_2={enabled=false,url="http://127.0.0.1:9"}}`
	val, err := disabledMCPConfig(strings.NewReader(fixture))
	if err != nil || val != want {
		t.Fatalf("disabledMCPConfig = %q (%v), want %q", val, err, want)
	}
	if runtime.GOOS == "windows" {
		t.Setenv("SystemRoot", `D:\WinSys`)
		if got := disabledMCPCommand(); got != "D:/WinSys/System32/false.exe" {
			t.Fatalf("Windows disabledMCPCommand(custom SystemRoot) = %q", got)
		}
		t.Setenv("SystemRoot", "relative")
		if got := disabledMCPCommand(); got != "C:/Windows/System32/false.exe" {
			t.Fatalf("Windows disabledMCPCommand(fallback) = %q", got)
		}
	} else if got := disabledMCPCommand(); got != "/usr/bin/false" {
		t.Fatalf("Unix disabledMCPCommand = %q", got)
	}
	for _, bad := range []string{"Name Unrecognized\nx test\n", "Name Url\na.b config\n", "Name Command\nx one\nx two\n"} {
		if _, err := disabledMCPConfig(strings.NewReader(bad)); err == nil {
			t.Fatal("ambiguous list accepted")
		}
	}
}

func TestReviewGracefullyStopsWhenNativeRequestIsWithdrawn(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	ch := make(chan packet, 3)
	var sent strings.Builder
	c := conn{ctx: ctx, out: json.NewEncoder(&sent), messages: ch}
	toJSON := func(v any) json.RawMessage { b, _ := json.Marshal(v); return b }
	base := map[string]any{"threadId": "t", "turnId": "u", "item": map[string]any{"id": "i", "type": "fileChange", "status": "inProgress", "changes": []any{map[string]any{"path": "n.md", "kind": map[string]string{"type": "add"}, "diff": "+s"}}}}
	ch <- packet{Method: "item/started", Params: toJSON(base)}
	ch <- packet{Method: "item/fileChange/requestApproval", ID: toJSON("3"), Params: toJSON(map[string]string{"threadId": "t", "turnId": "u", "itemId": "i"})}
	ch <- packet{Method: "serverRequest/resolved", Params: toJSON(map[string]string{"threadId": "t", "requestId": "3"})}
	err := c.reviewEvents(Scope{Paths: []string{"n.md"}}, blockedSink{}, "t", "u")
	if err == nil || sent.Len() != 0 {
		t.Fatal("answered withdrawn request", err, sent.String())
	}
}

type blockedSink struct{}

func (blockedSink) Running(string, string) error { return nil }
func (blockedSink) Result(string)                {}
func (blockedSink) Approval(ctx context.Context, _ Request) (bool, error) {
	<-ctx.Done()
	return false, ctx.Err()
}

func TestResetProjectWaitsForItsOwnCLIAndClearsOnlyCompletedTranscripts(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "paper.md"), []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	m := new(Manager)
	start := func(id string, finish <-chan struct{}) *Run {
		t.Helper()
		r, err := m.Start(Scope{Directory: dir, ProjectID: id, MeetingID: id, Paths: []string{"paper.md"}}, "fixture", "", func(ctx context.Context, _ string, _ Scope, _ Sink) error {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-finish:
				return nil
			}
		}, fixtureProjectAccess)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	first, second := make(chan struct{}), make(chan struct{})
	a := start("A", first)
	b := start("B", second)
	defer m.Close(t.Context())
	called := false
	reset := func() error { called = true; return nil }
	if err := m.ResetProject("A", reset); err == nil || called {
		t.Fatal("active CLI allowed a reset", err)
	}
	close(first)
	<-a.done
	if err := m.ResetProject("A", reset); err != nil || !called {
		t.Fatal(err)
	}
	if m.Get("A") != nil || m.Get("B") != b {
		t.Fatal("wrong CLI transcript removed")
	}
	close(second)
	<-b.done
}

func TestStartRejectsHardLinkedFile(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "paper.md")
	if err := os.WriteFile(file, []byte("a\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(file, filepath.Join(dir, "alias.md")); err != nil {
		t.Fatal(err)
	}
	_, err = new(Manager).Start(Scope{Directory: dir, MeetingID: "meeting", Paths: []string{"paper.md"}}, "fixture", "", func(context.Context, string, Scope, Sink) error { return nil }, fixtureProjectAccess)
	if err == nil || !errors.Is(err, workspace.ErrInvalid) {
		t.Fatal(err)
	}
}
