package knowledge

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"path"
	"slices"
	"strings"
	"sync"
)

var (
	ErrConflict = errors.New("knowledge record conflict")
	ErrInvalid  = errors.New("invalid knowledge record")
)

// Access is supplied by the host for one request. Its callbacks must resolve
// live grants, including workspace cancellation, rather than cached decisions.
type Access struct {
	Context         context.Context
	Project         string
	Check           func() error
	AuthorizeSource func(Source) error
	ReadSource      func(Source) ([]byte, error)
	Binding         func() (string, error)
	SourceBinding   func(Source) (string, error)
}

type Repository struct {
	mu      sync.Mutex
	disk    files
	openErr error
	pending map[string]pendingReview
}

func New(root string) *Repository {
	disk, err := newFiles(root, func() error { return nil })
	return &Repository{disk: disk, openErr: err, pending: make(map[string]pendingReview)}
}

func NewUUID() string {
	var b [16]byte
	rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func (r *Repository) scoped(a Access) (files, error) {
	if a.Project == "" || a.Check == nil || a.AuthorizeSource == nil || a.ReadSource == nil {
		return files{}, fs.ErrPermission
	}
	if err := a.Check(); err != nil {
		return files{}, err
	}
	if r.openErr != nil {
		return files{}, r.openErr
	}
	f := r.disk
	f.check = a.Check
	return f, nil
}

type Entry struct {
	Record        Record   `json:"record"`
	Path          string   `json:"path"`
	Raw           string   `json:"raw"`
	ByteSHA256    string   `json:"byte_sha256"`
	PayloadSHA256 string   `json:"payload_sha256"`
	Status        string   `json:"status"`
	Health        []string `json:"health,omitempty"`
	hidden        bool
	projected     bool
}

func (e Entry) archived() bool { return path.Dir(e.Path) == "knowledge/archive" }

type catalog map[string]Entry

func (c catalog) get(id string) (Entry, error) {
	e, ok := c[strings.ToLower(id)]
	if !ok || e.hidden {
		return Entry{}, fs.ErrNotExist
	}
	return e, nil
}

func field(m map[string]any, key string) string {
	s, _ := m[key].(string)
	return s
}

func endpoint(rec Record, key string) (string, string) {
	m, _ := rec.Fields[key].(map[string]any)
	return strings.ToLower(field(m, "id")), field(m, "payload_sha256")
}

// An unanchored draft has no evidence grants from which to infer its audience.
// The writer records its project so it remains editable in the creating project.
func authorizeAtom(a Access, rec Record) error {
	sources := rec.Sources()
	if len(sources) == 0 && field(rec.Fields, "project_id") != a.Project {
		return ErrHidden
	}
	for _, s := range sources {
		if err := a.AuthorizeSource(s); err != nil {
			return err
		}
	}
	return a.Check()
}

func (c catalog) authorize(a Access, rec Record) error {
	if rec.IsAtom() {
		return authorizeAtom(a, rec)
	}
	for _, key := range []string{"source", "target"} {
		id, _ := endpoint(rec, key)
		e, ok := c[id]
		if !ok {
			if field(rec.Fields, "project_id") == a.Project {
				continue
			}
			return ErrHidden
		}
		if !e.Record.IsAtom() || e.hidden {
			return ErrHidden
		}
		if err := authorizeAtom(a, e.Record); err != nil {
			return err
		}
	}
	return a.Check()
}

func (c catalog) visibleBytes(a Access) func([]byte, bool) error {
	return func(data []byte, atom bool) error {
		rec, err := Parse(data, atom)
		if err != nil {
			// Malformed bytes cannot establish the required source grants.
			return ErrHidden
		}
		return c.authorize(a, rec)
	}
}

func recordHealth(a Access, rec Record) ([]string, error) {
	var health []string
	for _, s := range rec.Sources() {
		state, err := evaluate(a.Context, s, a.ReadSource)
		if err != nil {
			return nil, err
		}
		health = append(health, state)
	}
	return health, nil
}

func loadEntry(f files, name string, atom bool) (Entry, error) {
	data, err := f.read(name)
	if err != nil {
		return Entry{}, err
	}
	rec, err := Parse(data, atom)
	if err != nil {
		return Entry{}, fmt.Errorf("%w: unreadable primary schema", ErrInvalid)
	}
	payload, err := rec.PayloadDigest()
	if err != nil {
		return Entry{}, err
	}
	return Entry{Record: rec, Path: name, Raw: string(data), ByteSHA256: ByteDigest(data), PayloadSHA256: payload, Status: "draft"}, nil
}

func (e *Entry) applyReview(f files) error {
	if _, reviewed := e.Record.Fields["review"]; reviewed {
		matches, err := f.verifyHistory(e.Record)
		if err != nil {
			if errors.Is(err, ErrHistoryIntegrity) {
				return fmt.Errorf("%w: inconsistent accepted history", ErrInvalid)
			}
			return err
		}
		e.Status = "needs_re_review"
		if matches {
			e.Status = "accepted"
		}
	} else if _, hasRevision := e.Record.Fields["revision_id"]; hasRevision {
		return fmt.Errorf("%w: published revision has no review", ErrInvalid)
	}
	if e.archived() {
		e.Status = "archived"
	}
	return nil
}

// Recovery only needs endpoint identities and their source grants. Reading
// primary records separately keeps a damaged review history from blocking
// inspection of the recovery copies that can resolve it.
func collectPrimaries(f files, atomsOnly bool) (catalog, error) {
	c := catalog{}
	for _, dir := range []string{"knowledge/atoms", "knowledge/relations", "knowledge/archive"} {
		if atomsOnly && dir == "knowledge/relations" {
			continue
		}
		names, err := f.names(dir)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		for _, name := range names {
			ext := strings.ToLower(path.Ext(name))
			atom := ext == ".md"
			if atomsOnly && !atom {
				continue
			}
			if !atom && ext != ".yaml" && ext != ".yml" {
				continue
			}
			if dir == "knowledge/relations" && atom || dir == "knowledge/atoms" && !atom {
				return nil, ErrInvalid
			}
			e, err := loadEntry(f, path.Join(dir, name), atom)
			if err != nil {
				return nil, err
			}
			id := e.Record.ID()
			if _, duplicate := c[id]; duplicate {
				return nil, fmt.Errorf("%w: duplicate UUID in primary collection", ErrConflict)
			}
			c[id] = e
		}
	}
	return c, nil
}

// snapshot assembles a complete private catalog before exposing any row. Hidden
// IDs still participate in collision checks, but are never returned to callers.
func (r *Repository) snapshot(f files, a Access) (catalog, error) {
	c, err := collectPrimaries(f, false)
	if err != nil {
		return nil, err
	}
	// Claims establish endpoint visibility and review applicability before links.
	for _, atoms := range []bool{true, false} {
		for id, e := range c {
			if e.Record.IsAtom() != atoms {
				continue
			}
			err := c.authorize(a, e.Record)
			if errors.Is(err, ErrHidden) {
				e.hidden = true
				c[id] = e
				continue
			}
			if err != nil {
				return nil, err
			}
			if err = e.applyReview(f); err != nil {
				return nil, err
			}
			e.projected = e.Status == "accepted"
			if !atoms {
				for _, key := range []string{"source", "target"} {
					id, digest := endpoint(e.Record, key)
					ep, ok := c[id]
					if !ok || !ep.projected {
						e.projected = false
					}
					if ok && digest != ep.PayloadSHA256 && !e.archived() && e.Status == "accepted" {
						e.Status = "needs_re_review"
						e.projected = false
					}
				}
			}
			c[id] = e
		}
	}
	return c, a.Check()
}

func (r *Repository) entries(a Access, include func(Entry) bool) ([]Entry, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.entriesLocked(a, include)
}

func (r *Repository) entriesLocked(a Access, include func(Entry) bool) ([]Entry, error) {
	f, err := r.scoped(a)
	if err != nil {
		return nil, err
	}
	c, err := r.snapshot(f, a)
	if err != nil {
		return nil, err
	}
	out := make([]Entry, 0, len(c))
	for _, id := range slices.Sorted(maps.Keys(c)) {
		e := c[id]
		if e.hidden || !include(e) {
			continue
		}
		e.Health, err = recordHealth(a, e.Record)
		if err != nil {
			return nil, err
		}
		if err := c.authorize(a, e.Record); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	if err := a.Check(); err != nil {
		return nil, err
	}
	return out, nil
}

func (r *Repository) List(a Access) ([]Entry, error) {
	return r.entries(a, func(Entry) bool { return true })
}

func (r *Repository) Projection(a Access) ([]Entry, error) {
	return r.entries(a, func(e Entry) bool { return e.projected })
}

// WithProjection keeps cooperating edits and moves out of graph publication.
// The callback must not re-enter the repository.
func (r *Repository) WithProjection(a Access, use func([]Entry) error) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	entries, err := r.entriesLocked(a, func(e Entry) bool { return e.projected })
	if err != nil {
		return err
	}
	return use(entries)
}

func (r *Repository) Read(a Access, id string) (Entry, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	f, err := r.scoped(a)
	if err != nil {
		return Entry{}, err
	}
	return r.read(f, a, id)
}

func (r *Repository) read(f files, a Access, id string) (Entry, error) {
	c, err := r.snapshot(f, a)
	if err != nil {
		return Entry{}, err
	}
	e, err := c.get(id)
	if err != nil {
		return Entry{}, err
	}
	e.Health, err = recordHealth(a, e.Record)
	if err != nil {
		return Entry{}, err
	}
	if err := c.authorize(a, e.Record); err != nil {
		return Entry{}, err
	}
	return e, nil
}

// Lookup returns all matching visible records in stable order for explicit selection.
func (r *Repository) Lookup(a Access, alias string) ([]Entry, error) {
	alias = strings.TrimSpace(alias)
	return r.entries(a, func(e Entry) bool {
		if !e.Record.IsAtom() || e.archived() || alias == "" {
			return false
		}
		if strings.EqualFold(e.Record.ID(), alias) || strings.EqualFold(field(e.Record.Fields, "title"), alias) {
			return true
		}
		items, _ := e.Record.Fields["aliases"].([]any)
		for _, item := range items {
			if v, ok := item.(string); ok && strings.EqualFold(v, alias) {
				return true
			}
		}
		return false
	})
}
