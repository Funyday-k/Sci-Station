package meeting

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"scistation.local/desktop/internal/gateway"
	"scistation.local/desktop/internal/usage"
)

const modelUsageVersion = 1

// ModelUsage stores direct calls and caches totals for its whole scope. Each
// attempt is owned by one call, even when it contributes to multiple rollups.
type ModelUsage struct {
	SchemaVersion int                     `json:"schema_version"`
	Calls         []ModelCall             `json:"calls,omitempty"`
	Summary       UsageSummary            `json:"summary"`
	BySeat        map[string]UsageSummary `json:"by_seat,omitempty"`

	// Retain forward-version records without projecting or overwriting them.
	unsupported json.RawMessage
	extensions  map[string]json.RawMessage
}

// ModelCall keeps the original local ID while its dispatch settles. A process
// exit or unsuccessful save can leave a pending record with unknown usage.
type ModelCall struct {
	ID            string          `json:"id"`
	Seat          string          `json:"seat"`
	Purpose       string          `json:"purpose"`
	ReportAttempt int             `json:"report_attempt,omitempty"`
	Status        string          `json:"status"`
	Attempts      []usage.Attempt `json:"attempts,omitempty"`
}

func (m *ModelUsage) UnmarshalJSON(data []byte) error {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	var version int
	if raw := fields["schema_version"]; raw != nil {
		if err := json.Unmarshal(raw, &version); err != nil {
			return err
		}
	}
	if version != modelUsageVersion {
		*m = ModelUsage{SchemaVersion: version, unsupported: slices.Clone(data)}
		return nil
	}
	type known ModelUsage
	if err := json.Unmarshal(data, (*known)(m)); err != nil {
		return err
	}
	for _, name := range []string{"schema_version", "calls", "summary", "by_seat"} {
		delete(fields, name)
	}
	m.extensions = fields
	return nil
}

func (m ModelUsage) MarshalJSON() ([]byte, error) {
	if m.unsupported != nil {
		return m.unsupported, nil
	}
	type known ModelUsage
	data, err := json.Marshal(known(m))
	if err != nil || len(m.extensions) == 0 {
		return data, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, err
	}
	for key, value := range m.extensions {
		fields[key] = value
	}
	return json.Marshal(fields)
}

type modelUsageKey struct{}

type modelUsageCapture struct {
	prepare  func() error
	evidence *gateway.InvocationResult
}

// TrackModelUsage brackets a gateway invocation. The pending record makes a
// crashed or unsuccessfully saved invocation visible as a coverage gap.
func TrackModelUsage(ctx context.Context, invoke func() (gateway.InvocationResult, error)) (string, error) {
	if capture, ok := ctx.Value(modelUsageKey{}).(*modelUsageCapture); ok {
		if err := capture.prepare(); err != nil {
			return "", err
		}
	}
	result, err := invoke()
	RecordModelUsage(ctx, result)
	return result.Text, err
}

// RecordModelUsage passes terminal gateway evidence to the current meeting
// invocation. It is also usable by an evidence-aware in-process model callback.
func RecordModelUsage(ctx context.Context, result gateway.InvocationResult) {
	if capture, ok := ctx.Value(modelUsageKey{}).(*modelUsageCapture); ok {
		capture.evidence = &result
	}
}

const (
	callTurn              = "turn"
	callChild             = "child"
	callTitle             = "title"
	callAgenda            = "agenda"
	callContinuousReview  = "continuous_review"
	callContinuousSummary = "continuous_summary"
	callReport            = "report"
)

type usageTarget struct {
	sessionID     string
	purpose       string
	round         int
	turn          int
	childID       string
	reportAttempt int
}

func (t usageTarget) recordForWrite(s *Session) (**ModelUsage, error) {
	switch t.purpose {
	case callTitle, callAgenda:
		return &s.Usage, nil
	case callReport:
		if s.Report != nil && s.Report.Attempt >= t.reportAttempt {
			return &s.Report.Usage, nil
		}
	default:
		if t.round <= 0 || t.round > len(s.Rounds) {
			break
		}
		r := &s.Rounds[t.round-1]
		if r.Number != t.round {
			break
		}
		r.usageChanged = true
		if t.purpose == callContinuousReview || t.purpose == callContinuousSummary {
			return &r.Usage, nil
		}
		if t.turn < 0 || t.turn >= len(r.Turns) {
			break
		}
		turn := &r.Turns[t.turn]
		if t.purpose == callTurn {
			return &turn.Usage, nil
		}
		for i := range turn.Children {
			if turn.Children[i].ID == t.childID {
				return &turn.Children[i].Usage, nil
			}
		}
	}
	return nil, ErrConflict
}

var errSaveModelUsage = errors.New("无法保存模型用量记录")

func (e *Engine) saveModelCall(ctx context.Context, target usageTarget, call ModelCall) error {
	err := e.lockedContext(ctx, func() error {
		s, err := e.load(target.sessionID)
		if err != nil {
			return err
		}
		record, err := target.recordForWrite(s)
		if err != nil {
			return err
		}
		if *record == nil {
			*record = &ModelUsage{SchemaVersion: modelUsageVersion}
		}
		m := *record
		if m.SchemaVersion != modelUsageVersion {
			return errors.New("模型用量记录版本不受支持")
		}
		m.mergeCall(call, true)
		return e.save(s)
	})
	if err != nil {
		return fmt.Errorf("%w: %w", errSaveModelUsage, err)
	}
	return nil
}

func (m *ModelUsage) mergeCall(call ModelCall, allowNew bool) {
	index := slices.IndexFunc(m.Calls, func(old ModelCall) bool { return old.ID == call.ID })
	if index < 0 {
		if allowNew {
			m.Calls = append(m.Calls, call)
		}
		return
	}
	// A save can report failure after the atomic replacement. A retry updates
	// the same call and keeps its attempts and prices without counting them twice.
	old := m.Calls[index]
	if old.Status != "pending" && call.Status == "pending" {
		return
	}
	call.Attempts = usage.MergeAttempts(old.Attempts, call.Attempts)
	m.Calls[index] = call
}

func measuredCallStatus(result gateway.InvocationResult) string {
	switch result.Status {
	case "completed", "cancelled", "refused", "incomplete", "unsupported_image",
		"rejected", "forbidden", "rate_limited", "failed", "unavailable":
		return result.Status
	default:
		return "unknown"
	}
}
