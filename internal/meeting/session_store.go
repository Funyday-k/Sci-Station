package meeting

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"

	"scistation.local/desktop/internal/platformfs"
	"scistation.local/desktop/internal/sessionstore"
	"scistation.local/desktop/internal/workspace"
)

func (e *Engine) locked(fn func() error) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	f, err := workspace.ManagedOpenFile(filepath.Join(e.dir, ".meeting.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	if err = platformfs.Lock(f, true, false); err != nil {
		return err
	}
	defer platformfs.Unlock(f)
	return fn()
}

func (e *Engine) lease(id string) (*os.File, error) {
	f, err := workspace.ManagedOpenFile(filepath.Join(e.dir, id+".run.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = platformfs.Lock(f, true, true); err != nil {
		f.Close()
		if errors.Is(err, platformfs.ErrLockBusy) {
			return nil, nil
		}
		return nil, err
	}
	return f, nil
}
func release(f *os.File) {
	if f != nil {
		platformfs.Unlock(f)
		f.Close()
	}
}
func (e *Engine) load(id string) (*Session, error) {
	s, err := e.readArchive(id)
	if err != nil {
		return nil, err
	}
	if s.ProjectID != "" && e.conversationAccess != nil {
		if err := e.conversationAccess(s.ProjectID); err != nil {
			return nil, err
		}
	}
	return s, nil
}

func (e *Engine) readArchive(id string) (*Session, error) {
	var s Session
	if err := sessionstore.Read(e.dir, id, &s); err != nil {
		return nil, err
	}
	if s.ID != id {
		return nil, sessionstore.UnreadableFile(e.dir, id, "存档会话 ID 与文件名不符。")
	}
	if s.Preset == "" {
		s.Preset = "work"
	}
	if s.Materials == nil {
		s.Materials = []Material{}
	}
	for i := range s.Rounds {
		if s.Rounds[i].Preset == "" && s.Rounds[i].Phase == "" {
			s.Rounds[i].Preset, s.Rounds[i].Phase = "work", "work"
		}
	}
	if s.ProjectID != "" && e.managedRoot != "" {
		for _, previous := range e.previousRoots {
			if s.Project == filepath.Join(previous, "research", "workspaces", s.ProjectID) {
				s.Project = filepath.Join(e.managedRoot, "research", "workspaces", s.ProjectID)
				break
			}
		}
	}
	ensureBoard(&s)
	return &s, nil
}
func (e *Engine) save(s *Session) error {
	if e.projectAccess != nil && s.PathOnly() {
		return fmt.Errorf("%w: 旧会话记录为只读", os.ErrPermission)
	}
	ensureBoard(s)
	s.UpdatedAt = now()
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	if err := workspace.ManagedAtomicWrite(filepath.Join(e.dir, s.ID+".json"), append(data, '\n')); err != nil {
		return err
	}
	e.presence.sync(s)
	return nil
}
func addEvent(s *Session, kind, seat, detail string) *Event {
	if len(detail) > 600 {
		detail = string([]rune(detail)[:min(150, len([]rune(detail)))])
	}
	s.Events = append(s.Events, Event{ID: len(s.Events) + 1, Type: kind, Seat: seat, Detail: detail, At: now(), Round: len(s.Rounds)})
	return &s.Events[len(s.Events)-1]
}
func clone(s *Session) *Session {
	data, _ := json.Marshal(s)
	var result Session
	json.Unmarshal(data, &result)
	return &result
}

func (e *Engine) recover(s *Session) error {
	if e.projectAccess != nil && s.PathOnly() {
		return nil
	}
	if s.Report.active() {
		return e.recoverReport(s)
	}
	if s.AgendaDraftStatus == "drafting" {
		lease, err := e.lease(s.ID)
		if err != nil {
			return err
		}
		if lease != nil {
			defer release(lease)
			failAgendaDraft(s, "上次起草已中断，可重新请首席生成。")
			return e.save(s)
		}
	}
	pending := false
	for _, op := range s.Operations {
		if op.Status == "pending" {
			pending = true
		}
	}
	if s.Status != "running" && !pending {
		return nil
	}
	lease, err := e.lease(s.ID)
	if err != nil {
		return err
	}
	if lease == nil {
		return nil
	}
	defer release(lease)
	if s.Status == "running" && len(s.Rounds) > 0 {
		if s.Continuous.active() && s.Continuous.SettledRound == len(s.Rounds) {
			s.Status = terminal(&s.Rounds[len(s.Rounds)-1])
		} else {
			recordRoundEnd(s, s.CancelRequested, "Process exited; work was not replayed. Start a new round explicitly.")
		}
	} else if s.Status == "running" {
		s.Status = "ready"
	}
	if s.Continuous.active() {
		pauseContinuous(s, "应用退出，持续推进已暂停。已保存的工作不会重放。")
	}

	for i := range s.Operations {
		if s.Operations[i].Status == "pending" {
			s.Operations[i].Status = "unknown"
			addEvent(s, "write_outcome_unknown", s.Operations[i].Seat, "Inspect the current file before deciding whether to retry: "+s.Operations[i].Path).OperationID = s.Operations[i].ID
		}
	}
	addEvent(s, "recovered", "", "Interrupted work was not replayed.")
	return e.save(s)
}
func terminal(r *Round) string {
	for _, t := range r.Turns {
		if t.Status != "done" {
			return "partial"
		}
	}
	return "ready"
}

func (e *Engine) Create(topic, project string, seats []string) (*Session, error) {
	return e.CreateWithMaterials(topic, project, seats, nil)
}

func (e *Engine) CreateWithMaterials(topic, project string, seats []string, materialIDs []string) (*Session, error) {
	return e.CreateScopedWithMaterials(topic, ProjectScope{Directory: project}, seats, materialIDs)
}

func (e *Engine) CreateScopedWithMaterials(topic string, scope ProjectScope, seats []string, materialIDs []string) (*Session, error) {
	if len(seats) == 0 {
		seats = []string{"codex", "cursor"}
	}
	seen := map[string]bool{}
	for _, seat := range seats {
		if (seat != "codex" && seat != "cursor") || seen[seat] {
			return nil, errors.New("seats must be distinct codex/cursor entries")
		}
		seen[seat] = true
	}
	return e.create(topic, scope, seats, nil, "work", nil, nil, materialIDs)
}

// CreateConfigured gives every chair a stable identity, independently of its
// provider or model. Private helpers inherit their parent's selected model.
func (e *Engine) CreateConfigured(topic, project string, members []Member, preset string, agenda ...AgendaInput) (*Session, error) {
	return e.CreateWithContinuous(topic, project, members, preset, nil, agenda...)
}

func (e *Engine) CreateWithContinuous(topic, project string, members []Member, preset string, continuous *ContinuousConfig, agenda ...AgendaInput) (*Session, error) {
	return e.CreateConfiguredWithMaterials(topic, project, members, preset, continuous, nil, agenda...)
}

func (e *Engine) CreateConfiguredWithMaterials(topic, project string, members []Member, preset string, continuous *ContinuousConfig, materialIDs []string, agenda ...AgendaInput) (*Session, error) {
	return e.CreateScopedConfiguredWithMaterials(topic, ProjectScope{Directory: project}, members, preset, continuous, materialIDs, agenda...)
}

func (e *Engine) CreateScopedConfiguredWithMaterials(topic string, scope ProjectScope, members []Member, preset string, continuous *ContinuousConfig, materialIDs []string, agenda ...AgendaInput) (*Session, error) {
	if len(members) == 0 {
		return nil, errors.New("请选择至少一位参会成员")
	}
	configured := append([]Member(nil), members...)
	seats := make([]string, len(configured))
	for i := range configured {
		m := &configured[i]
		if strings.TrimSpace(m.Model) == "" {
			return nil, errors.New("请选择有效的 Magpie 模型")
		}
		m.ID = fmt.Sprintf("member-%d", i+1)
		m.Version, m.ModelEpoch, m.PreviousModel, m.SwitchedAfterRound = 0, 0, "", 0
		if m.Effort == "" {
			m.Effort = "auto"
		}
		seats[i] = m.ID
	}
	return e.create(topic, scope, seats, configured, preset, agenda, continuous, materialIDs)
}
func (e *Engine) create(topic string, scope ProjectScope, seats []string, members []Member, preset string, agenda []AgendaInput, continuous *ContinuousConfig, materialIDs []string) (*Session, error) {
	if err := ValidateTopic(topic); err != nil {
		return nil, err
	}
	if scope.Global && (scope.ID != "" || scope.Directory != "") {
		return nil, errors.New("全局圆桌不能关联项目目录")
	}
	s := &Session{Board: MeetingBoard{State: boardEmpty}, ID: newID(), Topic: topic, ProjectID: scope.ID, Members: members, Seats: append([]string{}, seats...), Status: "ready", CreatedAt: now(), Rounds: []Round{}, Events: []Event{}, UserChanges: []UserChange{}, Operations: []Operation{}, Materials: []Material{}}
	if !scope.Global {
		validated, err := workspace.Validate(scope.Directory)
		if err != nil {
			return nil, err
		}
		s.Project = validated
	}
	if continuous != nil {
		cfg, err := continuousConfig(*continuous, topic)
		if err != nil {
			return nil, err
		}
		s.Continuous = &ContinuousState{Config: cfg, Status: "configured"}
	}
	if err := InitAgenda(s, preset, agenda); err != nil {
		return nil, err
	}
	addEvent(s, "created", "", "Created without sending a model request.")
	err := e.locked(func() error {
		if err := e.checkConversationGeneration(scope.ID, scope.ConversationGeneration); err != nil {
			return err
		}
		if err := e.CheckAI(scope); err != nil {
			return err
		}
		if _, err := e.bindMaterials(s, materialIDs); err != nil {
			return err
		}
		if !scope.Global {
			return e.WithProjectDirectory(s, func(*os.Root) error { return e.save(s) })
		}
		return e.save(s)
	})
	return clone(s), err
}

// Stored reads the saved record without recovering workers or consulting a project directory.
func (e *Engine) Stored(id string) (*Session, error) {
	var s *Session
	err := e.locked(func() error {
		var err error
		s, err = e.load(id)
		return err
	})
	return s, err
}

func (e *Engine) Get(id string) (*Session, error) {
	var result *Session
	err := e.locked(func() error {
		s, err := e.load(id)
		if err != nil {
			return err
		}
		if err = e.recover(s); err != nil {
			return err
		}
		// load decoded a fresh session for this reader.
		result = s
		return nil
	})
	return result, err
}
func (e *Engine) List() ([]Summary, error) {
	result, _, err := e.ListWithRecovery()
	return result, err
}

// ListWithRecovery returns healthy summaries and the locations of unusable files.
func (e *Engine) ListWithRecovery() ([]Summary, []sessionstore.Unreadable, error) {
	result := []Summary{}
	unreadable := []sessionstore.Unreadable{}
	err := e.visitSessions(func(s *Session, issue *sessionstore.Unreadable) {
		if issue != nil {
			unreadable = append(unreadable, *issue)
			return
		}
		researchCitations := slices.ContainsFunc(s.Materials, func(material Material) bool {
			return strings.HasPrefix(material.Excerpt, PaperExcerptMarker) || strings.HasPrefix(material.Excerpt, ProjectExcerptMarker)
		})
		result = append(result, Summary{ID: s.ID, Topic: s.Topic, Title: s.Title, LabThread: s.LabThread, ProjectID: s.ProjectID, Project: s.Project, Preset: s.Preset, Members: s.Members, SeatOverrides: s.SeatOverrides, Seats: append([]string{}, s.Seats...), Status: s.Status, CreatedAt: s.CreatedAt, UpdatedAt: s.UpdatedAt, RoundCount: len(s.Rounds), HasResearchCitations: researchCitations})
	})
	if err != nil {
		return nil, nil, err
	}
	sort.Slice(result, func(i, j int) bool { return result[i].CreatedAt > result[j].CreatedAt })
	return result, unreadable, nil
}

func (e *Engine) visitSessions(visit func(*Session, *sessionstore.Unreadable)) error {
	return e.locked(func() error {
		ids, err := sessionstore.IDs(e.dir)
		if err != nil {
			return err
		}
		for _, id := range ids {
			s, err := e.load(id)
			if err != nil {
				if errors.Is(err, ErrConversationResetPending) {
					continue
				}
				var issue *sessionstore.Unreadable
				if !errors.As(err, &issue) {
					return err
				}
				if visit != nil {
					visit(nil, issue)
				}
				continue
			}
			if err = e.recover(s); err != nil {
				return err
			}
			if visit != nil {
				visit(s, nil)
			}
		}
		return nil
	})
}
func (e *Engine) snapshotSettings(session *Session) (Settings, error) {
	if err := e.CheckAI(ProjectScope{ID: session.ProjectID, Global: session.isGlobal()}); err != nil {
		return Settings{}, err
	}
	// Copy maps so configuration updates cannot mutate an active round.
	configured := e.settings()
	encoded, err := json.Marshal(configured)
	if err != nil {
		return Settings{}, err
	}
	var s Settings
	if err = json.Unmarshal(encoded, &s); err != nil {
		return s, err
	}
	// Preserve the archive field without carrying legacy write permission
	// into new meeting work or into a resumed continuous batch.
	s.AllowEdits = false
	s.PromptOverrides = configured.PromptOverrides
	if len(session.Members) > 0 {
		s.Models = map[string]string{}
		s.ChildModels = map[string]string{}
		s.Efforts = map[string]string{}
		s.CLIPaths = nil
		s.CodexTransport = "magpie"
	}
	s.ModelEpochs, s.CatalogModelIDs = nil, nil
	for _, seat := range session.Seats {
		m := session.memberForSeat(seat)
		if m == nil {
			continue
		}
		if s.Models == nil {
			s.Models = map[string]string{}
		}
		if s.ChildModels == nil {
			s.ChildModels = map[string]string{}
		}
		if s.Efforts == nil {
			s.Efforts = map[string]string{}
		}
		s.Models[seat], s.ChildModels[seat], s.Efforts[seat] = m.Model, m.Model, m.Effort
		// The gateway only needs the exact-ID marker on legacy seat names.
		if seat == "codex" || seat == "cursor" {
			if s.CatalogModelIDs == nil {
				s.CatalogModelIDs = map[string]bool{}
			}
			s.CatalogModelIDs[seat] = true
		}
		if m.ModelEpoch > 0 {
			if s.ModelEpochs == nil {
				s.ModelEpochs = map[string]int{}
			}
			s.ModelEpochs[seat] = m.ModelEpoch
		}
	}
	return s, nil
}
func (e *Engine) validatedSettings(session *Session, seats []string) (Settings, error) {
	s, err := e.snapshotSettings(session)
	if err != nil {
		return s, err
	}
	if s.Timeout <= 0 || s.MaxSteps <= 0 || s.MaxChildren < 0 {
		return s, errors.New("invalid timeout, step limit or child limit")
	}
	if s.ChildModels == nil {
		s.ChildModels = map[string]string{}
	}
	for _, seat := range seats {
		if strings.TrimSpace(s.Models[seat]) == "" {
			return s, fmt.Errorf("missing model for %s", seat)
		}
		if s.ChildModels[seat] == "" {
			s.ChildModels[seat] = s.Models[seat]
		}
	}
	return s, nil
}

// Seat IDs remain unambiguous even when several seats share a model or label.
func (s *Session) resolveTarget(target string) (string, error) {
	for _, id := range s.Seats {
		if target == id {
			return id, nil
		}
	}
	match := ""
	for _, seat := range s.Seats {
		m := s.memberForSeat(seat)
		if m == nil {
			continue
		}
		if strings.EqualFold(target, m.Label) || target == m.Model {
			if match != "" {
				return "", errors.New("该称呼对应多个席位，请选择具体席位")
			}
			match = m.ID
		}
	}
	if match == "" {
		return "", errors.New("请选择本场会议的成员")
	}
	return match, nil
}

func (e *Engine) UserWrite(id, path, text, version string) (workspace.Change, error) {
	var result workspace.Change
	path, err := relative(path)
	if err != nil {
		return result, err
	}
	err = e.locked(func() error {
		s, err := e.load(id)
		if err != nil {
			return err
		}
		if err = e.recover(s); err != nil {
			return err
		}
		if err = s.requireOpen(); err != nil {
			return err
		}
		op := Operation{ID: newID(), Seat: "user", Round: len(s.Rounds), Path: path, ExpectedVersion: version, Text: text, Status: "pending"}
		s.Operations = append(s.Operations, op)
		oi := len(s.Operations) - 1
		addEvent(s, "user_write_intent", "user", path).OperationID = op.ID
		if err = e.save(s); err != nil {
			return err
		}
		err = e.WithProjectDirectory(s, func(project *os.Root) error {
			var err error
			result, err = workspace.WriteAt(project, path, text, version)
			return err
		})
		if err != nil {
			s.Operations[oi].Status, s.Operations[oi].Error = "error", err.Error()
			addEvent(s, "user_write_failed", "user", err.Error()).OperationID = op.ID
		} else {
			s.Operations[oi].Status, s.Operations[oi].Change = "applied", &result
			s.UserChanges = append(s.UserChanges, UserChange{At: now(), Change: result})
			addEvent(s, "user_write", "user", path).OperationID = op.ID
		}
		if saveErr := e.save(s); saveErr != nil {
			return saveErr
		}
		return err
	})
	return result, err
}
func (e *Engine) Markdown(id string) (string, error) {
	s, err := e.Stored(id)
	if err != nil {
		return "", err
	}
	return renderTranscript(s), nil
}
