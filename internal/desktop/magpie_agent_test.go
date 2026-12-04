package desktop

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"scistation.local/desktop/internal/magpieconfig"
)

func TestDisabledExternalMagpieSkipsDesktopIntegration(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	legacy := filepath.Join(home, ".config", "magpie")
	t.Setenv("XDG_CONFIG_HOME", filepath.Dir(legacy))
	if err := os.MkdirAll(legacy, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(legacy, "settings.json"), []byte(`{"port":49152}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(legacy, "plugins.json"), []byte("malformed registry"), 0600); err != nil {
		t.Fatal(err)
	}
	prefs, err := openSettings(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if prefs.externalMagpiePort() != 0 {
		t.Fatal("legacy Magpie settings enabled the bridge")
	}
	configureExternalMagpieFixture(t, prefs, 49152, false)

	a := &apiServer{prefs: prefs, desktop: true}
	get := httptest.NewRecorder()
	a.magpieAgent(get, httptest.NewRequest(http.MethodGet, "/api/studio/magpie-agent", nil))
	var agent magpieAgentStatus
	if err := json.Unmarshal(get.Body.Bytes(), &agent); err != nil || get.Code != 200 || agent != (magpieAgentStatus{ID: magpieconfig.AgentID, Detail: externalMagpieDisabled}) {
		t.Fatalf("disabled agent returned discovery state: %d %s", get.Code, get.Body.String())
	}
	for _, action := range []string{"open", "install"} {
		w := httptest.NewRecorder()
		a.magpieAgent(w, httptest.NewRequest(http.MethodPost, "/api/studio/magpie-agent", strings.NewReader(`{"action":"`+action+`"}`)))
		if w.Code != 403 || !strings.Contains(w.Body.String(), externalMagpieDisabled) {
			t.Fatalf("disabled agent accepted %s: %d %s", action, w.Code, w.Body.String())
		}
	}
	if _, err := os.Stat(filepath.Join(home, ".config", "sci-station", "connection.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("disabled agent created a connection file: %v", err)
	}
}
