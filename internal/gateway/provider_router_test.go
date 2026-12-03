package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

type routingStore struct {
	config      ProviderConfig
	mu          sync.Mutex
	keys        map[string]string
	resolutions int
	onResolve   func()
	err         error
}

func (s *routingStore) ProviderConfig() ProviderConfig { return s.config }
func (s *routingStore) ResolveSlot(p ProviderProfile, slot string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.resolutions++
	if s.onResolve != nil {
		s.onResolve()
	}
	return s.keys[p.ID+"/"+slot], s.err
}

type routeRequest struct{ model, key, body string }

func routeFixture(t *testing.T, reply func(routeRequest) *http.Response) (*Gateway, *routingStore) {
	t.Helper()
	s := &routingStore{keys: map[string]string{}}
	for _, id := range []string{"first", "alternate", "unselected"} {
		p := ProviderProfile{ID: id, Name: id, Kind: "custom", Enabled: true, BaseURL: "http://127.0.0.1:12345/v1", KeySlots: []string{"one"},
			Models: []ProviderModel{{ID: id, Model: "up-" + id, PreferredProtocol: "chat", Protocols: []string{"chat"}, Efforts: []string{"auto"}}}}
		if id == "first" {
			p.KeySlots = append(p.KeySlots, "two")
		}
		for _, slot := range p.KeySlots {
			s.keys[id+"/"+slot] = "local-fixture-" + id + "-" + slot
		}
		s.config.Profiles = append(s.config.Profiles, p)
	}
	s.config.Routes = []Route{{ID: "pair", Members: []string{"first", "alternate"}}}
	g := &Gateway{embedded: s, client: &http.Client{Transport: gatewayTransport(func(r *http.Request) (*http.Response, error) {
		b, err := io.ReadAll(r.Body)
		if err != nil {
			return nil, err
		}
		var model struct{ Model string }
		if err := json.Unmarshal(b, &model); err != nil {
			return nil, err
		}
		req := routeRequest{model.Model, strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "), string(b)}
		return reply(req), nil
	})}}
	return g, s
}
func routedCall(g *Gateway, id string) (InvocationResult, error) {
	return g.invokeEmbedded(context.Background(), g.embedded.ProviderConfig(), id, "auto", []message{{Role: "user", Content: "test input"}}, nil, streamCallbacks{})
}
func routeReply(status int, body string) *http.Response {
	return imageGatewayResponse(status, "application/json", body)
}

const routeSuccess = `{"model":"served","choices":[{"message":{"content":"done"},"finish_reason":"stop"}],"usage":{"completion_tokens":0}}`

func TestEmbeddedAttemptCarriesProviderBillingEvidence(t *testing.T) {
	for _, test := range []struct {
		endpoint               string
		tier                   string
		alternate, nonstandard bool
	}{
		{"https://api.openai.com:443/v1", "default", false, false},
		{"https://api.openai.com/v1", "priority", false, true},
		{"https://provider.example/v1", "default", true, false},
	} {
		t.Run(test.endpoint+"/"+test.tier, func(t *testing.T) {
			g, store := routeFixture(t, func(routeRequest) *http.Response {
				return routeReply(200, `{"model":"gpt-4.1","service_tier":"`+test.tier+`",`+
					`"choices":[{"message":{"content":"answer"},"finish_reason":"stop"}],`+
					`"usage":{"prompt_tokens":50,"completion_tokens":20,"prompt_tokens_details":{"cached_tokens":0}}}`)
			})
			profile := &store.config.Profiles[0]
			profile.Kind, profile.BaseURL = "openai", test.endpoint
			got, err := routedCall(g, "first")
			if err != nil || len(got.Attempts) != 1 {
				t.Fatalf("invocation = %+v, err = %v", got, err)
			}
			attempt := got.Attempts[0]
			if attempt.Provider != "openai" || attempt.AlternateEndpoint != test.alternate ||
				attempt.NonStandardPricing != test.nonstandard || attempt.ServedModel != "gpt-4.1" ||
				attempt.Usage["service_tier"] != nil {
				t.Fatalf("billing evidence = %+v", attempt)
			}
		})
	}
}

func TestEmbeddedRateLimitRecoveryAndEvidence(t *testing.T) {
	start := time.Date(2025, 6, 8, 10, 0, 0, 0, time.UTC)
	now := start
	var calls []routeRequest
	g, store := routeFixture(t, func(r routeRequest) *http.Response {
		calls = append(calls, r)
		if r.model == "up-first" && now.Equal(start) {
			acc := routeReply(429, `{"model":"served-throttled","usage":{"prompt_tokens":8}}`)
			if r.key == "local-fixture-first-one" {
				acc.Header.Set("Retry-After", "12")
			} else {
				acc.Header.Set("Retry-After", start.Add(30*time.Second).Format(http.TimeFormat))
			}
			return acc
		}
		return routeReply(200, routeSuccess)
	})
	g.router.now = func() time.Time { return now }
	got, err := routedCall(g, "pair")
	if err != nil || got.Text != "done" || len(got.Attempts) != 3 {
		t.Fatalf("routed invocation = %+v, %v", got, err)
	}
	ids := map[string]bool{}
	for i, want := range []string{"rate_limited", "rate_limited", "completed"} {
		record := got.Attempts[i]
		if record.Status != want || record.AttemptID == "" || ids[record.AttemptID] || record.InvocationID != got.InvocationID || record.Protocol != "chat" {
			t.Fatalf("attempt %d = %+v", i, record)
		}
		ids[record.AttemptID] = true
	}
	if calls[0].key != "local-fixture-first-one" || calls[1].key != "local-fixture-first-two" || calls[2].model != "up-alternate" || got.Attempts[0].ServedModel != "served-throttled" || got.Attempts[0].Usage["prompt_tokens"] != json.Number("8") || got.Attempts[2].Usage["completion_tokens"] != json.Number("0") {
		t.Fatalf("requests or accounting = %+v, %+v", calls, got.Attempts)
	}
	got, err = routedCall(g, "first")
	var rest *CooldownError
	if !errors.As(err, &rest) || !rest.RetryAt.Equal(start.Add(12*time.Second)) || len(got.Attempts) != 0 || len(calls) != 3 {
		t.Fatalf("exhausted = %+v, %v", got, err)
	}
	other := store.config.Profiles[0].Models[0]
	other.ID, other.Model = "sibling", "up-sibling"
	store.config.Profiles[0].Models = append(store.config.Profiles[0].Models, other)
	if got, err = routedCall(g, "sibling"); err != nil || len(got.Attempts) != 1 {
		t.Fatalf("unlimited sibling = %+v %v", got, err)
	}
	now = start.Add(12 * time.Second)
	if got, err = routedCall(g, "first"); err != nil || got.Text != "done" || calls[len(calls)-1].key != "local-fixture-first-one" {
		t.Fatalf("recovered = %+v %v", got, err)
	}
}

func TestEmbeddedBackoff(t *testing.T) {
	now := time.Date(2025, 7, 11, 0, 0, 0, 0, time.UTC)
	g, s := routeFixture(t, func(routeRequest) *http.Response { return routeReply(429, `{}`) })
	s.config.Profiles[0].KeySlots = []string{"one"}
	g.router.now = func() time.Time { return now }
	for _, delay := range []time.Duration{1, 2, 4, 8, 16, 32, 60, 60} {
		got, err := routedCall(g, "first")
		var rest *CooldownError
		if !errors.As(err, &rest) || !rest.RetryAt.Equal(now.Add(delay*time.Second)) || len(got.Attempts) != 1 {
			t.Fatalf("backoff wanted %v, got %+v %v", delay, got, err)
		}
		now = rest.RetryAt
	}
}

func TestEmbeddedStopsAndQuarantinesRejectedKeys(t *testing.T) {
	var calls int
	g, s := routeFixture(t, func(r routeRequest) *http.Response {
		calls++
		if r.key == "local-fixture-first-one" {
			return routeReply(401, `{}`)
		}
		return routeReply(200, routeSuccess)
	})
	s.config.Profiles[0].KeySlots = []string{"one"}
	got, err := routedCall(g, "pair")
	if err == nil || calls != 1 || len(got.Attempts) != 1 || got.Attempts[0].Status != "rejected" {
		t.Fatalf("initial = %+v %v", got, err)
	}
	got, err = routedCall(g, "first")
	if !errors.Is(err, errRejectedSlot) || calls != 1 || len(got.Attempts) != 0 {
		t.Fatalf("rejected slot reused = %+v %v", got, err)
	}
	s.keys["first/one"] = "corrected-value"
	got, err = routedCall(g, "first")
	if err != nil || calls != 2 || got.Text != "done" {
		t.Fatalf("corrected = %+v %v", got, err)
	}
}

func TestEmbeddedFallbackRequiresTransientFailureBeforeOutput(t *testing.T) {
	streamError := "data: {\"error\":{\"type\":\"overloaded_error\"}}\n\n"
	tests := []struct {
		name                              string
		status                            int
		contentType, body, expectedStatus string
		retry                             bool
	}{
		{"transient", 502, "application/json", `{}`, "failed", true},
		{"pre-output SSE busy", 200, "text/event-stream", streamError, "failed", true},
		{"input error", 400, "application/json", `{}`, "failed", false},
		{"malformed", 200, "application/json", `{`, "failed", false},
		{"truncated", 200, "text/event-stream", "data: {\"choices\":[]}\n\n", "incomplete", false},
		{"refused", 200, "application/json", `{"choices":[{"message":{"refusal":"no"},"finish_reason":"stop"}]}`, "refused", false},
		{"post-output SSE busy", 200, "text/event-stream", "data: {\"choices\":[{\"delta\":{\"content\":\"local-fixture-\"}}]}\n\n" + streamError, "incomplete", false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var calls []string
			g, s := routeFixture(t, func(r routeRequest) *http.Response {
				calls = append(calls, r.model)
				if r.model == "up-first" {
					return imageGatewayResponse(tc.status, tc.contentType, tc.body)
				}
				return routeReply(200, routeSuccess)
			})
			s.config.Profiles[0].KeySlots = []string{"one"}
			got, err := routedCall(g, "pair")
			wantCalls := []string{"up-first"}
			if tc.retry {
				wantCalls = append(wantCalls, "up-alternate")
			}
			if (err == nil) != tc.retry || !slices.Equal(calls, wantCalls) || len(got.Attempts) != len(calls) || got.Attempts[0].Status != tc.expectedStatus {
				t.Fatalf("calls = %v, got = %+v %v", calls, got, err)
			}
		})
	}
}

func TestEmbeddedImagesAndSelection(t *testing.T) {
	for _, explicit := range []bool{false, true} {
		var calls []routeRequest
		g, s := routeFixture(t, func(r routeRequest) *http.Response {
			calls = append(calls, r)
			if len(calls) == 1 && explicit {
				return routeReply(415, `{"error":{"code":"image_input_not_supported"}}`)
			}
			return routeReply(200, routeSuccess)
		})
		s.config.Profiles[0].Models[0].InputModalities = []string{"text"}
		// The second member has unknown visual capability. It must get the full
		// authorized request first, even though a text-only member is listed first.
		images := []InputImage{{MaterialID: "m", MIME: "image/png", Data: []byte("preview")}}
		msgs := []message{{Role: "user", Content: "excerpt"}}
		got, err := g.invokeEmbedded(context.Background(), s.config, "pair", "auto", msgs, images, streamCallbacks{})
		wantCalls := 1
		if explicit {
			wantCalls = 2
		}
		if err != nil || len(calls) != wantCalls || len(got.Attempts) != wantCalls || calls[0].model != "up-alternate" || !strings.Contains(calls[0].body, "data:image") {
			t.Fatalf("visual route = %+v %+v %v", calls, got, err)
		}
		if explicit && (got.Attempts[0].Status != "unsupported_image" || got.Attempts[0].AttemptID == got.Attempts[1].AttemptID || !strings.Contains(calls[1].body, "Image previews are unavailable") || strings.Contains(calls[1].body, "data:image") || calls[0].key != calls[1].key || s.resolutions != 2) {
			t.Fatalf("excerpt retry = %+v %+v", calls, got)
		}
		got, err = g.invokeEmbedded(context.Background(), s.config, "first", "auto", msgs, images, streamCallbacks{})
		if err != nil || len(got.Attempts) != 1 || !strings.Contains(calls[len(calls)-1].body, "Image previews are unavailable") || msgs[0].Content != "excerpt" {
			t.Fatalf("direct text-only = %+v %+v %v", got, calls, err)
		}
	}
}

func TestEmbeddedNoDispatchWhenUnauthorizedOrUnavailable(t *testing.T) {
	var calls int
	g, s := routeFixture(t, func(routeRequest) *http.Response { calls++; return routeReply(200, routeSuccess) })
	assertNone := func(result InvocationResult, err error) {
		t.Helper()
		if err == nil || result.InvocationID == "" || len(result.Attempts) != 0 || calls != 0 {
			t.Fatalf("unexpected dispatch = %+v %v", result, err)
		}
	}
	assertNone(routedCall(g, "absent"))
	s.config.Profiles[1].Enabled = false
	assertNone(routedCall(g, "alternate"))
	assertNone(g.invokeEmbedded(context.Background(), s.config, "pair", "high", []message{{Role: "user", Content: "prompt"}}, nil, streamCallbacks{}))
	s.err = errors.New("fixture-private-keychain-detail")
	got, err := routedCall(g, "pair")
	assertNone(got, err)
	if strings.Contains(err.Error(), "fixture-private") {
		t.Fatal("vault diagnostics disclosed")
	}
	s.err = nil
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	assertNone(g.invokeEmbedded(ctx, s.config, "pair", "auto", []message{{Role: "user", Content: "prompt"}}, nil, streamCallbacks{}))
	s.config.Profiles[0].Models[0].PreferredProtocol = "invalid"
	assertNone(routedCall(g, "first"))
}

func TestEmbeddedAnonymousLoopbackRequiresNoSlot(t *testing.T) {
	g, s := routeFixture(t, func(r routeRequest) *http.Response {
		if r.key != "" {
			t.Error("unexpected credential")
		}
		return routeReply(200, routeSuccess)
	})
	p := &s.config.Profiles[0]
	p.Models[0].ID = "sci-station-byok/" + p.ID
	p.KeySlots = []string{"default"}
	got, err := routedCall(g, p.Models[0].ID)
	if !errors.Is(err, errMissingSlot) || len(got.Attempts) != 0 {
		t.Fatalf("empty default slot = %+v %v", got, err)
	}
	p.BaseURL = "https://example.invalid/v1"
	got, err = routedCall(g, p.Models[0].ID)
	if !errors.Is(err, errMissingSlot) || len(got.Attempts) != 0 {
		t.Fatalf("anonymous remote = %+v %v", got, err)
	}
	p.BaseURL = "http://127.0.0.1:12345/v1"
	p.KeySlots = []string{"new-slot"}
	got, err = routedCall(g, p.Models[0].ID)
	if !errors.Is(err, errMissingSlot) || len(got.Attempts) != 0 {
		t.Fatalf("empty configured slot = %+v %v", got, err)
	}
	p.KeySlots = nil
	got, err = routedCall(g, p.Models[0].ID)
	if err != nil || len(got.Attempts) != 1 {
		t.Fatalf("anonymous local = %+v %v", got, err)
	}
}

func TestEmbeddedConcurrentSlotRotation(t *testing.T) {
	var mu sync.Mutex
	counts := map[string]int{}
	g, _ := routeFixture(t, func(r routeRequest) *http.Response {
		mu.Lock()
		counts[r.key]++
		mu.Unlock()
		return routeReply(200, routeSuccess)
	})
	results := make(chan InvocationResult, 40)
	var wg sync.WaitGroup
	for range 40 {
		wg.Go(func() {
			got, err := routedCall(g, "first")
			if err != nil {
				t.Error(err)
			}
			results <- got
		})
	}
	wg.Wait()
	close(results)
	if counts["local-fixture-first-one"] != 20 || counts["local-fixture-first-two"] != 20 {
		t.Fatalf("rotation = %v", counts)
	}
	ids := map[string]bool{}
	for got := range results {
		if len(got.Attempts) != 1 || ids[got.InvocationID] || ids[got.Attempts[0].AttemptID] {
			t.Fatalf("duplicated invocation or attempt = %+v", got)
		}
		ids[got.InvocationID], ids[got.Attempts[0].AttemptID] = true, true
	}
}

func TestEmbeddedCancelledAfterDispatchKeepsEvidence(t *testing.T) {
	g, _ := routeFixture(t, func(routeRequest) *http.Response {
		return imageGatewayResponse(200, "text/event-stream", "data: {\"model\":\"served\",\"usage\":{\"prompt_tokens\":7},\"choices\":[{\"delta\":{\"content\":\"answer!\"}}]}\n\n")
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	got, err := g.invokeEmbedded(ctx, g.embedded.ProviderConfig(), "pair", "auto", []message{{Role: "user", Content: "input"}}, nil, streamCallbacks{text: func(string) error { cancel(); return nil }})
	if !errors.Is(err, context.Canceled) || len(got.Attempts) != 1 || got.Attempts[0].Status != "cancelled" || got.Text != "" || got.Attempts[0].Usage["prompt_tokens"] != json.Number("7") {
		t.Fatalf("cancelled = %+v %v", got, err)
	}
}

// An older successful request and an explicit image refusal can both finish
// after a concurrent call rested their slot. Neither may bypass the new rest.
func TestEmbeddedInFlightSlotRest(t *testing.T) {
	for _, visual := range []bool{false, true} {
		entered, release := make(chan struct{}), make(chan struct{})
		var requests int
		var mu sync.Mutex
		g, s := routeFixture(t, func(r routeRequest) *http.Response {
			mu.Lock()
			requests++
			n := requests
			mu.Unlock()
			if n == 1 {
				close(entered)
				<-release
				if visual {
					return routeReply(415, `{"error":{"code":"image_input_not_supported"}}`)
				}
				return routeReply(200, routeSuccess)
			}
			res := routeReply(429, `{}`)
			res.Header.Set("Retry-After", "30")
			return res
		})
		s.config.Profiles[0].KeySlots = []string{"one"}
		now := time.Date(2025, 6, 8, 10, 0, 0, 0, time.UTC)
		g.router.now = func() time.Time { return now }
		done := make(chan error, 1)
		go func() {
			var images []InputImage
			if visual {
				images = []InputImage{{MaterialID: "m", MIME: "image/png", Data: []byte("image preview")}}
			}
			_, err := g.invokeEmbedded(context.Background(), s.config, "first", "auto", []message{{Role: "user", Content: "input"}}, images, streamCallbacks{})
			done <- err
		}()
		<-entered
		limited, limitErr := routedCall(g, "first")
		close(release)
		firstErr := <-done
		var rest *CooldownError
		if !errors.As(limitErr, &rest) || len(limited.Attempts) != 1 || (firstErr == nil) == visual {
			t.Fatalf("concurrent outcomes = %+v %v %v", limited, limitErr, firstErr)
		}
		next, err := routedCall(g, "first")
		if !errors.As(err, &rest) || rest.Error() == "" || len(next.Attempts) != 0 || requests != 2 {
			t.Fatalf("new rest lost: %+v %v, %d calls", next, err, requests)
		}
	}
}

func TestEmbeddedCapabilityFilterAndSafeRecord(t *testing.T) {
	g, s := routeFixture(t, func(r routeRequest) *http.Response {
		if r.model != "up-alternate" {
			t.Errorf("incompatible member %s", r.model)
		}
		return routeReply(200, routeSuccess)
	})
	s.config.Profiles[0].Models[0].InputModalities = []string{"audio"}
	s.config.Profiles[1].Models[0].Efforts = append(s.config.Profiles[1].Models[0].Efforts, "high")
	s.config.Profiles[1].ID = "opaque-binding"
	s.keys["opaque-binding/one"] = "opaque-binding"
	got, err := g.invokeEmbedded(context.Background(), s.config, "pair", "high", []message{{Role: "user", Content: "text input"}}, nil, streamCallbacks{})
	if err != nil || len(got.Attempts) != 1 || got.Attempts[0].ProfileID != "" || got.Attempts[0].RequestedModel != "up-alternate" {
		t.Fatalf("sanitized result = %+v %v", got, err)
	}
	got, err = routedCall(g, "first")
	if err == nil || len(got.Attempts) != 0 {
		t.Fatalf("audio-only model received a text request: %+v %v", got, err)
	}
}

func TestEmbeddedPermissionDenialIsTerminalAndModelSpecific(t *testing.T) {
	var calls []routeRequest
	g, s := routeFixture(t, func(r routeRequest) *http.Response {
		calls = append(calls, r)
		if r.model == "up-first" {
			return routeReply(403, `{"error":{"type":"permission_error"}}`)
		}
		return routeReply(200, routeSuccess)
	})
	p := &s.config.Profiles[0]
	p.KeySlots = []string{"one"}
	allowed := p.Models[0]
	allowed.ID, allowed.Model = "sibling", "granted-model"
	p.Models = append(p.Models, allowed)
	got, err := routedCall(g, "pair")
	if err == nil || len(calls) != 1 || len(got.Attempts) != 1 || got.Attempts[0].Status != "forbidden" {
		t.Fatalf("denial = %+v %v", got, err)
	}
	got, err = routedCall(g, "sibling")
	if err != nil || len(calls) != 2 || calls[0].key != calls[1].key || got.Text != "done" {
		t.Fatalf("authorized sibling = %+v %v", got, err)
	}
}

func TestEmbeddedNonFutureRetryAfterUsesBackoff(t *testing.T) {
	now := time.Date(2025, 6, 8, 10, 0, 0, 0, time.UTC)
	headers := []string{"-5", "0", now.Add(-time.Hour).Format(http.TimeFormat)}
	g, s := routeFixture(t, func(routeRequest) *http.Response {
		resp := routeReply(429, `{}`)
		resp.Header.Set("Retry-After", headers[0])
		headers = headers[1:]
		return resp
	})
	g.router.now = func() time.Time { return now }
	s.config.Profiles[0].KeySlots = []string{"one"}
	for _, seconds := range []time.Duration{1, 2, 4} {
		result, err := routedCall(g, "first")
		var cooldown *CooldownError
		if !errors.As(err, &cooldown) || len(result.Attempts) != 1 || !cooldown.RetryAt.Equal(now.Add(seconds*time.Second)) {
			t.Fatalf("non-future Retry-After = %+v %v", result, err)
		}
		now = cooldown.RetryAt
	}
}

// The route at invocation time is a ceiling on destinations. Each subsequent
// dispatch also needs the user's current model, effort and image authorization.
func TestEmbeddedRevokedSelectionStopsFallback(t *testing.T) {
	for _, change := range []string{"route removed", "member replaced", "effort removed", "vision removed", "excerpt retry"} {
		t.Run(change, func(t *testing.T) {
			var store *routingStore
			calls := 0
			g, s := routeFixture(t, func(r routeRequest) *http.Response {
				calls++
				if calls != 1 {
					t.Fatalf("dispatched after revocation: %s", r.model)
				}
				// The real provider store publishes a new immutable snapshot.
				raw, err := json.Marshal(store.config)
				if err != nil {
					t.Fatal(err)
				}
				var current ProviderConfig
				if err := json.Unmarshal(raw, &current); err != nil {
					t.Fatal(err)
				}
				switch change {
				case "route removed":
					current.Routes = nil
				case "member replaced":
					current.Routes[0].Members = []string{"first", "unselected"}
				case "effort removed":
					current.Profiles[1].Models[0].Efforts = []string{"auto"}
				case "vision removed":
					current.Profiles[1].Models[0].InputModalities = []string{"text"}
				case "excerpt retry":
					current.Routes[0].Members = []string{"alternate"}
				}
				store.config = current
				if change == "excerpt retry" {
					return routeReply(415, `{"error":{"code":"image_input_not_supported"}}`)
				}
				return routeReply(503, `{}`)
			})
			store = s
			s.config.Profiles[0].KeySlots = []string{"one"}
			for i := range s.config.Profiles {
				s.config.Profiles[i].Models[0].Efforts = []string{"auto", "high"}
				s.config.Profiles[i].Models[0].InputModalities = []string{"text", "image"}
			}
			got, err := g.invokeEmbedded(context.Background(), s.config, "pair", "high", []message{{Role: "user", Content: "input"}}, []InputImage{{MaterialID: "fixture", MIME: "image/png", Data: []byte("preview")}}, streamCallbacks{})
			if !errors.Is(err, errRouteChanged) || calls != 1 || len(got.Attempts) != 1 || s.resolutions != 1 {
				t.Fatalf("revoked selection = %+v %v, %d resolutions", got, err, s.resolutions)
			}
		})
	}
}

func TestEmbeddedRechecksSelectionAfterVaultLookup(t *testing.T) {
	g, s := routeFixture(t, func(routeRequest) *http.Response {
		t.Fatal("dispatched a request after the OS lookup lost route authorization")
		return nil
	})
	s.onResolve = func() { s.config.Routes = nil }
	got, err := routedCall(g, "pair")
	if !errors.Is(err, errRouteChanged) || len(got.Attempts) != 0 || s.resolutions != 1 {
		t.Fatalf("revoked during key resolution = %+v %v", got, err)
	}
}

func TestEmbeddedExplicitCredentialDenial(t *testing.T) {
	for _, status := range []int{400, 403} {
		calls := 0
		g, s := routeFixture(t, func(routeRequest) *http.Response {
			calls++
			return routeReply(status, `{"error":{"code":"invalid_api_key"}}`)
		})
		s.config.Profiles[0].KeySlots = []string{"one"}
		result, err := routedCall(g, "pair")
		var refusal *providerHTTPError
		if !errors.As(err, &refusal) || refusal.Status != status || len(result.Attempts) != 1 || result.Attempts[0].Status != "rejected" {
			t.Fatalf("explicit auth denial HTTP %d: %+v %v", status, result, err)
		}
		result, err = routedCall(g, "first")
		if !errors.Is(err, errRejectedSlot) || calls != 1 || len(result.Attempts) != 0 {
			t.Fatalf("rejected credential attempted again: %+v %v", result, err)
		}
	}
}

func TestEmbeddedFailedFallbackCarriesUsageFinality(t *testing.T) {
	for _, final := range []bool{false, true} {
		name := "preliminary"
		if final {
			name = "final"
		}
		t.Run(name, func(t *testing.T) {
			g, store := routeFixture(t, func(r routeRequest) *http.Response {
				if r.model != "up-first" {
					return routeReply(200, `{"model":"served","choices":[{"message":{"content":"done"},"finish_reason":"stop"}],"usage":{"prompt_tokens":25,"completion_tokens":5}}`)
				}
				frames := []string{
					`{"type":"message_start","message":{"usage":{"input_tokens":25,"output_tokens":1,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}`,
				}
				if final {
					frames = append(frames, `{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":15}}`)
				}
				frames = append(frames, `{"type":"error","error":{"type":"overloaded_error"}}`)
				return imageGatewayResponse(200, "text/event-stream", providerSSE(frames...))
			})
			profile := &store.config.Profiles[0]
			profile.Kind = "anthropic"
			profile.KeySlots = []string{"one"}
			profile.Models[0].PreferredProtocol = "messages"
			profile.Models[0].Protocols = []string{"messages"}

			result, err := routedCall(g, "pair")
			if err != nil || result.Text != "done" || len(result.Attempts) != 2 {
				t.Fatalf("fallback not completed: %+v, %v", result, err)
			}
			attempt := result.Attempts[0]
			output := json.Number("1")
			if final {
				output = json.Number("15")
			}
			if attempt.Status == "completed" || attempt.UsagePreliminary == final ||
				attempt.Usage["output_tokens"] != output || result.Attempts[1].UsagePreliminary {
				t.Fatalf("fallback evidence: %+v", result.Attempts)
			}
		})
	}
}
