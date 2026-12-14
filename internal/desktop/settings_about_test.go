package desktop

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestSettingsAboutReportsRuntimeAndReadiness(t *testing.T) {
	api := openNavigationFixture(t, t.TempDir())
	for _, mode := range []struct {
		name    string
		desktop bool
	}{
		{name: "headless"},
		{name: "desktop", desktop: true},
	} {
		t.Run(mode.name, func(t *testing.T) {
			api.desktop = mode.desktop
			about := api.settingsAbout()
			wantRenderer := "Browser (HTTP)"
			if mode.desktop && nativeDesktopRenderer != "" {
				switch runtime.GOOS {
				case "darwin":
					wantRenderer = "WKWebView"
				case "windows":
					wantRenderer = "WebView2"
				}
			}
			if !strings.HasSuffix(about.Platform, " · "+runtime.GOARCH+" · "+wantRenderer) {
				t.Errorf("unexpected runtime %q for %s", about.Platform, mode.name)
			}
			wantApple := mode.desktop && runtime.GOOS == "darwin" && nativeDesktopRenderer == "WKWebView"
			if about.AppleIntegrations != wantApple || !about.Healthy {
				t.Errorf("unexpected workspace status: %+v", about)
			}
		})
	}
	api.pluginErr = errors.New("fixture plugin store is unreadable")
	if api.settingsAbout().Healthy {
		t.Error("workspace reported healthy after a failed store open")
	}
	if (&apiServer{}).settingsAbout().Healthy {
		t.Error("workspace reported healthy before its services opened")
	}
}

func TestSettingsAboutRendersBuildAndSafeWorkspaceStatus(t *testing.T) {
	api := openNavigationFixture(t, t.TempDir())
	api.workspaceDir = filepath.Join(t.TempDir(), "private-workspace-root")
	const route = "/settings?section=about&ui=classic"
	ready := navigationRequest(t, api, http.MethodGet, route, "", http.StatusOK).Body.String()
	assertSettingsAboutHealth(t, ready, "Ready")
	api.pluginErr = errors.New("private plugin store error")
	page := navigationRequest(t, api, http.MethodGet, route, "", http.StatusOK).Body.String()
	_, panel, found := strings.Cut(page, `id="settings-panel-about"`)
	if !found {
		t.Fatal("About panel is missing")
	}
	for id, want := range map[string]string{
		"about-version": readSettingsBuildSource(t, "VERSION"),
		"about-build":   readSettingsBuildSource(t, "BUILD_NUMBER"),
		"about-runtime": api.settingsAbout().Platform,
	} {
		_, element, hasID := strings.Cut(panel, `id="`+id+`"`)
		_, content, hasTagEnd := strings.Cut(element, ">")
		value, _, _ := strings.Cut(content, "<")
		if !hasID || !hasTagEnd || strings.TrimSpace(value) != want {
			t.Errorf("%s = %q, want %q", id, value, want)
		}
	}
	assertSettingsAboutHealth(t, panel, "Unavailable")
	for _, secret := range []string{"private-workspace-root", api.pluginErr.Error()} {
		if strings.Contains(panel, secret) {
			t.Errorf("About panel exposes %q", secret)
		}
	}
}

func assertSettingsAboutHealth(t *testing.T, page, want string) {
	t.Helper()
	_, element, found := strings.Cut(page, `id="about-health"`)
	attributes, _, _ := strings.Cut(element, ">")
	if !found || !strings.Contains(attributes, `data-en="`+want+`"`) {
		t.Errorf("About health status did not render %q", want)
	}
}

func TestSettingsAppleIntegrationsRenderOnlyWhenSupported(t *testing.T) {
	api := openNavigationFixture(t, t.TempDir())
	for _, desktop := range []bool{false, true} {
		api.desktop = desktop
		page := navigationRequest(t, api, http.MethodGet, "/settings?section=calendar&ui=classic", "", http.StatusOK).Body.String()
		wantControl := desktop && runtime.GOOS == "darwin" && nativeDesktopRenderer == "WKWebView"
		if strings.Contains(page, `id="sync-new-apple-reminders"`) != wantControl {
			t.Errorf("unexpected Apple Reminders control for desktop=%v and renderer=%q", desktop, nativeDesktopRenderer)
		}
	}
}

func readSettingsBuildSource(t *testing.T, file string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", file))
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(data))
}
