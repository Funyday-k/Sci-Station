package research

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"scistation.local/desktop/internal/workspace"
)

func TestProjectTrashMovesOnlyOwnedDirectoryAndKeepsSharedPaper(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "research")
	s := newResearch(t, dir)
	p, q := createResearchProject(t, s, "A"), createResearchProject(t, s, "B")
	paper, _, err := s.papers.create(PaperMetadata{Title: "Fixture", ProjectIDs: []string{p.ID, q.ID}}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(p.Path, "content.md"), []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	base := "/projects/" + p.ID
	callResearch(t, s, "DELETE", base+"?revision=1", nil, 204)
	callResearch(t, s, "POST", base+"/trash", map[string]int{"revision": 1}, 409)
	callResearch(t, s, "POST", base+"/trash", map[string]int{"revision": 2}, 204)
	if _, err := os.Stat(p.Path); !os.IsNotExist(err) {
		t.Fatalf("old path still accessible: %v", err)
	}
	s = newResearch(t, dir)
	bin := decodeResearch[[]Project](t, callResearch(t, s, "GET", "/projects?trashed=1", nil, 200))
	active := decodeResearch[[]Project](t, callResearch(t, s, "GET", "/projects", nil, 200))
	archived := decodeResearch[[]Project](t, callResearch(t, s, "GET", "/projects?archived=1", nil, 200))
	if len(bin) != 1 || bin[0].ID != p.ID || len(active) != 1 || active[0].ID != q.ID || len(archived) != 0 {
		t.Fatal(bin, active, archived)
	}
	if _, err := s.ProjectDirectory(p.ID); !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	kept := decodeResearch[Paper](t, callResearch(t, s, "GET", "/papers/"+paper.ID, nil, 200))
	if len(kept.ProjectIDs) != 2 {
		t.Fatalf("membership changed: %#v", kept)
	}
	reopened := decodeResearch[Project](t, callResearch(t, s, "POST", base+"/restore", map[string]int{"revision": 3}, 200))
	content, err := os.ReadFile(filepath.Join(reopened.Path, "content.md"))
	if err != nil || string(content) != "fixture" || reopened.ID != p.ID || reopened.Path != p.Path {
		t.Fatal(reopened, err)
	}
	// A crash between folder rename and metadata commit is reconciled to the
	// last durable record on reopen.
	if err := os.Rename(p.Path, s.managedDirectory(p.ID, true)); err != nil {
		t.Fatal(err)
	}
	s = newResearch(t, dir)
	if path, err := s.ProjectDirectory(p.ID); err != nil || path != p.Path {
		t.Fatal(path, err)
	}
}

func TestExternalDirectoryGrantIdentityAndRevocation(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "research")
	ext, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s := newResearch(t, dir)
	s.SetPathValidator(func(path string, _ DirectoryGrant) bool { return path == ext })
	grant, err := IdentifyDirectory(ext)
	if err != nil {
		t.Fatal(err)
	}
	p, err := s.RegisterDirectoryProject(ext, "", grant)
	if err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(ext, "fixture.txt")
	if err := os.WriteFile(marker, []byte("external fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	if q, err := s.RegisterDirectoryProject(ext, "", grant); err != nil || p.ID != q.ID {
		t.Fatal(q, err)
	}
	s = newResearch(t, dir)
	if path, err := s.ProjectDirectory(p.ID); err != nil || path != ext {
		t.Fatal(path, err)
	}
	base := "/projects/" + p.ID
	callResearch(t, s, "POST", base+"/directory", map[string]any{"revision": 1, "path": ""}, 200)
	if _, err := s.ProjectDirectory(p.ID); !errors.Is(err, os.ErrPermission) {
		t.Fatal(err)
	}
	s.SetPathValidator(func(path string, _ DirectoryGrant) bool { return path == ext })
	if _, err := s.RegisterDirectoryProject(ext, "", grant); !errors.Is(err, os.ErrPermission) {
		t.Fatal(err)
	}
	callResearch(t, s, "POST", base+"/directory", map[string]any{"revision": 2, "path": ext}, 200)
	if err := os.Rename(ext, ext+".moved"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.RemoveAll(ext + ".moved"); err != nil {
			t.Error(err)
		}
	})
	if err := os.Mkdir(ext, 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ProjectDirectory(p.ID); !errors.Is(err, os.ErrPermission) {
		t.Fatal(err)
	}
	if err := os.Remove(ext); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(ext+".moved", ext); err != nil {
		t.Fatal(err)
	}
	callResearch(t, s, "POST", base+"/trash", map[string]int{"revision": 3}, 204)
	if b, err := os.ReadFile(marker); err != nil || string(b) != "external fixture" {
		t.Fatal(err)
	}
	restored := decodeResearch[Project](t, callResearch(t, s, "POST", base+"/restore", map[string]int{"revision": 4}, 200))
	if restored.ID != p.ID || restored.Path != ext {
		t.Fatal(restored)
	}
	if err := os.WriteFile(filepath.Join(ext, workspace.RootMarker), []byte(workspace.RootFormat), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ProjectDirectory(p.ID); !errors.Is(err, os.ErrPermission) {
		t.Fatal(err)
	}
}

func TestProjectPathCannotStandInForDirectoryGrant(t *testing.T) {
	for _, name := range []string{"current workspace path", "previous workspace path"} {
		t.Run(name, func(t *testing.T) {
			s := newResearch(t, filepath.Join(t.TempDir(), "research"))
			project := createResearchProject(t, s, "Project without a grant")
			storedPath := project.Path
			if name == "previous workspace path" {
				storedPath = filepath.Join(t.TempDir(), "research", "workspaces", project.ID)
			}
			// The remaining folder may need manual recovery. A path in a
			// record without a grant or ownership flag must not move it.
			trashPath := s.managedDirectory(project.ID, true)
			if err := os.Rename(project.Path, trashPath); err != nil {
				t.Fatal(err)
			}
			file := filepath.Join(trashPath, "sample.txt")
			if err := os.WriteFile(file, []byte("Preserve this fixture"), 0600); err != nil {
				t.Fatal(err)
			}
			project.ManagedDirectory = false
			project.Path = storedPath
			d := newProjectData(project)
			record, err := json.Marshal(projectRecord{SchemaVersion: researchRecordSchemaVersion, projectData: d})
			if err != nil {
				t.Fatal(err)
			}
			path := s.recordPath(project.ID)
			writeRecordFixture(t, path, record)

			s = newResearch(t, s.dir)
			base := "/projects/" + project.ID
			got := decodeResearch[Project](t, callResearch(t, s, "GET", base, nil, 200))
			if got.Path != storedPath || got.ManagedDirectory || got.DirectoryGrant != nil {
				t.Fatalf("reopen inferred project ownership: %+v", got)
			}
			callResearch(t, s, "GET", base+"/files?path=sample.txt", nil, 403)
			assertRecordBytes(t, path, record)
			assertRecordBytes(t, file, []byte("Preserve this fixture"))
		})
	}
}

func TestProjectFilesUseTheBorrowedDirectory(t *testing.T) {
	service := newResearch(t, filepath.Join(t.TempDir(), "research"))
	project := createResearchProject(t, service, "Scope fixture")
	if err := os.Mkdir(filepath.Join(project.Path, "code"), 0700); err != nil {
		t.Fatal(err)
	}
	var borrowed *os.Root
	err := service.WithProjectDirectory(project.ID, func(root *os.Root) error {
		borrowed = root
		if root.Name() != project.Path {
			t.Fatalf("directory name = %q, want %q", root.Name(), project.Path)
		}
		_, err := workspace.WriteAt(root, "code/example.txt", "sample", workspace.MissingVersion)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}

	// Even though the project and file still exist, every consumer must use
	// the borrowed handle. Its authorization ended when the callback returned.
	if _, err := workspace.ReadAt(borrowed, "code/example.txt"); err == nil {
		t.Fatal("read through a released handle")
	}
	if _, err := workspace.CatalogAt(borrowed); err == nil {
		t.Fatal("catalog through a released handle")
	}
	if _, err := workspace.MaterialCatalogAt(borrowed); err == nil {
		t.Fatal("material catalog through a released handle")
	}
	if f, _, _, err := workspace.MaterialPreviewAt(borrowed, "code/example.txt"); err == nil {
		f.Close()
		t.Fatal("preview through a released handle")
	}
	if _, _, err := workspace.MaterialLocationAt(borrowed, "code/example.txt"); err == nil {
		t.Fatal("native handoff through a released handle")
	}
	if _, err := workspace.WriteAt(borrowed, "code/second.txt", "sample", workspace.MissingVersion); err == nil {
		t.Fatal("write through a released handle")
	}
}

func TestProjectUpdateRefusesReplacedRecordsDirectory(t *testing.T) {
	s := newResearch(t, filepath.Join(t.TempDir(), "research"))
	p := createResearchProject(t, s, "Before")
	records, previous := filepath.Join(s.dir, "records"), filepath.Join(s.dir, "previous-records")
	if err := os.Rename(records, previous); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("previous-records", records); err != nil {
		t.Fatal(err)
	}
	// An ordinary edit must never update an alias, even one inside this root.
	callResearch(t, s, "PATCH", "/projects/"+p.ID, map[string]any{"name": "After", "revision": 1}, 500)
	if err := os.Remove(records); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(previous, records); err != nil {
		t.Fatal(err)
	}
	reopened := newResearch(t, s.dir)
	saved := decodeResearch[Project](t, callResearch(t, reopened, "GET", "/projects/"+p.ID, nil, 200))
	if saved.Name != "Before" || saved.Revision != 1 {
		t.Fatal(saved)
	}
}

func TestRoundtableManagedFolderRulesKeepVersionedProjectData(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "research")
	service := newResearch(t, dir)
	project := decodeResearch[Project](t, callResearch(t, service, "POST", "/projects", map[string]string{"name": "Synthetic managed project"}, 201))
	makeRule := func(name, text string) RoundtableRule {
		return RoundtableRule{RoundtableRuleVersion: RoundtableRuleVersion{Path: name, Digest: RoundtableRuleDigest(text)}, Source: RoundtableRuleSource(name), Text: text}
	}
	first := makeRule("AGENTS.md", "original instructions")
	grant, err := IdentifyDirectory(project.Path)
	if err != nil {
		t.Fatal(err)
	}
	owner, err := service.RegisterDirectoryProject(project.Path, project.ID, grant, first)
	if err != nil || owner.ID != project.ID {
		t.Fatal(owner, err)
	}
	file := service.recordPath(project.ID)
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var record map[string]any
	if err := json.Unmarshal(raw, &record); err != nil {
		t.Fatal(err)
	}
	record["roundtableRules"].([]any)[0].(map[string]any)["future"] = true
	raw, err = json.Marshal(record)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, raw, 0600); err != nil {
		t.Fatal(err)
	}
	service = newResearch(t, dir)
	_, err = service.RegisterDirectoryProject(project.Path, project.ID, grant, makeRule("CLAUDE.md", "second instruction"))
	if err != nil {
		t.Fatal(err)
	}
	raw, err = os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &record); err != nil {
		t.Fatal(err)
	}
	if len(record["roundtableRules"].([]any)) != 2 || record["roundtableRules"].([]any)[0].(map[string]any)["future"] != true {
		t.Fatal("unrelated rule metadata was lost")
	}
	rules, err := service.RoundtableRules(project.ID, project.Path)
	if err != nil || len(rules) != 2 {
		t.Fatal(rules, err)
	}
}
