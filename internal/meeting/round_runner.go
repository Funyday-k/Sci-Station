package meeting

import (
	"context"
	"errors"
	"fmt"
	"os"
	"time"

	"scistation.local/desktop/internal/deliberation"
	"scistation.local/desktop/internal/workspace"
)

func (e *Engine) Start(id, note, target string, expectedRound int) (*Session, error) {
	return e.StartWithDiscussion(id, note, target, expectedRound, "work", "work")
}

func (e *Engine) StartWithDiscussion(id, note, target string, expectedRound int, preset, phase string, agendaVersion ...*int) (*Session, error) {
	options := RoundOptions{Preset: preset, Phase: phase}
	if len(agendaVersion) > 0 {
		options.AgendaVersion = agendaVersion[0]
	}
	return e.StartRound(id, note, target, expectedRound, options)
}

type RoundOptions struct {
	control         string
	labRecovery     *LabScope
	Continuous      *ContinuousConfig
	Preset, Phase   string
	ExpectedModel   string
	RequestID       string
	AgendaVersion   *int
	MaterialIDs     []string
	RequireSubagent bool
}

// StartRound snapshots the selected plan and effective permissions.
func (e *Engine) StartRound(id, note, target string, expectedRound int, options RoundOptions) (*Session, error) {
	if options.RequestID != "" && !validRequestID.MatchString(options.RequestID) {
		return nil, errors.New("无效的运行请求标识")
	}
	if err := validateRoundNote(note); err != nil {
		return nil, err
	}
	preset, phase := options.Preset, options.Phase
	namedSeat := target != ""
	var snapshot *Session
	var projectRules ProjectRuleSnapshot
	var lease *os.File
	var ctx context.Context
	var cancel context.CancelFunc
	err := e.locked(func() error {
		s, err := e.load(id)
		if err != nil {
			return err
		}
		if scope := options.labRecovery; scope != nil && !scope.owns(s) {
			return os.ErrNotExist
		}
		if err = e.recover(s); err != nil {
			return err
		}
		if err = s.requireOpen(); err != nil {
			return err
		}
		if s.LabThread != nil && s.LabThread.ArchivedAt != "" {
			return fmt.Errorf("%w: 请先在 AI 实验室取消会话归档", ErrConflict)
		}
		if s.AgendaDraftStatus == "drafting" {
			return fmt.Errorf("%w: 首席正在起草议程", ErrConflict)
		}
		if len(s.Rounds) != expectedRound {
			return fmt.Errorf("%w: session advanced; refresh", ErrConflict)
		}
		if s.Status == "running" {
			return fmt.Errorf("%w: a round is running", ErrConflict)
		}
		// A seat edit does not advance the round count. Check the model in
		// the same transaction that snapshots it, before binding any input.
		if options.ExpectedModel != "" && s.historyMode() == ConversationSingle {
			member := s.memberForSeat(s.Seats[0])
			if member == nil || member.Model != options.ExpectedModel {
				return fmt.Errorf("%w: 对话模型已更改，请刷新并确认后再发送", ErrConflict)
			}
		}
		if options.AgendaVersion != nil && *options.AgendaVersion != s.AgendaVersion {
			return fmt.Errorf("%w: 议程已变化，请刷新后发起本轮", ErrConflict)
		}
		var retryOf int
		if options.labRecovery != nil {
			if !s.CanRetryLabRun() {
				return fmt.Errorf("%w: 此会话当前没有可重试的单席运行", ErrConflict)
			}
			if err = ValidateTopic(s.Topic); err != nil {
				return err
			}
			if expectedRound > 0 {
				prior := &s.Rounds[expectedRound-1]
				retryOf, note, target = prior.Number, prior.Note, prior.Target
				preset, phase = prior.Preset, prior.Phase
				options.MaterialIDs = prior.MaterialIDs
				if err = validateRoundNote(note); err != nil {
					return err
				}
			}
		}
		deliverQuestion := false
		if s.ParentSessionID != "" || options.control != "" {
			phase, err = s.prepareLinkedRound(options.control)
			if err != nil {
				return err
			}
			preset, target, namedSeat = "review", "", false
			options.Phase, options.Continuous = phase, &s.Continuous.Config
			if options.control == "finish" {
				note = finishRoundtableNote
			} else if len(s.PendingQuestions) > 0 {
				q := s.PendingQuestions[0]
				note, target, deliverQuestion = q.Note, q.Target, true
			}
			if len(options.MaterialIDs) == 0 {
				for _, m := range s.Materials {
					options.MaterialIDs = append(options.MaterialIDs, m.ID)
				}
			}
		}
		previousMaterials := len(s.Materials)
		materialIDs, err := e.bindMaterials(s, options.MaterialIDs)
		if err != nil {
			return err
		}
		for i := previousMaterials; i < len(s.Materials); i++ {
			s.Materials[i].AddedRound = expectedRound + 1
		}
		if preset == "" {
			preset = s.Preset
			if item := s.findAgenda(s.ActiveAgendaID); item != nil {
				if item.Kind == "implementation" {
					preset = "work"
				} else if item.Preset != "" {
					preset = item.Preset
				} else if preset == "" || preset == "work" {
					preset = "review"
				}
				if phase == "" && item.Preset == preset {
					phase = item.Phase
				}
			}
		}
		plan, err := deliberation.Resolve(preset, phase)
		if err != nil {
			return err
		}
		prior := s.Continuous
		if err = s.armContinuous(options.Continuous, plan.Preset, note); err != nil {
			return err
		}
		if options.control == "finish" {
			s.Continuous.FinishRequested = true
		}
		if options.Continuous != nil && prior.budgetPaused() && s.canResumeContinuous(prior, s.Continuous.Config, plan.Preset, note) {
			previous := s.Rounds[len(s.Rounds)-1]
			if options.Phase == "" && s.Status == "ready" {
				plan.Phase = nextContinuousPhase(previous)
			}
			if target == "" {
				target = s.Continuous.Target
			}
			if len(materialIDs) == 0 {
				materialIDs = previous.MaterialIDs
			}
		}
		selected := append([]string{}, s.Seats...)
		if plan.Synthesis() && target == "" && len(selected) > 0 {
			target = selected[0]
		}
		if target != "" {
			target, err = s.resolveTarget(target)
			if err != nil {
				return err
			}
			selected = []string{target}
		}
		settings, err := e.validatedSettings(s, selected)
		if err != nil {
			return err
		}
		projectRules, err = e.loadRoundRules(s)
		if err != nil {
			return err
		}
		pluginGuidance, err := e.snapshotPluginGuidance(roundGuidance)
		if err != nil {
			return err
		}
		if s.Continuous.active() && namedSeat {
			s.Continuous.Target = target
		}
		lease, err = e.lease(id)
		if err != nil {
			return err
		}
		if lease == nil {
			return fmt.Errorf("%w: scheduler already active", ErrConflict)
		}
		appendRound(s, plan, note, target, selected, settings, projectRules, pluginGuidance, materialIDs, false)
		if deliverQuestion {
			s.markQuestionDelivered()
		}
		if run := s.Rounds[len(s.Rounds)-1].LabRun; run != nil {
			run.RetryOfRound = retryOf
		}
		ctx, cancel = context.WithCancel(context.Background())
		e.cancelMu.Lock()
		defer e.cancelMu.Unlock()
		if e.shuttingDown {
			cancel()
			release(lease)
			lease = nil
			return fmt.Errorf("%w: engine is shutting down", ErrConflict)
		}
		if err = e.save(s); err != nil {
			cancel()
			release(lease)
			lease = nil
			return err
		}
		e.cancels[id] = cancel
		e.activeRounds[id] = len(s.Rounds)
		if options.RequestID != "" {
			if e.activeRequests == nil {
				e.activeRequests = make(map[string]string)
			}
			e.activeRequests[id] = options.RequestID
		}
		e.workers.Add(1)
		snapshot = clone(s)
		return nil
	})
	if err != nil {
		return nil, err
	}
	go e.run(ctx, id, lease, cancel, projectRules.Guidance, options.RequireSubagent)
	return snapshot, nil
}
func (e *Engine) loadRoundRules(s *Session) (ProjectRuleSnapshot, error) {
	if s.isGlobal() {
		return ProjectRuleSnapshot{}, nil
	}
	if err := e.WithProjectDirectory(s, func(*os.Root) error { return nil }); err != nil {
		return ProjectRuleSnapshot{}, err
	}
	if e.projectRuleSnapshot == nil {
		return ProjectRuleSnapshot{}, nil
	}
	rules, err := e.projectRuleSnapshot(ProjectScope{ID: s.ProjectID, Directory: s.Project})
	if err != nil {
		return rules, fmt.Errorf("无法读取本轮项目规则：%w", err)
	}
	return rules, nil
}

func appendRound(s *Session, plan deliberation.Plan, note, target string, seats []string, settings Settings, rules ProjectRuleSnapshot, plugins []PluginGuidance, materialIDs []string, automatic bool) {
	turns := make([]Turn, 0, len(seats))
	for _, seat := range seats {
		t := Turn{Seat: seat, Model: settings.Models[seat], Effort: settings.Efforts[seat], Status: "pending", Children: []Child{}, Changes: []workspace.Change{}, Reads: map[string]workspace.File{}}
		if m := s.memberForSeat(seat); m != nil {
			t.ModelLabel, t.ModelSource = m.Label, m.Source
		}
		turns = append(turns, t)
	}
	var versions *[]ProjectRuleVersion
	if rules.Versions != nil {
		refs := append([]ProjectRuleVersion{}, rules.Versions...)
		versions = &refs
	}
	s.Rounds = append(s.Rounds, Round{Number: len(s.Rounds) + 1, Auto: automatic, AgendaItemID: s.ActiveAgendaID, Preset: plan.Preset, Phase: plan.Phase, Note: note, Target: target, CreatedAt: now(), Turns: turns, Settings: settings, PromptOverride: settings.PromptOverrides[s.promptSurface()], ProjectRules: versions, PluginGuidance: plugins, MaterialIDs: materialIDs})
	if len(s.Seats) == 1 && (s.ProjectID != "" || s.isGlobal()) {
		s.Rounds[len(s.Rounds)-1].LabRun = &LabRunRecord{Version: 1}
	}
	s.Status, s.CancelRequested = "running", false
	if len(s.Agenda) > 0 {
		s.AgendaVersion++
	}
	addEvent(s, "round_started", "", note)
}

func (e *Engine) Cancel(id string) (*Session, error) {
	return e.cancelRound(id, nil)
}

// CancelSubmission compares the original request while holding the same lock
// that accepts a run. An observed round can also be stopped after reopening
// the conversation, when the client no longer has its transient request ID.
func (e *Engine) CancelSubmission(id string, round int, requestID string) (*Session, error) {
	if round < 1 || (requestID != "" && !validRequestID.MatchString(requestID)) {
		return nil, errors.New("请提供有效的运行轮次和请求标识")
	}
	return e.cancelIf(id, func(s *Session) error {
		e.cancelMu.Lock()
		current := e.activeRequests[id]
		e.cancelMu.Unlock()
		if len(s.Rounds) != round || s.Status != "running" || (requestID != "" && current != requestID) {
			return fmt.Errorf("%w: 原请求未运行或轮次已变化", ErrConflict)
		}
		return nil
	})
}

func (e *Engine) cancelRound(id string, expected *int) (*Session, error) {
	return e.cancelIf(id, func(s *Session) error {
		if expected != nil {
			if err := s.requireLinkedRoundtable(); err != nil {
				return err
			}
			if len(s.Rounds) != *expected || s.Status != "running" || !s.Continuous.active() {
				return fmt.Errorf("%w: 圆桌状态已变化，请刷新后重试", ErrConflict)
			}
		}
		return nil
	})
}

func (e *Engine) cancelIf(id string, check func(*Session) error) (*Session, error) {
	var result *Session
	err := e.locked(func() error {
		s, err := e.load(id)
		if err != nil {
			return err
		}
		if err = e.recover(s); err != nil {
			return err
		}
		if err := check(s); err != nil {
			return err
		}
		if s.Status == "running" && !s.CancelRequested {
			s.CancelRequested = true
			addEvent(s, "cancel_requested", "", "Stopping the current model request.")
			if err = e.save(s); err != nil {
				return err
			}
			e.cancelMu.Lock()
			cancel := e.cancels[id]
			e.cancelMu.Unlock()
			if cancel != nil {
				cancel()
			}
		}
		result = clone(s)
		return nil
	})
	return result, err
}

// Shutdown rejects new starts, cancels this Engine's active CLI calls, and waits
// for their transports and state writes to finish. The transport must wait for
// its process group to exit before returning from a cancelled call. If ctx
// expires, cancellation remains active and cleanup continues in the background.
func (e *Engine) Shutdown(ctx context.Context) error {
	type activeRun struct {
		id     string
		round  int
		cancel context.CancelFunc
	}
	e.cancelMu.Lock()
	e.shuttingDown = true
	active := make([]activeRun, 0, len(e.cancels))
	for id, cancel := range e.cancels {
		active = append(active, activeRun{id: id, round: e.activeRounds[id], cancel: cancel})
	}
	titleCancels := make([]context.CancelFunc, 0, len(e.titleFlights))
	for _, stop := range e.reportCancels {
		titleCancels = append(titleCancels, stop)
	}
	for _, stop := range e.agendaDraftCancels {
		titleCancels = append(titleCancels, stop)
	}
	for _, flight := range e.titleFlights {
		titleCancels = append(titleCancels, flight.cancel)
	}
	e.cancelMu.Unlock()
	// Signal processes immediately, even if a durable file operation currently
	// holds the storage lock. Registration and WaitGroup.Add share cancelMu, so
	// no worker can be registered after shutdown begins.
	for _, run := range active {
		run.cancel()
	}
	for _, cancel := range titleCancels {
		cancel()
	}
	finished := make(chan error, 1)
	go func() {
		var result error
		for _, run := range active {
			err := e.locked(func() error {
				s, err := e.load(run.id)
				if err != nil {
					return err
				}
				// Another Engine may already have begun a later explicit round.
				if s.Status != "running" || len(s.Rounds) != run.round || s.CancelRequested {
					return nil
				}
				s.CancelRequested = true
				addEvent(s, "shutdown_requested", "", "Application shutdown is stopping active model requests.")
				return e.save(s)
			})
			result = errors.Join(result, err)
		}
		e.workers.Wait()
		result = errors.Join(result, e.flushDeferredModelUsage())
		e.cancelMu.Lock()
		result = errors.Join(result, e.backgroundErr)
		e.cancelMu.Unlock()
		finished <- result
	}()
	select {
	case err := <-finished:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}
func (e *Engine) mutate(id string, index int, fn func(*Session, *Turn) error) error {
	return e.locked(func() error {
		s, err := e.load(id)
		if err != nil {
			return err
		}
		if err = fn(s, &s.Rounds[len(s.Rounds)-1].Turns[index]); err != nil {
			return err
		}
		return e.save(s)
	})
}
func (e *Engine) check(ctx context.Context, id string) error {
	_, err := e.checkedSnapshot(ctx, id, nil)
	return err
}

func (e *Engine) checkedSnapshot(ctx context.Context, id string, onRead func(*Session)) (*Session, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var snapshot *Session
	err := e.locked(func() error {
		s, err := e.loadCheckedSession(id)
		if err != nil {
			return err
		}
		if onRead != nil {
			onRead(s)
		}
		snapshot = s
		return nil
	})
	return snapshot, err
}

// The caller holds the storage lock while checking the current session.
func (e *Engine) loadCheckedSession(id string) (*Session, error) {
	s, err := e.load(id)
	if err != nil {
		return nil, err
	}
	e.presence.sync(s)
	if s.CancelRequested {
		return nil, context.Canceled
	}
	return s, nil
}

func (e *Engine) run(ctx context.Context, id string, lease *os.File, cancel context.CancelFunc, importedGuidance string, requireSubagent bool) {
	defer e.workers.Done()
	done := make(chan struct{})
	watcherDone := make(chan struct{})
	go func() {
		defer close(watcherDone)
		ticker := time.NewTicker(100 * time.Millisecond)
		defer ticker.Stop()
		var revision string
		for {
			select {
			case <-done:
				return
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := e.checkRevision(ctx, id, &revision); err != nil {
					cancel()
					return
				}
			}
		}
	}()
	// Publish terminal state and release the scheduling lease in the same
	// storage lock. A client observing "paused" may resume immediately.
	released := false
	releaseRun := func() {
		e.cancelMu.Lock()
		delete(e.cancels, id)
		delete(e.activeRounds, id)
		delete(e.activeRequests, id)
		e.cancelMu.Unlock()
		release(lease)
		released = true
	}
	var stopReason string
	defer func() {
		defer cancel()
		close(done)
		<-watcherDone
		if released {
			return
		}
		finishErr := e.locked(func() error {
			defer releaseRun()
			s, err := e.load(id)
			if err != nil {
				return err
			}
			if s.Status != "running" {
				return nil
			}
			c := s.Continuous
			if !c.active() || c.SettledRound != len(s.Rounds) {
				recordRoundEnd(s, s.CancelRequested || ctx.Err() != nil, "")
			} else {
				s.Status = terminal(&s.Rounds[len(s.Rounds)-1])
			}
			if c.active() {
				if s.CancelRequested || ctx.Err() != nil {
					pauseContinuous(s, "持续推进已暂停。")
				} else {
					if stopReason == "" {
						stopReason = "本轮未完成，请检查记录。"
					}
					pauseContinuousAtBoundary(s, stopReason)
				}
			}
			return e.save(s)
		})
		if !released {
			releaseRun()
		}
		if finishErr != nil {
			e.cancelMu.Lock()
			e.backgroundErr = errors.Join(e.backgroundErr, finishErr)
			e.cancelMu.Unlock()
		}
	}()
	for {
		s, err := e.Get(id)
		if err != nil {
			stopReason = err.Error()
			return
		}
		for i := range s.Rounds[len(s.Rounds)-1].Turns {
			if err = e.check(ctx, id); err != nil {
				return
			}
			err = e.parent(ctx, id, i, importedGuidance, requireSubagent)
			if errors.Is(err, errSaveModelUsage) {
				stopReason = errSaveModelUsage.Error()
				return
			}
			if errors.Is(err, context.Canceled) {
				return
			}
		}
		if !s.Continuous.active() {
			return
		}
		guidance, again, err := e.afterContinuousRound(ctx, id, releaseRun)
		if err != nil {
			stopReason = err.Error()
			return
		}
		if !again {
			return
		}
		importedGuidance = guidance
	}
}
