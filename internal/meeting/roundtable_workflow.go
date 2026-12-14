package meeting

import (
	"errors"
	"fmt"
	"slices"
	"strings"
)

type RoundtableQuestion struct {
	ID        string `json:"id"`
	Note      string `json:"note"`
	Target    string `json:"target"`
	CreatedAt string `json:"created_at"`
}

type QuestionAction struct {
	RequestID  string `json:"request_id"`
	Note       string `json:"note"`
	Target     string `json:"target"`
	WithdrawID string `json:"withdraw_id"`
}

func (s *Session) requireLinkedRoundtable() error {
	if s.ParentSessionID == "" || s.Continuous == nil || s.RoundtablePlan == nil || s.PathOnly() || s.historyMode() != ConversationRoundtable {
		return fmt.Errorf("%w: 请选择从对话发起的圆桌", ErrConflict)
	}
	return s.requireOpen()
}

// ChangeQuestion and scheduling share the archive lock: a question is either
// still retractable or recorded on a scheduled round, never in both states.
func (e *Engine) ChangeQuestion(id string, a QuestionAction) (*Session, error) {
	var result *Session
	err := e.locked(func() error {
		s, err := e.load(id)
		if err != nil {
			return err
		}
		if err := e.recover(s); err != nil {
			return err
		}
		if err := s.requireLinkedRoundtable(); err != nil {
			return err
		}
		result = s
		if a.WithdrawID != "" {
			if a.RequestID != "" || a.Note != "" || a.Target != "" {
				return errors.New("请单独提交要撤回的问题标识")
			}
			for i, q := range s.PendingQuestions {
				if q.ID == a.WithdrawID {
					s.PendingQuestions = slices.Delete(s.PendingQuestions, i, i+1)
					addEvent(s, "question_withdrawn", q.Target, q.ID)
					return e.save(s)
				}
			}
			return fmt.Errorf("%w: 问题已送达或已撤回", ErrConflict)
		}
		a.Note = strings.TrimSpace(a.Note)
		if !validRequestID.MatchString(a.RequestID) || a.Note == "" || strings.ContainsRune(a.Note, 0) {
			return errors.New("请提供问题和有效的请求标识")
		}
		if err := validateRoundNote(a.Note); err != nil {
			return err
		}
		if a.Target != "" {
			a.Target, err = s.resolveTarget(a.Target)
			if err != nil {
				return err
			}
		}
		// A delayed retry must not resurrect a withdrawn question or enqueue
		// a second copy once the answer has started.
		for _, event := range s.Events {
			if event.Type == "question_withdrawn" && event.Detail == a.RequestID {
				return fmt.Errorf("%w: 此问题已撤回", ErrConflict)
			}
		}
		for _, q := range s.PendingQuestions {
			if q.ID == a.RequestID {
				return sameQuestion(q.Note, q.Target, a)
			}
		}
		for _, r := range s.Rounds {
			if r.QuestionID == a.RequestID {
				return sameQuestion(r.Note, r.Target, a)
			}
		}
		if (!s.Continuous.active() && s.Continuous.Status != "paused") || s.Continuous.FinishRequested {
			return fmt.Errorf("%w: 当前圆桌无法接收问题", ErrConflict)
		}
		if len(s.PendingQuestions) >= 32 {
			return fmt.Errorf("%w: 待送达的问题过多，请稍后再试", ErrConflict)
		}
		if err := e.CheckAI(ProjectScope{ID: s.ProjectID, Global: s.isGlobal()}); err != nil {
			return err
		}
		s.PendingQuestions = append(s.PendingQuestions, RoundtableQuestion{ID: a.RequestID, Note: a.Note, Target: a.Target, CreatedAt: now()})
		addEvent(s, "question_queued", a.Target, a.RequestID)
		return e.save(s)
	})
	return result, err
}

func sameQuestion(note, target string, a QuestionAction) error {
	if note != a.Note || target != a.Target {
		return fmt.Errorf("%w: 此请求标识已用于其他问题", ErrConflict)
	}
	return nil
}

func (s *Session) markQuestionDelivered() {
	q := s.PendingQuestions[0]
	s.Rounds[len(s.Rounds)-1].QuestionID = q.ID
	s.PendingQuestions = s.PendingQuestions[1:]
	addEvent(s, "question_delivered", q.Target, q.ID)
}

const finishRoundtableNote = "请结束讨论，先直接回答原问题，再引用关键证据及可定位的发言或材料，说明分歧、限制和下一步。证据不足时明确说明暂时无法判断和所缺材料。"

// ControlRoundtable keeps a running synthesis on the current scheduler's lease.
// Resume and finish from a pause are explicit starts, with a new budget window.
func (e *Engine) ControlRoundtable(id, action string, expected int) (*Session, error) {
	switch action {
	case "pause":
		return e.cancelRound(id, &expected)
	case "resume":
		return e.StartRound(id, "", "", expected, RoundOptions{control: action})
	case "finish":
	default:
		return nil, errors.New("未知圆桌操作")
	}
	var result *Session
	err := e.locked(func() error {
		s, err := e.load(id)
		if err != nil {
			return err
		}
		if err := e.recover(s); err != nil {
			return err
		}
		if err := s.requireLinkedRoundtable(); err != nil {
			return err
		}
		if len(s.Rounds) != expected {
			return fmt.Errorf("%w: 圆桌已更新，请刷新后重试", ErrConflict)
		}
		if s.Status != "running" {
			return nil
		}
		if len(s.PendingQuestions) > 0 {
			return fmt.Errorf("%w: 请等待问题送达或先撤回", ErrConflict)
		}
		if !s.Continuous.active() || s.CancelRequested {
			return fmt.Errorf("%w: 圆桌正在暂停，请稍后重试", ErrConflict)
		}
		result = s
		if s.Continuous.FinishRequested {
			return nil
		}
		s.Continuous.FinishRequested = true
		addEvent(s, "finish_requested", "", "将在当前发言阶段结束后汇总。")
		return e.save(s)
	})
	if err != nil || result != nil {
		return result, err
	}
	return e.StartRound(id, "", "", expected, RoundOptions{control: action})
}

// prepareLinkedRound is called under the same lock as the scheduling lease.
// The confirmed plan owns its configuration, even after a browser restart.
func (s *Session) prepareLinkedRound(control string) (phase string, err error) {
	if err := s.requireLinkedRoundtable(); err != nil {
		return "", err
	}
	if control == "" {
		if len(s.Rounds) != 0 || s.Continuous.Status != "configured" {
			return "", fmt.Errorf("%w: 圆桌已启动，请通过圆桌操作继续讨论", ErrConflict)
		}
		return "proposal", nil
	}
	if s.Continuous.Status != "paused" || len(s.Rounds) == 0 {
		return "", fmt.Errorf("%w: 圆桌未暂停", ErrConflict)
	}
	if control == "finish" {
		if len(s.PendingQuestions) > 0 {
			return "", fmt.Errorf("%w: 请等待问题送达或先撤回", ErrConflict)
		}
		return "synthesis", nil
	}
	if len(s.PendingQuestions) > 0 {
		return "challenge", nil
	}
	last := s.Rounds[len(s.Rounds)-1]
	if s.Status == "partial" {
		return last.Phase, nil
	}
	return nextContinuousPhase(last), nil
}
