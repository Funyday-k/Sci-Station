package desktop

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"scistation.local/desktop/internal/credentials"
	"scistation.local/desktop/internal/gateway"
)

func writeProviderFixture(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
}

func readProviderFixture(t *testing.T, path string) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestProviderRejectsV1WithoutMigration(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "provider-profiles.json")
	const old = `{"version":1,"profiles":[{"id":"old","name":"Old","base_url":"http://localhost:35555/v1","model":"fixture","temperature":0.25}]}`
	writeProviderFixture(t, path, old)
	backup := path + ".v1.bak"
	writeProviderFixture(t, backup, "existing backup")
	keys := func(string, string) credentials.Store {
		t.Fatal("a retired provider file accessed the credential vault")
		return nil
	}
	if store, err := openProviderProfiles(dir, keys); store != nil || !errors.Is(err, errProviderFile) {
		t.Fatal("version 1 provider file was accepted", err)
	}
	if string(readProviderFixture(t, path)) != old || string(readProviderFixture(t, backup)) != "existing backup" {
		t.Fatal("rejecting a version 1 provider file changed the original or its backup")
	}
}

const providerV2Fixture = `{
  "version":2, "future":{"nested":[{"ok":true,"OK":42}],"large":9007199254740993},
  "profiles":[{"id":"alpha","kind":"custom","name":"Fixture","enabled":true,"base_url":"https://fixture.invalid/v1","key_slots":["a","default"],
    "future_profile":"p","models":[
      {"id":"alpha-first","model":"first","protocols":["chat"],"input_modalities":["text"],"temperature":0.5,"max_tokens":21,"future_model":"first-extra"},
      {"id":"alpha-second","model":"second","protocols":["chat"],"future_model":"second-extra"}]}],
  "routes":[{"id":"chosen","members":["alpha-first","alpha-second"],"future_route":44}],
  "external_magpie":{"enabled":false,"port":3425,"future_bridge":{"flag":false}}
}`

func TestProviderV2NestedExtensionsAndOmittedFields(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "provider-profiles.json")
	writeProviderFixture(t, path, providerV2Fixture)
	store, err := openProviderProfiles(dir, providerFixtureKeys())
	if err != nil {
		t.Fatal(err)
	}
	next, rev := store.snapshot()
	models := next.Profiles[0].Models
	*models[0].Temperature = 1.5
	if got := *store.ProviderConfig().Profiles[0].Models[0].Temperature; got != .5 {
		t.Fatal("snapshot aliases stored temperature")
	}
	models[0].Temperature, models[0].MaxTokens = nil, 0
	models[0], models[1] = models[1], models[0]
	next.Routes[0].Members = []string{"alpha-first"}
	next.ExternalMagpie.Port = 3456
	if err := store.saveConfig(next, rev); err != nil {
		t.Fatal(err)
	}
	doc, err := metadataDocument(readProviderFixture(t, path))
	if err != nil {
		t.Fatal(err)
	}
	p := providerObjects(doc, "profiles")[0]
	first := providerObjects(p, "models")[0]
	second := providerObjects(p, "models")[1]
	if first["id"] != "alpha-second" || first["future_model"] != "second-extra" || second["future_model"] != "first-extra" ||
		second["temperature"] != nil || second["max_tokens"] != nil || p["future_profile"] != "p" ||
		providerObjects(doc, "routes")[0]["future_route"] == nil || doc["external_magpie"].(map[string]any)["future_bridge"] == nil {
		t.Fatal("schema-aware merge lost an extension or resurrected a removed field")
	}
	future, ok := doc["future"].(map[string]any)
	if !ok || future["large"] != json.Number("9007199254740993") {
		t.Fatal("schema-aware merge lost a root extension or changed its number")
	}
	next, rev = store.snapshot()
	next.Routes = nil
	if err := store.saveConfig(next, rev); err != nil {
		t.Fatal(err)
	}
	if b := readProviderFixture(t, path); bytes.Contains(b, []byte("future_route")) || bytes.Contains(b, []byte(`"routes"`)) {
		t.Fatal("removed route survived merge")
	}
}

func TestProviderSlotsIsolationAndFailClosed(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "provider-profiles.json")
	writeProviderFixture(t, path, providerV2Fixture)
	keys := providerFixtureKeys()
	store, err := openProviderProfiles(dir, keys)
	if err != nil {
		t.Fatal(err)
	}
	p := store.ProviderConfig().Profiles[0]
	for _, slot := range p.KeySlots {
		if err := store.updateSlot(p.ID, slot, "fixture-"+slot, &p.BaseURL, ""); err != nil {
			t.Fatal(err)
		}
		if key, err := store.ResolveSlot(p, slot); err != nil || key != "fixture-"+slot {
			t.Fatal("wrong slot resolved", err)
		}
	}
	if key, err := keys(p.ID, p.BaseURL).Resolve(); err != nil || key != "fixture-default" {
		t.Fatal("default account changed", err)
	}
	c, rev := store.snapshot()
	c.Profiles[0].KeySlots = []string{"default"}
	if err := store.saveConfig(c, rev); err == nil {
		t.Fatal("removed a bound slot")
	}
	c, rev = store.snapshot()
	c.Profiles[0].BaseURL = "https://new.invalid/v1"
	if err := store.saveConfig(c, rev); err == nil {
		t.Fatal("moved a bound endpoint")
	}
	c, rev = store.snapshot()
	c.Routes = nil
	c.Profiles = []gateway.ProviderProfile{}
	if err := store.saveConfig(c, rev); err == nil {
		t.Fatal("deleted a bound profile")
	}
	c, rev = store.snapshot()
	slices.Reverse(c.Profiles[0].KeySlots)
	if err := store.saveConfig(c, rev); err != nil {
		t.Fatal(err)
	}
	if key, err := store.ResolveSlot(p, "a"); err == nil || key != "" {
		t.Fatal("stale profile snapshot resolved a credential")
	}
	p = store.ProviderConfig().Profiles[0]
	for _, slot := range p.KeySlots {
		if key, err := store.ResolveSlot(p, slot); err != nil || key != "fixture-"+slot {
			t.Fatal("reordering slots switched vault accounts", err)
		}
		if err := store.updateSlot(p.ID, slot, "", &p.BaseURL, ""); err != nil {
			t.Fatal(err)
		}
	}
	unavailable, err := openProviderProfiles(dir, nil)
	if err != nil || len(unavailable.ProviderConfig().Profiles) != 1 {
		t.Fatal("missing vault hid public settings", err)
	}
	if key, err := unavailable.ResolveSlot(p, "a"); !errors.Is(err, errProviderKeychain) || key != "" {
		t.Fatal("unavailable vault did not fail closed")
	}
	if ok, err := unavailable.slotStatus(p, "a"); ok || !errors.Is(err, errProviderKeychain) {
		t.Fatal("missing vault marked configured")
	}
	if err := unavailable.updateSlot(p.ID, "a", "fixture", &p.BaseURL, ""); !errors.Is(err, errProviderKeychain) {
		t.Fatal("write without vault")
	}
	c, rev = unavailable.snapshot()
	c.Profiles[0].BaseURL = "https://other.invalid/v1"
	if err := unavailable.saveConfig(c, rev); !errors.Is(err, errProviderKeychain) {
		t.Fatal("changed a binding without access to its vault")
	}
	if err := store.saveConfig(c, rev); err != nil {
		t.Fatal(err)
	}
	if err := store.updateSlot(p.ID, "a", "fixture", &p.BaseURL, ""); !errors.Is(err, errProviderEndpointChanged) {
		t.Fatal("stale endpoint changed current account")
	}
	if key, err := store.ResolveSlot(p, "a"); err == nil || key != "" {
		t.Fatal("request for obsolete endpoint resolved a key")
	}
	if key, err := unavailable.ResolveSlot(p, "a"); !errors.Is(err, errProviderConflict) || key != "" {
		t.Fatal("stale disk snapshot accessed vault", err)
	}
}

func TestProviderFileRejectsInvalidMetadataWithoutChangingOriginal(t *testing.T) {
	unsafe := "sk-" + strings.Repeat("z", 24)
	for _, raw := range []string{
		`{"version":2,"profiles":null}`, `{"version":2}`, `{"version":2.0,"profiles":[]}`, `{"profiles":[]}`, `{"version":2,"profiles":[null]}`, `{"version":7,"profiles":[]}`,
		`{"version":2,"VERSION":1,"profiles":[]}`, `{"version":2,"profiles":[],"future":true,"future":false}`,
		`{"version":2,"profiles":[],"future":[{"apiKey":"plain"}]}`, `{"version":2,"profiles":[],"future":[{"headers":{}}]}`,
		`{"version":2,"profiles":[],"future":"` + unsafe + `"}`, `{"version":2,"profiles":[],"note":"AIza` + strings.Repeat("a", 35) + `"}`, `{"version":2,"profiles":[]}{}`,
		strings.Replace(providerV2Fixture, `"id":"alpha-second"`, `"id":"alpha-first"`, 1),
		strings.Replace(providerV2Fixture, `"model":"second"`, `"model":""`, 1),
		strings.Replace(providerV2Fixture, `"members":`, `"Members":`, 1),
		strings.Replace(providerV2Fixture, `"protocols":`, `"Protocols":`, 1),
		strings.Replace(providerV2Fixture, `"enabled":true`, `"enabled":null`, 1),
	} {
		dir := t.TempDir()
		path := filepath.Join(dir, "provider-profiles.json")
		writeProviderFixture(t, path, raw)
		store, err := openProviderProfiles(dir, nil)
		if store != nil || err == nil || strings.Contains(err.Error(), unsafe) || !strings.Contains(err.Error(), "provider-profiles.json") ||
			string(readProviderFixture(t, path)) != raw {
			t.Fatal("unsafe/incomplete metadata accepted, leaked or changed", err)
		}
		if _, err := os.Stat(path + ".v1.bak"); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("invalid metadata was backed up")
		}
	}
}

func TestProviderIndependentHandlesConflictAndAnonymousLocal(t *testing.T) {
	dir := t.TempDir()
	stores := []*providerProfileStore{}
	for i := 0; i < 2; i++ {
		s, err := openProviderProfiles(dir, nil)
		if err != nil {
			t.Fatal(err)
		}
		stores = append(stores, s)
	}
	errs := make(chan error, 2)
	var wg sync.WaitGroup
	for i, s := range stores {
		c, rev := s.snapshot()
		c.Profiles = []gateway.ProviderProfile{{ID: "local", Name: "Local", Kind: "ollama", Enabled: true,
			Models: []gateway.ProviderModel{{ID: "local-one", Model: "local-model"}}}}
		c.ExternalMagpie.Port += i + 1
		wg.Add(1)
		go func() {
			defer wg.Done()
			errs <- s.saveConfig(c, rev)
		}()
	}
	wg.Wait()
	close(errs)
	var successes, conflicts int
	for err := range errs {
		switch {
		case err == nil:
			successes++
		case errors.Is(err, errProviderConflict):
			conflicts++
		default:
			t.Fatal(err)
		}
	}
	if successes != 1 || conflicts != 1 {
		t.Fatal("multiple handles overwrote the same revision")
	}
	s, err := openProviderProfiles(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	p := s.ProviderConfig().Profiles[0]
	if key, err := s.ResolveSlot(p, ""); err != nil || key != "" {
		t.Fatal("local, no-slot configuration required an OS credential", err)
	}
	if err := s.updateSlot(p.ID, "unknown", "fixture", &p.BaseURL, ""); !errors.Is(err, errProviderProfileMissing) {
		t.Fatal("created an unconfigured slot")
	}
	writeProviderFixture(t, s.file, `{"version":2,"profiles":[]}`)
	if key, err := s.ResolveSlot(p, ""); !errors.Is(err, errProviderConflict) || key != "" {
		t.Fatal("anonymous generation used stale destination")
	}
}

func TestProviderSlotStoreIndependentWorkspaceAndEndpoint(t *testing.T) {
	a, b := providerFixtureKeys(), providerFixtureKeys()
	const url = "https://fixture.invalid/v1"
	original := credentials.ProviderSlotStore(a, "same-profile", url, "default")
	if err := original.Save("fixture-value"); err != nil {
		t.Fatal(err)
	}
	for _, other := range []credentials.Store{
		credentials.ProviderSlotStore(a, "other-profile", url, "default"), credentials.ProviderSlotStore(a, "same-profile", url, "other"),
		credentials.ProviderSlotStore(a, "same-profile", "https://other.invalid/v1", "default"), credentials.ProviderSlotStore(b, "same-profile", url, "default"),
	} {
		if key, err := other.Resolve(); key != "" || err != nil {
			t.Fatal("credential crossed scopes", err)
		}
	}
}

func TestProviderPostRenameErrorAndMovedModelExtension(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "provider-profiles.json")
	writeProviderFixture(t, path, providerV2Fixture)
	s, err := openProviderProfiles(dir, providerFixtureKeys())
	if err != nil {
		t.Fatal(err)
	}
	c, rev := s.snapshot()
	original := c.Profiles[0]
	moved := original
	moved.ID, moved.Name = "second-provider", "New provider"
	moved.Models = []gateway.ProviderModel{original.Models[1]}
	c.Profiles[0].Models = original.Models[:1]
	c.Profiles = append(c.Profiles, moved)

	s.publish = func(path string, data []byte) error {
		if err := atomicFile(path, data); err != nil {
			t.Fatal(err)
		}
		return errors.New("fixture fault after rename")
	}
	if err := s.saveConfig(c, rev); err != nil {
		t.Fatal("published bytes and a successful directory sync must settle the edit", err)
	}
	saved, current := s.snapshot()
	if rev == current || len(saved.Profiles) != 2 || saved.Profiles[1].Models[0].ID != moved.Models[0].ID || current != providerRevision(readProviderFixture(t, path)) {
		t.Fatal("store snapshot diverged from committed file")
	}
	doc, err := metadataDocument(readProviderFixture(t, path))
	if err != nil {
		t.Fatal(err)
	}
	if got := providerObjects(providerObjects(doc, "profiles")[1], "models")[0]["future_model"]; got != "second-extra" {
		t.Fatal("globally identified model lost metadata on transfer", got)
	}

	s.publish = func(string, []byte) error { return errors.New("fixture fault before rename") }
	before := readProviderFixture(t, path)
	saved.ExternalMagpie.Port++
	if err := s.saveConfig(saved, current); !errors.Is(err, errProviderWrite) || !bytes.Equal(before, readProviderFixture(t, path)) {
		t.Fatal("failed unpublished edit did not preserve original", err)
	}
	if _, revision := s.snapshot(); revision != current {
		t.Fatal("failed unpublished edit advanced revision")
	}
}
