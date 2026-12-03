package knowledge

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"path"
	"strings"
)

const recoveryRoot = ".sci-station/knowledge/recovery"

// One atomically installed manifest holds all staged bytes. A failed first
// write therefore cannot leave a partial operation that might authorize replay.
type operation struct {
	SelectedParent string `json:"selected_parent_revision_id,omitempty"`
	Version        int    `json:"schema_version"`
	ID             string `json:"op_id"`
	Workspace      string `json:"workspace_sha256"`
	Project        string `json:"project"`
	Kind           string `json:"kind"`
	State          string `json:"state"`
	Source         string `json:"source,omitempty"` // moves only
	Target         string `json:"target"`
	Expected       string `json:"expected_sha256"` // "" requires absence
	Observed       []byte `json:"observed"`        // nil means absent
	Proposed       []byte `json:"proposed"`
	OldDigest      string `json:"observed_sha256"`
	NewDigest      string `json:"proposed_sha256"`
}

func manifestPath(op string) string {
	return path.Join(recoveryRoot, strings.ToLower(op), "operation.json")
}

func exactToken(raw []byte) string {
	if raw == nil {
		return ""
	}
	return ByteDigest(raw)
}

func (f files) optionalPrimary(rel string) ([]byte, error) {
	raw, err := f.read(rel)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	return raw, err
}

func primaryKind(rel string) (atom, archive, ok bool) {
	if path.Clean(rel) != rel || strings.ContainsRune(rel, '\\') {
		return false, false, false
	}
	dir := path.Dir(rel)
	ext := strings.ToLower(path.Ext(rel))
	atom = ext == ".md"
	if !atom && ext != ".yaml" && ext != ".yml" {
		return false, false, false
	}
	switch dir {
	case "knowledge/atoms":
		return atom, false, atom
	case "knowledge/relations":
		return atom, false, !atom
	case "knowledge/archive":
		return atom, true, true
	default:
		return false, false, false
	}
}

func (o operation) isMove() bool { return o.Kind == "archive" || o.Kind == "restore" }

func (o operation) checkPaths() error {
	atom, archived, ok := primaryKind(o.Target)
	if ok && o.isMove() {
		sourceAtom, sourceArchived, valid := primaryKind(o.Source)
		ok = valid && sourceAtom == atom && path.Base(o.Source) == path.Base(o.Target) && sourceArchived != archived && archived == (o.Kind == "archive") && o.Expected != ""
	} else {
		ok = ok && (o.Kind == "draft" || o.Kind == "accept") && !archived && o.Source == ""
	}
	if (o.SelectedParent != "" && (o.Kind != "accept" || !ValidUUID(o.SelectedParent))) || !ok || (o.Expected != "" && !ValidDigest(o.Expected)) {
		return fmt.Errorf("%w: invalid operation target or expected token", ErrInvalid)
	}
	return nil
}

func (f files) opExists(op string) (bool, error) {
	if !ValidUUID(op) {
		return false, fmt.Errorf("%w: malformed operation ID", ErrInvalid)
	}
	_, err := f.read(manifestPath(op))
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	return err == nil, err
}

func (f files) loadOperation(op, project string) (*operation, []byte, error) {
	if !ValidUUID(op) || project == "" {
		return nil, nil, fmt.Errorf("%w: invalid operation identity", ErrInvalid)
	}
	raw, err := f.read(manifestPath(op))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	var o operation
	if err := json.Unmarshal(raw, &o); err != nil {
		return nil, nil, fmt.Errorf("%w: unreadable recovery manifest", ErrInvalid)
	}
	if o.Workspace != f.workspaceID || o.Project != project {
		return nil, nil, ErrHidden
	}
	if o.Version != 1 || o.ID != strings.ToLower(op) || o.Proposed == nil ||
		o.OldDigest != exactToken(o.Observed) || o.NewDigest != ByteDigest(o.Proposed) {
		return nil, nil, fmt.Errorf("%w: damaged recovery operation", ErrInvalid)
	}
	switch o.State {
	case "staged", "conflict", "published", "kept":
	default:
		return nil, nil, fmt.Errorf("%w: unknown recovery state", ErrInvalid)
	}
	if err := o.checkPaths(); err != nil {
		return nil, nil, err
	}
	return &o, raw, nil
}

func (f files) persistOperation(o operation, replace bool, verify func() error) error {
	raw, err := json.Marshal(o)
	if err != nil {
		return err
	}
	return f.writeChecked(manifestPath(o.ID), raw, replace, verify)
}

func (f files) publish(op, project, target, expected string, proposed []byte, accept bool, validate func() error, visible func([]byte, bool) error) error {
	kind := "draft"
	if accept {
		kind = "accept"
	}
	return f.commitOperation(operation{ID: op, Project: project, Kind: kind, Target: target, Expected: expected, Proposed: proposed}, validate, visible)
}

func (f files) publishMove(op, project, kind, source, target, expected string, proposed []byte, validate func() error, visible func([]byte, bool) error) error {
	return f.commitOperation(operation{ID: op, Project: project, Kind: kind, Source: source, Target: target, Expected: expected, Proposed: proposed}, validate, visible)
}

func (f files) commitOperation(o operation, validate func() error, visible func([]byte, bool) error) error {
	if err := o.checkPaths(); err != nil {
		return err
	}
	o.ID = strings.ToLower(o.ID)
	prior, _, err := f.loadOperation(o.ID, o.Project)
	if err != nil {
		return err
	}
	if prior != nil {
		if prior.Kind != o.Kind || prior.Source != o.Source || prior.Target != o.Target ||
			prior.Expected != o.Expected || prior.SelectedParent != o.SelectedParent || !bytes.Equal(prior.Proposed, o.Proposed) {
			return fmt.Errorf("%w: operation ID is already bound to another proposal", ErrConflict)
		}
		_, err := f.retryPublished(*prior, visible)
		return err
	}
	atom, _, _ := primaryKind(o.Target)
	next, err := Parse(o.Proposed, atom)
	if err != nil {
		return err
	}
	input := o.Target
	if o.isMove() {
		input = o.Source
		data, err := f.optionalPrimary(o.Target)
		if err != nil {
			return err
		}
		if data != nil {
			return fmt.Errorf("%w: move destination exists", ErrConflict)
		}
	}
	o.Observed, err = f.optionalPrimary(input)
	if err != nil {
		return err
	}
	o.Version, o.Workspace = 1, f.workspaceID
	o.OldDigest, o.NewDigest = exactToken(o.Observed), ByteDigest(o.Proposed)
	o.State = "staged"
	if o.OldDigest != o.Expected {
		o.State = "conflict"
	}
	authorizeCopies := func() error {
		if visible != nil {
			for _, data := range [][]byte{o.Observed, o.Proposed} {
				if data != nil {
					if err := visible(data, atom); err != nil {
						return err
					}
				}
			}
		}
		return nil
	}
	if err := authorizeCopies(); err != nil {
		return err
	}
	if err := f.persistOperation(o, false, authorizeCopies); err != nil {
		return err
	}
	if o.State == "conflict" {
		return fmt.Errorf("%w: primary changed since load; proposal retained", ErrConflict)
	}
	if err := f.prepareRevision(o, next, validate); err != nil {
		return err
	}

	verify := func() error {
		if validate != nil {
			if err := validate(); err != nil {
				return err
			}
		}
		if o.Kind == "accept" {
			if _, err := f.verifyHistory(next); err != nil {
				return err
			}
		}
		current, err := f.optionalPrimary(input)
		if err != nil {
			return err
		}
		if exactToken(current) != o.Expected {
			return fmt.Errorf("%w: primary changed before publication", ErrConflict)
		}
		return nil
	}
	if o.isMove() {
		err = f.moveChecked(o.Source, o.Target, verify)
	} else {
		err = f.writeChecked(o.Target, o.Proposed, o.Expected != "", verify)
	}
	if errors.Is(err, fs.ErrExist) {
		return fmt.Errorf("%w: destination appeared before publication", ErrConflict)
	}
	if err != nil {
		return err
	}
	_, err = f.retryPublished(o, visible)
	return err
}

func (f files) prepareRevision(o operation, next Record, validate func() error) error {
	if o.isMove() {
		if !bytes.Equal(o.Proposed, o.Observed) {
			return fmt.Errorf("%w: moved bytes differ from staged source", ErrConflict)
		}
		_, err := f.verifyHistory(next)
		return err
	}
	var parent string
	var oldReview map[string]any
	if o.Observed != nil {
		old, err := Parse(o.Observed, next.IsAtom())
		if err != nil {
			return err
		}
		if old.ID() != next.ID() {
			return fmt.Errorf("%w: record identity changed", ErrConflict)
		}
		if _, err := f.verifyHistory(old); err != nil {
			return err
		}
		oldReview = envelopeOf(old)
		if oldReview != nil {
			parent = revisionOf(old)
		}
	}
	if o.Kind == "accept" {
		if o.SelectedParent != "" {
			if parent != "" && parent != o.SelectedParent {
				return ErrConflict
			}
			parent = o.SelectedParent
		}
		if parentOf(next) != parent {
			return fmt.Errorf("%w: proposal does not descend from current review", ErrConflict)
		}
		return f.preserveHistory(next, o.Proposed, validate)
	}
	if !sameEnvelope(envelopeOf(next), oldReview) || (oldReview != nil && parent != revisionOf(next)) {
		return fmt.Errorf("%w: a draft save cannot change the published review", ErrHistoryIntegrity)
	}
	_, err := f.verifyHistory(next)
	return err
}
