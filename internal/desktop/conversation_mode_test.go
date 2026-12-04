package desktop

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"scistation.local/desktop/internal/meeting"
	"scistation.local/desktop/internal/research"
)

func TestStudioConversationHistoryModes(t *testing.T) {
	root := t.TempDir()
	api := openNavigationFixture(t, root)
	installStudioFixtureCatalog(t, api.prefs, studioFixtureModel)
	dir := filepath.Join(root, "studio")
	engine, err := meeting.New(dir, func(context.Context, string, string, string, string) (string, error) {
		t.Error("creating or reading these fixtures must not request a model")
		return "", nil
	}, func() meeting.Settings { return api.prefs.get().Settings })
	if err != nil {
		t.Fatal(err)
	}
	api.meetings = engine
	t.Cleanup(func() { _ = engine.Shutdown(context.Background()) })

	const rooms = "/api/studio/sessions"
	request := func(method, path string, body any, status int) []byte {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		return navigationRequest(t, api, method, path, string(data), status).Body.Bytes()
	}
	first := scienceWorkflowDecode[research.Project](t, request("POST", "/api/research/projects", map[string]string{"name": "Mode project"}, 201))
	second := scienceWorkflowDecode[research.Project](t, request("POST", "/api/research/projects", map[string]string{"name": "Another project"}, 201))
	newPayload := func() map[string]any {
		return map[string]any{
			"topic":              "Check the model assumptions",
			"scope":              "global",
			"members":            studioFixtureMembers(studioFixtureModel),
			"start_agenda_draft": false,
			"preset":             "review",
		}
	}
	create := func(payload map[string]any, mode meeting.ConversationMode) meeting.Session {
		t.Helper()
		s := scienceWorkflowDecode[meeting.Session](t, request("POST", rooms, payload, 201))
		if s.ConversationMode != mode || s.AgendaDraftStatus != "pending" {
			t.Fatalf("created %s with mode %q and agenda status %q", s.ID, s.ConversationMode, s.AgendaDraftStatus)
		}
		data, err := os.ReadFile(filepath.Join(dir, s.ID+".json"))
		if err != nil {
			t.Fatal(err)
		}
		if disk := scienceWorkflowDecode[meeting.Session](t, data); disk.ConversationMode != mode {
			t.Fatalf("stored %s with mode %q, want %q", s.ID, disk.ConversationMode, mode)
		}
		return s
	}

	payload := newPayload()
	payload["conversation_mode"] = "single"
	delete(payload, "scope")
	payload["projectId"] = first.ID
	chat := create(payload, meeting.ConversationSingle)

	payload = newPayload()
	payload["conversation_mode"] = "roundtable"
	roundtable := create(payload, meeting.ConversationRoundtable)
	defaulted := create(newPayload(), meeting.ConversationRoundtable)

	for _, value := range []any{"", "unknown", 17, nil} {
		payload := newPayload()
		payload["conversation_mode"] = value
		request("POST", rooms, payload, 400)
	}
	for _, models := range [][]string{nil, {studioFixtureModel, studioFixtureModel}} {
		payload := newPayload()
		payload["conversation_mode"] = "single"
		payload["members"] = studioFixtureMembers(models...)
		request("POST", rooms, payload, 400)
	}

	verify := func(id, project string, mode meeting.ConversationMode) {
		t.Helper()
		s := scienceWorkflowDecode[meeting.Session](t, request("GET", rooms+"/"+id, nil, 200))
		if s.ConversationMode != mode || s.ProjectID != project {
			t.Fatalf("GET %s got mode %q and project %q, want %q and %q", id, s.ConversationMode, s.ProjectID, mode, project)
		}
	}
	verify(chat.ID, first.ID, meeting.ConversationSingle)
	verify(roundtable.ID, "", meeting.ConversationRoundtable)
	verify(defaulted.ID, "", meeting.ConversationRoundtable)

	request("GET", "/api/research/lab/draft?project="+second.ID+"&thread="+chat.ID, nil, 404)
	request("GET", "/api/research/lab/draft?scope=global&thread="+chat.ID, nil, 404)
	request("GET", "/api/research/lab/draft?project="+first.ID+"&thread="+chat.ID, nil, 200)
	navigationRequest(t, api, http.MethodGet, "/lab?run="+chat.ID+"&project="+first.ID, "", 200)
	navigationRequest(t, api, http.MethodGet, "/lab?run="+roundtable.ID, "", 200)
	navigationRequest(t, api, http.MethodGet, "/studio?session="+roundtable.ID, "", 200)

	expected := map[string]meeting.ConversationMode{
		chat.ID: meeting.ConversationSingle, roundtable.ID: meeting.ConversationRoundtable, defaulted.ID: meeting.ConversationRoundtable,
	}
	for i, fixture := range []struct {
		name   string
		change func(*meeting.Session)
		mode   meeting.ConversationMode
	}{
		{"Lab metadata", func(s *meeting.Session) {
			s.LabThread = &meeting.LabThread{Title: "Archived Chat", ArchivedAt: "2026-11-01", Revision: 2}
		}, meeting.ConversationSingle},
		{"Lab workflow topic", func(s *meeting.Session) {
			s.Topic = "科研工作流 · 自定义模板\n\n工作指引\n\n研究问题\n原始研究问题"
		}, meeting.ConversationSingle},
		{"Formal Lab workflow", func(s *meeting.Session) {
			s.Topic = "科研工作流 · 论文精读\n工作流 ID：paper-reading\n读论文"
		}, meeting.ConversationSingle},
		{"Ask without Lab metadata", func(s *meeting.Session) { s.Preset, s.AgendaDraftStatus = "review", "pending" }, meeting.ConversationSingle},
		{"Ask with an agenda proposal from its reply", func(s *meeting.Session) {
			s.Preset, s.AgendaDraftStatus = "review", "pending"
			s.Agenda = []meeting.AgendaItem{{AgendaInput: meeting.AgendaInput{Title: "Follow up"}, Source: "discussion", SourceRound: 1}}
		}, meeting.ConversationSingle},
		{"One-seat meeting that attempted a draft", func(s *meeting.Session) { s.Preset, s.AgendaDraftStatus = "review", "failed" }, meeting.ConversationRoundtable},
		{"One-seat meeting with host agenda", func(s *meeting.Session) {
			s.Preset, s.AgendaDraftStatus = "review", "pending"
			s.Agenda = []meeting.AgendaItem{{AgendaInput: meeting.AgendaInput{Title: "Discuss uncertainties"}, Source: "host"}}
		}, meeting.ConversationRoundtable},
		{"Older path-only meeting", func(s *meeting.Session) {
			s.Preset, s.AgendaDraftStatus, s.Project = "review", "pending", filepath.Join(root, "old-location")
		}, meeting.ConversationRoundtable},
		{"Multi-seat meeting with an ambiguous topic", func(s *meeting.Session) {
			s.Topic, s.Seats = "科研工作流 · 模板\n\n研究问题\nOriginal question", []string{"first", "second"}
		}, meeting.ConversationRoundtable},
	} {
		t.Run(fixture.name, func(t *testing.T) {
			s := meeting.Session{ID: fmt.Sprintf("%032x", i+1), Topic: "Legacy discussion", Seats: []string{"member-1"}, Preset: "work", Status: "ready"}
			fixture.change(&s)
			file := filepath.Join(dir, s.ID+".json")
			data, err := json.Marshal(s)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(file, data, 0600); err != nil {
				t.Fatal(err)
			}
			verify(s.ID, s.ProjectID, fixture.mode)
			actual, err := os.ReadFile(file)
			if err != nil || string(actual) != string(data) {
				t.Fatalf("reading the legacy session changed its archive: %v", err)
			}
			if !s.PathOnly() {
				expected[s.ID] = fixture.mode
			}
		})
	}

	list := scienceWorkflowDecode[struct {
		Sessions []meeting.Summary `json:"sessions"`
	}](t, request("GET", rooms, nil, 200))
	if len(list.Sessions) != len(expected) {
		t.Fatalf("history contains %d sessions, want %d", len(list.Sessions), len(expected))
	}
	for _, room := range list.Sessions {
		if mode := expected[room.ID]; room.ConversationMode != mode {
			t.Errorf("history has %s with mode %q, want %q", room.ID, room.ConversationMode, mode)
		}
	}
}
