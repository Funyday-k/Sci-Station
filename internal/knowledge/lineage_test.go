package knowledge

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func acceptLineageFixture(t *testing.T, r *Repository, a Access, id string, draft Entry) (Entry, Proposal) {
	t.Helper()
	proposal, err := r.Preview(a, NewUUID(), id, draft.ByteSHA256)
	if err != nil {
		t.Fatal(err)
	}
	entry, err := r.Accept(a, proposal.OperationID, id, draft.ByteSHA256, proposal.PayloadSHA256, "Researcher")
	if err != nil {
		t.Fatal(err)
	}
	return entry, proposal
}

func cleanupLineageReceipt(t *testing.T, r *Repository, a Access, op string) {
	t.Helper()
	operations, err := r.Recoveries(a)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range operations {
		if item.OpID == op {
			if err := r.Cleanup(a, op, item.PreviewToken); err != nil {
				t.Fatal(err)
			}
			return
		}
	}
	t.Fatalf("missing receipt for %s", op)
}

func TestReviewLineageRecoversStrippedEnvelopeAfterReceiptCleanup(t *testing.T) {
	root := t.TempDir()
	a := archiveFixtureAccess()
	r := New(root)
	id := NewUUID()
	draft, err := r.SaveDraft(a, NewUUID(), "", archiveFixtureAtom(id), true)
	if err != nil {
		t.Fatal(err)
	}
	accepted, first := acceptLineageFixture(t, r, a, id, draft)
	cleanupLineageReceipt(t, r, a, first.OperationID)
	edited := []byte(strings.Replace(draft.Raw, "Original text", "Edited text", 1))
	primary := archiveFixtureWrite(t, root, accepted.Path, edited)
	expected := ByteDigest(edited)
	r = New(root)
	if _, err := r.Preview(a, NewUUID(), id, expected); !errors.Is(err, ErrReviewLineage) {
		t.Fatalf("ordinary preview should require explicit recovery: %v", err)
	}
	if _, err := r.SaveDraft(a, NewUUID(), expected, edited, true); !errors.Is(err, ErrReviewLineage) {
		t.Fatalf("ordinary draft write should require explicit recovery: %v", err)
	}
	if projected, err := r.Projection(a); err != nil || len(projected) != 0 {
		t.Fatalf("stripped primary entered projection: %#v, %v", projected, err)
	}
	checkArchiveBytes(t, primary, edited)
	choices, err := r.ReviewParents(a, id)
	if err != nil || len(choices) != 1 || revisionOf(choices[0].Record) != first.RevisionID {
		t.Fatalf("authorized parent candidates: %#v, %v", choices, err)
	}
	next, err := r.PreviewWithParent(a, NewUUID(), id, expected, first.RevisionID)
	if err != nil || parentOf(next.Record) != first.RevisionID || !strings.Contains(next.Record.Body, "Edited text") {
		t.Fatalf("review with recovered parent: %#v, %v", next, err)
	}
	revised, err := r.Accept(a, next.OperationID, id, expected, next.PayloadSHA256, "Researcher")
	if err != nil || revised.Status != "accepted" || parentOf(revised.Record) != first.RevisionID {
		t.Fatalf("accept recovered review: %#v, %v", revised, err)
	}
	history, err := r.History(a, id, first.RevisionID)
	if err != nil || history.Raw != accepted.Raw {
		t.Fatalf("the earlier acceptance changed: %v", err)
	}
}

func TestReviewLineageRecoversMissingPrimaryWithoutClobbering(t *testing.T) {
	root := t.TempDir()
	a := archiveFixtureAccess()
	r := New(root)
	id := NewUUID()
	draft, err := r.SaveDraft(a, NewUUID(), "", archiveFixtureAtom(id), true)
	if err != nil {
		t.Fatal(err)
	}
	accepted, first := acceptLineageFixture(t, r, a, id, draft)
	cleanupLineageReceipt(t, r, a, first.OperationID)
	primary := filepath.Join(root, filepath.FromSlash(accepted.Path))
	if err := os.Remove(primary); err != nil {
		t.Fatal(err)
	}
	if _, err := r.SaveDraft(a, NewUUID(), "", []byte(draft.Raw), true); !errors.Is(err, ErrReviewLineage) {
		t.Fatalf("a replacement requires explicit recovery: %v", err)
	}
	choices, err := r.ReviewParents(a, id)
	if err != nil || len(choices) != 1 || choices[0].Record.ID() != id {
		t.Fatalf("missing primary should surface authorized choices: %#v, %v", choices, err)
	}
	revoked := a
	revoked.AuthorizeSource = func(Source) error { return ErrHidden }
	if choices, err := r.ReviewParents(revoked, id); err != nil || len(choices) != 0 {
		t.Fatalf("historical candidate escaped its source grant: %#v, %v", choices, err)
	}

	next, err := r.PreviewWithParent(a, NewUUID(), id, "", first.RevisionID)
	if err != nil || parentOf(next.Record) != first.RevisionID {
		t.Fatalf("review missing primary: %#v, %v", next, err)
	}
	competition := archiveFixtureAtom(NewUUID())
	archiveFixtureWrite(t, root, accepted.Path, competition)
	if _, err := r.Accept(a, next.OperationID, id, "", next.PayloadSHA256, "Researcher"); !errors.Is(err, ErrConflict) {
		t.Fatalf("restore clobbered a concurrent creation: %v", err)
	}
	checkArchiveBytes(t, primary, competition)
	if err := os.Remove(primary); err != nil {
		t.Fatal(err)
	}

	next, err = r.PreviewWithParent(a, NewUUID(), id, "", first.RevisionID)
	if err != nil {
		t.Fatal(err)
	}
	revised, err := r.Accept(a, next.OperationID, id, "", next.PayloadSHA256, "Researcher")
	if err != nil || revised.Status != "accepted" || revised.Path != accepted.Path || parentOf(revised.Record) != first.RevisionID {
		t.Fatalf("publish replacement with explicit parent: %#v, %v", revised, err)
	}
}

func TestReviewLineageKeepsInterruptedFirstReviewUnpublished(t *testing.T) {
	root := t.TempDir()
	a := archiveFixtureAccess()
	r := New(root)
	id := NewUUID()
	draft, err := r.SaveDraft(a, NewUUID(), "", archiveFixtureAtom(id), true)
	if err != nil {
		t.Fatal(err)
	}
	staged, err := r.Preview(a, NewUUID(), id, draft.ByteSHA256)
	if err != nil {
		t.Fatal(err)
	}
	proposal := staged.Record
	proposal.Fields["review"] = map[string]any{
		"reviewer": "Researcher", "action": "accept", "at": "2026-01-02T03:04:05Z", "payload_sha256": staged.PayloadSHA256,
	}
	raw, err := proposal.Encode()
	if err != nil {
		t.Fatal(err)
	}
	f, err := r.scoped(a)
	if err != nil {
		t.Fatal(err)
	}
	interrupted := errors.New("failed before primary replacement")
	err = f.publish(staged.OperationID, a.Project, draft.Path, draft.ByteSHA256, raw, true, func() error {
		if _, err := f.read(historyPath(id, staged.RevisionID)); err == nil {
			return interrupted
		}
		return nil
	}, nil)
	if !errors.Is(err, interrupted) {
		t.Fatalf("simulate interrupted first acceptance: %v", err)
	}
	r = New(root)
	if projected, err := r.Projection(a); err != nil || len(projected) != 0 {
		t.Fatalf("staged review entered projection: %#v, %v", projected, err)
	}
	loaded, err := r.Read(a, id)
	if err != nil || loaded.ByteSHA256 != draft.ByteSHA256 || envelopeOf(loaded.Record) != nil {
		t.Fatalf("staged review changed draft: %#v, %v", loaded, err)
	}
	if _, err := r.Preview(a, NewUUID(), id, draft.ByteSHA256); !errors.Is(err, ErrReviewLineage) {
		t.Fatalf("unresolved history silently selected or discarded: %v", err)
	}
	next, err := r.PreviewWithParent(a, NewUUID(), id, draft.ByteSHA256, staged.RevisionID)
	if err != nil || parentOf(next.Record) != staged.RevisionID || next.RevisionID == staged.RevisionID {
		t.Fatalf("explicit recovery preview: %#v, %v", next, err)
	}
	published, err := r.Accept(a, next.OperationID, id, draft.ByteSHA256, next.PayloadSHA256, "Researcher")
	if err != nil || revisionOf(published.Record) != next.RevisionID || parentOf(published.Record) != staged.RevisionID {
		t.Fatalf("explicit recovery did not publish the newly reviewed revision: %#v, %v", published, err)
	}
}
