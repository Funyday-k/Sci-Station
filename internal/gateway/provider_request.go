package gateway

// Protocol shapes adapted from github.com/yetone/magpie at
// 4716a77ff9f8e6bd7ff64780f81674de0fee805e (MIT, copyright 2026 yetone):
// internal/gateway/{responses,chat,anthropic,gemini,gemini_level_body,deepseek_schema}.go
// and internal/provider/gemini_api.go. See the root LICENSE.

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"scistation.local/desktop/internal/credentials"
)

var errKeyEcho = errors.New("模型服务在输出中返回了凭证，发言已停止")

type providerHTTPError struct {
	Status      int
	RetryAfter  string
	KeyRejected bool
}

func (e *providerHTTPError) Error() string {
	return fmt.Sprintf("模型服务返回 HTTP %d。", e.Status)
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
		if key == "" {
			return errMissingSlot
		}
	}
	// A non-streaming Gemini check exercises generateContent. Other protocols
	// exercise streaming negotiation.
	_, err = g.providerAttempt(ctx, p, m, key, "auto", []message{{Role: "user", Content: "Reply with OK."}}, nil, m.PreferredProtocol != "gemini", streamCallbacks{})
	return err
}

func (g *Gateway) providerAttempt(ctx context.Context, p ProviderProfile, m ProviderModel, slotKey, effort string, msgs []message, images []wireImage, stream bool, cb streamCallbacks) (completion, error) {
	if err := ctx.Err(); err != nil {
		return completion{}, err
	}
	for _, msg := range msgs {
		if credentials.ContainsSecret(msg.Content) || slotKey != "" && strings.Contains(msg.Content, slotKey) {
			return completion{}, credentials.ErrSecretInPrompt
		}
	}
	req, err := providerRequest(ctx, p, m, slotKey, effort, msgs, images, stream)
	if err != nil {
		return completion{}, err
	}
	return g.sendProviderRequest(req, m.PreferredProtocol, slotKey, images, cb)
}

func (g *Gateway) sendProviderRequest(req *http.Request, protocol, key string, images []wireImage, cb streamCallbacks) (completion, error) {
	ctx := req.Context()
	if err := ctx.Err(); err != nil {
		return completion{}, err
	}
	client := g.client
	if client == nil {
		client = loopbackClient
	}
	// Refuse every redirect, including redirects on the original origin.
	noRedirect := *client
	noRedirect.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

	if cb.dispatched != nil {
		cb.dispatched()
	}
	resp, err := noRedirect.Do(req)
	if err != nil {
		if err := ctx.Err(); err != nil {
			return completion{}, err
		}
		var certificate *tls.CertificateVerificationError
		if errors.As(err, &certificate) {
			return completion{}, errors.New("无法验证模型服务的 TLS 证书。")
		}
		var opErr *net.OpError
		var networkErr net.Error
		if errors.As(err, &opErr) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) ||
			errors.Is(err, net.ErrClosed) || errors.As(err, &networkErr) && networkErr.Timeout() {
			return completion{}, &providerHTTPError{Status: http.StatusServiceUnavailable}
		}
		return completion{}, errors.New("无法安全连接模型服务。")
	}
	defer resp.Body.Close()
	if err := ctx.Err(); err != nil {
		return completion{}, err
	}
	guard := newProviderOutputGuard(key, images)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var decoder providerDecoder
		event, _ := readProviderJSON(io.LimitReader(resp.Body, 16<<10))
		decoder.captureEvidence(protocol, event, true)
		guard.sanitizeMetadata(&decoder.result)
		if err := ctx.Err(); err != nil {
			return decoder.result, err
		}
		reportedStatus := providerStreamFailureStatus(obj(event["error"]), obj(obj(event["response"])["error"]), event)
		if len(images) != 0 && providerImageRejectionStatus(resp.StatusCode) && providerImageRejectionStatus(reportedStatus) && imageInputUnsupported(event) {
			return decoder.result, errImageInputUnsupported
		}
		return decoder.result, &providerHTTPError{Status: resp.StatusCode, KeyRejected: (resp.StatusCode == 400 || resp.StatusCode == 403) && reportedStatus == http.StatusUnauthorized, RetryAfter: providerRetryAfter(resp.Header.Get("Retry-After"))}
	}

	guarded := cb
	guarded.text = func(delta string) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if delta != "" && cb.committed != nil {
			cb.committed()
		}
		return guard.delta(delta, cb.text, cb.reset)
	}
	result, err := decodeProviderCompletion(resp, protocol, len(images) != 0, guarded)
	guard.sanitizeMetadata(&result)
	if err := ctx.Err(); err != nil {
		result.Text = ""
		return result, err
	}
	if err != nil {
		result.Text = ""
		return result, err
	}
	result.Text, err = guard.sanitizeText(result.Text, images)
	if err != nil {
		return result, err
	}
	if guard.pending != "" && cb.text != nil {
		if err := cb.text(guard.pending); err != nil {
			result.Text = ""
			return result, err
		}
	}
	return result, nil
}

func providerRetryAfter(value string) string {
	value = strings.TrimSpace(value)
	if seconds, err := strconv.ParseUint(value, 10, 32); err == nil {
		return strconv.FormatUint(seconds, 10)
	}
	if when, err := http.ParseTime(value); err == nil {
		return when.UTC().Format(http.TimeFormat)
	}
	return ""
}

func providerRequest(ctx context.Context, p ProviderProfile, m ProviderModel, key, effort string, msgs []message, images []wireImage, stream bool) (*http.Request, error) {
	if !validProviderModelName(m.Model) {
		return nil, errors.New("模型 ID 无效。")
	}
	base, local, err := normalizeProviderEndpoint(p.BaseURL)
	if err != nil {
		return nil, err
	}
	if (p.Kind == "ollama" || p.Kind == "vllm") && !local {
		return nil, errors.New("本机模型服务需要使用回环地址。")
	}
	if key == "" && !local {
		return nil, errors.New("请为模型服务配置 API Key。")
	}
	if len(key) > 4096 || strings.IndexFunc(key, func(c rune) bool { return c < '!' || c > '~' }) >= 0 {
		return nil, errors.New("模型服务的 API Key 格式无效。")
	}
	if key != "" && (strings.Contains(base, key) || strings.Contains(m.Model, key)) {
		return nil, errors.New("模型服务地址或模型 ID 含有当前 API Key。")
	}
	suffix, payload, err := providerPayload(p.Kind, m, effort, msgs, images, stream)
	if err != nil {
		return nil, err
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, errors.New("模型请求参数无效。")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+suffix, bytes.NewReader(body))
	if err != nil {
		return nil, errors.New("模型服务地址无效。")
	}
	req.Header.Set("User-Agent", "SciStation/2")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if stream {
		req.Header.Set("Accept", "text/event-stream, application/json")
	}
	switch m.PreferredProtocol {
	case "messages":
		req.Header.Set("anthropic-version", "2023-06-01")
		if key != "" {
			req.Header.Set("x-api-key", key)
		}
	case "gemini":
		if key != "" {
			req.Header.Set("x-goog-api-key", key)
		}
	default:
		if key != "" {
			req.Header.Set("Authorization", "Bearer "+key)
		}
	}
	return req, nil
}

func providerPayload(kind string, model ProviderModel, effort string, msgs []message, images []wireImage, stream bool) (string, map[string]any, error) {
	if effort == "auto" {
		effort = ""
	}
	payload := map[string]any{"model": model.Model, "stream": stream}
	if model.Temperature != nil {
		payload["temperature"] = *model.Temperature
	}
	switch model.PreferredProtocol {
	case "chat":
		payload["messages"] = msgs
		if len(images) != 0 {
			payload["messages"] = imageMessages(msgs, images, false)
		}
		if stream && (kind == "openai" || kind == "deepseek" || kind == "vllm") {
			payload["stream_options"] = map[string]bool{"include_usage": true}
		}
		if model.MaxTokens > 0 {
			tokenField := "max_tokens"
			if kind == "openai" {
				tokenField = "max_completion_tokens"
			}
			payload[tokenField] = model.MaxTokens
		}
		if effort != "" {
			if kind == "deepseek" {
				if effort == "none" {
					payload["thinking"] = map[string]string{"type": "disabled"}
					return "/chat/completions", payload, nil
				}
				payload["thinking"] = map[string]string{"type": "enabled"}
			}
			payload["reasoning_effort"] = effort
		}
		return "/chat/completions", payload, nil
	case "responses":
		system, input := providerSystemMessages(msgs)
		if system != "" {
			payload["instructions"] = system
		}
		payload["input"] = input
		if len(images) != 0 {
			payload["input"] = imageMessages(input, images, true)
		}
		payload["store"] = false
		if model.MaxTokens > 0 {
			payload["max_output_tokens"] = model.MaxTokens
		}
		if effort != "" {
			payload["reasoning"] = map[string]string{"effort": effort}
		}
		return "/responses", payload, nil
	case "messages":
		body, err := providerMessagesBody(payload, model, effort, msgs, images)
		return "/messages", body, err
	case "gemini":
		return providerGeminiBody(model, effort, msgs, images, stream)
	default:
		return "", nil, errors.New("模型服务协议无效。")
	}
}

func providerSystemMessages(msgs []message) (string, []message) {
	var system []string
	input := make([]message, 0, len(msgs))
	for _, msg := range msgs {
		switch msg.Role {
		case "system", "developer":
			system = append(system, msg.Content)
		default:
			input = append(input, msg)
		}
	}
	return strings.Join(system, "\n\n"), input
}

var providerClaudeVersion = regexp.MustCompile(`(?:^|[^a-z0-9])(?:claude-)?(?:opus|sonnet|haiku|fable|mythos)-([0-9]{1,2})(?:[-.]([0-9]{1,2}))?(?:[^0-9]|$)`)

func providerMessagesBody(payload map[string]any, model ProviderModel, effort string, msgs []message, images []wireImage) (map[string]any, error) {
	system, msgs := providerSystemMessages(msgs)
	if system != "" {
		payload["system"] = system
	}
	payload["messages"] = providerContentBlocks(msgs, images, false)
	maxTokens := model.MaxTokens
	if maxTokens == 0 {
		maxTokens = 4096
	}
	switch effort {
	case "":
	case "none":
		payload["thinking"] = map[string]string{"type": "disabled"}
	default:
		var major, minor int
		if version := providerClaudeVersion.FindStringSubmatch(strings.ToLower(model.Model)); version != nil {
			major, _ = strconv.Atoi(version[1])
			minor, _ = strconv.Atoi(version[2])
		}
		switch {
		case major > 4 || major == 4 && minor >= 6:
			if major == 4 && minor == 6 && effort == "xhigh" {
				effort = "max"
			}
			payload["thinking"] = map[string]string{"type": "adaptive"}
			payload["output_config"] = map[string]string{"effort": effort}
		default:
			if model.MaxTokens > 0 && maxTokens < 2048 {
				return nil, errors.New("该模型的思考设置需要至少 2048 个输出令牌。")
			}
			budget := providerThinkingBudget(effort)
			if model.MaxTokens > 0 {
				budget = min(budget, maxTokens-1024)
			} else {
				maxTokens = max(maxTokens, budget+4096)
			}
			payload["thinking"] = map[string]any{"type": "enabled", "budget_tokens": budget}
		}
		delete(payload, "temperature")
	}
	payload["max_tokens"] = maxTokens
	return payload, nil
}

func providerThinkingBudget(effort string) int {
	switch effort {
	case "none":
		return 0
	case "minimal":
		return 1024
	case "medium":
		return 8192
	case "high":
		return 16384
	case "xhigh", "max":
		return 32000
	default:
		return 4096
	}
}

var providerGeminiGeneration = regexp.MustCompile(`(?:^|/)gemini-([0-9]+)(?:[.-]|$)`)
var providerGeminiSegment = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]*$`)

func providerGeminiBody(model ProviderModel, effort string, msgs []message, images []wireImage, stream bool) (string, map[string]any, error) {
	modelID := strings.TrimPrefix(model.Model, "models/")
	for _, segment := range strings.Split(modelID, "/") {
		if !providerGeminiSegment.MatchString(segment) {
			return "", nil, errors.New("Gemini 模型 ID 无效。")
		}
	}
	method := ":generateContent"
	if stream {
		method = ":streamGenerateContent?alt=sse"
	}
	system, msgs := providerSystemMessages(msgs)
	payload := map[string]any{"contents": providerContentBlocks(msgs, images, true)}
	if system != "" {
		payload["systemInstruction"] = map[string]any{"parts": []map[string]string{{"text": system}}}
	}
	config := make(map[string]any)
	if model.Temperature != nil {
		config["temperature"] = *model.Temperature
	}
	if model.MaxTokens > 0 {
		config["maxOutputTokens"] = model.MaxTokens
	}
	if effort != "" {
		modelIDLower := strings.ToLower(modelID)
		var generation int
		if version := providerGeminiGeneration.FindStringSubmatch(modelIDLower); version != nil {
			generation, _ = strconv.Atoi(version[1])
		}
		if generation >= 3 {
			switch {
			case effort == "max" || effort == "xhigh" && generation == 3:
				effort = "high"
			case effort == "none":
				effort = "low"
			case effort == "medium" && strings.HasPrefix(modelIDLower, "gemini-3-pro"):
				effort = "high"
			}
			config["thinkingConfig"] = map[string]string{"thinkingLevel": strings.ToUpper(effort)}
		} else {
			budget := providerThinkingBudget(effort)
			if strings.Contains(modelIDLower, "flash") {
				budget = min(24576, budget)
			}
			config["thinkingConfig"] = map[string]int{"thinkingBudget": budget}
		}
	}
	if len(config) != 0 {
		payload["generationConfig"] = config
	}
	return "/models/" + modelID + method, payload, nil
}

// Provider image blocks carry the preview bytes only on the final user turn.
func providerContentBlocks(msgs []message, images []wireImage, gemini bool) []map[string]any {
	wire := make([]map[string]any, 0, len(msgs))
	text := func(s string) map[string]any {
		if gemini {
			return map[string]any{"text": s}
		}
		return map[string]any{"type": "text", "text": s}
	}
	for i, msg := range msgs {
		parts := []map[string]any{text(msg.Content)}
		if i == len(msgs)-1 && msg.Role == "user" {
			for _, image := range images {
				mime, data := providerImageData(image)
				parts = append(parts, text("Image preview for material ID "+image.materialID))
				if gemini {
					parts = append(parts, map[string]any{"inlineData": map[string]string{"mimeType": mime, "data": data}})
				} else {
					parts = append(parts, map[string]any{"type": "image", "source": map[string]string{"type": "base64", "media_type": mime, "data": data}})
				}
			}
		}
		role, field := msg.Role, "content"
		if gemini {
			field = "parts"
			if role == "assistant" {
				role = "model"
			}
		}
		wire = append(wire, map[string]any{"role": role, field: parts})
	}
	return wire
}

func providerImageData(image wireImage) (string, string) {
	mime, data, _ := strings.Cut(strings.TrimPrefix(image.dataURL, "data:"), ";base64,")
	return mime, data
}

var providerServedModel = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._:@/+-]{0,511}$`)

const providerImageMarker = "data:image"

var errProviderImageEcho = errors.New("模型服务在输出中返回了图片预览数据，发言已停止。")

type providerOutputGuard struct {
	key          string
	imageMarkers []string
	hasImages    bool
	muted        bool
	pending      string
}

func newProviderOutputGuard(key string, images []wireImage) providerOutputGuard {
	guard := providerOutputGuard{key: key, hasImages: len(images) != 0}
	for _, image := range images {
		_, data := providerImageData(image)
		if data != "" {
			// Match before any preview data is emitted, including a typical
			// line-wrapped base64 echo that lacks the enclosing data URL.
			guard.imageMarkers = append(guard.imageMarkers, data[:min(len(data), 32)])
		}
	}
	return guard
}

func (g providerOutputGuard) containsKey(text string) bool {
	return g.key != "" && strings.Contains(text, g.key)
}

func (g providerOutputGuard) containsImage(text string) bool {
	if g.hasImages && strings.Contains(strings.ToLower(text), providerImageMarker) {
		return true
	}
	for _, marker := range g.imageMarkers {
		if strings.Contains(text, marker) {
			return true
		}
	}
	return false
}

func (g providerOutputGuard) check(text string) error {
	if g.containsKey(text) || credentials.ContainsSecret(text) {
		return errKeyEcho
	}
	if g.containsImage(text) {
		return errProviderImageEcho
	}
	return nil
}

func (g providerOutputGuard) sanitizeMetadata(result *completion) {
	if !providerServedModel.MatchString(result.Model) || g.check(result.Model) != nil {
		result.Model = ""
	}
	g.sanitizeUsage(result.Usage)
}

// Numeric credentials can also be echoed as a token count or a reported cost.
func (g providerOutputGuard) sanitizeUsage(usage map[string]any) {
	for name, value := range usage {
		switch value := value.(type) {
		case map[string]any:
			g.sanitizeUsage(value)
		case json.Number:
			// Billing amounts can arrive in scientific notation. Check the
			// decimal representation used by the normalized record as well.
			decimal, err := value.Float64()
			if g.check(value.String()) != nil || err == nil && g.check(strconv.FormatFloat(decimal, 'f', -1, 64)) != nil {
				delete(usage, name)
			}
		case string:
			if g.check(value) != nil {
				delete(usage, name)
			}
		}
	}
}

func (g providerOutputGuard) sanitizeText(text string, images []wireImage) (string, error) {
	if g.containsKey(text) || credentials.ContainsSecret(text) {
		return "", errKeyEcho
	}
	for _, image := range images {
		if image.dataURL != "" {
			text = strings.ReplaceAll(text, image.dataURL, "[image preview]")
		}
		if _, data := providerImageData(image); data != "" {
			text = strings.ReplaceAll(text, data, "[image preview]")
		}
	}
	if g.containsImage(text) {
		return "", errProviderImageEcho
	}
	return text, nil
}

func (g *providerOutputGuard) delta(text string, next func(string) error, reset func()) error {
	if g.muted {
		return nil
	}
	chunk := g.pending + text
	if g.containsKey(chunk) || credentials.ContainsSecret(chunk) {
		return errKeyEcho
	}
	if g.containsImage(chunk) {
		g.muted = true
		g.pending = ""
		if reset != nil {
			reset()
		}
		return nil
	}
	hold := credentials.SecretPrefixLength(chunk)
	if hold > 4096 {
		return errKeyEcho
	}
	hold = max(hold, providerEchoSuffix(chunk, g.key))
	if g.hasImages {
		hold = max(hold, providerEchoSuffix(strings.ToLower(chunk), providerImageMarker))
		for _, marker := range g.imageMarkers {
			hold = max(hold, providerEchoSuffix(chunk, marker))
		}
	}
	safe := len(chunk) - hold
	g.pending = chunk[safe:]
	if safe > 0 && next != nil {
		return next(chunk[:safe])
	}
	return nil
}

func providerEchoSuffix(text, value string) int {
	for n := min(len(text), len(value)-1); n > 0; n-- {
		if strings.HasSuffix(text, value[:n]) {
			return n
		}
	}
	return 0
}
