package meeting

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"regexp"
	"slices"
)

// RoundtableLink is optional on legacy sessions. ParentRound is a pointer
// because a newly created organizer can still have zero recorded rounds.
type RoundtableLink struct {
	ParentSessionID string          `json:"parent_session_id,omitempty"`
	ParentRound     *int            `json:"parent_round,omitempty"`
	RequestID       string          `json:"request_id,omitempty"`
	RoundtablePlan  *RoundtablePlan `json:"roundtable_plan,omitempty"`
}

var validRequestID = regexp.MustCompile(`^[a-zA-Z0-9_.:-]{1,128}$`)

func (link *RoundtableLink) prepare(mode ConversationMode, memberCount int) error {
	if *link == (RoundtableLink{}) {
		return nil
	}
	if mode != ConversationRoundtable || link.ParentSessionID == "" || link.ParentRound == nil ||
		*link.ParentRound < 0 || !validRequestID.MatchString(link.RequestID) || link.RoundtablePlan == nil {
		return errors.New("请提供原对话、轮次、请求标识和已确认的圆桌方案")
	}
	plan := *link.RoundtablePlan
	plan.Roles = slices.Clone(plan.Roles)
	link.RoundtablePlan = &plan
	return plan.Normalize(memberCount)
}

// resolveRoundtable runs inside the store lock. A stable archive address makes
// confirmation atomic across engines, including a retry after a lost response.
// There is no separate index to become stale when a project is reset.
func (e *Engine) resolveRoundtable(s *Session, materials []string, agenda []AgendaInput) (*Session, error) {
	parent, err := e.load(s.ParentSessionID)
	if err != nil {
		return nil, err
	}
	if parent.PathOnly() || parent.ProjectID != s.ProjectID || parent.Project != s.Project ||
		(parent.ConversationGeneration != nil && (s.ConversationGeneration == nil || *parent.ConversationGeneration != *s.ConversationGeneration)) {
		return nil, fmt.Errorf("%w: 圆桌与原对话必须属于同一项目或全局范围", os.ErrPermission)
	}
	if parent.historyMode() != ConversationSingle || len(parent.Seats) != 1 || parent.requireOpen() != nil ||
		(parent.LabThread != nil && parent.LabThread.ArchivedAt != "") {
		return nil, fmt.Errorf("%w: 请选择可用的单人对话发起圆桌", ErrConflict)
	}
	key := sha256.Sum256([]byte("roundtable\x00" + parent.ID + "\x00" + s.RequestID))
	s.ID = hex.EncodeToString(key[:16])
	digest := sha256.Sum256([]byte(marshal([]any{s.RoundtableLink, s.Topic, s.Members, s.Continuous.Config, materials, agenda})))
	s.CreationDigest = hex.EncodeToString(digest[:])
	existing, err := e.load(s.ID)
	if err == nil {
		if existing.ProjectID != s.ProjectID || existing.Project != s.Project || existing.ParentSessionID != parent.ID ||
			existing.RequestID != s.RequestID || existing.CreationDigest != s.CreationDigest {
			return nil, fmt.Errorf("%w: 此请求已用于另一份圆桌方案，请刷新后重试", ErrConflict)
		}
		return existing, nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if *s.ParentRound != len(parent.Rounds) {
		return nil, fmt.Errorf("%w: 原对话已更新，请重新确认方案", ErrConflict)
	}
	return nil, nil
}
