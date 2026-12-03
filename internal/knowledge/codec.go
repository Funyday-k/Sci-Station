// Package knowledge stores reviewable claims and relations in research roots.
package knowledge

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io/fs"
	"maps"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

type recordShape uint8

const (
	atomShape recordShape = iota + 1
	relationShape
)

var (
	uuidPattern     = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	digestPattern   = regexp.MustCompile(`^[0-9a-f]{64}$`)
	utcStampPattern = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-]00:00)$`)
)

// Record holds a primary's decoded fields and, for an atom, its exact Markdown
// body. Integers in Fields are int64 and arrays are []any.
type Record struct {
	Fields map[string]any `json:"fields"`
	Body   string         `json:"body,omitempty"`
	shape  recordShape
}

// ID returns the UUID in lowercase for identity comparisons. Fields retains
// the original spelling because it is part of the reviewed payload.
func (r Record) ID() string {
	id, _ := r.Fields["id"].(string)
	return strings.ToLower(id)
}

func (r Record) IsAtom() bool {
	if r.shape != 0 {
		return r.shape == atomShape
	}
	_, hasType := r.Fields["type"]
	kind, _ := r.Fields["kind"].(string)
	return r.Body != "" || kind == "claim" || (!hasType && kind != "")
}

func ValidUUID(value string) bool { return uuidPattern.MatchString(value) }

func ValidDigest(value string) bool { return digestPattern.MatchString(value) }

func ByteDigest(data []byte) string {
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:])
}

// PayloadDigest hashes the canonical review payload, excluding only the
// top-level review envelope.
func (r Record) PayloadDigest() (string, error) {
	payload, err := r.canonicalPayload()
	if err != nil {
		return "", err
	}
	return ByteDigest(payload), nil
}

func (r Record) canonicalPayload() ([]byte, error) {
	if _, err := r.validate(); err != nil {
		return nil, err
	}
	fields := maps.Clone(r.Fields)
	delete(fields, "review")
	if r.IsAtom() {
		return appendCanonical(nil, map[string]any{"frontmatter": fields, "body": r.Body})
	}
	return appendCanonical(nil, fields)
}

// Sources returns the supporting references in document order. Parse and
// Encode validate their structure. Source health is evaluated independently.
func (r Record) Sources() []Source {
	if !r.IsAtom() {
		return nil
	}
	sources, _ := recordSources(r.Fields["sources"])
	return sources
}

func (r Record) validate() (map[string]any, error) {
	fields := r.Fields
	if fields["schema_version"] != int64(1) {
		return nil, fmt.Errorf("schema_version must be the integer 1")
	}
	if !ValidUUID(r.ID()) {
		return nil, fmt.Errorf("id must be a UUID")
	}
	for _, key := range []string{"created_at", "updated_at"} {
		if !validUTCStamp(fields[key]) {
			return nil, fmt.Errorf("%s must be a UTC RFC 3339 timestamp", key)
		}
	}
	provenance, ok := fields["provenance"].(map[string]any)
	if !ok || (provenance["origin"] != "manual" && provenance["origin"] != "model") {
		return nil, fmt.Errorf("provenance.origin must be manual or model")
	}
	review, err := validateRevision(fields)
	if err != nil {
		return nil, err
	}
	if r.IsAtom() {
		return review, r.validateAtom()
	}
	return review, r.validateRelation()
}

func validateRevision(fields map[string]any) (map[string]any, error) {
	revision, hasRevision := fields["revision_id"]
	revisionID, _ := revision.(string)
	if hasRevision && !ValidUUID(revisionID) {
		return nil, fmt.Errorf("revision_id must be a UUID")
	}
	if parent, ok := fields["parent_revision_id"]; ok {
		parentID, _ := parent.(string)
		if !hasRevision || !ValidUUID(parentID) || strings.EqualFold(parentID, revisionID) {
			return nil, fmt.Errorf("parent_revision_id requires a distinct revision_id and must be a UUID")
		}
	}
	value, hasReview := fields["review"]
	if !hasReview {
		return nil, nil
	}
	review, ok := value.(map[string]any)
	if !ok || !hasRevision {
		return nil, fmt.Errorf("review must be a mapping and requires revision_id")
	}
	if !nonBlankString(review["reviewer"]) || review["action"] != "accept" || !validUTCStamp(review["at"]) {
		return nil, fmt.Errorf("review requires a reviewer, the accept action and a UTC RFC 3339 at timestamp")
	}
	digest, _ := review["payload_sha256"].(string)
	if !ValidDigest(digest) {
		return nil, fmt.Errorf("review.payload_sha256 must be a SHA-256 digest")
	}
	return review, nil
}

func (r Record) validateAtom() error {
	fields := r.Fields
	if fields["kind"] != "claim" {
		return fmt.Errorf("atom kind must be claim")
	}
	if !utf8.ValidString(r.Body) {
		return fmt.Errorf("invalid UTF-8 Markdown body")
	}
	if !nonBlankString(fields["title"]) {
		return fmt.Errorf("title must be a nonempty string")
	}
	switch fields["claim_origin"] {
	case "source_statement", "inference":
	default:
		return fmt.Errorf("claim_origin must be source_statement or inference")
	}
	if value, exists := fields["aliases"]; exists {
		aliases, ok := value.([]any)
		if !ok {
			return fmt.Errorf("aliases must be a list of strings")
		}
		for _, alias := range aliases {
			if _, ok := alias.(string); !ok {
				return fmt.Errorf("aliases must be a list of strings")
			}
		}
	}
	_, err := recordSources(fields["sources"])
	return err
}

func (r Record) validateRelation() error {
	if r.Body != "" {
		return fmt.Errorf("a relation cannot have a Markdown body")
	}
	switch r.Fields["type"] {
	case "related", "supports":
	default:
		return fmt.Errorf("relation type must be related or supports")
	}
	for _, key := range []string{"source", "target"} {
		endpoint, _ := r.Fields[key].(map[string]any)
		id, _ := endpoint["id"].(string)
		digest, _ := endpoint["payload_sha256"].(string)
		if !ValidUUID(id) || !ValidDigest(digest) {
			return fmt.Errorf("%s requires an endpoint UUID and payload_sha256", key)
		}
	}
	return nil
}

func recordSources(value any) ([]Source, error) {
	entries, ok := value.([]any)
	if !ok {
		return nil, fmt.Errorf("sources must be a list")
	}
	sources := make([]Source, 0, len(entries))
	for i, entry := range entries {
		source, err := recordSource(entry)
		if err != nil {
			return nil, fmt.Errorf("sources[%d]: %w", i, err)
		}
		sources = append(sources, source)
	}
	return sources, nil
}

func recordSource(value any) (Source, error) {
	fields, _ := value.(map[string]any)
	source := Source{}
	source.Representation, _ = fields["representation"].(string)
	source.Path, _ = fields["path"].(string)
	source.SHA256, _ = fields["sha256"].(string)
	if !fs.ValidPath(source.Path) || source.Path == "." || strings.ContainsAny(source.Path, ":\\\x00") {
		return Source{}, fmt.Errorf("path must identify a file relative to the Research Root")
	}
	if !ValidDigest(source.SHA256) {
		return Source{}, fmt.Errorf("sha256 must be a SHA-256 digest")
	}
	if !optionalString(fields, "quote", &source.Quote) || !optionalString(fields, "paper_id", &source.PaperID) {
		return Source{}, fmt.Errorf("quote and paper_id must be strings when present")
	}
	locator, _ := fields["locator"].(map[string]any)
	switch source.Representation {
	case "pdf":
		source.Locator.Page = locatorIndex(locator["page"])
		if source.Locator.Page == 0 || hasKeys(locator, "start_line", "end_line") {
			return Source{}, fmt.Errorf("PDF locator requires a positive physical page number")
		}
		if !optionalString(locator, "label", &source.Locator.Label) {
			return Source{}, fmt.Errorf("PDF locator label must be a string")
		}
	case "markdown":
		source.Locator.StartLine = locatorIndex(locator["start_line"])
		source.Locator.EndLine = locatorIndex(locator["end_line"])
		if source.Locator.StartLine == 0 || source.Locator.EndLine < source.Locator.StartLine || hasKeys(locator, "page") {
			return Source{}, fmt.Errorf("Markdown locator requires a positive inclusive line range")
		}
		if !optionalString(locator, "heading", &source.Locator.Heading) {
			return Source{}, fmt.Errorf("Markdown locator heading must be a string")
		}
	default:
		return Source{}, fmt.Errorf("representation must be pdf or markdown")
	}
	return source, nil
}

func locatorIndex(value any) int {
	n, _ := value.(int64)
	if n < 1 || n > maxSafeInteger || int64(int(n)) != n {
		return 0
	}
	return int(n)
}

func hasKeys(fields map[string]any, keys ...string) bool {
	for _, key := range keys {
		if _, exists := fields[key]; exists {
			return true
		}
	}
	return false
}

func optionalString(fields map[string]any, key string, target *string) bool {
	value, exists := fields[key]
	if !exists {
		return true
	}
	text, ok := value.(string)
	*target = text
	return ok
}

func nonBlankString(value any) bool {
	text, _ := value.(string)
	return strings.TrimSpace(text) != ""
}

func validUTCStamp(value any) bool {
	text, ok := value.(string)
	if !ok || !utcStampPattern.MatchString(text) {
		return false
	}
	_, err := time.Parse(time.RFC3339Nano, text)
	return err == nil
}
