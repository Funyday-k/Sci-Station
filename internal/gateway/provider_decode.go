package gateway

// Adapted from yetone/magpie (MIT), revision 4716a77ff9f8e6bd7ff64780f81674de0fee805e:
// internal/gateway/{sse,responses,chat,anthropic,codeassist}.go.
import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"strings"
)

const providerBodyLimit = 64 << 20

var (
	errProviderMalformed  = errors.New("模型服务返回了无效的发言格式")
	errProviderIncomplete = errors.New("模型服务在发言完成前停止了输出")
	errProviderRefused    = errors.New("模型服务拒绝生成这条发言")
	errProviderNoAnswer   = errors.New("模型服务没有返回可读的发言")
	errProviderFailure    = errors.New("模型服务报告发言失败")
	endProviderStream     = errors.New("provider stream reached its terminal event")
)

type providerDecoder struct {
	result                completion
	text                  strings.Builder
	terminal              bool
	stopReason            string
	outcome               error
	stream                bool
	hasImages             bool
	retryAfter            string
	callbacks             streamCallbacks
	nonStandardTier       bool
	nonStandardLocation   bool
	finalTokenUsage       bool
	finalGeminiCandidates bool
	finalGeminiThoughts   bool
}

// decodeProviderCompletion returns the usage observed before a failure, and
// leaves answer text unset unless the provider has completed the response.
func decodeProviderCompletion(resp *http.Response, protocol string, hasImages bool, cb streamCallbacks) (completion, error) {
	contentType, _, _ := strings.Cut(resp.Header.Get("Content-Type"), ";")
	ctx := context.Background()
	if resp.Request != nil {
		ctx = resp.Request.Context()
	}
	if err := ctx.Err(); err != nil {
		return completion{}, err
	}
	d := providerDecoder{
		stream:     strings.EqualFold(strings.TrimSpace(contentType), "text/event-stream"),
		hasImages:  hasImages,
		retryAfter: providerRetryAfter(resp.Header.Get("Retry-After")),
		callbacks:  cb,
	}
	body := &io.LimitedReader{R: resp.Body, N: providerBodyLimit + 1}
	var err error
	if d.stream {
		err = readProviderSSE(body, func(kind, data string) error {
			if err := ctx.Err(); err != nil {
				return err
			}
			if strings.TrimSpace(data) == "[DONE]" {
				if protocol == "chat" && d.terminal {
					return endProviderStream
				}
				return errProviderIncomplete
			}
			event, err := readProviderJSON(strings.NewReader(data))
			if err != nil {
				return err
			}
			if err := d.consume(protocol, kind, event); err != nil {
				return err
			}
			// Chat and Gemini can report usage in a separate trailing event.
			if d.terminal && (protocol == "responses" || protocol == "messages") {
				return endProviderStream
			}
			return nil
		})
	} else {
		var event map[string]any
		event, err = readProviderJSON(body)
		if err == nil {
			err = d.consume(protocol, "", event)
		}
	}
	d.result.UsagePreliminary = d.stream && len(d.result.Usage) > 0 && !d.finalTokenUsage
	if ctx.Err() != nil {
		return d.result, ctx.Err()
	}
	if err != nil {
		return d.result, err
	}
	if body.N == 0 {
		return d.result, errProviderMalformed
	}
	if d.outcome != nil {
		return d.result, d.outcome
	}
	if !d.terminal {
		return d.result, errProviderIncomplete
	}
	if strings.TrimSpace(d.text.String()) == "" {
		return d.result, errProviderNoAnswer
	}
	d.result.Text = d.text.String()
	return d.result, nil
}

func readProviderJSON(r io.Reader) (map[string]any, error) {
	var event map[string]any
	decoder := json.NewDecoder(r)
	decoder.UseNumber()
	if err := decoder.Decode(&event); err != nil || event == nil {
		return nil, errProviderMalformed
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return nil, errProviderMalformed
	}
	return event, nil
}

// readProviderSSE joins the data lines of each event and keeps its optional
// event name for protocols that use named events. Comments are keepalives.
func readProviderSSE(r io.Reader, consume func(kind, data string) error) error {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 4096), 8<<20)
	var kind string
	var data []string
	flush := func() error {
		defer func() { kind, data = "", nil }()
		if len(data) == 0 {
			return nil
		}
		return consume(kind, strings.Join(data, "\n"))
	}
	for scanner.Scan() {
		line := scanner.Text()
		switch {
		case line == "":
			if err := flush(); err != nil {
				if err == endProviderStream {
					return nil
				}
				return err
			}
		case strings.HasPrefix(line, "event:"):
			kind = strings.TrimSpace(line[len("event:"):])
		case strings.HasPrefix(line, "data:"):
			data = append(data, strings.TrimPrefix(line[len("data:"):], " "))
		}
	}
	if scanner.Err() != nil {
		return errProviderIncomplete
	}
	if err := flush(); err != endProviderStream {
		return err
	}
	return nil
}

func (d *providerDecoder) consume(protocol, kind string, event map[string]any) error {
	eventKind := str(event["type"])
	if eventKind == "" {
		eventKind = kind
	}
	response := obj(event["response"])
	failed := event["error"] != nil || eventKind == "error" || kind == "error" || response["error"] != nil || eventKind == "response.failed"
	terminal := !d.stream || failed || d.terminal || terminalUsageEvent(protocol, eventKind, event)
	d.captureEvidence(protocol, event, terminal)
	if failed {
		return d.failure(event)
	}
	switch protocol {
	case "responses":
		return d.responses(eventKind, event, response)
	case "chat":
		return d.chat(event)
	case "messages":
		return d.anthropic(eventKind, event)
	case "gemini":
		return d.gemini(event)
	default:
		return errProviderMalformed
	}
}

// Some APIs send a cumulative usage snapshot before the final stream event.
func terminalUsageEvent(protocol, kind string, event map[string]any) bool {
	switch protocol {
	case "responses":
		return kind == "response.completed" || kind == "response.incomplete" || kind == "response.cancelled"
	case "messages":
		return kind == "message_stop" || kind == "message_delta" && str(obj(event["delta"])["stop_reason"]) != ""
	case "chat":
		choice := providerPrimaryChoice(array(event["choices"]))
		return str(choice["finish_reason"]) != ""
	case "gemini":
		choice := providerPrimaryChoice(array(event["candidates"]))
		reason := str(choice["finishReason"])
		block := str(obj(event["promptFeedback"])["blockReason"])
		return reason != "" && reason != "FINISH_REASON_UNSPECIFIED" ||
			block != "" && block != "BLOCK_REASON_UNSPECIFIED"
	default:
		return false
	}
}

func (d *providerDecoder) output(text string) error {
	if text == "" || d.outcome == errProviderRefused {
		return nil
	}
	if d.terminal {
		return errProviderMalformed
	}
	d.text.WriteString(text)
	if d.stream && d.callbacks.text != nil {
		return d.callbacks.text(text)
	}
	return nil
}

func (d *providerDecoder) responses(kind string, event, response map[string]any) error {
	if !d.stream {
		response = event
	}
	switch kind {
	case "response.refusal.delta", "response.refusal.done":
		d.outcome = errProviderRefused
	case "response.content_part.added", "response.content_part.done":
		if str(obj(event["part"])["type"]) == "refusal" {
			d.outcome = errProviderRefused
		}
	case "response.output_item.done":
		_, err := providerResponsesText([]any{event["item"]})
		if err != nil {
			d.outcome = err
		}
	case "response.output_text.delta":
		delta, ok := event["delta"].(string)
		if !ok {
			return errProviderMalformed
		}
		return d.output(delta)
	case "response.incomplete":
		return providerResponseIncomplete(response)
	}
	if d.stream && kind != "response.completed" {
		return nil
	}
	if status, present := response["status"]; status != "completed" && !(d.stream && len(response) > 0 && !present) {
		return providerResponseIncomplete(response)
	}
	text, err := providerResponsesText(array(response["output"]))
	if err != nil {
		return err
	}
	if text != "" {
		d.text.Reset()
		d.text.WriteString(text)
	}
	d.terminal = true
	return nil
}

func providerResponseIncomplete(response map[string]any) error {
	if str(obj(response["incomplete_details"])["reason"]) == "content_filter" {
		return errProviderRefused
	}
	return errProviderIncomplete
}

func providerResponsesText(output []any) (string, error) {
	var text strings.Builder
	for _, entry := range output {
		item := obj(entry)
		role := str(item["role"])
		if str(item["type"]) != "message" || (role != "" && role != "assistant") {
			continue
		}
		for _, value := range array(item["content"]) {
			part := obj(value)
			switch str(part["type"]) {
			case "output_text":
				text.WriteString(str(part["text"]))
			case "refusal":
				return "", errProviderRefused
			}
		}
	}
	return text.String(), nil
}

// The request asks for one candidate. Honor index zero when the provider sends
// indexes and use the first entry for compatible services that omit them.
func providerPrimaryChoice(choices []any) map[string]any {
	for i, item := range choices {
		choice := obj(item)
		if choice["index"] == json.Number("0") || (i == 0 && choice["index"] == nil) {
			return choice
		}
	}
	return nil
}

func (d *providerDecoder) chat(event map[string]any) error {
	choice := providerPrimaryChoice(array(event["choices"]))
	part := obj(choice["message"])
	if d.stream {
		part = obj(choice["delta"])
	}
	reason := str(choice["finish_reason"])
	if str(part["refusal"]) != "" || reason == "content_filter" || reason == "refusal" {
		d.outcome = errProviderRefused
	}
	if obj(obj(part["extra_content"])["google"])["thought"] != true {
		switch content := part["content"].(type) {
		case string:
			if err := d.output(content); err != nil {
				return err
			}
		case []any:
			var text strings.Builder
			for _, entry := range content {
				contentPart := obj(entry)
				switch str(contentPart["type"]) {
				case "text":
					text.WriteString(str(contentPart["text"]))
				case "refusal":
					d.outcome = errProviderRefused
				}
			}
			if err := d.output(text.String()); err != nil {
				return err
			}
		case nil:
		default:
			return errProviderMalformed
		}
	}
	if reason != "" || !d.stream {
		if reason != "stop" && d.outcome == nil {
			d.outcome = errProviderIncomplete
		}
		d.terminal = true
	}
	return nil
}

func (d *providerDecoder) anthropic(kind string, event map[string]any) error {
	if !d.stream {
		if err := anthropicProviderStop(str(event["stop_reason"])); err != nil {
			return err
		}
		for _, entry := range array(event["content"]) {
			part := obj(entry)
			if str(part["type"]) == "refusal" {
				return errProviderRefused
			}
			if str(part["type"]) == "text" {
				d.text.WriteString(str(part["text"]))
			}
		}
		d.terminal = true
		return nil
	}
	switch kind {
	case "content_block_start":
		part := obj(event["content_block"])
		switch str(part["type"]) {
		case "text":
			return d.output(str(part["text"]))
		case "refusal":
			d.outcome = errProviderRefused
		}
	case "content_block_delta":
		part := obj(event["delta"])
		if str(part["type"]) == "text_delta" {
			text, ok := part["text"].(string)
			if !ok {
				return errProviderMalformed
			}
			return d.output(text)
		}
	case "message_delta":
		if reason := str(obj(event["delta"])["stop_reason"]); reason != "" {
			d.stopReason = reason
		}
	case "message_stop":
		if err := anthropicProviderStop(d.stopReason); err != nil {
			return err
		}
		d.terminal = true
	}
	return nil
}

func anthropicProviderStop(reason string) error {
	switch reason {
	case "end_turn", "stop_sequence":
		return nil
	case "refusal", "content_filter":
		return errProviderRefused
	default:
		return errProviderIncomplete
	}
}

func (d *providerDecoder) gemini(event map[string]any) error {
	if block := str(obj(event["promptFeedback"])["blockReason"]); block != "" && block != "BLOCK_REASON_UNSPECIFIED" {
		return errProviderRefused
	}
	choice := providerPrimaryChoice(array(event["candidates"]))
	reason := str(choice["finishReason"])
	switch reason {
	case "SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT", "IMAGE_RECITATION":
		d.outcome = errProviderRefused
	}
	var text strings.Builder
	for _, entry := range array(obj(choice["content"])["parts"]) {
		part := obj(entry)
		if part["thought"] == true {
			continue
		}
		if flag := part["thought"]; flag != nil && flag != false {
			return errProviderMalformed
		}
		text.WriteString(str(part["text"]))
	}
	if err := d.output(text.String()); err != nil {
		return err
	}
	if (reason != "" && reason != "FINISH_REASON_UNSPECIFIED") || !d.stream {
		if reason != "STOP" && d.outcome == nil {
			d.outcome = errProviderIncomplete
		}
		d.terminal = true
	}
	return nil
}

func (d *providerDecoder) failure(event map[string]any) error {
	if d.outcome != nil {
		return d.outcome
	}
	status := providerStreamFailureStatus(obj(event["error"]), obj(obj(event["response"])["error"]), event)
	if d.hasImages && d.text.Len() == 0 && providerImageRejectionStatus(status) && imageInputUnsupported(event) {
		return errImageInputUnsupported
	}
	if status != 0 {
		return &providerHTTPError{Status: status, RetryAfter: d.retryAfter}
	}
	return errProviderFailure
}

func providerImageRejectionStatus(status int) bool {
	return status == 0 || status == http.StatusBadRequest || status == http.StatusUnsupportedMediaType || status == http.StatusUnprocessableEntity
}

// A service or authentication error wins over a conflicting bad-request
// label. Otherwise a contradictory envelope could cause image removal.
func providerStreamFailureStatus(details ...map[string]any) int {
	var status int
	for _, entry := range details {
		for _, candidate := range []int{providerNumericFailureStatus(entry), providerNamedFailureStatus(entry)} {
			if !providerImageRejectionStatus(candidate) {
				return candidate
			}
			if status == 0 {
				status = candidate
			}
		}
	}
	return status
}

func providerNumericFailureStatus(entry map[string]any) int {
	for _, field := range []string{"status", "status_code", "code"} {
		if n, ok := entry[field].(json.Number); ok {
			code, err := n.Int64()
			if err == nil && code >= 400 && code <= 599 {
				return int(code)
			}
		}
	}
	return 0
}

func providerNamedFailureStatus(entry map[string]any) int {
	for _, field := range []string{"code", "type", "status"} {
		switch strings.ToLower(str(entry[field])) {
		case "rate_limit_exceeded", "rate_limit_error", "rate_limit", "too_many_requests", "resource_exhausted", "insufficient_quota":
			return http.StatusTooManyRequests
		case "invalid_api_key", "authentication_error", "invalid_authentication", "unauthenticated", "unauthorized":
			return http.StatusUnauthorized
		case "permission_error", "permission_denied", "forbidden":
			return http.StatusForbidden
		case "invalid_request_error", "invalid_argument", "bad_request", "context_length_exceeded":
			return http.StatusBadRequest
		case "overloaded_error":
			return 529
		case "service_unavailable", "unavailable", "server_overloaded":
			return http.StatusServiceUnavailable
		case "api_error", "server_error", "internal_error", "internal":
			return http.StatusInternalServerError
		case "deadline_exceeded", "gateway_timeout":
			return http.StatusGatewayTimeout
		}
	}
	return 0
}

// Retain raw token counters by field presence. Later snapshots update the fields
// they carry, including explicit zero, and leave other measurements in place.
func (d *providerDecoder) captureEvidence(protocol string, event map[string]any, terminal bool) {
	modelField, usageField := "model", "usage"
	var nested map[string]any
	switch protocol {
	case "responses":
		nested = obj(event["response"])
	case "messages":
		nested = obj(event["message"])
	case "gemini":
		modelField, usageField = "modelVersion", "usageMetadata"
	}
	// A terminal/error event can report usage alongside a nested response.
	for _, meta := range []map[string]any{event, nested} {
		usage := obj(meta[usageField])
		// Keep only whether the observed billing conditions differ from the
		// standard rate card. The provider's diagnostic strings stay on the wire.
		tier := str(meta["service_tier"])
		if protocol == "messages" {
			tier = str(usage["service_tier"])
			if location := str(usage["inference_geo"]); location != "" {
				d.nonStandardLocation = location != "global"
			}
		}
		if tier != "" {
			d.nonStandardTier = tier != "default" && tier != "standard"
		}
		d.result.NonStandardPricing = d.nonStandardTier || d.nonStandardLocation
		if model := str(meta[modelField]); model != "" {
			d.result.Model = model
		}
		d.mergeUsage(protocol, usage, terminal)
	}
}

type providerUsageFields struct {
	counters      []string
	details       map[string][]string
	finalCounters []string
}

var providerUsageAllowlist = map[string]providerUsageFields{
	"responses": {
		counters:      []string{"input_tokens", "output_tokens", "total_tokens"},
		finalCounters: []string{"output_tokens", "total_tokens"},
		details: map[string][]string{
			"input_tokens_details":  {"cached_tokens", "cache_write_tokens"},
			"output_tokens_details": {"reasoning_tokens"},
		},
	},
	"chat": {
		counters: []string{"prompt_tokens", "completion_tokens", "total_tokens", "prompt_cache_hit_tokens", "prompt_cache_miss_tokens",
			"cached_tokens", "num_cached_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"},
		finalCounters: []string{"completion_tokens", "total_tokens"},
		details: map[string][]string{
			"prompt_tokens_details":     {"cached_tokens", "cache_write_tokens"},
			"completion_tokens_details": {"reasoning_tokens"},
		},
	},
	"messages": {
		counters:      []string{"input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"},
		finalCounters: []string{"output_tokens"},
		details: map[string][]string{
			"cache_creation":        {"ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens"},
			"output_tokens_details": {"thinking_tokens"},
		},
	},
	"gemini": {
		counters:      []string{"promptTokenCount", "candidatesTokenCount", "thoughtsTokenCount", "cachedContentTokenCount", "totalTokenCount", "toolUsePromptTokenCount"},
		finalCounters: []string{"totalTokenCount"},
	},
}

func (d *providerDecoder) mergeUsage(protocol string, usage map[string]any, terminal bool) {
	if len(usage) == 0 {
		return
	}
	if d.result.Usage == nil {
		d.result.Usage = make(map[string]any)
	}
	fields := providerUsageAllowlist[protocol]
	// A terminal frame without a fresh cumulative output or total counter
	// cannot certify an earlier progress snapshot as final usage.
	if terminal && !d.finalTokenUsage {
		if protocol == "gemini" {
			// Gemini separates answers and thoughts. A final count for only
			// one of them must not certify an earlier partial count for the other.
			_, candidates := providerCounter(usage["candidatesTokenCount"])
			_, thoughts := providerCounter(usage["thoughtsTokenCount"])
			d.finalGeminiCandidates = d.finalGeminiCandidates || candidates
			d.finalGeminiThoughts = d.finalGeminiThoughts || thoughts
			d.finalTokenUsage = d.finalGeminiCandidates && d.finalGeminiThoughts
		}
		for _, name := range fields.finalCounters {
			if _, ok := providerCounter(usage[name]); ok {
				d.finalTokenUsage = true
				break
			}
		}
	}
	mergeProviderCounters(d.result.Usage, usage, fields.counters)
	for field, counters := range fields.details {
		details := obj(d.result.Usage[field])
		mergeProviderCounters(details, obj(usage[field]), counters)
		if len(details) > 0 {
			d.result.Usage[field] = details
		}
	}
	if n, ok := usage["cost"].(json.Number); ok && len(n) <= 64 {
		if cost, err := n.Float64(); err == nil && cost >= 0 && !math.IsInf(cost, 0) {
			d.result.Usage["cost"] = n
			d.result.ChargePreliminary = !terminal
		}
	}
	if currency := str(usage["currency"]); len(currency) == 3 && strings.Trim(currency, "ABCDEFGHIJKLMNOPQRSTUVWXYZ") == "" {
		d.result.Usage["currency"] = currency
	}
}

func mergeProviderCounters(dst, src map[string]any, names []string) {
	for _, name := range names {
		if n, ok := providerCounter(src[name]); ok {
			dst[name] = n
		}
	}
}

func providerCounter(value any) (json.Number, bool) {
	n, ok := value.(json.Number)
	if !ok {
		return "", false
	}
	count, err := n.Int64()
	return n, err == nil && count >= 0
}
