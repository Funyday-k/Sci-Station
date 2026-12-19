package desktop

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"scistation.local/desktop/internal/research"
)

func TestModelFavoritesEndpoint(t *testing.T) {
	const (
		host = "http://127.0.0.1:18765"
		path = "/api/studio/model-favorites"
	)
	dir := t.TempDir()
	newAPI := func(dir string, port int) http.Handler {
		t.Helper()
		service, err := research.New(filepath.Join(dir, "research"))
		if err != nil {
			t.Fatal(err)
		}
		return (&apiServer{research: service}).serve(port)
	}
	api := newAPI(dir, 18765)
	request := func(handler http.Handler, address, method, body, marker, origin string, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, address+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(localRequestHeader, marker)
		req.Header.Set("Origin", origin)
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, req)
		if recorder.Code != status {
			t.Fatalf("%s: got %d, want %d: %s", method, recorder.Code, status, recorder.Body.String())
		}
		return recorder
	}
	assertIDs := func(response *httptest.ResponseRecorder, want ...string) {
		t.Helper()
		var got modelFavoritesResponse
		if err := json.Unmarshal(response.Body.Bytes(), &got); err != nil || got.ModelIDs == nil || !slices.Equal(got.ModelIDs, want) {
			t.Fatalf("got %v, want %v: %v", got.ModelIDs, want, err)
		}
	}
	request(api, host, http.MethodGet, "", "", host, http.StatusForbidden)
	request(api, host, http.MethodGet, "", "1", "http://localhost:18765", http.StatusForbidden)
	request(api, host, http.MethodPost, `{"model_id":"x","favorite":true}`, "", host, http.StatusForbidden)
	request(api, host, http.MethodHead, "", "1", host, http.StatusMethodNotAllowed)
	assertIDs(request(api, host, http.MethodGet, "", "1", "", http.StatusOK))

	for _, body := range []string{
		`null`, `{}`, `{"model_id":null,"favorite":true}`, `{"model_id":"x","favorite":null}`,
		`{"model_id":"x","favorite":"true"}`, `{"model_id":"x","favorite":true,"model_ids":[]}`,
		`{"model_id":"x","favorite":true} {}`, `{"model_id":"x","favorite":true}` + strings.Repeat(" ", 8<<10),
	} {
		request(api, host, http.MethodPost, body, "1", host, http.StatusBadRequest)
	}

	local := strings.Repeat("L", 128)
	external := "external-magpie/" + strings.Repeat("é", 256)
	post := func(id string, favorite bool, status int) *httptest.ResponseRecorder {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"model_id": id, "favorite": favorite})
		return request(api, host, http.MethodPost, string(body), "1", host, status)
	}
	for _, invalid := range []string{local + "X", external + "x", "external-magpie/", "bad id", "external-magpie/a\tb", "local\\path",
		"external-magpie/sk-" + strings.Repeat("a", 20),
	} {
		post(invalid, true, http.StatusBadRequest)
	}
	// No provider router is configured in this fixture. Favorites use only the preference store.
	assertIDs(post(local, true, http.StatusOK), local)
	assertIDs(post(external, true, http.StatusOK), local, external)
	assertIDs(post(external, true, http.StatusOK), local, external)

	reopened := newAPI(dir, 18885)
	assertIDs(request(reopened, "http://localhost:18885", http.MethodGet, "", "1", "http://localhost:18885", http.StatusOK), local, external)
	assertIDs(request(newAPI(t.TempDir(), 18765), host, http.MethodGet, "", "1", host, http.StatusOK))
	assertIDs(post(local, false, http.StatusOK), external)
	assertIDs(post(local, false, http.StatusOK), external)
	assertIDs(post(external, false, http.StatusOK))
}
