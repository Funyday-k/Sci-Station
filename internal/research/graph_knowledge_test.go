package research

import (
	"bytes"
	"context"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"

	"scistation.local/desktop/internal/knowledge"
)

func graphFixtureRecord() knowledge.Record {
	const timestamp = "2026-12-03T00:00:00Z"
	return knowledge.Record{Fields: map[string]any{
		"id": knowledge.NewUUID(), "schema_version": int64(1),
		"created_at": timestamp, "updated_at": timestamp, "provenance": map[string]any{"origin": "manual"},
	}}
}

func graphFixtureClaim(title, origin string, references ...map[string]any) knowledge.Record {
	record := graphFixtureRecord()
	record.Fields["kind"], record.Fields["title"], record.Fields["claim_origin"] = "claim", title, origin
	sources := make([]any, 0, len(references))
	for _, reference := range references {
		sources = append(sources, reference)
	}
	record.Fields["sources"] = sources
	record.Body = title + " under the tested conditions.\n"
	return record
}

func graphFixtureDraft(t *testing.T, s *Service, access knowledge.Access, record knowledge.Record) knowledge.Entry {
	t.Helper()
	raw, err := record.Encode()
	if err != nil {
		t.Fatal(err)
	}
	entry, err := s.KnowledgeRepository().SaveDraft(access, knowledge.NewUUID(), "", raw, record.IsAtom())
	if err != nil {
		t.Fatal(err)
	}
	return entry
}

func graphFixtureAccept(t *testing.T, s *Service, access knowledge.Access, entry knowledge.Entry) knowledge.Entry {
	t.Helper()
	repo := s.KnowledgeRepository()
	op, id := knowledge.NewUUID(), entry.Record.ID()
	proposal, err := repo.Preview(access, op, id, entry.ByteSHA256)
	if err != nil {
		t.Fatal(err)
	}
	accepted, err := repo.Accept(access, op, id, entry.ByteSHA256, proposal.PayloadSHA256, "Graph fixture reviewer")
	if err != nil {
		t.Fatal(err)
	}
	return accepted
}

func graphFixtureBytes(t *testing.T, root string) map[string]string {
	t.Helper()
	digests := map[string]string{}
	for _, subdir := range []string{"knowledge", ".sci-station/knowledge/recovery"} {
		err := filepath.WalkDir(filepath.Join(root, filepath.FromSlash(subdir)), func(path string, entry fs.DirEntry, err error) error {
			if err != nil || entry.IsDir() {
				return err
			}
			data, err := os.ReadFile(path)
			if err == nil {
				digests[path] = knowledge.ByteDigest(data)
			}
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	return digests
}

func TestProjectGraphProjectsReviewedKnowledge(t *testing.T) {
	s := newResearch(t, t.TempDir())
	project := createResearchProject(t, s, "Graph Knowledge")
	base := "/projects/" + project.ID + "/graph"
	read := func() graphResult {
		return decodeResearch[graphResult](t, callResearch(t, s, "GET", base+"?nodeKind=claim", nil, 200))
	}
	if empty := read(); len(empty.Nodes) != 0 {
		t.Fatalf("empty knowledge graph failed: %+v", empty)
	}
	if _, err := os.Stat(filepath.Join(s.dir, "knowledge")); !os.IsNotExist(err) {
		t.Fatalf("opening an existing graph created knowledge files: %v", err)
	}
	access := s.KnowledgeAccess(context.Background(), project.ID)
	sourcePath := "workspaces/" + project.ID + "/graph-evidence.md"
	sourceFile := filepath.Join(s.dir, filepath.FromSlash(sourcePath))
	source := []byte("Independent test\r\nA reproducible result.\r\n")
	if err := os.WriteFile(sourceFile, source, 0600); err != nil {
		t.Fatal(err)
	}
	ref := map[string]any{"representation": "markdown", "path": sourcePath, "sha256": knowledge.ByteDigest(source),
		"locator": map[string]any{"start_line": int64(2), "end_line": int64(2)}, "quote": "A reproducible result."}
	left := graphFixtureDraft(t, s, access, graphFixtureClaim("Statement", "source_statement", ref))
	right := graphFixtureDraft(t, s, access, graphFixtureClaim("Inference", "inference", ref))
	if empty := read(); len(empty.Nodes) != 0 {
		t.Fatalf("drafts entered the graph: %+v", empty)
	}
	left, right = graphFixtureAccept(t, s, access, left), graphFixtureAccept(t, s, access, right)
	relation := graphFixtureRecord()
	relation.Fields["type"] = "supports"
	relation.Fields["source"] = map[string]any{"id": left.Record.ID(), "payload_sha256": left.PayloadSHA256}
	relation.Fields["target"] = map[string]any{"id": right.Record.ID(), "payload_sha256": right.PayloadSHA256}
	link := graphFixtureAccept(t, s, access, graphFixtureDraft(t, s, access, relation))
	before := graphFixtureBytes(t, s.dir)
	g := read()
	if len(g.Nodes) != 2 || len(g.Edges) != 1 {
		t.Fatalf("accepted records missing: %+v", g)
	}
	for _, node := range g.Nodes {
		claim := node.Knowledge
		if claim == nil || claim.Status != "accepted" || claim.RevisionID == "" || claim.PayloadSHA256 == "" ||
			len(claim.Sources) != 1 || claim.Sources[0].Health != "fresh" || claim.Sources[0].Locator.StartLine != 2 ||
			claim.Sources[0].Path != sourcePath || claim.Body != node.Label+" under the tested conditions.\n" {
			t.Fatalf("projected claim lost reviewed identity or evidence: %+v", claim)
		}
		if (node.ID == left.Record.ID() && claim.Origin != "source_statement") ||
			(node.ID == right.Record.ID() && claim.Origin != "inference") {
			t.Fatalf("projected claim lost origin: %+v", claim)
		}
	}
	edge := findGraphEdge(t, g.Edges, left.Record.ID(), right.Record.ID(), "supports")
	if edge.ID != "" || edge.Knowledge == nil || edge.Knowledge.ID != link.Record.ID() || edge.Knowledge.Status != "accepted" || edge.Knowledge.RevisionID == "" ||
		edge.Knowledge.SourcePayloadSHA256 != left.PayloadSHA256 || edge.Knowledge.TargetPayloadSHA256 != right.PayloadSHA256 {
		t.Fatalf("projected relation lost reviewed endpoints: %+v (%+v)", edge, edge.Knowledge)
	}
	s = newResearch(t, s.dir)
	if reopened := read(); !reflect.DeepEqual(g, reopened) {
		t.Fatalf("graph changed after reopen: %+v", reopened)
	}
	if after := graphFixtureBytes(t, s.dir); !reflect.DeepEqual(before, after) {
		t.Fatal("graph read modified primary, history or recovery bytes")
	}
	if after, err := os.ReadFile(sourceFile); err != nil || !bytes.Equal(after, source) {
		t.Fatalf("graph read modified evidence: %v", err)
	}
	if err := os.WriteFile(sourceFile, []byte("Modified evidence.\n"), 0600); err != nil {
		t.Fatal(err)
	}
	bridge := workflowTestQuery(t, s, project, "bridge", url.Values{"focus": {left.Record.ID()}, "target": {right.Record.ID()}})
	if bridge.Total != 2 || bridge.Findings[0].Knowledge == nil || bridge.Findings[0].KnowledgeRelation == nil ||
		bridge.Findings[0].Knowledge.Sources[0].Health != "changed" || !strings.Contains(bridge.Excerpt, "changed") {
		t.Fatalf("workflow bridge lost the accepted relation or changed evidence: %+v", bridge)
	}
	for _, text := range []string{left.Record.ID(), bridge.Findings[0].Knowledge.RevisionID, strconv.Quote(sourcePath), "Markdown 第 2 行", knowledge.ByteDigest(source)} {
		if !strings.Contains(bridge.Excerpt, text) {
			t.Fatalf("AI Lab handoff lost %q: %s", text, bridge.Excerpt)
		}
	}
	if knowledge.ByteDigest([]byte(bridge.Excerpt)) != bridge.SHA256 {
		t.Fatal("workflow digest did not bind the returned excerpt")
	}
	leftPath := filepath.Join(s.dir, filepath.FromSlash(left.Path))
	primary, err := os.ReadFile(leftPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(leftPath, append(primary, []byte("Edited outside the application.\n")...), 0600); err != nil {
		t.Fatal(err)
	}
	if edited := read(); len(edited.Nodes) != 1 || edited.Nodes[0].ID != right.Record.ID() || len(edited.Edges) != 0 {
		t.Fatalf("edited endpoint or its accepted relation stayed projected: %+v", edited)
	}
	relocated := filepath.Join(filepath.Dir(sourceFile), "relocated-evidence.md")
	if err := os.Rename(sourceFile, relocated); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(relocated, sourceFile); err != nil {
		t.Fatal(err)
	}
	if denied := read(); len(denied.Nodes) != 0 || len(denied.Edges) != 0 {
		t.Fatalf("symlinked evidence disclosed a prior projection: %+v", denied)
	}
}

func TestProjectGraphKnowledgeUsesCurrentPaperGrantsAndCompleteScans(t *testing.T) {
	s := newResearch(t, t.TempDir())
	a := createResearchProject(t, s, "Owning project")
	b := createResearchProject(t, s, "Authorized reuse")
	metadata := fmt.Sprintf(`{"title":"Source PDF fixture","project_ids":[%q,%q]}`, a.ID, b.ID)
	pdf, err := os.ReadFile(readerFixture(t))
	if err != nil {
		t.Fatal(err)
	}
	paper := uploadTestPDF(t, s.papers, string(pdf), metadata)
	ref := map[string]any{"representation": "pdf", "path": "library/pdf/" + paper.ID + ".pdf", "sha256": paper.FileSHA256,
		"paper_id": paper.ID, "locator": map[string]any{"page": int64(1)}}
	access := s.KnowledgeAccess(context.Background(), a.ID)
	claim := graphFixtureAccept(t, s, access, graphFixtureDraft(t, s, access, graphFixtureClaim("Private review fixture", "inference", ref)))
	read := func(p Project) graphResult {
		return decodeResearch[graphResult](t, callResearch(t, s, "GET", "/projects/"+p.ID+"/graph?nodeKind=claim", nil, 200))
	}
	shared := read(b)
	if len(shared.Nodes) != 1 || shared.Nodes[0].ID != claim.Record.ID() || shared.Nodes[0].Knowledge.Sources[0].Health != "fresh" {
		t.Fatalf("paper grant did not authorize cross-project reuse: %+v", shared)
	}
	lastComplete := s.knowledgeProjections[b.ID]
	if lastComplete == nil || len(lastComplete.nodes) != 1 {
		t.Fatal("completed scan was not retained")
	}
	broken := filepath.Join(s.dir, "knowledge", "atoms", "broken.md")
	if err := os.WriteFile(broken, []byte("Invalid record in collection.\n"), 0600); err != nil {
		t.Fatal(err)
	}
	before := graphFixtureBytes(t, s.dir)
	failed := callResearch(t, s, "GET", "/projects/"+b.ID+"/graph?nodeKind=claim", nil, 500)
	if bytes.Contains(failed, []byte(claim.Record.ID())) || bytes.Contains(failed, []byte("Private review fixture")) ||
		!strings.Contains(string(failed), errGraphKnowledgeProjection.Error()) {
		t.Fatalf("partial scan did not fail without disclosing a partial replacement: %s", failed)
	}
	if after := graphFixtureBytes(t, s.dir); !reflect.DeepEqual(before, after) {
		t.Fatal("failed graph rebuild modified primary, history or recovery bytes")
	}
	if count, err := s.RebuildKnowledgeProjection(context.Background(), b.ID); count != 0 || err != errGraphKnowledgeProjection {
		t.Fatalf("explicit rebuild reported partial results: count %d, error %v", count, err)
	}
	if s.knowledgeProjections[b.ID] != lastComplete {
		t.Fatal("failed rebuild replaced the previous complete projection")
	}
	if err := os.Remove(broken); err != nil {
		t.Fatal(err)
	}
	if complete := read(b); !reflect.DeepEqual(complete, shared) {
		t.Fatalf("graph did not recover after removing malformed fixture: %+v", complete)
	}
	if s.knowledgeProjections[b.ID] != lastComplete {
		t.Fatal("unchanged complete scan did not reuse its verified projection")
	}
	preview := workflowTestQuery(t, s, b, "bridge", url.Values{"focus": {claim.Record.ID()}, "target": {claim.Record.ID()}})
	if locator := strconv.Quote("library/pdf/"+paper.ID+".pdf") + " · PDF 第 1 页 · SHA-256 " + paper.FileSHA256 + " · fresh"; !strings.Contains(preview.Excerpt, locator) {
		t.Fatalf("AI Lab handoff lost the physical PDF page or byte digest: %s", preview.Excerpt)
	}
	modulePatch(t, s, b.ID, moduleChange{Action: "set", ModuleID: "citation-graph", Enabled: moduleBool(false)})
	if disabled := read(b); len(disabled.Nodes) != 0 {
		t.Fatalf("disabled module disclosed a prior projection: %+v", disabled)
	}
	modulePatch(t, s, b.ID, moduleChange{Action: "set", ModuleID: "citation-graph", Enabled: moduleBool(true)})
	callResearch(t, s, "PATCH", "/papers/"+paper.ID, map[string]any{"revision": paper.Revision, "project_ids": []string{a.ID}}, 200)
	if revoked := read(b); len(revoked.Nodes) != 0 {
		t.Fatalf("revoked paper grant disclosed a prior projection: %+v", revoked)
	}
	callResearch(t, s, "GET", "/projects/"+b.ID+"/graph?focus="+claim.Record.ID(), nil, 404)
	if owner := read(a); len(owner.Nodes) != 1 || owner.Nodes[0].ID != claim.Record.ID() {
		t.Fatalf("grant change affected the authorized owner: %+v", owner)
	}
}

func TestGraphKnowledgeExcerptBoundsSourceListAndPath(t *testing.T) {
	digest := strings.Repeat("a", 64)
	claim := graphKnowledgeClaim{graphKnowledgeRevision: graphKnowledgeRevision{Status: "accepted", RevisionID: knowledge.NewUUID()}}
	for _, path := range []string{"evidence/line\nbreak.md", "evidence/" + strings.Repeat("目录/", 150) + "first.md", "evidence/third.md", "evidence/fourth.md"} {
		claim.Sources = append(claim.Sources, graphKnowledgeSource{Source: knowledge.Source{
			Path: path, SHA256: digest, Representation: "markdown", Locator: knowledge.Locator{StartLine: 2, EndLine: 4},
		}, Health: "changed"})
	}
	finding := graphWorkflowFinding{Title: "Fixture", Knowledge: &claim}
	result := graphWorkflowResult{Title: "Bridge", Findings: []graphWorkflowFinding{finding}}
	excerpt := graphWorkflowText(result)
	if !strings.Contains(excerpt, `"evidence/line\nbreak.md"`) || strings.Contains(excerpt, "first.md") ||
		!strings.Contains(excerpt, "（路径已截断）") || !strings.Contains(excerpt, "另有 1 条来源") || strings.Contains(excerpt, "fourth.md") ||
		strings.Count(excerpt, "Markdown 第 2–4 行 · SHA-256 "+digest+" · changed") != 3 {
		t.Fatalf("source references did not preserve whole locators and report truncation: %s", excerpt)
	}
	for range 8 {
		result.Findings = append(result.Findings, finding)
	}
	excerpt = graphWorkflowText(result)
	if size := utf8.RuneCountInString(excerpt); size > graphWorkflowExcerptLimit || !strings.HasSuffix(excerpt, "其余条目可在项目图谱中核对。") {
		t.Fatalf("excerpt exceeded its budget or omitted truncation notice (%d runes): %s", size, excerpt)
	}
}
