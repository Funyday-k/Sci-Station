// Package usage normalizes gateway evidence and rolls up terminal attempts.
package usage

import (
	"cmp"
	"math"
	"slices"

	"scistation.local/desktop/internal/gateway"
)

// Attempt is the public accounting record for one outbound provider attempt.
// A failed or cancelled attempt can still carry tokens or a charge.
type Attempt struct {
	AttemptID      string `json:"attempt_id"`
	InvocationID   string `json:"invocation_id"`
	ProfileID      string `json:"profile_id"`
	Provider       string `json:"provider,omitempty"`
	RequestedModel string `json:"requested_model"`
	ServedModel    string `json:"served_model,omitempty"`
	Protocol       string `json:"protocol"`
	Status         string `json:"status"`
	Usage          Usage  `json:"usage"`
	Cost           Cost   `json:"cost"`
}

// Usage records token counts. A nil counter is unknown. Cache reads and
// writes are subsets of PromptTokens. ReasoningTokens is a subset of
// OutputTokens. Cache durations are subsets of CacheWriteTokens.
type Usage struct {
	Preliminary         bool   `json:"preliminary,omitempty"`
	PromptTokens        *int64 `json:"prompt_tokens,omitempty"`
	UncachedInputTokens *int64 `json:"uncached_input_tokens,omitempty"`
	OutputTokens        *int64 `json:"output_tokens,omitempty"`
	ReasoningTokens     *int64 `json:"reasoning_tokens,omitempty"`
	CacheReadTokens     *int64 `json:"cache_read_tokens,omitempty"`
	CacheWriteTokens    *int64 `json:"cache_write_tokens,omitempty"`
	CacheWrite5mTokens  *int64 `json:"cache_write_5m_tokens,omitempty"`
	CacheWrite1hTokens  *int64 `json:"cache_write_1h_tokens,omitempty"`
	CandidateTokens     *int64 `json:"candidate_tokens,omitempty"`
	ToolPromptTokens    *int64 `json:"tool_prompt_tokens,omitempty"`
	ReportedTotalTokens *int64 `json:"reported_total_tokens,omitempty"`
	TotalTokens         *int64 `json:"total_tokens,omitempty"`
	TotalProvenance     string `json:"total_provenance,omitempty"`
}

const (
	CostReported  = "reported"
	CostEstimated = "estimated"
	CostUnpriced  = "unpriced"
)

// Cost describes a measured or estimated charge. An estimate records the
// offline rates in use when the attempt was recorded. Some compatible
// endpoints report an amount without specifying a currency.
type Cost struct {
	Preliminary  bool     `json:"preliminary,omitempty"`
	Provenance   string   `json:"provenance"`
	Currency     string   `json:"currency,omitempty"`
	Amount       *float64 `json:"amount,omitempty"`
	RateRevision string   `json:"rate_revision,omitempty"`
	RateTier     string   `json:"rate_tier,omitempty"`
	RateSource   string   `json:"rate_source,omitempty"`
}

// Normalize converts allowlisted wire evidence into a terminal accounting record.
func Normalize(record gateway.AttemptRecord) Attempt {
	counts := normalizeCounters(record)
	return Attempt{
		AttemptID: record.AttemptID, InvocationID: record.InvocationID,
		ProfileID: record.ProfileID, Provider: record.Provider,
		RequestedModel: record.RequestedModel, ServedModel: record.ServedModel,
		Protocol: record.Protocol, Status: record.Status, Usage: counts,
		Cost: priceAttempt(record, counts),
	}
}

func NormalizeInvocation(result gateway.InvocationResult) []Attempt {
	out := make([]Attempt, 0, len(result.Attempts))
	for _, record := range result.Attempts {
		out = append(out, Normalize(record))
	}
	return out
}

// MergeAttempts keeps terminal records in first-seen order. A local save
// replay keeps the original evidence and its frozen price.
func MergeAttempts(existing, incoming []Attempt) []Attempt {
	var merged []Attempt
	seen := make(map[string]bool, len(existing)+len(incoming))
	for _, group := range [][]Attempt{existing, incoming} {
		for _, attempt := range group {
			if attempt.AttemptID == "" || seen[attempt.AttemptID] {
				continue
			}
			seen[attempt.AttemptID] = true
			merged = append(merged, attempt)
		}
	}
	return merged
}

// Summary gives measured totals and coverage across unique attempted calls.
// The owner of the attempts tracks turns that have no attempt history.
type Summary struct {
	AttemptCount          int             `json:"attempt_count"`
	TokenCoveredAttempts  int             `json:"token_covered_attempts"`
	TotalTokens           int64           `json:"total_tokens"`
	TotalTokensOverflow   bool            `json:"total_tokens_overflow,omitempty"`
	PromptTokens          TokenSubtotal   `json:"prompt_tokens,omitzero"`
	UncachedInputTokens   TokenSubtotal   `json:"uncached_input_tokens,omitzero"`
	OutputTokens          TokenSubtotal   `json:"output_tokens,omitzero"`
	ReasoningTokens       TokenSubtotal   `json:"reasoning_tokens,omitzero"`
	CacheReadTokens       TokenSubtotal   `json:"cache_read_tokens,omitzero"`
	CacheWriteTokens      TokenSubtotal   `json:"cache_write_tokens,omitzero"`
	CacheWrite5mTokens    TokenSubtotal   `json:"cache_write_5m_tokens,omitzero"`
	CacheWrite1hTokens    TokenSubtotal   `json:"cache_write_1h_tokens,omitzero"`
	CandidateTokens       TokenSubtotal   `json:"candidate_tokens,omitzero"`
	ToolPromptTokens      TokenSubtotal   `json:"tool_prompt_tokens,omitzero"`
	CostCoveredAttempts   int             `json:"cost_covered_attempts"`
	ReportedCostAttempts  int             `json:"reported_cost_attempts"`
	EstimatedCostAttempts int             `json:"estimated_cost_attempts"`
	UnpricedAttempts      int             `json:"unpriced_attempts"`
	Costs                 []CurrencyTotal `json:"costs,omitempty"`
}

// TokenSubtotal includes observed fields, even when the attempt's final total
// is unavailable. PreliminaryAttempts counts contributing stream snapshots
// that could still change before the provider finishes.
type TokenSubtotal struct {
	Tokens              int64 `json:"tokens"`
	CoveredAttempts     int   `json:"covered_attempts"`
	PreliminaryAttempts int   `json:"preliminary_attempts,omitempty"`
	Overflow            bool  `json:"overflow,omitempty"`
}

func (t *TokenSubtotal) add(count *int64, preliminary bool) {
	if count != nil && *count >= 0 {
		t.CoveredAttempts++
		if preliminary {
			t.PreliminaryAttempts++
		}
		t.Tokens, t.Overflow = addTokens(t.Tokens, *count, t.Overflow)
	}
}

func addTokens(total, count int64, overflow bool) (int64, bool) {
	if count > math.MaxInt64-total {
		return math.MaxInt64, true
	}
	return total + count, overflow
}

type CurrencyTotal struct {
	Currency          string  `json:"currency"`
	ReportedAmount    float64 `json:"reported_amount"`
	EstimatedAmount   float64 `json:"estimated_amount"`
	ReportedAttempts  int     `json:"reported_attempts"`
	EstimatedAttempts int     `json:"estimated_attempts"`
	ReportedOverflow  bool    `json:"reported_overflow,omitempty"`
	EstimatedOverflow bool    `json:"estimated_overflow,omitempty"`
	// Frozen rate cards contributing to this currency's estimated amount.
	EstimatedRateRevisions []string `json:"estimated_rate_revisions,omitempty"`
}

func addAmount(total, amount float64, overflow bool) (float64, bool) {
	if amount > math.MaxFloat64-total {
		return math.MaxFloat64, true
	}
	return min(total+amount, math.MaxFloat64), overflow
}

func Summarize(attempts []Attempt) Summary {
	var summary Summary
	costs := make(map[string]CurrencyTotal)
	seen := make(map[string]bool, len(attempts))
	for i := range attempts {
		attempt := &attempts[i]
		if attempt.AttemptID == "" || seen[attempt.AttemptID] {
			continue
		}
		seen[attempt.AttemptID] = true
		summary.AttemptCount++
		if count := attempt.Usage.TotalTokens; !attempt.Usage.Preliminary && count != nil && *count >= 0 {
			summary.TokenCoveredAttempts++
			summary.TotalTokens, summary.TotalTokensOverflow = addTokens(summary.TotalTokens, *count, summary.TotalTokensOverflow)
		}
		summary.PromptTokens.add(attempt.Usage.PromptTokens, attempt.Usage.Preliminary)
		summary.UncachedInputTokens.add(attempt.Usage.UncachedInputTokens, attempt.Usage.Preliminary)
		summary.OutputTokens.add(attempt.Usage.OutputTokens, attempt.Usage.Preliminary)
		summary.ReasoningTokens.add(attempt.Usage.ReasoningTokens, attempt.Usage.Preliminary)
		summary.CacheReadTokens.add(attempt.Usage.CacheReadTokens, attempt.Usage.Preliminary)
		summary.CacheWriteTokens.add(attempt.Usage.CacheWriteTokens, attempt.Usage.Preliminary)
		summary.CacheWrite5mTokens.add(attempt.Usage.CacheWrite5mTokens, attempt.Usage.Preliminary)
		summary.CacheWrite1hTokens.add(attempt.Usage.CacheWrite1hTokens, attempt.Usage.Preliminary)
		summary.CandidateTokens.add(attempt.Usage.CandidateTokens, attempt.Usage.Preliminary)
		summary.ToolPromptTokens.add(attempt.Usage.ToolPromptTokens, attempt.Usage.Preliminary)
		cost := attempt.Cost
		if cost.Preliminary || !validAmount(cost.Amount) {
			summary.UnpricedAttempts++
			continue
		}
		switch cost.Provenance {
		case CostReported:
			summary.ReportedCostAttempts++
		case CostEstimated:
			summary.EstimatedCostAttempts++
		default:
			summary.UnpricedAttempts++
			continue
		}
		if !validCurrency(cost.Currency) {
			continue
		}
		summary.CostCoveredAttempts++
		total := costs[cost.Currency]
		total.Currency = cost.Currency
		if cost.Provenance == CostReported {
			total.ReportedAttempts++
			total.ReportedAmount, total.ReportedOverflow = addAmount(total.ReportedAmount, *cost.Amount, total.ReportedOverflow)
		} else {
			total.EstimatedAttempts++
			total.EstimatedAmount, total.EstimatedOverflow = addAmount(total.EstimatedAmount, *cost.Amount, total.EstimatedOverflow)
			if revision := cost.RateRevision; revision != "" && !slices.Contains(total.EstimatedRateRevisions, revision) {
				total.EstimatedRateRevisions = append(total.EstimatedRateRevisions, revision)
			}
		}
		costs[cost.Currency] = total
	}
	for _, total := range costs {
		slices.Sort(total.EstimatedRateRevisions)
		summary.Costs = append(summary.Costs, total)
	}
	slices.SortFunc(summary.Costs, func(a, b CurrencyTotal) int { return cmp.Compare(a.Currency, b.Currency) })
	return summary
}
