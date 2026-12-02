package research

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"testing"

	"scistation.local/desktop/internal/knowledge"
)

func TestKnowledgeEvidenceManagedProjectScope(t *testing.T) {
	s := newResearch(t, t.TempDir())
	project := createResearchProject(t, s, "Evidence owner")
	other := createResearchProject(t, s, "Other project")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	access := s.KnowledgeAccess(ctx, project.ID)
	data := []byte("# Claim\r\nA second line.\r\n")
	source := knowledge.Source{
		Representation: "markdown",
		Path:           "workspaces/" + project.ID + "/source.md",
		SHA256:         fmt.Sprintf("%x", sha256.Sum256(data)),
		Locator:        knowledge.Locator{StartLine: 1, EndLine: 2},
	}
	file := filepath.Join(project.Path, "source.md")
	if err := os.WriteFile(file, data, 0600); err != nil {
		t.Fatal(err)
	}
	if err := access.Check(); err != nil {
		t.Fatal(err)
	}
	if err := access.AuthorizeSource(source); err != nil {
		t.Fatal(err)
	}
	projectBinding, err := access.Binding()
	if err != nil {
		t.Fatal(err)
	}
	if sourceBinding, err := access.SourceBinding(source); err != nil || sourceBinding != projectBinding {
		t.Fatalf("managed evidence binding differs from project binding: %q, %v", sourceBinding, err)
	}
	assertKnowledgeHealth(t, source, access, "fresh")
	assertHiddenKnowledge(t, source, s.KnowledgeAccess(ctx, other.ID))
	for _, path := range []string{
		"workspaces/" + project.ID + "/../" + other.ID + "/source.md",
		"workspaces\\" + project.ID + "\\source.md",
		"records/" + project.ID + ".json",
		"https://example.com/source.md",
	} {
		invalid := source
		invalid.Path = path
		assertHiddenKnowledge(t, invalid, access)
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if err := access.AuthorizeSource(source); err != nil {
		t.Fatal(err)
	}
	assertKnowledgeHealth(t, source, access, "missing")

	cancel()
	if result, err := access.ReadSource(source); result != nil || !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled read returned %q, %v", result, err)
	}
}

func TestKnowledgeEvidenceRejectsSymlinkTraversal(t *testing.T) {
	s := newResearch(t, t.TempDir())
	project := createResearchProject(t, s, "Symlink owner")
	other := createResearchProject(t, s, "Foreign data")
	data := []byte("Only the other project can read this.")
	foreign := filepath.Join(other.Path, "secret.md")
	if err := os.WriteFile(foreign, data, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(foreign, filepath.Join(project.Path, "linked.md")); err != nil {
		t.Skipf("cannot create test symlink: %v", err)
	}
	if err := os.Symlink(other.Path, filepath.Join(project.Path, "linked-dir")); err != nil {
		t.Skipf("cannot create test directory symlink: %v", err)
	}
	access := s.KnowledgeAccess(context.Background(), project.ID)
	for _, relative := range []string{"linked.md", "linked-dir/secret.md"} {
		source := knowledge.Source{
			Representation: "markdown",
			Path:           "workspaces/" + project.ID + "/" + relative,
			SHA256:         fmt.Sprintf("%x", sha256.Sum256(data)),
			Locator:        knowledge.Locator{StartLine: 1, EndLine: 1},
		}
		assertHiddenKnowledge(t, source, access)
	}
}

func TestKnowledgeEvidencePaperMembershipAndRepresentation(t *testing.T) {
	s := newResearch(t, t.TempDir())
	first := createResearchProject(t, s, "First reader")
	second := createResearchProject(t, s, "Second reader")
	other := createResearchProject(t, s, "Outside library scope")
	pdfPath := readerFixture(t)
	pdf, err := os.ReadFile(pdfPath)
	if err != nil {
		t.Fatal(err)
	}
	pdfHash := fmt.Sprintf("%x", sha256.Sum256(pdf))
	paper, _, err := s.papers.create(PaperMetadata{Title: "Shared fixture", ProjectIDs: []string{first.ID, second.ID}}, pdfPath, pdfHash)
	if err != nil {
		t.Fatal(err)
	}
	body := "# Scope\r\nMeasured under the stated conditions.\r\n"
	paper = decodeResearch[Paper](t, uploadMarkdownFixture(t, s, paper, body, 200))
	original := knowledge.Source{
		Representation: "pdf",
		Path:           "library/pdf/" + paper.ID + ".pdf",
		SHA256:         pdfHash,
		PaperID:        paper.ID,
		Locator:        knowledge.Locator{Page: 2},
	}
	markdown := knowledge.Source{
		Representation: "markdown",
		Path:           "library/markdown/" + paper.ID + "-" + paper.Markdown.BlobID + ".md",
		SHA256:         fmt.Sprintf("%x", sha256.Sum256([]byte(body))),
		Locator:        knowledge.Locator{StartLine: 2, EndLine: 2},
	}
	ctx := context.Background()
	firstAccess, secondAccess, foreignAccess := s.KnowledgeAccess(ctx, first.ID), s.KnowledgeAccess(ctx, second.ID), s.KnowledgeAccess(ctx, other.ID)
	for _, source := range []knowledge.Source{original, markdown} {
		assertKnowledgeHealth(t, source, firstAccess, "fresh")
		assertKnowledgeHealth(t, source, secondAccess, "fresh")
		assertHiddenKnowledge(t, source, foreignAccess)
	}
	forged := original
	forged.PaperID = makeID()
	assertHiddenKnowledge(t, forged, firstAccess)
	forged = markdown
	forged.Path = "library/markdown/" + paper.ID + "-" + makeID() + ".md"
	if err := os.WriteFile(filepath.Join(s.dir, filepath.FromSlash(forged.Path)), []byte("Unregistered source"), 0600); err != nil {
		t.Fatal(err)
	}
	assertHiddenKnowledge(t, forged, firstAccess)

	meta := paper.PaperMetadata
	meta.ProjectIDs = []string{first.ID}
	meta.ProjectLinks = nil
	paper, err = s.papers.update(paper.ID, paper.Revision, meta)
	if err != nil {
		t.Fatal(err)
	}
	for _, source := range []knowledge.Source{original, markdown} {
		assertKnowledgeHealth(t, source, firstAccess, "fresh")
		assertHiddenKnowledge(t, source, secondAccess)
	}
	changeKnowledgeModule(t, s, first.ID, "pdf-reader", false)
	assertHiddenKnowledge(t, original, firstAccess)
	assertKnowledgeHealth(t, markdown, firstAccess, "fresh")
	changeKnowledgeModule(t, s, first.ID, "pdf-reader", true)
	if err := os.Remove(filepath.Join(s.dir, filepath.FromSlash(original.Path))); err != nil {
		t.Fatal(err)
	}
	assertKnowledgeHealth(t, original, firstAccess, "missing")

	uploadMarkdownFixture(t, s, paper, "# Scope\nRevised conditions from a new file.\n", 200)
	if err := firstAccess.AuthorizeSource(markdown); err != nil {
		t.Fatal(err)
	}
	assertKnowledgeHealth(t, markdown, firstAccess, "missing")
	assertHiddenKnowledge(t, markdown, secondAccess)
}

func TestKnowledgeReviewRejectsUnlinkedAndRelinkedPaperGrants(t *testing.T) {
	s := newResearch(t, t.TempDir())
	project := createResearchProject(t, s, "Review owner")
	other := createResearchProject(t, s, "Other reader")
	paper, _, err := s.papers.create(PaperMetadata{
		Title: "Evidence paper", ProjectIDs: []string{project.ID, other.ID},
	}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	content := []byte("# Conclusion\r\nObserved under the stated conditions.\r\n")
	paper = decodeResearch[Paper](t, uploadMarkdownFixture(t, s, paper, string(content), 200))
	paperSource := knowledge.Source{
		Representation: "markdown",
		Path:           "library/markdown/" + paper.ID + "-" + paper.Markdown.BlobID + ".md",
		SHA256:         knowledge.ByteDigest(content),
		PaperID:        paper.ID,
		Locator:        knowledge.Locator{StartLine: 2, EndLine: 2},
	}
	localSource := knowledge.Source{
		Representation: "markdown",
		Path:           "workspaces/" + project.ID + "/fixture.md",
		SHA256:         knowledge.ByteDigest(content),
		Locator:        knowledge.Locator{StartLine: 2, EndLine: 2},
	}
	if err := os.WriteFile(filepath.Join(project.Path, "fixture.md"), content, 0600); err != nil {
		t.Fatal(err)
	}
	reference := func(source knowledge.Source) map[string]any {
		out := map[string]any{
			"representation": source.Representation, "path": source.Path, "sha256": source.SHA256,
			"locator": map[string]any{"start_line": int64(source.Locator.StartLine), "end_line": int64(source.Locator.EndLine)},
		}
		if source.PaperID != "" {
			out["paper_id"] = source.PaperID
		}
		return out
	}
	access := s.KnowledgeAccess(context.Background(), project.ID)
	repo := s.KnowledgeRepository()
	relink := func() {
		t.Helper()
		for _, projects := range [][]string{{other.ID}, {project.ID, other.ID}} {
			meta := paper.PaperMetadata
			meta.ProjectIDs, meta.ProjectLinks = projects, nil
			paper, err = s.papers.update(paper.ID, paper.Revision, meta)
			if err != nil {
				t.Fatal(err)
			}
		}
	}
	assertReviewMustBeRepeated := func(draft knowledge.Entry) {
		t.Helper()
		id, operation := draft.Record.ID(), knowledge.NewUUID()
		preview, err := repo.Preview(access, operation, id, draft.ByteSHA256)
		if err != nil {
			t.Fatal(err)
		}
		relink()
		if _, err := repo.Accept(access, operation, id, draft.ByteSHA256, preview.PayloadSHA256, "Fixture reviewer"); !errors.Is(err, knowledge.ErrConflict) {
			t.Fatalf("old review after unlink and relink returned %v", err)
		}
		assertKnowledgeHealth(t, paperSource, access, "fresh")
	}
	paperDraft := graphFixtureDraft(t, s, access, graphFixtureClaim("Paper evidence", "source_statement", reference(paperSource)))
	assertReviewMustBeRepeated(paperDraft)
	paperClaim := graphFixtureAccept(t, s, access, paperDraft)
	localDraft := graphFixtureDraft(t, s, access, graphFixtureClaim("Local evidence", "source_statement", reference(localSource)))
	localClaim := graphFixtureAccept(t, s, access, localDraft)

	for _, endpoints := range [][2]knowledge.Entry{{paperClaim, localClaim}, {localClaim, paperClaim}} {
		record := graphFixtureRecord()
		record.Fields["type"] = "supports"
		for i, key := range []string{"source", "target"} {
			record.Fields[key] = map[string]any{
				"id": endpoints[i].Record.ID(), "payload_sha256": endpoints[i].PayloadSHA256,
			}
		}
		draft := graphFixtureDraft(t, s, access, record)
		assertReviewMustBeRepeated(draft)
		graphFixtureAccept(t, s, access, draft)
	}
}

func TestKnowledgeAccessRechecksWorkspaceAndDirectoryGrants(t *testing.T) {
	s := newResearch(t, filepath.Join(t.TempDir(), "research"))
	ext, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.SetPathValidator(func(path string, _ DirectoryGrant) bool { return path == ext })
	project := decodeResearch[Project](t, callResearch(t, s, "POST", "/projects", map[string]string{"name": "External project", "path": ext}, 201))

	current := true
	ctx := WithKnowledgeWorkspaceCheck(context.Background(), func() error {
		if !current {
			return fs.ErrPermission
		}
		return nil
	})
	access := s.KnowledgeAccess(ctx, project.ID)
	changeKnowledgeModule(t, s, project.ID, "citation-graph", true)
	if err := access.Check(); err != nil {
		t.Fatal(err)
	}
	before, err := access.Binding()
	if err != nil || before == "" {
		t.Fatalf("bind access: %q, %v", before, err)
	}
	current = false
	assertRevokedKnowledge(t, access)
	current = true

	changeKnowledgeModule(t, s, project.ID, "citation-graph", false)
	assertRevokedKnowledge(t, access)
	changeKnowledgeModule(t, s, project.ID, "citation-graph", true)
	after, err := access.Binding()
	if err != nil || before == after {
		t.Fatalf("module setting change must rebind access: %q, %v", after, err)
	}

	callResearch(t, s, "POST", "/projects/"+project.ID+"/directory", map[string]any{"revision": project.Revision, "path": ""}, 200)
	assertRevokedKnowledge(t, access)
}

func TestKnowledgeAccessRejectsReplacedResearchRoot(t *testing.T) {
	parent := t.TempDir()
	dir := filepath.Join(parent, "research")
	s := newResearch(t, dir)
	project := createResearchProject(t, s, "Bound workspace")
	access := s.KnowledgeAccess(context.Background(), project.ID)
	if err := access.Check(); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(dir, filepath.Join(parent, "previous-research")); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "workspaces", project.ID), 0700); err != nil {
		t.Fatal(err)
	}
	assertRevokedKnowledge(t, access)
}

func changeKnowledgeModule(t *testing.T, s *Service, project, module string, enabled bool) {
	t.Helper()
	route := "/modules?project=" + project
	settings := decodeResearch[moduleResponse](t, callResearch(t, s, "GET", route, nil, 200))
	callResearch(t, s, "PATCH", route, moduleChange{Action: "set", ModuleID: module, Enabled: &enabled, Revision: settings.Revision}, 200)
}

func assertKnowledgeHealth(t *testing.T, source knowledge.Source, access knowledge.Access, want string) {
	t.Helper()
	got, err := knowledge.Evaluate(source, access.ReadSource)
	if err != nil || got != want {
		t.Fatalf("%s: got health %q, %v, want %q", source.Path, got, err, want)
	}
}

func assertHiddenKnowledge(t *testing.T, source knowledge.Source, access knowledge.Access) {
	t.Helper()
	if err := access.AuthorizeSource(source); !errors.Is(err, knowledge.ErrHidden) {
		t.Fatalf("authorize %s: %v", source.Path, err)
	}
	if result, err := access.ReadSource(source); result != nil || !errors.Is(err, knowledge.ErrHidden) {
		t.Fatalf("read %s: got %q, %v", source.Path, result, err)
	}
}

func assertRevokedKnowledge(t *testing.T, access knowledge.Access) {
	t.Helper()
	if err := access.Check(); !errors.Is(err, knowledge.ErrAccess) || !errors.Is(err, fs.ErrPermission) {
		t.Fatalf("check after revocation returned %v", err)
	}
	if result, err := access.ReadSource(knowledge.Source{}); result != nil || !errors.Is(err, knowledge.ErrAccess) {
		t.Fatalf("read after revocation returned %q, %v", result, err)
	}
}
