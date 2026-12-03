package gateway

import (
	"math"
	"slices"
	"strings"
	"testing"
)

func TestProviderCatalogPresets(t *testing.T) {
	cases := []struct {
		kind, model, base, protocol string
		efforts, inputs             []string
	}{
		{"openai", "gpt-5", "https://api.openai.com/v1", "responses", []string{"auto", "minimal", "low", "medium", "high"}, []string{"text", "image"}},
		{"openai", "gpt-5.5", "https://api.openai.com/v1", "responses", []string{"auto", "none", "low", "medium", "high", "xhigh"}, []string{"text", "image", "pdf"}},
		{"openai", "unlisted-model", "https://api.openai.com/v1", "responses", []string{"auto"}, nil},
		{"anthropic", "claude-sonnet-4-6", "https://api.anthropic.com/v1", "messages", []string{"auto", "low", "medium", "high", "max"}, []string{"text", "image", "pdf"}},
		{"gemini", "gemini-2.5-flash", "https://generativelanguage.googleapis.com/v1beta", "gemini", []string{"auto", "none", "low", "medium", "high"}, []string{"text", "image", "audio", "video", "pdf"}},
		{"deepseek", "deepseek-v4-pro", "https://api.deepseek.com/v1", "chat", []string{"auto", "none", "low", "high", "max"}, []string{"text"}},
		{"ollama", "llama3:8b", "http://127.0.0.1:11434/v1", "chat", []string{"auto"}, nil},
		{"vllm", "org/local-model", "http://127.0.0.1:8000/v1", "chat", []string{"auto"}, nil},
	}
	for _, tc := range cases {
		t.Run(tc.kind+"/"+tc.model, func(t *testing.T) {
			c := ProviderConfig{Version: ProviderConfigVersion, Profiles: []ProviderProfile{{
				ID: "profile", Name: "Examples", Kind: tc.kind, Enabled: true,
				KeySlots: []string{"slot"}, Models: []ProviderModel{{ID: "picker", Model: tc.model}},
			}}}
			normalized, err := NormalizeProviderConfig(c)
			if err != nil {
				t.Fatal(err)
			}
			profile := normalized.Profiles[0]
			model := profile.Models[0]
			if profile.BaseURL != tc.base || model.PreferredProtocol != tc.protocol ||
				!slices.Equal(model.Efforts, tc.efforts) || !slices.Equal(model.InputModalities, tc.inputs) {
				t.Fatalf("got base %q and model %+v", profile.BaseURL, model)
			}
			if normalized.ExternalMagpie.Enabled || normalized.ExternalMagpie.Port != DefaultExternalMagpiePort {
				t.Fatalf("unexpected bridge default %+v", normalized.ExternalMagpie)
			}
		})
	}

	c := providerCatalogFixture()
	p := &c.Profiles[0]
	p.BaseURL = "https://relay.example/v1"
	p.Models[0].Model = "gpt-5"
	normalized, err := NormalizeProviderConfig(c)
	if err != nil {
		t.Fatal(err)
	}
	model := normalized.Profiles[0].Models[0]
	if model.InputModalities != nil || !slices.Equal(model.Efforts, []string{"auto"}) {
		t.Fatalf("borrowed capabilities for a model on a different endpoint: %+v", model)
	}

	p.BaseURL = ""
	p.Models[0].Model = "gpt-4.1"
	normalized, err = NormalizeProviderConfig(c)
	if err != nil {
		t.Fatal(err)
	}
	model = normalized.Profiles[0].Models[0]
	if !slices.Equal(model.Protocols, []string{"responses", "chat"}) || model.PreferredProtocol != "responses" {
		t.Fatalf("did not separate supported and preferred protocols: %+v", model)
	}
}

func TestProviderCatalogProjection(t *testing.T) {
	c := providerCatalogFixture()
	c.Profiles[0].Models[0].Efforts = []string{"medium", "auto", "high"}
	c.Profiles[0].Models = append(c.Profiles[0].Models, ProviderModel{
		ID: "image", Model: "vendor-image-model", Protocols: []string{"chat"}, InputModalities: []string{"text", "image/png", "vision"},
	})
	c.Profiles[1].Models[0].InputModalities = []string{"text"}
	c.Routes = []Route{
		{ID: "mixed-unknown", Members: []string{"sci-station-byok/local", "native"}},
		{ID: "mixed-vision", Members: []string{"native", "image"}},
		{ID: "only-disabled", Members: []string{"disabled"}},
	}
	normalized, err := NormalizeProviderConfig(c)
	if err != nil {
		t.Fatal(err)
	}
	models := normalized.CatalogModels()
	gotIDs := make([]string, 0, len(models))
	for _, model := range models {
		gotIDs = append(gotIDs, model.ID)
	}
	if want := []string{"native", "image", "sci-station-byok/local", "mixed-unknown", "mixed-vision"}; !slices.Equal(gotIDs, want) {
		t.Fatalf("picker IDs = %v, want %v", gotIDs, want)
	}
	native, image, legacy, unknownRoute, visionRoute := models[0], models[1], models[2], models[3], models[4]
	if native.textOnly || native.ProfileID != "cloud" || native.Label != "Cloud · arbitrary-model" ||
		native.Source != "openai" || !slices.Equal(native.Efforts, []string{"auto", "medium", "high"}) {
		t.Fatalf("unexpected native picker model: %+v", native)
	}
	if legacy.Source != "openai-compatible" || legacy.Label != "Local" || !legacy.textOnly {
		t.Fatalf("unexpected migrated picker model: %+v", legacy)
	}
	if !slices.Equal(image.InputModalities, []string{"text", "image"}) || unknownRoute.InputModalities != nil ||
		!slices.Equal(visionRoute.InputModalities, []string{"text", "image"}) ||
		!slices.Equal(visionRoute.Protocols, []string{"responses", "chat"}) {
		t.Fatalf("unexpected capability projection: %+v %+v %+v", image, unknownRoute, visionRoute)
	}

	models[0].Protocols[0] = "changed"
	models[0].Efforts[0] = "changed"
	if normalized.Profiles[0].Models[0].Protocols[0] != "responses" || normalized.Profiles[0].Models[0].Efforts[0] != "auto" {
		t.Fatal("picker exposed config-owned slices")
	}
}

func TestProviderConfigRejectsInvalidRecords(t *testing.T) {
	credential := "sk-" + strings.Repeat("a", 24)
	cases := []struct {
		name   string
		change func(*ProviderConfig)
	}{
		{"future version", func(c *ProviderConfig) { c.Version++ }},
		{"enabled bridge without a port", func(c *ProviderConfig) { c.ExternalMagpie = ExternalMagpie{Enabled: true} }},
		{"invalid port", func(c *ProviderConfig) { c.ExternalMagpie.Port = 65536 }},
		{"duplicate profile", func(c *ProviderConfig) { c.Profiles[2].ID = c.Profiles[0].ID }},
		{"invalid profile ID", func(c *ProviderConfig) { c.Profiles[0].ID = "profile/other" }},
		{"empty name", func(c *ProviderConfig) { c.Profiles[0].Name = " " }},
		{"credential in name", func(c *ProviderConfig) { c.Profiles[0].Name = credential }},
		{"invalid provider", func(c *ProviderConfig) { c.Profiles[0].Kind = "unlisted" }},
		{"remote Ollama", func(c *ProviderConfig) {
			c.Profiles[0].Kind = "ollama"
			c.Profiles[0].BaseURL = "https://remote.example:11434/v1"
		}},
		{"missing remote slot", func(c *ProviderConfig) { c.Profiles[0].KeySlots = nil }},
		{"duplicate slot", func(c *ProviderConfig) { c.Profiles[0].KeySlots = []string{"slot", "slot"} }},
		{"credential as slot", func(c *ProviderConfig) { c.Profiles[0].KeySlots = []string{credential} }},
		{"duplicate model", func(c *ProviderConfig) { c.Profiles[2].Models[0].ID = "native" }},
		{"external namespace model", func(c *ProviderConfig) { c.Profiles[0].Models[0].ID = ExternalMagpieModelPrefix + "id" }},
		{"unrelated legacy ID", func(c *ProviderConfig) { c.Profiles[1].Models[0].ID = compatibleModelPrefix + "other" }},
		{"model whitespace", func(c *ProviderConfig) { c.Profiles[0].Models[0].Model = "two tokens" }},
		{"credential as model", func(c *ProviderConfig) { c.Profiles[0].Models[0].Model = credential }},
		{"unknown modality", func(c *ProviderConfig) { c.Profiles[0].Models[0].InputModalities = []string{"malformed"} }},
		{"credential as modality", func(c *ProviderConfig) { c.Profiles[0].Models[0].InputModalities = []string{"image/" + credential} }},
		{"invalid effort", func(c *ProviderConfig) { c.Profiles[0].Models[0].Efforts = []string{"unknown"} }},
		{"nonfinite temperature", func(c *ProviderConfig) {
			temperature := math.NaN()
			c.Profiles[0].Models[0].Temperature = &temperature
		}},
		{"invalid output limit", func(c *ProviderConfig) { c.Profiles[0].Models[0].MaxTokens = -1 }},
		{"unsupported protocol", func(c *ProviderConfig) { c.Profiles[0].Models[0].Protocols = []string{"messages"} }},
		{"duplicate protocol", func(c *ProviderConfig) { c.Profiles[0].Models[0].Protocols = []string{"chat", "chat"} }},
		{"absent custom protocol", func(c *ProviderConfig) { c.Profiles[1].Models[0].Protocols = nil }},
		{"invalid preferred protocol", func(c *ProviderConfig) { c.Profiles[1].Models[0].PreferredProtocol = "responses" }},
		{"model-route ID conflict", func(c *ProviderConfig) { c.Routes = []Route{{ID: "native", Members: []string{"native"}}} }},
		{"external namespace route", func(c *ProviderConfig) {
			c.Routes = []Route{{ID: ExternalMagpieModelPrefix + "route", Members: []string{"native"}}}
		}},
		{"dangling route member", func(c *ProviderConfig) { c.Routes = []Route{{ID: "route", Members: []string{"missing"}}} }},
		{"duplicate route members", func(c *ProviderConfig) {
			c.Routes = []Route{{ID: "route", Members: []string{"native", "native"}}}
		}},
		{"nested route", func(c *ProviderConfig) {
			c.Routes = []Route{{ID: "first", Members: []string{"native"}}, {ID: "second", Members: []string{"first"}}}
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c := providerCatalogFixture()
			tc.change(&c)
			_, err := NormalizeProviderConfig(c)
			if err == nil {
				t.Fatal("invalid configuration accepted")
			}
			if strings.Contains(err.Error(), credential) {
				t.Fatal("credential exposed through validation error")
			}
		})
	}
}

func TestProviderBaseValidation(t *testing.T) {
	cases := []struct {
		url, normalized string
		local           bool
	}{
		{"  https://API.Example/v1//  ", "https://api.example/v1", false},
		{"http://LocalHost:8181/v1/", "http://127.0.0.1:8181/v1", true},
		{"https://LocalHost:8182/v1/", "https://localhost:8182/v1", true},
		{"http://[::1]:8182/v1", "http://[::1]:8182/v1", true},
		{"/v1", "", false},
		{"http://not-local.example/v1", "", false},
		{"http://localhost./v1", "", false},
		{"https://user@remote.example/v1", "", false},
		{"https://remote.example/v1?", "", false},
		{"https://remote.example/v1#", "", false},
		{"https://remote.example:0/v1", "", false},
		{"https://remote.example:/v1", "", false},
		{"https://remote.example/v1/sk-" + strings.Repeat("a", 24), "", false},
		{"https://remote.example/v1/sk%2D" + strings.Repeat("a", 24), "", false},
		{"https://remote.example/%00/v1", "", false},
	}
	for _, tc := range cases {
		got, local, err := normalizeProviderEndpoint(tc.url)
		if tc.normalized == "" {
			if err == nil {
				t.Errorf("accepted invalid base URL %q", tc.url)
			}
		} else if err != nil || got != tc.normalized || local != tc.local {
			t.Errorf("normalization of %q = %q, %v, %v", tc.url, got, local, err)
		}
	}
}

func TestProviderConfigNormalizationDoesNotMutateInput(t *testing.T) {
	temperature := 0.25
	c := providerCatalogFixture()
	c.Profiles[0].Models[0].Temperature = &temperature
	c.Profiles[0].Models[0].Efforts = []string{"low"}
	c.Routes = []Route{{ID: "route", Members: []string{"native"}}}
	normalized, err := NormalizeProviderConfig(c)
	if err != nil {
		t.Fatal(err)
	}
	profile := &normalized.Profiles[0]
	model := &profile.Models[0]
	profile.KeySlots[0] = "changed"
	model.Efforts[1] = "changed"
	*model.Temperature = 1.0
	normalized.Routes[0].Members[0] = "changed"
	if c.Profiles[0].BaseURL != "" || len(c.Profiles[0].Models[0].Protocols) > 0 ||
		c.Profiles[0].KeySlots[0] != "slot" || c.Profiles[0].Models[0].Efforts[0] != "low" ||
		temperature != 0.25 || c.Routes[0].Members[0] != "native" {
		t.Fatal("normalizer shared mutable input")
	}
}

func providerCatalogFixture() ProviderConfig {
	return ProviderConfig{Version: ProviderConfigVersion, Profiles: []ProviderProfile{
		{ID: "cloud", Name: "Cloud", Kind: "openai", Enabled: true, KeySlots: []string{"slot"},
			Models: []ProviderModel{{ID: "native", Model: "arbitrary-model"}}},
		{ID: "local", Name: "Local", Kind: "custom", Enabled: true, BaseURL: "http://localhost:8989/v1",
			Models: []ProviderModel{{ID: compatibleModelPrefix + "local", Model: "llama3:8b", Protocols: []string{"chat"}}}},
		{ID: "disabled", Name: "Disabled", Kind: "gemini",
			Models: []ProviderModel{{ID: "disabled", Model: "unknown"}}},
	}}
}
