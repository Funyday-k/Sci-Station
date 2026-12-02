package knowledge_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"go.yaml.in/yaml/v3"

	"scistation.local/desktop/internal/knowledge"
)

const (
	lifecycleSource = "sources/local-evidence.md"
	lifecycleBody   = "The stated result holds under the specified conditions.\r\n"
	lifecycleReader = "Fixture reviewer"
)

type lifecycleFixture struct {
	root   string
	repo   *knowledge.Repository
	access knowledge.Access
	serial int
}

func lifecycleUUID(n int) string {
	return fmt.Sprintf("81e00000-0000-4000-8000-%012d", n)
}

func newLifecycleFixture(t *testing.T) *lifecycleFixture {
	t.Helper()
	root := t.TempDir()
	lifecycleWrite(t, filepath.Join(root, lifecycleSource), []byte("Setup\r\nSupporting statement.\r\n"))
	return &lifecycleFixture{
		root: root,
		repo: knowledge.New(root),
		access: knowledge.Access{
			Project: "fixture-project",
			Check:   func() error { return nil },
			AuthorizeSource: func(knowledge.Source) error {
				return nil
			},
			ReadSource: func(source knowledge.Source) ([]byte, error) {
				return os.ReadFile(filepath.Join(root, filepath.FromSlash(source.Path)))
			},
		},
	}
}

func (f *lifecycleFixture) op() string {
	f.serial++
	return lifecycleUUID(100 + f.serial)
}

func (f *lifecycleFixture) path(entry knowledge.Entry) string {
	if filepath.IsAbs(entry.Path) {
		return entry.Path
	}
	return filepath.Join(f.root, filepath.FromSlash(entry.Path))
}

func (f *lifecycleFixture) history(id, revision string) string {
	return filepath.Join(f.root, "knowledge", "history", id, revision+".yaml")
}

func (f *lifecycleFixture) atom(t *testing.T, id, body string) []byte {
	t.Helper()
	return fmt.Appendf(nil, `---
schema_version: 1
id: %s
kind: claim
title: Fixture claim
aliases: [shared synonym]
claim_origin: source_statement
created_at: "2026-01-01T00:00:00Z"
updated_at: "2026-01-01T00:00:00Z"
provenance:
  origin: model
  model: fixture-model
sources:
  - representation: markdown
    path: %s
    sha256: "%x"
    locator:
      start_line: 2
      end_line: 2
conditions:
  nested: [true, "0.25", null]
---
%s`, id, lifecycleSource, sha256.Sum256(lifecycleReadFile(t, filepath.Join(f.root, lifecycleSource))), body)
}

func lifecycleRelation(id string, source, target knowledge.Entry) []byte {
	return fmt.Appendf(nil, `schema_version: 1
id: %s
type: supports
created_at: "2026-01-01T00:00:00Z"
updated_at: "2026-01-01T00:00:00Z"
provenance: {origin: manual}
source:
  id: %s
  payload_sha256: "%s"
target:
  id: %s
  payload_sha256: "%s"
`, id, source.Record.ID(), source.PayloadSHA256, target.Record.ID(), target.PayloadSHA256)
}

func (f *lifecycleFixture) draft(t *testing.T, raw []byte, atom bool) knowledge.Entry {
	t.Helper()
	entry, err := f.repo.SaveDraft(f.access, f.op(), "", raw, atom)
	if err != nil || entry.Status != "draft" {
		t.Fatalf("save draft: status=%q, err=%v", entry.Status, err)
	}
	return entry
}

func (f *lifecycleFixture) preview(t *testing.T, entry knowledge.Entry, op string) knowledge.Proposal {
	t.Helper()
	p, err := f.repo.Preview(f.access, op, entry.Record.ID(), entry.ByteSHA256)
	if err != nil {
		t.Fatal(err)
	}
	if p.OperationID != op || p.RevisionID == "" || p.PayloadSHA256 == "" {
		t.Fatalf("preview identity: operation=%q revision=%q digest=%q", p.OperationID, p.RevisionID, p.PayloadSHA256)
	}
	return p
}

func (f *lifecycleFixture) accept(t *testing.T, entry knowledge.Entry, p knowledge.Proposal) knowledge.Entry {
	t.Helper()
	accepted, err := f.repo.Accept(f.access, p.OperationID, entry.Record.ID(), entry.ByteSHA256, p.PayloadSHA256, lifecycleReader)
	if err != nil || accepted.Status != "accepted" {
		t.Fatalf("accept: status=%q, err=%v", accepted.Status, err)
	}
	if accepted.Record.ID() != entry.Record.ID() || accepted.Record.Fields["revision_id"] != p.RevisionID ||
		accepted.PayloadSHA256 != p.PayloadSHA256 {
		t.Fatalf("accept did not publish the previewed record and digest: %+v", accepted.Record.Fields)
	}
	if accepted.ByteSHA256 != fmt.Sprintf("%x", sha256.Sum256([]byte(accepted.Raw))) {
		t.Fatal("save returned a token that differs from the exact primary bytes")
	}
	return accepted
}

func (f *lifecycleFixture) acceptDraft(t *testing.T, entry knowledge.Entry) knowledge.Entry {
	t.Helper()
	return f.accept(t, entry, f.preview(t, entry, f.op()))
}

func (f *lifecycleFixture) read(t *testing.T, id string) knowledge.Entry {
	t.Helper()
	entry, err := f.repo.Read(f.access, id)
	if err != nil {
		t.Fatal(err)
	}
	return entry
}

func lifecycleReadFile(t *testing.T, path string) []byte {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func lifecycleWrite(t *testing.T, path string, raw []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
}

func lifecycleProjection(t *testing.T, repo *knowledge.Repository, access knowledge.Access, want ...string) []knowledge.Entry {
	t.Helper()
	got, err := repo.Projection(access)
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, entry := range got {
		ids = append(ids, entry.Record.ID())
	}
	slices.Sort(ids)
	slices.Sort(want)
	if !slices.Equal(ids, want) {
		t.Fatalf("projected IDs = %v, want %v", ids, want)
	}
	return got
}

func lifecycleCheckHistory(t *testing.T, path string, accepted knowledge.Entry, parent string) []byte {
	t.Helper()
	raw := lifecycleReadFile(t, path)
	var history struct {
		RecordID      string `yaml:"record_id"`
		RevisionID    string `yaml:"revision_id"`
		ParentID      string `yaml:"parent_revision_id"`
		Primary       string `yaml:"primary_base64"`
		PrimaryDigest string `yaml:"primary_sha256"`
		PayloadDigest string `yaml:"payload_sha256"`
	}
	if err := yaml.Unmarshal(raw, &history); err != nil {
		t.Fatal(err)
	}
	primary, err := base64.StdEncoding.DecodeString(history.Primary)
	if err != nil || string(primary) != accepted.Raw || history.RecordID != accepted.Record.ID() ||
		history.RevisionID != accepted.Record.Fields["revision_id"] || history.ParentID != parent ||
		history.PrimaryDigest != accepted.ByteSHA256 || history.PayloadDigest != accepted.PayloadSHA256 {
		t.Fatal("accepted history does not match the published primary, identity, digests, and ancestry")
	}
	return raw
}

func TestRepositoryReviewKeepsAcceptedHistoryAcrossEdits(t *testing.T) {
	f := newLifecycleFixture(t)
	id := lifecycleUUID(1)
	draft := f.draft(t, f.atom(t, id, lifecycleBody), true)
	lifecycleProjection(t, f.repo, f.access)
	proposal := f.preview(t, draft, f.op())
	if proposal.Record.Fields["parent_revision_id"] != nil {
		t.Fatal("first review has a parent")
	}
	accepted := f.accept(t, draft, proposal)
	historyPath := f.history(id, proposal.RevisionID)
	firstHistory := lifecycleCheckHistory(t, historyPath, accepted, "")
	if accepted.Record.Body != lifecycleBody ||
		!reflect.DeepEqual(accepted.Record.Fields["conditions"], draft.Record.Fields["conditions"]) {
		t.Fatal("acceptance changed the exact body or lost unknown nested fields")
	}
	lifecycleProjection(t, f.repo, f.access, id)

	edited := f.atom(t, id, lifecycleBody+"A narrower condition applies.\n")
	loaded, err := f.repo.SaveDraft(f.access, f.op(), accepted.ByteSHA256, edited, true)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Status != "needs_re_review" || loaded.ByteSHA256 == accepted.ByteSHA256 {
		t.Fatalf("edited claim: status=%q digest=%q", loaded.Status, loaded.ByteSHA256)
	}
	lifecycleProjection(t, f.repo, f.access)
	newProposal := f.preview(t, loaded, f.op())
	if newProposal.RevisionID == proposal.RevisionID || newProposal.Record.Fields["parent_revision_id"] != proposal.RevisionID {
		t.Fatalf("re-review has wrong parent or reused a revision: %+v", newProposal.Record.Fields)
	}
	revised := f.accept(t, loaded, newProposal)
	if revised.Record.Body != loaded.Record.Body || revised.PayloadSHA256 == accepted.PayloadSHA256 {
		t.Fatal("re-review changed the previewed edited statement or reused its old digest")
	}
	lifecycleCheckHistory(t, f.history(id, newProposal.RevisionID), revised, proposal.RevisionID)
	if !bytes.Equal(firstHistory, lifecycleReadFile(t, historyPath)) {
		t.Fatal("re-review changed the first immutable acceptance")
	}
	f.repo = knowledge.New(f.root)
	lifecycleProjection(t, f.repo, f.access, id)
}

func TestRepositoryRefusesForgedPrimaryAndHistory(t *testing.T) {
	for _, alteration := range []string{"envelope", "payload with recomputed hash", "missing history", "mismatched history pointer"} {
		t.Run(alteration, func(t *testing.T) {
			f := newLifecycleFixture(t)
			id := lifecycleUUID(1)
			accepted := f.acceptDraft(t, f.draft(t, f.atom(t, id, lifecycleBody), true))
			path := f.path(accepted)
			revision := accepted.Record.Fields["revision_id"].(string)
			historyPath := f.history(id, revision)
			switch alteration {
			case "envelope":
				forged := strings.Replace(accepted.Raw, lifecycleReader, "Forged reviewer", 1)
				lifecycleWrite(t, path, []byte(forged))
			case "payload with recomputed hash":
				record := accepted.Record
				record.Body += "The conditions were replaced.\n"
				forgedHash, err := record.PayloadDigest()
				if err != nil {
					t.Fatal(err)
				}
				forged := strings.Replace(accepted.Raw, accepted.PayloadSHA256, forgedHash, 1)
				lifecycleWrite(t, path, []byte(forged+"The conditions were replaced.\n"))
			case "missing history":
				if err := os.Remove(historyPath); err != nil {
					t.Fatal(err)
				}
			case "mismatched history pointer":
				another := f.acceptDraft(t, f.draft(t, f.atom(t, lifecycleUUID(2), lifecycleBody), true))
				anotherRevision := another.Record.Fields["revision_id"].(string)
				lifecycleWrite(t, historyPath, lifecycleReadFile(t, f.history(another.Record.ID(), anotherRevision)))
			}
			f.repo = knowledge.New(f.root)
			entry, err := f.repo.Read(f.access, id)
			if err == nil && entry.Status == "accepted" {
				t.Fatal("review is accepted after its primary or history was forged")
			}
			projection, _ := f.repo.Projection(f.access)
			for _, item := range projection {
				if item.Record.ID() == id {
					t.Fatal("unverifiable review entered the graph")
				}
			}
		})
	}
}

func TestRepositoryExactByteConflictsAndAcceptRetry(t *testing.T) {
	f := newLifecycleFixture(t)
	id := lifecycleUUID(1)
	draft := f.draft(t, f.atom(t, id, lifecycleBody), true)
	collision := f.atom(t, id, "Another draft with the same UUID.\n")
	if _, err := f.repo.SaveDraft(f.access, f.op(), "", collision, true); err == nil {
		t.Fatal("create overwrote an existing UUID")
	}
	if draft.Raw != string(lifecycleReadFile(t, f.path(draft))) {
		t.Fatal("create conflict changed the primary")
	}
	proposal := f.preview(t, draft, f.op())
	if _, err := f.repo.Accept(f.access, proposal.OperationID, id, draft.ByteSHA256, strings.Repeat("0", 64), lifecycleReader); err == nil {
		t.Fatal("acceptance succeeded for a digest other than the one previewed")
	}
	accepted := f.accept(t, draft, proposal)
	historyPath := f.history(id, proposal.RevisionID)
	history := lifecycleReadFile(t, historyPath)
	f.repo = knowledge.New(f.root)
	retried := f.accept(t, draft, proposal)
	if accepted.Raw != retried.Raw || !bytes.Equal(history, lifecycleReadFile(t, historyPath)) {
		t.Fatal("retry after reopen changed the published bytes or accepted history")
	}
	if _, err := f.repo.Accept(f.access, proposal.OperationID, id, draft.ByteSHA256, proposal.PayloadSHA256, "Another reviewer"); err == nil {
		t.Fatal("retry reused the accepted operation for a different reviewer")
	}

	opening := strings.IndexByte(accepted.Raw, '\n') + 1
	formatted := []byte(accepted.Raw[:opening] + "\n" + accepted.Raw[opening:])
	lifecycleWrite(t, f.path(accepted), formatted)
	loaded := f.read(t, id)
	if loaded.Status != "accepted" || loaded.PayloadSHA256 != accepted.PayloadSHA256 || loaded.ByteSHA256 == accepted.ByteSHA256 {
		t.Fatal("formatting-only edit should invalidate the byte token and preserve the published review")
	}
	conflictOp := f.op()
	if _, err := f.repo.SaveDraft(f.access, conflictOp, accepted.ByteSHA256, collision, true); err == nil {
		t.Fatal("save ignored a formatting-only change to the exact bytes")
	}
	if !bytes.Equal(formatted, lifecycleReadFile(t, f.path(accepted))) {
		t.Fatal("stale write changed the externally formatted file")
	}
	recoveries, err := f.repo.Recoveries(f.access)
	if err != nil {
		t.Fatal(err)
	}
	for _, recovery := range recoveries {
		if recovery.OpID != conflictOp {
			continue
		}
		if !bytes.Equal(recovery.Observed, formatted) || !bytes.Equal(recovery.Current, formatted) ||
			!bytes.Contains(recovery.Proposed, []byte("Another draft with the same UUID.")) ||
			recovery.Status != "unresolved" {
			t.Fatal("conflict recovery lost the competing primary or the proposed draft")
		}
		return
	}
	t.Fatal("the stale write's proposal was not available for explicit recovery")
}

func TestRepositoryLookupAfterRenameAndRepeatedExtraction(t *testing.T) {
	f := newLifecycleFixture(t)
	lifecycleProjection(t, f.repo, f.access)
	for _, dirname := range []string{"knowledge", ".sci-station"} {
		if _, err := os.Stat(filepath.Join(f.root, dirname)); !os.IsNotExist(err) {
			t.Fatalf("opening an empty repository created %s, err=%v", dirname, err)
		}
	}
	firstID, secondID := lifecycleUUID(1), lifecycleUUID(2)
	first := f.draft(t, f.atom(t, firstID, lifecycleBody), true)
	second := f.draft(t, f.atom(t, secondID, lifecycleBody), true)
	candidates, err := f.repo.Lookup(f.access, "shared synonym")
	if err != nil || len(candidates) != 2 {
		t.Fatalf("ambiguous alias returned %d candidates, err=%v", len(candidates), err)
	}
	ids := []string{candidates[0].Record.ID(), candidates[1].Record.ID()}
	slices.Sort(ids)
	if !slices.Equal(ids, []string{firstID, secondID}) || first.Record.Body != second.Record.Body {
		t.Fatalf("duplicate extraction lost one of its distinct record IDs: %v", ids)
	}
	first = f.acceptDraft(t, first)
	renamed := filepath.Join(filepath.Dir(f.path(first)), "renamed-claim.md")
	if err := os.Rename(f.path(first), renamed); err != nil {
		t.Fatal(err)
	}
	after := f.read(t, firstID)
	if after.Status != "accepted" || after.PayloadSHA256 != first.PayloadSHA256 || after.Raw != first.Raw {
		t.Fatal("renaming a primary changed its review or record identity")
	}
	lifecycleProjection(t, f.repo, f.access, firstID)
	lifecycleWrite(t, filepath.Join(filepath.Dir(renamed), "duplicate-claim.md"), []byte(first.Raw))
	if _, err := f.repo.Read(f.access, firstID); err == nil {
		t.Fatal("duplicate UUID resolved to an arbitrary primary")
	}
}

func TestRepositoryRejectAndRetryWithFreshOperation(t *testing.T) {
	f := newLifecycleFixture(t)
	id := lifecycleUUID(1)
	draft := f.draft(t, f.atom(t, id, lifecycleBody), true)
	refused := f.preview(t, draft, f.op())
	if err := f.repo.Reject(f.access, refused.OperationID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.repo.Accept(f.access, refused.OperationID, id, draft.ByteSHA256, refused.PayloadSHA256, lifecycleReader); err == nil {
		t.Fatal("a rejected review was later able to publish")
	}
	if draft.Raw != string(lifecycleReadFile(t, f.path(draft))) {
		t.Fatal("reject modified the saved draft")
	}
	if _, err := os.Stat(f.history(id, refused.RevisionID)); !os.IsNotExist(err) {
		t.Fatalf("reject produced accepted history, err=%v", err)
	}
	lifecycleProjection(t, f.repo, f.access)
	f.acceptDraft(t, f.read(t, id))
	lifecycleProjection(t, f.repo, f.access, id)
}

func TestRepositoryRechecksEvidenceAfterReviewAndProjectsChangedHealth(t *testing.T) {
	f := newLifecycleFixture(t)
	id := lifecycleUUID(1)
	sourcePath := filepath.Join(f.root, lifecycleSource)
	original := lifecycleReadFile(t, sourcePath)
	draft := f.draft(t, f.atom(t, id, lifecycleBody), true)
	proposal := f.preview(t, draft, f.op())
	changed := append(bytes.Clone(original), []byte("An external edit.\n")...)
	lifecycleWrite(t, sourcePath, changed)
	if _, err := f.repo.Accept(f.access, proposal.OperationID, id, draft.ByteSHA256, proposal.PayloadSHA256, lifecycleReader); err == nil {
		t.Fatal("accepted a claim after its evidence changed during review")
	}
	if draft.Raw != string(lifecycleReadFile(t, f.path(draft))) {
		t.Fatal("refused acceptance changed the saved draft")
	}
	lifecycleProjection(t, f.repo, f.access)
	lifecycleWrite(t, sourcePath, original)
	accepted := f.acceptDraft(t, f.read(t, id))
	historyPath := f.history(id, accepted.Record.Fields["revision_id"].(string))
	history := lifecycleReadFile(t, historyPath)
	lifecycleWrite(t, sourcePath, changed)
	projected := lifecycleProjection(t, f.repo, f.access, id)[0]
	if projected.Status != "accepted" || !slices.Equal(projected.Health, []string{"changed"}) {
		t.Fatalf("changed evidence should warn without dropping the accepted revision: status=%q health=%v", projected.Status, projected.Health)
	}
	if !bytes.Equal(changed, lifecycleReadFile(t, sourcePath)) ||
		accepted.Raw != string(lifecycleReadFile(t, f.path(accepted))) ||
		!bytes.Equal(history, lifecycleReadFile(t, historyPath)) {
		t.Fatal("projection rewrote evidence, the primary, or accepted history")
	}
}

func TestRepositoryRelationTracksReviewedEndpointsAndArchive(t *testing.T) {
	f := newLifecycleFixture(t)
	leftID, rightID, relationID := lifecycleUUID(1), lifecycleUUID(2), lifecycleUUID(3)
	left := f.acceptDraft(t, f.draft(t, f.atom(t, leftID, lifecycleBody), true))
	right := f.acceptDraft(t, f.draft(t, f.atom(t, rightID, "A distinct target claim.\n"), true))
	relation := f.acceptDraft(t, f.draft(t, lifecycleRelation(relationID, left, right), false))
	lifecycleProjection(t, f.repo, f.access, leftID, rightID, relationID)
	if relation.Raw != string(lifecycleReadFile(t, f.path(relation))) {
		t.Fatal("projection rewrote the relation's primary bytes")
	}
	archived, err := f.repo.Archive(f.access, f.op(), leftID, left.ByteSHA256, true)
	if err != nil || archived.Status != "archived" || archived.Record.ID() != leftID {
		t.Fatalf("archive endpoint: status=%q, err=%v", archived.Status, err)
	}
	lifecycleProjection(t, f.repo, f.access, rightID)
	if err := os.Rename(f.path(archived), filepath.Join(filepath.Dir(f.path(archived)), "archived-claim.md")); err != nil {
		t.Fatal(err)
	}
	left, err = f.repo.Archive(f.access, f.op(), leftID, archived.ByteSHA256, false)
	if err != nil || left.Status != "accepted" || left.Record.ID() != leftID {
		t.Fatalf("restore endpoint by UUID: status=%q, err=%v", left.Status, err)
	}
	lifecycleProjection(t, f.repo, f.access, leftID, rightID, relationID)
	pending := f.draft(t, lifecycleRelation(lifecycleUUID(4), left, right), false)
	proposal := f.preview(t, pending, f.op())
	lifecycleWrite(t, f.path(left), []byte(left.Raw+"A new restriction applies.\n"))
	edited := f.read(t, leftID)
	if edited.Status != "needs_re_review" {
		t.Fatalf("external endpoint edit has status %q", edited.Status)
	}
	lifecycleProjection(t, f.repo, f.access, rightID)
	f.acceptDraft(t, edited)
	if _, err = f.repo.Accept(f.access, proposal.OperationID, pending.Record.ID(), pending.ByteSHA256, proposal.PayloadSHA256, lifecycleReader); err == nil {
		t.Fatal("accepted a relation after an endpoint published a different reviewed payload")
	}
	if current := f.read(t, relationID); current.Status != "needs_re_review" {
		t.Fatalf("relation to previous endpoint digest is %q", current.Status)
	}
	lifecycleProjection(t, f.repo, f.access, leftID, rightID)
}

func TestRepositoryUsesCurrentWorkspaceAndSourceScope(t *testing.T) {
	f := newLifecycleFixture(t)
	id := lifecycleUUID(1)
	draft := f.draft(t, f.atom(t, id, lifecycleBody), true)
	proposal := f.preview(t, draft, f.op())
	revoked := f.access
	revoked.Check = func() error { return context.Canceled }
	if _, err := f.repo.Accept(revoked, proposal.OperationID, id, draft.ByteSHA256, proposal.PayloadSHA256, lifecycleReader); err == nil {
		t.Fatal("workspace cancellation allowed an acceptance to publish")
	}
	if draft.Raw != string(lifecycleReadFile(t, f.path(draft))) {
		t.Fatal("workspace cancellation changed the primary")
	}
	if _, err := f.repo.Accept(f.access, proposal.OperationID, id, draft.ByteSHA256, proposal.PayloadSHA256, lifecycleReader); err == nil {
		t.Fatal("restored workspace access revived a canceled approval")
	}
	revoked = f.access
	revoked.AuthorizeSource = func(knowledge.Source) error { return knowledge.ErrHidden }
	revoked.ReadSource = func(knowledge.Source) ([]byte, error) {
		t.Fatal("read evidence after source authorization was revoked")
		return nil, fs.ErrPermission
	}
	proposal = f.preview(t, draft, f.op())
	if _, err := f.repo.Accept(revoked, proposal.OperationID, id, draft.ByteSHA256, proposal.PayloadSHA256, lifecycleReader); err == nil {
		t.Fatal("revoked source grant allowed an acceptance to publish")
	}
	if draft.Raw != string(lifecycleReadFile(t, f.path(draft))) {
		t.Fatal("revoked source grant changed the primary")
	}
	if _, err := f.repo.Accept(f.access, proposal.OperationID, id, draft.ByteSHA256, proposal.PayloadSHA256, lifecycleReader); err == nil {
		t.Fatal("restored source access revived a canceled approval")
	}
	left := f.acceptDraft(t, f.read(t, id))
	rightID, relationID := lifecycleUUID(2), lifecycleUUID(3)
	right := f.acceptDraft(t, f.draft(t, f.atom(t, rightID, "Another source-backed claim.\n"), true))
	f.acceptDraft(t, f.draft(t, lifecycleRelation(relationID, left, right), false))
	lifecycleProjection(t, f.repo, f.access, id, rightID, relationID)

	otherProject := f.access
	otherProject.Project = "another-fixture-project"
	lifecycleProjection(t, f.repo, otherProject, id, rightID, relationID)
	for _, scope := range []string{f.access.Project, otherProject.Project} {
		revoked.Project = scope
		entries, _ := f.repo.List(revoked)
		matches, _ := f.repo.Lookup(revoked, "shared synonym")
		projection, _ := f.repo.Projection(revoked)
		if len(entries) != 0 || len(matches) != 0 || len(projection) != 0 {
			t.Fatalf("revoked scope %q exposed identifying results: list=%d lookup=%d projection=%d", scope, len(entries), len(matches), len(projection))
		}
		for _, recordID := range []string{id, rightID, relationID} {
			hidden, err := f.repo.Read(revoked, recordID)
			if err == nil || len(hidden.Raw) != 0 || hidden.Record.ID() != "" || hidden.Record.Body != "" {
				t.Fatalf("revoked scope %q disclosed a primary through direct lookup", scope)
			}
		}
	}
}

func TestRepositoryRejectsPartialProjectionAndRecoversAfterRepair(t *testing.T) {
	f := newLifecycleFixture(t)
	id := lifecycleUUID(1)
	accepted := f.acceptDraft(t, f.draft(t, f.atom(t, id, lifecycleBody), true))
	lifecycleProjection(t, f.repo, f.access, id)
	corruptPath := filepath.Join(filepath.Dir(f.path(accepted)), "z-corrupt-claim.md")
	corrupt := []byte("---\nschema_version: 99\n---\n")
	lifecycleWrite(t, corruptPath, corrupt)
	if entries, err := f.repo.Projection(f.access); err == nil || len(entries) != 0 {
		t.Fatalf("partial scan returned %d entries and error %v", len(entries), err)
	}
	if !bytes.Equal(lifecycleReadFile(t, corruptPath), corrupt) {
		t.Fatal("failed scan modified a corrupt primary")
	}
	if err := os.Remove(corruptPath); err != nil {
		t.Fatal(err)
	}
	lifecycleProjection(t, f.repo, f.access, id)
}

func TestRepositorySerializesConcurrentDraftWrites(t *testing.T) {
	f := newLifecycleFixture(t)
	id := lifecycleUUID(1)
	draft := f.draft(t, f.atom(t, id, lifecycleBody), true)
	type result struct {
		body string
		err  error
	}
	start := make(chan struct{})
	results := make(chan result, 2)
	for _, body := range []string{"First replacement.\n", "Second replacement.\n"} {
		raw, operation := f.atom(t, id, body), f.op()
		go func() {
			<-start
			_, err := f.repo.SaveDraft(f.access, operation, draft.ByteSHA256, raw, true)
			results <- result{body, err}
		}()
	}
	close(start)
	var published []string
	for range 2 {
		got := <-results
		if got.err == nil {
			published = append(published, got.body)
		}
	}
	if len(published) != 1 {
		t.Fatalf("concurrent drafts with the same token published %d writes", len(published))
	}
	entry := f.read(t, id)
	if entry.Status != "draft" || entry.Record.Body != published[0] {
		t.Fatal("stored primary does not match the single successful write")
	}
}

func TestRepositoryRecoveryFollowsRenamedResearchRoot(t *testing.T) {
	f := newLifecycleFixture(t)
	draft := f.draft(t, f.atom(t, lifecycleUUID(13), lifecycleBody), true)
	original := f.root
	f.root = filepath.Join(t.TempDir(), "renamed-research-root")
	if err := os.Rename(original, f.root); err != nil {
		t.Fatal(err)
	}
	f.access.ReadSource = func(src knowledge.Source) ([]byte, error) {
		return os.ReadFile(filepath.Join(f.root, filepath.FromSlash(src.Path)))
	}
	if _, err := f.repo.Read(f.access, draft.Record.ID()); err == nil {
		t.Fatal("old repository accessed relocated root")
	}
	f.repo = knowledge.New(f.root)
	items, err := f.repo.Recoveries(f.access)
	if err != nil || len(items) != 1 || items[0].RecordID != draft.Record.ID() {
		t.Fatalf("relocated receipt: %+v, %v", items, err)
	}
}
