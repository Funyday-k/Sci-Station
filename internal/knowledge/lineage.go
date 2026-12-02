package knowledge

import (
	"errors"
	"fmt"
	"io/fs"
	"path"
	"strings"
)

// ErrReviewLineage means an earlier acceptance must be reconciled or chosen
// explicitly before the record can be reviewed again.
var ErrReviewLineage = fmt.Errorf("%w: select the historical parent of this review", ErrConflict)

// requireInitialReview distinguishes an unreviewed record from a primary whose
// review pointer may have disappeared. History alone cannot establish which
// proposal reached publication.
func (f files) requireInitialReview(rec Record, current *Entry) error {
	if current != nil && envelopeOf(current.Record) != nil {
		return nil
	}
	names, err := f.historyNames(rec.ID())
	if err != nil {
		return err
	}
	if len(names) != 0 {
		return ErrReviewLineage
	}
	return nil
}

func (f files) historyNames(id string) ([]string, error) {
	if !ValidUUID(id) {
		return nil, ErrInvalid
	}
	names, err := f.names(path.Join("knowledge/history", strings.ToLower(id)))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	return names, err
}

func historyRevisionName(name string) string {
	revision, ok := strings.CutSuffix(name, ".yaml")
	if !ok || !ValidUUID(revision) || revision != strings.ToLower(revision) {
		return ""
	}
	return revision
}

// selectReviewParent checks an explicit choice against the accepted bytes and
// the live evidence grants. An existing published pointer remains authoritative.
func (f files) selectReviewParent(c catalog, a Access, id, revision string, current *Entry) (Record, error) {
	if !ValidUUID(id) || !ValidUUID(revision) {
		return Record{}, ErrInvalid
	}
	id, revision = strings.ToLower(id), strings.ToLower(revision)
	kind := ""
	if current != nil {
		if current.hidden {
			return Record{}, ErrHidden
		}
		if current.Record.ID() != id || current.archived() {
			return Record{}, ErrConflict
		}
		if parent := revisionOf(current.Record); parent != "" && parent != revision {
			return Record{}, fmt.Errorf("%w: current review points to another revision", ErrConflict)
		}
		if err := c.authorize(a, current.Record); err != nil {
			return Record{}, err
		}
		kind = recordClass(current.Record)
	}
	rec, _, err := f.historyChain(id, revision, kind)
	if err != nil {
		return Record{}, err
	}
	if err := c.authorize(a, rec); err != nil {
		return Record{}, err
	}
	return rec, nil
}

// ReviewParents returns verified and authorized historical candidates for a
// recovery review. A candidate always requires an explicit choice and a new
// review of the proposed record before publication.
func (r *Repository) ReviewParents(a Access, id string) ([]Entry, error) {
	if !ValidUUID(id) {
		return nil, ErrInvalid
	}
	id = strings.ToLower(id)
	r.mu.Lock()
	defer r.mu.Unlock()
	f, err := r.scoped(a)
	if err != nil {
		return nil, err
	}
	c, err := r.snapshot(f, a)
	if err != nil {
		return nil, err
	}
	choices := []Entry{}
	current, present := c[id]
	if present {
		if current.hidden || current.archived() {
			return choices, nil
		}
		if err := c.authorize(a, current.Record); err != nil {
			return nil, err
		}
	}
	names, err := f.historyNames(id)
	if err != nil {
		return nil, err
	}
	for _, name := range names {
		revision := historyRevisionName(name)
		if revision == "" {
			continue
		}
		if present {
			if active := revisionOf(current.Record); active != "" && active != revision {
				continue
			}
		}
		rec, raw, err := f.historyRecord(id, revision)
		if errors.Is(err, ErrHistoryIntegrity) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if present && current.Record.IsAtom() != rec.IsAtom() {
			continue
		}
		if err := c.authorize(a, rec); errors.Is(err, ErrHidden) {
			continue
		} else if err != nil {
			return nil, err
		}
		digest, err := rec.PayloadDigest()
		if err != nil {
			return nil, err
		}
		health, err := recordHealth(a, rec)
		if err != nil {
			return nil, err
		}
		choices = append(choices, Entry{
			Record: rec, Raw: string(raw), Path: historyPath(id, revision),
			Status: "needs_re_review", ByteSHA256: ByteDigest(raw), PayloadSHA256: digest, Health: health,
		})
	}
	for _, choice := range choices {
		if err := c.authorize(a, choice.Record); err != nil {
			return nil, err
		}
	}
	if present {
		if err := c.authorize(a, current.Record); err != nil {
			return nil, err
		}
	}
	if err := a.Check(); err != nil {
		return nil, err
	}
	return choices, nil
}
