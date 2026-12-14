package desktop

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"scistation.local/desktop/internal/cliedit"
	"scistation.local/desktop/internal/meeting"
	"scistation.local/desktop/internal/research"
	"scistation.local/desktop/web"
)

func openNavigationFixture(t *testing.T, dir string) *apiServer {
	t.Helper()
	prefs, err := openSettings(dir)
	if err != nil {
		t.Fatal(err)
	}
	service, err := research.New(filepath.Join(dir, "research"))
	if err != nil {
		t.Fatal(err)
	}
	return &apiServer{prefs: prefs, research: service}
}

func navigationRequest(t *testing.T, api *apiServer, method, path, body string, want int) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, "http://127.0.0.1:8765"+path, strings.NewReader(body))
	r.Header.Set(localRequestHeader, "1")
	r.Header.Set("Content-Type", "application/json")
	result := httptest.NewRecorder()
	api.serve(8765).ServeHTTP(result, r)
	if result.Code != want {
		t.Fatalf("%s %s: %d %s", method, path, result.Code, result.Body.String())
	}
	return result
}

func assertWorkspaceScriptOrder(t *testing.T, route, page, surface string) {
	t.Helper()
	tags := []string{`<script src="/static/theme-bootstrap.js"></script>`, `<script type="module" src="/static/modules/shell/entry.js"></script>`}
	if surface != "session-transcript" {
		tags = append(tags, `<script type="module" src="/static/modules/`+surface+`/entry.js"></script>`)
	}
	if count := strings.Count(page, "<script"); count != len(tags) {
		t.Errorf("%s: got %d scripts, want %d", route, count, len(tags))
	}
	previous := -1
	for _, tag := range tags {
		current := strings.Index(page, tag)
		if current <= previous {
			t.Errorf("%s: missing or out of order %s", route, tag)
		}
		previous = current
	}
}

func TestWorkspaceShellServesEachDomainInOneLayout(t *testing.T) {
	t.Setenv("SCI_STATION_MODERN_UI", "0")
	api := openNavigationFixture(t, t.TempDir())
	for route, surface := range workspaceSurfaces {
		page := navigationRequest(t, api, "GET", route, "", 200).Body.String()
		assertWorkspaceScriptOrder(t, route, page, surface.name)
		for _, component := range []string{"<!doctype html>", `class="workspace-bar"`, `id="workspace-sidebar"`, `id="workspace-nav-toggle"`, `id="workspace-context"`, "<nav data-workspace-nav ", "<nav data-workspace-settings ", `id="rail-close"`, `data-workspace-surface="` + surface.name + `"`} {
			if strings.Count(page, component) != 1 {
				t.Errorf("%s: missing or duplicate %s", route, component)
			}
		}
		// Slots arrive in the initial document, including when scripts have not run.
		contextStart := strings.Index(page, `id="workspace-context"`)
		toolbar := strings.Index(page, `class="workspace-bar"`)
		content := strings.Index(page, `class="workspace-region"`)
		if !(contextStart >= 0 && contextStart < toolbar && toolbar < content) {
			t.Fatalf("%s: unexpected shell order", route)
		}
		sessions := strings.Index(page, `id="workspace-session-sidebar"`)
		switch surface.name {
		case "lab", "studio":
			if sessions < contextStart || sessions > toolbar {
				t.Fatalf("%s: missing independent conversation sidebar", route)
			}
			first := page[contextStart:sessions]
			second := page[sessions:toolbar]
			for _, id := range []string{"ai-session-title", "ai-session-scope", "ai-conversations-title", "workspace-session-toggle", "workspace-session-close"} {
				if strings.Count(page, `id="`+id+`"`) != 1 {
					t.Errorf("%s: expected one shared AI control %s", route, id)
				}
			}
			if !strings.Contains(first, `id="workspace-projects"`) || strings.Contains(second, `id="workspace-projects"`) {
				t.Errorf("%s: project tree must stay in primary navigation", route)
			}
			history := `id="lab-history"`
			if surface.name == "studio" {
				history = `id="studio-session-sidebar"`
				if strings.Contains(page, `id="settings-tab-models"`) || strings.Contains(page, `class="settings-nav"`) {
					t.Error("studio surface must not embed settings navigation")
				}
			}
			if !strings.Contains(second, history) || strings.Contains(first, history) {
				t.Errorf("%s: conversation history must be in the second sidebar", route)
			}
		case "settings":
			if sessions >= 0 {
				t.Errorf("%s: unexpected conversation sidebar", route)
			}
			if !strings.Contains(page, `id="workspace-settings-back"`) {
				t.Error("settings sidebar missing its return link")
			}
			lastTab := -1
			for _, section := range []string{"general", "models", "ai", "storage", "extensions", "about"} {
				tab := strings.Index(page, `id="settings-tab-`+section+`"`)
				if tab <= lastTab || strings.Count(page, `id="settings-panel-`+section+`"`) != 1 {
					t.Errorf("settings section %q is missing, duplicated or out of order", section)
				}
				lastTab = tab
			}
			if strings.Count(page, `id="settings-tab-`) != 6 {
				t.Error("settings sidebar must have six tabs")
			}
			if strings.Contains(page, `class="settings-mode"`) {
				t.Error("settings surface must not use legacy settings-mode body class")
			}
			if strings.Contains(page, `href="/static/studio.css"`) {
				t.Error("settings surface must not load the studio stylesheet")
			}
			for _, required := range []string{`href="/static/settings.css"`, `data-workspace-layout="document"`} {
				if !strings.Contains(page, required) {
					t.Errorf("settings surface missing %s", required)
				}
			}
		default:
			if sessions >= 0 {
				t.Errorf("%s: unexpected conversation sidebar", route)
			}
		}
		header := page[toolbar:content]
		railHidden := surface.name == "lab" || surface.name == "studio" || surface.name == "settings" || surface.name == "prompts"
		if strings.Contains(header, `class="shell-rail-controls" hidden`) != railHidden {
			t.Errorf("%s: unexpected visibility for the topbar AI rail control", route)
		}
		if strings.Contains(header, `id="btn-sidebar-collapse"`) {
			t.Errorf("%s: sidebar collapse control must stay in the sidebar header", route)
		}
		if surface.name == "research" && !strings.Contains(page[toolbar:content], `id="search-open"`) {
			t.Error("research search must be mounted in the shared toolbar")
		}
		if strings.Contains(page, `id="workspace-ai-modes"`) != (surface.name == "lab" || surface.name == "studio") {
			t.Errorf("%s: unexpected AI mode selector", route)
		}
		if strings.Contains(page, "{{template") || strings.Contains(page, "<iframe") {
			t.Errorf("%s: unmounted domain", route)
		}
		if strings.Contains(page, `id="shell-inspect"`) || strings.Contains(page, `id="nav-toggle"`) {
			t.Errorf("%s: obsolete global inspector or duplicate navigation toggle", route)
		}
	}
	deepLink := navigationRequest(t, api, "GET", "/settings?section=appearance", "", http.StatusOK).Body.String()
	if !strings.Contains(deepLink, `data-workspace-surface="settings"`) || !strings.Contains(deepLink, `id="settings-section-appearance"`) {
		t.Error("appearance deep link must render the settings surface and its target section")
	}
}

func TestWorkspaceShellRetiresStudioSettingsAndStaticHTMLRoutes(t *testing.T) {
	t.Setenv("SCI_STATION_MODERN_UI", "0")
	api := openNavigationFixture(t, t.TempDir())
	for _, view := range []string{"settings", "plugins"} {
		page := navigationRequest(t, api, "GET", "/studio?view="+view, "", http.StatusOK).Body.String()
		if !strings.Contains(page, `data-workspace-surface="studio"`) || strings.Contains(page, `id="settings-tab-models"`) {
			t.Errorf("Studio with view=%s must render the studio surface", view)
		}
	}
	for _, surface := range workspaceSurfaces {
		navigationRequest(t, api, "GET", "/static/"+surface.name+".html?section=models", "", http.StatusNotFound)
	}
	for _, name := range []string{"workspace-shell", "workspace-welcome", "session-transcript", "partials/studio-room"} {
		navigationRequest(t, api, "GET", "/static/"+name+".html", "", http.StatusNotFound)
	}
	navigationRequest(t, api, "HEAD", "/static/reader.html", "", http.StatusNotFound)
}

func TestWorkspaceShellKeepsSettingsReachableWithAIDisabled(t *testing.T) {
	api := openNavigationFixture(t, t.TempDir())
	const modules = "/api/research/modules"
	config := scienceWorkflowDecode[struct{ Revision string }](t, navigationRequest(t, api, "GET", modules, "", http.StatusOK).Body.Bytes())
	navigationRequest(t, api, "PATCH", modules, `{"action":"set","id":"ai-lab","enabled":false,"revision":"`+config.Revision+`"}`, http.StatusOK)

	for _, view := range []string{"settings", "plugins"} {
		redirect := navigationRequest(t, api, "GET", "/studio?view="+view, "", http.StatusTemporaryRedirect)
		if redirect.Header().Get("Location") != "/research" {
			t.Errorf("Studio with view=%s must fall back to Research when AI is disabled", view)
		}
	}
	navigationRequest(t, api, "GET", "/settings?section=plugins", "", http.StatusOK)
}

func TestWorkspaceRouteRecoveryIsScopedAndOrdered(t *testing.T) {
	root := t.TempDir()
	api := openNavigationFixture(t, root)
	const endpoint = "/api/workspace/navigation"
	save := func(event, route string) {
		navigationRequest(t, api, "POST", endpoint, `{"route":`+route+`,"event":`+event+`}`, 204)
	}
	file := api.navigationPath()
	if err := os.WriteFile(file, []byte(`{"version":1,"future":{"a":1}}`), 0600); err != nil {
		t.Fatal(err)
	}
	save("20", `"/research?view=tasks&task=task-1#selection"`)
	save("10", `"/lab"`)
	for _, route := range []string{`"//host/reader"`, `"/api/studio/settings"`, `"https://host/reader"`, `"/resume"`} {
		navigationRequest(t, api, "POST", endpoint, `{"event":30,"route":`+route+`}`, 400)
	}
	api = openNavigationFixture(t, root)
	redirect := navigationRequest(t, api, "GET", "/resume", "", 303)
	link, err := url.Parse(redirect.Header().Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	if link.Path != "/research" || link.Query().Get("task") != "task-1" || link.Fragment != "selection" {
		t.Fatal(link)
	}
	data, err := os.ReadFile(file)
	if err != nil || !strings.Contains(string(data), `"future":{"a":1}`) {
		t.Fatal(string(data), err)
	}
	other := openNavigationFixture(t, t.TempDir())
	if loc := navigationRequest(t, other, "GET", "/resume", "", 303).Header().Get("Location"); loc != "/research" {
		t.Fatal(loc)
	}
	if err := os.WriteFile(file, []byte(`{"version":2,"future":true}`), 0600); err != nil {
		t.Fatal(err)
	}
	if loc := navigationRequest(t, api, "GET", "/resume", "", 303).Header().Get("Location"); loc != "/research" {
		t.Fatal(loc)
	}
	navigationRequest(t, api, "POST", endpoint, `{"event":40,"route":"/lab"}`, 500)
	if data, err = os.ReadFile(file); err != nil || string(data) != `{"version":2,"future":true}` {
		t.Fatal(string(data), err)
	}
}

func TestWorkspaceRouteRecoveryKeepsCalendarDate(t *testing.T) {
	for _, tc := range []struct {
		name, route, want string
	}{
		{"leap day", "/tools?tab=calendar&date=2028-02-29", "/tools?date=2028-02-29&tab=calendar"},
		{"impossible day", "/tools?tab=calendar&date=2027-02-29", "/tools?tab=calendar"},
		{"malformed", "/tools?tab=calendar&date=2028-2-09", "/tools?tab=calendar"},
		{"zero year", "/tools?tab=calendar&date=0000-01-01", "/tools?tab=calendar"},
		{"repeated date", "/tools?tab=calendar&date=2028-02-29&date=2028-03-01", "/tools?tab=calendar"},
		{"other tab", "/tools?tab=discover&date=2028-02-29", "/tools?tab=discover"},
		{"other page", "/research?tab=calendar&view=tasks&date=2028-02-29", "/research?tab=calendar&view=tasks"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			api := openNavigationFixture(t, root)
			body, err := json.Marshal(map[string]any{"event": 1, "route": tc.route})
			if err != nil {
				t.Fatal(err)
			}
			navigationRequest(t, api, "POST", "/api/workspace/navigation", string(body), http.StatusNoContent)
			api = openNavigationFixture(t, root)
			restored := navigationRequest(t, api, "GET", "/resume", "", http.StatusSeeOther)
			if got := restored.Header().Get("Location"); got != tc.want {
				t.Fatalf("restored %q, want %q", got, tc.want)
			}
		})
	}
}

func TestKnowledgeRouteResumesOnlyScopedRecords(t *testing.T) {
	api := openNavigationFixture(t, t.TempDir())
	project := scienceWorkflowDecode[research.Project](t, navigationRequest(t, api, "POST",
		"/api/research/projects", `{"name":"Knowledge route fixture"}`, 201).Body.Bytes())
	const id = "ced46de0-8533-45f0-926d-5339886ed132"
	base := "/research?view=knowledge&project=" + project.ID
	link, err := workspaceLocation(base + "&record=" + id + "&claim=one-time-handoff")
	if err != nil || link.Query().Get("record") != id || link.Query().Has("claim") {
		t.Fatalf("unexpected saved knowledge link: %v (%v)", link, err)
	}
	for _, route := range []string{"/research?view=knowledge&record=" + id, base + "&record=invalid", base + "&record=" + id + "&record=" + id} {
		clean, err := workspaceLocation(route)
		if err != nil || clean.Query().Has("record") {
			t.Fatalf("unexpected record in %v (%v)", clean, err)
		}
	}
	navigationRequest(t, api, "GET", base+"&record="+id, "", 200)
	modules := "/api/research/modules?project=" + project.ID
	config := scienceWorkflowDecode[struct{ Revision string }](t, navigationRequest(t, api, "GET", modules, "", 200).Body.Bytes())
	navigationRequest(t, api, "PATCH", modules, `{"action":"set","id":"citation-graph","enabled":false,"revision":"`+config.Revision+`"}`, 200)
	if dest := navigationRequest(t, api, "GET", base+"&record="+id, "", 307).Header().Get("Location"); dest != researchFallback(project.ID) {
		t.Fatal(dest)
	}
}

func TestWorkspaceResolutionFallsBackBeforeDomainLoads(t *testing.T) {
	api := openNavigationFixture(t, t.TempDir())
	projectResp := navigationRequest(t, api, "POST", "/api/research/projects", `{"name":"Navigation fixture"}`, 201)
	var p research.Project
	if err := json.Unmarshal(projectResp.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ path, expected string }{
		{"/reader?project=missing&paper=absent", "/research?view=projects"},
		{"/lab?project=missing", "/research?view=projects"},
		{"/studio?project=missing", "/research?view=projects"},
		{"/reader?project=" + p.ID + "&paper=absent", "/research?view=papers&project=" + p.ID},
	} {
		result := navigationRequest(t, api, "GET", tc.path, "", 307)
		if got := result.Header().Get("Location"); got != tc.expected {
			t.Errorf("%s: %s", tc.path, got)
		}
	}
	config := navigationRequest(t, api, "GET", "/api/research/modules?project="+p.ID, "", 200)
	var state struct{ Revision string }
	if err := json.Unmarshal(config.Body.Bytes(), &state); err != nil {
		t.Fatal(err)
	}
	navigationRequest(t, api, "PATCH", "/api/research/modules?project="+p.ID, `{"action":"set","id":"ai-lab","enabled":false,"revision":"`+state.Revision+`"}`, 200)
	result := navigationRequest(t, api, "GET", "/lab?project="+p.ID, "", http.StatusTemporaryRedirect)
	if result.Header().Get("Location") != "/research?project="+p.ID {
		t.Fatal(result.Header())
	}
	navigationRequest(t, api, "DELETE", "/api/research/projects/"+p.ID+"?revision="+strconv.Itoa(p.Revision), "", 204)
	if dest := navigationRequest(t, api, "GET", "/lab?project="+p.ID, "", 307).Header().Get("Location"); dest != "/research?view=projects" {
		t.Fatal(dest)
	}

}

func TestWorkspaceAIScopesFollowModuleSettings(t *testing.T) {
	instance, err := startWorkspace(t.TempDir(), 0, false, true)
	if err != nil {
		t.Fatal(err)
	}
	defer instance.close()
	api := instance.api
	p := scienceWorkflowDecode[research.Project](t, navigationRequest(t, api, "POST", "/api/research/projects", `{"name":"Module fixture"}`, 201).Body.Bytes())
	create := func(topic string, scope meeting.ProjectScope) *meeting.Session {
		t.Helper()
		session, err := api.meetings.CreateScopedConfiguredWithMaterials(topic, scope, []meeting.Member{{Model: studioFixtureModel}}, "work", nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		return session
	}
	room := create("Synthetic project discussion", meeting.ProjectScope{ID: p.ID, Directory: p.Path})
	global := create("Synthetic global discussion", meeting.ProjectScope{Global: true})
	set := func(project string, enabled bool) {
		t.Helper()
		path := "/api/research/modules"
		if project != "" {
			path += "?project=" + project
		}
		config := scienceWorkflowDecode[struct{ Revision string }](t, navigationRequest(t, api, "GET", path, "", 200).Body.Bytes())
		navigationRequest(t, api, "PATCH", path, `{"action":"set","id":"ai-lab","enabled":`+strconv.FormatBool(enabled)+`,"revision":"`+config.Revision+`"}`, 200)
	}
	check := func(path, expected string) {
		t.Helper()
		target, err := url.Parse(path)
		if err != nil {
			t.Fatal(err)
		}
		result, err := api.resolveWorkspaceRoute(target)
		if err != nil || result != expected {
			t.Fatalf("%s: got %q, %v; want %q", path, result, err, expected)
		}
	}
	editScope := cliedit.Scope{ProjectID: p.ID, Directory: p.Path, MeetingID: room.ID}
	if err := api.withEditScope(editScope, func(*os.Root) error { return nil }); err != nil {
		t.Fatal(err)
	}
	set(p.ID, false)
	if err := api.withEditScope(editScope, func(*os.Root) error { return nil }); !errors.Is(err, meeting.ErrAIDisabled) {
		t.Fatalf("disabled project edit: %v", err)
	}
	for _, path := range []string{"/studio?project=" + p.ID, "/lab?project=" + p.ID, "/lab?run=" + room.ID, "/studio?session=" + room.ID} {
		check(path, "/research?project="+p.ID)
	}
	check("/studio?session="+global.ID, "/studio?session="+global.ID)
	check("/studio?view=settings&project="+p.ID, "/research?project="+p.ID)
	check("/settings?project="+p.ID+"&section=storage", "/settings?project="+p.ID+"&section=storage")
	navigationRequest(t, api, "POST", "/api/studio/sessions/"+room.ID+"/run", `{"expected_round":0}`, 409)
	navigationRequest(t, api, "POST", "/api/studio/sessions", `{"topic":"Synthetic project discussion","projectId":"`+p.ID+`","members":[{"model":"fixture/model"}],"start_agenda_draft":false}`, 409)
	set("", false)
	for _, path := range []string{"/studio", "/lab", "/studio?scope=global", "/studio?view=plugins", "/lab?run=" + global.ID} {
		check(path, "/research")
	}
	set(p.ID, true)
	check("/studio?session="+room.ID, "/studio?project="+p.ID+"&session="+room.ID)
	check("/lab?run="+room.ID, "/lab?project="+p.ID+"&run="+room.ID)
}

func TestArchivedTranscriptOpensReadOnlyInModernShell(t *testing.T) {
	t.Setenv("SCI_STATION_MODERN_UI", "")
	api := openNavigationFixture(t, t.TempDir())
	const id = "00000000000000000000000000000abc"
	record := meeting.Session{ID: id, Topic: "Private archive topic", Seats: []string{"member-1"}}
	api.meetings = reviewFixture(t, record).meetings
	link := "/studio?session=" + id
	page := navigationRequest(t, api, "GET", link, "", 200).Body.String()
	if _, err := web.ReadAsset("app/index.html"); err == nil {
		if !strings.Contains(page, `id="root"`) || !strings.Contains(page, `data-archive-id="`+id+`"`) {
			t.Fatal("historical record must open in the modern read-only view")
		}
		for _, forbidden := range []string{"project-does-not-exist", record.Topic, "session-transcript.css"} {
			if strings.Contains(page, forbidden) {
				t.Errorf("unexpected archive data in shell: %q", forbidden)
			}
		}
		if strings.Contains(navigationRequest(t, api, "GET", "/studio", "", 200).Body.String(), "data-archive-id") {
			t.Fatal("read-only marker leaked into a normal studio navigation")
		}
		page = navigationRequest(t, api, "GET", link+"&ui=classic", "", 200).Body.String()
	}
	if !strings.Contains(page, `data-workspace-surface="session-transcript"`) || !strings.Contains(page, record.Topic) {
		t.Fatal("explicit classic view or unbundled fallback must retain the read-only transcript")
	}
	if dest := navigationRequest(t, api, "GET", link+"&scope=global", "", 307).Header().Get("Location"); dest != "/research" {
		t.Fatal(dest)
	}
}

func TestPathOnlyTranscriptUsesSavedSpeechWithoutChangingTheArchive(t *testing.T) {
	t.Setenv("SCI_STATION_MODERN_UI", "")
	root := t.TempDir()
	instance, err := startWorkspace(root, 0, false, true)
	if err != nil {
		t.Fatal(err)
	}
	instance.close()
	const id = "00000000000000000000000000000abc"
	const message = "保存的发言 <sample>"
	dir := filepath.Join(root, "unavailable-project")
	record := meeting.Session{ID: id, Title: "历史讨论", Topic: "历史议题", Status: "running", Project: dir, Seats: []string{"member-1"}, Members: []meeting.Member{{ID: "member-1", Model: "sample-model"}},
		Rounds: []meeting.Round{{Number: 1, Note: "主持人原文", Turns: []meeting.Turn{{Seat: "member-1", Model: "sample-model", Text: message, Status: "done"}}}}}
	data, err := json.Marshal(record)
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(root, "studio", id+".json")
	if err := os.WriteFile(file, data, 0600); err != nil {
		t.Fatal(err)
	}
	instance, err = startWorkspace(root, 0, false, false)
	if err != nil {
		t.Fatal(err)
	}
	defer instance.close()
	api := instance.api
	link := "/studio?session=" + id
	if strings.Contains(navigationRequest(t, api, "GET", "/api/studio/sessions", "", 200).Body.String(), id) {
		t.Fatal("folder-only archive appeared in workspace history")
	}
	total := scienceWorkflowDecode[meeting.WorkspaceUsage](t, navigationRequest(t, api, "GET", "/api/studio/usage", "", 200).Body.Bytes())
	if total.ReadableSessions != 0 || total.UnreadableSessions != 0 {
		t.Fatalf("folder-only archive appeared in workspace usage: %+v", total)
	}
	page := navigationRequest(t, api, "GET", link+"&ui=classic", "", 200).Body.String()
	snapshot := scienceWorkflowDecode[meeting.Session](t, navigationRequest(t, api, "GET", "/api/studio/sessions/"+id, "", 200).Body.Bytes())
	if !snapshot.PathOnly() || snapshot.ID != id || len(snapshot.Rounds) != 1 || len(snapshot.Rounds[0].Turns) != 1 || snapshot.Rounds[0].Turns[0].Text != message {
		t.Fatal("read-only snapshot does not match the saved speech")
	}
	assertWorkspaceScriptOrder(t, link, page, "session-transcript")
	for _, want := range []string{`data-workspace-surface="session-transcript"`, "只读会话记录", "保存的发言 &lt;sample&gt;", "主持人原文", "sample-model",
		`id="round-1-member-1"`, `href="/api/studio/sessions/` + id + `/export.md"`} {
		if !strings.Contains(page, want) {
			t.Errorf("transcript is missing %q", want)
		}
	}
	for _, forbidden := range []string{`id="shell-assist"`, `id="run-form"`, dir} {
		if strings.Contains(page, forbidden) {
			t.Errorf("unexpected transcript content %q", forbidden)
		}
	}
	if dest := navigationRequest(t, api, "GET", "/lab?run="+id, "", 307).Header().Get("Location"); dest != link {
		t.Fatal(dest)
	}
	export := "/api/studio/sessions/" + id + "/export.md"
	if !strings.Contains(navigationRequest(t, api, "GET", export, "", 200).Body.String(), message) {
		t.Fatal("missing saved speech in export")
	}
	navigationRequest(t, api, "POST", "/api/studio/sessions/"+id+"/agenda", `{}`, 403)
	navigationRequest(t, api, "GET", "/api/studio/sessions/"+id+"/files", "", 403)
	cfg := scienceWorkflowDecode[struct{ Revision string }](t, navigationRequest(t, api, "GET", "/api/research/modules", "", 200).Body.Bytes())
	navigationRequest(t, api, "PATCH", "/api/research/modules", `{"id":"ai-lab","action":"set","enabled":false,"revision":"`+cfg.Revision+`"}`, 200)
	for _, path := range []string{link, "/lab?run=" + id} {
		if dest := navigationRequest(t, api, "GET", path, "", 307).Header().Get("Location"); dest != "/research" {
			t.Fatal(dest)
		}
	}
	navigationRequest(t, api, "GET", export, "", 409)
	navigationRequest(t, api, "GET", "/api/studio/sessions/"+id, "", 409)
	if strings.Contains(navigationRequest(t, api, "GET", "/api/studio/sessions", "", 200).Body.String(), id) {
		t.Fatal("disabled workspace listed an unscoped historical record")
	}
	deleted := "00000000000000000000000000000def"
	p := scienceWorkflowDecode[research.Project](t, navigationRequest(t, api, "POST", "/api/research/projects", `{"name":"Existing project"}`, 201).Body.Bytes())
	for _, stale := range []string{"/studio?session=" + deleted, "/lab?run=" + deleted} {
		if dest := navigationRequest(t, api, "GET", stale, "", 307).Header().Get("Location"); dest != "/research" {
			t.Fatal(dest)
		}
		if dest := navigationRequest(t, api, "GET", stale+"&project="+p.ID, "", 307).Header().Get("Location"); dest != "/research?project="+p.ID {
			t.Fatal(dest)
		}
	}
	after, err := os.ReadFile(file)
	if err != nil || string(after) != string(data) {
		t.Fatalf("changed historical record: %v", err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("unexpected historical directory: %v", err)
	}
}

func TestNavigationRestoresEvidenceLocatorsWithoutReplayingCommands(t *testing.T) {
	api := openNavigationFixture(t, t.TempDir())
	record := navigationRequest(t, api, "POST", "/api/research/projects", `{"name":"Evidence navigation fixture"}`, 201)
	var project research.Project
	if err := json.Unmarshal(record.Body.Bytes(), &project); err != nil {
		t.Fatal(err)
	}
	for i, route := range []string{
		"/research?view=materials&material=material-a&offset=13&end=25&fingerprint=source",
		"/research?view=notes&note=note-a&offset=4&end=16&revision=2&line=2&column=1",
	} {
		original, err := url.Parse(route + "&project=" + project.ID)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := json.Marshal(map[string]any{"event": i + 1, "route": original.String() + "&command=newProject"})
		navigationRequest(t, api, "POST", "/api/workspace/navigation", string(body), 204)
		restored, err := url.Parse(navigationRequest(t, api, "GET", "/resume", "", 303).Header().Get("Location"))
		if err != nil || restored.Path != original.Path || restored.Query().Encode() != original.Query().Encode() {
			t.Fatalf("restored %v, want %v", restored, original)
		}
	}
}

func TestWorkspaceShellDefaultsToEmbeddedFrontend(t *testing.T) {
	t.Setenv("SCI_STATION_MODERN_UI", "")
	api := openNavigationFixture(t, t.TempDir())
	_, err := web.ReadAsset("app/index.html")
	for _, route := range []string{"/", "/research", "/reader", "/lab", "/studio", "/tools", "/settings"} {
		page := navigationRequest(t, api, "GET", route, "", http.StatusOK).Body.String()
		if err == nil && !strings.Contains(page, `id="root"`) {
			t.Errorf("%s did not serve embedded React app", route)
		}
		if err != nil && !strings.Contains(page, `id="workspace-sidebar"`) {
			t.Errorf("%s did not fall back to the classic shell", route)
		}
	}
}

func TestModernShellUsesOnlyPersistedLegacySuite(t *testing.T) {
	api := openNavigationFixture(t, t.TempDir())
	page := func() string {
		result := httptest.NewRecorder()
		api.writeModernShell(result, []byte("<html><head></head></html>"), "")
		return result.Body.String()
	}
	if fresh := page(); !strings.Contains(fresh, `data-suite=""`) {
		t.Fatal("fresh workspace should use the frontend default")
	}
	for _, suite := range []string{"terracotta", "iris"} {
		encoded, err := json.Marshal(suite)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := api.prefs.update(map[string]json.RawMessage{"color_theme": encoded}); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(page(), `data-suite="`+suite+`"`) {
			t.Errorf("missing saved suite %s", suite)
		}
	}
}

func TestDevUIKitRouteRequiresOptInAndStaysOutsideWorkspaceNavigation(t *testing.T) {
	api := openNavigationFixture(t, t.TempDir())
	t.Setenv("SCI_STATION_DEV_UI_KIT", "")
	navigationRequest(t, api, "GET", "/dev/ui-kit", "", http.StatusNotFound)

	t.Setenv("SCI_STATION_DEV_UI_KIT", "0")
	navigationRequest(t, api, "GET", "/dev/ui-kit", "", http.StatusNotFound)

	t.Setenv("SCI_STATION_DEV_UI_KIT", "1")
	navigationRequest(t, api, "GET", "/static/ui-kit.html", "", http.StatusNotFound)
	navigationRequest(t, api, "POST", "/api/workspace/navigation", `{"event":1,"route":"/dev/ui-kit"}`, http.StatusBadRequest)

	head := navigationRequest(t, api, "HEAD", "/dev/ui-kit", "", http.StatusOK)
	if head.Body.Len() != 0 {
		t.Fatalf("HEAD /dev/ui-kit returned unexpected body: %d bytes", head.Body.Len())
	}
	page := navigationRequest(t, api, "GET", "/dev/ui-kit", "", http.StatusOK).Body.String()
	for _, want := range []string{
		"Sci-Station Living UI Kit",
		`role="switch"`,
		`class="dialog-footer"`,
		`class="diff-view"`,
		`class="empty-row"`,
		`class="disclosure"`,
	} {
		if !strings.Contains(page, want) {
			t.Errorf("/dev/ui-kit missing %q", want)
		}
	}
	for _, forbidden := range []string{`data-workspace-nav`, `id="workspace-sidebar"`, `fetch(`} {
		if strings.Contains(page, forbidden) {
			t.Errorf("/dev/ui-kit unexpectedly contains %q", forbidden)
		}
	}

	// Modern React UI Kit v2 stays opt-in and never exposes raw HTML or docs under /app/.
	navigationRequest(t, api, "GET", "/app/index.html", "", http.StatusNotFound)
	navigationRequest(t, api, "GET", "/app/README.md", "", http.StatusNotFound)
	t.Setenv("SCI_STATION_DEV_UI_KIT", "")
	navigationRequest(t, api, "GET", "/dev/ui-kit-modern", "", http.StatusNotFound)
	t.Setenv("SCI_STATION_DEV_UI_KIT", "1")
	if _, err := web.ReadAsset("app/index.html"); err == nil {
		modern := navigationRequest(t, api, "GET", "/dev/ui-kit-modern", "", http.StatusOK).Body.String()
		if !strings.Contains(modern, `id="root"`) {
			t.Errorf("/dev/ui-kit-modern missing React root mount")
		}
		t.Setenv("SCI_STATION_MODERN_UI", "0")
		if page := navigationRequest(t, api, "GET", "/research?ui=modern", "", 200).Body.String(); !strings.Contains(page, `data-workspace-surface="research"`) {
			t.Error("global classic override must serve the classic page")
		}
		t.Setenv("SCI_STATION_MODERN_UI", "1")
		globalModern := navigationRequest(t, api, "GET", "/research", "", http.StatusOK).Body.String()
		if !strings.Contains(globalModern, `id="root"`) {
			t.Errorf("SCI_STATION_MODERN_UI=1 /research missing React root mount")
		}
		classicOverride := navigationRequest(t, api, "GET", "/settings?ui=classic", "", http.StatusOK).Body.String()
		if !strings.Contains(classicOverride, `href="/static/settings.css"`) {
			t.Errorf("/settings?ui=classic failed to fall back to classic template")
		}
	}
}

func TestWorkspaceNativeMenuScopeFollowsNativeNavigation(t *testing.T) {
	api := openNavigationFixture(t, t.TempDir())
	api.desktop = true
	changes := 0
	api.navigation.onNativeMenuChanged(func() { changes++ })
	for _, test := range []struct {
		agent, route, wantProject string
		event, wantChanges        int
	}{
		{desktopUserAgent, "/research?project=first", "first", 10, 1},
		{"Browser", "/research?project=other", "first", 30, 1},
		{desktopUserAgent, "/lab?project=second", "second", 20, 2},
		{desktopUserAgent, "/research?project=older", "second", 15, 2},
		{desktopUserAgent, "/studio?project=second", "second", 40, 2},
		{desktopUserAgent, "/research", "", 50, 3},
	} {
		body := `{"route":` + strconv.Quote(test.route) + `,"event":` + strconv.Itoa(test.event) + `}`
		request := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8765/api/workspace/navigation", strings.NewReader(body))
		request.Header.Set(localRequestHeader, "1")
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("User-Agent", test.agent)
		response := httptest.NewRecorder()
		api.serve(8765).ServeHTTP(response, request)
		if response.Code != http.StatusNoContent {
			t.Fatalf("save %s from %s: %d %s", test.route, test.agent, response.Code, response.Body.String())
		}
		if project, _ := api.navigation.currentNativeScope(); project != test.wantProject || changes != test.wantChanges {
			t.Errorf("save %s from %s updated menu to %q (%d times), want %q (%d times)",
				test.route, test.agent, project, changes, test.wantProject, test.wantChanges)
		}
	}
}

func TestWorkspaceNativeSettingsAcceleratorFollowsWebView(t *testing.T) {
	api := openNavigationFixture(t, t.TempDir())
	api.desktop = true
	changes := 0
	api.navigation.onNativeMenuChanged(func() { changes++ })
	for _, test := range []struct {
		agent, body string
		custom      bool
		changes     int
	}{
		{desktopUserAgent, `{"route":"/settings","event":10,"customSettingsShortcut":true}`, true, 1},
		{"Browser", `{"route":"/research","event":20}`, true, 1},
		{desktopUserAgent, `{"route":"/settings","event":5}`, true, 1},
		{desktopUserAgent, `{"route":"/lab","event":25,"customSettingsShortcut":true}`, true, 1},
		{desktopUserAgent, `{"route":"/settings","event":30,"customSettingsShortcut":false}`, false, 2},
	} {
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8765/api/workspace/navigation", strings.NewReader(test.body))
		req.Header.Set(localRequestHeader, "1")
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", test.agent)
		res := httptest.NewRecorder()
		api.serve(8765).ServeHTTP(res, req)
		_, custom := api.navigation.currentNativeScope()
		if res.Code != 204 || custom != test.custom || changes != test.changes {
			t.Fatalf("%s: got %d / custom=%v / %d menu changes", test.body, res.Code, custom, changes)
		}
		record, err := api.savedNavigation()
		if err != nil || record["customSettingsShortcut"] != nil {
			t.Fatalf("expected transient menu preference, got %v, %v", record, err)
		}
	}
}
