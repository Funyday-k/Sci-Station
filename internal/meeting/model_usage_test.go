package meeting

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"scistation.local/desktop/internal/gateway"
	"scistation.local/desktop/internal/usage"
	"scistation.local/desktop/internal/workspace"
)

func testUsageAttempt(invocation, suffix, status string, tokens int64) gateway.AttemptRecord {
	return gateway.AttemptRecord{
		AttemptID: invocation + "-" + suffix, InvocationID: invocation, ProfileID: "fixture",
		RequestedModel: "fixture-model", ServedModel: "fixture-model", Protocol: "chat", Status: status,
		Usage: map[string]any{"total_tokens": tokens},
	}
}

func TestMeetingUsagePersistsAcrossChildFallbackAndReportRetry(t *testing.T) {
	authorCalls, reportReviews, sequence := 0, 0, 0
	model := func(ctx context.Context, seat, _, prompt, _ string) (string, error) {
		return TrackModelUsage(ctx, func() (gateway.InvocationResult, error) {
			sequence++
			invocation := fmt.Sprintf("meeting-invocation-%d", sequence)
			result := gateway.InvocationResult{InvocationID: invocation, Status: "completed"}
			var tokens int64
			var err error
			switch {
			case strings.HasPrefix(prompt, "PRIVATE TASK:"):
				result.Text, tokens = say("private child feedback"), 7
			case strings.HasPrefix(prompt, "CONTEXT:") && seat == "member-1":
				authorCalls++
				switch authorCalls {
				case 1:
					result.Attempts = append(result.Attempts, testUsageAttempt(invocation, "fallback", "failed", 3))
					result.Text, tokens = "This is not structured JSON.", 8
				case 2:
					result.Text, tokens = `{"action":"delegate","task":"Review the pilot proposal."}`, 10
				case 3:
					result.Text, tokens = say("I propose a limited pilot."), 130
				default:
					return result, fmt.Errorf("unexpected author call %d", authorCalls)
				}
			case strings.HasPrefix(prompt, "CONTEXT:") && seat == "member-2":
				result.Text, tokens = say("I prefer to wait."), 40
			default:
				var p struct{ Stage string }
				if err := json.Unmarshal([]byte(prompt), &p); err != nil {
					return result, err
				}
				switch p.Stage {
				case "drafting":
					result.Text, tokens = draftReply, 20
				case "reviewing":
					reportReviews++
					if reportReviews == 1 {
						result.Status, tokens, err = "failed", 15, errors.New("fixture reviewer interrupted")
					} else {
						result.Text, tokens = reviewedReply, 30
					}
				case "revising":
					result.Text, tokens = finalReply, 25
				default:
					return result, fmt.Errorf("unexpected report stage %q", p.Stage)
				}
			}
			result.Attempts = append(result.Attempts, testUsageAttempt(invocation, "last", result.Status, tokens))
			return result, err
		})
	}
	e, project := engine(t, model)
	s, err := createTestMeeting(e, "Assess the pilot", project, "writer", "reviewer")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.Start(s.ID, "", "", 0); err != nil {
		t.Fatal(err)
	}
	s = settled(t, e, s.ID)
	if s.Status != "ready" {
		t.Fatalf("round did not settle successfully: %+v", s.Rounds)
	}
	if err := e.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(e.dir, model, testSettings)
	if err != nil {
		t.Fatal(err)
	}
	s, err = reopened.Stored(s.ID)
	if err != nil {
		t.Fatal(err)
	}
	r := &s.Rounds[0]
	assertUsage(t, r.Usage, 198, 6, 0)
	assertUsage(t, r.Turns[0].Usage, 158, 5, 0)
	if len(r.Turns[0].Children) != 1 {
		t.Fatalf("child was not persisted: %+v", r.Turns[0])
	}
	assertUsage(t, r.Turns[0].Children[0].Usage, 7, 1, 0)
	if r.Turns[0].Usage.Calls[0].Attempts[0].Status != "failed" ||
		r.Usage.BySeat["member-1"].TotalTokens != 158 || r.Usage.BySeat["member-2"].TotalTokens != 40 {
		t.Fatalf("round's fallback or per-seat usage was lost: %+v", r.Usage)
	}
	if _, err = reopened.ChangeReport(s.ID, reportAction(s, "finish")); err != nil {
		t.Fatal(err)
	}
	s = reportSettled(t, reopened, s.ID)
	if s.Report.Status != "failed" {
		t.Fatalf("report should be waiting for an explicit retry: %+v", s.Report)
	}
	assertUsage(t, s.Report.Usage, 35, 2, 0)
	if _, err = reopened.ChangeReport(s.ID, reportAction(s, "retry")); err != nil {
		t.Fatal(err)
	}
	s = reportSettled(t, reopened, s.ID)
	if s.Report.Status != "ready" {
		t.Fatalf("report did not finish: %+v", s.Report)
	}
	if err = reopened.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	archived, err := New(e.dir, model, testSettings)
	if err != nil {
		t.Fatal(err)
	}
	s, err = archived.Stored(s.ID)
	if err != nil {
		t.Fatal(err)
	}
	assertUsage(t, s.Usage, 288, 10, 0)
	assertUsage(t, s.Report.Usage, 90, 4, 0)
	assertUsage(t, s.Rounds[0].Usage, 198, 6, 0)
	if s.Usage.BySeat["member-1"].TotalTokens != 203 || s.Usage.BySeat["member-2"].TotalTokens != 85 ||
		s.Report.Usage.Calls[1].Attempts[0].Status != "failed" || len(s.Usage.Calls) != 0 {
		t.Fatalf("session did not derive its per-seat rollup from the owned attempts: %+v", s.Usage)
	}
	attempts, unmeasured := s.UsageEvidence()
	if len(attempts) != 10 || unmeasured != 0 || sequence != 9 {
		t.Fatalf("unexpected usage evidence after reopening: %d attempts, %d gaps, %d invocations", len(attempts), unmeasured, sequence)
	}
}

func TestMeetingUsagePersistsCancelledAttemptAndNeverDispatchedSeat(t *testing.T) {
	started := make(chan struct{})
	model := func(ctx context.Context, _, _, _, _ string) (string, error) {
		return TrackModelUsage(ctx, func() (gateway.InvocationResult, error) {
			close(started)
			<-ctx.Done()
			const invocation = "cancelled-meeting-invocation"
			return gateway.InvocationResult{
				InvocationID: invocation, Status: "cancelled",
				Attempts: []gateway.AttemptRecord{testUsageAttempt(invocation, "last", "cancelled", 4)},
			}, ctx.Err()
		})
	}
	e, project := engine(t, model)
	s, err := createTestMeeting(e, "Cancel a partial stream", project, "main", "peer")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.Start(s.ID, "", "", 0); err != nil {
		t.Fatal(err)
	}
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("model was not dispatched")
	}
	pending, err := e.Stored(s.ID)
	if err != nil {
		t.Fatal(err)
	}
	assertUsage(t, pending.Usage, 0, 0, 1)
	if _, err = e.Cancel(s.ID); err != nil {
		t.Fatal(err)
	}
	s = settled(t, e, s.ID)
	assertUsage(t, s.Usage, 4, 1, 0)
	r := s.Rounds[0]
	if r.Turns[0].Usage.Calls[0].Attempts[0].Status != "cancelled" || r.Turns[1].Usage != nil {
		t.Fatalf("cancellation affected the wrong seat: %+v", r.Turns)
	}
}

func TestMeetingUsagePersistsFailedTitleWithoutTurningNoDispatchIntoAnAttempt(t *testing.T) {
	var calls int
	model := func(ctx context.Context, _, _, _, _ string) (string, error) {
		return TrackModelUsage(ctx, func() (gateway.InvocationResult, error) {
			calls++
			const invocation = "title-usage-failure"
			if calls == 1 {
				return gateway.InvocationResult{
					InvocationID: invocation, Status: "failed",
					Attempts: []gateway.AttemptRecord{testUsageAttempt(invocation, "last", "failed", 9)},
				}, errors.New("fixture sent a usage event followed by an error")
			}
			return gateway.InvocationResult{
				InvocationID: "title-selection-rejected", Status: "rejected",
			}, errors.New("fixture rejected before dispatch")
		})
	}
	e, project := engine(t, model)
	s, err := createTestMeeting(e, "Record a failed title request", project, "main")
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := e.GenerateTitle(context.Background(), s.ID); err == nil {
			t.Fatal("failed title did not return an error")
		}
	}
	s, err = e.Stored(s.ID)
	if err != nil {
		t.Fatal(err)
	}
	assertUsage(t, s.Usage, 9, 1, 0)
	if s.Title != "" || len(s.Rounds) != 0 || len(s.Usage.Calls) != 2 ||
		len(s.Usage.Calls[1].Attempts) != 0 || s.Usage.BySeat["member-1"].TotalTokens != 9 {
		t.Fatalf("pre-round accounting is incorrect: %+v", s.Usage)
	}
}

func TestMeetingUsagePreparationCanBeCancelledWhileStoreIsLocked(t *testing.T) {
	preparing := make(chan struct{})
	dispatched := make(chan struct{}, 1)
	model := func(ctx context.Context, _, _, _, _ string) (string, error) {
		close(preparing)
		return TrackModelUsage(ctx, func() (gateway.InvocationResult, error) {
			dispatched <- struct{}{}
			return gateway.InvocationResult{}, nil
		})
	}
	e, project := engine(t, model)
	s, err := createTestMeeting(e, "Cancel before model dispatch", project, "main")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	e.mu.Lock()
	defer e.mu.Unlock()
	result := make(chan error, 1)
	go func() {
		_, err := e.invoke(ctx, s.Seats[0], "main", "title prompt", testSettings(), usageTarget{
			sessionID: s.ID, purpose: callTitle,
		})
		result <- err
	}()
	select {
	case <-preparing:
	case <-time.After(time.Second):
		t.Fatal("title did not reach usage preparation")
	}
	cancel()
	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("preparation returned %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("cancelled title waited for the locked store")
	}
	select {
	case <-dispatched:
		t.Fatal("cancelled invocation was dispatched")
	default:
	}
}

func TestMeetingUsageStopsRoundAfterChildSaveFailure(t *testing.T) {
	var parentCalls int
	model := func(_ context.Context, _, _, prompt, _ string) (string, error) {
		if strings.HasPrefix(prompt, "PRIVATE TASK:") {
			return "", errSaveModelUsage
		}
		parentCalls++
		if parentCalls > 1 {
			return say("The parent continued after a usage save failure."), nil
		}
		return `{"action":"delegate","task":"Inspect the proposal."}`, nil
	}
	e, project := engine(t, model)
	s, err := createTestMeeting(e, "Check the proposal", project, "main", "peer")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.Start(s.ID, "", "", 0); err != nil {
		t.Fatal(err)
	}
	s = settled(t, e, s.ID)
	if err = e.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	turn := s.Rounds[0].Turns[0]
	if parentCalls != 1 || turn.Status != "error" || !strings.Contains(turn.Error, errSaveModelUsage.Error()) ||
		s.Rounds[0].Turns[1].StartedAt != "" {
		t.Fatalf("usage save failure did not stop the seat: calls=%d %+v", parentCalls, turn)
	}
}

func TestMeetingUsageFailedSaveCanRetrySameAttempt(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("fixture relies on a non-root POSIX directory write refusal")
	}
	e, project := engine(t, legacyUsageModel)
	s, err := createTestMeeting(e, "Test an interrupted usage save", project, "main")
	if err != nil {
		t.Fatal(err)
	}
	target := usageTarget{sessionID: s.ID, purpose: callTitle}
	call := ModelCall{ID: "local-call", Seat: "member-1", Purpose: callTitle, Status: "pending"}
	if err := e.saveModelCall(context.Background(), target, call); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(e.dir, s.ID+".json")
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(e.dir, 0500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(e.dir, 0700) })
	call.Status = "completed"
	call.Attempts = []usage.Attempt{usage.Normalize(testUsageAttempt("saved-invocation", "last", "completed", 12))}
	if err := e.saveModelCall(context.Background(), target, call); !errors.Is(err, errSaveModelUsage) {
		t.Fatalf("expected write refusal, got %v", err)
	}
	if after, err := os.ReadFile(path); err != nil || string(before) != string(after) {
		t.Fatalf("failed save replaced the original file: %v", err)
	}
	if err := os.Chmod(e.dir, 0700); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := e.saveModelCall(context.Background(), target, call); err != nil {
			t.Fatal(err)
		}
	}
	s, err = e.Stored(s.ID)
	if err != nil {
		t.Fatal(err)
	}
	assertUsage(t, s.Usage, 12, 1, 0)
	if len(s.Usage.Calls) != 1 || len(s.Usage.Calls[0].Attempts) != 1 {
		t.Fatalf("the retry duplicated the stored attempt: %+v", s.Usage)
	}
}

func TestMeetingUsageDeferredEvidenceSurvivesAnOutage(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("fixture relies on a non-root POSIX directory write refusal")
	}
	for _, recovery := range []string{"get", "shutdown", "reset"} {
		t.Run(recovery, func(t *testing.T) {
			var e *Engine
			var calls int
			model := func(ctx context.Context, _, _, _, _ string) (string, error) {
				return TrackModelUsage(ctx, func() (gateway.InvocationResult, error) {
					calls++
					if err := os.Chmod(e.dir, 0500); err != nil {
						t.Error(err)
					}
					const invocation = "deferred-title-usage"
					return gateway.InvocationResult{
						InvocationID: invocation, Status: "completed", Text: "Test outage recovery",
						Attempts: []gateway.AttemptRecord{testUsageAttempt(invocation, "last", "completed", 31)},
					}, nil
				})
			}
			var project string
			e, project = engine(t, model)
			t.Cleanup(func() { _ = os.Chmod(e.dir, 0700) })
			const projectID = "usage-outage"
			e.SetProjectAccess(func(_ string, use func(*os.Root) error) error {
				return workspace.WithProjectRoot(project, use)
			})
			s, err := createScopedTestMeeting(e, "Test an outage", ProjectScope{ID: projectID, Directory: project}, nil, "main")
			if err != nil {
				t.Fatal(err)
			}
			sibling, err := createScopedTestMeeting(e, "Other session", ProjectScope{Global: true}, nil, "main")
			if err != nil {
				t.Fatal(err)
			}
			if _, err := e.GenerateTitle(context.Background(), s.ID); !errors.Is(err, errSaveModelUsage) {
				t.Fatalf("outage did not block all terminal saves: %v", err)
			}
			if err := os.Chmod(e.dir, 0700); err != nil {
				t.Fatal(err)
			}
			s, err = e.Stored(s.ID)
			if err != nil {
				t.Fatal(err)
			}
			assertUsage(t, s.Usage, 0, 0, 1)
			if !e.usageRetries.pending(s.ID) {
				t.Fatal("terminal attempt was not retained")
			}
			switch recovery {
			case "get":
				s, err = e.Get(s.ID)
				if err != nil {
					t.Fatal(err)
				}
				assertUsage(t, s.Usage, 31, 1, 0)
			case "reset":
				if err := e.ResetProjectSessions(projectID, func() error { return nil }); err != nil {
					t.Fatal(err)
				}
				if e.usageRetries.pending(s.ID) {
					t.Fatal("reset retained the deleted session's retry")
				}
			}
			if err := e.Shutdown(context.Background()); err != nil {
				t.Fatal(err)
			}
			reopened, err := New(e.dir, legacyUsageModel, testSettings)
			if err != nil {
				t.Fatal(err)
			}
			archived, err := reopened.Stored(s.ID)
			if recovery == "reset" {
				if !errors.Is(err, os.ErrNotExist) {
					t.Fatalf("deleted session was recreated: %v", err)
				}
			} else {
				if err != nil {
					t.Fatal(err)
				}
				assertUsage(t, archived.Usage, 31, 1, 0)
				if archived.Title != "" || len(archived.Usage.Calls) != 1 {
					t.Fatalf("recovery replayed the original operation: %+v", archived)
				}
			}
			other, err := reopened.Stored(sibling.ID)
			if err != nil || other.Usage != nil || calls != 1 {
				t.Fatalf("retry affected another session or invoked the model again: calls=%d, error=%v", calls, err)
			}
		})
	}
}

func TestMeetingUsageRetainsLegacyAndUnrecognizedMetadata(t *testing.T) {
	e, project := engine(t, legacyUsageModel)
	s := reportFixture(t, e, project, "writer", "reviewer")
	path := filepath.Join(e.dir, s.ID+".json")
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := New(e.dir, legacyUsageModel, testSettings)
	if err != nil {
		t.Fatal(err)
	}
	s, err = reopened.Get(s.ID)
	if err != nil {
		t.Fatal(err)
	}
	if s.Usage != nil || s.Rounds[0].Usage != nil || s.Rounds[0].Turns[0].Usage != nil ||
		s.UsageSummary().TokenCoverageGaps != 2 {
		t.Fatalf("legacy usage was fabricated: %+v", s)
	}
	if after, err := os.ReadFile(path); err != nil || string(before) != string(after) {
		t.Fatalf("opening a legacy session modified it: %v", err)
	}

	for _, version := range []int{1, 2} {
		t.Run(fmt.Sprint(version), func(t *testing.T) {
			var modelUsage ModelUsage
			if err := json.Unmarshal([]byte(fmt.Sprintf(`{"schema_version":%d,"example_extension":{"kind":"fixture"}}`, version)), &modelUsage); err != nil {
				t.Fatal(err)
			}
			s.Usage = &modelUsage
			if err := reopened.locked(func() error { return reopened.save(s) }); err != nil {
				t.Fatal(err)
			}
			loaded, err := reopened.Stored(s.ID)
			if err != nil {
				t.Fatal(err)
			}
			if err := reopened.locked(func() error { return reopened.save(loaded) }); err != nil {
				t.Fatal(err)
			}
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			var onDisk struct{ Usage map[string]any }
			if err := json.Unmarshal(data, &onDisk); err != nil {
				t.Fatal(err)
			}
			if onDisk.Usage["schema_version"] != float64(version) || onDisk.Usage["example_extension"] == nil {
				t.Fatalf("usage extension was overwritten: %v", onDisk.Usage)
			}
		})
	}
}

func legacyUsageModel(context.Context, string, string, string, string) (string, error) {
	return "", errors.New("the fixture must not invoke a model")
}

func assertUsage(t *testing.T, got *ModelUsage, wantTokens int64, wantAttempts, wantGaps int) {
	t.Helper()
	if got == nil || got.SchemaVersion != modelUsageVersion || got.Summary.TotalTokens != wantTokens ||
		got.Summary.AttemptCount != wantAttempts || got.Summary.TokenCoverageGaps != wantGaps {
		t.Fatalf("usage = %+v, want %d tokens from %d attempts and %d gaps", got, wantTokens, wantAttempts, wantGaps)
	}
}
