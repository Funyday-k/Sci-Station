package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

func TestProviderCompletionStreamFixtures(t *testing.T) {
	tests := []struct {
		protocol string
		body     string
		model    string
		usage    string
	}{
		{
			protocol: "responses",
			body: ": keepalive\r\n\r\nevent: response.created\r\n" +
				"data: {\"response\":{\"model\":\"response-model\",\"usage\":{\"input_tokens\":12,\r\n" +
				"data: \"input_tokens_details\":{\"cached_tokens\":4,\"cache_write_tokens\":3}}}}\r\n\r\n" +
				providerSSE(
					`{"type":"response.reasoning_summary_text.delta","delta":"private"}`,
					`{"type":"response.output_text.delta","delta":"an"}`,
					`{"type":"response.output_text.delta","delta":"swer"}`,
					`{"type":"response.completed","response":{"status":"completed","usage":{"output_tokens":2,"input_tokens_details":{"cached_tokens":0}}}}`,
				),
			model: "response-model",
			usage: `{"input_tokens":12,"output_tokens":2,"input_tokens_details":{"cached_tokens":0,"cache_write_tokens":3}}`,
		},
		{
			protocol: "chat",
			body: providerSSE(
				`{"model":"deepseek-reasoner","choices":[{"index":0,"delta":{"reasoning_content":"private"}}]}`,
				`{"choices":[{"index":1,"delta":{"content":"other candidate"}},{"index":0,"delta":{"content":"an"}}]}`,
				`{"choices":[{"index":0,"delta":{"content":"swer"},"finish_reason":"stop"}]}`,
				`{"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":2,"prompt_cache_hit_tokens":4,"completion_tokens_details":{"reasoning_tokens":1},"cost":0.01,"currency":"USD","hidden":"private"}}`,
				"[DONE]",
			),
			model: "deepseek-reasoner",
			usage: `{"prompt_tokens":12,"completion_tokens":2,"prompt_cache_hit_tokens":4,"completion_tokens_details":{"reasoning_tokens":1},"cost":0.01,"currency":"USD"}`,
		},
		{
			protocol: "messages",
			body: "event: message_start\n" + providerSSE(
				`{"message":{"model":"claude-model","usage":{"input_tokens":12,"output_tokens":0,"cache_creation":{"ephemeral_1h_input_tokens":4}}}}`,
				`{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"private"}}`,
				`{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"private"}}`,
				`{"type":"content_block_stop","index":0}`,
				`{"type":"content_block_start","index":1,"content_block":{"type":"text","text":"an"}}`,
				`{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"swer"}}`,
				`{"type":"content_block_stop","index":1}`,
				`{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}`,
				`{"type":"message_stop"}`,
			),
			model: "claude-model",
			usage: `{"input_tokens":12,"output_tokens":2,"cache_creation":{"ephemeral_1h_input_tokens":4}}`,
		},
		{
			protocol: "gemini",
			body: providerSSE(
				`{"modelVersion":"gemini-model","usageMetadata":{"promptTokenCount":12,"cachedContentTokenCount":4},"candidates":[{"index":0,"content":{"parts":[{"thought":true,"text":"private"},{"text":"an"}]}}]}`,
				`{"candidates":[{"index":0,"content":{"parts":[{"text":"swer"},{"functionCall":{"name":"ignored"}}]},"finishReason":"STOP"}]}`,
				`{"usageMetadata":{"candidatesTokenCount":2,"thoughtsTokenCount":1}}`,
			),
			model: "gemini-model",
			usage: `{"promptTokenCount":12,"cachedContentTokenCount":4,"candidatesTokenCount":2,"thoughtsTokenCount":1}`,
		},
	}
	for _, test := range tests {
		t.Run(test.protocol, func(t *testing.T) {
			var deltas []string
			result, err := decodeProviderCompletion(providerDecodeFixture("text/event-stream; charset=utf-8", test.body), test.protocol, false, streamCallbacks{
				text: func(delta string) error {
					deltas = append(deltas, delta)
					return nil
				},
				reset: func() { t.Error("successful stream reset the observer") },
			})
			if err != nil || result.Text != "answer" || result.Model != test.model || !reflect.DeepEqual(deltas, []string{"an", "swer"}) {
				t.Fatalf("completion = %+v, err = %v, deltas = %q", result, err, deltas)
			}
			assertProviderUsage(t, result, test.usage)
		})
	}
}

func TestProviderCompletionJSONFixtures(t *testing.T) {
	for _, test := range []struct{ protocol, body string }{
		{"responses", `{"model":"reported-model","status":"completed","usage":{"output_tokens":0},"output":[{"type":"reasoning","text":"private"},{"type":"message","role":"assistant","content":[{"type":"output_text","text":"answer"}]}]}`},
		{"chat", `{"model":"reported-model","usage":{"completion_tokens":0},"choices":[{"message":{"role":"assistant","content":"answer","reasoning_content":"private"},"finish_reason":"stop"}]}`},
		{"messages", `{"model":"reported-model","stop_reason":"end_turn","usage":{"output_tokens":0},"content":[{"type":"thinking","thinking":"private"},{"type":"text","text":"answer"}]}`},
		{"gemini", `{"modelVersion":"reported-model","usageMetadata":{"candidatesTokenCount":0},"candidates":[{"content":{"parts":[{"thought":true,"text":"private"},{"text":"answer"}]},"finishReason":"STOP"}]}`},
	} {
		t.Run(test.protocol, func(t *testing.T) {
			result, err := decodeProviderCompletion(providerDecodeFixture("application/json", test.body), test.protocol, false, streamCallbacks{
				text: func(string) error { t.Error("a JSON body emitted a live delta"); return nil },
			})
			if err != nil || result.Text != "answer" || result.Model != "reported-model" || len(result.Usage) != 1 {
				t.Fatalf("completion = %+v, err = %v", result, err)
			}
			for _, counter := range result.Usage {
				if counter != json.Number("0") {
					t.Fatalf("explicit zero was lost: %v", result.Usage)
				}
			}
		})
	}
}

func TestProviderCompletionFailurePreservesEvidence(t *testing.T) {
	tests := []struct {
		name, protocol, contentType, body, usage string
		want                                     error
	}{
		{"malformed stream", "chat", "text/event-stream", providerSSE(`{"model":"fixture","usage":{"prompt_tokens":1},"choices":[{"delta":{"content":"partial"}}]}`, `{"not":`), `{"prompt_tokens":1}`, errProviderMalformed},
		{"missing terminal", "chat", "text/event-stream", providerSSE(`{"usage":{"prompt_tokens":0},"choices":[{"delta":{"content":"partial"}}]}`, "[DONE]"), `{"prompt_tokens":0}`, errProviderIncomplete},
		{"tool-only chat", "chat", "text/event-stream", providerSSE(`{"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"private"}}]},"finish_reason":"tool_calls"}]}`, `{"usage":{"completion_tokens":1}}`, "[DONE]"), `{"completion_tokens":1}`, errProviderIncomplete},
		{"response refusal", "responses", "text/event-stream", providerSSE(`{"type":"response.refusal.delta","delta":"private"}`, `{"type":"response.completed","response":{"status":"completed","usage":{"output_tokens":1}}}`), `{"output_tokens":1}`, errProviderRefused},
		{"response incomplete", "responses", "text/event-stream", providerSSE(`{"type":"response.incomplete","response":{"status":"incomplete","usage":{"input_tokens":1},"incomplete_details":{"reason":"max_output_tokens"}}}`), `{"input_tokens":1}`, errProviderIncomplete},
		{"response failed", "responses", "text/event-stream", providerSSE(`{"type":"response.failed","response":{"status":"failed","usage":{"output_tokens":1}}}`), `{"output_tokens":1}`, errProviderFailure},
		{"anthropic missing message_stop", "messages", "text/event-stream", providerSSE(`{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}`), `{"output_tokens":1}`, errProviderIncomplete},
		{"anthropic refusal", "messages", "application/json", `{"stop_reason":"refusal","usage":{"output_tokens":1},"content":[{"type":"text","text":"private"}]}`, `{"output_tokens":1}`, errProviderRefused},
		{"gemini safety", "gemini", "text/event-stream", providerSSE(`{"candidates":[{"finishReason":"SAFETY","content":{"parts":[{"text":"private"}]}}]}`, `{"usageMetadata":{"promptTokenCount":1}}`), `{"promptTokenCount":1}`, errProviderRefused},
		{"gemini blocked prompt", "gemini", "application/json", `{"promptFeedback":{"blockReason":"SAFETY"},"usageMetadata":{"promptTokenCount":1}}`, `{"promptTokenCount":1}`, errProviderRefused},
		{"gemini truncated", "gemini", "text/event-stream", providerSSE(`{"usageMetadata":{"promptTokenCount":1},"candidates":[{"content":{"parts":[{"text":"partial"}]}}]}`), `{"promptTokenCount":1}`, errProviderIncomplete},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			result, err := decodeProviderCompletion(providerDecodeFixture(test.contentType, test.body), test.protocol, false, streamCallbacks{
				text: func(text string) error {
					if text != "partial" {
						t.Errorf("received non-answer delta %q", text)
					}
					return nil
				},
			})
			if !errors.Is(err, test.want) || result.Text != "" {
				t.Fatalf("completion = %+v, err = %v; want %v", result, err, test.want)
			}
			assertProviderUsage(t, result, test.usage)
		})
	}
}

func TestProviderCompletionImageFallbackAndTypedFailures(t *testing.T) {
	tests := []struct {
		name, body string
		hasImages  bool
		want       error
		status     int
	}{
		{"explicit image reject", providerSSE(`{"type":"error","code":"image_input_not_supported"}`), true, errImageInputUnsupported, 0},
		{"unrelated error", providerSSE(`{"error":{"type":"api_error","message":"private provider diagnostics"}}`), true, nil, 500},
		{"claimed image rejection without image", providerSSE(`{"type":"error","code":"image_input_not_supported"}`), false, errProviderFailure, 0},
		{"image reject after answer started", providerSSE(`{"choices":[{"delta":{"content":"a"}}]}`, `{"type":"error","code":"image_input_not_supported"}`), true, errProviderFailure, 0},
		{"rate limit excludes image fallback", providerSSE(`{"error":{"code":"rate_limit_exceeded","message":"model does not support image input"}}`), true, nil, 429},
		{"HTTP code excludes image fallback", providerSSE(`{"error":{"status":403,"code":"image_input_not_supported"}}`), true, nil, 403},
		{"outer rate limit excludes image fallback", providerSSE(`{"status":429,"error":{"type":"invalid_request_error","message":"model does not support image input"}}`), true, nil, 429},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			resp := providerDecodeFixture("text/event-stream", test.body)
			resp.Header.Set("Retry-After", "5")
			_, err := decodeProviderCompletion(resp, "chat", test.hasImages, streamCallbacks{})
			if test.status == 0 {
				if !errors.Is(err, test.want) {
					t.Fatalf("error = %v, want %v", err, test.want)
				}
				return
			}
			var providerErr *providerHTTPError
			if !errors.As(err, &providerErr) || providerErr.Status != test.status || providerErr.RetryAfter != "5" {
				t.Fatalf("error = %v, want typed HTTP %d with Retry-After", err, test.status)
			}
			if strings.Contains(err.Error(), "private provider diagnostics") {
				t.Fatal("raw provider error was forwarded")
			}
		})
	}
}

func TestProviderCompletionCancellationKeepsPriorUsage(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	resp := providerDecodeFixture("text/event-stream", providerSSE(
		`{"model":"fixture","usage":{"prompt_tokens":1},"choices":[{"delta":{"content":"partial"}}]}`,
		`{"choices":[{"finish_reason":"stop"}],"usage":{"completion_tokens":1}}`,
		"[DONE]",
	))
	resp.Request, _ = http.NewRequestWithContext(ctx, http.MethodPost, "https://provider.example/v1/chat/completions", nil)
	result, err := decodeProviderCompletion(resp, "chat", false, streamCallbacks{text: func(string) error {
		cancel()
		return nil
	}})
	if !errors.Is(err, context.Canceled) || result.Text != "" || result.Model != "fixture" {
		t.Fatalf("completion = %+v, err = %v", result, err)
	}
	assertProviderUsage(t, result, `{"prompt_tokens":1}`)
}

func TestMessagesRetainsBillingConditionsAcrossSnapshots(t *testing.T) {
	body := providerSSE(
		`{"type":"message_start","message":{"model":"claude-sonnet-4-6","usage":{"input_tokens":25,"output_tokens":0,"service_tier":"standard","inference_geo":"us"}}}`,
		`{"type":"content_block_start","index":0,"content_block":{"type":"text","text":"answer"}}`,
		`{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7,"service_tier":"standard"}}`,
		`{"type":"message_stop"}`,
	)
	result, err := decodeProviderCompletion(providerDecodeFixture("text/event-stream", body), "messages", false, streamCallbacks{})
	if err != nil || !result.NonStandardPricing {
		t.Fatalf("stream lost billing conditions: %+v, %v", result, err)
	}
	assertProviderUsage(t, result, `{"input_tokens":25,"output_tokens":7}`)
}

func TestProviderCompletionUsageRejectsUnrecognizedFields(t *testing.T) {
	result, err := decodeProviderCompletion(providerDecodeFixture("application/json",
		`{"choices":[{"message":{"content":"answer"},"finish_reason":"stop"}],"usage":{`+
			`"prompt_tokens":9007199254740993,"completion_tokens":-1,"total_tokens":"private",`+
			`"prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":3.1,"unexpected":"private"},`+
			`"cost":1e999,"currency":"private","other":{"secret":3}}}`), "chat", false, streamCallbacks{})
	if err != nil {
		t.Fatal(err)
	}
	assertProviderUsage(t, result, `{"prompt_tokens":9007199254740993,"prompt_tokens_details":{"cached_tokens":0}}`)
}

func assertProviderUsage(t *testing.T, result completion, want string) {
	t.Helper()
	expected, err := readProviderJSON(strings.NewReader(want))
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(result.Usage, expected) {
		t.Fatalf("usage = %+v, want %s", result.Usage, want)
	}
}

func providerSSE(frames ...string) string {
	var body strings.Builder
	for _, frame := range frames {
		body.WriteString("data: " + frame + "\n\n")
	}
	return body.String()
}

func providerDecodeFixture(contentType, body string) *http.Response {
	return &http.Response{
		Header: http.Header{"Content-Type": {contentType}},
		Body:   io.NopCloser(strings.NewReader(body)),
	}
}

func TestStreamUsageFinality(t *testing.T) {
	for _, test := range []struct {
		name, protocol                 string
		frames                         []string
		usage                          string
		preliminary, chargePreliminary bool
	}{
		{
			name:     "Anthropic output at message_start is preliminary",
			protocol: "messages",
			frames: []string{
				`{"type":"message_start","message":{"usage":{"input_tokens":25,"output_tokens":1,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"cost":0,"currency":"USD"}}}`,
				`{"type":"content_block_start","index":0,"content_block":{"type":"text","text":"answer"}}`,
			},
			usage:       `{"input_tokens":25,"output_tokens":1,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"cost":0,"currency":"USD"}`,
			preliminary: true, chargePreliminary: true,
		},
		{
			name:     "Anthropic final delta before missing message_stop",
			protocol: "messages",
			frames: []string{
				`{"type":"message_start","message":{"usage":{"input_tokens":25,"output_tokens":1,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"cost":0,"currency":"USD"}}}`,
				`{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":15}}`,
				`{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":15}}`,
			},
			usage:             `{"input_tokens":25,"output_tokens":15,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"cost":0,"currency":"USD"}`,
			chargePreliminary: true,
		},
		{
			name:     "Chat terminal usage-only event before transport interruption",
			protocol: "chat",
			frames: []string{
				`{"choices":[{"delta":{"content":"answer"},"finish_reason":"stop"}]}`,
				`{"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":30,"total_tokens":130,"cost":0.02,"currency":"USD"}}`,
				`{"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":30,"total_tokens":130,"cost":0.02,"currency":"USD"}}`,
				`{"broken":`,
			},
			usage: `{"prompt_tokens":100,"completion_tokens":30,"total_tokens":130,"cost":0.02,"currency":"USD"}`,
		},
		{
			name:     "Chat progress usage-only frame before finish",
			protocol: "chat",
			frames: []string{
				`{"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":1,"total_tokens":101}}`,
				`{"broken":`,
			},
			usage:       `{"prompt_tokens":100,"completion_tokens":1,"total_tokens":101}`,
			preliminary: true,
		},
		{
			name:     "Gemini terminal without final counter",
			protocol: "gemini",
			frames: []string{
				`{"usageMetadata":{"promptTokenCount":23,"candidatesTokenCount":2,"thoughtsTokenCount":1}}`,
				`{"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"answer"}]}}]}`,
			},
			usage:       `{"promptTokenCount":23,"candidatesTokenCount":2,"thoughtsTokenCount":1}`,
			preliminary: true,
		},
		{
			name:     "Gemini final thoughts cannot certify earlier candidate output",
			protocol: "gemini",
			frames: []string{
				`{"usageMetadata":{"promptTokenCount":23,"candidatesTokenCount":2}}`,
				`{"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"answer"}]}}],"usageMetadata":{"thoughtsTokenCount":1}}`,
			},
			usage:       `{"promptTokenCount":23,"candidatesTokenCount":2,"thoughtsTokenCount":1}`,
			preliminary: true,
		},
		{
			name:     "Responses terminal failure with usage",
			protocol: "responses",
			frames: []string{
				`{"type":"response.created","response":{"usage":{"input_tokens":50,"output_tokens":1}}}`,
				`{"type":"response.failed","response":{"usage":{"output_tokens":5,"cost":0,"currency":"EUR"}}}`,
			},
			usage: `{"input_tokens":50,"output_tokens":5,"cost":0,"currency":"EUR"}`,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			result, _ := decodeProviderCompletion(providerDecodeFixture("text/event-stream", providerSSE(test.frames...)), test.protocol, false, streamCallbacks{})
			assertProviderUsage(t, result, test.usage)
			if result.UsagePreliminary != test.preliminary || result.ChargePreliminary != test.chargePreliminary {
				t.Fatalf("got preliminary tokens %t and charge %t", result.UsagePreliminary, result.ChargePreliminary)
			}
		})
	}
}
