package desktop

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"scistation.local/desktop/internal/knowledge"
	"scistation.local/desktop/internal/research"
)

const knowledgeFixtureID = "10254a1b-bd04-455d-a060-096571eeba88"

type knowledgeHTTPFixture struct {
	*workspaceInstance
	requests context.Context
	handler  http.Handler
}

const knowledgeFixtureHost = "http://127.0.0.1:8765"

func openKnowledgeHTTPFixture(t *testing.T, dir string) *knowledgeHTTPFixture {
	t.Helper()
	dir, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatal(err)
	}
	binding, err := folderIdentity(dir)
	if err != nil {
		t.Fatal(err)
	}
	if binding.Marker == 0 {
		if err := markNewRoot(dir); err != nil {
			t.Fatal(err)
		}
		binding, err = folderIdentity(dir)
		if err != nil {
			t.Fatal(err)
		}
	}
	service, err := research.New(filepath.Join(dir, "research"))
	if err != nil {
		t.Fatal(err)
	}
	api := &apiServer{workspaceDir: dir, research: service}
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	return &knowledgeHTTPFixture{
		workspaceInstance: &workspaceInstance{api: api, close: cancel, cancelRequests: cancel},
		requests:          research.WithKnowledgeWorkspaceCheck(ctx, func() error { return api.checkWorkspace(ctx, binding) }),
		handler:           api.serve(8765),
	}
}

func knowledgeRequest(t *testing.T, instance *knowledgeHTTPFixture, method, path string, input any, status int) []byte {
	t.Helper()
	var body io.Reader
	if input != nil {
		data, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		body = bytes.NewReader(data)
	}
	req := httptest.NewRequestWithContext(instance.requests, method, knowledgeFixtureHost+path, body)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(localRequestHeader, "1")
	response := httptest.NewRecorder()
	instance.handler.ServeHTTP(response, req)
	if response.Code != status {
		t.Fatalf("%s %s: got %d, want %d: %s", method, path, response.Code, status, response.Body)
	}
	return response.Body.Bytes()
}

func knowledgeOperation(n int) string {
	return fmt.Sprintf("9235e6cf-bf20-4ba8-839e-%012x", n)
}

func knowledgeFixtureAtom(t *testing.T, project research.Project) (string, string, []byte) {
	t.Helper()
	evidence := []byte("First line.\r\nAn observation under lab conditions.\r\n")
	file := filepath.Join(project.Path, "fixture.md")
	if err := os.WriteFile(file, evidence, 0600); err != nil {
		t.Fatal(err)
	}
	raw := fmt.Sprintf(`---
schema_version: 1
id: %s
kind: claim
title: A fixture observation
aliases: [fixture]
created_at: "2026-12-03T08:00:00Z"
updated_at: "2026-12-03T08:00:00Z"
provenance: {origin: manual}
claim_origin: source_statement
sources:
- representation: markdown
  path: workspaces/%s/fixture.md
  sha256: %s
  locator: {start_line: 2, end_line: 2}
---
An observation under lab conditions.
`, knowledgeFixtureID, project.ID, knowledge.ByteDigest(evidence))
	return raw, file, evidence
}

func newKnowledgeProject(t *testing.T, instance *knowledgeHTTPFixture, name string) research.Project {
	t.Helper()
	return scienceWorkflowDecode[research.Project](t, knowledgeRequest(t, instance, http.MethodPost,
		"/api/research/projects", map[string]string{"name": name}, http.StatusCreated))
}

func writeKnowledgeDraft(t *testing.T, instance *knowledgeHTTPFixture, projectID, raw string) knowledge.Entry {
	t.Helper()
	return scienceWorkflowDecode[knowledge.Entry](t, knowledgeRequest(t, instance, http.MethodPost,
		knowledgeAPIPath+"drafts?project="+projectID, map[string]string{
			"operation_id": knowledgeOperation(1), "format": "markdown", "raw": raw,
		}, http.StatusCreated))
}

func TestKnowledgeHTTPReviewRecoveryAndProjection(t *testing.T) {
	dir := t.TempDir()
	instance := openKnowledgeHTTPFixture(t, dir)
	owner := newKnowledgeProject(t, instance, "Knowledge fixture owner")
	other := newKnowledgeProject(t, instance, "Knowledge fixture unrelated project")
	scope := "?project=" + owner.ID
	recordRoute := "records/" + knowledgeFixtureID
	call := func(method, path string, input any, status int) []byte {
		return knowledgeRequest(t, instance, method, knowledgeAPIPath+path+scope, input, status)
	}
	if rows := scienceWorkflowDecode[[]knowledge.Entry](t, call(http.MethodGet, "records", nil, 200)); rows == nil || len(rows) != 0 {
		t.Fatalf("empty collection must be an empty array: %+v", rows)
	}
	for _, name := range []string{"knowledge", ".sci-station"} {
		if _, err := os.Stat(filepath.Join(dir, "research", name)); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("initial list created %s: %v", name, err)
		}
	}
	raw, evidencePath, evidence := knowledgeFixtureAtom(t, owner)
	draft := writeKnowledgeDraft(t, instance, owner.ID, raw)
	if draft.Status != "draft" || draft.Record.ID() != knowledgeFixtureID || draft.ByteSHA256 == "" {
		t.Fatalf("unexpected draft: %+v", draft)
	}
	knowledgeRequest(t, instance, http.MethodGet, knowledgeAPIPath+recordRoute+"?project="+other.ID, nil, 404)
	if rows := scienceWorkflowDecode[[]knowledge.Entry](t, knowledgeRequest(t, instance, http.MethodGet,
		knowledgeAPIPath+"records?project="+other.ID, nil, 200)); len(rows) != 0 {
		t.Fatalf("unrelated project saw protected entries: %+v", rows)
	}
	input := map[string]string{"operation_id": knowledgeOperation(2), "id": knowledgeFixtureID, "expected_byte_sha256": draft.ByteSHA256}
	preview := scienceWorkflowDecode[knowledge.Proposal](t, call(http.MethodPost, "review/preview", input, 200))
	if preview.OperationID != input["operation_id"] || preview.Record.ID() != knowledgeFixtureID || preview.RevisionID == "" {
		t.Fatalf("invalid preview: %+v", preview)
	}
	call(http.MethodPost, "review/reject", map[string]string{"operation_id": preview.OperationID}, 204)
	if current := scienceWorkflowDecode[knowledge.Entry](t, call(http.MethodGet, recordRoute, nil, 200)); current.Status != "draft" || current.ByteSHA256 != draft.ByteSHA256 {
		t.Fatalf("refusal changed the draft: %+v", current)
	}
	input["operation_id"] = knowledgeOperation(3)
	preview = scienceWorkflowDecode[knowledge.Proposal](t, call(http.MethodPost, "review/preview", input, 200))
	input["payload_sha256"] = preview.PayloadSHA256
	input["reviewer"] = "Knowledge fixture reviewer"
	accepted := scienceWorkflowDecode[knowledge.Entry](t, call(http.MethodPost, "review/accept", input, 200))
	if accepted.Status != "accepted" || accepted.PayloadSHA256 != preview.PayloadSHA256 {
		t.Fatalf("acceptance does not match its preview: %+v", accepted)
	}
	if rows := scienceWorkflowDecode[[]knowledge.Entry](t, knowledgeRequest(t, instance, http.MethodGet,
		knowledgeAPIPath+"lookup"+scope+"&alias=fixture", nil, 200)); len(rows) != 1 || rows[0].Record.ID() != knowledgeFixtureID {
		t.Fatalf("alias lookup returned %+v", rows)
	}
	if rows := scienceWorkflowDecode[[]knowledge.Entry](t, knowledgeRequest(t, instance, http.MethodGet,
		knowledgeAPIPath+"lookup?project="+other.ID+"&alias=fixture", nil, 200)); len(rows) != 0 {
		t.Fatalf("unrelated alias result: %+v", rows)
	}
	if result := scienceWorkflowDecode[map[string]int](t, call(http.MethodPost, "rebuild", struct{}{}, 200)); result["records"] != 1 {
		t.Fatalf("rebuild returned %+v", result)
	}
	if current, err := os.ReadFile(evidencePath); err != nil || !bytes.Equal(current, evidence) {
		t.Fatalf("rebuild changed its source bytes: %q, %v", current, err)
	}
	var token string
	for _, recovery := range scienceWorkflowDecode[[]knowledge.Recovery](t, call(http.MethodGet, "recoveries", nil, 200)) {
		if recovery.OpID == preview.OperationID {
			token = recovery.PreviewToken
			if recovery.RevisionID != preview.RevisionID || recovery.DiskBytes <= 0 {
				t.Fatalf("incomplete cleanup preview: %+v", recovery)
			}
		}
	}
	if token == "" {
		t.Fatal("acceptance did not expose a cleanup preview")
	}
	call(http.MethodPost, "recovery/reconcile", map[string]string{"operation_id": preview.OperationID, "preview_token": token}, 409)
	call(http.MethodPost, "recovery/cleanup", map[string]string{"operation_id": preview.OperationID, "preview_token": "stale"}, 409)
	call(http.MethodPost, "recovery/cleanup", map[string]string{"operation_id": preview.OperationID, "preview_token": token}, 204)
	historyRoute := recordRoute + "/history/" + preview.RevisionID
	if prior := scienceWorkflowDecode[knowledge.Entry](t, call(http.MethodGet, historyRoute, nil, 200)); prior.PayloadSHA256 != preview.PayloadSHA256 {
		t.Fatalf("cleanup did not preserve accepted history: %+v", prior)
	}
	knowledgeRequest(t, instance, http.MethodGet, knowledgeAPIPath+historyRoute+"?project="+other.ID, nil, 404)
	input = map[string]string{"operation_id": knowledgeOperation(4), "id": knowledgeFixtureID, "expected_byte_sha256": accepted.ByteSHA256}
	archived := scienceWorkflowDecode[knowledge.Entry](t, call(http.MethodPost, "archive", input, 200))
	if archived.Status != "archived" {
		t.Fatalf("unexpected archive status %q", archived.Status)
	}
	call(http.MethodGet, recordRoute+"/history", nil, 200)
	input["operation_id"], input["expected_byte_sha256"] = knowledgeOperation(5), archived.ByteSHA256
	restored := scienceWorkflowDecode[knowledge.Entry](t, call(http.MethodPost, "restore", input, 200))
	if restored.Status != "accepted" {
		t.Fatalf("unexpected restore status %q", restored.Status)
	}
	if err := os.Remove(filepath.Join(dir, "research", filepath.FromSlash(restored.Path))); err != nil {
		t.Fatal(err)
	}
	parents := scienceWorkflowDecode[[]knowledge.Entry](t, call(http.MethodGet, recordRoute+"/review-parents", nil, 200))
	if len(parents) != 1 || parents[0].PayloadSHA256 != preview.PayloadSHA256 {
		t.Fatalf("unexpected recovery parents: %+v", parents)
	}
	recoveryPreview := scienceWorkflowDecode[knowledge.Proposal](t, call(http.MethodPost, "review/preview", map[string]string{
		"operation_id": knowledgeOperation(6), "id": knowledgeFixtureID, "parent_revision_id": preview.RevisionID,
	}, 200))
	if recoveryPreview.Record.Fields["parent_revision_id"] != preview.RevisionID || recoveryPreview.RevisionID == preview.RevisionID {
		t.Fatalf("recovery proposal did not preserve its history: %+v", recoveryPreview)
	}
}

func TestKnowledgeHTTPRequiresTrustAndCurrentScope(t *testing.T) {
	instance := openKnowledgeHTTPFixture(t, t.TempDir())
	project := newKnowledgeProject(t, instance, "Knowledge grant fixture")
	scope := "?project=" + project.ID
	endpoint := knowledgeAPIPath + "records"
	for _, test := range []struct {
		name, trust, origin, fetchSite string
	}{
		{name: "missing local header"},
		{name: "wrong local header value", trust: "01"},
		{name: "cross origin", trust: "1", origin: "http://localhost:4567"},
		{name: "cross-site request", trust: "1", fetchSite: "cross-site"},
	} {
		for _, route := range []struct{ method, path string }{
			{http.MethodGet, endpoint},
			{http.MethodPost, knowledgeAPIPath + "rebuild"},
		} {
			t.Run(test.name+"/"+route.method, func(t *testing.T) {
				var body io.Reader
				if route.method == http.MethodPost {
					body = bytes.NewBufferString("{}")
				}
				r := httptest.NewRequest(route.method, knowledgeFixtureHost+route.path+scope, body)
				if body != nil {
					r.Header.Set("Content-Type", "application/json")
				}
				if test.trust != "" {
					r.Header.Set(localRequestHeader, test.trust)
				}
				r.Header.Set("Origin", test.origin)
				r.Header.Set("Sec-Fetch-Site", test.fetchSite)
				w := httptest.NewRecorder()
				instance.handler.ServeHTTP(w, r)
				if w.Code != http.StatusForbidden {
					t.Fatalf("untrusted Knowledge request: %d %s", w.Code, w.Body)
				}
			})
		}
	}
	knowledgeRequest(t, instance, http.MethodGet, endpoint, nil, 400)
	knowledgeRequest(t, instance, http.MethodGet, endpoint+scope+"&project=other", nil, 400)
	knowledgeRequest(t, instance, http.MethodGet, endpoint+"?project=missing", nil, 403)
	graph := knowledgeFixtureHost + "/api/research/projects/" + project.ID + "/graph"
	for _, tc := range []struct {
		site   string
		status int
	}{{"same-origin", 200}, {"cross-site", 403}} {
		r := httptest.NewRequestWithContext(instance.requests, http.MethodGet, graph, nil)
		r.Header.Set("Sec-Fetch-Site", tc.site)
		w := httptest.NewRecorder()
		instance.handler.ServeHTTP(w, r)
		if w.Code != tc.status {
			t.Fatalf("graph request from %s: got %d, want %d: %s", tc.site, w.Code, tc.status, w.Body)
		}
	}
	raw, _, _ := knowledgeFixtureAtom(t, project)
	draft := writeKnowledgeDraft(t, instance, project.ID, raw)
	input := map[string]string{"operation_id": knowledgeOperation(2), "id": knowledgeFixtureID, "expected_byte_sha256": draft.ByteSHA256}
	preview := scienceWorkflowDecode[knowledge.Proposal](t, knowledgeRequest(t, instance, http.MethodPost, knowledgeAPIPath+"review/preview"+scope, input, 200))
	moduleRoute := "/api/research/modules" + scope
	setModule := func(enabled bool) {
		state := scienceWorkflowDecode[struct{ Revision string }](t, knowledgeRequest(t, instance, http.MethodGet, moduleRoute, nil, 200))
		knowledgeRequest(t, instance, http.MethodPatch, moduleRoute,
			map[string]any{"id": "citation-graph", "enabled": enabled, "action": "set", "revision": state.Revision}, 200)
	}
	input["payload_sha256"], input["reviewer"] = preview.PayloadSHA256, "The fixture reviewer"
	accept := knowledgeAPIPath + "review/accept" + scope
	setModule(false)
	knowledgeRequest(t, instance, http.MethodGet, endpoint+scope, nil, 403)
	knowledgeRequest(t, instance, http.MethodPost, accept, input, 403)
	setModule(true)
	knowledgeRequest(t, instance, http.MethodPost, accept, input, 409)
}

func TestKnowledgeDraftHTTPValidatesExactUnicode(t *testing.T) {
	instance := openKnowledgeHTTPFixture(t, t.TempDir())
	project := newKnowledgeProject(t, instance, "Knowledge Unicode fixture")
	raw, _, _ := knowledgeFixtureAtom(t, project)
	input, err := json.Marshal(map[string]string{
		"operation_id": knowledgeOperation(1), "format": "markdown", "raw": raw + "UNICODE_FIXTURE",
	})
	if err != nil {
		t.Fatal(err)
	}
	call := func(unicodeBytes []byte, status int) []byte {
		t.Helper()
		body := bytes.Replace(input, []byte("UNICODE_FIXTURE"), unicodeBytes, 1)
		endpoint := knowledgeFixtureHost + knowledgeAPIPath + "drafts?project=" + project.ID
		r := httptest.NewRequestWithContext(instance.requests, http.MethodPost, endpoint, bytes.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set(localRequestHeader, "1")
		w := httptest.NewRecorder()
		instance.handler.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("draft JSON bytes %q: got %d, want %d: %s", unicodeBytes, w.Code, status, w.Body)
		}
		return w.Body.Bytes()
	}
	for _, invalid := range [][]byte{[]byte(`\ud800`), []byte(`\udc00`), []byte(`\ud800\ud801`), {0xc0, 0x80}} {
		call(invalid, http.StatusBadRequest)
	}
	entry := scienceWorkflowDecode[knowledge.Entry](t, call([]byte(`\ud83d\ude00\ufffd\\ud800`), http.StatusCreated))
	if entry.Record.Body != "An observation under lab conditions.\n😀�\\ud800" {
		t.Fatalf("draft JSON changes decoded Markdown bytes: %q", entry.Record.Body)
	}
}

func TestKnowledgeWorkspaceSwitchInvalidatesPendingReview(t *testing.T) {
	dir := t.TempDir()
	original := openKnowledgeHTTPFixture(t, dir)
	session := rootSession{active: original.workspaceInstance}
	defer session.shutdown()
	project := newKnowledgeProject(t, original, "Knowledge workspace switch fixture")
	raw, _, _ := knowledgeFixtureAtom(t, project)
	draft := writeKnowledgeDraft(t, original, project.ID, raw)
	scope := "?project=" + project.ID
	input := map[string]string{"operation_id": knowledgeOperation(2), "id": knowledgeFixtureID, "expected_byte_sha256": draft.ByteSHA256}
	preview := scienceWorkflowDecode[knowledge.Proposal](t, knowledgeRequest(t, original, http.MethodPost, knowledgeAPIPath+"review/preview"+scope, input, 200))
	replacement := openKnowledgeHTTPFixture(t, t.TempDir())
	publish := func(*workspaceInstance) error { return nil }
	if err := session.switchTo(session.beginFor(original.api), func() (*workspaceInstance, error) {
		return replacement.workspaceInstance, nil
	}, publish); err != nil {
		t.Fatal(err)
	}
	input["payload_sha256"], input["reviewer"] = preview.PayloadSHA256, "The fixture reviewer"
	accept := knowledgeAPIPath + "review/accept" + scope
	knowledgeRequest(t, original, http.MethodPost, accept, input, 503)
	knowledgeRequest(t, replacement, http.MethodGet, knowledgeAPIPath+"records"+scope, nil, 403)
	session.draining.Wait()
	reopened := openKnowledgeHTTPFixture(t, dir)
	if err := session.switchTo(session.beginFor(replacement.api), func() (*workspaceInstance, error) {
		return reopened.workspaceInstance, nil
	}, publish); err != nil {
		t.Fatal(err)
	}
	knowledgeRequest(t, reopened, http.MethodPost, accept, input, 409)
	loaded := scienceWorkflowDecode[knowledge.Entry](t, knowledgeRequest(t, reopened, http.MethodGet,
		knowledgeAPIPath+"records/"+knowledgeFixtureID+scope, nil, 200))
	if loaded.Status != "draft" || loaded.ByteSHA256 != draft.ByteSHA256 {
		t.Fatalf("reopening changed the unapproved draft: %+v", loaded)
	}
}

func TestKnowledgeHTTPRechecksWorkspaceMarker(t *testing.T) {
	instance := openKnowledgeHTTPFixture(t, t.TempDir())
	project := newKnowledgeProject(t, instance, "Knowledge root marker fixture")
	endpoint := knowledgeAPIPath + "records?project=" + project.ID
	knowledgeRequest(t, instance, http.MethodGet, endpoint, nil, 200)
	marker := filepath.Join(instance.api.workspaceDir, rootMarker)
	if err := os.Rename(marker, marker+".previous"); err != nil {
		t.Fatal(err)
	}
	if err := markNewRoot(instance.api.workspaceDir); err != nil {
		t.Fatal(err)
	}
	knowledgeRequest(t, instance, http.MethodGet, endpoint, nil, 409)
}
