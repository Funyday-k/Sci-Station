package desktop

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"scistation.local/desktop/web"
)

func TestAllWorkspaceRoutesUseModernShellByDefault(t *testing.T) {
	t.Setenv("SCI_STATION_MODERN_UI", "")
	api := openNavigationFixture(t, t.TempDir())
	_, bundleErr := web.ReadAsset("app/index.html")
	for path := range workspaceSurfaces {
		if !wantsModernSurface(path, httptest.NewRequest(http.MethodGet, path, nil)) {
			t.Errorf("%s opted out of the shared interface", path)
		}
		alias := "/app" + path + "?ui=modern"
		if got := navigationRequest(t, api, "GET", alias, "", 307).Header().Get("Location"); got != path+"?ui=modern" {
			t.Errorf("alias %s resolves to %s", alias, got)
		}
		if bundleErr != nil {
			continue
		}
		page := navigationRequest(t, api, "GET", path, "", 200).Body.String()
		if !strings.Contains(page, `id="root"`) || !strings.Contains(page, `name="sci-station-runtime"`) || strings.Contains(page, `data-workspace-surface=`) {
			t.Errorf("%s did not use the shared app shell", path)
		}
	}
	if bundleErr == nil {
		for _, method := range []string{"GET", "HEAD"} {
			if got := navigationRequest(t, api, method, "/api.html?ui=modern", "", 307).Header().Get("Location"); got != "/api-docs?ui=modern" {
				t.Errorf("legacy docs link resolved to %s", got)
			}
		}
	}
	for _, alias := range []string{"/api.html", "/app/api-docs"} {
		if u, err := workspaceLocation(alias + "?project=demo#requests"); err != nil || u.String() != "/api-docs?project=demo#requests" {
			t.Errorf("restore %s: %v, %v", alias, u, err)
		}
	}
}
