package knowledge

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"maps"
	"path"
	"reflect"
	"strings"
	"time"
)

type Proposal struct {
	OperationID   string `json:"operation_id"`
	RevisionID    string `json:"revision_id"`
	PayloadSHA256 string `json:"payload_sha256"`
	Record        Record `json:"record"`
}

type pendingReview struct {
	Proposal
	project, binding, target, expected, selectedParent string
	// Keep private bytes. A Go caller can modify the maps in a returned preview.
	prepared []byte
	atom     bool
}

// Bind a review to the permission state that made each piece of evidence
// visible. Removing and re-adding a paper invalidates its pending approval
// even when its bytes and its current membership look identical again.
func reviewBinding(a Access, c catalog, rec Record) (string, error) {
	scope := a.Project
	if a.Binding != nil {
		value, err := a.Binding()
		if err != nil {
			return "", err
		}
		scope = value
	}
	tokens := []string{scope}
	if a.SourceBinding != nil {
		claims := []Record{rec}
		if !rec.IsAtom() {
			claims = nil
			for _, key := range []string{"source", "target"} {
				id, _ := endpoint(rec, key)
				e, err := c.get(id)
				if err != nil {
					return "", err
				}
				claims = append(claims, e.Record)
			}
		}
		for _, claim := range claims {
			for _, src := range claim.Sources() {
				token, err := a.SourceBinding(src)
				if err != nil {
					return "", err
				}
				tokens = append(tokens, token)
			}
		}
	}
	data, _ := json.Marshal(tokens)
	return ByteDigest(data), a.Check()
}

func activePath(rec Record) string {
	if rec.IsAtom() {
		return path.Join("knowledge/atoms", rec.ID()+".md")
	}
	return path.Join("knowledge/relations", rec.ID()+".yaml")
}

func prepareDraft(rec Record, old *Entry, project string) error {
	for _, key := range []string{"revision_id", "parent_revision_id", "review"} {
		var prior any
		if old != nil {
			prior = old.Record.Fields[key]
		}
		if supplied, ok := rec.Fields[key]; ok && !reflect.DeepEqual(supplied, prior) {
			return fmt.Errorf("%w: draft cannot supply a different %s", ErrInvalid, key)
		}
		if prior != nil {
			rec.Fields[key] = prior
		}
	}
	// A relation with a missing endpoint and a claim with no references
	// can only be listed in the project in which the user created them.
	owner := project
	if old != nil && field(old.Record.Fields, "project_id") != "" {
		owner = field(old.Record.Fields, "project_id")
	}
	if supplied, ok := rec.Fields["project_id"]; ok && supplied != owner {
		return ErrHidden
	}
	rec.Fields["project_id"] = owner
	return nil
}

func (r *Repository) SaveDraft(a Access, op, expected string, raw []byte, atom bool) (Entry, error) {
	if !ValidUUID(op) || expected != "" && !ValidDigest(expected) {
		return Entry{}, ErrInvalid
	}
	op = strings.ToLower(op)
	rec, err := Parse(raw, atom)
	if err != nil {
		return Entry{}, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	f, err := r.scoped(a)
	if err != nil {
		return Entry{}, err
	}
	if _, alreadyPreviewed := r.pending[op]; alreadyPreviewed {
		return Entry{}, ErrConflict
	}
	c, err := r.snapshot(f, a)
	if err != nil {
		return Entry{}, err
	}
	target := activePath(rec)
	var old *Entry
	if entry, exists := c[rec.ID()]; exists {
		if entry.hidden {
			return Entry{}, ErrHidden
		}
		if entry.archived() || entry.Record.IsAtom() != atom {
			return Entry{}, ErrConflict
		}
		target = entry.Path
		old = &entry
	}
	if err = prepareDraft(rec, old, a.Project); err != nil {
		return Entry{}, err
	}
	if err = c.authorize(a, rec); err != nil {
		return Entry{}, err
	}
	if err := f.requireInitialReview(rec, old); err != nil {
		return Entry{}, err
	}
	data, err := rec.Encode()
	if err != nil {
		return Entry{}, err
	}
	if done, err := f.retry(op, a.Project, target, expected, data, c.visibleBytes(a)); err != nil || done {
		if err != nil {
			return Entry{}, err
		}
		return r.read(f, a, rec.ID())
	}
	verify := func() error {
		current, err := r.snapshot(f, a)
		if err != nil {
			return err
		}
		entry, ok := current[rec.ID()]
		if ok && (entry.hidden || entry.Path != target) || !ok && expected != "" {
			return ErrConflict
		}
		return current.authorize(a, rec)
	}
	if err = f.publish(op, a.Project, target, expected, data, false, verify, c.visibleBytes(a)); err != nil {
		return Entry{}, err
	}
	return r.read(f, a, rec.ID())
}

func checkEvidence(c catalog, a Access, rec Record) error {
	if err := c.authorize(a, rec); err != nil {
		return err
	}
	if rec.IsAtom() {
		if len(rec.Sources()) == 0 || strings.TrimSpace(rec.Body) == "" {
			return fmt.Errorf("%w: a claim needs text and supporting evidence", ErrInvalid)
		}
		states, err := recordHealth(a, rec)
		if err != nil {
			return err
		}
		for _, state := range states {
			if state != "fresh" {
				return fmt.Errorf("%w: cited source is %s", ErrConflict, state)
			}
		}
	} else {
		for _, key := range []string{"source", "target"} {
			id, digest := endpoint(rec, key)
			e, err := c.get(id)
			if err != nil || !e.Record.IsAtom() || !e.projected || e.PayloadSHA256 != digest {
				return fmt.Errorf("%w: review both current accepted endpoints", ErrConflict)
			}
		}
	}
	return a.Check()
}

func (p pendingReview) previewCopy() (Proposal, error) {
	rec, err := Parse(p.prepared, p.atom)
	res := p.Proposal
	res.Record = rec
	return res, err
}

func (r *Repository) Preview(a Access, op, id, expected string) (Proposal, error) {
	return r.PreviewWithParent(a, op, id, expected, "")
}

// PreviewWithParent lets a reviewer recover a lost primary or review pointer
// by explicitly selecting a verified historical revision as the new parent.
func (r *Repository) PreviewWithParent(a Access, op, id, expected, parent string) (Proposal, error) {
	if !ValidUUID(op) || !ValidUUID(id) || (parent != "" && !ValidUUID(parent)) ||
		(expected != "" && !ValidDigest(expected)) || (parent == "" && expected == "") {
		return Proposal{}, ErrInvalid
	}
	op, id, parent = strings.ToLower(op), strings.ToLower(id), strings.ToLower(parent)
	r.mu.Lock()
	defer r.mu.Unlock()
	f, err := r.scoped(a)
	if err != nil {
		return Proposal{}, err
	}
	c, err := r.snapshot(f, a)
	if err != nil {
		return Proposal{}, err
	}
	e, err := reviewTarget(f, c, a, id, expected, parent)
	if err != nil {
		return Proposal{}, err
	}
	scope, err := reviewBinding(a, c, e.Record)
	if err != nil {
		return Proposal{}, err
	}
	if e.archived() || e.ByteSHA256 != expected {
		return Proposal{}, ErrConflict
	}
	if err = checkEvidence(c, a, e.Record); err != nil {
		return Proposal{}, err
	}
	if p, found := r.pending[op]; found {
		if p.project != a.Project || p.binding != scope || p.expected != expected || p.target != e.Path || p.selectedParent != parent {
			return Proposal{}, ErrConflict
		}
		return p.previewCopy()
	}
	if used, err := f.opExists(op); err != nil || used {
		if err != nil {
			return Proposal{}, err
		}
		return Proposal{}, ErrConflict
	}
	rec := e.Record
	rec.Fields = maps.Clone(rec.Fields)
	delete(rec.Fields, "review")
	rev := NewUUID()
	if parent != "" {
		rec.Fields["parent_revision_id"] = parent
	} else if prior := revisionOf(rec); prior != "" {
		rec.Fields["parent_revision_id"] = prior
	}
	rec.Fields["revision_id"] = rev
	rec.Fields["updated_at"] = time.Now().UTC().Format(time.RFC3339Nano)
	digest, err := rec.PayloadDigest()
	if err != nil {
		return Proposal{}, err
	}
	data, err := rec.Encode()
	if err != nil {
		return Proposal{}, err
	}
	p := pendingReview{Proposal: Proposal{OperationID: op, RevisionID: rev, PayloadSHA256: digest}, project: a.Project, binding: scope, target: e.Path, expected: expected, selectedParent: parent, prepared: data, atom: rec.IsAtom()}
	r.pending[op] = p
	return p.previewCopy()
}

func reviewTarget(f files, c catalog, a Access, id, expected, parent string) (Entry, error) {
	var current *Entry
	if e, exists := c[id]; exists {
		if e.hidden {
			return Entry{}, fs.ErrNotExist
		}
		current = &e
	}
	if parent == "" {
		if current == nil {
			return Entry{}, fs.ErrNotExist
		}
		if err := f.requireInitialReview(current.Record, current); err != nil {
			return Entry{}, err
		}
		return *current, nil
	}
	rec, err := f.selectReviewParent(c, a, id, parent, current)
	if err != nil {
		return Entry{}, err
	}
	if current != nil {
		return *current, nil
	}
	if expected != "" {
		return Entry{}, ErrConflict
	}
	return Entry{Record: rec, Path: activePath(rec)}, nil
}

func (r *Repository) Reject(a Access, op string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !ValidUUID(op) {
		return ErrInvalid
	}
	op = strings.ToLower(op)
	if _, err := r.scoped(a); err != nil {
		return err
	}
	p, ok := r.pending[op]
	if !ok || p.project != a.Project {
		return fs.ErrNotExist
	}
	delete(r.pending, op)
	return nil
}

func (r *Repository) Accept(a Access, op, id, expected, payloadDigest, reviewer string) (Entry, error) {
	if !ValidUUID(op) || !ValidUUID(id) || (expected != "" && !ValidDigest(expected)) || !ValidDigest(payloadDigest) || strings.TrimSpace(reviewer) == "" {
		return Entry{}, ErrInvalid
	}
	op, id = strings.ToLower(op), strings.ToLower(id)
	r.mu.Lock()
	defer r.mu.Unlock()
	p, pending := r.pending[op]
	drop := func() {
		if pending && p.project == a.Project {
			delete(r.pending, op)
		}
	}
	f, err := r.scoped(a)
	if err != nil {
		drop()
		return Entry{}, err
	}
	c, err := r.snapshot(f, a)
	if err != nil {
		drop()
		return Entry{}, err
	}
	if done, err := f.acceptedRetry(op, a.Project, id, expected, payloadDigest, reviewer, c.visibleBytes(a)); err != nil || done {
		if err != nil {
			return Entry{}, err
		}
		drop()
		return r.read(f, a, id)
	}
	if !pending || p.project != a.Project || p.expected != expected || p.PayloadSHA256 != payloadDigest {
		return Entry{}, ErrConflict
	}
	rec, err := Parse(p.prepared, p.atom)
	if err != nil || rec.ID() != id {
		return Entry{}, ErrConflict
	}
	validate := func(current catalog) error {
		e, exists := current[id]
		if exists && (e.hidden || e.Path != p.target || e.archived()) || !exists && p.expected != "" {
			return ErrConflict
		}
		if p.selectedParent != "" {
			var primary *Entry
			if exists {
				primary = &e
			}
			if _, err := f.selectReviewParent(current, a, id, p.selectedParent, primary); err != nil {
				return err
			}
		}
		if err := checkEvidence(current, a, rec); err != nil {
			return err
		}
		scope, err := reviewBinding(a, current, rec)
		if err != nil {
			return err
		}
		if scope != p.binding {
			return ErrConflict
		}
		return nil
	}
	if p.selectedParent == "" && parentOf(rec) == "" {
		e, err := c.get(id)
		if err != nil {
			drop()
			return Entry{}, err
		}
		if err := f.requireInitialReview(rec, &e); err != nil {
			drop()
			return Entry{}, err
		}
	}
	if err = validate(c); err != nil {
		drop()
		return Entry{}, err
	}
	rec.Fields["review"] = map[string]any{"reviewer": reviewer, "action": "accept", "at": time.Now().UTC().Format(time.RFC3339Nano), "payload_sha256": payloadDigest}
	data, err := rec.Encode()
	if err != nil {
		return Entry{}, err
	}
	sealed, err := Parse(data, p.atom)
	if err != nil {
		return Entry{}, err
	}
	digest, err := sealed.PayloadDigest()
	if err != nil || digest != payloadDigest {
		return Entry{}, ErrConflict
	}
	validateLive := func() error {
		current, err := r.snapshot(f, a)
		if err != nil {
			return err
		}
		return validate(current)
	}
	o := operation{ID: op, Project: a.Project, Kind: "accept", Target: p.target, Expected: expected, Proposed: data, SelectedParent: p.selectedParent}
	err = f.commitOperation(o, validateLive, c.visibleBytes(a))
	drop()
	if err != nil {
		return Entry{}, err
	}
	return r.read(f, a, id)
}

// History reads an independently verified revision under both the current
// primary's scope and the historical payload's source grants.
func (r *Repository) History(a Access, id, revision string) (Entry, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	f, err := r.scoped(a)
	if err != nil {
		return Entry{}, err
	}
	c, err := r.snapshot(f, a)
	if err != nil {
		return Entry{}, err
	}
	e, err := c.get(id)
	if err != nil {
		return Entry{}, err
	}
	if revision == "" {
		revision = revisionOf(e.Record)
	}
	if revision == "" {
		return Entry{}, fs.ErrNotExist
	}
	id, revision = strings.ToLower(id), strings.ToLower(revision)
	rec, data, err := f.historyRecord(id, revision)
	if err != nil {
		return Entry{}, err
	}
	if err = c.authorize(a, rec); err != nil {
		return Entry{}, err
	}
	states, err := recordHealth(a, rec)
	if err != nil {
		return Entry{}, err
	}
	if err = c.authorize(a, e.Record); err != nil {
		return Entry{}, err
	}
	digest, err := rec.PayloadDigest()
	if err != nil {
		return Entry{}, err
	}
	if err := a.Check(); err != nil {
		return Entry{}, err
	}
	return Entry{Record: rec, Raw: string(data), Path: historyPath(id, revision), Status: "accepted", ByteSHA256: ByteDigest(data), PayloadSHA256: digest, Health: states}, nil
}
