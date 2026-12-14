package meeting

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"scistation.local/desktop/internal/deliberation"
)

// TokenBudget is disabled when omitted. An explicit JSON budget must be positive.
type TokenBudget int64

var errInvalidTokenBudget = errors.New("持续推进的 token 预算必须为正整数，省略时不限制")

func (b *TokenBudget) UnmarshalJSON(data []byte) error {
	var tokens int64
	if err := json.Unmarshal(data, &tokens); err != nil || tokens <= 0 {
		return errInvalidTokenBudget
	}
	*b = TokenBudget(tokens)
	return nil
}

type ContinuousConfig struct {
	KeepDiscussing  bool        `json:"keep_discussing,omitempty"`
	Goal            string      `json:"goal"`
	Criteria        string      `json:"criteria,omitempty"`
	MaxRounds       int         `json:"max_rounds"`
	SummaryEvery    int         `json:"summary_every"`
	MaxTokensBudget TokenBudget `json:"max_tokens_budget,omitempty"`
}

type ContinuousState struct {
	FinishRequested bool `json:"finish_requested,omitempty"`

	Config       ContinuousConfig      `json:"config"`
	Status       string                `json:"status"`
	Stage        string                `json:"stage,omitempty"`
	Manual       bool                  `json:"manual,omitempty"`
	StartRound   int                   `json:"start_round,omitempty"`
	Target       string                `json:"target,omitempty"`
	SettledRound int                   `json:"settled_round,omitempty"`
	Reason       string                `json:"reason,omitempty"`
	Next         string                `json:"next,omitempty"`
	Evidence     []reportEvidence      `json:"evidence,omitempty"`
	Stalled      int                   `json:"stalled,omitempty"`
	LastResult   string                `json:"last_result,omitempty"`
	Checkpoint   *ContinuousCheckpoint `json:"checkpoint,omitempty"`

	HostDirectionRound int `json:"host_direction_round,omitempty"`
}

const (
	tokenBudgetReached      = "token_budget_reached"
	tokenBudgetUnmeasurable = "token_budget_unmeasurable"
)

func (c *ContinuousState) active() bool { return c != nil && c.Status == "active" }

// hostDirectionRound identifies the round carrying the host's instruction.
// Older records used the start of the current window for both purposes.
func (c *ContinuousState) hostDirectionRound() int {
	if c.HostDirectionRound > 0 {
		return c.HostDirectionRound
	}
	return c.StartRound
}

func (c *ContinuousState) budgetPaused() bool {
	return c != nil && c.Status == "paused" && (c.Reason == tokenBudgetReached || c.Reason == tokenBudgetUnmeasurable)
}

func continuousConfig(input ContinuousConfig, topic string) (ContinuousConfig, error) {
	input.Goal = strings.TrimSpace(input.Goal)
	input.Criteria = strings.TrimSpace(input.Criteria)
	if input.Goal == "" {
		input.Goal = topic
	}
	if input.MaxRounds == 0 {
		input.MaxRounds = 12
	}
	if input.SummaryEvery == 0 {
		input.SummaryEvery = 4
	}
	if input.MaxRounds < 1 || input.MaxRounds > 60 || input.SummaryEvery < 2 || input.SummaryEvery > 12 {
		return input, errors.New("持续推进每次可运行 1–60 轮，摘要间隔为 2–12 轮")
	}
	if input.MaxTokensBudget < 0 {
		return input, errInvalidTokenBudget
	}
	if utf8.RuneCountInString(input.Goal) > maxInputCharacters || utf8.RuneCountInString(input.Criteria) > maxInputCharacters {
		return input, errors.New("目标和验收条件各限 12000 字")
	}
	return input, nil
}

func (s *Session) armContinuous(input *ContinuousConfig, preset, note string) error {
	if input == nil {
		if s.Continuous != nil {
			s.Continuous.Manual = true
		}
		return nil
	}
	cfg, err := continuousConfig(*input, s.Topic)
	if err != nil {
		return err
	}
	prior := s.Continuous
	next := &ContinuousState{Config: cfg, Status: "active", Stage: "round", StartRound: len(s.Rounds) + 1}
	if prior != nil && prior.Config.Goal == cfg.Goal && prior.Config.Criteria == cfg.Criteria {
		next.Checkpoint = prior.Checkpoint
		if s.canResumeContinuous(prior, cfg, preset, note) {
			next.Next = prior.Next
			if prior.budgetPaused() {
				next.Target = prior.Target
				next.HostDirectionRound = prior.hostDirectionRound()
			}
		}
	}
	s.Continuous = next
	return nil
}

func (s *Session) canResumeContinuous(prior *ContinuousState, cfg ContinuousConfig, preset, note string) bool {
	return prior != nil && !prior.Manual && prior.Status == "paused" && note == "" &&
		prior.Config.Goal == cfg.Goal && prior.Config.Criteria == cfg.Criteria &&
		len(s.Rounds) > 0 && s.Rounds[len(s.Rounds)-1].Preset == preset
}

// Once the subjects of a round have spoken, persist its agenda outcome once.
// During review the session still owns the same lease and can be paused.
func recordRoundEnd(s *Session, cancelled bool, interruptedMessage string) {
	confirmed := !cancelled && interruptedMessage == ""
	if interruptedMessage == "" {
		interruptedMessage = "Round interrupted."
		if cancelled {
			interruptedMessage = "Cancelled by user."
		}
	}
	r := &s.Rounds[len(s.Rounds)-1]
	for i := range r.Turns {
		t := &r.Turns[i]
		if t.Status == "running" || t.Status == "pending" {
			t.Status, t.Error, t.FinishedAt = "error", interruptedMessage, now()
		}
		for j := range t.Children {
			child := &t.Children[j]
			if child.Status == "running" || child.Status == "pending" {
				child.Status, child.Error, child.FinishedAt = "error", "Child interrupted.", now()
			}
		}
	}
	s.Status = terminal(r)
	finishAgendaRound(s, r, !confirmed)
	finishBoardRound(s, r, confirmed)
	addEvent(s, "round_finished", "", s.Status)
}

func pauseContinuous(s *Session, reason string) {
	c := s.Continuous
	c.Status, c.Stage, c.Reason, c.FinishRequested = "paused", "", reason, false
	addEvent(s, "continuous_paused", "", reason)
}

// Budget windows start with an explicit start or resume. Prior rounds remain in
// the session ledger, even when their usage is missing or their budget ran out.
func (s *Session) continuousBudgetPauseReason() string {
	c := s.Continuous
	if !c.active() || c.Config.MaxTokensBudget <= 0 {
		return ""
	}
	if c.StartRound < 1 || c.StartRound > len(s.Rounds) {
		return tokenBudgetUnmeasurable
	}
	var evidence scopeUsage
	for i := c.StartRound - 1; i < len(s.Rounds); i++ {
		evidence.include(s.Rounds[i].usageEvidence(""))
	}
	summary := evidence.summarize()
	if summary.TotalTokens >= int64(c.Config.MaxTokensBudget) {
		return tokenBudgetReached
	}
	if !summary.TokenCoverageComplete() {
		return tokenBudgetUnmeasurable
	}
	return ""
}

func pauseContinuousAtBoundary(s *Session, fallback string) {
	if reason := s.continuousBudgetPauseReason(); reason != "" {
		fallback = reason
	}
	pauseContinuous(s, fallback)
}

func repeatKey(r Round) string {
	h := sha256.New()
	for _, t := range r.Turns {
		fmt.Fprintln(h, t.Seat, strings.Join(strings.Fields(t.Text), " "))
		for _, ch := range t.Changes {
			fmt.Fprintln(h, ch.Path, ch.After)
		}
	}
	return fmt.Sprintf("%x", h.Sum(nil))
}

func nextContinuousPhase(r Round) string {
	switch r.Phase {
	case "work":
		return "work"
	case "challenge":
		return "synthesis"
	default:
		return "challenge"
	}
}

// Each continuation reuses the human-started lease. No browser poll, timer,
// or second worker can submit the same round.
func (e *Engine) afterContinuousRound(ctx context.Context, id string, releaseRun func()) (guidance string, again bool, err error) {
	var snapshot *Session
	err = e.locked(func() error {
		s, err := e.load(id)
		if err != nil {
			return err
		}
		if ctx.Err() != nil || s.CancelRequested {
			return context.Canceled
		}
		c := s.Continuous
		recordRoundEnd(s, false, "")
		c.SettledRound = len(s.Rounds)
		if s.Status != "ready" {
			pauseContinuousAtBoundary(s, "本轮有席位未完成，请检查记录后再继续。")
		} else {
			s.Status, c.Stage = "running", "review"
			snapshot = s
		}
		if err := e.save(s); err != nil {
			return err
		}
		if snapshot == nil {
			releaseRun()
		}
		return nil
	})
	if err != nil || snapshot == nil {
		return
	}
	c := snapshot.Continuous
	v := ContinuousVerdict{Decision: "continue", Reason: "正在按要求汇总讨论。", Next: finishRoundtableNote, Progress: true}
	if !c.FinishRequested {
		v, err = e.assessContinuous(ctx, snapshot)
		if err != nil {
			return "", false, err
		}
	}
	r := snapshot.Rounds[len(snapshot.Rounds)-1]
	used := r.Number - c.StartRound + 1
	key := repeatKey(r)
	stalled := 0
	if !v.Progress || c.LastResult == key {
		stalled = c.Stalled + 1
	}
	keepDiscussing := snapshot.ParentSessionID != "" && c.Config.KeepDiscussing
	done := !keepDiscussing && v.Decision == "complete" && (r.Preset == "work" || r.Phase == "synthesis")
	phase := nextContinuousPhase(r)
	next := strings.TrimSpace(v.Next)
	if keepDiscussing && v.Decision == "complete" {
		next = "继续检验结论中最不确定的假设，寻找可核实的反例、适用边界或证据缺口，避免重复已有观点。"
	} else if next == "" && !done {
		next = "按本模式的下一阶段核对目标、验收条件和仍待解决的问题。"
	}
	shouldCompact := !c.FinishRequested && used%c.Config.SummaryEvery == 0 && r.Number > 1 && !done && v.Decision != "blocked"
	err = e.locked(func() error {
		s, err := e.load(id)
		if err != nil {
			return err
		}
		if ctx.Err() != nil || s.CancelRequested {
			return context.Canceled
		}
		state := s.Continuous
		state.Next, state.Reason, state.Evidence = next, v.Reason, v.Evidence
		state.LastResult, state.Stalled = key, stalled
		// The host may have requested a final answer during review. There
		// will be no further discussion to compact in that case.
		if state.FinishRequested {
			shouldCompact = false
			state.Next = finishRoundtableNote
		}
		if shouldCompact {
			state.Stage = "summary"
		}
		return e.save(s)
	})
	if err != nil {
		return
	}
	var cp *ContinuousCheckpoint
	if shouldCompact {
		snapshot.Continuous.Next, snapshot.Continuous.Reason = next, v.Reason
		cp, err = e.summarizeContinuous(ctx, snapshot, r.Number-1)
		if err != nil {
			return "", false, err
		}
	}
	err = e.locked(func() error {
		s, err := e.load(id)
		if err != nil {
			return err
		}
		state := s.Continuous
		if cp != nil {
			state.Checkpoint = cp
			s.Rounds[len(s.Rounds)-1].Checkpoint = cp
			addEvent(s, "continuous_summary", "", fmt.Sprintf("已压缩至第 %d 轮", cp.ThroughRound))
			// The checkpoint survives even if planning the next round fails.
			if err := e.save(s); err != nil {
				return err
			}
		}
		if ctx.Err() != nil || s.CancelRequested {
			return context.Canceled
		}
		budgetReason := s.continuousBudgetPauseReason()
		switch {
		case (done && len(s.PendingQuestions) == 0) || (state.FinishRequested && r.Phase == "synthesis"):
			s.Status, state.Status, state.Stage, state.Next = "ready", "completed", "", ""
			if state.FinishRequested {
				state.Reason = "已按要求结束讨论并汇总。"
				state.FinishRequested = false
			}
			addEvent(s, "continuous_completed", "", state.Reason)
		case budgetReason != "":
			s.Status = "ready"
			pauseContinuous(s, budgetReason)
		// These limits stop automatic discussion. An explicit finish can
		// schedule just one synthesis, still subject to the token guard.
		case v.Decision == "blocked" && !state.FinishRequested:
			s.Status = "ready"
			pauseContinuous(s, v.Reason)
		case used >= state.Config.MaxRounds && !state.FinishRequested:
			s.Status = "ready"
			pauseContinuous(s, "已达到本次轮数上限。")
		case stalled >= 2 && !state.FinishRequested:
			s.Status = "ready"
			pauseContinuous(s, "连续两轮没有可核实的新进展。")
		default:
			target := state.Target
			deliverQuestion := len(s.PendingQuestions) > 0
			if state.FinishRequested {
				phase, next, target = "synthesis", finishRoundtableNote, ""
			} else if deliverQuestion {
				q := s.PendingQuestions[0]
				phase, next, target = "challenge", q.Note, q.Target
			}
			plan, er := deliberation.Resolve(r.Preset, phase)
			if er != nil {
				return er
			}
			seats := s.Seats
			if target == "" && plan.Synthesis() {
				target = seats[0]
			}
			if target != "" {
				seats = []string{target}
			}
			settings, er := e.validatedSettings(s, seats)
			if er != nil {
				return er
			}
			rules, er := e.loadRoundRules(s)
			if er != nil {
				return er
			}
			pluginGuidance, er := e.snapshotPluginGuidance(roundGuidance)
			if er != nil {
				return er
			}
			guidance = rules.Guidance
			appendRound(s, plan, next, target, seats, settings, rules, pluginGuidance, r.MaterialIDs, !deliverQuestion)
			if deliverQuestion {
				s.markQuestionDelivered()
			}
			state.Stage = "round"
			again = true
		}
		if err = e.save(s); err != nil {
			return err
		}
		if again {
			e.cancelMu.Lock()
			e.activeRounds[id] = len(s.Rounds)
			e.cancelMu.Unlock()
		} else {
			releaseRun()
		}
		return nil
	})
	return
}
