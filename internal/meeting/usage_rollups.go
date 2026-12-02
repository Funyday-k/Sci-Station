package meeting

import "scistation.local/desktop/internal/usage"

// UsageSummary separates recorded totals from history with missing measurements.
type UsageSummary struct {
	usage.Summary
	TokenCoverageGaps int `json:"token_coverage_gaps"`
}

// TokenCoverageComplete reports whether every observed dispatch has a known
// total and whether the scope has any unresolved legacy or interrupted calls.
func (s UsageSummary) TokenCoverageComplete() bool { return s.TokenCoverageGaps == 0 }

func SummarizeUsage(attempts []usage.Attempt, unmeasuredCalls int) UsageSummary {
	s := usage.Summarize(attempts)
	return UsageSummary{Summary: s, TokenCoverageGaps: unmeasuredCalls + s.AttemptCount - s.TokenCoveredAttempts}
}

type scopeUsage struct {
	attempts   []usage.Attempt
	unmeasured int
}

func (s *scopeUsage) add(record *ModelUsage, seat string) {
	if record == nil {
		return
	}
	if record.SchemaVersion != modelUsageVersion {
		s.unmeasured++
		return
	}
	for _, call := range record.Calls {
		if seat != "" && seat != call.Seat {
			continue
		}
		if call.Status == "pending" || call.Status == "unknown" {
			s.unmeasured++
		}
		s.attempts = append(s.attempts, call.Attempts...)
	}
}

func (s scopeUsage) summarize() UsageSummary {
	return SummarizeUsage(s.attempts, s.unmeasured)
}

func (s *scopeUsage) include(other scopeUsage) {
	s.attempts = append(s.attempts, other.attempts...)
	s.unmeasured += other.unmeasured
}

func (m *ModelUsage) hasCalls() bool {
	return m != nil && (m.SchemaVersion != modelUsageVersion || len(m.Calls) != 0)
}

func (c *Child) usageEvidence() scopeUsage {
	var result scopeUsage
	result.add(c.Usage, "")
	if !c.Usage.hasCalls() && (c.StartedAt != "" || c.Status == "done" || c.Status == "running") {
		result.unmeasured++
	}
	return result
}

func (t *Turn) usageEvidence() scopeUsage {
	var result scopeUsage
	result.add(t.Usage, "")
	if !t.Usage.hasCalls() && (t.StartedAt != "" || t.Status == "done" || t.Status == "running") {
		result.unmeasured++
	}
	for i := range t.Children {
		result.include(t.Children[i].usageEvidence())
	}
	return result
}

func (r *Round) usageEvidence(seat string) scopeUsage {
	var result scopeUsage
	result.add(r.Usage, seat)
	for i := range r.Turns {
		t := &r.Turns[i]
		if seat == "" || seat == t.Seat {
			result.include(t.usageEvidence())
		}
	}
	return result
}

func (r *Round) UsageSummary() UsageSummary { return r.usageEvidence("").summarize() }

func (r *Round) SeatUsageSummary(seat string) UsageSummary {
	return r.usageEvidence(seat).summarize()
}

func (r *MeetingReport) usageEvidence(seat string) scopeUsage {
	var result scopeUsage
	result.add(r.Usage, seat)
	if seat != "" && seat != r.AuthorSeat {
		return result
	}
	if r.Usage != nil && r.Usage.SchemaVersion != modelUsageVersion {
		return result
	}
	known := map[int]bool{}
	if r.Usage != nil {
		for _, call := range r.Usage.Calls {
			if call.ReportAttempt > 0 && call.ReportAttempt <= r.Attempt {
				known[call.ReportAttempt] = true
			}
		}
	}
	result.unmeasured += max(0, r.Attempt-len(known))
	return result
}

func (s *Session) usageEvidence(seat string) scopeUsage {
	var result scopeUsage
	result.add(s.Usage, seat)
	if s.Usage == nil || s.Usage.SchemaVersion == modelUsageVersion {
		agendaStarts := 0
		for _, ev := range s.Events {
			if ev.Type == "agenda_draft_started" && (seat == "" || ev.Seat == seat) {
				agendaStarts++
			}
		}
		if s.Usage != nil {
			for _, call := range s.Usage.Calls {
				if call.Purpose == callAgenda && (seat == "" || call.Seat == seat) {
					agendaStarts--
				}
			}
		}
		result.unmeasured += max(0, agendaStarts)
	}
	for i := range s.Rounds {
		result.include(s.Rounds[i].usageEvidence(seat))
	}
	if s.Report != nil {
		result.include(s.Report.usageEvidence(seat))
	}
	return result
}

// UsageEvidence returns canonical attempt records and gaps outside those records.
// Workspace rollups should summarize these records once across all sessions.
func (s *Session) UsageEvidence() (attempts []usage.Attempt, unmeasuredCalls int) {
	evidence := s.usageEvidence("")
	return evidence.attempts, evidence.unmeasured
}

func (s *Session) UsageSummary() UsageSummary { return s.usageEvidence("").summarize() }

func (s *Session) SeatUsageSummary(seat string) UsageSummary {
	return s.usageEvidence(seat).summarize()
}

func hasUsage(summary UsageSummary) bool {
	return summary.AttemptCount > 0 || summary.TokenCoverageGaps > 0
}

func refreshUsage(record **ModelUsage, summary UsageSummary) bool {
	m := *record
	if m == nil {
		m = &ModelUsage{SchemaVersion: modelUsageVersion}
		*record = m
	}
	if m.SchemaVersion != modelUsageVersion {
		return false
	}
	m.Summary = summary
	return true
}

func bySeat(seats []string, summary func(string) UsageSummary) map[string]UsageSummary {
	all := map[string]UsageSummary{}
	for _, seat := range seats {
		if v := summary(seat); hasUsage(v) {
			all[seat] = v
		}
	}
	return all
}

// Persist rollups with their source records in the same atomic save. Missing
// metadata stays absent on historical scopes until there is saved evidence.
func (s *Session) refreshUsageRollups() {
	hasSessionRecord := s.Usage != nil
	for i := range s.Rounds {
		r := &s.Rounds[i]
		if i < len(s.Rounds)-1 && r.Usage != nil && !r.usageChanged {
			// Completed rounds already have durable seat and child summaries.
			hasSessionRecord = true
			continue
		}
		r.usageChanged = false
		hasRoundRecord := r.Usage != nil
		for j := range r.Turns {
			t := &r.Turns[j]
			hasTurnRecord := t.Usage != nil
			for k := range t.Children {
				c := &t.Children[k]
				if c.Usage != nil {
					refreshUsage(&c.Usage, c.usageEvidence().summarize())
					hasTurnRecord = true
				}
			}
			if hasTurnRecord {
				refreshUsage(&t.Usage, t.usageEvidence().summarize())
				hasRoundRecord = true
			}
		}
		if hasRoundRecord {
			if refreshUsage(&r.Usage, r.UsageSummary()) {
				r.Usage.BySeat = bySeat(s.Seats, r.SeatUsageSummary)
			}
			hasSessionRecord = true
		}
	}
	if s.Report != nil && s.Report.Usage != nil {
		if refreshUsage(&s.Report.Usage, s.Report.usageEvidence("").summarize()) {
			s.Report.Usage.BySeat = bySeat(s.Seats, func(seat string) UsageSummary {
				return s.Report.usageEvidence(seat).summarize()
			})
		}
		hasSessionRecord = true
	}
	if hasSessionRecord && refreshUsage(&s.Usage, s.UsageSummary()) {
		s.Usage.BySeat = bySeat(s.Seats, s.SeatUsageSummary)
	}
}
