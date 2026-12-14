package desktop

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"scistation.local/desktop/internal/meeting"
)

func TestStudioLinkedRoundtableHTTP(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	models := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			t.Errorf("unexpected model request %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		io.WriteString(w, `{"data":[{"id":"one/model"},{"id":"two/model"}]}`)
	}))
	defer models.Close()
	store, err := openSettings(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	configureExternalMagpieFixture(t, store, externalMagpieFixturePort(t, models.URL), true)
	e, err := meeting.New(t.TempDir(), func(ctx context.Context, _, _, _, _ string) (string, error) {
		<-ctx.Done()
		return "", ctx.Err()
	}, func() meeting.Settings { return store.get().Settings })
	if err != nil {
		t.Fatal(err)
	}
	defer e.Shutdown(context.Background())
	server := &apiServer{meetings: e, prefs: store}
	post := func(path, body string, status int) meeting.Session {
		t.Helper()
		r := httptest.NewRequest(http.MethodPost, "/api/studio/sessions"+path, strings.NewReader(body))
		w := httptest.NewRecorder()
		server.studio(w, r)
		if w.Code != status {
			t.Fatalf("POST %s returned %d, want %d: %.350s", path, w.Code, status, w.Body)
		}
		var out meeting.Session
		if status < 300 {
			if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
				t.Fatal(err)
			}
		}
		return out
	}
	parent := post("", `{"scope":"global","topic":"private","members":[{"model":"external-magpie/one/model"}],"conversation_mode":"single","start_agenda_draft":false}`, 201)
	post("/"+parent.ID+"/run", `{"expected_round":0,"expected_model":"external-magpie/two/model","note":"stale input"}`, 409)
	payload := fmt.Sprintf(`{"scope":"global","topic":"approved","parent_session_id":%q,"parent_round":0,"request_id":"confirm-1",
		"roundtable_plan":{"question":"approved?","method":"compare evidence","expected_result":"assessment","roles":["analyze","verify"]},
		"continuous":{"keep_discussing":true},"conversation_mode":"roundtable","members":[{"model":"external-magpie/one/model"},{"model":"external-magpie/two/model"}]}`, parent.ID)
	s := post("", payload, 201)
	if retry := post("", payload, 201); retry.ID != s.ID || retry.ParentRound == nil || *retry.ParentRound != 0 || retry.Continuous.Status != "configured" {
		t.Fatalf("confirmation failed: %+v", retry)
	}
	path := "/" + s.ID + "/"
	post(path+"run", `{"expected_round":0}`, 202)
	post(path+"run", `{"expected_round":0}`, 409)
	q := post(path+"questions", `{"request_id":"q01","note":"Is this reproducible?","target":"member-2"}`, 200)
	if len(q.PendingQuestions) != 1 || q.PendingQuestions[0].ID != "q01" {
		t.Fatalf("wrong queue: %+v", q.PendingQuestions)
	}
	post(path+"questions", `{"withdraw_id":"q01"}`, 200)
	post(path+"questions", `{"withdraw_id":"q01"}`, 409)
	post(path+"control", `{"action":"pause"}`, 400)
	post(path+"control", `{"action":"pause","expected_round":1}`, 202)
}
