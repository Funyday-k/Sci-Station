package desktop

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"

	"scistation.local/desktop/internal/gateway"
	"scistation.local/desktop/internal/meeting"
)

const studioFixtureModel = "fixture"

func studioFixtureModelID(name string) string {
	return "fixture/" + name
}

func studioFixtureMembers(models ...string) []map[string]string {
	members := make([]map[string]string, 0, len(models))
	for _, model := range models {
		members = append(members, map[string]string{"model": studioFixtureModelID(model)})
	}
	return members
}

func installStudioFixtureCatalog(t *testing.T, prefs *settingsStore, models ...string) *settingsStore {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	if runtime.GOOS == "windows" {
		localAppData := filepath.Join(home, "AppData", "Local")
		if err := os.MkdirAll(localAppData, 0700); err != nil {
			t.Fatal(err)
		}
		t.Setenv("LOCALAPPDATA", localAppData)
	}
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	if prefs == nil {
		var err error
		prefs, err = openSettings(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
	}
	profiles := &providerProfileStore{config: gateway.ProviderConfig{Version: gateway.ProviderConfigVersion}}
	for _, name := range models {
		profiles.config.Profiles = append(profiles.config.Profiles, gateway.ProviderProfile{
			ID: name, Name: name, Kind: "custom", BaseURL: "http://127.0.0.1:1/v1", Enabled: true,
			Models: []gateway.ProviderModel{{ID: studioFixtureModelID(name), Model: name, Protocols: []string{"chat"}, PreferredProtocol: "chat", Efforts: []string{"auto"}}},
		})
	}
	prefs.gatewayOnce.Do(func() {
		// The direct model catalog remains available without a running Magpie.
		prefs.gateway = gateway.NewManagedGateway(profiles)
	})
	return prefs
}

func TestStudioSettingsAndVersionedFileThroughHTTP(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(`{"appearance":"light","allow_edits":true}`), 0600); err != nil {
		t.Fatal(err)
	}
	store, err := openSettings(dir)
	if err != nil {
		t.Fatal(err)
	}
	engine, err := meeting.New(t.TempDir(), func(context.Context, string, string, string, string) (string, error) {
		t.Error("file operations must not call a model")
		return "", nil
	}, func() meeting.Settings { return store.get().Settings })
	if err != nil {
		t.Fatal(err)
	}
	host := openNavigationFixture(t, t.TempDir())
	host.meetings, host.prefs = engine, installStudioFixtureCatalog(t, store, studioFixtureModel, "peer")
	api := host.serve(8765)
	do := func(method, path, body string, trusted bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "http://127.0.0.1:8765"+path, strings.NewReader(body))
		if trusted {
			req.Header.Set(localRequestHeader, "1")
			req.Header.Set("Content-Type", "application/json")
		}
		w := httptest.NewRecorder()
		api.ServeHTTP(w, req)
		return w
	}
	if w := do("POST", "/api/studio/settings", `{"appearance":"dark"}`, false); w.Code != 403 {
		t.Fatal(w.Code)
	}
	if w := do("GET", "/api/studio/settings", "", false); w.Code != 200 || !strings.Contains(w.Body.String(), `"color_theme":"terracotta"`) || !strings.Contains(w.Body.String(), `"text_size":"standard"`) || !strings.Contains(w.Body.String(), `"reading_font":"serif"`) || strings.Contains(w.Body.String(), `"allow_edits"`) {
		t.Fatal(w.Body)
	}
	if w := do("POST", "/api/studio/settings", `{"allow_edits":true}`, true); w.Code != 400 {
		t.Fatal(w.Body)
	}
	if w := do("POST", "/api/studio/settings", `{"color_theme":"teal","models":{"codex":"sample"}}`, true); w.Code != 200 || !strings.Contains(w.Body.String(), `"appearance":"light"`) || strings.Contains(w.Body.String(), `"allow_edits"`) {
		t.Fatal(w.Body)
	}
	if w := do("POST", "/api/studio/settings", `{"text_size":"extra-large","reading_font":"sans"}`, true); w.Code != 200 {
		t.Fatal(w.Body)
	}
	if w := do("POST", "/api/studio/settings", `{"reading_font":"comic"}`, true); w.Code != 400 {
		t.Fatal(w.Body)
	}
	if w := do("POST", "/api/studio/settings", `{"appearance":"dark"}`, true); w.Code != 200 {
		t.Fatal(w.Body)
	}
	if w := do("POST", "/api/studio/settings", `{"color_theme":"unknown"}`, true); w.Code != 400 {
		t.Fatal(w.Body)
	}
	if w := do("POST", "/api/studio/settings", `{"text_size":"tiny"}`, true); w.Code != 400 {
		t.Fatal(w.Body)
	}
	if w := do("POST", "/api/studio/settings", `{"max_children":100,"models":{"codex":"wrong"}}`, true); w.Code != 400 {
		t.Fatal(w.Body)
	}
	loaded, err := openSettings(filepath.Dir(store.file))
	if err != nil {
		t.Fatal(err)
	}
	if p := loaded.get(); p.Appearance != "dark" || p.ColorTheme != "teal" || p.TextSize != "extra-large" || p.ReadingFont != "sans" || p.Models["codex"] != "sample" || p.Models["cursor"] == "" {
		t.Fatal(p)
	}
	project := projectTestDir(t)
	testMeetingProject(t, host, project)
	create, _ := json.Marshal(map[string]any{"topic": "Choose a project", "project": project, "members": studioFixtureMembers(studioFixtureModel), "start_agenda_draft": false})
	w := do("POST", "/api/studio/sessions", string(create), true)
	if w.Code != 201 {
		t.Fatal(w.Body)
	}
	var s meeting.Session
	if err = json.Unmarshal(w.Body.Bytes(), &s); err != nil {
		t.Fatal(err)
	}
	prefix := "/api/studio/sessions/" + s.ID
	if w = do("POST", prefix+"/file", `{"path":"meeting.md","text":"first\n","version":"missing"}`, true); w.Code != 200 {
		t.Fatal(w.Body)
	}
	if w = do("POST", prefix+"/file", `{"path":"meeting.md","text":"stale\n","version":"missing"}`, true); w.Code != 409 {
		t.Fatal(w.Body)
	}
	if w = do("GET", prefix+"/file?path=meeting.md", "", false); w.Code != 200 || !strings.Contains(w.Body.String(), `first\n`) {
		t.Fatal(w.Body)
	}
	b, err := os.ReadFile(filepath.Join(project, "meeting.md"))
	if err != nil || string(b) != "first\n" {
		t.Fatalf("%q %v", b, err)
	}
}

func TestStudioTitleExplicitPOSTPersistsAndGETDoesNotGenerate(t *testing.T) {
	store, err := openSettings(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	var namedSeat atomic.Value
	engine, err := meeting.New(t.TempDir(), func(_ context.Context, seat, _, _, _ string) (string, error) {
		calls.Add(1)
		namedSeat.Store(seat)
		return "共享修改的审阅", nil
	}, func() meeting.Settings { return store.get().Settings })
	if err != nil {
		t.Fatal(err)
	}
	host := openNavigationFixture(t, t.TempDir())
	host.meetings, host.prefs = engine, installStudioFixtureCatalog(t, store, studioFixtureModel, "peer")
	api := host.serve(8765)
	do := func(method, path, body string, trusted bool) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "http://127.0.0.1:8765"+path, strings.NewReader(body))
		if trusted {
			r.Header.Set(localRequestHeader, "1")
			r.Header.Set("Content-Type", "application/json")
		}
		w := httptest.NewRecorder()
		api.ServeHTTP(w, r)
		return w
	}
	project := projectTestDir(t)
	const topic = "Keep the complete original task, including its detailed constraints."
	testMeetingProject(t, host, project)
	body, _ := json.Marshal(map[string]any{"topic": topic, "project": project, "members": studioFixtureMembers("peer", studioFixtureModel), "start_agenda_draft": false})
	w := do("POST", "/api/studio/sessions", string(body), true)
	if w.Code != 201 {
		t.Fatal(w.Body)
	}
	var created struct{ ID string }
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	prefix := "/api/studio/sessions/" + created.ID
	for _, path := range []string{"/api/studio/sessions", prefix} {
		if w := do("GET", path, "", false); w.Code != 200 {
			t.Fatalf("read %s: %d %s", path, w.Code, w.Body)
		}
	}
	if w := do("GET", prefix+"/title", "", false); w.Code != 405 || w.Header().Get("Allow") != "POST" {
		t.Fatalf("title GET = %d %v", w.Code, w.Header())
	}
	if calls.Load() != 0 {
		t.Fatal("create/list/get generated a title")
	}
	for _, request := range []struct {
		body    string
		trusted bool
		status  int
	}{{"{}", false, 403}, {"", true, 400}, {"null", true, 400}, {"[]", true, 400}, {`{"title":"local replacement"}`, true, 400}, {"{} {}", true, 400}} {
		if w := do("POST", prefix+"/title", request.body, request.trusted); w.Code != request.status {
			t.Errorf("title body %q trusted=%v = %d %s", request.body, request.trusted, w.Code, w.Body)
		}
	}
	r := httptest.NewRequest("POST", "http://127.0.0.1:8765"+prefix+"/title", strings.NewReader("{}"))
	r.Header.Set(localRequestHeader, "1")
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Origin", "http://localhost:8765")
	w = httptest.NewRecorder()
	api.ServeHTTP(w, r)
	if w.Code != 403 || calls.Load() != 0 {
		t.Fatalf("source/JSON guards invoked model: status=%d calls=%d", w.Code, calls.Load())
	}
	for range 2 {
		w := do("POST", prefix+"/title", "{}", true)
		if w.Code != 200 {
			t.Fatal(w.Body)
		}
		var response map[string]string
		if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil || response["title"] != "共享修改的审阅" || len(response) != 1 {
			t.Fatalf("title response: %v %v", response, err)
		}
	}
	if calls.Load() != 1 || namedSeat.Load() != "member-1" {
		t.Fatalf("title call count=%d first seat=%v", calls.Load(), namedSeat.Load())
	}
	w = do("GET", prefix, "", false)
	var saved map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &saved); err != nil || saved["title"] != "共享修改的审阅" || saved["topic"] != topic {
		t.Fatalf("persisted title/topic: %v %v", saved, err)
	}
	w = do("GET", "/api/studio/sessions", "", false)
	var listing struct{ Sessions []map[string]any }
	if err := json.Unmarshal(w.Body.Bytes(), &listing); err != nil || len(listing.Sessions) != 1 || listing.Sessions[0]["title"] != "共享修改的审阅" || listing.Sessions[0]["topic"] != topic {
		t.Fatalf("summary title/topic: %v %v", listing, err)
	}
	if calls.Load() != 1 {
		t.Fatal("subsequent GET invoked the model")
	}
}

func TestStudioTitleHTTPReportsMissingFailureAndShutdown(t *testing.T) {
	store, err := openSettings(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	engine, err := meeting.New(t.TempDir(), func(context.Context, string, string, string, string) (string, error) {
		calls.Add(1)
		return "", errors.New("fake CLI unavailable")
	}, func() meeting.Settings { return store.get().Settings })
	if err != nil {
		t.Fatal(err)
	}
	project := projectTestDir(t)
	session, err := engine.CreateConfigured("Original task", project, []meeting.Member{{Model: studioFixtureModel}}, "work")
	if err != nil {
		t.Fatal(err)
	}
	api := (&apiServer{prefs: store, meetings: engine}).serve(8765)
	post := func(id string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "http://127.0.0.1:8765/api/studio/sessions/"+id+"/title", strings.NewReader("{}"))
		r.Header.Set(localRequestHeader, "1")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		api.ServeHTTP(w, r)
		return w
	}
	if w := post(strings.Repeat("0", 32)); w.Code != 404 || calls.Load() != 0 {
		t.Fatalf("missing session = %d calls=%d", w.Code, calls.Load())
	}
	if w := post(session.ID); w.Code != 502 || calls.Load() != 1 || strings.Contains(w.Body.String(), "fake CLI") {
		t.Fatalf("failed title = %d calls=%d %s", w.Code, calls.Load(), w.Body)
	}
	if err := engine.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	if w := post(session.ID); w.Code != 409 || calls.Load() != 1 {
		t.Fatalf("shutdown title = %d calls=%d %s", w.Code, calls.Load(), w.Body)
	}
}

func TestPickProjectBrowserModeMessageByPlatform(t *testing.T) {
	if got := pickProjectBrowserModeMessage("darwin"); !strings.Contains(got, "Mac App") {
		t.Fatalf("darwin message = %q, want Mac App copy preserved", got)
	}
	for _, goos := range []string{"windows", "linux"} {
		got := pickProjectBrowserModeMessage(goos)
		if strings.Contains(got, "Mac App") || !strings.Contains(got, "桌面端应用") {
			t.Fatalf("%s message = %q, want desktop app copy without Mac App", goos, got)
		}
	}
	api := (&apiServer{}).serve(8765)
	req := httptest.NewRequest("POST", "http://127.0.0.1:8765/api/studio/pick-project", strings.NewReader("{}"))
	req.Header.Set(localRequestHeader, "1")
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	api.ServeHTTP(w, req)
	if w.Code != 409 || !strings.Contains(w.Body.String(), pickProjectBrowserModeMessage(runtime.GOOS)) {
		t.Fatalf("pick-project browser mode = %d %s", w.Code, w.Body.String())
	}
}
