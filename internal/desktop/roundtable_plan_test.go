package desktop

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"scistation.local/desktop/internal/gateway"
	"scistation.local/desktop/internal/meeting"
)

const sampleRoundtablePlan = `{"question":" Is the sample biased? ","method":"Check independent samples.","expected_result":"A bias estimate and gaps.","roles":["Inspect the data.","Check the method."]}`

func TestRoundtablePlanProposesAndRevisesWithoutStarting(t *testing.T) {
	dir := projectTestDir(t)
	host := &apiServer{prefs: providerAPISettings(t), research: meetingProjectService(t, dir)}
	project := testMeetingProject(t, host, dir)
	writeProjectTestFile(t, dir, "AGENTS.md", "private project instructions")
	var calls atomic.Int32
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var req struct {
			Model    string
			Tools    json.RawMessage
			Messages []struct{ Role, Content string }
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Model != "lead" || req.Tools != nil ||
			len(req.Messages) != 2 || req.Messages[0].Role != "system" || req.Messages[1].Role != "user" ||
			!strings.Contains(req.Messages[0].Content, "expected_result") {
			t.Errorf("expected an isolated request to the first model, got %+v (%v)", req, err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		prompt := req.Messages[1].Content
		for _, private := range []string{dir, project.ID, "private project instructions", "native/lead", "native/peer"} {
			if strings.Contains(prompt, private) || strings.Contains(req.Messages[0].Content, private) {
				t.Errorf("planning shared private workspace details: %s", prompt)
			}
		}
		var in struct {
			Topic, Background, Suggestion, Language string
			Seats                                   int `json:"seat_count"`
			Previous                                *meeting.RoundtablePlan
		}
		dec := json.NewDecoder(strings.NewReader(prompt))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&in); err != nil || in.Topic != "Sampling bias" || in.Background != "Study B" {
			t.Errorf("model received the wrong inputs: %s", prompt)
		}
		answer := sampleRoundtablePlan
		switch in.Suggestion {
		case "":
			if in.Language != "en" || in.Seats != 2 || in.Previous != nil {
				t.Errorf("unexpected initial prompt: %s", prompt)
			}
		case "先看样本量":
			if in.Language != "zh-CN" || in.Seats != 3 || in.Previous == nil || in.Previous.Question != "Is the sample biased?" {
				t.Errorf("revision lost the previous plan or selected count: %s", prompt)
			}
			answer = `{"question":"样本量是否足够？","method":"先看样本量。","expected_result":"偏差及证据缺口。","roles":["核对样本量","检查方法","复核误差"]}`
		case "cancel":
			cancel()
		case "invalid":
			answer = `{"question":"do not expose raw provider output"}`
		default:
			t.Errorf("unexpected model request: %s", prompt)
		}
		fmt.Fprintf(w, `{"choices":[{"finish_reason":"stop","message":{"content":%q}}]}`, answer)
	}))
	defer upstream.Close()
	profiles := host.prefs.providerProfiles
	config, revision := profiles.snapshot()
	profile := gateway.ProviderProfile{
		ID: "native", Name: "Fixture", Kind: "custom", Enabled: true, BaseURL: upstream.URL + "/v1",
		KeySlots: []string{"default"}, Models: []gateway.ProviderModel{
			{ID: "native/peer", Model: "peer", Protocols: []string{"chat"}},
			{ID: "native/lead", Model: "lead", Protocols: []string{"chat"}},
		},
	}
	config.Profiles = []gateway.ProviderProfile{profile}
	if err := profiles.saveConfig(config, revision); err != nil {
		t.Fatal(err)
	}
	providerAPIRequests(t, host.prefs)(versionedProviderAPI, map[string]any{
		"action": "set_slot", "id": profile.ID, "slot_id": "default", "expected_base_url": profile.BaseURL, "key": "fixture-key",
	}, true, 200)
	engine, err := meeting.New(t.TempDir(), gatewayCall(studioGateway(host.prefs)), func() meeting.Settings { return host.prefs.get().Settings })
	if err != nil {
		t.Fatal(err)
	}
	host.meetings = engine
	defer engine.Shutdown(context.Background())
	h := host.serve(8765)
	in := roundtablePlanRequest{ProjectID: project.ID, Topic: "Sampling bias", Background: "Study B", Models: []string{"native/lead", "native/peer"}, Language: "en"}
	ask := func() meeting.RoundtablePlan {
		t.Helper()
		return scienceWorkflowDecode[meeting.RoundtablePlan](t, settingsRequest(t, h, "POST", "roundtable-plan", in, 200))
	}
	first := ask()
	if first.Question != "Is the sample biased?" || len(first.Roles) != 2 {
		t.Fatalf("unexpected first plan: %+v", first)
	}
	in.Previous, in.Suggestion, in.Language = &first, "先看样本量", "zh-CN"
	// One configured model can cover several distinct analytical tasks.
	config, revision = profiles.snapshot()
	config.Profiles[0].Models = config.Profiles[0].Models[1:]
	if err := profiles.saveConfig(config, revision); err != nil {
		t.Fatal(err)
	}
	in.Models = []string{"native/lead", "native/lead", "native/lead"}
	if next := ask(); len(next.Roles) != 3 || next.Method != "先看样本量。" || next.Roles[1] != "检查方法" {
		t.Fatalf("unexpected revision: %+v", next)
	}

	in.Suggestion = "invalid"
	if got := settingsRequest(t, h, "POST", "roundtable-plan", in, 502); bytes.Contains(got, []byte("raw provider output")) {
		t.Fatal("invalid provider output leaked")
	}
	in.Suggestion = "cancel"
	data, _ := json.Marshal(in)
	r := httptest.NewRequestWithContext(ctx, "POST", "/api/studio/roundtable-plan", bytes.NewReader(data))
	w := httptest.NewRecorder()
	host.studio(w, r)
	if w.Code != http.StatusRequestTimeout || calls.Load() != 4 {
		t.Fatalf("expected cancellation with four total calls, got %d %s and %d calls", w.Code, w.Body.String(), calls.Load())
	}
	if sessions, err := engine.List(); err != nil || len(sessions) != 0 {
		t.Fatalf("planning changed the session archive: %+v (%v)", sessions, err)
	}
}

func TestRoundtablePlanValidation(t *testing.T) {
	dir := projectTestDir(t)
	host := &apiServer{research: meetingProjectService(t, dir), prefs: installStudioFixtureCatalog(t, nil, "lead", "peer")}
	project := testMeetingProject(t, host, dir)
	h := host.serve(8765)
	input := roundtablePlanRequest{Scope: "global", Language: "en", Topic: "test", Models: []string{"fixture/lead", "fixture/peer"}}
	settingsRequest(t, h, "GET", "roundtable-plan", nil, 405)
	for name, edit := range map[string]func(*roundtablePlanRequest){
		"no scope":                func(in *roundtablePlanRequest) { in.Scope = "" },
		"conflicting scope":       func(in *roundtablePlanRequest) { in.ProjectID = project.ID },
		"empty question":          func(in *roundtablePlanRequest) { in.Topic = " " },
		"unsupported language":    func(in *roundtablePlanRequest) { in.Language = "" },
		"one model":               func(in *roundtablePlanRequest) { in.Models = in.Models[:1] },
		"seven models":            func(in *roundtablePlanRequest) { in.Models = make([]string, 7) },
		"unavailable participant": func(in *roundtablePlanRequest) { in.Models = []string{"fixture/lead", "missing"} },
		"invalid previous plan":   func(in *roundtablePlanRequest) { in.Previous = &meeting.RoundtablePlan{} },
		"private credential":      func(in *roundtablePlanRequest) { in.Background = "sk-12345678901234567890" },
		"oversized text":          func(in *roundtablePlanRequest) { in.Suggestion = strings.Repeat("长", 4001) },
	} {
		t.Run(name, func(t *testing.T) {
			in := input
			edit(&in)
			settingsRequest(t, h, "POST", "roundtable-plan", in, 400)
		})
	}
	stale := input
	stale.Scope, stale.ProjectID, stale.ConversationGeneration = "", project.ID, 1
	settingsRequest(t, h, "POST", "roundtable-plan", stale, 409)
	stale.ProjectID = "unknown"
	settingsRequest(t, h, "POST", "roundtable-plan", stale, 404)

	ctx, cancel := context.WithDeadline(t.Context(), time.Now().Add(-time.Second))
	defer cancel()
	body, _ := json.Marshal(input)
	w := httptest.NewRecorder()
	host.studio(w, httptest.NewRequestWithContext(ctx, "POST", "/api/studio/roundtable-plan", bytes.NewReader(body)))
	if w.Code != http.StatusGatewayTimeout {
		t.Fatalf("expired request: %d %s", w.Code, w.Body.String())
	}

	cfg := scienceWorkflowDecode[struct{ Revision string }](t, navigationRequest(t, host, "GET", "/api/research/modules", "", 200).Body.Bytes())
	navigationRequest(t, host, "PATCH", "/api/research/modules", `{"id":"ai-lab","action":"set","enabled":false,"revision":"`+cfg.Revision+`"}`, 200)
	settingsRequest(t, h, "POST", "roundtable-plan", input, 409)
}

func TestRoundtablePlanStrictOutput(t *testing.T) {
	if plan, ok := decodeRoundtablePlan("```json\n"+sampleRoundtablePlan+"\n```", 2); !ok || plan.Question != "Is the sample biased?" {
		t.Fatalf("valid fenced response rejected: %+v", plan)
	}
	if _, ok := decodeRoundtablePlan(sampleRoundtablePlan, 3); ok {
		t.Fatal("accepted two roles for three participants")
	}
	for _, raw := range []string{
		sampleRoundtablePlan + "{}",
		strings.Replace(sampleRoundtablePlan, `"method"`, `"tools":[],"method"`, 1),
		strings.Replace(sampleRoundtablePlan, "Check the method.", " ", 1),
		strings.Replace(sampleRoundtablePlan, "Check the method.", "sk-12345678901234567890", 1),
		strings.Replace(sampleRoundtablePlan, "Check the method.", strings.Repeat("a", 301), 1),
	} {
		if _, ok := decodeRoundtablePlan(raw, 2); ok {
			t.Errorf("accepted invalid output: %s", raw)
		}
	}
}
