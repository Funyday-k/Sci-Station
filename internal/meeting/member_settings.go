package meeting

import (
	"errors"
	"fmt"
	"slices"
)

// MemberChange identifies the seat whose current configuration the host saw.
// Model and effort must be resolved together against the live Magpie catalog.
type MemberChange struct {
	SeatID          string `json:"seat_id"`
	Model           string `json:"model"`
	Effort          string `json:"effort"`
	ExpectedVersion *int   `json:"expected_version"`
}

func (s *Session) memberIndex(id string) int {
	return slices.IndexFunc(s.Members, func(m Member) bool { return m.ID == id })
}

func (s *Session) memberForSeat(id string) *Member {
	i := s.memberIndex(id)
	if i < 0 {
		return nil
	}
	return &s.Members[i]
}

func (e *Engine) SessionMembers(id string) ([]Member, error) {
	s, err := e.Get(id)
	if err != nil {
		return nil, err
	}
	return s.Members, nil
}

func (s *Session) canChangeMember(id string) error {
	if err := s.requireOpen(); err != nil {
		return err
	}
	if s.Status == "running" || s.AgendaDraftStatus == "drafting" {
		return fmt.Errorf("%w: 请在本轮讨论或首席起草结束后更改席位设置", ErrConflict)
	}
	if s.memberIndex(id) < 0 {
		return errors.New("未找到本场会议的席位")
	}
	return nil
}

// Resolve executes network catalog discovery outside the archive lock. The
// second state check prevents a concurrent round start or seat edit from
// crossing the configuration boundary.
func (e *Engine) ChangeMember(id string, change MemberChange, resolve func() (Member, error)) (*Session, error) {
	if change.ExpectedVersion == nil || *change.ExpectedVersion < 0 || change.SeatID == "" || change.Model == "" || change.Effort == "" {
		return nil, errors.New("请提交席位编号、模型、思考强度和当前版本")
	}
	initial, err := e.Get(id)
	if err != nil {
		return nil, err
	}
	if err := initial.canChangeMember(change.SeatID); err != nil {
		return initial, err
	}
	chosen, err := resolve()
	if err != nil {
		return nil, err
	}
	if chosen.Model != change.Model || chosen.Effort != change.Effort {
		return nil, errors.New("席位设置与 Magpie 的模型目录不一致")
	}
	var result *Session
	err = e.locked(func() error {
		s, err := e.load(id)
		if err != nil {
			return err
		}
		if err = e.recover(s); err != nil {
			return err
		}
		result = s
		if err = s.canChangeMember(change.SeatID); err != nil {
			return err
		}
		i := s.memberIndex(change.SeatID)
		current := s.Members[i]
		if current.Model == chosen.Model && current.Effort == chosen.Effort {
			return nil // Idempotent retry, even if the original save already advanced the version.
		}
		if current.Version != *change.ExpectedVersion {
			return fmt.Errorf("%w: 这个席位已更新，请核对最新设置", ErrConflict)
		}
		next := current
		next.Model, next.Effort, next.Label, next.Source = chosen.Model, chosen.Effort, chosen.Label, chosen.Source
		next.Version++
		if next.Model != current.Model {
			next.PreviousModel = current.Model
			next.SwitchedAfterRound = len(s.Rounds)
			next.ModelEpoch++
		}
		s.Members[i] = next
		addEvent(s, "seat_settings_changed", next.ID, fmt.Sprintf("%s（%s） → %s（%s）", current.Model, current.Effort, next.Model, next.Effort))
		return e.save(s)
	})
	return result, err
}
