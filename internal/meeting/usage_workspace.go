package meeting

import (
	"scistation.local/desktop/internal/sessionstore"
	"scistation.local/desktop/internal/usage"
)

// UsageRollup is the compact projection for the session list and run inspector.
// Individual attempts stay with their owning calls in the detailed archive.
type UsageRollup struct {
	SchemaVersion int                     `json:"schema_version"`
	Summary       UsageSummary            `json:"summary"`
	BySeat        map[string]UsageSummary `json:"by_seat,omitempty"`
}

func (u *ModelUsage) Rollup() *UsageRollup {
	if u == nil || u.SchemaVersion != modelUsageVersion {
		return nil
	}
	return &UsageRollup{SchemaVersion: u.SchemaVersion, Summary: u.Summary, BySeat: u.BySeat}
}

type WorkspaceUsage struct {
	SchemaVersion      int           `json:"schema_version"`
	ReadableSessions   int           `json:"readable_sessions"`
	SessionsWithUsage  int           `json:"sessions_with_usage"`
	UnreadableSessions int           `json:"unreadable_sessions"`
	Summary            *UsageSummary `json:"summary,omitempty"`
}

// WorkspaceUsage reads one consistent snapshot under the normal archive access
// checks. Opening Settings must not recover workers or write historical files.
func (e *Engine) WorkspaceUsage(includePathOnly bool) (WorkspaceUsage, error) {
	result := WorkspaceUsage{SchemaVersion: 1}
	var attempts []usage.Attempt
	var gaps int
	err := e.visitSessions(false, func(s *Session, issue *sessionstore.Unreadable) {
		if issue != nil {
			result.UnreadableSessions++
			return
		}
		if s.PathOnly() && !includePathOnly {
			return
		}
		result.ReadableSessions++
		if s.Usage != nil && s.Usage.SchemaVersion == modelUsageVersion {
			result.SessionsWithUsage++
		}
		records, missing := s.UsageEvidence()
		attempts = append(attempts, records...)
		gaps += missing
	})
	if err != nil {
		return WorkspaceUsage{}, err
	}
	if result.SessionsWithUsage > 0 {
		summary := SummarizeUsage(attempts, gaps)
		result.Summary = &summary
	}
	return result, nil
}
