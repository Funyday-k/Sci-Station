package gateway

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"scistation.local/desktop/internal/magpieconfig"
)

type gatewayTransport func(*http.Request) (*http.Response, error)

func (f gatewayTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

type catalogFixture struct{ config ProviderConfig }

func (f *catalogFixture) ProviderConfig() ProviderConfig                    { return f.config }
func (*catalogFixture) ResolveSlot(ProviderProfile, string) (string, error) { return "", nil }

func newGateway(port func() int) *Gateway {
	g := NewManagedGateway(&catalogFixture{ProviderConfig{ExternalMagpie: ExternalMagpie{Enabled: true, Port: port()}}})
	g.bridgeConfig = func(port int) (magpieconfig.Config, error) { return magpieconfig.Config{Port: port}, nil }
	return g
}

func TestRouteGroupPreferredResponsesAndPublicAlias(t *testing.T) {
	g := newGateway(func() int { return 9999 })
	g.client = &http.Client{Transport: gatewayTransport(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Authorization") != "Bearer magpie-sci-station" {
			t.Error("missing local Magpie attribution")
		}
		var body string
		switch r.URL.Path {
		case "/v1/models":
			if r.Header.Get("X-Magpie-Drawers") != "" {
				body = `{"data":[{"id":"committee","owned_by":"group","magpie_prefers":"/v1/responses","reasoning_levels":["max"]}]}`
			} else {
				body = `{"data":[{"id":"committee","owned_by":"group","reasoning_levels":["max"]},{"id":"alias","owned_by":"vendor"}]}`
			}
		case "/v1/responses":
			var p struct {
				Model     string
				Reasoning struct{ Effort string }
			}
			if err := json.NewDecoder(r.Body).Decode(&p); err != nil || p.Model != "committee" || p.Reasoning.Effort != "max" {
				t.Errorf("wrong response fields: %+v %v", p, err)
			}
			body = `{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}`
		case "/v1/chat/completions":
			var p map[string]any
			if err := json.NewDecoder(r.Body).Decode(&p); err != nil || p["model"] != "alias" || p["reasoning_effort"] != nil {
				t.Errorf("wrong alias request: %v", p)
			}
			body = `{"choices":[{"finish_reason":"stop","message":{"content":"ok"}}]}`
		default:
			t.Errorf("unexpected endpoint %s", r.URL.Path)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{"Content-Type": {"application/json"}}}, nil
	})}
	catalog, err := g.Catalog(context.Background())
	if err != nil || len(catalog.Models) != 2 {
		t.Fatalf("public catalog missing alias: %v %v", catalog, err)
	}
	for _, tc := range []struct{ id, effort string }{{"committee", "max"}, {"alias", "auto"}} {
		if text, err := g.Generate(context.Background(), ExternalMagpieModelPrefix+tc.id, tc.effort, "", "input", "session"); err != nil || text != "ok" {
			t.Fatalf("%s: %q %v", tc.id, text, err)
		}
	}
}

func TestBridgeOptInAndSourceQualifiedAlias(t *testing.T) {
	config := providerCatalogFixture()
	config.Profiles[0].Models[0].ID = "shared"
	cfg, err := NormalizeProviderConfig(config)
	if err != nil {
		t.Fatal(err)
	}
	profiles := &catalogFixture{cfg}
	g := NewManagedGateway(profiles)
	loads, gets, posts := 0, 0, 0
	g.bridgeConfig = func(port int) (magpieconfig.Config, error) { loads++; return magpieconfig.Config{Port: port}, nil }
	disableOnRead := false
	g.client = &http.Client{Transport: gatewayTransport(func(req *http.Request) (*http.Response, error) {
		if req.Method == "GET" {
			gets++
			if disableOnRead {
				profiles.config.ExternalMagpie.Enabled = false
			}
			return imageGatewayResponse(200, "application/json", `{"data":[{"id":"shared"}]}`), nil
		}
		posts++
		return imageGatewayResponse(200, "application/json", routeSuccess), nil
	})}
	external := ExternalMagpieModelPrefix + "shared"
	ctx := context.Background()
	initial, err := g.Catalog(ctx)
	if err != nil || len(initial.Models) != 2 {
		t.Fatalf("embedded catalog: %+v %v", initial, err)
	}
	if _, err := g.Generate(ctx, external, "auto", "", "prompt", ""); err == nil || loads+gets+posts != 0 {
		t.Fatal("disabled bridge used")
	}
	profiles.config.ExternalMagpie = ExternalMagpie{Enabled: true, Port: 9100}
	c, err := g.Catalog(ctx)
	if err != nil || len(c.Models) != 3 || c.Models[0].ID != "shared" || c.Models[2].ID != external {
		t.Fatalf("alias collision: %+v %v", c, err)
	}
	result, err := g.GenerateWithEvidence(ctx, external, "auto", "", "hello", "session", nil)
	if err != nil || result.Status != "completed" || result.Text != "done" || len(result.Attempts) != 1 || result.Attempts[0].RequestedModel != "shared" || result.Attempts[0].AttemptID == "" || posts != 1 {
		t.Fatalf("enabled bridge: %+v %v", result, err)
	}
	disableOnRead = true
	result, err = g.GenerateWithEvidence(ctx, external, "auto", "", "private text", "session", nil)
	if err == nil || result.Status != "failed" || len(result.Attempts) != 0 || posts != 1 {
		t.Fatal("bridge received a prompt after opt-out")
	}
}
