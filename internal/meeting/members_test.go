package meeting

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"

	"scistation.local/desktop/internal/deliberation"
)

func TestConfiguredMembersKeepIndependentIdentityAndPrivateHelpers(t *testing.T) {
	var parentSteps int
	var requests []string
	e, project := engine(t, func(ctx context.Context, seat, model, prompt, executable string) (string, error) {
		effort, session := ModelRequest(ctx)
		requests = append(requests, session)
		if model != "shared/model" || executable != "" {
			return "", errors.New("unexpected model or executable")
		}
		if strings.HasPrefix(prompt, "TITLE REQUEST:") {
			if seat != "member-1" || effort != "high" || !strings.HasSuffix(session, "-title") || deliberation.InstructionsFrom(ctx) != "" {
				return "", errors.New("wrong first-seat title context")
			}
			return "Title check", nil
		}
		if strings.HasPrefix(prompt, "PRIVATE TASK:") {
			if seat != "member-1" || effort != "high" || !strings.Contains(deliberation.InstructionsFrom(ctx), "PRIVATE read-only child") {
				return "", errors.New("private helper lost its settings")
			}
			return say("private evidence"), nil
		}
		if seat == "member-2" && effort == "auto" {
			if strings.Contains(prompt, "private evidence") {
				return "", errors.New("private child result leaked to another seat")
			}
			return say("second position"), nil
		}
		if seat != "member-1" || effort != "high" {
			return "", errors.New("wrong parent effort")
		}
		parentSteps++
		if parentSteps == 1 {
			return `{"action":"delegate","task":"inspect one detail"}`, nil
		}
		return say("parent position"), nil
	})
	created, err := e.CreateConfigured("Choose an option", project, []Member{
		{ID: "fake", Model: "shared/model", Source: "shared", Label: "Shared", Effort: "high"},
		{Model: "shared/model", Source: "shared", Label: "Shared"},
	}, "review")
	if err != nil {
		t.Fatal(err)
	}
	if len(requests) != 0 || created.Members[0].ID != "member-1" || created.Members[1].Effort != "auto" || created.Preset != "review" {
		t.Fatalf("create=%+v", created)
	}
	if _, err = e.StartWithDiscussion(created.ID, "", "Shared", 0, "review", "proposal"); err == nil {
		t.Fatal("allowed ambiguous target")
	}
	if _, err = e.GenerateTitle(context.Background(), created.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = e.StartWithDiscussion(created.ID, "", "", 0, "review", "proposal"); err != nil {
		t.Fatal(err)
	}
	got := settled(t, e, created.ID)
	first, second := got.Rounds[0].Turns[0], got.Rounds[0].Turns[1]
	if got.Status != "ready" || first.Effort != "high" || second.Effort != "auto" || len(first.Children) != 1 || first.Children[0].Effort != "high" || first.Children[0].Model != first.Model {
		t.Fatalf("members: %+v %+v", first, second)
	}
	if len(requests) != 5 || requests[0] == requests[1] || requests[1] != requests[3] || requests[2] == requests[1] || requests[3] == requests[4] {
		t.Fatal("request contexts were shared or lost", requests)
	}
	list, err := e.List()
	if err != nil || len(list) != 1 || len(list[0].Members) != 2 || list[0].Preset != "review" {
		t.Fatalf("lost summary members or preset %v %v", list, err)
	}
}

func TestSingleSeatRoundtableRequiresSubagentDelegation(t *testing.T) {
	realDir := func() string {
		dir, err := filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		return dir
	}
	var parentCalls int
	e, err := New(realDir(), func(ctx context.Context, seat, model, prompt, _ string) (string, error) {
		if strings.HasPrefix(prompt, "PRIVATE TASK:") {
			return say("sub-agent counter-argument"), nil
		}
		if !strings.Contains(deliberation.InstructionsFrom(ctx), "SINGLE_SEAT_ROUNDTABLE") || !strings.Contains(prompt, `"require_child_delegation":true`) {
			return "", errors.New("missing single-seat sub-agent requirement")
		}
		parentCalls++
		switch parentCalls {
		case 1:
			// Premature say without delegation must be rejected once when steps remain.
			return say("premature solo conclusion"), nil
		case 2:
			return `{"action":"delegate","task":"challenge the solo proposal"}`, nil
		default:
			if !strings.Contains(prompt, "sub-agent counter-argument") {
				return "", errors.New("parent did not receive sub-agent result")
			}
			return say("synthesized conclusion after sub-agent check"), nil
		}
	}, testSettings)
	if err != nil {
		t.Fatal(err)
	}
	created, err := e.CreateConfigured("Solo roundtable check", realDir(), []Member{
		{Model: "codex/gpt-6.2", Source: "codex", Label: "GPT-6.2"},
	}, "review")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.StartRound(created.ID, "", "", 0, RoundOptions{
		Preset: "review", Phase: "proposal", RequireSubagent: true,
	}); err != nil {
		t.Fatal(err)
	}
	got := settled(t, e, created.ID)
	turn := got.Rounds[0].Turns[0]
	if got.Status != "ready" || parentCalls != 3 || len(turn.Children) != 1 || turn.Children[0].Status != "done" || turn.Text != "synthesized conclusion after sub-agent check" {
		t.Fatalf("single-seat sub-agent delegation failed: calls=%d status=%s turn=%+v", parentCalls, got.Status, turn)
	}

	// With MaxSteps == 2, rejecting say at step 0 would leave only 1 step (not enough for delegate + say),
	// so the engine still sends the instruction but accepts a direct say without exhausting steps.
	twoStepCalls := 0
	twoStepEngine, err := New(realDir(), func(ctx context.Context, _, _, _, _ string) (string, error) {
		if !strings.Contains(deliberation.InstructionsFrom(ctx), "SINGLE_SEAT_ROUNDTABLE") {
			return "", errors.New("expected SINGLE_SEAT_ROUNDTABLE instruction at MaxSteps=2")
		}
		twoStepCalls++
		return say("completed within two-step ceiling"), nil
	}, func() Settings {
		s := testSettings()
		s.MaxSteps = 2
		return s
	})
	if err != nil {
		t.Fatal(err)
	}
	tight, err := twoStepEngine.CreateConfigured("Tight step budget", realDir(), []Member{
		{Model: "codex/gpt-6.2", Source: "codex", Label: "GPT-6.2"},
	}, "review")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = twoStepEngine.StartRound(tight.ID, "", "", 0, RoundOptions{
		Preset: "review", Phase: "proposal", RequireSubagent: true,
	}); err != nil {
		t.Fatal(err)
	}
	tightSettled := settled(t, twoStepEngine, tight.ID)
	if tightSettled.Status != "ready" || twoStepCalls != 1 || tightSettled.Rounds[0].Turns[0].Text != "completed within two-step ceiling" {
		t.Fatalf("MaxSteps=2 blocked completion: calls=%d session=%+v", twoStepCalls, tightSettled)
	}
}

func TestSingleSeatRoundtableRejectsSayAfterInvalidDelegate(t *testing.T) {
	var steps int
	e, project := engine(t, func(_ context.Context, _, _, prompt, _ string) (string, error) {
		if strings.HasPrefix(prompt, "PRIVATE TASK:") {
			if strings.Contains(prompt, `"require_child_delegation":true`) {
				return "", errors.New("private child was asked to delegate")
			}
			return say("independent review"), nil
		}
		steps++
		switch steps {
		case 1:
			return `{"action":"delegate","task":" "}`, nil
		case 2:
			return say("unreviewed"), nil
		case 3:
			return `{"action":"delegate","task":"review the conclusion"}`, nil
		default:
			return say("reviewed"), nil
		}
	})
	created, err := e.CreateConfigured("Check a proposal", project, []Member{{Model: "codex/test"}}, "review")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.StartRound(created.ID, "", "", 0, RoundOptions{RequireSubagent: true}); err != nil {
		t.Fatal(err)
	}
	turn := settled(t, e, created.ID).Rounds[0].Turns[0]
	if turn.Status != "done" || turn.Text != "reviewed" || len(turn.Children) != 1 || turn.Children[0].Status != "done" {
		t.Fatalf("an invalid delegate must not satisfy the requirement: %+v", turn)
	}
}

func TestSingleSeatRoundtableKeepsRejectedSayOutOfContext(t *testing.T) {
	var steps int
	firstStatement := strings.Repeat("Unreviewed idea. ", 1500)
	e, project := engine(t, func(_ context.Context, _, _, prompt, _ string) (string, error) {
		if strings.HasPrefix(prompt, "PRIVATE TASK:") {
			return say("independent review"), nil
		}
		steps++
		switch steps {
		case 1:
			return say(firstStatement), nil
		case 2:
			return `{"action":"delegate","task":"review the conclusion"}`, nil
		default:
			return say("reviewed within budget"), nil
		}
	})
	e.settings = func() Settings {
		s := testSettings()
		s.ToolBudget = &ToolBudget{MaxCalls: 1, ContextChars: 16_000, TotalResults: 1000, PerResult: 1000}
		return s
	}
	created, err := e.CreateConfigured("Check a proposal", project, []Member{{Model: "codex/test"}}, "review")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.StartRound(created.ID, "", "", 0, RoundOptions{RequireSubagent: true}); err != nil {
		t.Fatal(err)
	}
	turn := settled(t, e, created.ID).Rounds[0].Turns[0]
	if turn.Status != "done" || turn.Text != "reviewed within budget" || len(turn.Children) != 1 {
		t.Fatalf("the rejected statement should not exhaust context: status=%s text=%q error=%s", turn.Status, turn.Text, turn.Error)
	}
}

func TestSingleSeatRoundtableLeavesRoomForPublicStatement(t *testing.T) {
	var baseContextSize int
	e, project := engine(t, func(ctx context.Context, _, _, prompt, _ string) (string, error) {
		instructions := deliberation.InstructionsFrom(ctx)
		if strings.Contains(instructions, "SINGLE_SEAT_ROUNDTABLE") || strings.Contains(prompt, `"require_child_delegation":true`) {
			return "", errors.New("private review overruns the available context")
		}
		baseContextSize = utf8.RuneCountInString(instructions) + utf8.RuneCountInString(prompt)
		return say("public statement"), nil
	})
	for _, requireSubagent := range []bool{false, true} {
		if requireSubagent {
			budget := baseContextSize + 32
			e.settings = func() Settings {
				s := testSettings()
				s.ToolBudget = &ToolBudget{MaxCalls: 1, ContextChars: budget, TotalResults: 1000, PerResult: 1000}
				return s
			}
		}
		created, err := e.CreateConfigured("Check a proposal", project, []Member{{Model: "codex/test"}}, "review")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = e.StartRound(created.ID, "", "", 0, RoundOptions{RequireSubagent: requireSubagent}); err != nil {
			t.Fatal(err)
		}
		turn := settled(t, e, created.ID).Rounds[0].Turns[0]
		if turn.Status != "done" || turn.Text != "public statement" || len(turn.Children) != 0 {
			t.Fatalf("public statement should fit with requireSubagent=%t: %+v", requireSubagent, turn)
		}
	}
}

func TestSingleSeatRoundtableFitsLongPrivateResultBeforePublicStatement(t *testing.T) {
	const childPrefix = "Independent evidence: "
	childText := childPrefix + strings.Repeat(`界 < & " `, 200)
	var baseContextSize, parentCalls int
	var requireSubagent bool
	e, project := engine(t, func(ctx context.Context, _, _, prompt, _ string) (string, error) {
		if strings.HasPrefix(prompt, "PRIVATE TASK:") {
			return say(childText), nil
		}
		if !requireSubagent {
			baseContextSize = utf8.RuneCountInString(deliberation.InstructionsFrom(ctx)) + utf8.RuneCountInString(prompt)
			return say("public baseline"), nil
		}
		parentCalls++
		switch parentCalls {
		case 1:
			return say("premature conclusion"), nil
		case 2:
			return `{"action":"delegate","task":"check the conclusion"}`, nil
		default:
			if !strings.Contains(prompt, `"action":"delegate"`) || !strings.Contains(prompt, childPrefix) || !strings.Contains(prompt, `"truncated":true`) {
				return "", errors.New("parent did not receive a bounded private child result")
			}
			return say("public conclusion after private review"), nil
		}
	})
	for _, usePrivateReview := range []bool{false, true} {
		requireSubagent = usePrivateReview
		if requireSubagent {
			limit := baseContextSize + 660
			e.settings = func() Settings {
				s := testSettings()
				s.ToolBudget = &ToolBudget{MaxCalls: 1, ContextChars: limit, TotalResults: 5000, PerResult: 5000}
				return s
			}
		}
		created, err := e.CreateConfigured("Check a proposal", project, []Member{{Model: "codex/test"}}, "review")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := e.StartRound(created.ID, "", "", 0, RoundOptions{RequireSubagent: requireSubagent}); err != nil {
			t.Fatal(err)
		}
		turn := settled(t, e, created.ID).Rounds[0].Turns[0]
		if turn.Status != "done" {
			t.Fatalf("requireSubagent=%t: status=%s error=%s", requireSubagent, turn.Status, turn.Error)
		}
		if requireSubagent && (parentCalls != 3 || turn.Text != "public conclusion after private review" || len(turn.Children) != 1 || turn.Children[0].Text != childText) {
			t.Fatalf("bounded feedback altered the completed public or private record: parentCalls=%d status=%s children=%d", parentCalls, turn.Status, len(turn.Children))
		}
	}
}

func TestCompactPrivateReviewPromptKeepsOrdinaryHistoryAndExplainsOmittedFeedback(t *testing.T) {
	ctx := deliberation.WithInstructions(context.Background(), "Finish with say.")
	const base = "CONTEXT:\n{}"
	ordinary := map[string]any{"action": action{Action: "read"}, "result": "ordinary evidence"}
	private := map[string]any{"action": action{Action: "delegate"}, "ok": false, "error": strings.Repeat("private child error", 100)}
	history := []map[string]any{ordinary, private}
	withoutReview := actionPrompt(base, 1, history[:1])
	budget := &runningToolBudget{settings: &ToolBudget{ContextChars: contextSize(ctx, withoutReview)}}
	privateReviewHistory := map[int]bool{1: true}
	if got := compactPrivateReviewPrompt(ctx, budget, base, 1, history, privateReviewHistory); got != withoutReview {
		t.Fatalf("expected to retain just the ordinary history, got %s", got)
	}
	budget.settings.ContextChars += 120
	prompt := compactPrivateReviewPrompt(ctx, budget, base, 1, history, privateReviewHistory)
	if !strings.Contains(prompt, "ordinary evidence") || !strings.Contains(prompt, `"action":"delegate"`) ||
		!strings.Contains(prompt, `"reason":"context budget"`) || !strings.Contains(prompt, `"result_omitted":true`) {
		t.Fatalf("expected an omission notice identifying private delegation and the budget, got %s", prompt)
	}
}
