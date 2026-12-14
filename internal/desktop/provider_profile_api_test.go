package desktop

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"scistation.local/desktop/internal/gateway"
)

const versionedProviderAPI = "/api/settings/provider-profiles?version=2"

func providerAPIRequests(t *testing.T, prefs *settingsStore) func(string, any, bool, int) []byte {
	t.Helper()
	host := openNavigationFixture(t, t.TempDir())
	host.desktop, host.prefs, host.minerCreds = true, prefs, newMinerCredentials(&mockMinerKeychain{})
	handler := host.serve(18765)
	return func(path string, input any, desktopProof bool, want int) []byte {
		t.Helper()
		method := http.MethodGet
		if input != nil {
			method = http.MethodPost
		}
		body, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest(method, "http://127.0.0.1:18765"+path, bytes.NewReader(body))
		r.Header.Set(localRequestHeader, "1")
		r.Header.Set("Content-Type", "application/json")
		if desktopProof {
			r.Header.Set(desktopCredentialHeader, host.minerCreds.proof)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, w.Code, want, w.Body.String())
		}
		return w.Body.Bytes()
	}
}

func providerAPISettings(t *testing.T) *settingsStore {
	t.Helper()
	dir := t.TempDir()
	prefs, err := openSettings(dir)
	if err != nil {
		t.Fatal(err)
	}
	prefs.providerProfiles, err = openProviderProfiles(dir, providerFixtureKeys())
	if err != nil {
		t.Fatal(err)
	}
	return prefs
}

func TestProviderConfigAPIVersionAndCredentialStatus(t *testing.T) {
	const key = "fixture-versioned-provider-secret"
	prefs := providerAPISettings(t)
	request := providerAPIRequests(t, prefs)
	request(versionedProviderAPI, nil, false, http.StatusForbidden)
	for _, path := range []string{
		"/api/settings/provider-profiles",
		"/api/settings/provider-profiles?version=1",
		"/api/settings/provider-profiles?version=3",
		versionedProviderAPI + "&version=1",
	} {
		request(path, nil, true, http.StatusBadRequest)
	}
	request("/api/studio/provider-profiles?version=2", nil, true, http.StatusNotFound)
	initial := scienceWorkflowDecode[providerConfigView](t, request(versionedProviderAPI, nil, true, http.StatusOK))
	if initial.Version != gateway.ProviderConfigVersion || initial.Revision == "" || len(initial.Profiles) != 0 || initial.ExternalMagpie.Enabled {
		t.Fatal("new configuration has no valid disabled-by-default snapshot")
	}

	profile := gateway.ProviderProfile{
		ID: "native", Name: "Native Fixture", BaseURL: "https://fixture.test/v1", Kind: "anthropic", Enabled: true,
		Models:   []gateway.ProviderModel{{ID: "native/model", Model: "native-fixture-model"}},
		KeySlots: []string{"first", "second"},
	}
	config := initial.ProviderConfig
	config.Profiles = append(config.Profiles, profile)
	config.Routes = []gateway.Route{{ID: "fixture/route", Members: []string{"native/model"}}}
	save := func(expected string, want int) []byte {
		return request(versionedProviderAPI, map[string]any{
			"action": "save_config", "config": config, "expected_revision": expected,
		}, true, want)
	}
	current := scienceWorkflowDecode[providerConfigView](t, save(initial.Revision, http.StatusOK))
	if current.Revision == initial.Revision || len(current.KeyStatus) != 2 ||
		current.Profiles[0].Models[0].PreferredProtocol != "messages" {
		t.Fatal("config save did not return the normalized revision and slot status")
	}
	save(initial.Revision, http.StatusConflict)
	request(versionedProviderAPI, map[string]any{
		"action": "save_config", "expected_revision": current.Revision,
		"config": map[string]any{"version": gateway.ProviderConfigVersion, "profiles": []any{map[string]any{"api_key": key}}},
	}, true, http.StatusBadRequest)
	request(versionedProviderAPI, map[string]any{
		"action": "save_config", "expected_revision": current.Revision,
		"config": json.RawMessage(`{"version":2,"profiles":[],"Profiles":[]}`),
	}, true, http.StatusBadRequest)
	set := map[string]any{"action": "set_slot", "id": profile.ID, "slot_id": "second", "key": key}
	request(versionedProviderAPI, set, true, http.StatusBadRequest)
	set["expected_base_url"] = "https://stale.test/v1"
	request(versionedProviderAPI, set, true, http.StatusConflict)
	set["expected_base_url"] = profile.BaseURL
	request(versionedProviderAPI, set, false, http.StatusForbidden)
	request(versionedProviderAPI, set, true, http.StatusOK)
	raw := request(versionedProviderAPI, nil, true, http.StatusOK)
	current = scienceWorkflowDecode[providerConfigView](t, raw)
	if bytes.Contains(raw, []byte(key)) || current.KeyStatus[0].Configured ||
		current.KeyStatus[1].SlotID != "second" || !current.KeyStatus[1].Configured {
		t.Fatal("read exposed a key or misstated the selected slot")
	}
	persisted, err := os.ReadFile(prefs.providerProfiles.file)
	if err != nil || bytes.Contains(persisted, []byte(key)) {
		t.Fatal("credential was written into configuration metadata", err)
	}
	config.Profiles[0].BaseURL = "https://other.test/v1"
	save(current.Revision, http.StatusBadRequest)

	for _, action := range []string{"save", "remove", "set_key", "clear_key", "test"} {
		request(versionedProviderAPI, map[string]any{"action": action}, true, http.StatusBadRequest)
	}
	request(versionedProviderAPI, map[string]any{
		"action": "save_config", "expected_revision": current.Revision,
		"config": json.RawMessage(`{"version":1,"profiles":[]}`),
	}, true, http.StatusBadRequest)
	after := scienceWorkflowDecode[providerConfigView](t, request(versionedProviderAPI, nil, true, http.StatusOK))
	if after.Revision != current.Revision || len(after.Routes) != 1 || len(after.Profiles) != 1 ||
		after.Profiles[0].BaseURL != profile.BaseURL || !after.KeyStatus[1].Configured {
		t.Fatal("rejected edits changed canonical metadata or its credential status")
	}
	clear := map[string]any{"action": "clear_slot", "id": profile.ID, "slot_id": "second", "expected_base_url": "https://stale.test/v1"}
	request(versionedProviderAPI, clear, true, http.StatusConflict)
	clear["expected_base_url"] = profile.BaseURL
	clear["expected_revision"] = initial.Revision
	request(versionedProviderAPI, clear, true, http.StatusConflict)
	unchanged := scienceWorkflowDecode[providerConfigView](t, request(versionedProviderAPI, nil, true, http.StatusOK))
	if !unchanged.KeyStatus[1].Configured {
		t.Fatal("stale configuration revision cleared a credential")
	}
	clear["expected_revision"] = after.Revision
	request(versionedProviderAPI, clear, true, http.StatusOK)
	final := scienceWorkflowDecode[providerConfigView](t, request(versionedProviderAPI, nil, true, http.StatusOK))
	if len(final.KeyStatus) < 2 || final.KeyStatus[1].Configured || final.Revision != after.Revision {
		t.Fatal("clear did not update only the selected vault binding")
	}
}

func TestProviderModelAPIUsesOnlySelectedBinding(t *testing.T) {
	const firstKey = "fixture-first-slot-credential"
	const secondKey = "fixture-second-slot-credential"
	const typed = "fixture-typed-connection-credential"
	type call struct{ path, key, model string }
	calls := make(chan call, 8)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Model string `json:"model"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
		}
		calls <- call{r.URL.Path, r.Header.Get("x-api-key"), payload.Model}
		if r.URL.Path == "/failed/v1/messages" {
			http.Error(w, typed, http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"id":"msg-fixture","type":"message","role":"assistant","model":"fixture-model","content":[{"type":"text","text":"OK"}],"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":1}}`)
	}))
	defer upstream.Close()

	prefs := providerAPISettings(t)
	request := providerAPIRequests(t, prefs)
	initial := scienceWorkflowDecode[providerConfigView](t, request(versionedProviderAPI, nil, true, http.StatusOK))
	profile := gateway.ProviderProfile{
		ID: "private-model", Name: "Native Fixture", Kind: "anthropic", BaseURL: upstream.URL + "/saved/v1",
		Enabled: true, KeySlots: []string{"first", "second"},
		Models: []gateway.ProviderModel{
			{ID: "fixture/first", Model: "first-model"},
			{ID: "fixture/second", Model: "second-model"},
		},
	}
	config := initial.ProviderConfig
	config.Profiles = []gateway.ProviderProfile{profile}
	saved := scienceWorkflowDecode[providerConfigView](t, request(versionedProviderAPI, map[string]any{"action": "save_config", "config": config, "expected_revision": initial.Revision}, true, http.StatusOK))
	for slot, key := range map[string]string{"first": firstKey, "second": secondKey} {
		request(versionedProviderAPI, map[string]any{
			"action": "set_slot", "id": profile.ID, "slot_id": slot, "expected_base_url": profile.BaseURL, "key": key,
		}, true, http.StatusOK)
	}
	test := map[string]any{"action": "test_model", "id": profile.ID, "model_id": profile.Models[1].ID, "slot_id": "second"}
	request(versionedProviderAPI, test, true, http.StatusBadRequest)
	test["expected_revision"] = "stale"
	test["expected_base_url"] = profile.BaseURL
	request(versionedProviderAPI, test, true, http.StatusConflict)
	test["expected_revision"] = saved.Revision
	test["expected_base_url"] = upstream.URL + "/stale/v1"
	request(versionedProviderAPI, test, true, http.StatusConflict)
	test["expected_base_url"] = profile.BaseURL
	request(versionedProviderAPI, test, false, http.StatusForbidden)
	test["slot_id"] = "unknown"
	request(versionedProviderAPI, test, true, http.StatusNotFound)
	test["slot_id"] = "second"
	if len(calls) != 0 {
		t.Fatal("an unconfirmed test sent a provider request")
	}
	check := func(want call) {
		t.Helper()
		select {
		case actual := <-calls:
			if actual != want {
				t.Errorf("provider test used wrong model or credential binding: %s %s", actual.path, actual.model)
			}
		default:
			t.Fatal("provider test did not send a request")
		}
	}
	request(versionedProviderAPI, test, true, http.StatusOK)
	check(call{"/saved/v1/messages", secondKey, "second-model"})

	draft := map[string]any{"action": "test_model", "provider": profile, "model_id": profile.Models[1].ID, "slot_id": "second"}
	request(versionedProviderAPI, draft, true, http.StatusOK)
	check(call{"/saved/v1/messages", "", "second-model"})
	profile.BaseURL = ""
	draft["provider"], draft["key"] = profile, typed
	request(versionedProviderAPI, draft, true, http.StatusBadRequest)
	profile.ID = ""
	profile.BaseURL = upstream.URL + "/draft/v1"
	draft["provider"], draft["key"] = profile, typed
	request(versionedProviderAPI, draft, true, http.StatusOK)
	check(call{"/draft/v1/messages", typed, "second-model"})
	profile.BaseURL = upstream.URL + "/failed/v1"
	draft["provider"] = profile
	reply := request(versionedProviderAPI, draft, true, http.StatusBadGateway)
	check(call{"/failed/v1/messages", typed, "second-model"})
	if bytes.Contains(reply, []byte(typed)) {
		t.Fatal("connection-test reply disclosed the typed key")
	}
}

func TestProviderAPIReportsRecoveryForUnreadableProfileMetadata(t *testing.T) {
	dir := t.TempDir()
	prefs, err := openSettings(dir)
	if err != nil {
		t.Fatal(err)
	}
	setupProviderProfiles(prefs, dir, "", false)
	if prefs.providerProfiles == nil {
		t.Fatal("metadata did not open without a desktop vault")
	}
	raw := []byte(`{"version":99,"profiles":[]}`)
	path := filepath.Join(dir, "provider-profiles.json")
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	reopened, err := openSettings(dir)
	if err != nil {
		t.Fatal(err)
	}
	setupProviderProfiles(reopened, dir, "", false)
	request := providerAPIRequests(t, reopened)
	request(versionedProviderAPI, nil, false, http.StatusForbidden)
	reply := request(versionedProviderAPI, nil, true, http.StatusServiceUnavailable)
	if !strings.Contains(string(reply), "provider-profiles.json") || !strings.Contains(string(reply), "备份") {
		t.Fatal("trusted response omitted workspace recovery instructions")
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(raw, after) {
		t.Fatal("opening unreadable metadata changed the original file", err)
	}
}
