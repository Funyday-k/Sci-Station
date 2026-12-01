package mineru

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"scistation.local/desktop/internal/research"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func jsonResp(code int, body string) *http.Response {
	return &http.Response{StatusCode: code, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body))}
}

func buildMinimalPDF(line string) []byte {
	text := "BT /F1 18 Tf 20 140 Td (" + line + ") Tj ET\n"
	objects := []string{
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 450 250] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
		fmt.Sprintf("<< /Length %d >>\nstream\n%sendstream", len(text), text),
	}
	var pdf bytes.Buffer
	pdf.WriteString("%PDF-1.4\n")
	offsets := make([]int, 0, len(objects))
	for i, obj := range objects {
		offsets = append(offsets, pdf.Len())
		fmt.Fprintf(&pdf, "%d 0 obj\n%s\nendobj\n", i+1, obj)
	}
	xref := pdf.Len()
	fmt.Fprintf(&pdf, "xref\n0 %d\n0000000000 65535 f \n", len(objects)+1)
	for _, offset := range offsets {
		fmt.Fprintf(&pdf, "%010d 00000 n \n", offset)
	}
	fmt.Fprintf(&pdf, "trailer\n<< /Root 1 0 R /Size %d >>\nstartxref\n%d\n%%%%EOF\n", len(objects)+1, xref)
	return pdf.Bytes()
}

func minerPaperFixture(t *testing.T, dir string) (*research.Service, research.Paper, []byte) {
	t.Helper()
	lab, err := research.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	pdf := buildMinimalPDF("MinerU fixture body")
	var upload bytes.Buffer
	form := multipart.NewWriter(&upload)
	part, err := form.CreateFormFile("file", "sample.pdf")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(pdf); err != nil {
		t.Fatal(err)
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/research/papers", &upload)
	req.Header.Set("Content-Type", form.FormDataContentType())
	rec := httptest.NewRecorder()
	lab.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("upload failed %d %s", rec.Code, rec.Body.String())
	}
	var paper research.Paper
	if err := json.Unmarshal(rec.Body.Bytes(), &paper); err != nil {
		t.Fatal(err)
	}
	return lab, paper, pdf
}

func buildTestZip(t *testing.T, markdown string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.Create("full.md")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write([]byte(markdown)); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestClientHelpersAndCallAPI(t *testing.T) {
	idA := SourceID("paper-1", "abc")
	idB := SourceID("paper-1", "def")
	if len(idA) != 32 || idA == idB {
		t.Fatalf("unexpected SourceIDs: %q vs %q", idA, idB)
	}
	if !ValidToken("abc-123") || ValidToken("") || ValidToken("bad token") || ValidToken(strings.Repeat("a", 4097)) {
		t.Fatal("ValidToken failed boundary checks")
	}
	for _, good := range []string{"https://mineru.net/file.zip", "https://cdn.aliyuncs.com/out.zip", "https://sub.amazonaws.com/x"} {
		if !TrustedFileURL(good) {
			t.Fatalf("expected trusted URL %q", good)
		}
	}
	for _, bad := range []string{"http://mineru.net/x", "https://user@mineru.net/x", "https://mineru.net:8443/x", "https://evil.example/x"} {
		if TrustedFileURL(bad) {
			t.Fatalf("expected untrusted URL %q", bad)
		}
	}

	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Authorization") != "Bearer tok" {
			t.Fatalf("missing bearer token")
		}
		switch r.URL.Path {
		case "/api/v4/reject":
			return jsonResp(http.StatusUnauthorized, "unauthorized"), nil
		case "/api/v4/server-err":
			return jsonResp(http.StatusBadGateway, "gateway"), nil
		case "/api/v4/bad-json":
			return jsonResp(http.StatusOK, "{broken"), nil
		case "/api/v4/nonzero":
			return jsonResp(http.StatusOK, `{"code":42,"msg":"fail"}`), nil
		default:
			return jsonResp(http.StatusOK, `{"code":0,"data":{"batch_id":"b1","extract_result":[{"data_id":"src","state":"done"}]}}`), nil
		}
	})}

	var rej RejectionError
	if _, err := CallAPI(context.Background(), client, "tok", http.MethodGet, "reject", nil); !errors.As(err, &rej) {
		t.Fatalf("expected RejectionError, got %v", err)
	}
	if _, err := CallAPI(context.Background(), client, "tok", http.MethodGet, "server-err", nil); err == nil || errors.As(err, &rej) {
		t.Fatalf("expected non-rejection error, got %v", err)
	}
	if _, err := CallAPI(context.Background(), client, "tok", http.MethodGet, "bad-json", nil); err == nil {
		t.Fatal("expected JSON decode error")
	}
	if _, err := CallAPI(context.Background(), client, "tok", http.MethodGet, "nonzero", nil); err == nil {
		t.Fatal("expected non-zero code error")
	}
	rep, err := CallAPI(context.Background(), client, "tok", http.MethodPost, "ok", map[string]string{"a": "b"})
	if err != nil || rep.StateForSource("src") != "done" || rep.StateForSource("other") != "" {
		t.Fatalf("unexpected reply: %+v, err=%v", rep, err)
	}
}

func TestCoordinatorStartStatusAndSaveResult(t *testing.T) {
	lab, paper, pdf := minerPaperFixture(t, t.TempDir())
	sourceID := SourceID(paper.ID, paper.FileSHA256)
	zipBytes := buildTestZip(t, "# Title\n\nConverted body text.\n")

	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v4/file-urls/batch":
			return jsonResp(http.StatusOK, `{"code":0,"data":{"batch_id":"batch-1","file_urls":["https://cdn.mineru.net/upload"]}}`), nil
		case r.Method == http.MethodPut && r.URL.Host == "cdn.mineru.net":
			got, _ := io.ReadAll(r.Body)
			if !bytes.Equal(got, pdf) {
				t.Fatalf("uploaded PDF mismatch")
			}
			return jsonResp(http.StatusOK, ""), nil
		case r.Method == http.MethodGet && r.URL.Path == "/api/v4/extract-results/batch/batch-1":
			return jsonResp(http.StatusOK, fmt.Sprintf(`{"code":0,"data":{"extract_result":[{"data_id":%q,"state":"done","full_zip_url":"https://cdn.mineru.net/out.zip"}]}}`, sourceID)), nil
		case r.Method == http.MethodGet && r.URL.Path == "/api/v4/extract-results/batch/batch-failed":
			return jsonResp(http.StatusOK, fmt.Sprintf(`{"code":0,"data":{"extract_result":[{"data_id":%q,"state":"failed"}]}}`, sourceID)), nil
		case r.Method == http.MethodGet && r.URL.Path == "/api/v4/extract-results/batch/batch-untrusted":
			return jsonResp(http.StatusOK, fmt.Sprintf(`{"code":0,"data":{"extract_result":[{"data_id":%q,"state":"done","full_zip_url":"https://evil.example/out.zip"}]}}`, sourceID)), nil
		case r.Method == http.MethodGet && r.URL.Host == "cdn.mineru.net" && r.URL.Path == "/out.zip":
			return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(zipBytes))}, nil
		default:
			return nil, fmt.Errorf("unexpected request %s %s", r.Method, r.URL.String())
		}
	})}

	var coord Coordinator
	started := coord.Start(context.Background(), client, lab, paper, "tok", "", "")
	if started.Status != http.StatusCreated {
		t.Fatalf("Start status = %d (%s / %+v)", started.Status, started.Error, started.Body)
	}

	statusOut := coord.StatusOrResult(context.Background(), client, lab, paper, "tok", "batch-1", false, false, false, 0, "", "")
	if statusOut.Status != http.StatusOK {
		t.Fatalf("StatusOrResult status = %d (%s)", statusOut.Status, statusOut.Error)
	}

	failedOut := coord.StatusOrResult(context.Background(), client, lab, paper, "tok", "batch-failed", false, false, false, 0, "", "")
	if failedOut.Status != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 on failed conversion, got %d", failedOut.Status)
	}

	untrustedOut := coord.StatusOrResult(context.Background(), client, lab, paper, "tok", "batch-untrusted", true, false, false, 0, "", "")
	if untrustedOut.Status != http.StatusBadGateway {
		t.Fatalf("expected 502 on untrusted zip URL, got %d", untrustedOut.Status)
	}

	zipOut := coord.StatusOrResult(context.Background(), client, lab, paper, "tok", "batch-1", true, true, false, 0, "", "")
	if zipOut.Status != http.StatusOK || !bytes.Equal(zipOut.Zip, zipBytes) {
		t.Fatalf("zip download mismatch: status=%d len=%d", zipOut.Status, len(zipOut.Zip))
	}

	previewOut := coord.StatusOrResult(context.Background(), client, lab, paper, "tok", "batch-1", true, false, false, 0, "", "")
	if previewOut.Status != http.StatusOK {
		t.Fatalf("preview failed: %d %s", previewOut.Status, previewOut.Error)
	}
	md := "# Title\n\nConverted body text.\n"
	sum := sha256.Sum256([]byte(md))
	mdHash := hex.EncodeToString(sum[:])

	mismatchOut := coord.StatusOrResult(context.Background(), client, lab, paper, "tok", "batch-1", true, false, true, paper.Revision, "wrong-hash", "")
	if mismatchOut.Status != http.StatusConflict {
		t.Fatalf("expected 409 on hash mismatch, got %d", mismatchOut.Status)
	}

	// Empty assets hash matches zero-asset zip output; check research.ReadMinerMarkdown value.
	parsed, err := research.ReadMinerMarkdown(zipBytes)
	if err != nil {
		t.Fatal(err)
	}
	saveOut := coord.StatusOrResult(context.Background(), client, lab, paper, "tok", "batch-1", true, false, true, paper.Revision, mdHash, parsed.AssetsHash)
	if saveOut.Status != http.StatusOK {
		t.Fatalf("saveSource failed: status=%d err=%s", saveOut.Status, saveOut.Error)
	}
}

func TestCoordinatorRecoveryAndErrorPaths(t *testing.T) {
	lab, paper, _ := minerPaperFixture(t, t.TempDir())
	sourceID := SourceID(paper.ID, paper.FileSHA256)

	var coord Coordinator
	mode := "reject-create"
	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v4/file-urls/batch":
			switch mode {
			case "reject-create":
				return jsonResp(http.StatusUnauthorized, "unauthorized"), nil
			case "bad-batch":
				return jsonResp(http.StatusOK, `{"code":0,"data":{"batch_id":""}}`), nil
			case "put-403":
				return jsonResp(http.StatusOK, `{"code":0,"data":{"batch_id":"batch-put-err","file_urls":["https://cdn.mineru.net/upload"]}}`), nil
			default:
				return jsonResp(http.StatusOK, `{"code":0,"data":{"batch_id":"batch-lost","file_urls":["https://cdn.mineru.net/upload"]}}`), nil
			}
		case r.Method == http.MethodPut:
			if mode == "put-403" {
				return jsonResp(http.StatusForbidden, "expired"), nil
			}
			return nil, errors.New("lost put")
		case r.Method == http.MethodGet && r.URL.Path == "/api/v4/extract-results/batch/batch-lost":
			return jsonResp(http.StatusOK, fmt.Sprintf(`{"code":0,"data":{"extract_result":[{"data_id":%q,"state":"running"}]}}`, sourceID)), nil
		case r.Method == http.MethodGet && r.URL.Path == "/api/v4/extract-results/batch/batch-manual":
			return jsonResp(http.StatusOK, fmt.Sprintf(`{"code":0,"data":{"extract_result":[{"data_id":%q,"state":"pending"}]}}`, sourceID)), nil
		case r.Method == http.MethodGet && r.URL.Path == "/api/v4/extract-results/batch/batch-put-err":
			return jsonResp(http.StatusOK, fmt.Sprintf(`{"code":0,"data":{"extract_result":[{"data_id":%q,"state":"done","full_zip_url":"https://cdn.mineru.net/missing.zip"}]}}`, sourceID)), nil
		case r.Method == http.MethodGet && r.URL.Path == "/missing.zip":
			return jsonResp(http.StatusNotFound, "missing"), nil
		default:
			return nil, fmt.Errorf("unexpected %s %s", r.Method, r.URL.String())
		}
	})}

	if out := coord.Start(context.Background(), client, lab, paper, "tok", "", ""); out.Status != http.StatusBadGateway {
		t.Fatalf("expected 502 on rejected create, got %d", out.Status)
	}
	mode = "bad-batch"
	if out := coord.Start(context.Background(), client, lab, paper, "tok", "", ""); out.Status != http.StatusBadGateway {
		t.Fatalf("expected 502 on invalid batch ID, got %d", out.Status)
	}
	// Recover from creating state, then fail PUT with 403 -> 202 Accepted.
	creatingConflict := coord.Start(context.Background(), client, lab, paper, "tok", "", "")
	if creatingConflict.Status != http.StatusConflict {
		t.Fatalf("expected 409 on creating conflict, got %d", creatingConflict.Status)
	}
	attempt := creatingConflict.Body.(map[string]string)["recovery"]
	mode = "put-403"
	if out := coord.Start(context.Background(), client, lab, paper, "tok", "", attempt); out.Status != http.StatusAccepted {
		t.Fatalf("expected 202 on PUT 403, got %d (%s)", out.Status, out.Error)
	}
	// Polling status records batch and handles non-200 ZIP download.
	if out := coord.StatusOrResult(context.Background(), client, lab, paper, "tok", "batch-manual", false, false, false, 0, "", ""); out.Status != http.StatusOK {
		t.Fatalf("expected 200 on pending status, got %d", out.Status)
	}
	if out := coord.StatusOrResult(context.Background(), client, lab, paper, "tok", "batch-put-err", true, false, false, 0, "", ""); out.Status != http.StatusBadGateway {
		t.Fatalf("expected 502 on 404 zip download, got %d", out.Status)
	}
	// Recovering a supplied batch number transitions cleanly.
	if out := coord.Start(context.Background(), client, lab, paper, "tok", "batch-manual", ""); out.Status != http.StatusOK {
		t.Fatalf("expected 200 for supplied batch, got %d (%s)", out.Status, out.Error)
	}

	// Batch state with remote failure returns 409 recovery prompt; confirming restarts upload.
	var coord2 Coordinator
	lab2, paper2, _ := minerPaperFixture(t, t.TempDir())
	src2 := SourceID(paper2.ID, paper2.FileSHA256)
	remoteBatchState := "waiting-file"
	client2 := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v4/file-urls/batch":
			return jsonResp(http.StatusOK, `{"code":0,"data":{"batch_id":"b2","file_urls":["https://cdn.mineru.net/u2"]}}`), nil
		case r.Method == http.MethodPut:
			return jsonResp(http.StatusForbidden, "expired"), nil
		case r.Method == http.MethodGet && r.URL.Path == "/api/v4/extract-results/batch/b2":
			return jsonResp(http.StatusOK, fmt.Sprintf(`{"code":0,"data":{"extract_result":[{"data_id":%q,"state":%q}]}}`, src2, remoteBatchState)), nil
		default:
			return nil, fmt.Errorf("unexpected %s %s", r.Method, r.URL.String())
		}
	})}
	if out := coord2.Start(context.Background(), client2, lab2, paper2, "tok", "", ""); out.Status != http.StatusAccepted {
		t.Fatalf("expected 202, got %d", out.Status)
	}
	if out := coord2.Start(context.Background(), client2, lab2, paper2, "tok", "", ""); out.Status != http.StatusConflict {
		t.Fatalf("expected 409 for lost uploadURL, got %d", out.Status)
	}
	remoteBatchState = "failed"
	if out := coord2.Start(context.Background(), client2, lab2, paper2, "tok", "", ""); out.Status != http.StatusConflict {
		t.Fatalf("expected 409 for failed remote batch, got %d", out.Status)
	}

	// safeClient avoids http.DefaultClient (disables proxy and redirects); Coordinator guards nil lab.
	sc := safeClient(nil)
	tr, ok := sc.Transport.(*http.Transport)
	if !ok || tr.Proxy != nil {
		t.Fatalf("expected cloned transport with Proxy == nil, got %+v", sc.Transport)
	}
	if err := sc.CheckRedirect(&http.Request{}, nil); !errors.Is(err, http.ErrUseLastResponse) {
		t.Fatalf("expected ErrUseLastResponse from CheckRedirect, got %v", err)
	}
	if out := coord2.Start(context.Background(), nil, nil, paper2, "tok", "", ""); out.Status != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 for Start with nil lab, got %d", out.Status)
	}
	if out := coord2.StatusOrResult(context.Background(), nil, nil, paper2, "tok", "b2", false, false, false, 0, "", ""); out.Status != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 for StatusOrResult with nil lab, got %d", out.Status)
	}
}
