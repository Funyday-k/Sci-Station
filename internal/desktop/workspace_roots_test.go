package desktop

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"scistation.local/desktop/internal/research"
)

func TestRootSelectionRequiresExplicitCompatibleIndependentRoot(t *testing.T) {
	roots := desktopRoots{t.TempDir()}
	base := t.TempDir()
	choice, err := roots.initial("")
	if err != nil || choice.dir != "" {
		t.Fatal(choice, err)
	}
	if _, err := roots.initial(filepath.Join(base, "one")); err != nil {
		t.Fatal(err)
	}
	one := filepath.Join(base, "one")
	if _, _, err := inspectRoot(one, false); err == nil {
		t.Fatal("opened unmarked directory")
	}
	if err := markNewRoot(one); err != nil {
		t.Fatal(err)
	}
	real, _, err := inspectRoot(one, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := roots.initial(filepath.Join(real, "nested", "workspace")); err == nil {
		t.Fatal("nested result")
	}
	if _, err := os.Stat(filepath.Join(real, "nested")); !os.IsNotExist(err) {
		t.Fatal("created nested data")
	}
	binding, err := roots.authorize(real, rootBinding{})
	if err != nil {
		t.Fatal(err)
	}
	if err := roots.remember(real, binding); err != nil {
		t.Fatal(err)
	}
	if p, err := roots.last(); err != nil || p != real {
		t.Fatal(p, err)
	}
	p1, err := roots.reserve(binding, 0)
	if err != nil {
		t.Fatal(err)
	}
	two := filepath.Join(base, "two")
	if _, err := roots.initial(two); err != nil {
		t.Fatal(err)
	}
	if err := markNewRoot(two); err != nil {
		t.Fatal(err)
	}
	otherBinding, err := roots.authorize(two, rootBinding{})
	if err != nil {
		t.Fatal(err)
	}
	other, err := roots.reserve(otherBinding, 0)
	if err != nil || other == p1 {
		t.Fatal(other, err)
	}
	if _, err := roots.reserve(otherBinding, p1); err == nil {
		t.Fatal("reassigned root port")
	}
	if p, err := roots.reserve(binding, 0); err != nil || p != p1 {
		t.Fatal(p, err)
	}
	if err := os.WriteFile(filepath.Join(real, rootMarker), []byte("future"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := inspectRoot(real, false); err == nil {
		t.Fatal("opened newer format")
	}
}

func TestRootSessionStagedSwitchFailureCancellationAndDelayedWork(t *testing.T) {
	var oldClosed, newClosed atomic.Int32
	old := &workspaceInstance{dir: "old", api: &apiServer{}, close: func() { oldClosed.Add(1) }}
	next := &workspaceInstance{dir: "new", api: &apiServer{}, close: func() { newClosed.Add(1) }}
	s := rootSession{active: old}
	failed := errors.New("candidate unavailable")
	published := false
	publish := func(*workspaceInstance) error { published = true; return nil }
	if err := s.switchTo(s.beginFor(old.api), func() (*workspaceInstance, error) { return nil, failed }, publish); !errors.Is(err, failed) {
		t.Fatal(err)
	}
	if published || s.active != old || oldClosed.Load() != 0 {
		t.Fatal("failed open changed active root")
	}
	started, ready, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	token := s.beginFor(old.api)
	go func() {
		defer close(done)
		_ = s.switchTo(token, func() (*workspaceInstance, error) { close(started); <-ready; return next, nil }, publish)
	}()
	<-started
	s.beginFor(old.api) // a later chooser was cancelled
	close(ready)
	<-done
	if published || s.active != old || oldClosed.Load() != 0 || newClosed.Load() != 1 {
		t.Fatal("cancelled load published")
	}
	err := s.switchTo(s.beginFor(old.api), func() (*workspaceInstance, error) { return next, nil }, func(*workspaceInstance) error { return failed })
	if !errors.Is(err, failed) || s.active != old || newClosed.Load() != 2 {
		t.Fatal("failed publication discarded original")
	}
	if err := s.switchTo(s.beginFor(old.api), func() (*workspaceInstance, error) { return next, nil }, publish); err != nil {
		t.Fatal(err)
	}
	if s.beginFor(old.api) != 0 {
		t.Fatal("old origin can initiate a new switch")
	}
	s.shutdown()
	if !published || oldClosed.Load() != 1 || newClosed.Load() != 3 {
		t.Fatal("service cleanup incomplete")
	}
}

func TestRootInstancesIsolateDelayedProjectWritesAndLocks(t *testing.T) {
	a, err := startWorkspace(t.TempDir(), 0, false, true)
	if err != nil {
		t.Fatal(err)
	}
	defer a.close()
	b, err := startWorkspace(t.TempDir(), 0, false, true)
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()
	request := func(method, url, body string, status int) map[string]any {
		t.Helper()
		r, err := http.NewRequest(method, url, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set(localRequestHeader, "1")
		res, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		buf := new(bytes.Buffer)
		buf.ReadFrom(res.Body)
		if res.StatusCode != status {
			t.Fatalf("%s: %d: %s", url, res.StatusCode, buf)
		}
		var data map[string]any
		_ = json.Unmarshal(buf.Bytes(), &data)
		return data
	}
	if _, err := startWorkspace(a.dir, 0, false, false); err == nil {
		t.Fatal("second owner opened root")
	}
	if request("GET", a.address+"/api/workspace", "", 200)["id"] == request("GET", b.address+"/api/workspace", "", 200)["id"] {
		t.Fatal("roots share identity")
	}
	p := request("POST", a.address+"/api/research/projects", `{"name":"Root A fixture"}`, 201)
	q := request("POST", b.address+"/api/research/projects", `{"name":"Root B fixture"}`, 201)
	pending := "/api/research/projects/" + p["id"].(string) + "/notes"
	request("POST", a.address+pending, `{"title":"delayed A","body":"fixture"}`, 201)
	request("GET", b.address+pending, "", 404)
	request("GET", a.address+"/api/research/projects/"+q["id"].(string), "", 404)
	host := a.dir
	a.close()
	reopened, err := startWorkspace(host, 0, false, false)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.close()
	request("GET", reopened.address+pending, "", 200)
}

func TestStudioRegistrationUsesActiveRootResearchIdentity(t *testing.T) {
	root := t.TempDir()
	prefs, err := openSettings(root)
	if err != nil {
		t.Fatal(err)
	}
	lab, err := research.New(filepath.Join(root, "research"))
	if err != nil {
		t.Fatal(err)
	}
	api := &apiServer{prefs: prefs, research: lab}
	lab.SetPathValidator(api.approvedResearchPath)
	ext, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	var list struct {
		Projects []projectSummary `json:"projects"`
	}
	projectTestRequest(t, api.serve(8765), "POST", "", map[string]string{"path": ext}, 200, &list)
	if len(list.Projects) != 1 || list.Projects[0].ID == "" {
		t.Fatal(list)
	}
	id := list.Projects[0].ID
	if path, err := lab.ProjectDirectory(id); err != nil || path != ext {
		t.Fatal(path, err)
	}
	grant, err := research.IdentifyDirectory(ext)
	if err != nil {
		t.Fatal(err)
	}
	if repeated, err := lab.RegisterDirectoryProject(ext, "", grant); err != nil || repeated.ID != id {
		t.Fatal(repeated, err)
	}
	archivePath := filepath.Join(root, "projects.json")
	if _, err := os.Stat(archivePath); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("canonical registration wrote to old registry", err)
	}
	legacy := []byte(fmt.Sprintf(`{%q:{"path":%q,"rules":[],"directoryGrant":{"device":%d,"inode":%d,"future":"keep"},"unknown":true}}`, ext, ext, grant.Device, grant.Inode))
	if err := os.WriteFile(archivePath, legacy, 0600); err != nil {
		t.Fatal(err)
	}
	projectTestRequest(t, api.serve(8765), "POST", "", map[string]string{"path": ext}, 200, &list)
	if data, err := os.ReadFile(archivePath); err != nil || !bytes.Equal(data, legacy) {
		t.Fatal("legacy metadata changed", err)
	}

}

func TestWorkspaceAcceptsOnlyOwnedRecordDirectories(t *testing.T) {
	for _, dir := range []string{"research", "studio", "plugins", "research/records", "studio/materials", "plugins/packages"} {
		t.Run(dir, func(t *testing.T) {
			root := t.TempDir()
			if err := markNewRoot(root); err != nil {
				t.Fatal(err)
			}
			owned := filepath.Join(root, dir)
			if err := os.MkdirAll(filepath.Dir(owned), 0700); err != nil {
				t.Fatal(err)
			}
			alternate := filepath.Join(filepath.Dir(owned), "other")
			if err := os.Mkdir(alternate, 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink("other", owned); err != nil {
				t.Fatal(err)
			}
			if _, _, err := inspectRoot(root, false); err == nil {
				t.Fatal("accepted linked private storage")
			}
		})
	}
	// Keep the entire fixture inside its own tree, including the alias target.
	parent := t.TempDir()
	owned := filepath.Join(parent, "owned")
	if err := os.Mkdir(owned, 0700); err != nil {
		t.Fatal(err)
	}
	registry := desktopRoots{filepath.Join(parent, "alias")}
	if err := os.Symlink("owned", registry.dir); err != nil {
		t.Fatal(err)
	}
	if err := registry.remember(parent, rootBinding{}); err == nil {
		t.Fatal("accepted a linked registry")
	}
	if _, err := registry.reserve(rootBinding{ID: rand.Text()}, 18801); err == nil {
		t.Fatal("reserved a port through a linked registry")
	}
}

// Unregistered workspaces are used only for isolated tests of the service.
func startWorkspace(dir string, port int, desktop bool, create bool, setup ...rootSetup) (*workspaceInstance, error) {
	return startBoundWorkspace(dir, desktop, create, rootBinding{}, func(string) (rootBinding, int, error) {
		return rootBinding{ID: rand.Text()}, port, nil
	}, setup...)
}
