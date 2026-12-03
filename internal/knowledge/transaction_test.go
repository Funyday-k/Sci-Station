package knowledge

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"go.yaml.in/yaml/v3"
)

const txnTarget = "knowledge/atoms/selected-statement.md"

func txnUUID(n int) string { return fmt.Sprintf("43142a1b-cb7b-4b62-bba2-%012x", n) }

func txnFiles(t *testing.T) files {
	t.Helper()
	f, err := newFiles(t.TempDir(), func() error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func txnRecord(t *testing.T, rev, parent, body string) (Record, []byte) {
	t.Helper()
	const stamp = "2026-12-03T00:00:01Z"
	r := Record{Fields: map[string]any{
		"schema_version": int64(1), "id": txnUUID(1), "kind": "claim", "title": "Selected statement",
		"created_at": stamp, "updated_at": stamp, "claim_origin": "source_statement",
		"provenance": map[string]any{"origin": "manual"},
		"sources": []any{map[string]any{"representation": "markdown", "path": "Papers/selected.md",
			"sha256": strings.Repeat("b", 64), "locator": map[string]any{"start_line": int64(1), "end_line": int64(1)}}},
	}, Body: body}
	if parent != "" {
		r.Fields["parent_revision_id"] = parent
	}
	if rev != "" {
		r.Fields["revision_id"] = rev
		digest, err := r.PayloadDigest()
		if err != nil {
			t.Fatal(err)
		}
		r.Fields["review"] = map[string]any{"reviewer": "scientist", "action": "accept", "at": stamp,
			"payload_sha256": digest, "extension": []any{int64(32), "仪器"}}
	}
	data, err := r.Encode()
	if err != nil {
		t.Fatal(err)
	}
	return r, data
}

func txnAssertDisk(t *testing.T, f files, rel string, expected []byte) {
	t.Helper()
	data, err := f.read(rel)
	if expected == nil && errors.Is(err, fs.ErrNotExist) {
		return
	}
	if err != nil || !bytes.Equal(data, expected) {
		t.Fatalf("unexpected content at %s: %q, %v", rel, data, err)
	}
}

func txnOneRecovery(t *testing.T, f files, op string) Recovery {
	t.Helper()
	all, err := f.recoveries("project", nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range all {
		if item.OpID == op {
			return item
		}
	}
	t.Fatalf("missing operation %s", op)
	return Recovery{}
}

func TestTransactionSurvivesFailedPublicationAndExplicitCleanup(t *testing.T) {
	f := txnFiles(t)
	draftID, op, rev := txnUUID(10), txnUUID(11), txnUUID(20)
	_, old := txnRecord(t, "", "", "Conditions for draft.\r\n")
	if err := f.publish(draftID, "project", txnTarget, "", old, false, nil, nil); err != nil {
		t.Fatal(err)
	}
	accepted, next := txnRecord(t, rev, "", "Reviewed conditions.\r\n")
	before := ByteDigest(old)
	interrupted := errors.New("stop before primary publication")
	validate := func() error {
		_, err := f.read(historyPath(accepted.ID(), rev))
		switch {
		case errors.Is(err, fs.ErrNotExist):
			return nil
		case err == nil:
			return interrupted
		default:
			return err
		}
	}
	if err := f.publish(op, "project", txnTarget, before, next, true, validate, nil); !errors.Is(err, interrupted) {
		t.Fatalf("publication = %v", err)
	}
	txnAssertDisk(t, f, txnTarget, old)
	_, saved, err := f.historyRecord(accepted.ID(), rev)
	if err != nil || !bytes.Equal(saved, next) {
		t.Fatalf("prepared history: %v", err)
	}
	item := txnOneRecovery(t, f, op)
	if item.Status != "unresolved" || item.DiskBytes <= int64(len(next)+len(old)) ||
		!bytes.Equal(item.Observed, old) || !bytes.Equal(item.Current, old) || !bytes.Equal(item.Proposed, next) || item.RevisionID != rev {
		t.Fatalf("incorrect recovery preview: %#v", item)
	}
	if err := f.cleanup(op, "project", item.PreviewToken, nil); !errors.Is(err, ErrConflict) {
		t.Fatalf("unresolved cleanup: %v", err)
	}
	if err := f.publish(op, "project", txnTarget, before, next, true, nil, nil); !errors.Is(err, ErrConflict) {
		t.Fatalf("replay: %v", err)
	}
	if err := f.publish(op, "project", txnTarget, before, old, false, nil, nil); !errors.Is(err, ErrConflict) {
		t.Fatalf("reuse: %v", err)
	}
	_, external := txnRecord(t, "", "", "Edited in another tool.")
	if err := f.write(txnTarget, external, true); err != nil {
		t.Fatal(err)
	}
	if err := f.reconcile(op, "project", item.PreviewToken, nil); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale resolution preview: %v", err)
	}
	item = txnOneRecovery(t, f, op)
	if err := f.reconcile(op, "project", item.PreviewToken, nil); err != nil {
		t.Fatal(err)
	}
	txnAssertDisk(t, f, txnTarget, external)
	if err := f.cleanup(op, "project", item.PreviewToken, nil); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale cleanup: %v", err)
	}
	kept := txnOneRecovery(t, f, op)
	if kept.Status != "kept" || kept.PreviewToken == item.PreviewToken {
		t.Fatalf("keep decision not bound to new preview")
	}
	if err := f.cleanup(op, "project", kept.PreviewToken, nil); err != nil {
		t.Fatal(err)
	}
	if exists, err := f.opExists(op); exists || err != nil {
		t.Fatalf("cleaned operation: %v %v", exists, err)
	}
	_, saved, err = f.historyRecord(accepted.ID(), rev)
	if err != nil || !bytes.Equal(saved, next) {
		t.Fatalf("cleanup damaged immutable history: %v", err)
	}
}

func TestTransactionLostResponseAndVerifiedRetry(t *testing.T) {
	f := txnFiles(t)
	op, rev := txnUUID(10), txnUUID(20)
	r, next := txnRecord(t, rev, "", "Exact publication.")
	stop := errors.New("interrupted")
	err := f.publish(op, "project", txnTarget, "", next, true, func() error {
		if _, err := f.read(historyPath(r.ID(), rev)); err == nil {
			return stop
		}
		return nil
	}, nil)
	if !errors.Is(err, stop) {
		t.Fatal(err)
	}
	// Simulate a process loss after the primary rename but before sealing
	// the recovery receipt. Reopen through a new filesystem owner.
	if err := f.write(txnTarget, next, false); err != nil {
		t.Fatal(err)
	}
	reopened, err := newFiles(f.root, func() error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	before, err := os.Stat(filepath.Join(f.root, filepath.FromSlash(txnTarget)))
	if err != nil {
		t.Fatal(err)
	}
	digest, _ := r.PayloadDigest()
	for _, reviewer := range []string{"other", "scientist"} {
		ok, err := reopened.acceptedRetry(op, "project", r.ID(), "", digest, reviewer, nil)
		if reviewer == "other" {
			if ok || !errors.Is(err, ErrConflict) {
				t.Fatalf("changed reviewer: %v %v", ok, err)
			}
		} else if !ok || err != nil {
			t.Fatalf("published retry: %v %v", ok, err)
		}
	}
	after, err := os.Stat(filepath.Join(f.root, filepath.FromSlash(txnTarget)))
	if err != nil || !os.SameFile(before, after) || before.ModTime() != after.ModTime() {
		t.Fatalf("acknowledgment rewrote primary: %v", err)
	}
	if ok, err := f.retry(op, "project", txnTarget, "", next, nil); ok || !errors.Is(err, ErrConflict) {
		t.Fatalf("acceptance reused as draft: %v %v", ok, err)
	}
	if err := f.write(txnTarget, append(next, '!'), true); err != nil {
		t.Fatal(err)
	}
	if p := txnOneRecovery(t, f, op); p.Status != "published" {
		t.Fatalf("external edit lost confirmed receipt: %s", p.Status)
	}
}

func TestTransactionHistoryIntegrityAndAncestry(t *testing.T) {
	f := txnFiles(t)
	first, original := txnRecord(t, txnUUID(20), "", "First.")
	next, updated := txnRecord(t, txnUUID(21), revisionOf(first), "Second.")
	if err := f.publish(txnUUID(10), "project", txnTarget, "", original, true, nil, nil); err != nil {
		t.Fatal(err)
	}
	if err := f.publish(txnUUID(11), "project", txnTarget, ByteDigest(original), updated, true, nil, nil); err != nil {
		t.Fatal(err)
	}
	check := func(record Record, want bool, target error) {
		t.Helper()
		got, err := f.verifyHistory(record)
		if got != want || !errors.Is(err, target) {
			t.Fatalf("verify = %v, %v; want %v, %v", got, err, want, target)
		}
	}
	check(next, true, nil)
	next.Body = "Different scientific conditions."
	check(next, false, nil)
	next.Fields["parent_revision_id"] = txnUUID(999)
	check(next, false, ErrHistoryIntegrity)
	next.Fields["parent_revision_id"] = revisionOf(first)
	envelopeOf(next)["reviewer"] = "someone else"
	check(next, false, ErrHistoryIntegrity)
	delete(next.Fields, "review")
	check(next, false, ErrHistoryIntegrity)
	next, err := Parse(updated, true)
	if err != nil {
		t.Fatal(err)
	}
	base := historyPath(first.ID(), revisionOf(first))
	serialized, err := f.read(base)
	if err != nil {
		t.Fatal(err)
	}
	name := filepath.Join(f.root, filepath.FromSlash(base))
	for _, field := range []string{"record_id", "revision_id", "parent", "primary", "primary_digest", "payload_digest", "review", "kind", "version", "extra_document"} {
		t.Run(field, func(t *testing.T) {
			var h historyEntry
			if err := yaml.Unmarshal(serialized, &h); err != nil {
				t.Fatal(err)
			}
			switch field {
			case "record_id":
				h.RecordID = txnUUID(101)
			case "revision_id":
				h.RevisionID = txnUUID(101)
			case "parent":
				h.ParentID = revisionOf(next)
			case "primary":
				h.PrimaryBase64 = "broken!"
			case "primary_digest":
				h.PrimaryDigest = ByteDigest(nil)
			case "payload_digest":
				h.ReviewedDigest = ByteDigest(nil)
			case "kind":
				h.Kind = "relation"
			case "version":
				h.Version = 2
			case "review":
				h.Review["action"] = "reject"
			}
			raw, err := yaml.Marshal(h)
			if err != nil {
				t.Fatal(err)
			}
			if field == "extra_document" {
				raw = append(raw, []byte("---\n{}\n")...)
			}
			if err := os.WriteFile(name, raw, 0600); err != nil {
				t.Fatal(err)
			}
			check(next, false, ErrHistoryIntegrity)
		})
	}
	if err := os.Remove(name); err != nil {
		t.Fatal(err)
	}
	check(next, false, ErrHistoryIntegrity)
}

func TestTransactionExternalRacesPreserveConflictBytes(t *testing.T) {
	for _, when := range []string{"before token", "after rename"} {
		t.Run(when, func(t *testing.T) {
			f := txnFiles(t)
			_, old := txnRecord(t, "", "", "Original.")
			_, external := txnRecord(t, "", "", "External writer.")
			_, next := txnRecord(t, "", "", "Prepared proposal.")
			if err := f.write(txnTarget, old, false); err != nil {
				t.Fatal(err)
			}
			target := filepath.Join(f.root, filepath.FromSlash(txnTarget))
			var injected bool
			var validate func() error
			if when == "before token" {
				validate = func() error {
					injected = true
					return os.WriteFile(target, external, 0600)
				}
			} else {
				f.check = func() error {
					if !injected {
						raw, err := os.ReadFile(target)
						if err != nil {
							return err
						}
						if bytes.Equal(raw, next) {
							injected = true
							return os.WriteFile(target, external, 0600)
						}
					}
					return nil
				}
			}
			op := txnUUID(10)
			if err := f.publish(op, "project", txnTarget, ByteDigest(old), next, false, validate, nil); !errors.Is(err, ErrConflict) {
				t.Fatalf("racing write: %v", err)
			}
			p := txnOneRecovery(t, f, op)
			if !injected || p.Status != "unresolved" || !bytes.Equal(p.Observed, old) ||
				!bytes.Equal(p.Current, external) || !bytes.Equal(p.Proposed, next) {
				t.Fatalf("lost external data or proposal: %v, %#v", injected, p)
			}
			if err := f.publish(op, "project", txnTarget, ByteDigest(old), next, false, nil, nil); !errors.Is(err, ErrConflict) {
				t.Fatalf("uncertain proposal silently replayed: %v", err)
			}
			txnAssertDisk(t, f, txnTarget, external)
		})
	}
}

func TestTransactionRejectsClobberAndMissingStageOrGrant(t *testing.T) {
	f := txnFiles(t)
	_, current := txnRecord(t, "", "", "Already exists.")
	_, proposed := txnRecord(t, "", "", "Another claim.")
	if err := f.write(txnTarget, current, false); err != nil {
		t.Fatal(err)
	}
	for _, data := range [][]byte{proposed, current} {
		op := txnUUID(len(data))
		if err := f.publish(op, "project", txnTarget, "", data, false, nil, nil); !errors.Is(err, ErrConflict) {
			t.Fatalf("create collision = %v", err)
		}
		if ok, err := f.retry(op, "project", txnTarget, "", data, nil); ok || !errors.Is(err, ErrConflict) {
			t.Fatalf("conflicting create was acknowledged: %v, %v", ok, err)
		}
		p := txnOneRecovery(t, f, op)
		if p.Status != "unresolved" || !bytes.Equal(p.Observed, current) || !bytes.Equal(p.Proposed, data) {
			t.Fatalf("missing conflict: %#v", p)
		}
	}
	txnAssertDisk(t, f, txnTarget, current)

	before := ByteDigest(current)
	op := txnUUID(101)
	if err := f.publish(op, "project", txnTarget, before, proposed, false, nil, func(data []byte, atom bool) error {
		if !atom || bytes.Equal(data, current) {
			return ErrHidden
		}
		return nil
	}); !errors.Is(err, ErrHidden) {
		t.Fatalf("revoked observed source: %v", err)
	}
	if exists, err := f.opExists(op); exists || err != nil {
		t.Fatalf("stored protected observed bytes: %v, %v", exists, err)
	}

	other := txnFiles(t)
	if err := other.write(txnTarget, current, false); err != nil {
		t.Fatal(err)
	}
	// A file blocks creation of recovery storage. The primary stays intact.
	if err := os.WriteFile(filepath.Join(other.root, ".sci-station"), []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := other.publish(op, "project", txnTarget, before, proposed, false, nil, nil); err == nil {
		t.Fatal("failed staging was ignored")
	}
	txnAssertDisk(t, other, txnTarget, current)

	rev := txnUUID(33)
	record, accepted := txnRecord(t, rev, "", "Prepared review.")
	if err := f.publish(txnUUID(34), "project", txnTarget, before, accepted, true,
		func() error { return ErrAccess }, nil); !errors.Is(err, ErrAccess) {
		t.Fatalf("revoked acceptance after staging: %v", err)
	}
	txnAssertDisk(t, f, historyPath(record.ID(), rev), nil)
	txnAssertDisk(t, f, txnTarget, current)
}

func TestRecoveryRequiresScopeOnEachCopyAndFreshDecision(t *testing.T) {
	f := txnFiles(t)
	op := txnUUID(10)
	_, old := txnRecord(t, "", "", "Previous reference set.")
	_, proposed := txnRecord(t, "", "", "New reference set.")
	if err := f.write(txnTarget, old, false); err != nil {
		t.Fatal(err)
	}
	if err := f.publish(op, "project", txnTarget, ByteDigest(old), proposed, false, nil, nil); err != nil {
		t.Fatal(err)
	}
	if found, err := f.recoveries("other project", nil); err != nil || len(found) != 0 {
		t.Fatalf("operation leaked across projects: %#v, %v", found, err)
	}
	if ok, err := f.retry(op, "other project", txnTarget, ByteDigest(old), proposed, nil); ok || !errors.Is(err, ErrHidden) {
		t.Fatalf("retry leaked across projects: %v %v", ok, err)
	}
	preview := txnOneRecovery(t, f, op)
	for _, deny := range [][]byte{old, proposed} {
		visible := func(data []byte, atom bool) error {
			if !atom || bytes.Equal(data, deny) {
				return ErrHidden
			}
			return nil
		}
		if found, err := f.recoveries("project", visible); err != nil || len(found) != 0 {
			t.Fatalf("protected copy disclosed: %#v %v", found, err)
		}
		if ok, err := f.retry(op, "project", txnTarget, ByteDigest(old), proposed, visible); ok || !errors.Is(err, ErrHidden) {
			t.Fatalf("retry ignored revoked reference: %v, %v", ok, err)
		}
		if err := f.cleanup(op, "project", preview.PreviewToken, visible); !errors.Is(err, ErrHidden) {
			t.Fatalf("cleanup ignored revoked reference: %v", err)
		}
	}
	if err := f.cleanup(op, "project", "", nil); !errors.Is(err, ErrConflict) {
		t.Fatalf("cleanup without preview: %v", err)
	}
	once := 0
	if err := f.cleanup(op, "project", preview.PreviewToken, func(data []byte, _ bool) error {
		if bytes.Equal(data, old) {
			once++
			if once > 1 {
				return ErrAccess
			}
		}
		return nil
	}); !errors.Is(err, ErrAccess) {
		t.Fatalf("revocation during cleanup: %v", err)
	}
	txnAssertDisk(t, f, txnTarget, proposed)
	if exists, err := f.opExists(op); err != nil || !exists {
		t.Fatalf("failed cleanup removed recovery: %v %v", exists, err)
	}
	extra := filepath.Join(f.root, filepath.Dir(filepath.FromSlash(manifestPath(op))), "manual-copy")
	if err := os.WriteFile(extra, old, 0600); err != nil {
		t.Fatal(err)
	}
	if err := f.cleanup(op, "project", preview.PreviewToken, nil); !errors.Is(err, ErrConflict) {
		t.Fatalf("cleanup discarded receipt with unexpected sibling: %v", err)
	}
	if err := os.Remove(extra); err != nil {
		t.Fatal(err)
	}
	if err := f.cleanup(op, "project", preview.PreviewToken, nil); err != nil {
		t.Fatal(err)
	}
}

func TestHistoryRequiresExplicitAcceptanceAndConsistentRevision(t *testing.T) {
	f := txnFiles(t)
	r, accepted := txnRecord(t, txnUUID(31), "", "Approved wording.")
	if err := f.publish(txnUUID(10), "project", txnTarget, "", accepted, false, nil, nil); !errors.Is(err, ErrHistoryIntegrity) {
		t.Fatalf("draft published fabricated review: %v", err)
	}
	if err := f.publish(txnUUID(11), "project", txnTarget, "", accepted, true, nil, nil); err != nil {
		t.Fatal(err)
	}
	_, fork := txnRecord(t, txnUUID(32), "", "Wrong parent.")
	if err := f.publish(txnUUID(12), "project", txnTarget, ByteDigest(accepted), fork, true, nil, nil); !errors.Is(err, ErrConflict) {
		t.Fatalf("missing parent: %v", err)
	}
	_, different := txnRecord(t, revisionOf(r), "", "Different approval on same revision.")
	other, err := Parse(different, true)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.preserveHistory(other, different, nil); !errors.Is(err, ErrConflict) {
		t.Fatalf("overwrote immutable revision: %v", err)
	}
	if err := f.preserveHistory(r, accepted, nil); err != nil {
		t.Fatalf("identical immutable entry: %v", err)
	}
	envelopeOf(r)["payload_sha256"] = strings.Repeat("c", 64)
	if err := f.preserveHistory(r, accepted, nil); !errors.Is(err, ErrHistoryIntegrity) {
		t.Fatalf("invalid reviewed digest: %v", err)
	}
	txnAssertDisk(t, f, txnTarget, accepted)
	if _, _, err := f.historyRecord("../unsafe", revisionOf(r)); !errors.Is(err, ErrInvalid) {
		t.Fatalf("unsafe revision identity: %v", err)
	}
}
