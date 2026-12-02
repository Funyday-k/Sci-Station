package meeting

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"scistation.local/desktop/internal/workspace"
)

func TestProjectResetRemovesOnlyConfirmedHistory(t *testing.T) {
	call := func(context.Context, string, string, string, string) (string, error) {
		t.Fatal("reset called a model")
		return "", nil
	}
	e, firstDir := engine(t, call)
	currentDir, otherDir := tempDir(t), tempDir(t)
	dirs := map[string]string{"alpha": firstDir, "beta": otherDir}
	e.SetProjectAccess(func(id string, use func(*os.Root) error) error { return workspace.WithProjectRoot(dirs[id], use) })
	store := func(text string) Material {
		t.Helper()
		m, err := e.StoreMaterial("fixture.txt", strings.NewReader(text))
		if err != nil {
			t.Fatal(err)
		}
		return m
	}
	excerpt := ProjectExcerptMarker + `{"projectId":"alpha"}` + "\n\n"
	oldOnly, neutral := store(excerpt+"old"), store("neutral upload also available to drafts")
	unbound, shared := store("unbound fixture"), store("shared by both projects")
	changed, retained := store(excerpt+"changed on disk"), store(excerpt+"also in a legacy session")
	create := func(scope ProjectScope, models []string, ids ...string) *Session {
		t.Helper()
		room, err := createScopedTestMeeting(e, "Synthetic session", scope, ids, models...)
		if err != nil {
			t.Fatal(err)
		}
		return room
	}
	chat := create(ProjectScope{ID: "alpha", Directory: firstDir}, []string{"codex/main"}, oldOnly.ID, neutral.ID, shared.ID, changed.ID, retained.ID)
	dirs["alpha"] = currentDir
	table := create(ProjectScope{ID: "alpha", Directory: currentDir}, []string{"codex/main", "cursor/main"}, oldOnly.ID)
	other := create(ProjectScope{ID: "beta", Directory: otherDir}, []string{"cursor/main"}, shared.ID)
	global := create(ProjectScope{Global: true}, []string{"codex/main"})
	legacy := &Session{ID: newID(), Topic: "Legacy synthetic session", Project: firstDir, Seats: []string{"member-1"}, Materials: []Material{retained}}
	// Seed a record produced by an older writer. The current engine treats
	// path-only records as read-only from the first time it opens them.
	raw, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(e.dir, legacy.ID+".json"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(e.dir, "materials", changed.ID, "original"), []byte("a replacement with no matching owner"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, draft := range []struct {
		scope    LabScope
		id, text string
	}{
		{LabScope{ProjectID: "alpha"}, "", "project draft"},
		{LabScope{ProjectID: "alpha"}, chat.ID, "thread draft"},
		{LabScope{ProjectID: "beta"}, other.ID, "other draft"},
		{LabScope{Global: true}, "", "global draft"},
	} {
		if _, err := e.LabDraft(draft.scope, draft.id, &LabDraft{Text: draft.text}); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(e.dir, table.ID+".run.lock"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(e.dir, chat.ID+".title.lock"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := e.ResetProjectSessions("alpha", func() error { return ErrConflict }); !errors.Is(err, ErrConflict) {
		t.Fatal(err)
	}
	if _, err := e.Get(chat.ID); err != nil {
		t.Fatalf("failed grant change removed history: %v", err)
	}
	if err := e.ResetProjectSessions("alpha", func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{
		filepath.Join(e.dir, chat.ID+".json"), filepath.Join(e.dir, table.ID+".json"),
		filepath.Join(e.dir, table.ID+".run.lock"), filepath.Join(e.dir, chat.ID+".title.lock"),
		e.labDraftPath("alpha", ""), e.labDraftPath("alpha", chat.ID),
		filepath.Join(e.dir, "materials", oldOnly.ID),
	} {
		if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("retained reset item %s: %v", filepath.Base(path), err)
		}
	}
	for _, room := range []*Session{global, other, legacy} {
		if _, err := e.Get(room.ID); err != nil {
			t.Fatalf("lost retained room %s: %v", room.ID, err)
		}
	}
	for _, m := range []Material{neutral, shared, unbound, changed, retained} {
		if _, err := e.FindMaterial(m.ID); err != nil {
			t.Fatalf("lost retained material %s: %v", m.ID, err)
		}
	}
	for _, path := range []string{e.labDraftPath("beta", other.ID), e.labDraftPath("", "")} {
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("lost unrelated draft: %v", err)
		}
	}
	// An earlier title request that had passed its first lookup cannot create
	// a new lock file or republish the old session.
	if _, err := e.titleLease(context.Background(), chat.ID); !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(e.dir, chat.ID+".title.lock")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	reopened, err := New(e.dir, call, testSettings)
	if err != nil {
		t.Fatal(err)
	}
	if err := reopened.ResetProjectSessions("alpha", func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := reopened.Get(chat.ID); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("history returned after restart: %v", err)
	}
}

func TestProjectResetFailureRetainsRetryIndexAndFencesStaleWrites(t *testing.T) {
	e, dir := engine(t, func(context.Context, string, string, string, string) (string, error) { return "", nil })
	scope := ProjectScope{ID: "project", Directory: dir}
	e.SetProjectAccess(func(_ string, use func(*os.Root) error) error { return workspace.WithProjectRoot(dir, use) })
	generation := uint64(0)
	var pending bool
	e.SetConversationAccessCheck(func(id string) error {
		if id == scope.ID && pending {
			return ErrConversationResetPending
		}
		return nil
	}, func() bool { return pending })
	e.SetConversationGenerationCheck(func(_ string, seen uint64) error {
		if seen != generation {
			return ErrConflict
		}
		return nil
	})
	s, err := createScopedTestMeeting(e, "Synthetic old room", scope, nil, "codex/main")
	if err != nil {
		t.Fatal(err)
	}
	blocker := e.labDraftPath(scope.ID, s.ID)
	if err := os.MkdirAll(blocker, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(blocker, "fixture"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := e.ResetProjectSessions(scope.ID, func() error { generation++; pending = true; return nil }); err == nil {
		t.Fatal("reset accepted failed cleanup")
	}
	if _, err := e.Get(s.ID); !errors.Is(err, ErrConversationResetPending) {
		t.Fatalf("partial archive was readable: %v", err)
	}
	if _, _, err := e.Snapshot(s.ID, func(string) bool { return true }); !errors.Is(err, ErrConversationResetPending) {
		t.Fatalf("pending archive was served from a client cache: %v", err)
	}
	if _, err := e.BoardPresence(context.Background(), s.ID, nil); !errors.Is(err, ErrConversationResetPending) {
		t.Fatalf("pending archive allowed cursor access: %v", err)
	}
	if listed, broken, err := e.ListWithRecovery(); err != nil || len(listed) != 0 || len(broken) != 0 {
		t.Fatalf("pending archive listed: %v %v %v", listed, broken, err)
	}
	if _, err := os.Stat(filepath.Join(e.dir, s.ID+".json")); err != nil {
		t.Fatalf("lost retry index: %v", err)
	}
	if err := os.RemoveAll(blocker); err != nil {
		t.Fatal(err)
	}
	if err := e.ResetProjectSessions(scope.ID, func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	pending = false
	if _, err := e.LabDraft(LabScope{ProjectID: scope.ID}, "", &LabDraft{Text: "stale composer"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("old draft admitted: %v", err)
	}
	if _, err := createScopedTestMeeting(e, "stale room", scope, nil, "codex/main", "cursor/main"); !errors.Is(err, ErrConflict) {
		t.Fatalf("old creation admitted: %v", err)
	}
	scope.ConversationGeneration = generation
	fresh, err := createScopedTestMeeting(e, "New room", scope, nil, "codex/main", "cursor/main")
	if err != nil {
		t.Fatal(err)
	}
	freshScope := LabScope{ProjectID: scope.ID, ConversationGeneration: generation}
	if draft, err := e.LabDraft(freshScope, "", nil); err != nil || draft.Text != "" || draft.Revision != 0 {
		t.Fatalf("new composer = %+v, %v", draft, err)
	}
	if _, err := e.LabDraft(freshScope, "", &LabDraft{Text: "new draft"}); err != nil {
		t.Fatal(err)
	}
	if err := e.ResetProjectSessions(scope.ID, func() error { return ErrConflict }); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale recovery: %v", err)
	}
	if _, err := e.Get(fresh.ID); err != nil {
		t.Fatalf("stale recovery removed new room: %v", err)
	}
	if draft, err := e.LabDraft(freshScope, "", nil); err != nil || draft.Text != "new draft" {
		t.Fatalf("stale recovery removed draft: %+v %v", draft, err)
	}
}

func TestProjectResetDetectsWorkerInAnotherEngine(t *testing.T) {
	for _, task := range []string{"round", "title"} {
		t.Run(task, func(t *testing.T) {
			started, finish := make(chan struct{}), make(chan struct{})
			e, dir := engine(t, func(ctx context.Context, seat, model, prompt, path string) (string, error) {
				close(started)
				select {
				case <-ctx.Done():
					return "", ctx.Err()
				case <-finish:
				}
				if task == "title" {
					return "Synthetic title", nil
				}
				return say("Synthetic response"), nil
			})
			e.SetProjectAccess(func(_ string, use func(*os.Root) error) error { return workspace.WithProjectRoot(dir, use) })
			scope := ProjectScope{ID: "project", Directory: dir}
			s, err := createScopedTestMeeting(e, "Fixture work", scope, nil, "codex/main")
			if err != nil {
				t.Fatal(err)
			}
			observer, err := New(e.dir, e.call, testSettings)
			if err != nil {
				t.Fatal(err)
			}
			done := make(chan error, 1)
			if task == "round" {
				if _, err := e.Start(s.ID, "", "", 0); err != nil {
					t.Fatal(err)
				}
			} else {
				go func() { _, err := e.GenerateTitle(context.Background(), s.ID); done <- err }()
			}
			select {
			case <-started:
			case <-time.After(3 * time.Second):
				t.Fatal("worker did not start")
			}
			err = observer.ResetProjectSessions(scope.ID, func() error { t.Error("grant changed while worker active"); return nil })
			if !errors.Is(err, ErrConflict) {
				t.Fatalf("active worker result = %v", err)
			}
			close(finish)
			if task == "title" {
				if err := <-done; err != nil {
					t.Fatal(err)
				}
			} else {
				settled(t, e, s.ID)
			}
			if err := observer.ResetProjectSessions(scope.ID, func() error { return nil }); err != nil {
				t.Fatal(err)
			}
			if _, err := e.Get(s.ID); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("old %s work survived: %v", task, err)
			}
		})
	}
}

func TestProjectResetPreservesUnreadableArchives(t *testing.T) {
	e, dir := engine(t, func(context.Context, string, string, string, string) (string, error) { return "", nil })
	e.SetProjectAccess(func(_ string, use func(*os.Root) error) error { return workspace.WithProjectRoot(dir, use) })
	m, err := e.StoreMaterial("fixture.txt", strings.NewReader(ProjectExcerptMarker+`{"projectId":"project"}`+"\n\nfixture"))
	if err != nil {
		t.Fatal(err)
	}
	s, err := createScopedTestMeeting(e, "Fixture room", ProjectScope{ID: "project", Directory: dir}, []string{m.ID}, "codex/main", "cursor/main")
	if err != nil {
		t.Fatal(err)
	}
	unreadable := filepath.Join(e.dir, newID()+".json")
	if err := os.WriteFile(unreadable, []byte("incomplete archive"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := e.ResetProjectSessions("project", func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := e.Get(s.ID); !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	if _, err := os.Stat(unreadable); err != nil {
		t.Fatal(err)
	}
	if _, err := e.FindMaterial(m.ID); err != nil {
		t.Fatalf("attachment references of unreadable archive were unknown: %v", err)
	}
	for _, id := range []string{"", "  "} {
		if err := e.ResetProjectSessions(id, func() error { return fmt.Errorf("unexpected grant transition") }); err == nil {
			t.Fatal("empty project allowed")
		}
	}
}

func TestRestoredProjectHistoryIncludesDraftWithoutSessions(t *testing.T) {
	e, dir := engine(t, func(context.Context, string, string, string, string) (string, error) {
		t.Fatal("probing restored history called a model")
		return "", nil
	})
	e.SetProjectAccess(func(_ string, use func(*os.Root) error) error { return workspace.WithProjectRoot(dir, use) })
	check := func(want bool) {
		t.Helper()
		called := false
		err := e.WithProjectConversationHistory("restored", func(hasHistory bool) error {
			called = true
			if hasHistory != want {
				t.Errorf("history = %t, want %t", hasHistory, want)
			}
			// This separate descriptor is what another Engine/process would
			// have to lock before a session or draft could be published.
			if err := requireIdleLease(filepath.Join(e.dir, ".meeting.lock")); !errors.Is(err, ErrConflict) {
				t.Fatalf("binding callback did not hold meeting lock: %v", err)
			}
			return nil
		})
		if err != nil || !called {
			t.Fatalf("history check %t: %v", called, err)
		}
	}
	for _, scope := range []LabScope{{Global: true}, {ProjectID: "other"}} {
		if _, err := e.LabDraft(scope, "", &LabDraft{Text: "unrelated draft"}); err != nil {
			t.Fatal(err)
		}
	}
	check(false)
	project := LabScope{ProjectID: "restored"}
	if _, err := e.LabDraft(project, "", &LabDraft{Text: "project draft without a thread"}); err != nil {
		t.Fatal(err)
	}
	check(true)
	declined := errors.New("declined")
	if err := e.WithProjectConversationHistory("restored", func(bool) error { return declined }); !errors.Is(err, declined) {
		t.Fatal(err)
	}
	if draft, err := e.LabDraft(project, "", nil); err != nil || draft.Text != "project draft without a thread" {
		t.Fatalf("declined binding changed draft: %+v %v", draft, err)
	}
	if err := e.ResetProjectSessions("restored", func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	check(false)
	room, err := createScopedTestMeeting(e, "Synthetic archived room", ProjectScope{ID: "restored", Directory: dir}, nil, "codex/main")
	if err != nil {
		t.Fatal(err)
	}
	revision := 0
	if _, err := e.ChangeLabThread(project, room.ID, LabThreadChange{Action: "archive", Revision: &revision}); err != nil {
		t.Fatal(err)
	}
	check(true)
}
