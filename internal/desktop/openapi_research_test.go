package desktop

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"scistation.local/desktop/internal/meeting"
	"scistation.local/desktop/internal/research"
)

type openAPIMedia struct {
	Schema *openAPISchema `json:"schema"`
}

// OpenAPI 3.1 uses JSON Schema's string or array forms for type.
type openAPITypes []string

func (types *openAPITypes) UnmarshalJSON(data []byte) error {
	if len(data) > 0 && data[0] == '"' {
		var name string
		if err := json.Unmarshal(data, &name); err != nil {
			return err
		}
		*types = openAPITypes{name}
		return nil
	}
	return json.Unmarshal(data, (*[]string)(types))
}

func (types openAPITypes) match(value any) bool {
	if len(types) == 0 {
		return true
	}
	switch value := value.(type) {
	case nil:
		return slices.Contains(types, "null")
	case string:
		return slices.Contains(types, "string")
	case bool:
		return slices.Contains(types, "boolean")
	case float64:
		return slices.Contains(types, "number") || (math.Trunc(value) == value && slices.Contains(types, "integer"))
	case map[string]any:
		return slices.Contains(types, "object")
	case []any:
		return slices.Contains(types, "array")
	default:
		return false
	}
}

type openAPISchema struct {
	Ref                  string                    `json:"$ref"`
	Types                openAPITypes              `json:"type"`
	Required             []string                  `json:"required"`
	Properties           map[string]*openAPISchema `json:"properties"`
	AdditionalProperties json.RawMessage           `json:"additionalProperties"`
	Items                *openAPISchema            `json:"items"`
	AllOf                []*openAPISchema          `json:"allOf"`
	AnyOf                []*openAPISchema          `json:"anyOf"`
	OneOf                []*openAPISchema          `json:"oneOf"`
}

// TestPublishedResearchOpenAPI follows the downloaded contract through the
// ordinary desktop listener. It checks documented research and Studio
// operations against isolated state.
func TestPublishedResearchOpenAPI(t *testing.T) {
	const host = "http://127.0.0.1:8765"
	dir := t.TempDir()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("CODEX_HOME", filepath.Join(home, ".codex"))
	t.Setenv("CLAUDE_CONFIG_DIR", filepath.Join(home, ".claude"))
	prefs, err := openSettings(dir)
	if err != nil {
		t.Fatal(err)
	}
	const nextModel = "fixture/peer"
	installStudioFixtureCatalog(t, prefs, studioFixtureModel, nextModel)
	lab, err := research.New(filepath.Join(dir, "research"))
	if err != nil {
		t.Fatal(err)
	}
	engine, err := meeting.New(filepath.Join(dir, "studio"), func(context.Context, string, string, string, string) (string, error) {
		return "", errors.New("contract fixture must not call a model")
	}, func() meeting.Settings { return prefs.get().Settings })
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = engine.Shutdown(context.Background()) })
	externalDir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	replacementDir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	lab.SetPathValidator(func(path string, _ research.DirectoryGrant) bool {
		return path == externalDir || path == replacementDir
	})
	server := &apiServer{prefs: prefs, research: lab, meetings: engine}
	api := server.serve(8765)

	readDocument := func(path, contentType string) []byte {
		t.Helper()
		get := httptest.NewRecorder()
		api.ServeHTTP(get, httptest.NewRequest(http.MethodGet, host+path, nil))
		if get.Code != http.StatusOK || get.Header().Get("Content-Type") != contentType {
			t.Fatalf("GET %s: status %d, content type %q", path, get.Code, get.Header().Get("Content-Type"))
		}
		head := httptest.NewRecorder()
		api.ServeHTTP(head, httptest.NewRequest(http.MethodHead, host+path, nil))
		if head.Code != http.StatusOK || head.Header().Get("Content-Type") != contentType || head.Body.Len() != 0 {
			t.Fatalf("HEAD %s: status %d, content type %q, body length %d", path, head.Code, head.Header().Get("Content-Type"), head.Body.Len())
		}
		return get.Body.Bytes()
	}
	guide := readDocument("/api-docs?ui=classic", "text/html; charset=utf-8")
	if !bytes.Contains(guide, []byte(`href="/openapi.json" download="sci-station-openapi.json"`)) {
		t.Fatal("local API guide is missing the contract download")
	}
	if alias := readDocument("/api.html?ui=classic", "text/html; charset=utf-8"); !bytes.Equal(alias, guide) {
		t.Fatal("API guide alias differs from the canonical guide")
	}
	const entry = "/static/modules/api/entry.js"
	if !bytes.Contains(guide, []byte(`type="module" src="`+entry+`"`)) {
		t.Fatal("local API guide is missing its module")
	}
	readDocument(entry, "text/javascript; charset=utf-8")
	download := readDocument("/openapi.json", "application/json; charset=utf-8")
	if asset := readDocument("/static/openapi.json", "application/json; charset=utf-8"); !bytes.Equal(asset, download) {
		t.Fatal("OpenAPI download differs from the embedded specification")
	}
	type responseContract struct {
		Ref     string                  `json:"$ref"`
		Content map[string]openAPIMedia `json:"content"`
	}
	type operationContract struct {
		Path        string
		Method      string
		OperationID string `json:"operationId"`
		RequestBody struct {
			Required bool                    `json:"required"`
			Content  map[string]openAPIMedia `json:"content"`
		} `json:"requestBody"`
		Responses map[string]responseContract `json:"responses"`
	}
	doc := scienceWorkflowDecode[struct {
		Paths      map[string]map[string]json.RawMessage `json:"paths"`
		Components struct {
			Schemas    map[string]*openAPISchema   `json:"schemas"`
			Responses  map[string]responseContract `json:"responses"`
			Parameters map[string]struct {
				Name     string `json:"name"`
				In       string `json:"in"`
				Required bool   `json:"required"`
				Schema   struct {
					Type  string `json:"type"`
					Const string `json:"const"`
				} `json:"schema"`
			} `json:"parameters"`
		} `json:"components"`
	}](t, download)
	marker := doc.Components.Parameters["LocalRequestMarker"]
	if marker.Name != localRequestHeader || marker.In != "header" || !marker.Required || marker.Schema.Type != "string" || marker.Schema.Const != "1" {
		t.Fatalf("OpenAPI request marker differs from the listener: %+v", marker)
	}
	published := make(map[string]operationContract)
	for path, methods := range doc.Paths {
		if !strings.HasPrefix(path, "/api/research/") && !strings.HasPrefix(path, "/api/studio/projects") &&
			path != "/api/studio/sessions" && path != "/api/studio/sessions/{id}" &&
			path != "/api/studio/sessions/{id}/members" && path != "/api/studio/settings" &&
			path != "/api/studio/model-favorites" {
			continue
		}
		for method, raw := range methods {
			if method == "parameters" {
				continue
			}
			operation := scienceWorkflowDecode[operationContract](t, raw)
			id := operation.OperationID
			if id == "" || published[id].Path != "" {
				t.Fatalf("invalid or duplicate operation ID %q at %s %s", id, method, path)
			}
			operation.Path = path
			operation.Method = strings.ToUpper(method)
			published[id] = operation
		}
	}
	checked := make(map[string]bool, len(published))
	t.Cleanup(func() {
		if t.Failed() {
			return
		}
		for id := range published {
			if !checked[id] {
				t.Errorf("published operation lacks a live contract check: %s", id)
			}
		}
	})
	var matchesShape func(any, *openAPISchema) bool
	matchesShape = func(value any, schema *openAPISchema) bool {
		if schema == nil || !schema.Types.match(value) {
			return false
		}
		if schema.Ref != "" && !matchesShape(value, doc.Components.Schemas[strings.TrimPrefix(schema.Ref, "#/components/schemas/")]) {
			return false
		}
		for _, part := range schema.AllOf {
			if !matchesShape(value, part) {
				return false
			}
		}
		if len(schema.AnyOf) > 0 && !slices.ContainsFunc(schema.AnyOf, func(part *openAPISchema) bool {
			return matchesShape(value, part)
		}) {
			return false
		}
		if len(schema.OneOf) > 0 {
			matches := 0
			for _, option := range schema.OneOf {
				if matchesShape(value, option) {
					matches++
				}
			}
			if matches != 1 {
				return false
			}
		}
		switch value := value.(type) {
		case map[string]any:
			for _, key := range schema.Required {
				if _, present := value[key]; !present {
					return false
				}
			}
			closed := string(schema.AdditionalProperties) == "false"
			for key, field := range value {
				if property, known := schema.Properties[key]; known {
					if !matchesShape(field, property) {
						return false
					}
				} else if closed {
					return false
				}
			}
		case []any:
			for _, item := range value {
				if schema.Items != nil && !matchesShape(item, schema.Items) {
					return false
				}
			}
		}
		return true
	}

	projectID, paperID, noteID, presetID, sessionID := "", "", "", "", ""
	run := func(id string, status int, query string, payload any) json.RawMessage {
		t.Helper()
		operation, ok := published[id]
		if !ok {
			t.Fatalf("missing OpenAPI operation %s", id)
		}
		checked[id] = true
		route := strings.NewReplacer("{project}", projectID, "{paper}", paperID, "{note}", noteID, "{preset}", presetID, "{id}", sessionID).Replace(operation.Path)
		var requestBody io.Reader
		var media string
		switch data := payload.(type) {
		case nil:
		case []byte:
			var buffer bytes.Buffer
			form := multipart.NewWriter(&buffer)
			file, err := form.CreateFormFile("file", "fixture.pdf")
			if err != nil {
				t.Fatal(err)
			}
			if _, err := file.Write(data); err != nil {
				t.Fatal(err)
			}
			if err := form.Close(); err != nil {
				t.Fatal(err)
			}
			requestBody, media = &buffer, form.FormDataContentType()
		default:
			encoded, err := json.Marshal(data)
			if err != nil {
				t.Fatal(err)
			}
			if !matchesShape(scienceWorkflowDecode[any](t, encoded), operation.RequestBody.Content["application/json"].Schema) {
				t.Fatalf("%s request does not match the documented JSON shape: %s", id, encoded)
			}
			requestBody, media = bytes.NewReader(encoded), "application/json"
		}
		if media == "" && operation.RequestBody.Required {
			t.Fatalf("%s declares a required request body", id)
		}
		if media != "" {
			base, _, err := mime.ParseMediaType(media)
			if err != nil || operation.RequestBody.Content[base].Schema == nil {
				t.Fatalf("%s has no request schema for %q", id, base)
			}
		}
		r := httptest.NewRequest(operation.Method, host+route+query, requestBody)
		r.Header.Set(localRequestHeader, "1")
		if media != "" {
			r.Header.Set("Content-Type", media)
		}
		w := httptest.NewRecorder()
		api.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s (%s): got %d, want %d: %s", r.Method, r.URL, id, w.Code, status, w.Body)
		}
		response, ok := operation.Responses[strconv.Itoa(w.Code)]
		if !ok {
			t.Fatalf("%s does not document response %d", id, w.Code)
		}
		if response.Ref != "" {
			response, ok = doc.Components.Responses[strings.TrimPrefix(response.Ref, "#/components/responses/")]
			if !ok {
				t.Fatalf("%s has an unresolved response reference", id)
			}
		}
		if w.Body.Len() == 0 {
			if len(response.Content) > 0 {
				t.Fatalf("%s declares response media for an empty body", id)
			}
			return nil
		}
		base, _, err := mime.ParseMediaType(w.Header().Get("Content-Type"))
		format, ok := response.Content[base]
		if err != nil || !ok {
			t.Fatalf("%s: undocumented response media %q", id, w.Header().Get("Content-Type"))
		}
		if base == "application/json" {
			if !matchesShape(scienceWorkflowDecode[any](t, w.Body.Bytes()), format.Schema) {
				t.Fatalf("%s response does not match the documented JSON shape: %s", id, w.Body)
			}
			return w.Body.Bytes()
		}
		return nil
	}
	type object = map[string]any
	fields := func(raw []byte) object { return scienceWorkflowDecode[object](t, raw) }
	run("getModelFavorites", 200, "", nil)
	run("setModelFavorite", 200, "", object{"model_id": studioFixtureModel, "favorite": true})
	sessionRequest := func(topic string, scope object) object {
		payload := object{"topic": topic, "members": studioFixtureMembers(studioFixtureModel), "start_agenda_draft": false}
		for key, value := range scope {
			payload[key] = value
		}
		return payload
	}
	for _, reply := range []object{
		fields(run("getSettings", 200, "", nil)),
		fields(run("updateSettings", 200, "", object{"timeout": 120})),
	} {
		if _, present := reply["allow_edits"]; present {
			t.Fatalf("settings response advertised retired file-write permission: %+v", reply)
		}
	}
	project := fields(run("createResearchProject", 201, "", object{"name": "Contract fixture"}))
	projectID = project["id"].(string)
	projectQuery := "?project=" + projectID
	run("listResearchProjects", 200, "", nil)
	run("getResearchProject", 200, "", nil)
	project = fields(run("updateResearchProject", 200, "", object{"revision": project["revision"], "description": "updated"}))

	run("readResearchProjectFiles", 200, "", nil)
	run("saveResearchProjectFile", 200, "", object{"path": "contract.md", "text": "Project file fixture", "version": "missing"})
	if file := fields(run("readResearchProjectFiles", 200, "?path=contract.md", nil)); file["text"] != "Project file fixture" {
		t.Fatal("project file roundtrip", file)
	}

	run("getResearchDashboardProjects", 200, projectQuery, nil)
	note := fields(run("createResearchNote", 201, "", object{"title": "Observation", "body": "A saved project source."}))
	noteID = note["id"].(string)
	run("listResearchNotes", 200, "", nil)
	run("getResearchNote", 200, "", nil)

	modules := fields(run("getResearchModules", 200, projectQuery, nil))
	run("updateResearchModules", 200, projectQuery, object{"revision": modules["revision"], "action": "set", "id": "ai-lab", "enabled": true})

	metadata := object{"title": "Local API fixture", "skip_metadata_lookup": true, "project_ids": []string{projectID}, "citekey_mode": "{title}-{year}"}
	run("previewResearchPaperImport", 200, "", metadata)
	paper := fields(run("importResearchPaper", 201, "", metadata))
	paperID = paper["id"].(string)
	run("listResearchPapers", 200, projectQuery+"&paper="+paperID, nil)
	run("getResearchPaper", 200, "", nil)
	paper = fields(run("updateResearchPaper", 200, "", object{"revision": paper["revision"], "core_project_ids": []string{projectID}}))
	run("getResearchPaperCitation", 200, "?format=ris", nil)
	citation := fields(run("previewResearchPaperCitation", 200, "", object{"revision": paper["revision"], "source": "library"}))
	run("saveResearchPaperCitation", 200, "", object{"revision": paper["revision"], "format": "ris",
		"text": citation["formats"].(map[string]any)["ris"], "confirmation": citation["confirmations"].(map[string]any)["ris"]})
	run("exportSelectedCitations", 200, "", object{"format": "gb7714", "papers": []object{{"id": paperID, "revision": paper["revision"]}}})
	run("exportResearchLibraryBibtex", 200, projectQuery, nil)
	run("exportResearchPaperBibtex", 200, "", nil)
	run("attachResearchPaperPDF", 200, "", scienceWorkflowPDF("An isolated PDF fixture."))
	run("getResearchPaperPages", 200, "", nil)
	run("getResearchPaperPDF", 200, "", nil)
	run("inspectResearchPaperPDF", 200, "", nil)

	preset := object{"title": "Contract fixture", "mode": "review", "seats": 1, "prompt": "Review local evidence."}
	personal := fields(run("createResearchLabPreset", 201, "", preset))
	presetID = personal["id"].(string)
	run("listResearchLabPresets", 200, "", nil)
	preset["revision"] = personal["revision"]
	personal = fields(run("updateResearchLabPreset", 200, "", preset))
	run("deleteResearchLabPreset", 204, "", object{"revision": personal["revision"]})

	config := fields(run("getResearchLabContext", 200, projectQuery, nil))
	run("updateResearchLabContext", 200, "", object{"projectId": projectID, "revision": config["revision"], "operation": "mcp", "confirmed": true, "value": false})
	source := fields(run("previewResearchLabSource", 200, "", object{"projectId": projectID, "location": object{"kind": "note", "id": noteID}}))
	run("prepareResearchLabSourceMaterials", 200, "", object{"projectId": projectID, "citations": []object{
		{"kind": "note", "id": noteID, "hash": source["hash"], "quote": source["text"]},
	}})

	impact := fields(run("previewResearchPaperRemoval", 200, "", nil))
	run("confirmResearchPaperRemoval", 204, "?revision="+strconv.Itoa(int(impact["revision"].(float64)))+"&confirmation="+impact["confirmation"].(string), nil)
	run("archiveResearchProject", 204, "?revision="+strconv.Itoa(int(project["revision"].(float64))), nil)
	project = fields(run("restoreResearchProject", 200, "", object{"revision": project["revision"].(float64) + 1}))
	run("trashResearchProject", 204, "", object{"revision": project["revision"]})

	// The active project and its imported rules use the stable project ID.
	var projects struct{ Projects []research.Project }
	projects = scienceWorkflowDecode[struct{ Projects []research.Project }](t,
		run("registerStudioProject", 200, "", object{"path": externalDir}))
	if len(projects.Projects) != 1 || projects.Projects[0].Path != externalDir {
		t.Fatalf("unexpected active project list: %+v", projects)
	}
	projectID = projects.Projects[0].ID
	run("getStudioProjects", 200, "", nil)
	writeProjectTestFile(t, externalDir, "AGENTS.md", "Local project-rule fixture.")
	preview := fields(run("importStudioProjects", 200, "", object{"action": "preview", "paths": []string{externalDir}}))
	row := preview["projects"].([]any)[0].(object)
	if row["id"] != projectID {
		t.Fatalf("preview did not include the active project ID: %+v", row)
	}
	rule := row["rules"].([]any)[0].(object)
	ref := object{"path": rule["path"], "digest": rule["digest"]}
	run("importStudioProjects", 200, "", object{"action": "apply", "selections": []object{
		{"id": projectID, "path": externalDir, "rules": []object{ref}},
	}})
	activeQuery := "?id=" + projectID
	byID := fields(run("getStudioProjectRules", 200, activeQuery, nil))
	saved := byID["rules"].([]any)
	if byID["project"].(object)["id"] != projectID || len(saved) != 1 || saved[0].(object)["digest"] != ref["digest"] {
		t.Fatalf("unexpected rule snapshot for project %s: %+v", projectID, byID)
	}
	pathAssertion := "&path=" + url.QueryEscape(externalDir)
	run("getStudioProjectRules", 200, activeQuery+pathAssertion, nil)
	run("getStudioProjectRules", 404, activeQuery+"&path="+url.QueryEscape(replacementDir), nil)
	run("getStudioProjectRules", 400, "?path="+url.QueryEscape(externalDir), nil)
	disabled := fields(run("disableStudioProjectRule", 200, "", object{"id": projectID, "path": externalDir, "rule": ref}))
	if len(disabled["rules"].([]any)) != 0 {
		t.Fatalf("disabled rule remains in the active snapshot: %+v", disabled)
	}

	// An obsolete registry file is ignored by both candidate discovery and rules reads.
	archivePath := filepath.Join(dir, "legacy-fixture")
	const oldText = "Historical project-rule fixture."
	historical := object{archivePath: object{"path": archivePath, "rules": []object{{
		"path": "AGENTS.md", "source": "AGENTS.md", "text": oldText, "digest": research.RoundtableRuleDigest(oldText),
	}}}}
	archive, err := json.Marshal(historical)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "projects.json"), archive, 0600); err != nil {
		t.Fatal(err)
	}
	run("getProjectImportCandidates", 200, "", nil)
	run("getStudioProjectRules", 400, "?legacy=1&path="+url.QueryEscape(archivePath), nil)

	projectQuery = "?project=" + projectID
	globalQuery := "?scope=global"
	external := fields(run("getResearchProject", 200, "", nil))
	if external["conversationGeneration"] != nil {
		t.Fatalf("generation zero must be omitted: %+v", external)
	}
	projectDraft := fields(run("saveResearchLabDraft", 200, projectQuery, object{"text": "Previous project draft", "revision": 0}))
	run("saveResearchLabDraft", 200, globalQuery, object{"text": "Global draft", "revision": 0})
	session := fields(run("createStudioSession", 201, "", sessionRequest("Earlier project session", object{"project": externalDir})))
	if session["project_id"] != projectID {
		t.Fatalf("the authorized path did not resolve to the stable project ID: %+v", session)
	}
	sessionID = session["id"].(string)
	run("getStudioSession", 200, "", nil)
	members := fields(run("getStudioSessionMembers", 200, "", nil))["members"].([]any)
	if len(members) != 1 || members[0].(object)["id"] != "member-1" || members[0].(object)["model"] != studioFixtureModelID(studioFixtureModel) {
		t.Fatalf("unexpected current member configuration: %+v", members)
	}
	nextModelID := studioFixtureModelID(nextModel)
	changed := fields(run("changeStudioSessionMember", 200, "", object{"seat_id": "member-1", "model": nextModelID, "effort": "auto", "expected_version": 0}))
	member := changed["members"].([]any)[0].(object)
	if member["id"] != "member-1" || member["model"] != nextModelID || member["version"] != float64(1) {
		t.Fatalf("member update did not retain seat ID and publish the new configuration: %+v", member)
	}
	run("saveResearchLabDraft", 200, projectQuery+"&thread="+sessionID, object{"text": "Previous thread draft", "revision": 0})

	change := object{"revision": external["revision"], "path": replacementDir}
	confirmation := fields(run("updateResearchProjectDirectory", 409, "", change))
	if confirmation["code"] != "confirmation_required" {
		t.Fatalf("expected confirmation before replacing a directory: %+v", confirmation)
	}
	run("getStudioSession", 200, "", nil)
	kept := fields(run("getResearchLabDraft", 200, projectQuery, nil))
	if kept["text"] != projectDraft["text"] {
		t.Fatalf("unconfirmed change altered the existing draft: %+v", kept)
	}
	change["resetConversations"] = true
	rebound := fields(run("updateResearchProjectDirectory", 200, "", change))
	if rebound["id"] != projectID || rebound["path"] != replacementDir ||
		rebound["conversationGeneration"] != float64(1) || rebound["conversationResetPending"] != nil {
		t.Fatalf("expected a completed reassignment of the existing project: %+v", rebound)
	}
	run("getStudioSession", 404, "", nil)
	list := fields(run("listStudioSessions", 200, "", nil))
	if len(list["sessions"].([]any)) != 0 {
		t.Fatalf("retired conversations are still listed: %+v", list)
	}
	currentQuery := projectQuery + "&conversationGeneration=1"
	run("getResearchLabDraft", 404, currentQuery+"&thread="+sessionID, nil)
	run("getResearchLabDraft", 409, projectQuery, nil)
	run("saveResearchLabDraft", 409, projectQuery, object{"text": "Late project draft", "revision": 0})
	cleared := fields(run("getResearchLabDraft", 200, currentQuery, nil))
	if cleared["text"] != "" || cleared["revision"] != float64(0) {
		t.Fatalf("expected an empty new-generation draft: %+v", cleared)
	}
	if globalDraft := fields(run("getResearchLabDraft", 200, globalQuery+"&conversationGeneration=1", nil)); globalDraft["text"] != "Global draft" {
		t.Fatalf("reset affected unrelated global draft: %+v", globalDraft)
	}
	run("createStudioSession", 409, "", sessionRequest("Stale project generation", object{"projectId": projectID}))
	current := fields(run("createStudioSession", 201, "", sessionRequest("Current project session", object{
		"projectId": projectID, "conversationGeneration": 1,
	})))
	sessionID = current["id"].(string)

	// Interrupt cleanup after the documented directory change has committed.
	lab.SetConversationReset(func(_ string, begin func() error) error {
		if err := begin(); err != nil {
			return err
		}
		return errors.New("fixture cleanup interrupted")
	})
	change = object{"revision": rebound["revision"], "path": externalDir, "resetConversations": true}
	failed := fields(run("updateResearchProjectDirectory", 503, "", change))
	if failed["code"] != "reset_pending" {
		t.Fatalf("directory change did not publish pending recovery: %+v", failed)
	}
	pending := fields(run("getResearchProject", 200, "", nil))
	if pending["conversationResetPending"] != true || pending["conversationGeneration"] != float64(2) {
		t.Fatalf("project response did not expose the interrupted cleanup: %+v", pending)
	}
	run("getResearchLabDraft", 409, projectQuery+"&conversationGeneration=2", nil)
	run("createStudioSession", 409, "", sessionRequest("Cleanup still pending", object{"projectId": projectID, "conversationGeneration": 2}))
	lab.SetConversationReset(engine.ResetProjectSessions)
	change["revision"] = pending["revision"]
	recovered := fields(run("updateResearchProjectDirectory", 200, "", change))
	if recovered["conversationResetPending"] != nil || recovered["conversationGeneration"] != float64(2) {
		t.Fatalf("retry of unfinished cleanup changed the committed generation: %+v", recovered)
	}
	run("getStudioSession", 404, "", nil)
	run("getResearchLabDraft", 200, projectQuery+"&conversationGeneration=2", nil)

	external = fields(run("getResearchProject", 200, "", nil))
	run("updateResearchProjectDirectory", 200, "", object{"revision": external["revision"], "path": ""})
	run("getStudioProjectRules", 200, activeQuery, nil)
	run("getStudioProjectRules", 403, activeQuery+pathAssertion, nil)

	global := fields(run("createStudioSession", 201, "", sessionRequest("Global session", object{"scope": "global"})))
	if _, present := global["project_id"]; present || global["project"] != "" {
		t.Fatalf("global session has a project binding: %+v", global)
	}
}
