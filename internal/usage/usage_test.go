package usage

import (
	"encoding/json"
	"math"
	"reflect"
	"slices"
	"strings"
	"testing"

	"scistation.local/desktop/internal/gateway"
)

func fixtureAttempt(t *testing.T, provider, protocol, model, data string) gateway.AttemptRecord {
	t.Helper()
	record := gateway.AttemptRecord{
		Provider: provider, Protocol: protocol, ServedModel: model,
		RequestedModel: "requested-alias", AttemptID: "attempt", InvocationID: "invocation",
		ProfileID: "profile", Status: "completed",
	}
	decoder := json.NewDecoder(strings.NewReader(data))
	decoder.UseNumber()
	if err := decoder.Decode(&record.Usage); err != nil {
		t.Fatal(err)
	}
	return record
}

func checkCount(t *testing.T, name string, count *int64, want int64) {
	t.Helper()
	if count == nil || *count != want {
		t.Fatalf("%s count = %v, want %d", name, count, want)
	}
}

func checkEstimated(t *testing.T, cost Cost, tier string, want float64) {
	t.Helper()
	if cost.Provenance != CostEstimated || cost.Amount == nil || math.Abs(*cost.Amount-want) > 1e-12 ||
		cost.Currency != "USD" || cost.RateRevision != RateRevision || cost.RateTier != tier ||
		!strings.HasPrefix(cost.RateSource, "https://") {
		t.Fatalf("cost = %+v, want standard USD %g, tier %s", cost, want, tier)
	}
}

func TestChatBudgetAndPricingIncludeCacheAndReasoningOnce(t *testing.T) {
	record := fixtureAttempt(t, "openai", "chat", "gpt-4.1-2025-04-14", `{
		"prompt_tokens": 100, "completion_tokens": 30,
		"prompt_tokens_details": { "cached_tokens": 25 },
		"completion_tokens_details": { "reasoning_tokens": 10 }
	}`)
	attempt := Normalize(record)
	if attempt.AttemptID != record.AttemptID || attempt.InvocationID != record.InvocationID ||
		attempt.ProfileID != "profile" || attempt.Provider != "openai" || attempt.Protocol != "chat" ||
		attempt.RequestedModel != "requested-alias" || attempt.ServedModel != "gpt-4.1-2025-04-14" ||
		attempt.Status != "completed" {
		t.Fatalf("lost attempt identity: %+v", attempt)
	}
	u := attempt.Usage
	checkCount(t, "prompt", u.PromptTokens, 100)
	checkCount(t, "uncached input", u.UncachedInputTokens, 75)
	checkCount(t, "cached", u.CacheReadTokens, 25)
	checkCount(t, "output", u.OutputTokens, 30)
	checkCount(t, "reasoning", u.ReasoningTokens, 10)
	checkCount(t, "total", u.TotalTokens, 130)
	if u.CacheWriteTokens != nil || u.TotalProvenance != TotalDerived {
		t.Fatalf("unexpected wire evidence: %+v", u)
	}
	checkEstimated(t, attempt.Cost, "standard", (75*2+25*.5+30*8)/1e6)
	record.ServedModel = "unlisted-openai"
	checkCount(t, "uncached input on unlisted model", Normalize(record).Usage.UncachedInputTokens, 75)
}

func TestNormalizeProviderUsage(t *testing.T) {
	t.Run("Responses splits cache reads and writes", func(t *testing.T) {
		record := fixtureAttempt(t, "openai", "responses", "gpt-5", `{
			"input_tokens": 90, "output_tokens": 40, "total_tokens": 130,
			"input_tokens_details": { "cached_tokens": 10, "cache_write_tokens": 15 },
			"output_tokens_details": { "reasoning_tokens": 11 }
		}`)
		a := Normalize(record)
		checkCount(t, "total", a.Usage.TotalTokens, 130)
		checkCount(t, "input", a.Usage.UncachedInputTokens, 65)
		checkCount(t, "cache read", a.Usage.CacheReadTokens, 10)
		checkCount(t, "cache write", a.Usage.CacheWriteTokens, 15)
		checkCount(t, "reasoning", a.Usage.ReasoningTokens, 11)
		if a.Usage.TotalProvenance != TotalReported || a.Cost.Provenance != CostUnpriced {
			t.Fatalf("unsupported write price: %+v", a)
		}
	})
	t.Run("Anthropic cache durations", func(t *testing.T) {
		record := fixtureAttempt(t, "anthropic", "messages", "claude-sonnet-4-6", `{
			"input_tokens": 50, "output_tokens": 30, "cache_read_input_tokens": 20,
			"cache_creation_input_tokens": 30, "cache_creation": {"ephemeral_1h_input_tokens": 12},
			"output_tokens_details": {"thinking_tokens": 10}
		}`)
		a := Normalize(record)
		checkCount(t, "total", a.Usage.TotalTokens, 130)
		checkCount(t, "prompt", a.Usage.PromptTokens, 100)
		checkCount(t, "5m", a.Usage.CacheWrite5mTokens, 18)
		checkCount(t, "1h", a.Usage.CacheWrite1hTokens, 12)
		checkCount(t, "reasoning", a.Usage.ReasoningTokens, 10)
		checkEstimated(t, a.Cost, "standard", (50*3+20*.3+18*3.75+12*6+30*15)/1e6)

		delete(record.Usage, "cache_creation")
		a = Normalize(record)
		checkCount(t, "prompt", a.Usage.PromptTokens, 100)
		if a.Cost.Provenance != CostUnpriced || a.Usage.CacheWrite5mTokens != nil || a.Usage.CacheWrite1hTokens != nil {
			t.Fatalf("unknown TTL split: %+v", a)
		}
	})
	t.Run("Anthropic TTL pair supplies cache creation", func(t *testing.T) {
		record := fixtureAttempt(t, "anthropic", "messages", "claude-sonnet-4-6", `{
			"input_tokens": 0, "output_tokens": 2, "cache_read_input_tokens": 0,
			"cache_creation": {"ephemeral_5m_input_tokens": 3, "ephemeral_1h_input_tokens": 4}
		}`)
		a := Normalize(record)
		checkCount(t, "created", a.Usage.CacheWriteTokens, 7)
		checkCount(t, "total", a.Usage.TotalTokens, 9)
		checkEstimated(t, a.Cost, "standard", (3*3.75+4*6+2*15)/1e6)
	})
	t.Run("Gemini thoughts belong to output", func(t *testing.T) {
		record := fixtureAttempt(t, "gemini", "gemini", "gemini-3.1-pro-preview", `{
			"promptTokenCount": 100, "candidatesTokenCount": 20, "thoughtsTokenCount": 10,
			"cachedContentTokenCount": 25, "totalTokenCount": 130
		}`)
		a := Normalize(record)
		checkCount(t, "uncached input", a.Usage.UncachedInputTokens, 75)
		checkCount(t, "output", a.Usage.OutputTokens, 30)
		checkCount(t, "reasoning", a.Usage.ReasoningTokens, 10)
		checkCount(t, "total", a.Usage.TotalTokens, 130)
		checkEstimated(t, a.Cost, "standard", (75*2+25*.2+30*12)/1e6)
		unpriced := record
		unpriced.ServedModel = "unlisted-gemini"
		a = Normalize(unpriced)
		checkCount(t, "uncached input on unlisted model", a.Usage.UncachedInputTokens, 75)
		if a.Cost.Provenance != CostUnpriced {
			t.Fatalf("unlisted model price: %+v", a.Cost)
		}
		delete(record.Usage, "thoughtsTokenCount")
		a = Normalize(record)
		checkCount(t, "derived output", a.Usage.OutputTokens, 30)
		if a.Usage.ReasoningTokens != nil {
			t.Fatalf("omitted thoughts were assigned a measurement: %+v", a.Usage)
		}

		record.Usage["toolUsePromptTokenCount"] = 10
		record.Usage["totalTokenCount"] = 140
		a = Normalize(record)
		checkCount(t, "tool input", a.Usage.ToolPromptTokens, 10)
		checkCount(t, "full prompt", a.Usage.PromptTokens, 110)
		checkCount(t, "total", a.Usage.TotalTokens, 140)
		if a.Cost.Provenance != CostUnpriced {
			t.Fatalf("unsupported tool use was assigned a price: %+v", a.Cost)
		}
	})
	t.Run("DeepSeek cache hit and miss", func(t *testing.T) {
		record := fixtureAttempt(t, "deepseek", "chat", "deepseek-v4-pro", `{
			"prompt_cache_hit_tokens": 17, "prompt_cache_miss_tokens": 23, "completion_tokens": 15,
			"prompt_tokens_details":{"cached_tokens":0}, "completion_tokens_details": {"reasoning_tokens": 6}
		}`)
		a := Normalize(record)
		checkCount(t, "cache read", a.Usage.CacheReadTokens, 17)
		checkCount(t, "input", a.Usage.UncachedInputTokens, 23)
		checkCount(t, "prompt", a.Usage.PromptTokens, 40)
		checkCount(t, "total", a.Usage.TotalTokens, 55)
		checkCount(t, "reasoning", a.Usage.ReasoningTokens, 6)
		if a.Cost.Provenance != CostUnpriced {
			t.Fatalf("unsupported tariffs were priced: %+v", a.Cost)
		}
	})
}

func TestRateTierUsesCompletePrompt(t *testing.T) {
	for _, test := range []struct {
		provider, protocol, model                                  string
		raw                                                        string
		bound                                                      int64
		cached                                                     int64
		baseInput, baseRead, baseOut, tierInput, tierRead, tierOut float64
		tier                                                       string
	}{
		{"gemini", "gemini", "gemini-3.1-pro-preview",
			`{"promptTokenCount":200000,"cachedContentTokenCount":100000,"candidatesTokenCount":10,"thoughtsTokenCount":20}`,
			200_000, 100_000, 2, .2, 12, 4, .4, 18, "over-200k"},
		{"openai", "responses", "gpt-5.5-2026-04-23",
			`{"input_tokens":272000,"input_tokens_details":{"cached_tokens":100000},"output_tokens":30}`,
			272_000, 100_000, 5, .5, 30, 10, 1, 45, "over-272k"},
	} {
		t.Run(test.model, func(t *testing.T) {
			record := fixtureAttempt(t, test.provider, test.protocol, test.model, test.raw)
			uncached := float64(test.bound - test.cached)
			read := float64(test.cached)
			checkEstimated(t, Normalize(record).Cost, "standard", (uncached*test.baseInput+read*test.baseRead+30*test.baseOut)/1e6)
			field := "input_tokens"
			if test.protocol == "gemini" {
				field = "promptTokenCount"
			}
			record.Usage[field] = test.bound + 1
			checkEstimated(t, Normalize(record).Cost, test.tier, ((uncached+1)*test.tierInput+read*test.tierRead+30*test.tierOut)/1e6)
		})
	}
}

func TestUsageFieldsAndChargesRetainPresence(t *testing.T) {
	for _, test := range []struct {
		name, provider, protocol, served string
		raw                              string
	}{
		{"empty", "custom", "chat", "local", `{}`},
		{"missing output", "openai", "responses", "gpt-5", `{"input_tokens":100,"input_tokens_details":{"cached_tokens":0}}`},
		{"missing Anthropic cache read", "anthropic", "messages", "claude-sonnet-4-6", `{"input_tokens":50,"output_tokens":30,"cache_creation_input_tokens":0}`},
		{"missing Gemini thoughts and total", "gemini", "gemini", "gemini-2.5-pro", `{"promptTokenCount":30,"candidatesTokenCount":10}`},
		{"inconsistent provider total", "custom", "chat", "fixture", `{"prompt_tokens":30,"completion_tokens":20,"total_tokens":0}`},
		{"non-integer tokens", "custom", "chat", "fixture", `{"prompt_tokens":0,"completion_tokens":1.25}`},
		{"overflowing tokens", "custom", "chat", "fixture", `{"prompt_tokens":9223372036854775807,"completion_tokens":1,"total_tokens":9223372036854775807}`},
	} {
		t.Run(test.name, func(t *testing.T) {
			a := Normalize(fixtureAttempt(t, test.provider, test.protocol, test.served, test.raw))
			if a.Usage.TotalTokens != nil || a.Cost.Provenance != CostUnpriced || a.Cost.Amount != nil {
				t.Fatalf("uncertain evidence became a total or price: %+v", a)
			}
		})
	}
	a := Normalize(fixtureAttempt(t, "custom", "chat", "fixture", `{"total_tokens":0,"cost":0,"currency":"EUR"}`))
	checkCount(t, "reported zero", a.Usage.TotalTokens, 0)
	if a.Usage.PromptTokens != nil || a.Usage.OutputTokens != nil || a.Cost.Provenance != CostReported ||
		a.Cost.Amount == nil || *a.Cost.Amount != 0 || a.Cost.Currency != "EUR" || a.Cost.RateRevision != "" {
		t.Fatalf("measured zero or unknowns were lost: %+v", a)
	}
	a = Normalize(fixtureAttempt(t, "openai", "chat", "gpt-4.1", `{
		"prompt_tokens":20,"completion_tokens":5,"prompt_tokens_details":{"cached_tokens":0},"cost":0.12
	}`))
	if a.Cost.Provenance != CostReported || a.Cost.Amount == nil || *a.Cost.Amount != .12 || a.Cost.Currency != "" {
		t.Fatalf("observed charge without currency: %+v", a.Cost)
	}
}

func TestStandardEstimateRequiresServedModelAndBillingOrigin(t *testing.T) {
	for _, test := range []struct {
		name string
		edit func(*gateway.AttemptRecord)
	}{
		{"unreported served model", func(r *gateway.AttemptRecord) { r.ServedModel = ""; r.RequestedModel = "gpt-4.1" }},
		{"unknown served model", func(r *gateway.AttemptRecord) { r.ServedModel = "gpt-4.1-third-party" }},
		{"not provider origin", func(r *gateway.AttemptRecord) { r.AlternateEndpoint = true }},
		{"nonstandard tier", func(r *gateway.AttemptRecord) { r.NonStandardPricing = true }},
		{"unknown cache split", func(r *gateway.AttemptRecord) { delete(r.Usage, "prompt_tokens_details") }},
		{"custom", func(r *gateway.AttemptRecord) { r.Provider = "custom" }},
		{"local", func(r *gateway.AttemptRecord) { r.Provider = "ollama" }},
		{"Magpie bridge", func(r *gateway.AttemptRecord) { r.Provider = "external-magpie" }},
	} {
		t.Run(test.name, func(t *testing.T) {
			record := fixtureAttempt(t, "openai", "chat", "gpt-4.1", `{
				"prompt_tokens":50,"completion_tokens":30,"prompt_tokens_details":{"cached_tokens":0}
			}`)
			test.edit(&record)
			a := Normalize(record)
			checkCount(t, "total", a.Usage.TotalTokens, 80)
			if a.Cost.Provenance != CostUnpriced || a.Cost.Amount != nil {
				t.Fatalf("unexpected estimate: %+v", a.Cost)
			}
		})
	}
}

func TestAttemptMergeAndPartialCoverage(t *testing.T) {
	failed := fixtureAttempt(t, "custom", "chat", "fixture", `{"prompt_tokens":9,"cost":0,"currency":"EUR"}`)
	failed.Status = "failed"
	cancelled := fixtureAttempt(t, "openai", "chat", "gpt-4.1", `{
		"prompt_tokens": 10, "completion_tokens": 0, "prompt_tokens_details":{"cached_tokens":0}
	}`)
	cancelled.AttemptID, cancelled.Status = "cancelled", "cancelled"
	unpriced := fixtureAttempt(t, "ollama", "chat", "local", `{"total_tokens":0,"prompt_tokens":0}`)
	unpriced.InvocationID, unpriced.AttemptID = "later-invocation", "later-attempt"
	ambiguous := fixtureAttempt(t, "custom", "chat", "fixture", `{"usage":"ignored","cost":0.02}`)
	ambiguous.AttemptID = "ambiguous"
	invocation := gateway.InvocationResult{Attempts: []gateway.AttemptRecord{failed, cancelled, unpriced, ambiguous}, Text: "answer"}
	first := NormalizeInvocation(invocation)
	replay := NormalizeInvocation(invocation)
	replay[0].Cost.Amount = new(float64)
	*replay[0].Cost.Amount = 50
	merged := MergeAttempts(first[:2], replay)
	if len(merged) != 4 || merged[0].Status != "failed" || merged[1].Status != "cancelled" ||
		merged[2].AttemptID != "later-attempt" || merged[3].AttemptID != "ambiguous" ||
		merged[0].Cost.Amount == nil || *merged[0].Cost.Amount != 0 {
		t.Fatalf("merged terminal attempts: %+v", merged)
	}

	s := Summarize(append(merged, replay...))
	wantCosts := []CurrencyTotal{
		{Currency: "EUR", ReportedAttempts: 1},
		{Currency: "USD", EstimatedAttempts: 1, EstimatedAmount: .00002, EstimatedRateRevisions: []string{RateRevision}},
	}
	if s.AttemptCount != 4 || s.TotalTokens != 10 || s.TokenCoveredAttempts != 2 ||
		s.ReportedCostAttempts != 2 || s.EstimatedCostAttempts != 1 || s.CostCoveredAttempts != 2 || s.UnpricedAttempts != 1 ||
		s.PromptTokens.Tokens != 19 || s.PromptTokens.CoveredAttempts != 3 ||
		s.CacheReadTokens.Tokens != 0 || s.CacheReadTokens.CoveredAttempts != 1 ||
		s.ReasoningTokens.CoveredAttempts != 0 || !reflect.DeepEqual(s.Costs, wantCosts) {
		t.Fatalf("summary = %+v", s)
	}
}

func TestSummaryKeepsHistoricalRateRevisionsByCurrency(t *testing.T) {
	amount := 0.01
	record := func(id, currency, provenance, revision string) Attempt {
		return Attempt{AttemptID: id, Cost: Cost{Currency: currency, Amount: &amount, Provenance: provenance, RateRevision: revision}}
	}
	summary := Summarize([]Attempt{
		record("1", "USD", CostEstimated, "2026-12-03.1"),
		record("2", "USD", CostEstimated, "2026-11-01.1"),
		record("3", "USD", CostEstimated, "2026-12-03.1"),
		record("4", "EUR", CostEstimated, "2026-11-15.2"),
		record("5", "USD", CostReported, "ignored"),
		record("5", "USD", CostEstimated, "duplicate"),
	})
	if len(summary.Costs) != 2 || !slices.Equal(summary.Costs[0].EstimatedRateRevisions, []string{"2026-11-15.2"}) ||
		!slices.Equal(summary.Costs[1].EstimatedRateRevisions, []string{"2026-11-01.1", "2026-12-03.1"}) {
		t.Fatalf("unexpected revisions in currency totals: %+v", summary.Costs)
	}
}

func TestSummaryBoundsPersistedNumbersAndCurrency(t *testing.T) {
	maxTokens, secondTokens, invalidTokens := int64(math.MaxInt64), int64(1), int64(-5)
	maxAmount, badAmount := math.MaxFloat64, math.Inf(1)
	s := Summarize([]Attempt{
		{AttemptID: "first", Usage: Usage{TotalTokens: &maxTokens, PromptTokens: &maxTokens},
			Cost: Cost{Currency: "USD", Provenance: CostReported, Amount: &maxAmount}},
		{AttemptID: "second", Usage: Usage{TotalTokens: &secondTokens, PromptTokens: &secondTokens},
			Cost: Cost{Currency: "USD", Provenance: CostReported, Amount: &maxAmount}},
		{AttemptID: "third", Usage: Usage{TotalTokens: &invalidTokens, PromptTokens: &invalidTokens},
			Cost: Cost{Currency: "fixture secret", Provenance: CostReported, Amount: &maxAmount}},
		{AttemptID: "fourth", Cost: Cost{Currency: "EUR", Provenance: CostEstimated, Amount: &badAmount}},
	})
	if s.TotalTokens != maxTokens || !s.TotalTokensOverflow || s.TokenCoveredAttempts != 2 ||
		s.PromptTokens.Tokens != maxTokens || !s.PromptTokens.Overflow || s.PromptTokens.CoveredAttempts != 2 ||
		s.CostCoveredAttempts != 2 || s.UnpricedAttempts != 1 || len(s.Costs) != 1 ||
		s.Costs[0].ReportedAmount != maxAmount || !s.Costs[0].ReportedOverflow {
		t.Fatalf("summary was not bounded: %+v", s)
	}
	data, err := json.Marshal(s)
	if err != nil || strings.Contains(string(data), "fixture secret") {
		t.Fatalf("unsafe summary: %v", err)
	}
}

func TestPreliminaryAttemptCoverage(t *testing.T) {
	failed := fixtureAttempt(t, "anthropic", "messages", "claude-sonnet-4-6", `{
		"input_tokens":25,"output_tokens":1,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,
		"cost":0,"currency":"USD"
	}`)
	failed.Status, failed.UsagePreliminary, failed.ChargePreliminary = "cancelled", true, true
	done := fixtureAttempt(t, "custom", "chat", "fallback", `{"prompt_tokens":25,"completion_tokens":5}`)
	done.AttemptID = "fallback"
	attempt := Normalize(failed)
	checkCount(t, "observed output", attempt.Usage.OutputTokens, 1)
	if !attempt.Usage.Preliminary || attempt.Usage.TotalTokens != nil ||
		attempt.Cost.Provenance != CostReported || attempt.Cost.Amount == nil || *attempt.Cost.Amount != 0 ||
		!attempt.Cost.Preliminary {
		t.Fatalf("preliminary observation: %+v", attempt)
	}
	summary := Summarize([]Attempt{attempt, Normalize(done), attempt})
	if summary.AttemptCount != 2 || summary.TokenCoveredAttempts != 1 || summary.TotalTokens != 30 ||
		summary.OutputTokens.PreliminaryAttempts != 1 || summary.OutputTokens.CoveredAttempts != 2 ||
		summary.CostCoveredAttempts != 0 || summary.UnpricedAttempts != 2 {
		t.Fatalf("preliminary data credited as complete: %+v", summary)
	}

	delete(failed.Usage, "cost")
	attempt = Normalize(failed)
	if attempt.Cost.Provenance != CostUnpriced || attempt.Cost.Amount != nil {
		t.Fatalf("preliminary token counts were priced: %+v", attempt)
	}
	failed.UsagePreliminary = false
	failed.Usage["output_tokens"] = 15
	attempt = Normalize(failed)
	checkCount(t, "final output", attempt.Usage.OutputTokens, 15)
	checkCount(t, "final total", attempt.Usage.TotalTokens, 40)
	checkEstimated(t, attempt.Cost, "standard", (25*3+15*15)/1e6)
	summary = Summarize([]Attempt{attempt, Normalize(done), attempt})
	if summary.AttemptCount != 2 || summary.TokenCoveredAttempts != 2 || summary.TotalTokens != 70 ||
		summary.CostCoveredAttempts != 1 {
		t.Fatalf("terminal failed evidence not counted once: %+v", summary)
	}
}

func TestCompatibleCacheMissEvidenceAndAbsentWrites(t *testing.T) {
	record := fixtureAttempt(t, "custom", "chat", "compatible", `{"prompt_cache_miss_tokens":17}`)
	attempt := Normalize(record)
	checkCount(t, "reported misses", attempt.Usage.UncachedInputTokens, 17)
	if attempt.Usage.CacheWriteTokens != nil || attempt.Usage.TotalTokens != nil {
		t.Fatalf("missing counters inferred as measured: %+v", attempt.Usage)
	}

	record = fixtureAttempt(t, "custom", "chat", "compatible", `{
		"prompt_tokens":17,"completion_tokens":1,"prompt_cache_hit_tokens":4
	}`)
	record.Status, record.UsagePreliminary = "cancelled", true
	attempt = Normalize(record)
	checkCount(t, "reported hits", attempt.Usage.CacheReadTokens, 4)
	if attempt.Usage.CacheWriteTokens != nil || attempt.Usage.UncachedInputTokens != nil ||
		attempt.Usage.TotalTokens != nil {
		t.Fatalf("missing cache-write evidence treated as zero: %+v", attempt.Usage)
	}
}

func TestSummaryOmitsUnobservedDimensions(t *testing.T) {
	record := fixtureAttempt(t, "custom", "chat", "compatible", `{"completion_tokens":0}`)
	data, err := json.Marshal(Summarize([]Attempt{Normalize(record)}))
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	if !strings.Contains(text, `"output_tokens":{"tokens":0,"covered_attempts":1}`) ||
		strings.Contains(text, `"prompt_tokens"`) || strings.Contains(text, `"cache_write_1h_tokens"`) {
		t.Fatalf("summary misrepresents presence: %s", text)
	}
}
