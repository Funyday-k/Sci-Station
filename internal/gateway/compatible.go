package gateway

import (
	"context"
	"errors"
	"math"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"scistation.local/desktop/internal/credentials"
)

const compatibleModelPrefix = "sci-station-byok/"

var errKeyEcho = errors.New("模型服务在输出中返回了凭证，发言已停止")

// CompatibleProfile is the v1 on-disk record and the original Settings form.
type CompatibleProfile struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	BaseURL     string  `json:"base_url"`
	Model       string  `json:"model"`
	Temperature float64 `json:"temperature"`
	MaxTokens   int     `json:"max_tokens"`
	Vision      bool    `json:"vision"`
}

func (p CompatibleProfile) CatalogModel() Model {
	return Model{ID: compatibleModelPrefix + p.ID, Source: "openai-compatible", Label: p.Name, Endpoints: []string{"/chat/completions"}, Efforts: []string{"auto"}}
}

// ProviderProfile retains the original model selection and OS vault binding.
func (p CompatibleProfile) ProviderProfile() ProviderProfile {
	inputs := []string{"text"}
	if p.Vision {
		inputs = append(inputs, "image")
	}
	return ProviderProfile{ID: p.ID, Name: p.Name, Kind: "custom", BaseURL: p.BaseURL, Enabled: true, KeySlots: []string{credentials.DefaultProviderSlot}, Models: []ProviderModel{{
		ID: compatibleModelPrefix + p.ID, Model: p.Model, Protocols: []string{"chat"}, PreferredProtocol: "chat", InputModalities: inputs, Efforts: []string{"auto"}, Temperature: &p.Temperature, MaxTokens: p.MaxTokens,
	}}}
}

func NormalizeCompatibleProfile(p CompatibleProfile) (CompatibleProfile, error) {
	p.Name = strings.TrimSpace(p.Name)
	p.Model = strings.TrimSpace(p.Model)
	if p.Name == "" || utf8.RuneCountInString(p.Name) > 80 || strings.IndexFunc(p.Name, unicode.IsControl) >= 0 || credentials.ContainsSecret(p.Name) {
		return p, errors.New("请输入不超过 80 字且不含凭据的配置名称")
	}
	if !validProviderModelName(p.Model) {
		return p, errors.New("请输入有效的服务端模型 ID")
	}
	if math.IsNaN(p.Temperature) || p.Temperature < 0 || p.Temperature > 2 || p.MaxTokens < 0 || p.MaxTokens > 10_000_000 {
		return p, errors.New("温度应在 0–2 之间，输出限制可留空或填写 1–10000000")
	}
	base, _, err := normalizeProviderEndpoint(p.BaseURL)
	p.BaseURL = base
	return p, err
}

// TestCompatible uses the same Chat adapter as a normal call. Bind saved
// credentials to the current profile before testing the submitted model.
func (g *Gateway) TestCompatible(ctx context.Context, draft CompatibleProfile, typedKey string) error {
	draft, err := NormalizeCompatibleProfile(draft)
	if err != nil {
		return err
	}
	p := draft.ProviderProfile()
	m := p.Models[0]
	slot := ""
	if typedKey == "" && draft.ID != "" {
		config := g.settings()
		index := slices.IndexFunc(config.Profiles, func(saved ProviderProfile) bool {
			return saved.ID == draft.ID && saved.Kind == "custom" && saved.BaseURL == draft.BaseURL
		})
		if index < 0 {
			return errors.New("模型配置已更改，请重新读取")
		}
		p = config.Profiles[index]
		slot = credentials.DefaultProviderSlot
	}
	return g.TestProvider(ctx, p, m, slot, typedKey)
}

// The original Settings allowed an empty first credential for loopback.
func allowsAnonymousProvider(p ProviderProfile, m ProviderModel, slot string) bool {
	_, local, err := normalizeProviderEndpoint(p.BaseURL)
	legacy := slot == credentials.DefaultProviderSlot && p.Kind == "custom" && m.ID == compatibleModelPrefix+p.ID
	return err == nil && local && (slot == "" || legacy)
}

// TestProvider sends one connection check to the displayed model and endpoint.
// A transient typed credential never triggers a vault lookup or route fallback.
func (g *Gateway) TestProvider(ctx context.Context, p ProviderProfile, m ProviderModel, slot, typedKey string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	base, _, err := normalizeProviderEndpoint(p.BaseURL)
	if err != nil {
		return err
	}
	p.BaseURL = base
	key := typedKey
	if key == "" && slot != "" {
		if g.embedded == nil || !slices.Contains(p.KeySlots, slot) {
			return errors.New("无可用的模型凭据槽位")
		}
		key, err = g.embedded.ResolveSlot(p, slot)
		if err != nil {
			return errors.New("无法读取模型服务凭据")
		}
		if key == "" && !allowsAnonymousProvider(p, m, slot) {
			return errMissingSlot
		}
	}
	// A non-streaming Gemini check exercises generateContent. The original
	// Settings Chat check retains streaming negotiation for compatible hosts.
	_, err = g.providerAttempt(ctx, p, m, key, "auto", []message{{Role: "user", Content: "Reply with OK."}}, nil, m.PreferredProtocol != "gemini", streamCallbacks{})
	return err
}
