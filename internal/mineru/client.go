// Package mineru implements the MinerU PDF conversion API client and submission state machine.
package mineru

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
)

// ResultItem describes one paper entry inside a MinerU batch status response.
type ResultItem struct {
	DataID string `json:"data_id"`
	Name   string `json:"file_name"`
	State  string `json:"state"`
	ZipURL string `json:"full_zip_url"`
}

// Reply is the JSON envelope returned by MinerU v4 batch endpoints.
type Reply struct {
	Code int    `json:"code"`
	Msg  string `json:"msg"`
	Data struct {
		Batch   string       `json:"batch_id"`
		Files   []string     `json:"file_urls"`
		Results []ResultItem `json:"extract_result"`
	} `json:"data"`
}

// StateForSource returns the remote conversion state matching sourceID.
func (r Reply) StateForSource(sourceID string) string {
	for _, item := range r.Data.Results {
		if item.DataID == sourceID {
			return item.State
		}
	}
	return ""
}

// RejectionError identifies HTTP responses that explicitly reject the request.
// Provider error codes with undocumented commit semantics leave the submission unresolved.
type RejectionError struct{ error }

// ValidToken reports whether token contains only printable ASCII within length bounds.
func ValidToken(token string) bool {
	return len(token) > 0 && len(token) <= 4096 && strings.IndexFunc(token, func(r rune) bool {
		return r < '!' || r > '~'
	}) == -1
}

// SourceID derives the deterministic provider data_id bound to a paper and its PDF SHA-256.
func SourceID(paperID, hash string) string {
	sum := sha256.Sum256([]byte("sci-station/mineru/v1/" + paperID + "/" + hash))
	return fmt.Sprintf("%x", sum[:16])
}

// TrustedFileURL checks that raw points to an HTTPS MinerU or approved storage origin.
func TrustedFileURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" {
		return false
	}
	for _, suffix := range []string{"mineru.net", "aliyuncs.com", "openxlab.org.cn", "openxlab.com", "amazonaws.com", "mineru.org.cn"} {
		if u.Hostname() == suffix || strings.HasSuffix(u.Hostname(), "."+suffix) {
			return true
		}
	}
	return false
}

var defaultHTTPClient = func() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	return &http.Client{
		Transport:     transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}()

func safeClient(client *http.Client) *http.Client {
	if client != nil {
		return client
	}
	return defaultHTTPClient
}

// CallAPI performs a MinerU API v4 request. Only requests to the fixed API origin carry the token.
func CallAPI(ctx context.Context, client *http.Client, token, method, suffix string, in any) (Reply, error) {
	var result Reply
	client = safeClient(client)
	var reader io.Reader
	if in != nil {
		b, err := json.Marshal(in)
		if err != nil {
			return result, err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, "https://mineru.net/api/v4/"+suffix, reader)
	if err != nil {
		return result, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return result, errors.New("无法连接 MinerU")
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		err := fmt.Errorf("MinerU 返回 HTTP %d", res.StatusCode)
		switch res.StatusCode {
		case http.StatusBadRequest, http.StatusUnauthorized, http.StatusForbidden, http.StatusRequestEntityTooLarge, http.StatusUnprocessableEntity, http.StatusTooManyRequests:
			return result, RejectionError{err}
		}
		return result, err
	}
	if err = json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&result); err != nil {
		return result, errors.New("MinerU 的响应无法解析")
	}
	if result.Code != 0 {
		return result, fmt.Errorf("MinerU 返回错误码 %d", result.Code)
	}
	return result, nil
}
