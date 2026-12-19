package desktop

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"scistation.local/desktop/internal/meeting"
)

func TestStudioStopMatchesOnlyTheSubmittedRound(t *testing.T) {
	root := t.TempDir()
	a := openNavigationFixture(t, root)
	a.prefs = installStudioFixtureCatalog(t, a.prefs, studioFixtureModel)
	started := make(chan context.Context, 1)
	e, err := meeting.New(t.TempDir(), func(ctx context.Context, _, _, _, _ string) (string, error) {
		started <- ctx
		<-ctx.Done()
		return "", ctx.Err()
	}, func() meeting.Settings {
		return meeting.Settings{Models: map[string]string{"codex": "fixture"}, Timeout: 8, MaxSteps: 1}
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = e.Shutdown(context.Background()) })
	a.meetings = e
	const sessions = "/api/studio/sessions"
	reply := navigationRequest(t, a, "POST", sessions,
		`{"scope":"global","topic":"Stop fixture","members":[{"model":"fixture/fixture"}],"conversation_mode":"single","start_agenda_draft":false}`, 201)
	id := scienceWorkflowDecode[meeting.Session](t, reply.Body.Bytes()).ID
	path := sessions + "/" + id
	start := func(previous int, requestID string) context.Context {
		t.Helper()
		body := fmt.Sprintf(`{"expected_round":%d,"request_id":%q}`, previous, requestID)
		r := navigationRequest(t, a, "POST", path+"/run", body, 202)
		if strings.Contains(r.Body.String(), requestID) {
			t.Fatal("transient request identity escaped into the stored round")
		}
		select {
		case ctx := <-started:
			return ctx
		case <-time.After(3 * time.Second):
			t.Fatal("model was not started")
			return nil
		}
	}
	stop := func(body string, ctx context.Context) {
		t.Helper()
		navigationRequest(t, a, "POST", path+"/cancel", body, 202)
		select {
		case <-ctx.Done():
		case <-time.After(2 * time.Second):
			t.Fatal("model did not stop")
		}
		for deadline := time.Now().Add(2 * time.Second); time.Now().Before(deadline); {
			if s, err := e.Get(id); err == nil && s.Status != "running" {
				return
			}
			time.Sleep(time.Millisecond)
		}
		t.Fatal("round did not settle")
	}
	const first = `{"expected_round":1,"request_id":"request-one"}`
	navigationRequest(t, a, "POST", path+"/cancel", first, 409)
	navigationRequest(t, a, "POST", path+"/run", `{"expected_round":0,"request_id":"bad id"}`, 400)
	stop(first, start(0, "request-one"))
	next := start(1, "request-two")
	for _, body := range []string{first, `{"expected_round":2,"request_id":"request-one"}`, `{"expected_round":1}`} {
		navigationRequest(t, a, "POST", path+"/cancel", body, 409)
	}
	for _, body := range []string{`{"request_id":"request-two"}`, `{"expected_round":null}`, `{"expected_round":2,"request_id":""}`, `{"expected_round":2,"requestId":"stale"}`, `null`} {
		navigationRequest(t, a, "POST", path+"/cancel", body, 400)
	}
	if s, err := e.Get(id); err != nil || s.CancelRequested || next.Err() != nil {
		t.Fatal("a stale or malformed Stop cancelled the next round")
	}
	stop(`{"expected_round":2}`, next)
	stop("{}", start(2, "legacy-object"))
	stop("", start(3, "legacy-empty"))
}
