package desktop

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"scistation.local/desktop/internal/credentials"
	"scistation.local/desktop/internal/gateway"
	"scistation.local/desktop/internal/meeting"
)

func providerFixtureKeys() func(string, string) credentials.Store {
	var mu sync.Mutex
	keys := map[[2]string]*mockMinerKeychain{}
	return func(id, endpoint string) credentials.Store {
		mu.Lock()
		defer mu.Unlock()
		index := [2]string{id, endpoint}
		if keys[index] == nil {
			keys[index] = &mockMinerKeychain{}
		}
		return keys[index]
	}
}

func TestProviderKeyUpdateChecksExpectedEndpoint(t *testing.T) {
	const oldKey = "fixture-previous-endpoint-key"
	const newKey = "fixture-current-endpoint-key"
	keys := providerFixtureKeys()
	store, err := openProviderProfiles(t.TempDir(), keys)
	if err != nil {
		t.Fatal(err)
	}
	config, revision := store.snapshot()
	config.Profiles = []gateway.ProviderProfile{{
		ID: "custom", Name: "Fixture", Kind: "custom", Enabled: true, BaseURL: "https://EXAMPLE.test/v1/",
		KeySlots: []string{credentials.DefaultProviderSlot},
		Models:   []gateway.ProviderModel{{ID: "fixture-model", Model: "fixture-model", Protocols: []string{"chat"}}},
	}}
	if err := store.saveConfig(config, revision); err != nil {
		t.Fatal(err)
	}
	profile := store.ProviderConfig().Profiles[0]
	server := &apiServer{}
	post := func(action, key string, expected *string, wantStatus int) {
		t.Helper()
		input := map[string]string{"action": action, "id": profile.ID, "slot_id": credentials.DefaultProviderSlot, "key": key}
		if expected != nil {
			input["expected_base_url"] = *expected
		}
		body, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest(http.MethodPost, versionedProviderAPI, bytes.NewReader(body))
		w := httptest.NewRecorder()
		server.applyProviderConfigAction(store, w, r)
		if w.Code != wantStatus {
			t.Fatalf("%s returned %d, want %d: %s", action, w.Code, wantStatus, w.Body.String())
		}
		if strings.Contains(w.Body.String(), oldKey) || strings.Contains(w.Body.String(), newKey) {
			t.Fatal("HTTP API exposed a provider key")
		}
	}

	old := keys(profile.ID, profile.BaseURL).(*mockMinerKeychain)
	old.err = errors.New("fixture credential store unavailable")
	post("set_slot", oldKey, &profile.BaseURL, http.StatusServiceUnavailable)
	if old.value != "" || len(store.ProviderConfig().Profiles) != 1 {
		t.Fatal("failed key write changed the credential or saved profile")
	}
	old.err = nil
	post("set_slot", oldKey, &profile.BaseURL, http.StatusOK)
	if old.value != oldKey {
		t.Fatal("retry did not store the key at the confirmed endpoint")
	}
	post("clear_slot", "", nil, http.StatusBadRequest)
	post("clear_slot", "", &profile.BaseURL, http.StatusOK)

	current := profile
	current.BaseURL = "https://other.example.test/v1"
	config, revision = store.snapshot()
	config.Profiles[0] = current
	if err := store.saveConfig(config, revision); err != nil {
		t.Fatal(err)
	}
	post("set_slot", newKey, nil, http.StatusBadRequest)
	post("set_slot", newKey, &current.BaseURL, http.StatusOK)
	next := keys(current.ID, current.BaseURL).(*mockMinerKeychain)
	post("set_slot", oldKey, &profile.BaseURL, http.StatusConflict)
	post("clear_slot", "", &profile.BaseURL, http.StatusConflict)
	if old.value != "" || next.value != newKey {
		t.Fatal("stale key request changed a credential")
	}
	post("clear_slot", "", &current.BaseURL, http.StatusOK)
	if next.value != "" {
		t.Fatal("correct endpoint did not clear its key")
	}
}

func TestDirectProviderUsesNormalMeetingAndModelCatalog(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	const saved = "fixture-direct-profile-key"
	const temporary = "fixture-one-time-connection-key"
	var calls, variant atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/self-hosted/v1/chat/completions" ||
			r.Header.Get(desktopCredentialHeader) != "" || r.Header.Get("X-Magpie-Session") != "" {
			t.Error("wrong outbound direct provider request")
			http.Error(w, "unexpected request", 400)
			return
		}
		calls.Add(1)
		var body struct {
			Model       string                           `json:"model"`
			Temperature float64                          `json:"temperature"`
			MaxTokens   int                              `json:"max_tokens"`
			Stream      bool                             `json:"stream"`
			Messages    []struct{ Role, Content string } `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Model != "fixture/testing" || body.Temperature != 0.45 || body.MaxTokens != 1800 || !body.Stream || len(body.Messages) == 0 {
			t.Error("lost direct provider configuration")
			http.Error(w, "invalid payload", 400)
			return
		}
		last := body.Messages[len(body.Messages)-1].Content
		key, message := saved, `{"action":"say","text":"Verified in the existing roundtable."}`
		switch {
		case last == "Reply with OK.":
			key, message = temporary, "OK"
		case strings.HasPrefix(last, "AGENDA DRAFT REQUEST"):
			message = `{"agenda":[{"title":"Review the calculation","kind":"discussion"}]}`
		}
		if r.Header.Get("Authorization") != "Bearer "+key {
			t.Error("wrong direct provider credential")
			http.Error(w, "wrong authorization", 403)
			return
		}
		switch variant.Load() {
		case 1:
			http.Redirect(w, r, "/redirected", http.StatusTemporaryRedirect)
		case 2:
			w.Header().Set("Content-Type", "text/event-stream")
			split := len(saved) / 2
			for _, delta := range []string{"Safe prefix ", saved[:split], saved[split:]} {
				fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%q}}]}\n\n", delta)
			}
			io.WriteString(w, "data: {\"choices\":[{\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
		default:
			fmt.Fprintf(w, `{"choices":[{"finish_reason":"stop","message":{"content":%q}}]}`, message)
		}
	}))
	defer upstream.Close()
	dir := t.TempDir()
	prefs, err := openSettings(dir)
	if err != nil {
		t.Fatal(err)
	}
	keys := providerFixtureKeys()
	prefs.providerProfiles, err = openProviderProfiles(dir, keys)
	if err != nil {
		t.Fatal(err)
	}
	engine, err := meeting.New(filepath.Join(dir, "studio"), gatewayCall(studioGateway(prefs)), func() meeting.Settings { return prefs.get().Settings })
	if err != nil {
		t.Fatal(err)
	}
	defer engine.Shutdown(context.Background())
	host := openNavigationFixture(t, t.TempDir())
	host.desktop, host.minerCreds, host.prefs, host.meetings = true, newMinerCredentials(&mockMinerKeychain{}), prefs, engine
	api := host.serve(18765)
	do := func(method, path string, input any, proof string, want int) []byte {
		t.Helper()
		data, _ := json.Marshal(input)
		r := httptest.NewRequest(method, "http://127.0.0.1:18765"+path, bytes.NewReader(data))
		r.Header.Set(localRequestHeader, "1")
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set(desktopCredentialHeader, proof)
		w := httptest.NewRecorder()
		api.ServeHTTP(w, r)
		if strings.Contains(w.Body.String(), saved) || strings.Contains(w.Body.String(), temporary) {
			t.Fatal("HTTP API exposed a provider key")
		}
		if w.Code != want {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, w.Code, want, w.Body.String())
		}
		return w.Body.Bytes()
	}
	proof := host.minerCreds.proof
	do("GET", versionedProviderAPI, nil, "", 403)
	temperature := 0.45
	model := "self-hosted/fixture"
	profile := gateway.ProviderProfile{
		ID: "self-hosted", Name: "Self-hosted Fixture", BaseURL: upstream.URL + "/self-hosted/v1", Kind: "custom", Enabled: true,
		KeySlots: []string{credentials.DefaultProviderSlot},
		Models:   []gateway.ProviderModel{{ID: model, Model: "fixture/testing", Protocols: []string{"chat"}, Temperature: &temperature, MaxTokens: 1800}},
	}
	do("POST", versionedProviderAPI, map[string]any{"action": "test_model", "provider": profile, "model_id": model, "key": temporary}, proof, 200)
	if _, err := os.Stat(filepath.Join(dir, "provider-profiles.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("connection test should leave no persisted profile")
	}
	initial := scienceWorkflowDecode[providerConfigView](t, do("GET", versionedProviderAPI, nil, proof, 200))
	config := initial.ProviderConfig
	config.Profiles = []gateway.ProviderProfile{profile}
	save := func(revision string) providerConfigView {
		return scienceWorkflowDecode[providerConfigView](t, do("POST", versionedProviderAPI, map[string]any{
			"action": "save_config", "config": config, "expected_revision": revision,
		}, proof, 200))
	}
	current := save(initial.Revision)
	if current.Revision == initial.Revision || calls.Load() != 1 {
		t.Fatal("saving metadata did not advance the revision or submitted an unexpected provider call")
	}
	setKey := map[string]any{"action": "set_slot", "id": profile.ID, "slot_id": credentials.DefaultProviderSlot, "expected_base_url": profile.BaseURL, "key": saved}
	do("POST", versionedProviderAPI, setKey, "", 403)
	do("POST", versionedProviderAPI, setKey, proof, 200)
	b := do("GET", versionedProviderAPI, nil, proof, 200)
	if view := scienceWorkflowDecode[providerConfigView](t, b); len(view.KeyStatus) != 1 || !view.KeyStatus[0].Configured {
		t.Fatal("saved key status missing")
	}

	catalog := scienceWorkflowDecode[gateway.Catalog](t, do("GET", "/api/studio/models", nil, "", 200))
	if len(catalog.Models) != 1 || catalog.DefaultModel != model || catalog.MagpieError != "" {
		t.Fatal("direct models must remain available with external Magpie disabled")
	}
	project, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	scope := testMeetingProject(t, host, project)
	s := scienceWorkflowDecode[meeting.Session](t, do("POST", "/api/studio/sessions", map[string]any{
		"topic": "Check the fixture calculation", "projectId": scope.ID, "members": []meeting.Member{{Model: model, Effort: "auto"}},
	}, "", 201))
	if s.ProjectID != scope.ID || len(s.Members) != 1 || s.Members[0].Source != "openai-compatible" {
		t.Fatal("regular session did not bind the project and catalog model")
	}
	sessionPath := "/api/studio/sessions/" + s.ID
	waitFor := func(ready func(meeting.Session) bool) meeting.Session {
		t.Helper()
		for stop := time.Now().Add(3 * time.Second); time.Now().Before(stop); {
			s := scienceWorkflowDecode[meeting.Session](t, do("GET", sessionPath, nil, "", 200))
			if ready(s) {
				return s
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal("timed out for existing meeting engine")
		return meeting.Session{}
	}
	waitFor(func(s meeting.Session) bool { return s.AgendaDraftStatus == "ready" })
	do("POST", sessionPath+"/run", map[string]any{"expected_round": 0}, "", 202)
	s = waitFor(func(s meeting.Session) bool { return s.Status != "running" && len(s.Rounds) > 0 })
	b, _ = json.Marshal(s.Rounds)
	if s.Status != "ready" || !bytes.Contains(b, []byte("Verified in the existing roundtable.")) {
		t.Fatal("direct provider did not produce a public turn")
	}

	reopened, err := openProviderProfiles(dir, keys)
	if err != nil {
		t.Fatal(err)
	}
	if configured, err := reopened.slotStatus(reopened.ProviderConfig().Profiles[0], credentials.DefaultProviderSlot); err != nil || !configured {
		t.Fatal("saved credential not available after reopening")
	}
	metadata, _ := os.ReadFile(filepath.Join(dir, "provider-profiles.json"))
	if bytes.Contains(metadata, []byte(saved)) || bytes.Contains(metadata, []byte(temporary)) {
		t.Fatal("provider key was persisted to the profile file")
	}
	variant.Store(1)
	if _, err := studioGateway(prefs).Generate(context.Background(), model, "auto", "", "redirect fixture", ""); err == nil ||
		!strings.Contains(err.Error(), "HTTP 307") {
		t.Fatal("provider did not reject a redirect")
	}
	variant.Store(2)
	var observed strings.Builder
	if result, err := studioGateway(prefs).GenerateWithImages(context.Background(), model, "auto", "", "echo fixture", "", nil, func(text string) {
		if text == "" {
			observed.Reset()
		} else {
			observed.WriteString(text)
		}
	}); err == nil || result != "" || observed.Len() != 0 {
		t.Fatal("direct output leaked a credential echoed across events")
	}
	do("POST", versionedProviderAPI, map[string]any{
		"action": "clear_slot", "id": profile.ID, "slot_id": credentials.DefaultProviderSlot, "expected_base_url": profile.BaseURL,
	}, proof, 200)
	config.Profiles = []gateway.ProviderProfile{}
	if removed := save(current.Revision); len(removed.Profiles) != 0 || len(removed.KeyStatus) != 0 {
		t.Fatal("cleared provider was not removed")
	}
}
