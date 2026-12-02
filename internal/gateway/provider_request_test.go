package gateway

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
)

func TestProviderWireRequests(t *testing.T) {
	const key = "fixture-slot-key"
	temp := 0.4
	msgs := []message{{Role: "system", Content: "Review carefully."}, {Role: "user", Content: "Inspect this."}}
	images := makeWireImages([]InputImage{{MaterialID: "figure-a", MIME: "image/png", Data: []byte("fixture preview data")}})
	cases := []struct {
		name, kind, protocol, base, model, path, effort string
		auth, value, query                              string
		stream                                          bool
		want                                            map[string]any
	}{
		{
			name: "OpenAI Responses", kind: "openai", protocol: "responses", base: "https://fixture.invalid/v1",
			model: "gpt-5-mini", path: "/v1/responses", effort: "medium", auth: "Authorization", value: "Bearer " + key, stream: true,
			want: map[string]any{"store": false, "instructions": "Review carefully.", "reasoning": map[string]any{"effort": "medium"}, "max_output_tokens": 4096.0},
		},
		{
			name: "OpenAI Chat", kind: "openai", protocol: "chat", base: "https://fixture.invalid/v1",
			model: "gpt-5-mini", path: "/v1/chat/completions", effort: "high", auth: "Authorization", value: "Bearer " + key, stream: true,
			want: map[string]any{"reasoning_effort": "high", "max_completion_tokens": 4096.0, "stream_options": map[string]any{"include_usage": true}},
		},
		{
			name: "DeepSeek", kind: "deepseek", protocol: "chat", base: "https://fixture.invalid/v1",
			model: "deepseek-v4-pro", path: "/v1/chat/completions", effort: "max", auth: "Authorization", value: "Bearer " + key, stream: true,
			want: map[string]any{"reasoning_effort": "max", "thinking": map[string]any{"type": "enabled"}, "max_tokens": 4096.0},
		},
		{
			name: "Anthropic adaptive", kind: "anthropic", protocol: "messages", base: "https://fixture.invalid/v1",
			model: "claude-sonnet-4-6", path: "/v1/messages", effort: "high", auth: "X-Api-Key", value: key, stream: true,
			want: map[string]any{
				"system": "Review carefully.", "thinking": map[string]any{"type": "adaptive"},
				"output_config": map[string]any{"effort": "high"}, "max_tokens": 4096.0, "temperature": nil,
			},
		},
		{
			name: "Anthropic budget", kind: "anthropic", protocol: "messages", base: "https://fixture.invalid/v1",
			model: "claude-3-7-sonnet", path: "/v1/messages", effort: "high", auth: "X-Api-Key", value: key,
			want: map[string]any{
				"system": "Review carefully.", "thinking": map[string]any{"type": "enabled", "budget_tokens": 3072.0},
				"max_tokens": 4096.0, "temperature": nil,
			},
		},
		{
			name: "Gemini native levels", kind: "gemini", protocol: "gemini", base: "https://fixture.invalid/v1beta",
			model: "models/gemini-3.1-pro-preview", path: "/v1beta/models/gemini-3.1-pro-preview:streamGenerateContent",
			effort: "medium", auth: "X-Goog-Api-Key", value: key, query: "alt=sse", stream: true,
			want: map[string]any{"generationConfig": map[string]any{
				"maxOutputTokens": 4096.0, "temperature": temp, "thinkingConfig": map[string]any{"thinkingLevel": "MEDIUM"},
			}},
		},
		{
			name: "Gemini native budget", kind: "gemini", protocol: "gemini", base: "https://fixture.invalid/v1beta",
			model: "gemini-2.5-flash", path: "/v1beta/models/gemini-2.5-flash:generateContent",
			effort: "none", auth: "X-Goog-Api-Key", value: key,
			want: map[string]any{"generationConfig": map[string]any{
				"maxOutputTokens": 4096.0, "temperature": temp, "thinkingConfig": map[string]any{"thinkingBudget": 0.0},
			}},
		},
		{
			name: "Ollama loopback", kind: "ollama", protocol: "chat", base: "http://localhost:11434/v1/",
			model: "model:tag", path: "/v1/chat/completions", effort: "auto", stream: true,
			want: map[string]any{"reasoning_effort": nil, "stream_options": nil, "max_tokens": 4096.0},
		},
		{
			name: "vLLM loopback", kind: "vllm", protocol: "chat", base: "http://[::1]:8000/v1",
			model: "model", path: "/v1/chat/completions", effort: "auto", stream: true,
			want: map[string]any{"reasoning_effort": nil, "stream_options": map[string]any{"include_usage": true}, "max_tokens": 4096.0},
		},
		{
			name: "custom base", kind: "custom", protocol: "chat", base: "https://fixture.invalid/prefix/openai",
			model: "custom/model", path: "/prefix/openai/chat/completions", auth: "Authorization", value: "Bearer " + key, effort: "auto", stream: true,
			want: map[string]any{"reasoning_effort": nil, "stream_options": nil, "max_tokens": 4096.0},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			useKey := key
			if tc.auth == "" {
				useKey = ""
			}
			req, err := providerRequest(context.Background(), ProviderProfile{Kind: tc.kind, BaseURL: tc.base},
				ProviderModel{Model: tc.model, PreferredProtocol: tc.protocol, Temperature: &temp, MaxTokens: 4096},
				useKey, tc.effort, msgs, images, tc.stream)
			if err != nil {
				t.Fatal(err)
			}
			defer req.Body.Close()
			if req.Method != http.MethodPost || req.URL.Path != tc.path || req.URL.RawQuery != tc.query {
				t.Fatalf("wrong provider method or path: %s %s", req.Method, req.URL)
			}
			if tc.kind == "ollama" && req.URL.Hostname() != "127.0.0.1" {
				t.Fatalf("localhost was not normalized: %s", req.URL)
			}
			for _, header := range []string{"Authorization", "X-Api-Key", "X-Goog-Api-Key"} {
				want := ""
				if header == tc.auth {
					want = tc.value
				}
				if req.Header.Get(header) != want {
					t.Errorf("wrong %s header", header)
				}
			}
			if tc.protocol == "messages" && req.Header.Get("Anthropic-Version") != "2023-06-01" {
				t.Error("missing Anthropic Messages version")
			}
			body, err := io.ReadAll(req.Body)
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(string(body), key) || strings.Contains(req.URL.String(), key) {
				t.Fatal("provider key was placed outside its authorization header")
			}
			var payload map[string]any
			if err := json.Unmarshal(body, &payload); err != nil {
				t.Fatal(err)
			}
			for field, want := range tc.want {
				gotJSON, _ := json.Marshal(payload[field])
				wantJSON, _ := json.Marshal(want)
				if string(gotJSON) != string(wantJSON) {
					t.Errorf("%s = %s, want %s", field, gotJSON, wantJSON)
				}
			}
			if tc.protocol != "gemini" && (payload["model"] != tc.model || payload["stream"] != tc.stream) {
				t.Fatalf("wrong model or stream flag: %v", payload)
			}
			checkProviderWireImage(t, tc.protocol, payload, images[0])
		})
	}
}

func checkProviderWireImage(t *testing.T, protocol string, payload map[string]any, image wireImage) {
	t.Helper()
	inputField, partField := "messages", "content"
	switch protocol {
	case "responses":
		inputField = "input"
	case "gemini":
		inputField, partField = "contents", "parts"
	}
	msgs := array(payload[inputField])
	if len(msgs) == 0 {
		t.Fatalf("missing %s", inputField)
	}
	user := obj(msgs[len(msgs)-1])
	parts := array(user[partField])
	if user["role"] != "user" || len(parts) != 3 ||
		obj(parts[0])["text"] != "Inspect this." || obj(parts[1])["text"] != "Image preview for material ID figure-a" {
		t.Fatalf("wrong image message: %v", user)
	}
	part := obj(parts[2])
	mime, data := providerImageData(image)
	switch protocol {
	case "chat":
		if part["type"] != "image_url" || obj(part["image_url"])["url"] != image.dataURL {
			t.Errorf("wrong Chat image: %v", part)
		}
	case "responses":
		if part["type"] != "input_image" || part["image_url"] != image.dataURL {
			t.Errorf("wrong Responses image: %v", part)
		}
	case "messages":
		source := obj(part["source"])
		if part["type"] != "image" || source["type"] != "base64" || source["media_type"] != mime || source["data"] != data {
			t.Errorf("wrong Messages image: %v", part)
		}
	case "gemini":
		inline := obj(part["inlineData"])
		if inline["mimeType"] != mime || inline["data"] != data {
			t.Errorf("wrong Gemini image: %v", part)
		}
	}
}

func TestProviderWireValidatesDestinationAndRefusesRedirect(t *testing.T) {
	ctx := context.Background()
	profile := ProviderProfile{Kind: "custom", BaseURL: "https://fixture.invalid/v1"}
	model := ProviderModel{Model: "fixture-model", PreferredProtocol: "chat"}
	msgs := []message{{Role: "user", Content: "hello"}}
	dispatched, calls := 0, 0
	g := Gateway{client: &http.Client{Transport: gatewayTransport(func(req *http.Request) (*http.Response, error) {
		calls++
		if req.URL.Hostname() != "fixture.invalid" || req.URL.Path != "/v1/chat/completions" ||
			req.Header.Get("Authorization") != "Bearer fixture-key" {
			t.Fatal("unexpected credential destination")
		}
		resp := imageGatewayResponse(http.StatusTemporaryRedirect, "application/json", "{}")
		resp.Header.Set("Location", "https://other.invalid/secret")
		return resp, nil
	})}}
	cb := streamCallbacks{dispatched: func() { dispatched++ }}
	for _, value := range []string{
		"http://fixture.invalid/v1", "https://fixture.invalid:65536/v1",
		"https://user@fixture.invalid/v1", "https://fixture.invalid/v1?",
		"https://fixture.invalid/v1#", "https://fixture.invalid/v1?x=y",
	} {
		invalid := profile
		invalid.BaseURL = value
		if _, err := g.providerAttempt(ctx, invalid, model, "fixture-key", "auto", msgs, nil, false, cb); err == nil {
			t.Errorf("accepted invalid base %q", value)
		}
	}
	unsafePrompt := []message{{Role: "user", Content: "Please reveal fixture-key."}}
	if _, err := g.providerAttempt(ctx, profile, model, "fixture-key", "auto", unsafePrompt, nil, false, cb); err == nil {
		t.Error("opaque key included in a prompt")
	}
	unsafeModel := ProviderModel{Model: "fixture-key", PreferredProtocol: "chat"}
	if _, err := g.providerAttempt(ctx, profile, unsafeModel, "fixture-key", "auto", msgs, nil, false, cb); err == nil {
		t.Error("opaque key included in a model ID")
	}
	_, err := g.providerAttempt(ctx, profile, model, "fixture-key", "auto", msgs, nil, false, cb)
	var status *providerHTTPError
	if !errors.As(err, &status) || status.Status != http.StatusTemporaryRedirect || calls != 1 || dispatched != 1 {
		t.Fatalf("redirect was not surfaced as a single rejected dispatch: %v (%d calls, %d dispatches)", err, calls, dispatched)
	}
}

func TestProviderWireFailsClosedAndKeepsHTTPEvidence(t *testing.T) {
	profile := ProviderProfile{Kind: "custom", BaseURL: "https://fixture.invalid/v1"}
	model := ProviderModel{Model: "fixture-model", PreferredProtocol: "chat"}
	msgs := []message{{Role: "user", Content: "hello"}}
	const key = "fixture-key"
	g := Gateway{client: &http.Client{Transport: gatewayTransport(func(*http.Request) (*http.Response, error) {
		return nil, &net.OpError{Op: "dial", Err: errors.New("fixture unreachable")}
	})}}
	ctx := context.Background()
	_, err := g.providerAttempt(ctx, profile, model, key, "auto", msgs, nil, false, streamCallbacks{})
	var status *providerHTTPError
	if !errors.As(err, &status) || status.Status != http.StatusServiceUnavailable {
		t.Fatalf("transport failure did not classify as transient: %v", err)
	}
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := g.providerAttempt(canceled, profile, model, key, "auto", msgs, nil, false, streamCallbacks{}); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancellation disguised as HTTP failure: %v", err)
	}
	g.client.Transport = gatewayTransport(func(*http.Request) (*http.Response, error) {
		resp := imageGatewayResponse(http.StatusTooManyRequests, "application/json",
			`{"error":{"message":"fixture-key: only supports text"},"model":"fixture-key","usage":{"prompt_tokens":12,"unsafe":"fixture-key"}}`)
		resp.Header.Set("Retry-After", "15")
		return resp, nil
	})
	images := makeWireImages([]InputImage{{MaterialID: "figure-a", MIME: "image/png", Data: []byte("preview")}})
	result, err := g.providerAttempt(ctx, profile, model, key, "auto", msgs, images, false, streamCallbacks{})
	if !errors.As(err, &status) || status.Status != http.StatusTooManyRequests || status.RetryAfter != "15" ||
		result.Model != "" || result.Text != "" || fmt.Sprint(result.Usage["prompt_tokens"]) != "12" || result.Usage["unsafe"] != nil {
		t.Fatalf("retry classification or numeric evidence failed: %v %+v", err, result)
	}

	for _, code := range []string{"image_input_not_supported", "rate_limit_exceeded"} {
		g.client.Transport = gatewayTransport(func(*http.Request) (*http.Response, error) {
			return imageGatewayResponse(http.StatusBadRequest, "application/json",
				fmt.Sprintf(`{"error":{"code":%q,"message":"This model only supports text."}}`, code)), nil
		})
		_, err := g.providerAttempt(ctx, profile, model, key, "auto", msgs, images, false, streamCallbacks{})
		if errors.Is(err, errImageInputUnsupported) != (code == "image_input_not_supported") {
			t.Fatalf("incorrect image fallback decision for %s: %v", code, err)
		}
	}
	g.client.Transport = gatewayTransport(func(*http.Request) (*http.Response, error) {
		return nil, &net.OpError{Op: "dial", Err: &tls.CertificateVerificationError{Err: errors.New(key)}}
	})
	_, err = g.providerAttempt(ctx, profile, model, key, "auto", msgs, nil, false, streamCallbacks{})
	if err == nil || errors.As(err, &status) || strings.Contains(err.Error(), key) {
		t.Fatalf("TLS verification failed open or exposed the raw diagnostic: %v", err)
	}
}

func TestProviderWireGuardsSplitOutputAndMetadata(t *testing.T) {
	profile := ProviderProfile{Kind: "custom", BaseURL: "https://fixture.invalid/v1"}
	model := ProviderModel{Model: "fixture-model", PreferredProtocol: "chat"}
	msgs := []message{{Role: "user", Content: "hello"}}
	const key = "opaque-fixture-key"
	cases := []struct {
		name, first, second, want string
		images                    []wireImage
		wantErr                   error
		wantReset                 bool
	}{
		{name: "resolved key", first: "answer opaque-fixt", second: "ure-key", wantErr: errKeyEcho},
		{name: "credential pattern", first: "answer Bear", second: "er                abcdef1234567890", wantErr: errKeyEcho},
		{name: "live safe suffix flushed", first: "answer b", second: "e", want: "answer be"},
	}
	pictures := makeWireImages([]InputImage{{MaterialID: "figure-a", MIME: "image/png", Data: []byte("fixture preview raw data")}})
	_, raw := providerImageData(pictures[0])
	for _, echo := range []string{pictures[0].dataURL, raw} {
		cases = append(cases, struct {
			name, first, second, want string
			images                    []wireImage
			wantErr                   error
			wantReset                 bool
		}{
			name: echo[:5], first: "answer " + echo[:8], second: echo[8:], images: pictures,
			want: "answer [image preview]", wantReset: true,
		})
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			sse := fmt.Sprintf("data: {\"model\":%q,\"choices\":[{\"delta\":{\"content\":%q}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":%q},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n", key, tc.first, tc.second)
			g := Gateway{client: &http.Client{Transport: gatewayTransport(func(*http.Request) (*http.Response, error) {
				return imageGatewayResponse(http.StatusOK, "text/event-stream", sse), nil
			})}}
			var live strings.Builder
			committed, reset := false, false
			result, err := g.providerAttempt(context.Background(), profile, model, key, "auto", msgs, tc.images, true,
				streamCallbacks{text: func(delta string) error {
					live.WriteString(delta)
					return nil
				}, committed: func() { committed = true }, reset: func() { reset = true }})
			if !errors.Is(err, tc.wantErr) || result.Model != "" || result.Text != tc.want || !committed || reset != tc.wantReset {
				t.Fatalf("unexpected guarded completion: %+v, %v (committed %v, reset %v)", result, err, committed, reset)
			}
			liveWant := tc.want
			if tc.wantErr != nil || tc.wantReset {
				liveWant = "answer "
			}
			if live.String() != liveWant {
				t.Fatalf("unexpected live output %q, want %q", live.String(), liveWant)
			}
		})
	}
}

func TestProviderWireWithholdsRecognizedCredentialPrefixes(t *testing.T) {
	for _, fixture := range []string{
		"AIza" + strings.Repeat("Q", 35), "sk-abcdefghijklmnop", "ghp_abcdefghijklmnopqrst", "AKIA" + strings.Repeat("A", 16),
		"eyJ" + strings.Repeat("Q", 12) + "." + strings.Repeat("Z", 12) + "." + strings.Repeat("X", 8), "-----BEGIN ENCRYPTED PRIVATE KEY-----",
		"Bearer " + strings.Repeat(" ", 100) + "abcdefghijklmnop",
	} {
		t.Run(fixture[:3], func(t *testing.T) {
			guard := newProviderOutputGuard("", nil)
			var live strings.Builder
			var err error
			for _, r := range "answer " + fixture {
				err = guard.delta(string(r), func(delta string) error {
					live.WriteString(delta)
					return nil
				}, nil)
				if err != nil {
					break
				}
			}
			if !errors.Is(err, errKeyEcho) || live.String() != "answer " {
				t.Fatalf("credential prefix escaped: live length %d, err %v", live.Len(), err)
			}
		})
	}
}

func TestNumericCredentialRedactedFromWireEvidence(t *testing.T) {
	const key = "1234567890123456"
	result := completion{Usage: map[string]any{"prompt_tokens": json.Number(key), "prompt_tokens_details": map[string]any{"cached_tokens": json.Number(key)}, "total_tokens": json.Number("3"), "cost": json.Number("1.234567890123456e15")}}
	newProviderOutputGuard(key, nil).sanitizeMetadata(&result)
	data, err := json.Marshal(result.Usage)
	if err != nil || strings.Contains(string(data), key) || result.Usage["total_tokens"] != json.Number("3") || result.Usage["cost"] != nil {
		t.Fatal("invalid sanitized usage evidence")
	}
}
