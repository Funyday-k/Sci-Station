package knowledge

import (
	"fmt"
	"path"
	"strings"
)

// Archive moves the current primary to or from the archive. The move preserves
// its exact bytes and accepted history. The returned status reflects the
// record's current evidence and endpoints after the move.
func (r *Repository) Archive(a Access, op, id, expected string, archive bool) (Entry, error) {
	if !ValidUUID(op) || !ValidUUID(id) || !ValidDigest(expected) {
		return Entry{}, fmt.Errorf("%w: archive and restore require operation and record UUIDs and a primary byte digest", ErrInvalid)
	}
	op, id = strings.ToLower(op), strings.ToLower(id)
	r.mu.Lock()
	defer r.mu.Unlock()

	f, err := r.scoped(a)
	if err != nil {
		return Entry{}, err
	}
	if _, pending := r.pending[op]; pending {
		return Entry{}, ErrConflict
	}
	records, err := r.snapshot(f, a)
	if err != nil {
		return Entry{}, err
	}
	verifyLocation := func(location string) (Entry, error) {
		entry, err := r.read(f, a, id)
		if err != nil {
			return Entry{}, err
		}
		if entry.Path != location || entry.ByteSHA256 != expected {
			return Entry{}, fmt.Errorf("%w: primary location or bytes changed", ErrConflict)
		}
		return entry, nil
	}

	kind := "restore"
	if archive {
		kind = "archive"
	}
	var result Entry
	replayed, err := f.retryMove(op, a.Project, kind, id, expected, records.visibleBytes(a), func(target string) error {
		var err error
		result, err = verifyLocation(target)
		return err
	})
	if err != nil {
		return Entry{}, err
	}
	if replayed {
		return result, nil
	}

	entry, err := records.get(id)
	if err != nil {
		return Entry{}, err
	}
	if entry.archived() == archive {
		return Entry{}, fmt.Errorf("%w: primary is already in the requested collection", ErrConflict)
	}
	if entry.ByteSHA256 != expected {
		return Entry{}, fmt.Errorf("%w: primary bytes changed", ErrConflict)
	}
	directory := "knowledge/relations"
	switch {
	case archive:
		directory = "knowledge/archive"
	case entry.Record.IsAtom():
		directory = "knowledge/atoms"
	}
	target := path.Join(directory, path.Base(entry.Path))
	if err := f.publishMove(op, a.Project, kind, entry.Path, target, expected, []byte(entry.Raw), func() error {
		_, err := verifyLocation(entry.Path)
		return err
	}, records.visibleBytes(a)); err != nil {
		return Entry{}, err
	}
	return verifyLocation(target)
}
