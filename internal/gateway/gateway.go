package gateway

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"scistation.local/desktop/internal/credentials"
	"scistation.local/desktop/internal/magpieconfig"
)

// Model describes one entry in the workspace model picker. Auto leaves the request's
// reasoning controls unset, including on models with no advertised levels.
type Model struct {
	ID                string   `json:"id"`
	Source            string   `json:"source"`
	Label             string   `json:"label"`
	Endpoints         []string `json:"endpoints"`
	Efforts           []string `json:"efforts"`
	ProfileID         string   `json:"profile_id,omitempty"`
	Protocols         []string `json:"protocols,omitempty"`
	PreferredProtocol string   `json:"preferred_protocol,omitempty"`
	InputModalities   []string `json:"input_modalities,omitempty"`
	preferred         string
	textOnly          bool
}
type Catalog struct {
	Models       []Model `json:"models"`
	DefaultModel string  `json:"default_model"`
	MagpieError  string  `json:"magpie_error,omitempty"`
}
type completion struct {
	Text               string
	Model              string
	Usage              map[string]any
	NonStandardPricing bool
	UsagePreliminary   bool
	ChargePreliminary  bool
}
type Gateway struct {
	embedded     EmbeddedProfiles
	router       routerState
	client       *http.Client
	bridgeConfig func(int) (magpieconfig.Config, error)
}

var localDialer = &net.Dialer{Timeout: 5 * time.Second}

// Resolve localhost locally for both schemes. Keeping the original URL host
// allows TLS to verify a localhost certificate while dialing a literal address.
var loopbackClient = &http.Client{
	Transport: &http.Transport{Proxy: nil, DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err == nil && strings.EqualFold(host, "localhost") {
			addr = net.JoinHostPort("127.0.0.1", port)
		}
		return localDialer.DialContext(ctx, network, addr)
	}, IdleConnTimeout: 90 * time.Second},
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func NewManagedGateway(profiles EmbeddedProfiles) *Gateway {
	return &Gateway{embedded: profiles, client: loopbackClient, bridgeConfig: magpieconfig.Load}
}

func (g *Gateway) settings() ProviderConfig {
	if g.embedded == nil {
		return ProviderConfig{}
	}
	return g.embedded.ProviderConfig()
}

type message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// Catalog reads only the enabled sources. Embedded entries are built from
// public metadata and remain usable if the separately configured bridge fails.
func (g *Gateway) Catalog(ctx context.Context) (Catalog, error) {
	if err := ctx.Err(); err != nil {
		return Catalog{}, err
	}
	settings := g.settings()
	c := Catalog{Models: settings.CatalogModels()}
	if len(c.Models) > 0 {
		c.DefaultModel = c.Models[0].ID
	}
	if !settings.ExternalMagpie.Enabled {
		return c, nil
	}
	cfg, err := g.bridgeConfig(settings.ExternalMagpie.Port)
	if err == nil {
		var external Catalog
		external, err = g.catalog(ctx, cfg, false)
		if err == nil {
			c.Models = append(c.Models, external.Models...)
			if c.DefaultModel == "" {
				c.DefaultModel = external.DefaultModel
			}
		}
	}
	if err != nil {
		if ctx.Err() != nil {
			return Catalog{}, ctx.Err()
		}
		if len(c.Models) == 0 {
			return Catalog{}, err
		}
		c.MagpieError = err.Error()
	}
	return c, nil
}

func (g *Gateway) bridgeBase(cfg magpieconfig.Config) (string, error) {
	selected := g.settings().ExternalMagpie
	if !selected.Enabled || selected.Port != cfg.Port {
		return "", errors.New("外部 Magpie 连接已关闭或端口已更改。")
	}
	if cfg.Port < 1 || cfg.Port > 65535 {
		return "", errors.New("Magpie 网关端口无效。")
	}
	return "http://127.0.0.1:" + strconv.Itoa(cfg.Port) + "/v1", nil
}
func (g *Gateway) catalog(ctx context.Context, cfg magpieconfig.Config, preferred bool) (Catalog, error) {
	parentCtx := ctx
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	base, err := g.bridgeBase(cfg)
	if err != nil {
		return Catalog{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/models", nil)
	if err != nil {
		return Catalog{}, err
	}
	req.Header.Set("User-Agent", "SciStation/2")
	req.Header.Set("Authorization", "Bearer "+magpieconfig.LoopbackIdentity)
	if preferred {
		req.Header.Set("X-Magpie-Drawers", "1")
	}
	resp, err := g.client.Do(req)
	if err != nil {
		if parentCtx.Err() != nil {
			return Catalog{}, parentCtx.Err()
		}
		if ctx.Err() == context.DeadlineExceeded {
			return Catalog{}, errors.New("读取 Magpie 模型目录超时，请检查本机网关。")
		}
		return Catalog{}, errors.New("无法连接本机 Magpie 网关。")
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return Catalog{}, &providerHTTPError{Status: resp.StatusCode}
	}
	var raw struct {
		Data []struct {
			ID        string   `json:"id"`
			Display   string   `json:"display_name"`
			Preferred string   `json:"magpie_prefers"`
			Owner     string   `json:"owned_by"`
			Kind      string   `json:"kind"`
			Endpoints []string `json:"native_endpoints"`
			Inputs    []string `json:"input_modalities"`
			Levels    []string `json:"reasoning_levels"`
			Supported []struct {
				Effort string `json:"effort"`
			} `json:"supported_reasoning_levels"`
		} `json:"data"`
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&raw) != nil || raw.Data == nil {
		return Catalog{}, errors.New("Magpie 返回的模型目录格式无效。")
	}
	out := Catalog{Models: []Model{}}
	seen := map[string]bool{}
	for _, m := range raw.Data {
		if !validProviderModelName(m.ID) || seen[m.ID] || (m.Kind != "" && m.Kind != "chat") {
			continue
		}
		seen[m.ID] = true
		source, name, explicit := strings.Cut(m.ID, "/")
		if !explicit {
			source, name = "group", m.ID
		}
		if safeCatalogLabel(m.Owner) {
			source = m.Owner
		}
		label := m.Display
		if !safeCatalogLabel(label) {
			label = name
		}
		levels := m.Levels
		if levels == nil {
			for _, l := range m.Supported {
				levels = append(levels, l.Effort)
			}
		}
		efforts := []string{"auto"}
		for _, level := range levels {
			if safeCatalogLabel(level) && !slices.Contains(efforts, level) {
				efforts = append(efforts, level)
			}
		}
		endpoints := []string{}
		for _, endpoint := range m.Endpoints {
			switch endpoint {
			case "/v1/chat/completions", "/v1/responses", "/v1/messages", "/v1beta/models":
				endpoints = append(endpoints, endpoint)
			}
		}
		textOnly := len(m.Inputs) > 0 && !slices.Contains(m.Inputs, "image") && !slices.Contains(m.Inputs, "vision")
		out.Models = append(out.Models, Model{ID: ExternalMagpieModelPrefix + m.ID, Source: source, Label: label, Endpoints: endpoints, Efforts: efforts, preferred: m.Preferred, textOnly: textOnly})
		if m.ID == cfg.Model {
			out.DefaultModel = ExternalMagpieModelPrefix + m.ID
		}
	}
	return out, nil
}

func safeCatalogLabel(value string) bool {
	return value != "" && len(value) <= 512 && strings.IndexFunc(value, unicode.IsControl) < 0 && !credentials.ContainsSecret(value)
}

// Generate obtains a response from the selected model or route.
func (g *Gateway) Generate(ctx context.Context, id, effort, rules, prompt, session string) (string, error) {
	return g.GenerateWithImages(ctx, id, effort, rules, prompt, session, nil)
}

// A supplied observer receives real provider output-text deltas only. An empty
// string retracts prior deltas if their stream is abandoned.
func (g *Gateway) GenerateWithImages(ctx context.Context, id, effort, rules, prompt, session string, images []InputImage, observer ...func(string)) (string, error) {
	result, err := g.GenerateWithEvidence(ctx, id, effort, rules, prompt, session, images, observer...)
	return result.Text, err
}

// GenerateWithEvidence returns the outcome and every dispatched attempt,
// including usage already reported when a later frame fails or is cancelled.
func (g *Gateway) GenerateWithEvidence(ctx context.Context, id, effort, rules, prompt, session string, images []InputImage, observer ...func(string)) (InvocationResult, error) {
	if err := ctx.Err(); err != nil {
		return InvocationResult{InvocationID: rand.Text(), Status: "cancelled", Attempts: []AttemptRecord{}}, err
	}
	if credentials.ContainsSecret(prompt) || credentials.ContainsSecret(rules) {
		return InvocationResult{InvocationID: rand.Text(), Status: "failed", Attempts: []AttemptRecord{}}, credentials.ErrSecretInPrompt
	}
	messages := []message{}
	if rules != "" {
		messages = append(messages, message{Role: "system", Content: rules})
	}
	messages = append(messages, message{Role: "user", Content: prompt})
	var callbacks streamCallbacks
	if len(observer) != 0 && observer[0] != nil {
		observed := false
		callbacks.text = func(delta string) error {
			if err := ctx.Err(); err != nil {
				return err
			}
			observed = true
			observer[0](delta)
			return nil
		}
		callbacks.reset = func() {
			if observed {
				observed = false
				observer[0]("")
			}
		}
	}
	settings := g.settings()
	var result InvocationResult
	var err error
	if alias, external := strings.CutPrefix(id, ExternalMagpieModelPrefix); external {
		result = InvocationResult{InvocationID: rand.Text(), Attempts: []AttemptRecord{}}
		if settings.ExternalMagpie.Enabled {
			err = g.invokeBridge(ctx, settings.ExternalMagpie.Port, alias, effort, messages, session, images, callbacks, &result)
		} else {
			err = errors.New("外部 Magpie 连接未启用。")
		}
	} else {
		result, err = g.invokeEmbedded(ctx, settings, id, effort, messages, images, callbacks)
	}
	// Pre-dispatch errors (e.g. a changed route) can follow a failed attempt.
	// The invocation outcome describes the logical call independently.
	result.Status = classifyAttempt(err, false).status
	var cooldown *CooldownError
	if errors.As(err, &cooldown) {
		result.Status = "rate_limited"
	}
	if n := len(result.Attempts); n > 0 && err != nil && result.Attempts[n-1].Status == "incomplete" {
		result.Status = "incomplete"
	}
	if err != nil {
		if callbacks.reset != nil {
			callbacks.reset()
		}
		result.Text = ""
	}
	return result, err
}

type streamCallbacks struct {
	text       func(string) error
	reset      func()
	dispatched func()
	committed  func()
}

func (g *Gateway) invokeBridge(ctx context.Context, port int, id, effort string, messages []message, session string, images []InputImage, callbacks streamCallbacks, result *InvocationResult) error {
	cfg, err := g.bridgeConfig(port)
	if err != nil {
		return err
	}
	// The extended list tells us the best protocol even for route groups
	// with no native_endpoints. Magpie omits optional bare aliases from that
	// list, so resolve a missing unqualified ID against its public list too.
	lookup := func(extended bool) (*Model, error) {
		cat, err := g.catalog(ctx, cfg, extended)
		if err != nil {
			return nil, err
		}
		for i := range cat.Models {
			if cat.Models[i].ID == ExternalMagpieModelPrefix+id {
				return &cat.Models[i], nil
			}
		}
		return nil, nil
	}
	selected, err := lookup(true)
	if err == nil && selected == nil && !strings.Contains(id, "/") {
		selected, err = lookup(false)
	}
	if err != nil {
		return err
	}
	if selected == nil {
		return errors.New("Magpie 当前目录中没有所选模型。")
	}
	if effort == "" {
		effort = "auto"
	}
	if !slices.Contains(selected.Efforts, effort) {
		return errors.New("Magpie 当前目录未列出所选思考程度。")
	}
	// Magpie natively accepts both OpenAI wire formats. For Anthropic-only,
	// Gemini-only and routed models its documented Chat translation handles the
	// vendor-specific thinking controls rather than guessing a token budget.
	protocol := "chat"
	if selected.preferred == "/v1/responses" || (selected.preferred == "" && slices.Contains(selected.Endpoints, "/v1/responses")) {
		protocol = "responses"
	}
	m := ProviderModel{Model: id, PreferredProtocol: protocol}
	committed := false
	callbacks.committed = func() { committed = true }
	attempt := func(wire []wireImage, sessionID string) error {
		base, err := g.bridgeBase(cfg)
		if err != nil {
			return err
		}
		p := ProviderProfile{Kind: "custom", BaseURL: base}
		req, err := providerRequest(ctx, p, m, magpieconfig.LoopbackIdentity, effort, messages, wire, true)
		if err != nil {
			return err
		}
		req.Header.Set("X-Magpie-Session", sessionID)
		attemptID := ""
		callbacks.dispatched = func() { attemptID = rand.Text() }
		answer, err := g.sendProviderRequest(req, protocol, magpieconfig.LoopbackIdentity, wire, callbacks)
		if attemptID != "" {
			record := AttemptRecord{
				InvocationID: result.InvocationID, AttemptID: attemptID, ProfileID: "external-magpie", Provider: "external-magpie",
				RequestedModel: id, ServedModel: answer.Model, Protocol: protocol, Usage: answer.Usage,
				UsagePreliminary: answer.UsagePreliminary, ChargePreliminary: answer.ChargePreliminary,
				Status: classifyAttempt(err, committed).status,
			}
			result.Attempts = append(result.Attempts, record)
		}
		result.Text = answer.Text
		return err
	}
	if len(images) > 0 {
		if !selected.textOnly {
			err := attempt(makeWireImages(images), session+"-visual-"+rand.Text())
			if !errors.Is(err, errImageInputUnsupported) || committed || ctx.Err() != nil {
				return err
			}
		}
		messages[len(messages)-1].Content += imageUnavailable
	}
	return attempt(nil, session)
}
func obj(v any) map[string]any {
	m, ok := v.(map[string]any)
	if !ok {
		return map[string]any{}
	}
	return m
}
func str(v any) string  { s, _ := v.(string); return s }
func array(v any) []any { s, _ := v.([]any); return s }
