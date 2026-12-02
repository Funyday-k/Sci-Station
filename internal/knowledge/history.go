package knowledge

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"path"
	"strings"

	"go.yaml.in/yaml/v3"
)

// ErrHistoryIntegrity identifies a broken review pointer or immutable revision.
var ErrHistoryIntegrity = errors.New("knowledge review history integrity failure")

type historyEntry struct {
	Version        int            `yaml:"schema_version"`
	Kind           string         `yaml:"record_kind"`
	RecordID       string         `yaml:"record_id"`
	RevisionID     string         `yaml:"revision_id"`
	ParentID       string         `yaml:"parent_revision_id,omitempty"`
	PrimaryBase64  string         `yaml:"primary_base64"`
	PrimaryDigest  string         `yaml:"primary_sha256"`
	ReviewedDigest string         `yaml:"payload_sha256"`
	Review         map[string]any `yaml:"review"`
}

func recordString(r Record, key string) string {
	v, _ := r.Fields[key].(string)
	return v
}

func revisionOf(r Record) string { return strings.ToLower(recordString(r, "revision_id")) }
func parentOf(r Record) string   { return strings.ToLower(recordString(r, "parent_revision_id")) }
func envelopeOf(r Record) map[string]any {
	v, _ := r.Fields["review"].(map[string]any)
	return v
}

func recordClass(r Record) string {
	if r.IsAtom() {
		return "atom"
	}
	return "relation"
}

// Compare the complete envelope including supported extension fields. YAML may
// read an integer into int while the primary codec returns int64.
func sameEnvelope(a, b map[string]any) bool {
	left, err := json.Marshal(a)
	if err != nil {
		return false
	}
	right, err := json.Marshal(b)
	return err == nil && bytes.Equal(left, right)
}

func historyPath(id, revision string) string {
	return path.Join("knowledge/history", id, revision+".yaml")
}

// readRevision verifies the entry against the record it actually contains.
func (f files) readRevision(id, revision, kind string) (Record, []byte, error) {
	var empty Record
	if !ValidUUID(id) || !ValidUUID(revision) {
		return empty, nil, fmt.Errorf("%w: invalid revision identity", ErrHistoryIntegrity)
	}
	raw, err := f.read(historyPath(id, revision))
	if errors.Is(err, fs.ErrNotExist) {
		return empty, nil, fmt.Errorf("%w: missing revision %s", ErrHistoryIntegrity, revision)
	}
	if err != nil {
		return empty, nil, err
	}
	var h historyEntry
	decoder := yaml.NewDecoder(bytes.NewReader(raw))
	decoder.KnownFields(true)
	if err := decoder.Decode(&h); err != nil {
		return empty, nil, fmt.Errorf("%w: invalid history entry: %v", ErrHistoryIntegrity, err)
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return empty, nil, fmt.Errorf("%w: additional history document", ErrHistoryIntegrity)
	}
	if h.Version != 1 || (h.Kind != "atom" && h.Kind != "relation") || (kind != "" && h.Kind != kind) || h.RecordID != id || h.RevisionID != revision {
		return empty, nil, fmt.Errorf("%w: revision identity mismatch", ErrHistoryIntegrity)
	}
	primary, err := base64.StdEncoding.Strict().DecodeString(h.PrimaryBase64)
	if err != nil || ByteDigest(primary) != h.PrimaryDigest {
		return empty, nil, fmt.Errorf("%w: damaged accepted primary", ErrHistoryIntegrity)
	}
	saved, err := Parse(primary, h.Kind == "atom")
	if err != nil {
		return empty, nil, fmt.Errorf("%w: invalid accepted primary: %v", ErrHistoryIntegrity, err)
	}
	review := envelopeOf(saved)
	digest, err := saved.PayloadDigest()
	if err != nil || review == nil || saved.ID() != id || revisionOf(saved) != revision ||
		parentOf(saved) != h.ParentID || digest != h.ReviewedDigest ||
		review["payload_sha256"] != digest || !sameEnvelope(review, h.Review) {
		return empty, nil, fmt.Errorf("%w: acceptance does not match saved primary", ErrHistoryIntegrity)
	}
	return saved, primary, nil
}

// Validate the full ancestry before trusting the referenced review. Iteration
// keeps a corrupt cycle from consuming the call stack.
func (f files) historyChain(id, revision, kind string) (Record, []byte, error) {
	var head Record
	var raw []byte
	seen := map[string]bool{}
	for revision != "" {
		if seen[revision] {
			return Record{}, nil, fmt.Errorf("%w: cyclic parent link", ErrHistoryIntegrity)
		}
		seen[revision] = true
		saved, data, err := f.readRevision(id, revision, kind)
		if err != nil {
			return Record{}, nil, err
		}
		if raw == nil {
			head, raw, kind = saved, data, recordClass(saved)
		}
		revision = parentOf(saved)
	}
	return head, raw, nil
}

func (f files) verifyHistory(current Record) (bool, error) {
	review := envelopeOf(current)
	revision := revisionOf(current)
	if review == nil {
		// A preview can name an unpublished revision. A primary pointing to
		// an accepted revision cannot discard just its review envelope.
		if revision != "" {
			_, err := f.read(historyPath(current.ID(), revision))
			if err == nil {
				return false, fmt.Errorf("%w: missing review envelope", ErrHistoryIntegrity)
			}
			if !errors.Is(err, fs.ErrNotExist) {
				return false, err
			}
		}
		return false, nil
	}
	if !ValidUUID(revision) {
		return false, fmt.Errorf("%w: missing revision identity", ErrHistoryIntegrity)
	}
	saved, _, err := f.historyChain(current.ID(), revision, recordClass(current))
	if err != nil {
		return false, err
	}
	if parentOf(current) != parentOf(saved) || !sameEnvelope(envelopeOf(saved), review) {
		return false, fmt.Errorf("%w: primary review or parent was altered", ErrHistoryIntegrity)
	}
	digest, err := current.PayloadDigest()
	return review["payload_sha256"] == digest && err == nil, err
}

func (f files) preserveHistory(next Record, primary []byte, verify func() error) error {
	review := envelopeOf(next)
	digest, err := next.PayloadDigest()
	revision, parent := revisionOf(next), parentOf(next)
	if err != nil || review == nil || review["payload_sha256"] != digest ||
		!ValidUUID(revision) || parent == revision {
		return fmt.Errorf("%w: proposal does not match its review", ErrHistoryIntegrity)
	}
	id, kind := next.ID(), recordClass(next)
	if _, _, err := f.historyChain(id, parent, kind); err != nil {
		return err
	}
	h := historyEntry{Version: 1, Kind: kind, RecordID: id, RevisionID: revision, ParentID: parent,
		PrimaryBase64: base64.StdEncoding.EncodeToString(primary), PrimaryDigest: ByteDigest(primary),
		ReviewedDigest: digest, Review: review}
	raw, err := yaml.Marshal(h)
	if err != nil {
		return err
	}
	if err := f.writeChecked(historyPath(id, revision), raw, false, verify); err != nil {
		if !errors.Is(err, fs.ErrExist) {
			return err
		}
		_, existing, err := f.readRevision(id, revision, kind)
		if err != nil {
			return err
		}
		if !bytes.Equal(existing, primary) {
			return fmt.Errorf("%w: revision already has different accepted bytes", ErrConflict)
		}
		return f.syncParent(historyPath(id, revision))
	}
	return nil
}

func (f files) historyRecord(id, revision string) (Record, []byte, error) {
	if !ValidUUID(id) || !ValidUUID(revision) {
		return Record{}, nil, fmt.Errorf("%w: malformed history identity", ErrInvalid)
	}
	return f.historyChain(strings.ToLower(id), strings.ToLower(revision), "")
}
