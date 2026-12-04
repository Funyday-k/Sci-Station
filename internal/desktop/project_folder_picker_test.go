package desktop

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"scistation.local/desktop/internal/research"
)

func TestProjectFolderPickerCreatesOnlyChosenChildAndPublishesSelectionsTogether(t *testing.T) {
	lab, err := research.New(filepath.Join(t.TempDir(), "research"))
	if err != nil {
		t.Fatal(err)
	}
	host := &apiServer{research: lab}
	lab.SetDirectorySelectionCommit(host.commitDirectorySelections)
	parent, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	chosen := parent
	host.setPicker(func() (string, error) { return chosen, nil })
	pick := func(body string, status int) string {
		t.Helper()
		result := httptest.NewRecorder()
		host.pickProjectFolder(result, httptest.NewRequest("POST", "/api/studio/pick-project", bytes.NewBufferString(body)))
		if result.Code != status {
			t.Fatalf("pick: %d %s", result.Code, result.Body.String())
		}
		var picked struct{ Path string }
		if err := json.Unmarshal(result.Body.Bytes(), &picked); err != nil {
			t.Fatal(err)
		}
		return picked.Path
	}
	a := pick(`{"newFolderName":"Primary"}`, 200)
	pick(`{"newFolderName":"Primary"}`, 400)
	b := pick(`{"newFolderName":"附加资料"}`, 200)
	if a != filepath.Join(parent, "Primary") || b != filepath.Join(parent, "附加资料") {
		t.Fatal(a, b)
	}
	chosen = ""
	if path := pick(`{"newFolderName":"Cancelled"}`, 200); path != "" {
		t.Fatal(path)
	}
	ga, err := research.IdentifyDirectory(a)
	if err != nil {
		t.Fatal(err)
	}
	gb, err := research.IdentifyDirectory(b)
	if err != nil {
		t.Fatal(err)
	}
	grants := map[string]research.DirectoryGrant{a: ga, b: gb}
	failure := errors.New("fixture: storage unavailable")
	if err := host.commitDirectorySelections(grants, func() error { return failure }); !errors.Is(err, failure) {
		t.Fatal(err)
	}
	for path, grant := range grants {
		if got, ok := host.selectedPaths.Load(path); !ok || got != grant {
			t.Fatal("failed save consumed selection", path)
		}
	}
	request := func(paths []map[string]any, status int) research.Project {
		t.Helper()
		body, err := json.Marshal(map[string]any{"name": "Multi-folder", "folders": paths})
		if err != nil {
			t.Fatal(err)
		}
		result := httptest.NewRecorder()
		lab.ServeHTTP(result, httptest.NewRequest("POST", "/api/research/projects", bytes.NewReader(body)))
		if result.Code != status {
			t.Fatalf("create: %d %s", result.Code, result.Body.String())
		}
		var p research.Project
		if err := json.Unmarshal(result.Body.Bytes(), &p); err != nil {
			t.Fatal(err)
		}
		return p
	}
	request([]map[string]any{{"path": a, "primary": true}, {"path": parent}}, 403)
	p := request([]map[string]any{{"path": a, "primary": true}, {"path": b}}, 201)
	if p.Path != a || len(p.AdditionalFolders) != 1 || p.AdditionalFolders[0].Path != b {
		t.Fatal(p)
	}
	for path := range grants {
		if _, ok := host.selectedPaths.Load(path); ok {
			t.Fatal("grant not consumed", path)
		}
	}
	info, err := os.Stat(b)
	if err != nil || !info.IsDir() {
		t.Fatal(info, err)
	}
}
