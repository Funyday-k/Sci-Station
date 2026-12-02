package knowledge

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"path"
	"reflect"
	"sort"
)

// Recovery is a point-in-time preview. Nil byte slices mean the corresponding
// primary was absent. DiskBytes counts the recovery manifest, including its
// stored copies; immutable history is never a cleanup target.
type Recovery struct {
	OpID               string `json:"op_id"`
	Project            string `json:"project"`
	Kind               string `json:"kind"`
	Target             string `json:"target"`
	Source             string `json:"source,omitempty"`
	RecordID           string `json:"record_id"`
	RevisionID         string `json:"revision_id,omitempty"`
	ParentRevisionID   string `json:"parent_revision_id,omitempty"`
	ObservedRevisionID string `json:"observed_revision_id,omitempty"`
	Status             string `json:"status"`
	DiskBytes          int64  `json:"disk_bytes"`
	PreviewToken       string `json:"preview_token"`
	Observed           []byte `json:"observed"`
	Proposed           []byte `json:"proposed"`
	Current            []byte `json:"current"`
	SourceCurrent      []byte `json:"source_current,omitempty"`
}

func (f files) currentCopies(o operation, visible func([]byte, bool) error) (target, source []byte, err error) {
	atom, _, _ := primaryKind(o.Target)
	authorize := func(raw []byte) error {
		if visible != nil && raw != nil {
			return visible(raw, atom)
		}
		return nil
	}
	for _, raw := range [][]byte{o.Observed, o.Proposed} {
		if err := authorize(raw); err != nil {
			return nil, nil, err
		}
	}
	target, err = f.optionalPrimary(o.Target)
	if err != nil {
		return nil, nil, err
	}
	if err := authorize(target); err != nil {
		return nil, nil, err
	}
	if o.isMove() {
		source, err = f.optionalPrimary(o.Source)
		if err != nil {
			return nil, nil, err
		}
		if err := authorize(source); err != nil {
			return nil, nil, err
		}
	}
	return target, source, nil
}

func (f files) checkedPublication(o operation, current, source []byte) (bool, error) {
	if o.State == "conflict" || o.State == "kept" || source != nil || current == nil || !bytes.Equal(current, o.Proposed) {
		return false, nil
	}
	atom, _, _ := primaryKind(o.Target)
	published, err := Parse(current, atom)
	if err != nil {
		return false, err
	}
	if envelopeOf(published) != nil || o.Kind == "accept" {
		matches, err := f.verifyHistory(published)
		if err != nil {
			return false, err
		}
		if o.Kind == "accept" && !matches {
			return false, fmt.Errorf("%w: published review differs from accepted proposal", ErrHistoryIntegrity)
		}
	}
	return true, nil
}

func (f files) syncPublication(o operation) error {
	// An earlier call may have reported a directory sync error after the
	// namespace change. Re-establish durability before acknowledging success.
	if err := f.syncParent(o.Target); err != nil {
		return err
	}
	if o.isMove() {
		return f.syncParent(o.Source)
	}
	return nil
}

func (f files) retryPublished(o operation, visible func([]byte, bool) error) (bool, error) {
	current, source, err := f.currentCopies(o, visible)
	if err != nil {
		return false, err
	}
	published, err := f.checkedPublication(o, current, source)
	if err != nil {
		return false, err
	}
	if !published {
		return false, fmt.Errorf("%w: retained operation requires inspection", ErrConflict)
	}
	if o.State == "staged" {
		if err := f.syncPublication(o); err != nil {
			return false, err
		}
		// Seal the receipt before a later edit or move makes it impossible
		// to distinguish this successful publication from an interruption.
		sealed := o
		sealed.State = "published"
		err := f.persistOperation(sealed, true, func() error {
			retained, _, err := f.loadOperation(o.ID, o.Project)
			if err != nil {
				return err
			}
			if !reflect.DeepEqual(retained, &o) {
				return fmt.Errorf("%w: recovery manifest changed", ErrConflict)
			}
			target, source, err := f.currentCopies(o, visible)
			if err != nil {
				return err
			}
			match, err := f.checkedPublication(o, target, source)
			if err == nil && !match {
				return fmt.Errorf("%w: publication changed before confirmation", ErrConflict)
			}
			return err
		})
		if err != nil {
			return false, err
		}
	}
	return true, nil
}

func (f files) retry(op, project, target, expected string, proposed []byte, visible func([]byte, bool) error) (bool, error) {
	o, _, err := f.loadOperation(op, project)
	if err != nil || o == nil {
		return false, err
	}
	if _, _, err := f.currentCopies(*o, visible); err != nil {
		return false, err
	}
	if o.Kind != "draft" || o.Target != target || o.Expected != expected || !bytes.Equal(o.Proposed, proposed) {
		return false, fmt.Errorf("%w: different draft operation", ErrConflict)
	}
	return f.retryPublished(*o, visible)
}

func (f files) acceptedRetry(op, project, id, expected, payloadDigest, reviewer string, visible func([]byte, bool) error) (bool, error) {
	o, _, err := f.loadOperation(op, project)
	if err != nil || o == nil {
		return false, err
	}
	atom, _, _ := primaryKind(o.Target)
	if visible != nil {
		if _, _, err := f.currentCopies(*o, visible); err != nil {
			return false, err
		}
	}
	staged, err := Parse(o.Proposed, atom)
	if err != nil {
		return false, err
	}
	review := envelopeOf(staged)
	digest, err := staged.PayloadDigest()
	if err != nil {
		return false, err
	}
	if o.Kind != "accept" || staged.ID() != id || o.Expected != expected || digest != payloadDigest ||
		review["payload_sha256"] != digest || review["reviewer"] != reviewer {
		return false, fmt.Errorf("%w: different acceptance operation", ErrConflict)
	}
	return f.retryPublished(*o, visible)
}

func (f files) retryMove(op, project, kind, id, expected string, visible func([]byte, bool) error, validate func(target string) error) (bool, error) {
	o, _, err := f.loadOperation(op, project)
	if err != nil || o == nil {
		return false, err
	}
	if _, _, err := f.currentCopies(*o, visible); err != nil {
		return false, err
	}
	atom, _, _ := primaryKind(o.Target)
	staged, err := Parse(o.Proposed, atom)
	if err != nil {
		return false, err
	}
	if !o.isMove() || o.Kind != kind || staged.ID() != id || o.Expected != expected {
		return false, fmt.Errorf("%w: different move operation", ErrConflict)
	}
	published, err := f.retryPublished(*o, visible)
	if err != nil {
		return false, err
	}
	if validate != nil {
		if err := validate(o.Target); err != nil {
			return false, err
		}
	}
	return published, nil
}

func (f files) inspectRecovery(o operation, manifest []byte, visible func([]byte, bool) error) (Recovery, error) {
	current, source, err := f.currentCopies(o, visible)
	if err != nil {
		return Recovery{}, err
	}
	atom, _, _ := primaryKind(o.Target)
	proposed, err := Parse(o.Proposed, atom)
	if err != nil {
		return Recovery{}, err
	}
	status := "unresolved"
	if o.State == "kept" {
		status = "kept"
	} else {
		published, err := f.checkedPublication(o, current, source)
		if err != nil && !errors.Is(err, ErrHistoryIntegrity) {
			return Recovery{}, err
		}
		// A durable published receipt stays resolved after a later revision,
		// rename or archive. Broken history at the current pointer still
		// needs explicit reconciliation before deleting recovery bytes.
		if published || (o.State == "published" && err == nil) {
			status = "published"
		}
	}
	var oldRevision string
	if old, err := Parse(o.Observed, atom); err == nil {
		oldRevision = revisionOf(old)
	}
	token := ByteDigest([]byte(ByteDigest(manifest) + "|" + exactToken(current) + "|" + exactToken(source) + "|" + status))
	return Recovery{
		OpID: o.ID, Project: o.Project, Kind: o.Kind, Target: o.Target, Source: o.Source,
		RecordID: proposed.ID(), RevisionID: revisionOf(proposed), ParentRevisionID: parentOf(proposed),
		ObservedRevisionID: oldRevision, Status: status, DiskBytes: int64(len(manifest)), PreviewToken: token,
		Observed: o.Observed, Proposed: o.Proposed, Current: current, SourceCurrent: source,
	}, nil
}

func (f files) recoveries(project string, visible func([]byte, bool) error) ([]Recovery, error) {
	ids, err := f.names(recoveryRoot)
	if errors.Is(err, fs.ErrNotExist) {
		return []Recovery{}, nil
	}
	if err != nil {
		return nil, err
	}
	sort.Strings(ids)
	result := []Recovery{}
	for _, id := range ids {
		if !ValidUUID(id) {
			return nil, fmt.Errorf("%w: unexpected recovery directory", ErrInvalid)
		}
		o, raw, err := f.loadOperation(id, project)
		if errors.Is(err, ErrHidden) || (err == nil && o == nil) {
			continue
		}
		if err != nil {
			return nil, err
		}
		preview, err := f.inspectRecovery(*o, raw, visible)
		if errors.Is(err, ErrHidden) {
			continue
		}
		if err != nil {
			return nil, err
		}
		result = append(result, preview)
	}
	return result, nil
}

func (f files) decisionPreview(op, project, token string, visible func([]byte, bool) error) (*operation, Recovery, error) {
	o, manifest, err := f.loadOperation(op, project)
	if err != nil {
		return nil, Recovery{}, err
	}
	if o == nil {
		return nil, Recovery{}, fs.ErrNotExist
	}
	preview, err := f.inspectRecovery(*o, manifest, visible)
	if err != nil {
		return nil, Recovery{}, err
	}
	if token == "" || preview.PreviewToken != token {
		return nil, Recovery{}, fmt.Errorf("%w: recovery preview changed", ErrConflict)
	}
	return o, preview, nil
}

func (f files) reconcile(op, project, token string, visible func([]byte, bool) error) error {
	o, preview, err := f.decisionPreview(op, project, token, visible)
	if err != nil {
		return err
	}
	if preview.Status != "unresolved" {
		return fmt.Errorf("%w: operation is already resolved", ErrConflict)
	}
	o.State = "kept"
	return f.persistOperation(*o, true, func() error {
		_, _, err := f.decisionPreview(op, project, token, visible)
		return err
	})
}

func (f files) cleanup(op, project, token string, visible func([]byte, bool) error) error {
	o, preview, err := f.decisionPreview(op, project, token, visible)
	if err != nil {
		return err
	}
	if preview.Status == "unresolved" {
		return fmt.Errorf("%w: unresolved recovery cannot be removed", ErrConflict)
	}
	manifest := manifestPath(o.ID)
	err = f.removeChecked(manifest, func() error {
		// An interrupted staging write or a user's extra file must not make
		// directory pruning fail after we have discarded its only receipt.
		names, err := f.names(path.Dir(manifest))
		if err != nil {
			return err
		}
		if len(names) != 1 || names[0] != path.Base(manifest) {
			return fmt.Errorf("%w: recovery directory contains additional files", ErrConflict)
		}
		current, fresh, err := f.decisionPreview(op, project, token, visible)
		if err != nil {
			return err
		}
		if fresh.Status == "published" && current.State == "staged" {
			if err := f.syncPublication(*current); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	return f.remove(path.Dir(manifest))
}
