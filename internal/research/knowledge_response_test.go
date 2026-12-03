package research

import (
	"context"
	"errors"
	"testing"

	"scistation.local/desktop/internal/knowledge"
)

func TestKnowledgeResponseRechecksRevokedSources(t *testing.T) {
	s := newResearch(t, t.TempDir())
	project := createResearchProject(t, s, "Response test project")
	other := createResearchProject(t, s, "Retained membership")
	paper, _, err := s.papers.create(PaperMetadata{Title: "Response evidence", ProjectIDs: []string{project.ID, other.ID}}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	const evidence = "# Response evidence\nA protected source statement.\n"
	paper = decodeResearch[Paper](t, uploadMarkdownFixture(t, s, paper, evidence, 200))
	protected := graphFixtureClaim("Protected claim", "source_statement", map[string]any{
		"representation": "markdown",
		"path":           "library/markdown/" + paper.ID + "-" + paper.Markdown.BlobID + ".md",
		"sha256":         knowledge.ByteDigest([]byte(evidence)),
		"locator":        map[string]any{"start_line": int64(2), "end_line": int64(2)},
	})
	ctx := context.Background()
	initialAccess := s.KnowledgeAccess(ctx, project.ID)
	graphFixtureDraft(t, s, initialAccess, protected)
	local := graphFixtureDraft(t, s, initialAccess, graphFixtureClaim("Project draft", "inference"))
	repo := s.KnowledgeRepository()
	listAccess, publishList := s.KnowledgeResponseAccess(ctx, project.ID)
	records, err := repo.List(listAccess)
	if err != nil || len(records) != 2 {
		t.Fatalf("list before grant change: %+v, %v", records, err)
	}
	recoveryAccess, publishRecovery := s.KnowledgeResponseAccess(ctx, project.ID)
	recoveries, err := repo.Recoveries(recoveryAccess)
	if err != nil || len(recoveries) != 2 {
		t.Fatalf("recoveries before grant change: %+v, %v", recoveries, err)
	}
	passageAccess, publishPassage := s.KnowledgePassageResponseAccess(ctx, project.ID)
	passage, err := PreviewKnowledgeSource(passageAccess, knowledge.Source{
		Representation: "markdown", Path: "library/markdown/" + paper.ID + "-" + paper.Markdown.BlobID + ".md",
		Locator: knowledge.Locator{StartLine: 2, EndLine: 2},
	})
	if err != nil || passage.Health != "fresh" || passage.Text != "A protected source statement.\n" {
		t.Fatalf("passage before grant change: %+v, %v", passage, err)
	}
	metadata := paper.PaperMetadata
	metadata.ProjectIDs = []string{other.ID}
	if _, err := s.papers.update(paper.ID, paper.Revision, metadata); err != nil {
		t.Fatal(err)
	}
	if err := initialAccess.Check(); err != nil {
		t.Fatalf("the project grant should still be usable: %v", err)
	}
	for _, publish := range []func(func()) error{publishList, publishRecovery, publishPassage} {
		if err := publish(func() { t.Error("response contained a previously authorized source") }); !errors.Is(err, knowledge.ErrHidden) {
			t.Fatalf("response after grant revocation: %v", err)
		}
	}
	freshAccess, publishFresh := s.KnowledgeResponseAccess(ctx, project.ID)
	rows, err := repo.List(freshAccess)
	if err != nil || len(rows) != 1 || rows[0].Record.ID() != local.Record.ID() {
		t.Fatalf("fresh response did not preserve current access: %+v, %v", rows, err)
	}
	wrote := false
	if err := publishFresh(func() { wrote = true }); err != nil || !wrote {
		t.Fatalf("fresh result was not published: %v", err)
	}
}
