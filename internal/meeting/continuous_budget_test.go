package meeting

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"scistation.local/desktop/internal/deliberation"
	"scistation.local/desktop/internal/gateway"
	"scistation.local/desktop/internal/usage"
)

func recordBudgetTestUsage(ctx context.Context, count int, status string) {
	id, attemptID := rand.Text(), rand.Text()
	var counts map[string]any
	if count >= 0 {
		counts = map[string]any{"prompt_tokens": json.Number(strconv.Itoa(count)), "completion_tokens": json.Number("0")}
	}
	RecordModelUsage(ctx, gateway.InvocationResult{
		Status: status, InvocationID: id,
		Attempts: []gateway.AttemptRecord{{
			AttemptID: attemptID, InvocationID: id, ProfileID: "fixture-profile",
			RequestedModel: "fixture-model", Protocol: "chat", Status: status, Usage: counts,
		}},
	})
}

func budgetTestTurnRound(prompt string) (int, error) {
	data, err := continuousTestPromptContext(prompt)
	if err != nil {
		return 0, err
	}
	n, ok := data["round"].(float64)
	if !ok || n < 1 {
		return 0, fmt.Errorf("seat request has invalid round %v", data["round"])
	}
	return int(n), nil
}

func budgetTestVerdict(number, completeAfter int) string {
	decision := "continue"
	if number >= completeAfter {
		decision = "complete"
	}
	return fmt.Sprintf(`{"decision":%q,"reason":"Evidence checked.","next":"Check the next phase.","progress":true,"evidence":[{"id":"R%d-T1","quote":"Evidence from round %d."}]}`, decision, number, number)
}

func TestContinuousTokenBudgetPersistsCheckpointAndResumes(t *testing.T) {
	const direction = "Use the original evidence criterion."
	var seats, reviews, summaries atomic.Int32
	e, project := engine(t, func(ctx context.Context, _, _, prompt, _ string) (string, error) {
		instructions := deliberation.InstructionsFrom(ctx)
		switch {
		case strings.Contains(instructions, "CONTINUOUS_REVIEW"):
			reviews.Add(1)
			recordBudgetTestUsage(ctx, 10, "completed")
			number, err := continuousTestReviewRound(prompt)
			if err != nil {
				return "", err
			}
			if number == 3 && !strings.Contains(prompt, fmt.Sprintf(`"host_direction":%q`, direction)) {
				return "", errors.New("resumed review lost the original host direction")
			}
			return budgetTestVerdict(number, 3), nil
		case strings.Contains(instructions, "CONTINUOUS_SUMMARY"):
			summaries.Add(1)
			recordBudgetTestUsage(ctx, 7, "completed")
			return `{"items":[{"text":"Prior evidence is recorded.","quote_id":"n1.1"}]}`, nil
		default:
			seats.Add(1)
			recordBudgetTestUsage(ctx, 20, "completed")
			number, err := budgetTestTurnRound(prompt)
			if err != nil {
				return "", err
			}
			return say(fmt.Sprintf("Evidence from round %d.", number)), nil
		}
	})
	s, err := createTestMeeting(e, "Check the proposal", project, "codex/main", "cursor/main")
	if err != nil {
		t.Fatal(err)
	}
	opts := RoundOptions{Preset: "review", Continuous: &ContinuousConfig{MaxRounds: 4, SummaryEvery: 2, MaxTokensBudget: 107}}
	if _, err = e.StartRound(s.ID, direction, "", 0, opts); err != nil {
		t.Fatal(err)
	}
	paused := settled(t, e, s.ID)
	if len(paused.Rounds) != 2 || paused.Continuous.Status != "paused" || paused.Continuous.Reason != tokenBudgetReached || paused.Continuous.SettledRound != 2 {
		t.Fatalf("expected a budget boundary after round two, got %d rounds and %+v", len(paused.Rounds), paused.Continuous)
	}
	if got := paused.Rounds[0].UsageSummary(); got.TotalTokens != 50 || !got.TokenCoverageComplete() {
		t.Fatalf("round one usage = %+v", got)
	}
	if got := paused.Rounds[1].UsageSummary(); got.TotalTokens != 57 || !got.TokenCoverageComplete() {
		t.Fatalf("round two usage = %+v", got)
	}
	if cp := paused.Continuous.Checkpoint; cp == nil || cp.ThroughRound != 1 || paused.Rounds[1].Checkpoint == nil {
		t.Fatalf("budget pause did not retain the summary checkpoint: %+v", cp)
	}
	if seats.Load() != 4 || reviews.Load() != 2 || summaries.Load() != 1 {
		t.Fatalf("work continued past the pause: seats=%d reviews=%d summaries=%d", seats.Load(), reviews.Load(), summaries.Load())
	}
	if err = e.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(e.dir, e.call, testSettings)
	if err != nil {
		t.Fatal(err)
	}
	saved, err := reopened.Get(s.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(saved.Rounds) != 2 || saved.Continuous.Reason != tokenBudgetReached || saved.Continuous.Checkpoint == nil {
		t.Fatalf("reopen lost the boundary: %d rounds, %+v", len(saved.Rounds), saved.Continuous)
	}
	if _, err = reopened.StartRound(s.ID, "", "", 2, opts); err != nil {
		t.Fatal(err)
	}
	finished := settled(t, reopened, s.ID)
	if len(finished.Rounds) != 3 || finished.Continuous.Status != "completed" || finished.Rounds[2].Phase != "synthesis" ||
		finished.Continuous.StartRound != 3 || finished.Continuous.Checkpoint == nil {
		t.Fatalf("resume did not advance the saved plan: %d rounds, %+v", len(finished.Rounds), finished.Continuous)
	}
	if seats.Load() != 5 || reviews.Load() != 3 || summaries.Load() != 1 {
		t.Fatalf("resume duplicated work: seats=%d reviews=%d summaries=%d", seats.Load(), reviews.Load(), summaries.Load())
	}
}

func TestContinuousTokenBudgetPausesForMissingUsage(t *testing.T) {
	e, project := engine(t, func(ctx context.Context, _, _, prompt, _ string) (string, error) {
		if strings.Contains(deliberation.InstructionsFrom(ctx), "CONTINUOUS_REVIEW") {
			number, err := continuousTestReviewRound(prompt)
			if err != nil {
				return "", err
			}
			tokens := 10
			if number == 3 {
				tokens = -1
			}
			recordBudgetTestUsage(ctx, tokens, "completed")
			return budgetTestVerdict(number, 4), nil
		}
		number, err := budgetTestTurnRound(prompt)
		if err != nil {
			return "", err
		}
		if number > 1 {
			recordBudgetTestUsage(ctx, 20, "completed")
		}
		return say(fmt.Sprintf("Evidence from round %d.", number)), nil
	})
	s, err := createTestMeeting(e, "Check the proposal", project, "codex/main")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.Start(s.ID, "", "", 0); err != nil {
		t.Fatal(err)
	}
	settled(t, e, s.ID)
	opts := RoundOptions{Preset: "work", Continuous: &ContinuousConfig{MaxRounds: 4, MaxTokensBudget: 60}}
	if _, err = e.StartRound(s.ID, "", "", 1, opts); err != nil {
		t.Fatal(err)
	}
	paused := settled(t, e, s.ID)
	if len(paused.Rounds) != 3 || paused.Continuous.Reason != tokenBudgetUnmeasurable || paused.Continuous.Status != "paused" {
		t.Fatalf("only missing usage in the current window should pause it: %d rounds, %+v", len(paused.Rounds), paused.Continuous)
	}
	if got := paused.Rounds[2].UsageSummary(); got.TotalTokens != 20 || got.TokenCoverageComplete() {
		t.Fatalf("partial usage = %+v", got)
	}
	if err = e.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(e.dir, e.call, testSettings)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = reopened.StartRound(s.ID, "", "", 3, opts); err != nil {
		t.Fatal(err)
	}
	finished := settled(t, reopened, s.ID)
	if len(finished.Rounds) != 4 || finished.Continuous.Status != "completed" || finished.Continuous.StartRound != 4 {
		t.Fatalf("confirmation should start a fresh budget window: %d rounds, %+v", len(finished.Rounds), finished.Continuous)
	}
}

func TestContinuousTokenBudgetRecoversAnInterruptedBoundary(t *testing.T) {
	e, project := engine(t, func(ctx context.Context, _, _, prompt, _ string) (string, error) {
		if strings.Contains(deliberation.InstructionsFrom(ctx), "CONTINUOUS_REVIEW") {
			recordBudgetTestUsage(ctx, 10, "completed")
			return budgetTestVerdict(1, 2), nil
		}
		recordBudgetTestUsage(ctx, 20, "completed")
		return say("Evidence from round 1."), nil
	})
	s, err := createTestMeeting(e, "Check the proposal", project, "codex/main")
	if err != nil {
		t.Fatal(err)
	}
	opts := RoundOptions{Preset: "work", Continuous: &ContinuousConfig{MaxRounds: 3, MaxTokensBudget: 30}}
	if _, err = e.StartRound(s.ID, "", "", 0, opts); err != nil {
		t.Fatal(err)
	}
	paused := settled(t, e, s.ID)
	if paused.Continuous.Reason != tokenBudgetReached || len(paused.Rounds) != 1 {
		t.Fatalf("test did not produce a settled budget boundary: %+v", paused.Continuous)
	}
	if err = e.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	// Recreate the archived boundary after review usage was saved but before
	// the final pause was published. No worker or lease survives the restart.
	paused.Status, paused.Continuous.Status, paused.Continuous.Stage, paused.Continuous.Reason = "running", "active", "review", "Evidence checked."
	paused.Events = paused.Events[:len(paused.Events)-1]
	if err = e.locked(func() error { return e.save(paused) }); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(e.dir, e.call, testSettings)
	if err != nil {
		t.Fatal(err)
	}
	recovered, err := reopened.Get(s.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(recovered.Rounds) != 1 || recovered.Continuous.Reason != tokenBudgetReached || recovered.Continuous.Status != "paused" {
		t.Fatalf("recovery did not enforce the pending budget boundary: %d rounds, %+v", len(recovered.Rounds), recovered.Continuous)
	}
	var finalized int
	for _, ev := range recovered.Events {
		if ev.Type == "round_finished" {
			finalized++
		}
	}
	if finalized != 1 {
		t.Fatalf("recovery duplicated round finalization: %d", finalized)
	}
}

func TestContinuousTokenBudgetCountsEachAttemptOnceAcrossWindow(t *testing.T) {
	var tokens int64 = 20
	attempt := usage.Attempt{AttemptID: "fixture-attempt", Usage: usage.Usage{TotalTokens: &tokens}}
	record := &ModelUsage{SchemaVersion: modelUsageVersion, Calls: []ModelCall{
		{ID: "fixture-call", Status: "completed", Attempts: []usage.Attempt{attempt}},
	}}
	s := Session{
		Continuous: &ContinuousState{Status: "active", StartRound: 1, Config: ContinuousConfig{MaxTokensBudget: 21}},
		Rounds:     []Round{{Number: 1, Usage: record}, {Number: 2, Usage: record}},
	}
	if reason := s.continuousBudgetPauseReason(); reason != "" {
		t.Fatalf("duplicate attempt exhausted the budget: %q", reason)
	}
	s.Continuous.Config.MaxTokensBudget = 20
	if reason := s.continuousBudgetPauseReason(); reason != tokenBudgetReached {
		t.Fatalf("exact threshold pause reason = %q", reason)
	}
}

func TestContinuousCheckpointIsDurableBeforePlanningNextRound(t *testing.T) {
	var summarized atomic.Bool
	e, project := engine(t, func(ctx context.Context, _, _, prompt, _ string) (string, error) {
		instructions := deliberation.InstructionsFrom(ctx)
		recordBudgetTestUsage(ctx, 10, "completed")
		switch {
		case strings.Contains(instructions, "CONTINUOUS_REVIEW"):
			number, err := continuousTestReviewRound(prompt)
			if err != nil {
				return "", err
			}
			return budgetTestVerdict(number, 3), nil
		case strings.Contains(instructions, "CONTINUOUS_SUMMARY"):
			summarized.Store(true)
			return `{"items":[{"text":"Prior evidence is recorded.","quote_id":"n1.1"}]}`, nil
		default:
			number, err := budgetTestTurnRound(prompt)
			if err != nil {
				return "", err
			}
			return say(fmt.Sprintf("Evidence from round %d.", number)), nil
		}
	})
	s, err := createTestMeeting(e, "Check the proposal", project, "codex/main")
	if err != nil {
		t.Fatal(err)
	}
	const planningFailure = "fixture planning failure after saving the checkpoint"
	e.SetProjectRuleSnapshot(func(ProjectScope) (ProjectRuleSnapshot, error) {
		if !summarized.Load() {
			return ProjectRuleSnapshot{}, nil
		}
		saved, err := e.readArchive(s.ID)
		if err != nil {
			return ProjectRuleSnapshot{}, err
		}
		if len(saved.Rounds) != 2 || saved.Continuous.Checkpoint == nil || saved.Rounds[1].Checkpoint == nil {
			return ProjectRuleSnapshot{}, errors.New("checkpoint was missing before next-round planning")
		}
		return ProjectRuleSnapshot{}, errors.New(planningFailure)
	})
	opts := RoundOptions{Preset: "work", Continuous: &ContinuousConfig{MaxRounds: 4, SummaryEvery: 2, MaxTokensBudget: 100}}
	if _, err = e.StartRound(s.ID, "", "", 0, opts); err != nil {
		t.Fatal(err)
	}
	paused := settled(t, e, s.ID)
	if len(paused.Rounds) != 2 || paused.Continuous.Status != "paused" || !strings.Contains(paused.Continuous.Reason, planningFailure) {
		t.Fatalf("planning did not see the saved checkpoint: %d rounds, %+v", len(paused.Rounds), paused.Continuous)
	}
	if cp := paused.Continuous.Checkpoint; cp == nil || cp.ThroughRound != 1 {
		t.Fatalf("planning failure lost checkpoint: %+v", cp)
	}
}
