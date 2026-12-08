package research

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"

	"scistation.local/desktop/internal/workspace"
)

func TestProjectFolderSelectionAndVersionedFileAccess(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "research")
	s := newResearch(t, dir)
	first, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	second, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	approved := func(selected map[string]DirectoryGrant, commit func() error) error {
		for path := range selected {
			if path != first && path != second {
				return os.ErrPermission
			}
		}
		return commit()
	}
	s.SetDirectorySelectionCommit(approved)
	for _, folders := range [][]folderSelection{{}, {{Path: first}}, {{Path: first, Primary: true}, {Path: second, Primary: true}}, {{Path: first, Primary: true}, {Path: first}}, {{Path: first, Primary: true}, {}}} {
		callResearch(t, s, "POST", "/projects", map[string]any{"name": "incomplete", "folders": folders}, 400)
	}
	for _, badge := range []map[string]any{{"name": "badge", "badgeShape": "other"}, {"name": "badge", "badgeLabel": "AB"}} {
		callResearch(t, s, "POST", "/projects", badge, 400)
	}
	p := decodeResearch[Project](t, callResearch(t, s, "POST", "/projects", map[string]any{
		"name": "Multiple folders", "folders": []folderSelection{{Path: first}, {Primary: true}},
		"badgeShape": "hex", "badgeLabel": "星",
	}, 201))
	if !p.ManagedDirectory || p.BadgeShape != "hex" || p.BadgeLabel != "星" || len(p.AdditionalFolders) != 1 {
		t.Fatal(p)
	}
	id := p.AdditionalFolders[0].ID
	base := "/projects/" + p.ID
	secondary := base + "/files?folder=" + id
	write := map[string]string{"path": "local.md", "text": "secondary", "version": workspace.MissingVersion}
	callResearch(t, s, "PATCH", secondary, write, 200)
	write["text"] = "primary"
	callResearch(t, s, "PATCH", base+"/files", write, 200)
	callResearch(t, s, "PATCH", secondary, write, 409)
	// A newer writer may attach its own fields to a supported record.
	raw, err := os.ReadFile(s.recordPath(p.ID))
	if err != nil {
		t.Fatal(err)
	}
	var record map[string]any
	if err = json.Unmarshal(raw, &record); err != nil {
		t.Fatal(err)
	}
	record["project"].(map[string]any)["additionalFolders"].([]any)[0].(map[string]any)["future"] = "preserve"
	raw, err = json.Marshal(record)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(s.recordPath(p.ID), raw, 0600); err != nil {
		t.Fatal(err)
	}
	s = newResearch(t, dir)
	s.SetDirectorySelectionCommit(approved)
	patch := func(rev int, folders []folderSelection, status int) Project {
		t.Helper()
		return decodeResearch[Project](t, callResearch(t, s, "PATCH", base, map[string]any{"revision": rev, "folders": folders}, status))
	}
	patch(p.Revision, []folderSelection{{Path: first}, {Path: p.Path, Primary: true}, {Path: second}}, 200)
	got, err := os.ReadFile(s.recordPath(p.ID))
	if err != nil || !bytes.Contains(got, []byte(`"future":"preserve"`)) {
		t.Fatal(string(got), err)
	}
	s = newResearch(t, dir)
	for url, want := range map[string]string{base + "/files?path=local.md": "primary", secondary + "&path=local.md": "secondary"} {
		got := decodeResearch[workspace.File](t, callResearch(t, s, "GET", url, nil, 200))
		if got.Text != want {
			t.Fatal(got, want)
		}
	}
	if err := os.Rename(first, first+".saved"); err != nil {
		t.Fatal(err)
	}
	defer os.Rename(first+".saved", first)
	if err := os.Mkdir(first, 0700); err != nil {
		t.Fatal(err)
	}
	defer os.Remove(first)
	callResearch(t, s, "GET", secondary, nil, 403)
	callResearch(t, s, "PATCH", secondary, write, 403)
	patch(p.Revision, []folderSelection{{Path: p.Path, Primary: true}}, 409)
	p = patch(p.Revision+1, []folderSelection{{Path: p.Path, Primary: true}, {Path: second}}, 200)
	if len(p.AdditionalFolders) != 1 || p.AdditionalFolders[0].Path != second {
		t.Fatal(p)
	}
	callResearch(t, s, "GET", secondary, nil, 404)
	s.SetDirectorySelectionCommit(approved)
	callResearch(t, s, "POST", "/projects", map[string]any{"name": "overlap", "path": second}, 409)
	// Archive blocks secondary access, and restore cannot steal a newly bound folder.
	callResearch(t, s, "DELETE", base+"?revision=3", nil, 204)
	callResearch(t, s, "GET", base+"/files?folder="+p.AdditionalFolders[0].ID, nil, 404)
	callResearch(t, s, "POST", "/projects", map[string]any{"name": "New owner", "path": second}, 201)
	callResearch(t, s, "POST", base+"/restore", map[string]int{"revision": 4}, 409)
}

func TestProjectFoldersRejectReplacedWorkspaceAndRetainMalformedRecord(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "research")
	s := newResearch(t, dir)
	ext, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.SetPathValidator(func(path string, _ DirectoryGrant) bool { return path == ext })
	p := decodeResearch[Project](t, callResearch(t, s, "POST", "/projects", map[string]any{
		"name": "Access", "folders": []folderSelection{{Primary: true}, {Path: ext}},
	}, 201))
	if err = os.Rename(dir, dir+".old"); err != nil {
		t.Fatal(err)
	}
	newResearch(t, dir)
	callResearch(t, s, "GET", "/projects/"+p.ID+"/files?folder="+p.AdditionalFolders[0].ID, nil, 403)
	oldDir := dir + ".old"
	path := filepath.Join(oldDir, "records", p.ID+".json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var record map[string]any
	if err = json.Unmarshal(raw, &record); err != nil {
		t.Fatal(err)
	}
	meta := record["project"].(map[string]any)
	extras := meta["additionalFolders"].([]any)
	meta["additionalFolders"] = append(slices.Clone(extras), extras[0])
	raw, err = json.Marshal(record)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = New(oldDir); err == nil {
		t.Fatal("ambiguous folder identity accepted")
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(after, raw) {
		t.Fatal(err)
	}
}

func TestRepickedFolderReplacesOnlyItsOwnGrant(t *testing.T) {
	s := newResearch(t, filepath.Join(t.TempDir(), "research"))
	path, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	other, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	folders := []folderSelection{{Primary: true}, {Path: path}, {Path: other}}
	s.SetDirectorySelectionCommit(func(_ map[string]DirectoryGrant, save func() error) error { return save() })
	p := decodeResearch[Project](t, callResearch(t, s, "POST", "/projects", map[string]any{"name": "Re-pick", "folders": folders}, 201))
	if err := os.Rename(path, path+".old"); err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(path + ".old")
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	folders[1].Repicked = true
	input := map[string]any{"revision": p.Revision, "folders": folders}
	base := "/projects/" + p.ID
	s.SetDirectorySelectionCommit(nil)
	callResearch(t, s, "PATCH", base, input, 403)
	var picked DirectoryGrant
	s.SetDirectorySelectionCommit(func(grants map[string]DirectoryGrant, save func() error) error {
		if len(grants) != 1 || grants[path] == *p.AdditionalFolders[0].DirectoryGrant {
			t.Fatalf("unexpected grants: %v", grants)
		}
		picked = grants[path]
		return save()
	})
	updated := decodeResearch[Project](t, callResearch(t, s, "PATCH", base, input, 200))
	replaced, kept := updated.AdditionalFolders[0], updated.AdditionalFolders[1]
	if replaced.ID == p.AdditionalFolders[0].ID || *replaced.DirectoryGrant != picked ||
		kept.ID != p.AdditionalFolders[1].ID || *kept.DirectoryGrant != *p.AdditionalFolders[1].DirectoryGrant {
		t.Fatal(updated.AdditionalFolders)
	}
	callResearch(t, s, "GET", base+"/files?folder="+p.AdditionalFolders[0].ID, nil, 404)
	callResearch(t, s, "GET", base+"/files?folder="+replaced.ID, nil, 200)
}

func TestPublishProjectFoldersUsesOpenedWorkspace(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "research")
	s := newResearch(t, dir)
	current, err := s.openCurrentRoot()
	if err != nil {
		t.Fatal(err)
	}
	defer current.Close()
	original := dir + ".original"
	if err := os.Rename(dir, original); err != nil {
		if runtime.GOOS == "windows" {
			t.Skip("Windows holds the open directory in place")
		}
		t.Fatal(err)
	}
	newResearch(t, dir)
	p := newProject()
	p.ManagedDirectory = true
	p.Path = s.managedDirectory(p.ID, false)
	d := newProjectData(p)
	if err := s.publishProjectFolders(current, d, true); err != nil {
		t.Fatal(err)
	}
	for _, part := range []string{filepath.Join("records", p.ID+".json"), filepath.Join("workspaces", p.ID)} {
		if _, err := os.Stat(filepath.Join(original, part)); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(filepath.Join(dir, part)); !os.IsNotExist(err) {
			t.Fatalf("replacement workspace changed: %s, %v", part, err)
		}
	}
	// A conflicting record rolls back only the newly created directory.
	if err := os.Remove(filepath.Join(original, "workspaces", p.ID)); err != nil {
		t.Fatal(err)
	}
	if err := s.publishProjectFolders(current, d, true); !errors.Is(err, errProjectRecordChanged) {
		t.Fatal(err)
	}
	if _, err := current.Stat(filepath.Join("workspaces", p.ID)); !os.IsNotExist(err) {
		t.Fatalf("rollback left a directory: %v", err)
	}
}
