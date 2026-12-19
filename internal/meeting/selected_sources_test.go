package meeting

import (
	"context"
	"strings"
	"testing"
)

func TestSeparateRoundtableExcerptsReachModel(t *testing.T) {
	e, _ := engine(t, func(context.Context, string, string, string, string) (string, error) {
		t.Fatal("preparing sources must not start a model")
		return "", nil
	})
	s := &Session{}
	sources := []string{"BACKGROUND" + strings.Repeat("a", 2100), "FIRST" + strings.Repeat("x", 4000), "LAST"}
	var ids []string
	for _, content := range sources {
		m, err := e.StoreMaterial("roundtable-context.txt", strings.NewReader(content))
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, m.ID)
	}
	selected, err := e.bindMaterials(s, ids)
	if err != nil {
		t.Fatal(err)
	}
	records := s.promptMaterials(selected)
	if len(records) != len(sources) {
		t.Fatalf("got %d sources", len(records))
	}
	for i, prefix := range []string{"BACKGROUND", "FIRST", "LAST"} {
		if records[i].ID != ids[i] || !strings.HasPrefix(records[i].Excerpt, prefix) {
			t.Fatalf("missing source %s", prefix)
		}
	}
}
