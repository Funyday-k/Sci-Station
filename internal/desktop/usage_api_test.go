package desktop

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"scistation.local/desktop/internal/gateway"
	"scistation.local/desktop/internal/meeting"
)

func TestUsageAcrossStudioAndLabAPIs(t *testing.T) {
	dir := t.TempDir()
	prefs := installStudioFixtureCatalog(t, nil, studioFixtureModel)
	const topic = "Private fixture experiment"
	const body = "Private result text"
	e, err := meeting.New(dir, func(ctx context.Context, _, _, _, _ string) (string, error) {
		return meeting.TrackModelUsage(ctx, func() (gateway.InvocationResult, error) {
			return gateway.InvocationResult{InvocationID: "invocation-1", Status: "completed",
				Text: `{"action":"say","text":"` + body + `"}`,
				Attempts: []gateway.AttemptRecord{
					{InvocationID: "invocation-1", AttemptID: "attempt-1", Protocol: "chat", Status: "failed"},
					{InvocationID: "invocation-1", AttemptID: "attempt-2", Protocol: "chat", Status: "completed",
						Usage: map[string]any{"total_tokens": 130, "cost": 0.003, "currency": "USD"}},
				}}, nil
		})
	}, prefs.meetingSettings)
	if err != nil {
		t.Fatal(err)
	}
	defer e.Shutdown(context.Background())

	api := &apiServer{prefs: prefs, meetings: e}
	handler := api.serve(8765)
	settingsRequest(t, handler, "POST", "usage", nil, 405)
	settingsRequest(t, (&apiServer{}).serve(8765), "GET", "usage", nil, 503)
	empty := scienceWorkflowDecode[meeting.WorkspaceUsage](t, settingsRequest(t, handler, "GET", "usage", nil, 200))
	if empty.SchemaVersion != 1 || empty.Summary != nil || empty.ReadableSessions != 0 {
		t.Fatalf("empty workspace: %+v", empty)
	}
	room := scienceWorkflowDecode[meeting.Session](t, settingsRequest(t, handler, "POST", "sessions", map[string]any{
		"scope": "global", "topic": topic, "members": studioFixtureMembers(studioFixtureModel), "start_agenda_draft": false,
		"continuous": map[string]int{"max_tokens_budget": 250},
	}, 201))
	if room.Continuous.Config.MaxTokensBudget != 250 {
		t.Fatal("configured budget was lost")
	}
	path := "sessions/" + room.ID
	for _, invalid := range []any{0, -1, 1.5, "10", nil, json.RawMessage("9223372036854775808")} {
		settingsRequest(t, handler, "POST", path+"/run", map[string]any{
			"expected_round": 0, "continuous": map[string]any{"max_tokens_budget": invalid},
		}, 400)
	}
	settingsRequest(t, handler, "POST", path+"/run", map[string]int{"expected_round": 0}, 202)
	for deadline := time.Now().Add(5 * time.Second); ; {
		s, err := e.Get(room.ID)
		if err != nil {
			t.Fatal(err)
		}
		if s.Status != "running" {
			if s.Status != "ready" {
				t.Fatalf("unexpected status %s", s.Status)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("fixture round did not settle")
		}
		time.Sleep(time.Millisecond)
	}
	saved := scienceWorkflowDecode[meeting.Session](t, settingsRequest(t, handler, "GET", path, nil, 200))
	audit := scienceWorkflowDecode[labRunInspection](t, labContextRequest(t, api, "GET", "runs/"+room.ID+"?scope=global&round=1", nil, 200))
	list := scienceWorkflowDecode[struct{ Sessions []meeting.Summary }](t, settingsRequest(t, handler, "GET", "sessions", nil, 200))
	for _, r := range []*meeting.UsageRollup{saved.Usage.Rollup(), saved.Rounds[0].Usage.Rollup(), list.Sessions[0].Usage, audit.Usage} {
		if r == nil || r.SchemaVersion != 1 || r.Summary.AttemptCount != 2 || r.Summary.TotalTokens != 130 ||
			r.BySeat["member-1"].TotalTokens != 130 || r.Summary.TokenCoverageGaps != 1 {
			t.Fatalf("incorrect persisted projection: %+v", r)
		}
	}

	// A restored copy of a session retains its original attempt IDs.
	saved.ID = strings.Repeat("b", 32)
	copyData, err := json.Marshal(saved)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, saved.ID+".json"), copyData, 0600); err != nil {
		t.Fatal(err)
	}
	// Reading the workspace total must not trigger recovery of this old session.
	oldID := strings.Repeat("a", 32)
	oldPath := filepath.Join(dir, oldID+".json")
	oldData := []byte(`{"id":"` + oldID + `","topic":"Private old topic","status":"running","rounds":[{"number":1,"turns":[{"seat":"old","status":"running"}]}]}`)
	if err := os.WriteFile(oldPath, oldData, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, strings.Repeat("c", 32)+".json"), []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	response := settingsRequest(t, handler, "GET", "usage", nil, 200)
	total := scienceWorkflowDecode[meeting.WorkspaceUsage](t, response)
	if total.ReadableSessions != 3 || total.SessionsWithUsage != 2 || total.UnreadableSessions != 1 || total.Summary == nil {
		t.Fatalf("incorrect workspace coverage: %+v", total)
	}
	s := total.Summary
	if s.AttemptCount != 2 || s.TotalTokens != 130 || s.TokenCoveredAttempts != 1 || s.UnpricedAttempts != 1 ||
		s.TokenCoverageGaps != 2 || len(s.Costs) != 1 || s.Costs[0].ReportedAmount != 0.003 || s.Costs[0].Currency != "USD" {
		t.Fatalf("workspace failed to reconcile duplicates or gaps: %+v", s)
	}
	for _, private := range []string{dir, room.ID, oldID, topic, body, "attempt-1", "member-1"} {
		if bytes.Contains(response, []byte(private)) {
			t.Fatalf("workspace aggregate leaked fixture data: %q", private)
		}
	}
	after, err := os.ReadFile(oldPath)
	if err != nil || !bytes.Equal(after, oldData) {
		t.Fatal("workspace usage read changed legacy archive", err)
	}
}
