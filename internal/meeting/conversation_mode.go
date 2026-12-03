package meeting

import (
	"errors"
	"slices"
	"strings"
)

// ConversationMode identifies the workspace view where a conversation began.
type ConversationMode string

const (
	ConversationSingle     ConversationMode = "single"
	ConversationRoundtable ConversationMode = "roundtable"
)

func (mode ConversationMode) Validate(seats int) error {
	switch mode {
	case ConversationRoundtable:
		return nil
	case ConversationSingle:
		if seats != 1 {
			return errors.New("单人对话须选择一位成员")
		}
		return nil
	default:
		return errors.New("未知对话模式")
	}
}

func (s *Session) historyMode() ConversationMode {
	if s.ConversationMode == ConversationRoundtable || len(s.Seats) != 1 {
		return ConversationRoundtable
	}
	if s.ConversationMode == ConversationSingle || s.LabThread != nil ||
		ResearchWorkflow(s.Topic) != "" ||
		(strings.HasPrefix(s.Topic, "科研工作流 · ") && strings.Contains(s.Topic, "\n\n研究问题\n")) {
		return ConversationSingle
	}
	// The old Ask rail used preset "review" and skipped the agenda draft.
	// Studio normally started drafting, but a skipped or blocked draft can
	// leave a legacy one-seat review meeting indistinguishable from Ask.
	if !s.PathOnly() && s.Preset == "review" && s.AgendaDraftStatus == "pending" &&
		s.Continuous == nil && s.Report == nil && !slices.ContainsFunc(s.Agenda, func(item AgendaItem) bool {
		return item.Source != "discussion" && item.Source != "synthesis"
	}) {
		return ConversationSingle
	}
	return ConversationRoundtable
}
