package knowledge

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func archiveFixtureAccess() Access {
	return Access{
		Project:         "archive-fixture",
		Check:           func() error { return nil },
		AuthorizeSource: func(Source) error { return nil },
		ReadSource:      func(Source) ([]byte, error) { return []byte("A supporting sentence.\n"), nil },
	}
}

func archiveFixtureAtom(id string) []byte {
	return []byte(strings.ReplaceAll(fmt.Sprintf(`---
schema_version: 1
id: %s
kind: claim
title: An archive fixture
claim_origin: inference
provenance:
  origin: manual
created_at: "2026-01-02T03:04:05Z"
updated_at: "2026-01-02T03:04:05Z"
sources:
  - representation: markdown
    path: paper.md
    sha256: %s
    locator:
      start_line: 1
      end_line: 1
unknown:
  tag: leave in place
---
Original text with an exact line ending.
`, id, ByteDigest([]byte("A supporting sentence.\n"))), "\n", "\r\n"))
}

func archiveFixtureWrite(t *testing.T, root, relative string, raw []byte) string {
	t.Helper()
	name := filepath.Join(root, filepath.FromSlash(relative))
	if err := os.MkdirAll(filepath.Dir(name), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	return name
}

func checkArchiveBytes(t *testing.T, name string, want []byte) {
	t.Helper()
	data, err := os.ReadFile(name)
	if err != nil || !bytes.Equal(data, want) {
		t.Fatalf("primary %s changed: %v", name, err)
	}
}

func checkArchiveAbsent(t *testing.T, name string) {
	t.Helper()
	if _, err := os.Lstat(name); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("primary %s should be absent: %v", name, err)
	}
}

func TestArchivePreservesBytesIdentityAndOperation(t *testing.T) {
	root := t.TempDir()
	a := archiveFixtureAccess()
	id, archiveOp, restoreOp := NewUUID(), NewUUID(), NewUUID()
	raw := archiveFixtureAtom(id)
	digest := ByteDigest(raw)
	active := archiveFixtureWrite(t, root, "knowledge/atoms/renamed.md", raw)
	archived := filepath.Join(root, "knowledge", "archive", "renamed.md")

	moved, err := New(root).Archive(a, archiveOp, id, digest, true)
	if err != nil || !moved.archived() || moved.Record.ID() != id || moved.ByteSHA256 != digest {
		t.Fatalf("archive = %#v, %v", moved, err)
	}
	checkArchiveAbsent(t, active)
	checkArchiveBytes(t, archived, raw)
	retried, err := New(root).Archive(a, strings.ToUpper(archiveOp), strings.ToUpper(id), digest, true)
	if err != nil || retried.Path != moved.Path || retried.ByteSHA256 != digest {
		t.Fatalf("archive retry = %#v, %v", retried, err)
	}
	if _, err := New(root).Archive(a, archiveOp, id, digest, false); !errors.Is(err, ErrConflict) {
		t.Fatalf("reuse archive operation for restore = %v", err)
	}
	if _, err := New(root).Archive(a, archiveOp, id, ByteDigest([]byte("another revision")), true); !errors.Is(err, ErrConflict) {
		t.Fatalf("reuse archive operation with another digest = %v", err)
	}

	restored, err := New(root).Archive(a, restoreOp, id, digest, false)
	if err != nil || restored.archived() || restored.Record.ID() != id || restored.Path != "knowledge/atoms/renamed.md" {
		t.Fatalf("restore = %#v, %v", restored, err)
	}
	checkArchiveAbsent(t, archived)
	checkArchiveBytes(t, active, raw)
	retried, err = New(root).Archive(a, restoreOp, id, digest, false)
	if err != nil || retried.Path != restored.Path || retried.ByteSHA256 != digest {
		t.Fatalf("restore retry = %#v, %v", retried, err)
	}
}

func TestRestoreRefusesDestinationDuplicateAndStaleDigest(t *testing.T) {
	root := t.TempDir()
	a := archiveFixtureAccess()
	r := New(root)
	id := NewUUID()
	raw := archiveFixtureAtom(id)
	digest := ByteDigest(raw)
	archived := archiveFixtureWrite(t, root, "knowledge/archive/claim.md", raw)
	collision := archiveFixtureAtom(NewUUID())
	active := archiveFixtureWrite(t, root, "knowledge/atoms/claim.md", collision)

	if _, err := r.Archive(a, NewUUID(), id, digest, false); !errors.Is(err, ErrConflict) {
		t.Fatalf("overlapping destination = %v", err)
	}
	checkArchiveBytes(t, active, collision)
	checkArchiveBytes(t, archived, raw)
	if err := os.Remove(active); err != nil {
		t.Fatal(err)
	}
	duplicate := archiveFixtureWrite(t, root, "knowledge/atoms/separate.md", raw)
	if _, err := r.Archive(a, NewUUID(), id, digest, false); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate UUID = %v", err)
	}
	checkArchiveBytes(t, duplicate, raw)
	checkArchiveBytes(t, archived, raw)
	if err := os.Remove(duplicate); err != nil {
		t.Fatal(err)
	}

	edited := bytes.Replace(raw, []byte("title: An"), []byte("title:  An"), 1)
	archiveFixtureWrite(t, root, "knowledge/archive/claim.md", edited)
	if _, err := r.Archive(a, NewUUID(), id, digest, false); !errors.Is(err, ErrConflict) {
		t.Fatalf("formatting-only external edit = %v", err)
	}
	checkArchiveBytes(t, archived, edited)
	checkArchiveAbsent(t, active)
}

func TestArchiveReconcilesStagedMoveOnlyWhenPublished(t *testing.T) {
	root := t.TempDir()
	a := archiveFixtureAccess()
	r := New(root)
	id, op := NewUUID(), NewUUID()
	raw := archiveFixtureAtom(id)
	digest := ByteDigest(raw)
	const source = "knowledge/atoms/original.md"
	const target = "knowledge/archive/original.md"
	active := archiveFixtureWrite(t, root, source, raw)
	archived := filepath.Join(root, filepath.FromSlash(target))
	f, err := r.scoped(a)
	if err != nil {
		t.Fatal(err)
	}
	interrupted := errors.New("interrupted before rename")
	err = f.publishMove(op, a.Project, "archive", source, target, digest, raw, func() error { return interrupted }, nil)
	if !errors.Is(err, interrupted) {
		t.Fatalf("simulate interrupted move: %v", err)
	}
	if _, err := New(root).Archive(a, op, id, digest, true); !errors.Is(err, ErrConflict) {
		t.Fatalf("staged operation should require reconciliation: %v", err)
	}
	checkArchiveBytes(t, active, raw)
	checkArchiveAbsent(t, archived)
	if err := os.MkdirAll(filepath.Dir(archived), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(active, archived); err != nil {
		t.Fatal(err)
	}
	if entry, err := New(root).Archive(a, op, id, digest, true); err != nil || entry.Path != target {
		t.Fatalf("retry after publication = %#v, %v", entry, err)
	}
	checkArchiveAbsent(t, active)
	checkArchiveBytes(t, archived, raw)

	archiveFixtureWrite(t, root, source, archiveFixtureAtom(NewUUID()))
	if _, err := New(root).Archive(a, op, id, digest, true); !errors.Is(err, ErrConflict) {
		t.Fatalf("restored source path masks completed move: %v", err)
	}
	checkArchiveBytes(t, archived, raw)
}

func TestArchiveRechecksSourceGrantAfterStaging(t *testing.T) {
	root := t.TempDir()
	a := archiveFixtureAccess()
	id, op := NewUUID(), NewUUID()
	raw := archiveFixtureAtom(id)
	active := archiveFixtureWrite(t, root, "knowledge/atoms/claim.md", raw)
	archived := filepath.Join(root, "knowledge", "archive", "claim.md")
	stage := filepath.Join(root, ".sci-station", "knowledge", "recovery", op)

	a.AuthorizeSource = func(Source) error {
		if _, err := os.Lstat(stage); errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return ErrAccess
	}
	result, err := New(root).Archive(a, op, id, ByteDigest(raw), true)
	if !errors.Is(err, ErrAccess) && !errors.Is(err, ErrHidden) {
		t.Fatalf("revoked grant should stop archive: %v", err)
	}
	if result.Raw != "" || result.Path != "" {
		t.Fatalf("archive with revoked source grant revealed a record: %#v", result)
	}
	checkArchiveBytes(t, active, raw)
	checkArchiveAbsent(t, archived)
}

func TestWithProjectionPinsPublishedRecordsThroughCallback(t *testing.T) {
	r := New(t.TempDir())
	err := r.WithProjection(archiveFixtureAccess(), func(entries []Entry) error {
		if r.mu.TryLock() {
			r.mu.Unlock()
			t.Fatal("projection released its repository before delivering the result")
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
