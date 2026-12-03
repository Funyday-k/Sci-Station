package gateway

import (
	"errors"
	"fmt"
	"math"
	"net"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"scistation.local/desktop/internal/credentials"
)

const (
	ProviderConfigVersion     = 2
	DefaultExternalMagpiePort = 3425
	ExternalMagpieModelPrefix = "external-magpie/"
)

// ProviderConfig stores public provider settings. Each key slot is an opaque
// handle for the desktop credential store.
type ProviderConfig struct {
	Version        int               `json:"version"`
	Profiles       []ProviderProfile `json:"profiles"`
	Routes         []Route           `json:"routes,omitempty"`
	ExternalMagpie ExternalMagpie    `json:"external_magpie"`
}

type ProviderProfile struct {
	ID       string          `json:"id"`
	Name     string          `json:"name"`
	Kind     string          `json:"kind"`
	BaseURL  string          `json:"base_url"`
	Enabled  bool            `json:"enabled"`
	KeySlots []string        `json:"key_slots"`
	Models   []ProviderModel `json:"models"`
}

type ProviderModel struct {
	ID                string   `json:"id"`
	Model             string   `json:"model"`
	Protocols         []string `json:"protocols"`
	PreferredProtocol string   `json:"preferred_protocol"`
	InputModalities   []string `json:"input_modalities"`
	Efforts           []string `json:"efforts"`
	Temperature       *float64 `json:"temperature,omitempty"`
	MaxTokens         int      `json:"max_tokens,omitempty"`
}

type Route struct {
	ID      string   `json:"id"`
	Members []string `json:"members"`
}

type ExternalMagpie struct {
	Enabled bool `json:"enabled"`
	Port    int  `json:"port"`
}

type providerPreset struct {
	baseURL   string
	protocols []string
	loopback  bool
}

// Endpoint and protocol defaults adapted from yetone/magpie
// (4716a77ff9f8e6bd7ff64780f81674de0fee805e), internal/provider/presets.go,
// native_endpoints.go and gemini_api.go. The MIT notice is retained in LICENSE.
var providerPresets = map[string]providerPreset{
	"openai":    {baseURL: "https://api.openai.com/v1", protocols: []string{"responses", "chat"}},
	"anthropic": {baseURL: "https://api.anthropic.com/v1", protocols: []string{"messages"}},
	"gemini":    {baseURL: "https://generativelanguage.googleapis.com/v1beta", protocols: []string{"gemini"}},
	"deepseek":  {baseURL: "https://api.deepseek.com/v1", protocols: []string{"chat"}},
	"ollama":    {baseURL: "http://127.0.0.1:11434/v1", protocols: []string{"chat"}, loopback: true},
	"vllm":      {baseURL: "http://127.0.0.1:8000/v1", protocols: []string{"chat"}, loopback: true},
	"custom":    {protocols: []string{"chat", "responses"}},
}

type presetCapabilities struct {
	inputs  []string
	efforts []string
}

// Keep this small offline set keyed by provider, protocol and exact upstream
// model ID. Model facts come from the pinned Magpie catalog snapshot and its
// reasoning tests. For Gemini 2.5 the application's labels select
// budgets within the model's budget range.
var defaultProviderCapabilities = map[[3]string]presetCapabilities{
	{"openai", "responses", "gpt-5"}:               {[]string{"text", "image"}, []string{"minimal", "low", "medium", "high"}},
	{"openai", "responses", "gpt-5-mini"}:          {[]string{"text", "image"}, []string{"minimal", "low", "medium", "high"}},
	{"openai", "responses", "gpt-5.5"}:             {[]string{"text", "image", "pdf"}, []string{"none", "low", "medium", "high", "xhigh"}},
	{"openai", "chat", "gpt-4.1"}:                  {[]string{"text", "image"}, nil},
	{"openai", "responses", "gpt-4.1"}:             {[]string{"text", "image", "pdf"}, nil},
	{"anthropic", "messages", "claude-sonnet-4-6"}: {[]string{"text", "image", "pdf"}, []string{"low", "medium", "high", "max"}},
	{"gemini", "gemini", "gemini-2.5-flash"}:       {[]string{"text", "image", "audio", "video", "pdf"}, []string{"none", "low", "medium", "high"}},
	{"gemini", "gemini", "gemini-2.5-pro"}:         {[]string{"text", "image", "audio", "video", "pdf"}, []string{"low", "medium", "high"}},
	{"gemini", "gemini", "gemini-3-flash-preview"}: {[]string{"text", "image", "audio", "video", "pdf"}, []string{"minimal", "low", "medium", "high"}},
	{"gemini", "gemini", "gemini-3.1-pro-preview"}: {[]string{"text", "image", "audio", "video", "pdf"}, []string{"low", "medium", "high"}},
	{"deepseek", "chat", "deepseek-v4-pro"}:        {[]string{"text"}, []string{"none", "low", "high", "max"}},
}

// NormalizeProviderConfig checks all IDs and endpoints before returning an
// independent copy. The desktop migrates earlier versions before calling it.
func NormalizeProviderConfig(c ProviderConfig) (ProviderConfig, error) {
	if c.Version != ProviderConfigVersion {
		return ProviderConfig{}, errors.New("不支持的模型提供方配置版本")
	}
	if c.ExternalMagpie.Port == 0 && !c.ExternalMagpie.Enabled {
		c.ExternalMagpie.Port = DefaultExternalMagpiePort
	}
	if c.ExternalMagpie.Port < 1 || c.ExternalMagpie.Port > 65535 {
		return ProviderConfig{}, errors.New("外部 Magpie 端口无效")
	}
	if len(c.Profiles) > 64 {
		return ProviderConfig{}, errors.New("最多可保存 64 个模型提供方")
	}

	c.Profiles = slices.Clone(c.Profiles)
	c.Routes = slices.Clone(c.Routes)
	profileIDs := make(map[string]bool, len(c.Profiles))
	modelIDs := make(map[string]bool)
	for i, p := range c.Profiles {
		if !validProviderConfigID(p.ID, false) || profileIDs[p.ID] {
			return ProviderConfig{}, errors.New("模型提供方 ID 无效或重复")
		}
		profileIDs[p.ID] = true
		normalized, err := normalizeProviderCatalogProfile(p)
		if err != nil {
			return ProviderConfig{}, fmt.Errorf("第 %d 个模型提供方：%w", i+1, err)
		}
		for _, model := range normalized.Models {
			if modelIDs[model.ID] {
				return ProviderConfig{}, errors.New("模型 ID 重复")
			}
			modelIDs[model.ID] = true
		}
		c.Profiles[i] = normalized
	}

	routeIDs := make(map[string]bool, len(c.Routes))
	for i, route := range c.Routes {
		if !validProviderConfigID(route.ID, true) || modelIDs[route.ID] ||
			routeIDs[route.ID] || strings.HasPrefix(route.ID, compatibleModelPrefix) {
			return ProviderConfig{}, errors.New("路由 ID 无效或重复")
		}
		routeIDs[route.ID] = true
		if len(route.Members) == 0 {
			return ProviderConfig{}, errors.New("路由需要至少一个模型")
		}
		members := make(map[string]bool, len(route.Members))
		for _, id := range route.Members {
			if !modelIDs[id] || members[id] {
				return ProviderConfig{}, errors.New("路由成员必须是不同的已配置模型")
			}
			members[id] = true
		}
		c.Routes[i].Members = slices.Clone(route.Members)
	}
	return c, nil
}

func normalizeProviderCatalogProfile(p ProviderProfile) (ProviderProfile, error) {
	p.Name = strings.TrimSpace(p.Name)
	if p.Name == "" || !utf8.ValidString(p.Name) || utf8.RuneCountInString(p.Name) > 80 ||
		strings.IndexFunc(p.Name, unicode.IsControl) >= 0 || credentials.ContainsSecret(p.Name) {
		return p, errors.New("请输入不超过 80 字且不含凭据的配置名称")
	}
	preset, ok := providerPresets[p.Kind]
	if !ok {
		return p, errors.New("模型提供方类型无效")
	}
	if strings.TrimSpace(p.BaseURL) == "" {
		p.BaseURL = preset.baseURL
	}
	endpoint, loopback, err := normalizeProviderEndpoint(p.BaseURL)
	if err != nil {
		return p, err
	}
	if preset.loopback && !loopback {
		return p, errors.New("Ollama 和 vLLM 需要本机回环地址")
	}
	p.BaseURL = endpoint
	if p.Enabled && !loopback && len(p.KeySlots) == 0 {
		return p, errors.New("启用远程模型提供方需要至少一个凭据槽位")
	}
	slots := make(map[string]bool, len(p.KeySlots))
	for _, slot := range p.KeySlots {
		if !validProviderConfigID(slot, false) || slots[slot] {
			return p, errors.New("凭据槽位 ID 无效或重复")
		}
		slots[slot] = true
	}
	p.KeySlots = slices.Clone(p.KeySlots)
	p.Models = slices.Clone(p.Models)
	for i, model := range p.Models {
		normalized, err := normalizeProviderCatalogModel(p, preset, model)
		if err != nil {
			return p, fmt.Errorf("第 %d 个模型：%w", i+1, err)
		}
		p.Models[i] = normalized
	}
	return p, nil
}

func validProviderConfigID(id string, picker bool) bool {
	if id == "" || len(id) > 128 || credentials.ContainsSecret(id) {
		return false
	}
	if picker && strings.HasPrefix(id, ExternalMagpieModelPrefix) {
		return false
	}
	return strings.IndexFunc(id, func(c rune) bool {
		return (c < 'a' || c > 'z') && (c < 'A' || c > 'Z') && (c < '0' || c > '9') &&
			c != '-' && c != '_' && (!picker || !strings.ContainsRune("./:@", c))
	}) < 0
}

func normalizeProviderEndpoint(raw string) (string, bool, error) {
	raw = strings.TrimSpace(raw)
	invalid := errors.New("请输入有效且不含凭据的 API Base URL")
	if len(raw) > 2048 || strings.ContainsAny(raw, "?#\\") || credentials.ContainsSecret(raw) {
		return "", false, invalid
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || strings.HasSuffix(u.Host, ":") ||
		u.User != nil || u.Opaque != "" || u.RawPath != "" || strings.Contains(u.Hostname(), "%") ||
		strings.IndexFunc(u.Path, unicode.IsControl) >= 0 || credentials.ContainsSecret(u.Path) {
		return "", false, invalid
	}
	if port := u.Port(); port != "" {
		n, err := strconv.Atoi(port)
		if err != nil || n < 1 || n > 65535 {
			return "", false, errors.New("API Base URL 的端口无效")
		}
	}
	host := strings.ToLower(u.Hostname())
	loopback := host == "localhost" || net.ParseIP(host).IsLoopback()
	if u.Scheme != "https" && (u.Scheme != "http" || !loopback) {
		return "", false, errors.New("API Base URL 需要 HTTPS。本机回环地址支持 HTTP")
	}
	u.Host = strings.ToLower(u.Host)
	if u.Scheme == "http" && host == "localhost" {
		port := u.Port()
		u.Host = "127.0.0.1"
		if port != "" {
			u.Host = net.JoinHostPort(u.Host, port)
		}
	}
	u.Path = strings.TrimRight(u.Path, "/")
	return u.String(), loopback, nil
}

func normalizeProviderCatalogModel(p ProviderProfile, preset providerPreset, m ProviderModel) (ProviderModel, error) {
	if !validProviderConfigID(m.ID, true) ||
		(strings.HasPrefix(m.ID, compatibleModelPrefix) && (p.Kind != "custom" || m.ID != compatibleModelPrefix+p.ID)) {
		return m, errors.New("模型 ID 无效")
	}
	m.Model = strings.TrimSpace(m.Model)
	if !validProviderModelName(m.Model) {
		return m, errors.New("请输入有效且不含凭据的服务端模型 ID")
	}
	if m.Temperature != nil {
		value := *m.Temperature
		if math.IsNaN(value) || value < 0 || value > 2 {
			return m, errors.New("温度应在 0–2 之间")
		}
		m.Temperature = &value
	}
	if m.MaxTokens < 0 || m.MaxTokens > 10_000_000 {
		return m, errors.New("输出限制可留空或填写 1–10000000")
	}
	if len(m.Protocols) == 0 {
		switch {
		case m.PreferredProtocol != "":
			m.Protocols = []string{m.PreferredProtocol}
		case p.Kind == "custom":
			return m, errors.New("自定义模型需要指定协议")
		default:
			m.Protocols = preset.protocols[:1]
			if p.BaseURL == preset.baseURL {
				for _, protocol := range preset.protocols[1:] {
					if _, known := defaultProviderCapabilities[[3]string{p.Kind, protocol, m.Model}]; known {
						m.Protocols = append(slices.Clone(m.Protocols), protocol)
					}
				}
			}
		}
	}
	protocols := make(map[string]bool, len(m.Protocols))
	for _, protocol := range m.Protocols {
		if !slices.Contains(preset.protocols, protocol) || protocols[protocol] {
			return m, errors.New("模型协议无效或重复")
		}
		protocols[protocol] = true
	}
	m.Protocols = slices.Clone(m.Protocols)
	if m.PreferredProtocol == "" {
		m.PreferredProtocol = m.Protocols[0]
		if p.Kind != "custom" && protocols[preset.protocols[0]] {
			m.PreferredProtocol = preset.protocols[0]
		}
	}
	if !protocols[m.PreferredProtocol] {
		return m, errors.New("首选协议必须是模型支持的协议")
	}

	if p.BaseURL == preset.baseURL {
		facts := defaultProviderCapabilities[[3]string{p.Kind, m.PreferredProtocol, m.Model}]
		if m.InputModalities == nil {
			m.InputModalities = facts.inputs
		}
		if m.Efforts == nil {
			m.Efforts = facts.efforts
		}
	}
	inputs, err := normalizeProviderModalities(m.InputModalities)
	if err != nil {
		return m, err
	}
	m.InputModalities = inputs
	m.Efforts = appendDistinctCatalogValues([]string{"auto"}, m.Efforts)
	for _, effort := range m.Efforts {
		switch effort {
		case "auto", "none", "minimal", "low", "medium", "high", "xhigh", "max":
		default:
			return m, errors.New("模型推理等级无效")
		}
	}
	return m, nil
}

func validProviderModelName(model string) bool {
	return model != "" && len(model) <= 512 && utf8.ValidString(model) &&
		strings.IndexFunc(model, func(c rune) bool { return unicode.IsSpace(c) || unicode.IsControl(c) }) < 0 &&
		!credentials.ContainsSecret(model)
}

// Collapse source media types into picker capabilities while retaining nil
// for models whose capabilities have not been declared.
func normalizeProviderModalities(values []string) ([]string, error) {
	if values == nil {
		return nil, nil
	}
	out := make([]string, 0, len(values))
	for _, value := range values {
		if !utf8.ValidString(value) || strings.IndexFunc(value, unicode.IsControl) >= 0 || credentials.ContainsSecret(value) {
			return nil, errors.New("模型输入模态无效")
		}
		value = strings.ToLower(strings.TrimSpace(value))
		switch value {
		case "application/pdf":
			value = "pdf"
		case "vision":
			value = "image"
		}
		if kind, media, ok := strings.Cut(value, "/"); ok && media != "" {
			switch kind {
			case "text", "image", "audio", "video":
				value = kind
			}
		}
		switch value {
		case "text", "image", "audio", "video", "pdf":
			if !slices.Contains(out, value) {
				out = append(out, value)
			}
		default:
			return nil, errors.New("模型输入模态无效")
		}
	}
	return out, nil
}

var catalogProtocolEndpoints = map[string]string{
	"responses": "/v1/responses",
	"chat":      "/v1/chat/completions",
	"messages":  "/v1/messages",
	"gemini":    "/v1beta/models",
}

func catalogEndpoints(protocols []string) []string {
	endpoints := make([]string, 0, len(protocols))
	for _, protocol := range protocols {
		endpoints = append(endpoints, catalogProtocolEndpoints[protocol])
	}
	return endpoints
}

func appendDistinctCatalogValues(target, values []string) []string {
	for _, value := range values {
		if !slices.Contains(target, value) {
			target = append(target, value)
		}
	}
	return target
}

// CatalogModels projects validated settings into picker entries without
// resolving keys or contacting providers. Disabled models and routes with no
// enabled members stay out of the picker.
func (c ProviderConfig) CatalogModels() []Model {
	out := []Model{}
	lookup := make(map[string]Model)
	for _, p := range c.Profiles {
		if !p.Enabled {
			continue
		}
		for _, m := range p.Models {
			source, label := p.Kind, p.Name+" · "+m.Model
			if p.Kind == "custom" {
				source = "openai-compatible"
			}
			if strings.HasPrefix(m.ID, compatibleModelPrefix) {
				label = p.Name
			}
			entry := Model{
				ID: m.ID, Source: source, Label: label, ProfileID: p.ID,
				Endpoints: catalogEndpoints(m.Protocols), Efforts: slices.Clone(m.Efforts),
				Protocols: slices.Clone(m.Protocols), PreferredProtocol: m.PreferredProtocol,
				InputModalities: slices.Clone(m.InputModalities),
				textOnly:        len(m.InputModalities) != 0 && !slices.Contains(m.InputModalities, "image"),
			}
			lookup[m.ID] = entry
			out = append(out, entry)
		}
	}
	for _, route := range c.Routes {
		entry := Model{ID: route.ID, Source: "group", Label: route.ID}
		unknownInput := false
		for _, id := range route.Members {
			member, active := lookup[id]
			if !active {
				continue
			}
			entry.Protocols = appendDistinctCatalogValues(entry.Protocols, member.Protocols)
			entry.Efforts = appendDistinctCatalogValues(entry.Efforts, member.Efforts)
			entry.InputModalities = appendDistinctCatalogValues(entry.InputModalities, member.InputModalities)
			unknownInput = unknownInput || len(member.InputModalities) == 0
		}
		if len(entry.Protocols) > 0 {
			if unknownInput && !slices.Contains(entry.InputModalities, "image") {
				entry.InputModalities = nil
			}
			entry.Endpoints = catalogEndpoints(entry.Protocols)
			entry.textOnly = len(entry.InputModalities) != 0 && !slices.Contains(entry.InputModalities, "image")
			out = append(out, entry)
		}
	}
	return out
}
