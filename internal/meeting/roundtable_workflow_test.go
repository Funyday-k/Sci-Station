package meeting

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"scistation.local/desktop/internal/workspace"
)

func linkedBrief(parent string) RoundtableLink {
	zero := 0
	return RoundtableLink{ParentSessionID: parent, ParentRound: &zero, RequestID: "new-1",
		RoundtablePlan: &RoundtablePlan{
			Question: "Can the observations support this claim?", Method: "Compare two independent measurements.",
			ExpectedResult: "A conclusion or missing evidence.", Roles: []string{"Check sampling", "Check variance"},
		}}
}

func makeLinked(t *testing.T, e *Engine, config *ContinuousConfig, materials ...string) *Session {
	t.Helper()
	global := ProjectScope{Global: true}
	parent, err := e.CreateConversation("PRIVATE ORGANIZER NOTE", global, ConversationSingle, []Member{{Model: "host"}}, "review", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	link := linkedBrief(parent.ID)
	s, err := e.CreateLinkedConversation(link, link.RoundtablePlan.Question, global, ConversationRoundtable, []Member{{Model: "one"}, {Model: "two"}}, "review", config, materials)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestLinkedRoundtableAtomicConfirmationAndScope(t *testing.T) {
	e, dir := engine(t, func(context.Context, string, string, string, string) (string, error) {
		return say("host answer"), nil
	})
	other, err := New(e.dir, e.call, testSettings)
	if err != nil {
		t.Fatal(err)
	}
	global := ProjectScope{Global: true}
	members := []Member{{Model: "one"}, {Model: "two"}}
	parent, err := e.CreateConversation("private", global, ConversationSingle, members[:1], "review", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	create := func(engine *Engine, scope ProjectScope, link RoundtableLink) (*Session, error) {
		return engine.CreateLinkedConversation(link, "approved", scope, ConversationRoundtable, members, "", nil, nil)
	}
	origin := linkedBrief(parent.ID)
	output := make(chan *Session, 2)
	for _, caller := range []*Engine{e, other} {
		go func() {
			s, err := create(caller, global, origin)
			if err != nil {
				t.Error(err)
			}
			output <- s
		}()
	}
	a, b := <-output, <-output
	if a == nil || b == nil || a.ID != b.ID || a.ParentSessionID != parent.ID || a.ParentRound == nil || *a.ParentRound != 0 {
		t.Fatalf("confirmation did not resolve the same linked session: %+v, %+v", a, b)
	}
	list, err := e.List()
	if err != nil || len(list) != 2 || list[0].ParentSessionID != parent.ID || list[0].RequestID != origin.RequestID ||
		list[0].ParentRound == nil || *list[0].ParentRound != 0 || list[0].RoundtablePlan.Method != origin.RoundtablePlan.Method {
		t.Fatalf("history link: %+v, err=%v", list, err)
	}
	if _, err = e.StartRound(parent.ID, "private followup", "", 0, RoundOptions{}); err != nil {
		t.Fatal(err)
	}
	settled(t, e, parent.ID)
	if retry, err := create(other, global, origin); err != nil || retry.ID != a.ID {
		t.Fatalf("retry after parent advanced: %v", err)
	}
	changed := linkedBrief(parent.ID)
	changed.RoundtablePlan.Method = "Use a different method"
	if _, err := create(e, global, changed); !errors.Is(err, ErrConflict) {
		t.Fatalf("same key reused for changed plan: %v", err)
	}
	changed.RequestID = "another-key"
	if _, err := create(e, global, changed); !errors.Is(err, ErrConflict) {
		t.Fatalf("accepted stale parent round: %v", err)
	}
	if _, err := create(e, global, linkedBrief(a.ID)); !errors.Is(err, ErrConflict) {
		t.Fatalf("nested a roundtable: %v", err)
	}
	if _, err := create(e, global, linkedBrief(newID())); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("accepted missing organizer: %v", err)
	}
	revision := 0
	if _, err = e.ChangeLabThread(LabScope{Global: true}, parent.ID, LabThreadChange{Action: "archive", Revision: &revision}); err != nil {
		t.Fatal(err)
	}
	if _, err := create(e, global, origin); !errors.Is(err, ErrConflict) {
		t.Fatalf("accepted archived organizer: %v", err)
	}

	e.SetProjectAccess(func(_ string, use func(*os.Root) error) error { return workspace.WithProjectRoot(dir, use) })
	project := ProjectScope{ID: "project-a", Directory: dir, ConversationGeneration: 4}
	projectParent, err := e.CreateConversation("scoped", project, ConversationSingle, members[:1], "review", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	link := linkedBrief(projectParent.ID)
	for _, scope := range []ProjectScope{global, {ID: "project-b", Directory: dir}, {ID: project.ID, Directory: dir, ConversationGeneration: 3}} {
		if _, err := create(e, scope, link); !errors.Is(err, os.ErrPermission) {
			t.Errorf("accepted mismatched scope %+v: %v", scope, err)
		}
	}
	if _, err := create(e, project, link); err != nil {
		t.Fatal(err)
	}
	e.SetConversationGenerationCheck(func(id string, generation uint64) error { return ErrConversationResetPending })
	if _, err := create(e, project, link); !errors.Is(err, ErrConversationResetPending) {
		t.Fatalf("replayed while reset pending: %v", err)
	}
}

func TestRoundtablePlanValidation(t *testing.T) {
	for _, mutate := range []func(*RoundtablePlan){
		func(p *RoundtablePlan) { p.Roles = p.Roles[:1] },
		func(p *RoundtablePlan) { p.Roles[1] = "  " },
		func(p *RoundtablePlan) { p.Question = strings.Repeat("问", 501) },
		func(p *RoundtablePlan) { p.Method = "nul\x00" },
		func(p *RoundtablePlan) { p.ExpectedResult = "" },
	} {
		plan := linkedBrief("").RoundtablePlan
		mutate(plan)
		if err := plan.Normalize(2); err == nil {
			t.Fatalf("accepted invalid plan: %+v", plan)
		}
	}
}

const linkedVerdict = `{"decision":"complete","reason":"checked","progress":true,"evidence":[{"id":"Q001"}]}`

func waitLinkedCall(t *testing.T, entered <-chan struct{}) {
	t.Helper()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("did not reach model call")
	}
}

func TestLinkedRoundtableQuestionsAtBoundaryAndPrivateOrganizer(t *testing.T) {
	entered, releaseModel := make(chan struct{}), make(chan struct{})
	var n atomic.Int32
	e, _ := engine(t, func(ctx context.Context, _, _, prompt, _ string) (string, error) {
		if strings.Contains(prompt, "PRIVATE ORGANIZER NOTE") || strings.Contains(prompt, "withdrawn note") {
			t.Error("private or withdrawn message leaked")
		}
		if strings.HasPrefix(prompt, "CONTINUOUS_REVIEW REQUEST") {
			return linkedVerdict, nil
		}
		if !strings.Contains(prompt, "Compare two independent measurements.") || !strings.Contains(prompt, "ATTACHMENT DATA") {
			t.Error("approved plan or attachment missing")
		}
		i := n.Add(1)
		if i == 1 {
			close(entered)
			select {
			case <-releaseModel:
			case <-ctx.Done():
				return "", ctx.Err()
			}
		}
		if i <= 2 && strings.Contains(prompt, "test the claim") {
			t.Error("question leaked into the in-flight independent phase")
		}
		return say(fmt.Sprintf("measurement evidence %d", i)), nil
	})
	material, err := e.StoreMaterial("selected.txt", strings.NewReader("ATTACHMENT DATA"))
	if err != nil {
		t.Fatal(err)
	}
	s := makeLinked(t, e, nil, material.ID)
	if _, err := e.StartRound(s.ID, "", "", 0, RoundOptions{}); err != nil {
		t.Fatal(err)
	}
	waitLinkedCall(t, entered)
	if _, err := e.ChangeQuestion(s.ID, QuestionAction{RequestID: "unknown", Target: "member-3", Note: "bad"}); err == nil {
		t.Fatal("accepted invalid target")
	}
	q := QuestionAction{RequestID: "q1", Target: "member-2", Note: "test the claim"}
	for range 2 {
		got, err := e.ChangeQuestion(s.ID, q)
		if err != nil || len(got.PendingQuestions) != 1 {
			t.Fatalf("enqueue retry: %+v, %v", got, err)
		}
	}
	other, err := New(e.dir, e.call, testSettings)
	if err != nil {
		t.Fatal(err)
	}
	withdrawn := QuestionAction{RequestID: "q2", Note: "withdrawn note"}
	if _, err := other.ChangeQuestion(s.ID, withdrawn); err != nil {
		t.Fatal(err)
	}
	if _, err := e.ChangeQuestion(s.ID, QuestionAction{WithdrawID: "q2"}); err != nil {
		t.Fatal(err)
	}
	if _, err := other.ChangeQuestion(s.ID, withdrawn); !errors.Is(err, ErrConflict) {
		t.Fatalf("withdrawn question replayed: %v", err)
	}
	if _, err := other.ControlRoundtable(s.ID, "finish", 1); !errors.Is(err, ErrConflict) {
		t.Fatalf("finish discarded queued question: %v", err)
	}
	close(releaseModel)
	done := settled(t, e, s.ID)
	if done.Continuous.Status != "completed" || len(done.Rounds) != 3 || len(done.PendingQuestions) != 0 {
		t.Fatalf("not completed: %+v, rounds=%d", done.Continuous, len(done.Rounds))
	}
	privateTarget := done.Rounds[1]
	if privateTarget.QuestionID != q.RequestID || privateTarget.Note != q.Note || privateTarget.Auto ||
		len(privateTarget.Turns) != 1 || privateTarget.Turns[0].Seat != q.Target || done.Rounds[2].Phase != "synthesis" ||
		done.Rounds[2].Turns[0].Seat != "member-1" {
		t.Fatalf("wrong recipient or synthesis: %+v", done.Rounds)
	}
	if _, err := e.ChangeQuestion(s.ID, QuestionAction{WithdrawID: q.RequestID}); !errors.Is(err, ErrConflict) {
		t.Fatalf("retracted delivered question: %v", err)
	}
	if again, err := other.ChangeQuestion(s.ID, q); err != nil || len(again.PendingQuestions) != 0 {
		t.Fatalf("delivery replayed: %+v, %v", again, err)
	}
	if _, err := e.StartRound(s.ID, "", "", 3, RoundOptions{}); !errors.Is(err, ErrConflict) {
		t.Fatalf("replayed completed roundtable: %v", err)
	}
}

func TestLinkedRoundtablePauseReopenResumeAndFinish(t *testing.T) {
	entered, resumed, releaseModel := make(chan struct{}), make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	e, _ := engine(t, func(ctx context.Context, _, _, prompt, _ string) (string, error) {
		if strings.HasPrefix(prompt, "CONTINUOUS_REVIEW REQUEST") {
			t.Error("unexpected review after user requested synthesis")
			return linkedVerdict, nil
		}
		i := calls.Add(1)
		switch i {
		case 1:
			close(entered)
			<-ctx.Done()
			return "", ctx.Err()
		case 2:
			close(resumed)
			select {
			case <-releaseModel:
			case <-ctx.Done():
				return "", ctx.Err()
			}
		}
		return say(fmt.Sprintf("result %d", i)), nil
	})
	s := makeLinked(t, e, &ContinuousConfig{KeepDiscussing: true})
	if _, err := e.StartRound(s.ID, "", "", 0, RoundOptions{}); err != nil {
		t.Fatal(err)
	}
	waitLinkedCall(t, entered)
	if _, err := e.ControlRoundtable(s.ID, "pause", 0); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale pause: %v", err)
	}
	q := QuestionAction{RequestID: "all", Note: "what is still unknown?"}
	if _, err := e.ChangeQuestion(s.ID, q); err != nil {
		t.Fatal(err)
	}
	if _, err := e.ControlRoundtable(s.ID, "pause", 1); err != nil {
		t.Fatal(err)
	}
	paused := settled(t, e, s.ID)
	if paused.Continuous.Status != "paused" || len(paused.PendingQuestions) != 1 {
		t.Fatalf("lost queued question at pause: %+v", paused.Continuous)
	}
	if err := e.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(e.dir, e.call, testSettings)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := reopened.ControlRoundtable(s.ID, "finish", 1); !errors.Is(err, ErrConflict) {
		t.Fatalf("finish discarded paused queue: %v", err)
	}
	started, err := reopened.ControlRoundtable(s.ID, "resume", 1)
	if err != nil || len(started.PendingQuestions) > 0 || started.Rounds[1].QuestionID != q.RequestID || len(started.Rounds[1].Turns) != 2 {
		t.Fatalf("resume: %+v, %v", started, err)
	}
	waitLinkedCall(t, resumed)
	for range 2 {
		finishing, err := reopened.ControlRoundtable(s.ID, "finish", 2)
		if err != nil || !finishing.Continuous.FinishRequested {
			t.Fatalf("request synthesis: %+v, %v", finishing, err)
		}
	}
	if _, err := reopened.ChangeQuestion(s.ID, QuestionAction{RequestID: "late", Note: "too late"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("accepted question during finish: %v", err)
	}
	close(releaseModel)
	done := settled(t, reopened, s.ID)
	if done.Continuous.Status != "completed" || done.Continuous.FinishRequested || len(done.Rounds) != 3 ||
		done.Rounds[2].Phase != "synthesis" || done.Rounds[2].Turns[0].Text != "result 4" {
		t.Fatalf("bad final turn: %+v", done.Continuous)
	}
}

func TestLinkedRoundtableContinuousSafetyLimits(t *testing.T) {
	for _, tc := range []struct {
		name       string
		maxRounds  int
		tokens     TokenBudget
		wantRounds int
		reason     string
	}{
		{"round budget", 4, 0, 4, "轮数上限"},
		{"token budget", 12, 1, 1, tokenBudgetReached},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			e, _ := engine(t, func(ctx context.Context, _, _, prompt, _ string) (string, error) {
				recordBudgetTestUsage(ctx, 4, "completed")
				if strings.HasPrefix(prompt, "CONTINUOUS_REVIEW REQUEST") {
					return linkedVerdict, nil
				}
				return say(fmt.Sprintf("measurement evidence %d", calls.Add(1))), nil
			})
			s := makeLinked(t, e, &ContinuousConfig{KeepDiscussing: true, MaxRounds: tc.maxRounds, MaxTokensBudget: tc.tokens, SummaryEvery: 12})
			if _, err := e.StartRound(s.ID, "", "", 0, RoundOptions{Continuous: &ContinuousConfig{MaxRounds: 60}}); err != nil {
				t.Fatal(err)
			}
			paused := settled(t, e, s.ID)
			if paused.Continuous.Status != "paused" || len(paused.Rounds) != tc.wantRounds || !strings.Contains(paused.Continuous.Reason, tc.reason) {
				t.Fatalf("ignored confirmation or budget: %+v", paused.Continuous)
			}
			if _, err := e.ControlRoundtable(s.ID, "finish", tc.wantRounds); err != nil {
				t.Fatal(err)
			}
			done := settled(t, e, s.ID)
			if done.Continuous.Status != "completed" || len(done.Rounds) != tc.wantRounds+1 || done.Rounds[tc.wantRounds].Phase != "synthesis" {
				t.Fatalf("finish failed: %+v", done.Continuous)
			}
		})
	}
}

func TestLinkedRoundtableFinishDuringReview(t *testing.T) {
	// The host can request a final answer while the reviewer is deciding to
	// pause. Use a late request so the review snapshot predates the action.
	for _, tc := range []struct {
		name        string
		at          int
		pauseReason string
	}{
		{"default round limit", 12, ""},
		{"two stalled reviews", 2, ""},
		{"token limit", 1, tokenBudgetReached},
		{"missing usage", 1, tokenBudgetUnmeasurable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			entered, proceed := make(chan struct{}), make(chan struct{})
			var reviews, statements atomic.Int32
			e, _ := engine(t, func(ctx context.Context, _, _, prompt, _ string) (string, error) {
				if tc.pauseReason == tokenBudgetReached {
					recordBudgetTestUsage(ctx, 4, "completed")
				}
				switch {
				case strings.HasPrefix(prompt, "CONTINUOUS_REVIEW REQUEST"):
					if int(reviews.Add(1)) == tc.at {
						close(entered)
						select {
						case <-proceed:
						case <-ctx.Done():
							return "", ctx.Err()
						}
					}
					if tc.at == 2 {
						return `{"decision":"continue","reason":"not enough evidence","next":"seek evidence","progress":false,"evidence":[]}`, nil
					}
					return linkedVerdict, nil
				case strings.HasPrefix(prompt, "CONTEXT:"):
					return say(fmt.Sprintf("measurement %d", statements.Add(1))), nil
				default:
					t.Error("unexpected extra compaction after explicit finish")
					return "", errors.New("unexpected request")
				}
			})
			config := &ContinuousConfig{KeepDiscussing: true, SummaryEvery: 12}
			if tc.pauseReason != "" {
				config.MaxTokensBudget = 1
			}
			s := makeLinked(t, e, config)
			if _, err := e.StartRound(s.ID, "", "", 0, RoundOptions{}); err != nil {
				t.Fatal(err)
			}
			select {
			case <-entered:
			case <-time.After(20 * time.Second):
				t.Fatal("review did not start")
			}
			if _, err := e.ControlRoundtable(s.ID, "finish", tc.at); err != nil {
				t.Fatal(err)
			}
			close(proceed)
			done := settled(t, e, s.ID)
			if tc.pauseReason != "" {
				if done.Continuous.Status != "paused" || done.Continuous.Reason != tc.pauseReason ||
					done.Continuous.FinishRequested || len(done.Rounds) != tc.at {
					t.Fatalf("budget guard did not release finish: %+v", done.Continuous)
				}
				if _, err := e.ControlRoundtable(s.ID, "finish", tc.at); err != nil {
					t.Fatal(err)
				}
				done = settled(t, e, s.ID)
			}
			if done.Continuous.Status != "completed" || done.Continuous.FinishRequested ||
				len(done.Rounds) != tc.at+1 || done.Rounds[tc.at].Phase != "synthesis" ||
				len(done.Rounds[tc.at].Turns) != 1 || done.Rounds[tc.at].Turns[0].Status != "done" {
				t.Fatalf("finish did not produce a single synthesis: %+v", done.Continuous)
			}
		})
	}
}
