// Package discovery implements literature discovery persistence, query planning, and ranking.
package discovery

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"scistation.local/desktop/internal/research"
	"scistation.local/desktop/internal/workspace"
)

// SchemaVersion is the current persisted version of discovery*.json files.
const SchemaVersion = 1

var (
	// ValidArxivID matches classic and modern arXiv identifiers with optional version.
	ValidArxivID  = regexp.MustCompile(`(?i)^(?:[a-z][a-z0-9.-]*/[0-9]{7}|[0-9]{4}\.[0-9]{4,5})(?:v[0-9]+)?$`)
	categoryRegex = regexp.MustCompile(`^[a-z][a-z0-9]*(?:[-.][a-z0-9]+)*$`)
)

// Defaults holds persisted per-scope literature discovery defaults.
type Defaults struct {
	Source        string   `json:"source"`
	Categories    []string `json:"categories"`
	CrossList     bool     `json:"cross_list"`
	TopK          int      `json:"top_k"`
	MaxCandidates int      `json:"max_daily_candidates"`
	LibraryDays   int      `json:"library_recent_days"`
}

// DefaultSettings returns the factory defaults for literature discovery.
func DefaultSettings() Defaults {
	return Defaults{Source: "arxiv", CrossList: true, TopK: 24, MaxCandidates: 100, LibraryDays: 60}
}

// NormalizeCategories validates and deduplicates arXiv category codes.
func NormalizeCategories(raw []string) ([]string, error) {
	if len(raw) > 24 {
		return nil, errors.New("至多选择 24 个 arXiv 分类")
	}
	var categories []string
	for _, category := range raw {
		category = strings.ToLower(strings.TrimSpace(category))
		if len(category) > 32 || !categoryRegex.MatchString(category) {
			return nil, errors.New("arXiv 分类代码无效")
		}
		if !slices.Contains(categories, category) {
			categories = append(categories, category)
		}
	}
	return categories, nil
}

// ValidSource reports whether source is a supported discovery source.
func ValidSource(source string) bool {
	return slices.Contains([]string{"arxiv", "graph", "library", "daily"}, source)
}

// Normalize validates and normalizes discovery defaults for the active scope.
func (d *Defaults) Normalize(project string) error {
	if !ValidSource(d.Source) || (d.Source == "graph" && project == "") {
		return errors.New("请选择当前范围可用的来源")
	}
	if d.TopK < 1 || d.TopK > 100 || d.MaxCandidates < d.TopK || d.MaxCandidates > 500 || d.LibraryDays < 1 || d.LibraryDays > 3650 {
		return errors.New("推荐篇数、候选上限或馆藏回溯天数无效")
	}
	var err error
	d.Categories, err = NormalizeCategories(d.Categories)
	return err
}

// Options describes the parameters for a single discovery run.
type Options struct {
	Query      string   `json:"query"`
	Source     string   `json:"source"`
	Categories []string `json:"categories"`
	CrossList  bool     `json:"cross_list"`
	TopK       int      `json:"top_k"`
	References []string `json:"reference_ids"`
	AIModel    string   `json:"ai_model,omitempty"`
	Trigger    string   `json:"trigger,omitempty"`
}

// FeedInput represents an uploaded JSON/JSONL daily feed file.
type FeedInput struct {
	Name string `json:"name"`
	Text string `json:"text"`
}

// Request is the HTTP payload accepted when triggering a discovery run.
type Request struct {
	Options
	Feed *FeedInput `json:"daily_feed,omitempty"`
}

// FeedProvenance records the sanitized filename and SHA-256 of an imported feed.
type FeedProvenance struct {
	Name   string `json:"name"`
	SHA256 string `json:"sha256"`
}

// FeedbackEvent records one timestamped user feedback transition.
type FeedbackEvent struct {
	Key     string `json:"key"`
	State   string `json:"state"`
	Run     string `json:"run,omitempty"`
	Updated string `json:"updated"`
}

// Summary describes a non-archived run in discovery history lists.
type Summary struct {
	ID       string `json:"id"`
	Query    string `json:"query"`
	Source   string `json:"source"`
	Updated  string `json:"updated"`
	Count    int    `json:"count"`
	FeedName string `json:"feed_name,omitempty"`
	Archived bool   `json:"archived,omitempty"`
}

// Run is a single persisted discovery query result set.
type Run struct {
	Options
	ID              string                        `json:"id"`
	Updated         string                        `json:"updated"`
	Archived        bool                          `json:"archived,omitempty"`
	Items           []research.DiscoveryCandidate `json:"items"`
	AtomQueries     []string                      `json:"atom_queries,omitempty"`
	AIReview        map[string]string             `json:"ai_review,omitempty"`
	AIReviewDetails map[string]Review             `json:"ai_review_details,omitempty"`
	Notice          string                        `json:"notice,omitempty"`
	Feed            *FeedProvenance               `json:"daily_feed_source,omitempty"`
}

// Feedback links a candidate snapshot to the run and timestamp of user feedback.
type Feedback struct {
	research.DiscoveryCandidate
	Run     string `json:"run"`
	Updated string `json:"updated"`
}

// State is the versioned discovery*.json state file.
type State struct {
	Schema         int                        `json:"schema_version"`
	Runs           []Run                      `json:"runs"`
	Feedback       map[string]string          `json:"feedback"`
	FeedbackPapers map[string]Feedback        `json:"feedback_papers,omitempty"`
	Defaults       *Defaults                  `json:"defaults,omitempty"`
	FeedbackEvents []FeedbackEvent            `json:"feedback_events,omitempty"`
	Unknown        map[string]json.RawMessage `json:"-"`
}

// View is the API projection returned to the workbench discovery UI.
type View struct {
	Run
	Feedback map[string]string `json:"feedback"`
	History  []Summary         `json:"history"`
	Defaults Defaults          `json:"defaults"`
}

// Edit represents a user feedback, selection, or archive request.
type Edit struct {
	Run      string `json:"run"`
	Key      string `json:"key"`
	Arxiv    string `json:"arxiv"`
	State    string `json:"state"`
	FetchPDF bool   `json:"fetch_pdf"`
}

// Load reads and validates a discovery state file, migrating legacy v0 records in memory
// while preserving unknown fields for forward compatibility.
func Load(path string) (State, error) {
	s := State{Schema: SchemaVersion, Runs: []Run{}, Feedback: map[string]string{}, FeedbackPapers: map[string]Feedback{}}
	b, err := workspace.ManagedReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	if err = json.Unmarshal(b, &s.Unknown); err != nil || s.Unknown == nil {
		return s, errors.New("发现记录需要 JSON 对象")
	}
	s.Schema = 0
	if err = json.Unmarshal(b, &s); err != nil {
		return s, err
	}
	switch {
	case s.Unknown["schema_version"] == nil:
		s.Schema = SchemaVersion
		var old Run
		if err = json.Unmarshal(b, &old); err != nil {
			return s, err
		}
		if old.Query != "" || old.Updated != "" || len(old.Items) > 0 {
			old.ID, old.Source, old.CrossList, old.TopK = "legacy", "arxiv", true, len(old.Items)
			s.Runs = []Run{old}
		}
	case s.Schema != SchemaVersion:
		return s, errors.New("发现记录版本不受支持")
	case s.Unknown["runs"] == nil || s.Runs == nil:
		return s, errors.New("发现记录缺少检索历史")
	}
	if s.Defaults != nil {
		if err = s.Defaults.Normalize("scope"); err != nil {
			return s, err
		}
	}
	if s.Feedback == nil {
		s.Feedback = map[string]string{}
	}
	if s.FeedbackPapers == nil {
		s.FeedbackPapers = map[string]Feedback{}
	}
	for _, key := range []string{"schema_version", "runs", "feedback", "feedback_papers", "query", "items", "updated", "defaults", "feedback_events"} {
		delete(s.Unknown, key)
	}
	return s, nil
}

// Save atomically writes s to file while preserving unknown fields.
func (s State) Save(file string) error {
	b, err := json.Marshal(s)
	if err != nil {
		return err
	}
	if len(s.Unknown) != 0 {
		merged := maps.Clone(s.Unknown)
		if err = json.Unmarshal(b, &merged); err != nil {
			return err
		}
		b, err = json.Marshal(merged)
		if err != nil {
			return err
		}
	}
	return workspace.ManagedAtomicWrite(file, b)
}

// Settings returns the effective defaults for this state.
// A saved run remains accessible offline without recomputing its rankings.
func (s State) Settings() Defaults {
	if s.Defaults != nil {
		return *s.Defaults
	}
	return DefaultSettings()
}

// View returns a projection for runID (or the latest active run when empty).
func (s State) View(runID string) (View, bool) {
	defaults := s.Settings()
	result := View{
		Run: Run{
			Options: Options{Source: defaults.Source, Categories: defaults.Categories, CrossList: defaults.CrossList, TopK: defaults.TopK},
			Items:   []research.DiscoveryCandidate{},
		},
		Feedback: s.Feedback,
		History:  []Summary{},
		Defaults: defaults,
	}
	found := runID == ""
	for _, run := range s.Runs {
		if !run.Archived {
			summary := Summary{ID: run.ID, Query: run.Query, Source: run.Source, Updated: run.Updated, Count: len(run.Items)}
			if run.Feed != nil {
				summary.FeedName = run.Feed.Name
			}
			result.History = append(result.History, summary)
			if result.ID == "" && (runID == "" || run.ID == runID) {
				result.Run = run
				found = true
			}
		}
	}
	return result, found
}

// Add prepends run to s.Runs unless it matches the current latest run.
func (s *State) Add(run Run) {
	if latest, _ := s.View(""); latest.ID != "" {
		prior := latest.Run
		prior.ID, prior.Updated = run.ID, run.Updated
		if reflect.DeepEqual(prior, run) {
			return
		}
	}
	var id [16]byte
	rand.Read(id[:])
	run.ID = hex.EncodeToString(id[:])
	s.Runs = append([]Run{run}, s.Runs...)
}

// Selected resolves the candidate referenced by edit.Run and edit.Key.
func (s State) Selected(edit Edit) (research.DiscoveryCandidate, bool) {
	if edit.Key == "" || edit.Run == "" {
		return research.DiscoveryCandidate{}, false
	}
	view, ok := s.View(edit.Run)
	if ok {
		for _, candidate := range view.Items {
			if candidate.Key() == edit.Key {
				return candidate, true
			}
		}
	}
	return research.DiscoveryCandidate{}, false
}

// SetFeedback updates feedback state for key and appends an audit event.
func (s *State) SetFeedback(key, feedback string, detail Feedback) {
	if current, ok := s.Feedback[key]; ok && current == feedback && s.FeedbackPapers[key].Run == detail.Run {
		return
	}
	previous := false
	for id := range s.Feedback {
		if id == key || research.ArxivWorkID(id) == key {
			previous = true
			delete(s.Feedback, id)
			delete(s.FeedbackPapers, id)
		}
	}
	if !previous && feedback == "" {
		return
	}
	updated := detail.Updated
	if updated == "" {
		updated = time.Now().UTC().Format(time.RFC3339Nano)
	}
	s.FeedbackEvents = append(s.FeedbackEvents, FeedbackEvent{Key: key, State: feedback, Run: detail.Run, Updated: updated})
	if feedback != "" {
		s.Feedback[key] = feedback
		if detail.Run != "" {
			s.FeedbackPapers[key] = detail
		}
	}
}

// ArchiveRun marks the matching run archived and reports whether it existed.
func (s *State) ArchiveRun(runID string) bool {
	runIndex := slices.IndexFunc(s.Runs, func(run Run) bool { return run.ID == runID })
	if runIndex < 0 {
		return false
	}
	s.Runs[runIndex].Archived = true
	return true
}

// NormalizeOptions validates and sets defaults on a discovery request's options.
func NormalizeOptions(options *Options) error {
	options.Query = strings.TrimSpace(options.Query)
	if options.Source == "" {
		options.Source = "arxiv"
	}
	if options.TopK == 0 {
		options.TopK = 24
	}
	if utf8.RuneCountInString(options.Query) > 350 || options.TopK < 1 || options.TopK > 100 || len(options.Categories) > 24 || len(options.References) > 20 {
		return errors.New("检索式、分类、参考论文或候选数超出范围")
	}
	if !ValidSource(options.Source) {
		return errors.New("文献来源无效")
	}
	if options.Source != "arxiv" && options.AIModel != "" {
		return errors.New("本地文献发现不使用在线模型")
	}
	if options.Trigger != "" && options.Trigger != "lab" {
		return errors.New("文献检索入口无效")
	}
	categories, err := NormalizeCategories(options.Categories)
	if err != nil {
		return err
	}
	options.Categories = categories
	if options.Source == "arxiv" && options.Query == "" && len(categories) == 0 {
		return errors.New("请输入检索式或至少一个 arXiv 分类")
	}
	return nil
}

// ArxivQuery formats a raw user query and category filter as an arXiv API search expression.
func ArxivQuery(raw string, categories []string) string {
	if raw != "" && !strings.Contains(raw, ":") {
		raw = "all:\"" + strings.ReplaceAll(raw, "\"", " ") + "\""
	}
	if len(categories) == 0 {
		return raw
	}
	cat := make([]string, 0, len(categories))
	for _, c := range categories {
		// arXiv uses uppercase suffixes for subdivisions such as astro-ph.HE.
		before, after, dotted := strings.Cut(c, ".")
		if dotted {
			c = before + "." + strings.ToUpper(after)
		}
		cat = append(cat, "cat:"+c)
	}
	joined := strings.Join(cat, " OR ")
	if raw == "" {
		return joined
	}
	return "(" + raw + ") AND (" + joined + ")"
}

// ReadFeed validates and parses an uploaded JSON/JSONL daily feed with SHA-256 provenance.
func ReadFeed(input *FeedInput, limit int) ([]research.DiscoveryCandidate, *FeedProvenance, error) {
	if input == nil || len(input.Text) == 0 || len(input.Text) > 2<<20 {
		return nil, nil, errors.New("请选择至多 2 MiB 的 JSON 或 JSONL 文献文件")
	}
	name := filepath.Base(strings.ReplaceAll(strings.TrimSpace(input.Name), "\\", "/"))
	if name == "" || name == "." || name == "/" || utf8.RuneCountInString(name) > 255 || strings.ContainsAny(name, "\r\n\x00") {
		return nil, nil, errors.New("文献文件名无效")
	}
	candidates, err := research.ParseDiscoveryFeed(input.Text, limit)
	if err != nil {
		return nil, nil, err
	}
	hash := sha256.Sum256([]byte(input.Text))
	return candidates, &FeedProvenance{Name: name, SHA256: hex.EncodeToString(hash[:])}, nil
}
