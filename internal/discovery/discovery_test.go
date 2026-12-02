package discovery

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"scistation.local/desktop/internal/gateway"
	"scistation.local/desktop/internal/research"
)

type stubAI struct {
	failPlan bool
}

func (a *stubAI) Catalog(context.Context) (gateway.Catalog, error) {
	return gateway.Catalog{Models: []gateway.Model{{ID: "m1"}}}, nil
}

func (a *stubAI) Generate(_ context.Context, _, _, _, prompt, _ string) (string, error) {
	if a.failPlan {
		return "", errors.New("offline")
	}
	if strings.Contains(prompt, `"keywords"`) && !strings.Contains(prompt, `"papers"`) {
		return "```json\n{\"strategies\":[{\"query\":\"ti:fusion\",\"categories\":[\"hep-ph\",\"astro-ph\"]}]}\n```", nil
	}
	return `{"reviews":[{"id":"2404.00001","relevance":0.4,"usefulness":0.4,"risk":2.0,"recommendation_comment":"First"},{"id":"2404.00002","relevance":0.95,"usefulness":0.95,"recommendation_comment":"Top pick"}]}`, nil
}

func TestDefaultsOptionsAndArxivQueryValidation(t *testing.T) {
	def := DefaultSettings()
	if err := def.Normalize(""); err != nil {
		t.Fatalf("default Normalize failed: %v", err)
	}
	badGraph := DefaultSettings()
	badGraph.Source = "graph"
	if err := badGraph.Normalize(""); err == nil {
		t.Fatal("expected error for graph source without project")
	}
	badBounds := DefaultSettings()
	badBounds.TopK = 200
	if err := badBounds.Normalize("proj"); err == nil {
		t.Fatal("expected error for TopK > MaxCandidates")
	}
	if _, err := NormalizeCategories(make([]string, 25)); err == nil {
		t.Fatal("expected error for >24 categories")
	}

	opts := Options{Query: "  dark matter ", Source: "", TopK: 0, Categories: []string{"ASTRO-PH.HE"}}
	if err := NormalizeOptions(&opts); err != nil {
		t.Fatalf("NormalizeOptions failed: %v", err)
	}
	if opts.Source != "arxiv" || opts.TopK != 24 || opts.Categories[0] != "astro-ph.he" {
		t.Fatalf("unexpected normalized options: %+v", opts)
	}
	if err := NormalizeOptions(&Options{Source: "library", AIModel: "m1"}); err == nil {
		t.Fatal("expected error when local discovery specifies AIModel")
	}
	if err := NormalizeOptions(&Options{Source: "arxiv"}); err == nil {
		t.Fatal("expected error when arxiv query and categories are both empty")
	}

	if q := ArxivQuery("dark matter", []string{"astro-ph.he"}); q != `(all:"dark matter") AND (cat:astro-ph.HE)` {
		t.Fatalf("unexpected ArxivQuery: %q", q)
	}
	if q := ArxivQuery("", []string{"cs.ai"}); q != "cat:cs.AI" {
		t.Fatalf("unexpected category-only ArxivQuery: %q", q)
	}
}

func TestLoadSaveUnknownFieldsAndFeedbackArchive(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "discovery.json")

	state, err := Load(file)
	if err != nil || state.Schema != SchemaVersion || len(state.Runs) != 0 {
		t.Fatalf("missing file Load: %+v, err=%v", state, err)
	}

	fixture := `{"schema_version":1,"runs":[{"id":"original","query":"fixture","updated":"2026-01-01T00:00:00Z","items":[{"arxiv":"2404.00001v1","title":"Paper"}]}],"feedback":{"2404.00001":"liked"},"extra":{"v":9}}`
	if err := os.WriteFile(file, []byte(fixture), 0600); err != nil {
		t.Fatal(err)
	}
	state, err = Load(file)
	if err != nil || len(state.Runs) != 1 || state.Runs[0].ID != "original" {
		t.Fatalf("canonical state failed to load: %+v, err=%v", state, err)
	}
	if err := state.Save(file); err != nil {
		t.Fatal(err)
	}
	if len(state.Unknown) != 1 || state.Unknown["runs"] != nil {
		t.Fatalf("Save mutated state.Unknown in place: %+v", state.Unknown)
	}
	reloaded, err := Load(file)
	if err != nil || string(reloaded.Unknown["extra"]) != `{"v":9}` {
		t.Fatalf("unknown fields lost: %+v, err=%v", reloaded.Unknown, err)
	}

	// Failed Save returns an error, does not mutate Unknown, and leaves existing file intact.
	dirTarget := filepath.Join(dir, "as-dir")
	if err := os.Mkdir(dirTarget, 0700); err != nil {
		t.Fatal(err)
	}
	if err := reloaded.Save(dirTarget); err == nil {
		t.Fatal("expected Save to fail when target is a directory")
	}
	if len(reloaded.Unknown) != 1 || reloaded.Unknown["runs"] != nil {
		t.Fatalf("failed Save mutated reloaded.Unknown: %+v", reloaded.Unknown)
	}
	if intact, err := Load(file); err != nil || len(intact.Runs) != 1 {
		t.Fatalf("original file should remain intact after failed Save: %+v, err=%v", intact, err)
	}

	for _, bad := range []string{`{"schema_version":9,"runs":[]}`, `{"schema_version":1}`, `[]`} {
		badFile := filepath.Join(dir, "bad.json")
		if err := os.WriteFile(badFile, []byte(bad), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := Load(badFile); err == nil {
			t.Fatalf("expected error loading %s", bad)
		}
	}

	run := Run{
		Options: Options{Query: "q", Source: "arxiv", TopK: 5},
		Items:   []research.DiscoveryCandidate{{PaperMetadata: research.PaperMetadata{Arxiv: "2404.00001v1", Title: "A"}}},
	}
	reloaded.Add(run)
	reloaded.Add(run) // deduplicated identical latest run
	if len(reloaded.Runs) != 2 {
		t.Fatalf("expected 2 runs after dedup, got %d", len(reloaded.Runs))
	}
	latestID := reloaded.Runs[0].ID
	cand, ok := reloaded.Selected(Edit{Run: latestID, Key: "2404.00001"})
	if !ok || cand.Title != "A" {
		t.Fatalf("Selected failed: %+v, %v", cand, ok)
	}
	reloaded.SetFeedback("2404.00001", "liked", Feedback{DiscoveryCandidate: cand, Run: latestID})
	if reloaded.Feedback["2404.00001"] != "liked" || len(reloaded.FeedbackEvents) != 1 {
		t.Fatalf("SetFeedback failed: %+v", reloaded.FeedbackEvents)
	}
	if !reloaded.ArchiveRun(latestID) || reloaded.ArchiveRun("missing") {
		t.Fatal("ArchiveRun returned unexpected boolean")
	}
	if _, ok := reloaded.View(latestID); ok {
		t.Fatal("archived run should not resolve in View")
	}
}

func TestReadFeedRankAndBuildRunSources(t *testing.T) {
	if _, _, err := ReadFeed(nil, 10); err == nil {
		t.Fatal("expected error for nil feed")
	}
	feedText := "{\"source\":\"arxiv\",\"id\":\"2404.00001v1\",\"title\":\"Solar neutrinos\",\"categories\":[\"hep-ph\"]}\n"
	items, prov, err := ReadFeed(&FeedInput{Name: "/tmp/sub/feed.jsonl", Text: feedText}, 10)
	if err != nil || len(items) != 1 || prov.Name != "feed.jsonl" || len(prov.SHA256) != 64 {
		t.Fatalf("ReadFeed failed: len=%d prov=%+v err=%v", len(items), prov, err)
	}

	now := time.Now().UTC()
	libPaper := research.Paper{
		PaperMetadata: research.PaperMetadata{Arxiv: "2404.00001v1", Title: "Solar neutrinos", Abstract: "Solar neutrino oscillation", Authors: []string{"Alice Smith"}},
	}
	libPaper.ID = "p1"
	libPaper.Rating = 5
	candA := research.DiscoveryCandidate{PrimaryCategory: "hep-ph", PaperMetadata: research.PaperMetadata{Arxiv: "2404.00001v2", Title: "Solar neutrinos", Abstract: "Solar neutrino oscillation", Authors: []string{"Alice Smith"}}}
	candB := research.DiscoveryCandidate{PrimaryCategory: "hep-ph", PaperMetadata: research.PaperMetadata{Arxiv: "2404.00002v1", Title: "Reactor flux", Abstract: "Reactor antineutrino spectrum"}}
	proj := research.Project{Name: "Neutrino study"}
	proj.ID = "proj1"
	sources := research.DiscoveryContext{
		Project: proj,
		Library: []research.Paper{libPaper},
		Refs:    []research.Paper{libPaper},
		Graph:   []research.DiscoveryCandidate{candB},
	}

	ranked := Rank([]research.DiscoveryCandidate{candB, candA}, sources, Run{Options: Options{Query: "solar neutrino", Source: "arxiv", TopK: 2}}, State{}, now)
	if len(ranked) != 2 || !slices.Contains(ranked[0].Reasons, "与阅读过或项目核心论文有共同作者") {
		t.Fatalf("unexpected ranking result: %+v", ranked)
	}

	// BuildRun across daily, library, graph, and arxiv+AI
	dailyRun, err := BuildRun(context.Background(), Options{Source: "daily", TopK: 5}, sources, State{}, Dependencies{Feed: items, FeedSource: prov})
	if err != nil || len(dailyRun.Items) != 1 || dailyRun.Feed == nil {
		t.Fatalf("daily BuildRun failed: %+v, err=%v", dailyRun, err)
	}
	graphRun, err := BuildRun(context.Background(), Options{Source: "graph", TopK: 5}, sources, State{}, Dependencies{})
	if err != nil || len(graphRun.Items) != 1 {
		t.Fatalf("graph BuildRun failed: %+v, err=%v", graphRun, err)
	}
	libRun, err := BuildRun(context.Background(), Options{Source: "library", TopK: 5}, sources, State{}, Dependencies{})
	if err != nil {
		t.Fatalf("library BuildRun failed: %v", err)
	}
	_ = libRun
	arxivRun, err := BuildRun(context.Background(), Options{Query: "neutrinos", Source: "arxiv", Categories: []string{"hep-ph"}, TopK: 5, AIModel: "m1"}, sources, State{}, Dependencies{
		AI: &stubAI{},
		Search: func(_ context.Context, q string, _ int) ([]research.DiscoveryCandidate, error) {
			if strings.Contains(q, "fusion") {
				return nil, errors.New("partial timeout")
			}
			return []research.DiscoveryCandidate{candA, candB}, nil
		},
	})
	if err != nil || len(arxivRun.Items) != 2 || arxivRun.AIReview["2404.00001"] == "" || arxivRun.Notice == "" {
		t.Fatalf("arxiv BuildRun failed: %+v, err=%v", arxivRun, err)
	}
	if _, err := BuildRun(context.Background(), Options{Query: "neutrinos", Source: "arxiv", TopK: 5}, sources, State{}, Dependencies{}); err == nil {
		t.Fatal("expected error when arxiv Search dependency is nil")
	}
}
