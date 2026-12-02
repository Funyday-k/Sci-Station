package usage

// Context tier selection, split-rate arithmetic, and charge precedence
// adapted from yetone/magpie (MIT), revision 4716a77ff9f8e6bd7ff64780f81674de0fee805e,
// internal/catalog/catalog.go (Price.At and Price.CostSplit) and
// internal/usage/usage.go (Record.CostAt). See LICENSE.

import (
	"encoding/json"
	"math"
	"strings"

	"scistation.local/desktop/internal/gateway"
)

// RateRevision changes when any bundled rate or pricing assumption changes.
// The source links document each reviewed standard USD-per-million-token card.
const RateRevision = "2026-12-03.1"

const (
	openAI41Rates    = "https://developers.openai.com/api/docs/models/gpt-4.1.md"
	openAI5Rates     = "https://developers.openai.com/api/docs/models/gpt-5.md"
	openAI5MiniRates = "https://developers.openai.com/api/docs/models/gpt-5-mini.md"
	openAI55Rates    = "https://developers.openai.com/api/docs/pricing.md#standard-pricing-data"
	sonnetRates      = "https://platform.claude.com/docs/en/models/sonnet-4-6/overview"
	gemini31Rates    = "https://aistudio.google.com/docs/pricing#gemini-3.1-pro-preview"
)

type modelRateKey struct {
	provider string
	model    string
}

type modelRate struct {
	currency string
	source   string
	base     tokenRate
	tier     tokenRate
}

type tokenRate struct {
	name      string
	above     int64
	input     float64
	output    float64
	cacheRead float64
	write5m   float64
	write1h   float64
}

var (
	gpt41 = modelRate{currency: "USD", source: openAI41Rates,
		base: tokenRate{name: "standard", input: 2, output: 8, cacheRead: .5}}
	gpt5 = modelRate{currency: "USD", source: openAI5Rates,
		base: tokenRate{name: "standard", input: 1.25, output: 10, cacheRead: .125}}
	gpt5Mini = modelRate{currency: "USD", source: openAI5MiniRates,
		base: tokenRate{name: "standard", input: .25, output: 2, cacheRead: .025}}
	gpt55 = modelRate{currency: "USD", source: openAI55Rates,
		base: tokenRate{name: "standard", input: 5, output: 30, cacheRead: .5},
		tier: tokenRate{name: "over-272k", above: 272_000, input: 10, output: 45, cacheRead: 1}}
)

// These are exact served-model IDs. Keep unknown models, nonstandard service
// tiers, third-party origins, and time-based tariffs outside these estimates.
// A Gemini estimate covers only the generation request, not cache storage.
var offlineRates = map[modelRateKey]modelRate{
	{"openai", "gpt-4.1"}:               gpt41,
	{"openai", "gpt-4.1-2025-04-14"}:    gpt41,
	{"openai", "gpt-5"}:                 gpt5,
	{"openai", "gpt-5-2025-08-07"}:      gpt5,
	{"openai", "gpt-5-mini"}:            gpt5Mini,
	{"openai", "gpt-5-mini-2025-08-07"}: gpt5Mini,
	{"openai", "gpt-5.5"}:               gpt55,
	{"openai", "gpt-5.5-2026-04-23"}:    gpt55,
	{"anthropic", "claude-sonnet-4-6"}: {
		currency: "USD", source: sonnetRates,
		base: tokenRate{name: "standard", input: 3, output: 15, cacheRead: .30, write5m: 3.75, write1h: 6},
	},
	{"gemini", "gemini-3.1-pro-preview"}: {
		currency: "USD", source: gemini31Rates,
		base: tokenRate{name: "standard", input: 2, output: 12, cacheRead: .2},
		tier: tokenRate{name: "over-200k", above: 200_000, input: 4, output: 18, cacheRead: .4},
	},
}

func lookupRate(record gateway.AttemptRecord) (modelRate, bool) {
	switch record.Protocol {
	case "chat", "responses":
		if record.Provider != "openai" {
			return modelRate{}, false
		}
	case "messages":
		if record.Provider != "anthropic" {
			return modelRate{}, false
		}
	case "gemini":
		if record.Provider != "gemini" {
			return modelRate{}, false
		}
	default:
		return modelRate{}, false
	}
	rate, ok := offlineRates[modelRateKey{record.Provider, record.ServedModel}]
	return rate, ok
}

func (r modelRate) at(prompt int64) tokenRate {
	if r.tier.above > 0 && prompt > r.tier.above {
		return r.tier
	}
	return r.base
}

func priceAttempt(record gateway.AttemptRecord, u Usage) Cost {
	if amount := reportedAmount(record.Usage["cost"]); amount != nil {
		currency, _ := record.Usage["currency"].(string)
		if !validCurrency(currency) {
			currency = ""
		}
		return Cost{Provenance: CostReported, Currency: currency, Amount: amount, Preliminary: record.ChargePreliminary}
	}

	unpriced := Cost{Provenance: CostUnpriced}
	rate, ok := lookupRate(record)
	if !ok || record.AlternateEndpoint || record.NonStandardPricing ||
		u.PromptTokens == nil || u.OutputTokens == nil || u.TotalTokens == nil ||
		(u.ToolPromptTokens != nil && *u.ToolPromptTokens != 0) {
		return unpriced
	}

	flat := rate.at(*u.PromptTokens)
	amount, ok := flat.cost(u)
	if !ok {
		return unpriced
	}
	return Cost{Provenance: CostEstimated, Currency: rate.currency, Amount: &amount,
		RateRevision: RateRevision, RateTier: flat.name, RateSource: rate.source}
}

func (r tokenRate) cost(u Usage) (float64, bool) {
	prompt := *u.PromptTokens
	output := *u.OutputTokens
	if prompt == 0 {
		return float64(output) * r.output / 1e6, true
	}
	if u.UncachedInputTokens == nil || u.CacheReadTokens == nil {
		return 0, false
	}
	uncached, cacheRead := *u.UncachedInputTokens, *u.CacheReadTokens
	var write5m, write1h int64
	if u.CacheWriteTokens != nil && *u.CacheWriteTokens > 0 {
		if r.write5m == 0 || r.write1h == 0 ||
			u.CacheWrite5mTokens == nil || u.CacheWrite1hTokens == nil {
			return 0, false
		}
		write5m, write1h = *u.CacheWrite5mTokens, *u.CacheWrite1hTokens
		if write5m > *u.CacheWriteTokens || write1h != *u.CacheWriteTokens-write5m {
			return 0, false
		}
	}
	if uncached > prompt || cacheRead > prompt-uncached ||
		write5m > prompt-uncached-cacheRead || write1h != prompt-uncached-cacheRead-write5m {
		return 0, false
	}
	amount := float64(uncached)*r.input + float64(output)*r.output +
		float64(cacheRead)*r.cacheRead + float64(write5m)*r.write5m + float64(write1h)*r.write1h
	return amount / 1e6, true
}

func reportedAmount(value any) *float64 {
	var amount float64
	switch n := value.(type) {
	case json.Number:
		parsed, err := n.Float64()
		if err != nil {
			return nil
		}
		amount = parsed
	case float64:
		amount = n
	case int:
		amount = float64(n)
	default:
		return nil
	}
	if !validAmount(&amount) {
		return nil
	}
	return &amount
}

func validAmount(amount *float64) bool {
	return amount != nil && *amount >= 0 && !math.IsInf(*amount, 0)
}

func validCurrency(currency string) bool {
	return len(currency) == 3 && strings.Trim(currency, "ABCDEFGHIJKLMNOPQRSTUVWXYZ") == ""
}
