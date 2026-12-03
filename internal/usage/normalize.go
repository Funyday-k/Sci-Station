package usage

// Token mappings adapted from yetone/magpie (MIT), revision
// 4716a77ff9f8e6bd7ff64780f81674de0fee805e,
// internal/gateway/{ir,chat,responses,anthropic,codeassist}.go. See LICENSE.

import (
	"encoding/json"
	"math"

	"scistation.local/desktop/internal/gateway"
)

const (
	TotalReported = "reported"
	TotalDerived  = "derived"
)

func normalizeCounters(record gateway.AttemptRecord) Usage {
	raw := record.Usage
	var u Usage
	switch record.Protocol {
	case "responses":
		input := details(raw, "input_tokens_details")
		u = Usage{
			PromptTokens:        counter(raw, "input_tokens"),
			OutputTokens:        counter(raw, "output_tokens"),
			CacheReadTokens:     counter(input, "cached_tokens"),
			CacheWriteTokens:    counter(input, "cache_write_tokens"),
			ReasoningTokens:     counter(details(raw, "output_tokens_details"), "reasoning_tokens"),
			ReportedTotalTokens: counter(raw, "total_tokens"),
		}
	case "chat":
		u = normalizeChat(record, raw)
	case "messages":
		creation := details(raw, "cache_creation")
		u = Usage{
			UncachedInputTokens: counter(raw, "input_tokens"),
			OutputTokens:        counter(raw, "output_tokens"),
			CacheReadTokens:     counter(raw, "cache_read_input_tokens"),
			CacheWriteTokens:    counter(raw, "cache_creation_input_tokens"),
			CacheWrite5mTokens:  counter(creation, "ephemeral_5m_input_tokens"),
			CacheWrite1hTokens:  counter(creation, "ephemeral_1h_input_tokens"),
			ReasoningTokens:     counter(details(raw, "output_tokens_details"), "thinking_tokens"),
		}
		u.CacheWriteTokens = firstCount(u.CacheWriteTokens, sumCounts(u.CacheWrite5mTokens, u.CacheWrite1hTokens))
		u.CacheWrite5mTokens = firstCount(u.CacheWrite5mTokens, subtractCounts(u.CacheWriteTokens, u.CacheWrite1hTokens))
		u.CacheWrite1hTokens = firstCount(u.CacheWrite1hTokens, subtractCounts(u.CacheWriteTokens, u.CacheWrite5mTokens))
		u.PromptTokens = sumCounts(u.UncachedInputTokens, u.CacheReadTokens, u.CacheWriteTokens)
	case "gemini":
		u = Usage{
			PromptTokens:        counter(raw, "promptTokenCount"),
			CandidateTokens:     counter(raw, "candidatesTokenCount"),
			ReasoningTokens:     counter(raw, "thoughtsTokenCount"),
			CacheReadTokens:     counter(raw, "cachedContentTokenCount"),
			ReportedTotalTokens: counter(raw, "totalTokenCount"),
			ToolPromptTokens:    counter(raw, "toolUsePromptTokenCount"),
		}
		// Google reports tool-use prompts separately from the original prompt.
		if u.ToolPromptTokens != nil {
			u.PromptTokens = sumCounts(u.PromptTokens, u.ToolPromptTokens)
		}
		u.OutputTokens = sumCounts(u.CandidateTokens, u.ReasoningTokens)
	}

	u.Preliminary = record.UsagePreliminary
	if !u.Preliminary {
		// A final provider total and one side of the split can identify the other.
		u.PromptTokens = firstCount(u.PromptTokens, subtractCounts(u.ReportedTotalTokens, u.OutputTokens))
		u.OutputTokens = firstCount(u.OutputTokens, subtractCounts(u.ReportedTotalTokens, u.PromptTokens))
		u.deriveTotal()
	}
	if u.UncachedInputTokens == nil && record.Protocol != "messages" {
		writes := u.CacheWriteTokens
		if writes == nil && (record.Protocol == "gemini" ||
			(!u.Preliminary && record.Provider == "openai" && !record.AlternateEndpoint)) {
			// Protocols without a separately reported write can still split
			// cache reads from the prompt. Keep the write counter absent.
			writes = new(int64)
		}
		u.UncachedInputTokens = subtractCounts(u.PromptTokens, u.CacheReadTokens, writes)
	}
	return u
}

func normalizeChat(record gateway.AttemptRecord, raw map[string]any) Usage {
	input := details(raw, "prompt_tokens_details")
	deepSeekHit := counter(raw, "prompt_cache_hit_tokens")
	u := Usage{
		PromptTokens:        counter(raw, "prompt_tokens"),
		UncachedInputTokens: counter(raw, "prompt_cache_miss_tokens"),
		OutputTokens:        counter(raw, "completion_tokens"),
		ReasoningTokens:     counter(details(raw, "completion_tokens_details"), "reasoning_tokens"),
		CacheReadTokens: firstCount(counter(input, "cached_tokens"), deepSeekHit, counter(raw, "cached_tokens"),
			counter(raw, "num_cached_tokens"), counter(raw, "cache_read_input_tokens")),
		CacheWriteTokens:    firstCount(counter(input, "cache_write_tokens"), counter(raw, "cache_creation_input_tokens")),
		ReportedTotalTokens: counter(raw, "total_tokens"),
	}
	if record.Provider == "deepseek" {
		u.CacheReadTokens = firstCount(deepSeekHit, u.CacheReadTokens)
		if !record.AlternateEndpoint {
			u.PromptTokens = firstCount(u.PromptTokens, sumCounts(u.UncachedInputTokens, u.CacheReadTokens))
		}
	}
	return u
}

func (u *Usage) deriveTotal() {
	if exceeds(u.CacheReadTokens, u.PromptTokens) || exceeds(u.CacheWriteTokens, u.PromptTokens) ||
		(u.PromptTokens != nil && u.CacheReadTokens != nil && u.CacheWriteTokens != nil &&
			subtractCounts(u.PromptTokens, u.CacheReadTokens, u.CacheWriteTokens) == nil) ||
		exceeds(u.ReasoningTokens, u.OutputTokens) || exceeds(u.CandidateTokens, u.OutputTokens) {
		return
	}
	total := sumCounts(u.PromptTokens, u.OutputTokens)
	if reported := u.ReportedTotalTokens; reported != nil {
		if exceeds(u.PromptTokens, reported) || exceeds(u.OutputTokens, reported) ||
			(u.PromptTokens != nil && u.OutputTokens != nil && (total == nil || *total != *reported)) {
			return
		}
		u.TotalTokens, u.TotalProvenance = reported, TotalReported
	} else if total != nil {
		u.TotalTokens, u.TotalProvenance = total, TotalDerived
	}
}

func details(raw map[string]any, field string) map[string]any {
	out, _ := raw[field].(map[string]any)
	return out
}

func counter(raw map[string]any, field string) *int64 {
	var count int64
	switch n := raw[field].(type) {
	case json.Number:
		parsed, err := n.Int64()
		if err != nil {
			return nil
		}
		count = parsed
	case int64:
		count = n
	case int:
		count = int64(n)
	case float64:
		if n < 0 || n >= float64(math.MaxInt64) || n != math.Trunc(n) {
			return nil
		}
		count = int64(n)
	default:
		return nil
	}
	if count < 0 {
		return nil
	}
	return &count
}

func firstCount(counters ...*int64) *int64 {
	for _, count := range counters {
		if count != nil {
			return count
		}
	}
	return nil
}

func sumCounts(counters ...*int64) *int64 {
	var sum int64
	for _, count := range counters {
		if count == nil || *count > math.MaxInt64-sum {
			return nil
		}
		sum += *count
	}
	return &sum
}

func subtractCounts(total *int64, parts ...*int64) *int64 {
	if total == nil {
		return nil
	}
	remaining := *total
	for _, part := range parts {
		if part == nil || *part > remaining {
			return nil
		}
		remaining -= *part
	}
	return &remaining
}

func exceeds(part, total *int64) bool {
	return part != nil && total != nil && *part > *total
}
