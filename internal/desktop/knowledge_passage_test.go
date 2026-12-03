package desktop

import (
	"bytes"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"scistation.local/desktop/internal/knowledge"
	"scistation.local/desktop/internal/workspace"
)

func TestKnowledgeHTTPSourcePreview(t *testing.T) {
	dir := t.TempDir()
	instance := openKnowledgeHTTPFixture(t, dir)
	owner := newKnowledgeProject(t, instance, "Source owner")
	other := newKnowledgeProject(t, instance, "Other source scope")
	_, file, evidence := knowledgeFixtureAtom(t, owner)
	endpoint := knowledgeAPIPath + "sources/preview?project="
	source := knowledge.Source{
		Path: "workspaces/" + owner.ID + "/fixture.md", Representation: "markdown",
		Locator: knowledge.Locator{StartLine: 2, EndLine: 2},
	}
	post := func(status int) []byte {
		t.Helper()
		return knowledgeRequest(t, instance, http.MethodPost, endpoint+owner.ID, source, status)
	}
	preview := func() knowledge.SourcePreview {
		t.Helper()
		return scienceWorkflowDecode[knowledge.SourcePreview](t, post(http.StatusOK))
	}
	got := preview()
	if got.Health != "fresh" || got.SHA256 != knowledge.ByteDigest(evidence) || got.Text != "An observation under lab conditions.\r\n" || got.Truncated {
		t.Fatalf("unexpected current-byte binding: %+v", got)
	}
	if _, err := os.Stat(filepath.Join(dir, "research", "knowledge")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("read-only preview created knowledge storage: %v", err)
	}
	source.SHA256 = got.SHA256
	if result := preview(); result != got {
		t.Fatalf("preview with an existing binding: %+v", result)
	}
	response := knowledgeRequest(t, instance, http.MethodPost, endpoint+other.ID, source, http.StatusNotFound)
	if bytes.Contains(response, []byte(got.SHA256)) || bytes.Contains(response, []byte("lab conditions")) {
		t.Fatalf("unexpected source data in denial: %s", response)
	}
	if err := os.WriteFile(file, []byte("Replacement evidence.\nAnother line.\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if result := preview(); result != (knowledge.SourcePreview{Health: "changed"}) {
		t.Fatalf("preview exposed unbound bytes: %+v", result)
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if result := preview(); result != (knowledge.SourcePreview{Health: "missing"}) {
		t.Fatalf("preview must report missing bytes: %+v", result)
	}
	for _, restriction := range []struct {
		relative string
		status   int
	}{
		{"settings.json", http.StatusBadRequest},
		{".private/notes.md", http.StatusNotFound},
		{"credentials.md", http.StatusNotFound},
		{"nested/notes.md", http.StatusNotFound},
	} {
		fullPath := filepath.Join(owner.Path, filepath.FromSlash(restriction.relative))
		if err := os.MkdirAll(filepath.Dir(fullPath), 0700); err != nil {
			t.Fatal(err)
		}
		if restriction.relative == "nested/notes.md" {
			if err := os.WriteFile(filepath.Join(filepath.Dir(fullPath), workspace.RootMarker), []byte(workspace.RootFormat), 0600); err != nil {
				t.Fatal(err)
			}
		}
		if err := os.WriteFile(fullPath, []byte("Protected configuration.\n"), 0600); err != nil {
			t.Fatal(err)
		}
		source.Path = "workspaces/" + owner.ID + "/" + restriction.relative
		source.SHA256 = ""
		if response := post(restriction.status); bytes.Contains(response, []byte("Protected configuration")) {
			t.Fatalf("unexpected restricted file contents: %s", response)
		}
	}
}
