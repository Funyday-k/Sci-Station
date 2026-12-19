package research

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sync"
	"testing"
)

func TestModelFavoritesMergeAndPreserveInterface(t *testing.T) {
	dir := t.TempDir()
	service := newResearch(t, dir)
	file := filepath.Join(dir, interfaceSettingsFile)
	if ids, err := service.ModelFavorites(); err != nil || ids == nil || len(ids) != 0 {
		t.Fatalf("missing file returned %v, %v", ids, err)
	}
	if _, err := service.SetModelFavorite("external-magpie/missing", false); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(file); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a no-op created an interface file: %v", err)
	}
	if err := os.WriteFile(file, []byte(`{"version":1,"language":"system","extension":{"future":true}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if ids, err := service.ModelFavorites(); err != nil || ids == nil || len(ids) != 0 {
		t.Fatalf("legacy file returned %v, %v", ids, err)
	}
	const count = 12
	var writers sync.WaitGroup
	start := make(chan struct{})
	for i := range count {
		writers.Go(func() {
			<-start
			id := fmt.Sprintf("external-magpie/provider/Model-%d", i)
			if _, err := service.SetModelFavorite(id, true); err != nil {
				t.Errorf("save favorite %d: %v", i, err)
			}
		})
	}
	close(start)
	callResearch(t, service, http.MethodPatch, "/interface", map[string]string{"language": "en"}, http.StatusOK)
	writers.Wait()

	reopened := newResearch(t, dir)
	ids, err := reopened.ModelFavorites()
	if err != nil || len(ids) != count {
		t.Fatalf("reopened favorites: %v, %v", ids, err)
	}
	for i := range count {
		if !slices.Contains(ids, fmt.Sprintf("external-magpie/provider/Model-%d", i)) {
			t.Fatalf("concurrent change %d lost: %v", i, ids)
		}
	}
	var fields struct {
		Language  string
		Extension struct{ Future bool }
	}
	if err := json.Unmarshal(readModuleTestFile(t, file), &fields); err != nil || fields.Language != "en" || !fields.Extension.Future {
		t.Fatalf("another interface preference was lost: %+v, %v", fields, err)
	}
}

func TestModelFavoritesRejectCorruptOrOverfullCollection(t *testing.T) {
	dir := t.TempDir()
	service := newResearch(t, dir)
	file := filepath.Join(dir, interfaceSettingsFile)
	for _, corrupt := range []string{`null`, `["x","x"]`, `[""]`, `[null]`, `[1]`, `"x"`} {
		body := []byte(fmt.Sprintf(`{"version":1,"language":"en","favoriteModelIDs":%s}`, corrupt))
		if err := os.WriteFile(file, body, 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := service.ModelFavorites(); err == nil {
			t.Fatalf("accepted corrupt favorites %s", corrupt)
		}
		if _, err := service.SetModelFavorite("x", false); err == nil {
			t.Fatalf("overwrote corrupt favorites %s", corrupt)
		}
		if got := string(readModuleTestFile(t, file)); got != string(body) {
			t.Fatalf("previous preferences changed: %s", got)
		}
	}

	ids := make([]string, maxModelFavorites+1)
	for i := range ids {
		ids[i] = fmt.Sprintf("model-%d", i)
	}
	write := func(ids []string) {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"version": 1, "language": "en", modelFavoritesField: ids})
		if err := os.WriteFile(file, body, 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(ids)
	if _, err := service.ModelFavorites(); err == nil {
		t.Fatal("accepted a collection above the limit")
	}
	write(ids[:maxModelFavorites])
	if _, err := service.SetModelFavorite("model-0", true); err != nil {
		t.Fatalf("idempotent write at capacity failed: %v", err)
	}
	if _, err := service.SetModelFavorite("overflow", true); !errors.Is(err, ErrModelFavoritesFull) {
		t.Fatalf("collection limit returned %v", err)
	}
	if _, err := service.SetModelFavorite("model-0", false); err != nil {
		t.Fatal(err)
	}
	if got, err := service.SetModelFavorite("overflow", true); err != nil || len(got) != maxModelFavorites || !slices.Contains(got, "overflow") {
		t.Fatalf("did not make room for a new favorite: %d, %v", len(got), err)
	}
}

func TestModelFavoritesFailedWriteCanBeRetried(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("fixture requires POSIX directory permissions enforced for the test user")
	}
	dir := t.TempDir()
	service := newResearch(t, dir)
	file := filepath.Join(dir, interfaceSettingsFile)
	if _, err := service.SetModelFavorite("old", true); err != nil {
		t.Fatal(err)
	}
	before := string(readModuleTestFile(t, file))
	if err := os.Chmod(dir, 0500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0700) })
	if _, err := service.SetModelFavorite("new", true); err == nil {
		t.Fatal("favorite update unexpectedly succeeded on the read-only directory")
	}
	if got := string(readModuleTestFile(t, file)); got != before {
		t.Fatalf("failed write replaced valid preferences: %s", got)
	}
	if got, err := service.ModelFavorites(); err != nil || !slices.Equal(got, []string{"old"}) {
		t.Fatalf("failed write affected the live collection: %v, %v", got, err)
	}
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if got, err := service.SetModelFavorite("new", true); err != nil || !slices.Equal(got, []string{"old", "new"}) {
		t.Fatalf("retry returned %v, %v", got, err)
	}
}
