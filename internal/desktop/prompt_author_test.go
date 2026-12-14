package desktop

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"scistation.local/desktop/internal/gateway"
	"scistation.local/desktop/internal/meeting"
)

func TestPromptAuthorInterviewRequiresReviewedWrite(t *testing.T) {
	type modelRequest struct {
		Model    string `json:"model"`
		System   string `json:"system"`
		Messages []struct {
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"messages"`
	}
	requests := make(chan modelRequest, 4)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var data modelRequest
		if err := json.NewDecoder(r.Body).Decode(&data); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		requests <- data
		answer := `{"message":"What must the result include?"}`
		if len(data.Messages) == 1 && len(data.Messages[0].Content) == 1 &&
			strings.Contains(data.Messages[0].Content[0].Text, "Include confidence intervals") {
			answer = `{"message":"Review this template for the output you requested.","draft":{"title":"Evidence review","description":"Inspect measurements.","system":"State assumptions.","body":"Include confidence intervals and compare measurement regimes."}}`
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id": "msg-fixture", "type": "message", "role": "assistant", "model": data.Model, "stop_reason": "end_turn",
			"content": []map[string]string{{"type": "text", "text": answer}},
			"usage":   map[string]int{"input_tokens": 1, "output_tokens": 1},
		})
	}))
	defer upstream.Close()

	prefs := providerAPISettings(t)
	providerRequest := providerAPIRequests(t, prefs)
	current := scienceWorkflowDecode[providerConfigView](t, providerRequest(versionedProviderAPI, nil, true, http.StatusOK))
	const modelID = "native/fixture"
	profile := gateway.ProviderProfile{
		ID: "native", Name: "Fixture", Kind: "anthropic", BaseURL: upstream.URL + "/v1", Enabled: true,
		Models: []gateway.ProviderModel{{ID: modelID, Model: "fixture-model"}}, KeySlots: []string{"default"},
	}
	current.Profiles = []gateway.ProviderProfile{profile}
	providerRequest(versionedProviderAPI, map[string]any{
		"action": "save_config", "config": current.ProviderConfig, "expected_revision": current.Revision,
	}, true, http.StatusOK)
	providerRequest(versionedProviderAPI, map[string]any{
		"action": "set_slot", "id": profile.ID, "slot_id": "default", "expected_base_url": profile.BaseURL,
		"key": "fixture-interview-key",
	}, true, http.StatusOK)

	host := openNavigationFixture(t, t.TempDir())
	host.prefs = prefs
	h := host.serve(8765)
	input := promptAuthorInput{
		Surface: meeting.PromptPlanner, Model: modelID, Effort: "auto", Language: "en",
		Turns: []promptAuthorTurn{{Role: "user", Text: "Interview me about my research workflow."}},
	}
	ask := func(want int) promptAuthorResult {
		t.Helper()
		body := settingsRequest(t, h, "POST", "prompt-settings/author", input, want)
		if want != http.StatusOK {
			return promptAuthorResult{}
		}
		return scienceWorkflowDecode[promptAuthorResult](t, body)
	}
	first := ask(http.StatusOK)
	if first.Draft != nil || first.Message != "What must the result include?" {
		t.Fatalf("unexpected opening turn: %+v", first)
	}
	checkRequest := func(needles ...string) {
		t.Helper()
		select {
		case request := <-requests:
			if request.Model != "fixture-model" || !strings.Contains(request.System, "through an interview") ||
				len(request.Messages) != 1 || len(request.Messages[0].Content) != 1 {
				t.Fatalf("unexpected gateway request: %+v", request)
			}
			for _, needle := range needles {
				if !strings.Contains(request.Messages[0].Content[0].Text, needle) {
					t.Errorf("missing %q in model request: %s", needle, request.Messages[0].Content[0].Text)
				}
			}
		default:
			t.Fatal("expected a request to the linked model")
		}
	}
	checkRequest("Interview me about my research workflow", "planner")
	input.Turns = append(input.Turns,
		promptAuthorTurn{Role: "assistant", Text: first.Message},
		promptAuthorTurn{Role: "user", Text: "Include confidence intervals."},
	)
	second := ask(http.StatusOK)
	checkRequest("What must the result include?", "Include confidence intervals")
	if second.Draft == nil || !strings.Contains(second.Draft.Body, "confidence intervals") {
		t.Fatalf("could not read the draft: %+v", second)
	}
	template := promptTemplate{
		PromptOverride: meeting.PromptOverride{Surface: input.Surface, System: second.Draft.System, Body: second.Draft.Body},
		Title:          second.Draft.Title, Description: second.Draft.Description, Enabled: true, Active: true,
	}
	preview := func(action string, revision int, current promptTemplate, want int) promptPatchReview {
		t.Helper()
		body := settingsRequest(t, h, "POST", "prompt-settings/preview", promptPatchInput{Revision: revision, Action: action, Template: current}, want)
		if want != http.StatusOK {
			return promptPatchReview{}
		}
		return scienceWorkflowDecode[promptPatchReview](t, body)
	}
	decide := func(review promptPatchReview, action string) {
		t.Helper()
		settingsRequest(t, h, "POST", "prompt-settings/decision", map[string]string{"id": review.ID, "action": action}, http.StatusOK)
	}
	proposal := preview("edit", 0, template, http.StatusOK)
	if prefs.get().PromptLibrary != nil {
		t.Fatal("interview or preview saved before confirmation")
	}
	decide(proposal, "discard")
	if prefs.get().PromptLibrary != nil {
		t.Fatal("rejected proposal was saved")
	}
	decide(preview("edit", 0, template, http.StatusOK), "apply")
	onDisk, err := openSettings(filepath.Dir(prefs.file))
	if err != nil {
		t.Fatal(err)
	}
	library := onDisk.get().PromptLibrary
	saved := library.Templates[0]
	if library.Revision != 1 || !saved.Active || saved.Body != second.Draft.Body {
		t.Fatalf("confirmed draft was not persisted as the default: %+v", library)
	}

	ask(http.StatusConflict)
	if len(requests) != 0 {
		t.Fatal("stale interview sent a provider request")
	}
	input.Revision, input.TemplateID = library.Revision, saved.ID
	ask(http.StatusOK)
	checkRequest("existing_template", "Evidence review")
	preview("remove", library.Revision, saved, http.StatusBadRequest)
	decide(preview("edit", library.Revision, template, http.StatusOK), "apply")
	decide(preview("remove", 2, saved, http.StatusOK), "apply")
	if catalog := prefs.get().PromptLibrary; catalog.Revision != 3 || len(catalog.Templates) != 1 {
		t.Fatalf("deletion did not retain the other template: %+v", catalog)
	}
}

func TestPromptWorkbenchSurface(t *testing.T) {
	h := openNavigationFixture(t, t.TempDir()).serve(8765)
	read := func(path string) string {
		t.Helper()
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8765"+path, nil))
		if w.Code != http.StatusOK {
			t.Fatalf("GET %s returned %d", path, w.Code)
		}
		return w.Body.String()
	}
	settings := read("/settings?section=ai&ui=classic")
	if !strings.Contains(settings, `id="open-prompt-workbench"`) || strings.Contains(settings, `id="prompt-editor"`) {
		t.Fatal("expected a compact AI settings entry")
	}
	workbench := read("/prompts")
	for _, marker := range []string{`data-workspace-surface="prompts"`, `id="prompt-editor"`, `id="btn-ai-assist-prompts"`} {
		if !strings.Contains(workbench, marker) {
			t.Errorf("standalone prompt workbench is missing %s", marker)
		}
	}
}
