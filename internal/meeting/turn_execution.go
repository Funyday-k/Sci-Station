package meeting

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"scistation.local/desktop/internal/deliberation"
	"scistation.local/desktop/internal/usage"
	"scistation.local/desktop/internal/workspace"
)

func (e *Engine) invoke(ctx context.Context, seat, model, prompt string, settings Settings, target usageTarget) (string, error) {
	stepCtx, cancel := context.WithTimeout(ctx, time.Duration(settings.Timeout)*time.Second)
	defer cancel()
	stepCtx = context.WithValue(stepCtx, effortKey{}, settings.Efforts[seat])
	if epoch := settings.ModelEpochs[seat]; epoch > 0 {
		if key, ok := stepCtx.Value(sessionKey{}).(string); ok && key != "" {
			stepCtx = context.WithValue(stepCtx, sessionKey{}, fmt.Sprintf("%s-model-%d", key, epoch))
		}
	}
	call := ModelCall{ID: newID(), Seat: seat, Purpose: target.purpose, ReportAttempt: target.reportAttempt, Status: "pending"}
	capture := &modelUsageCapture{prepare: func() error { return e.saveModelCall(stepCtx, target, call) }}
	stepCtx = context.WithValue(stepCtx, modelUsageKey{}, capture)
	output, err := e.call(stepCtx, seat, model, prompt, settings.CLIPaths[seat])
	if result := capture.evidence; result != nil {
		call.Status = measuredCallStatus(*result)
		call.Attempts = usage.MergeAttempts(nil, usage.NormalizeInvocation(*result))
		if result.InvocationID == "" || (len(result.Attempts) > 0 && len(call.Attempts) == 0) {
			call.Status = "unknown"
		}
		// Save after the transport settles even when the call was cancelled.
		// Retry just the local write with the same call and attempt IDs.
		deadline, _ := stepCtx.Deadline()
		saveCtx, cancelSave := context.WithDeadline(context.WithoutCancel(stepCtx), deadline)
		defer cancelSave()
		if saveErr := e.saveModelCall(saveCtx, target, call); saveErr != nil {
			if retryErr := e.saveModelCall(saveCtx, target, call); retryErr != nil {
				e.usageRetries.retain(target, call)
				return "", errors.Join(retryErr, stepCtx.Err())
			}
		}
	}
	if stepCtx.Err() != nil {
		return "", stepCtx.Err()
	}
	return output, err
}

const singleSeatSubagentInstructions = `SINGLE_SEAT_ROUNDTABLE: You are the only public seat in this roundtable. When steps and tool budget allow, call {"action":"delegate","task":"..."} before your final public {"action":"say",...} so a private sub-agent can independently check assumptions, counter-arguments, or alternatives. Incorporate or rebut any findings. If the child fails or the budget is exhausted, finish from the available evidence.`

func actionPrompt(base string, stepsRemaining int, history []map[string]any) string {
	return base + fmt.Sprintf("\nSTEPS REMAINING: %d\nACTION HISTORY:\n", stepsRemaining) + marshal(history)
}

func compactPrivateReviewPrompt(ctx context.Context, budget *runningToolBudget, base string, stepsRemaining int, history []map[string]any, privateReviewHistory map[int]bool) string {
	ordinary := make([]map[string]any, 0, len(history))
	var review map[string]any
	reviewPosition := 0
	for i, entry := range history {
		if !privateReviewHistory[i] {
			ordinary = append(ordinary, entry)
		} else if entry["action"] != nil && (review == nil || review["result"] == nil || entry["result"] != nil) {
			review, reviewPosition = entry, len(ordinary)
		}
	}
	withoutReview := actionPrompt(base, stepsRemaining, ordinary)
	if review == nil || budget.checkContext(ctx, withoutReview) != nil {
		return withoutReview
	}

	feedback := map[string]any{"action": action{Action: "delegate"}, "ok": review["ok"]}
	for _, key := range []string{"result", "error", "result_omitted"} {
		if value, ok := review[key]; ok {
			feedback[key] = value
		}
	}
	ordinary = slices.Insert(ordinary, reviewPosition, feedback)
	prompt := actionPrompt(base, stepsRemaining, ordinary)
	if budget.checkContext(ctx, prompt) == nil {
		return prompt
	}
	result := feedback["result"]
	delete(feedback, "error")
	if result != nil {
		preview := map[string]any{"truncated": true, "preview": ""}
		feedback["result"] = preview
		space := budget.settings.ContextChars - contextSize(ctx, actionPrompt(base, stepsRemaining, ordinary))
		encoded := []rune(marshal(result))
		// Escaping a JSON preview can take more characters than its raw prefix.
		for size := min(space, len(encoded)-1); size > 0; size /= 2 {
			preview["preview"] = string(encoded[:size])
			prompt = actionPrompt(base, stepsRemaining, ordinary)
			if budget.checkContext(ctx, prompt) == nil {
				return prompt
			}
		}
	}
	delete(feedback, "result")
	feedback["result_omitted"], feedback["reason"] = true, "context budget"
	if prompt = actionPrompt(base, stepsRemaining, ordinary); budget.checkContext(ctx, prompt) == nil {
		return prompt
	}
	return withoutReview
}

func (e *Engine) parent(ctx context.Context, id string, index int, importedGuidance string, requireSubagent bool) (resultErr error) {
	var snapshot *Session
	err := e.mutate(id, index, func(s *Session, t *Turn) error {
		t.Status, t.StartedAt = "running", now()
		addEvent(s, "seat_started", t.Seat, t.Model)
		snapshot = clone(s)
		return nil
	})
	if err != nil {
		return err
	}
	r := snapshot.Rounds[len(snapshot.Rounds)-1]
	turn := r.Turns[index]
	settings := r.Settings
	budget := &runningToolBudget{settings: settings.ToolBudget}
	defer func() {
		if resultErr != nil {
			e.mutate(id, index, func(s *Session, t *Turn) error {
				t.Status, t.Error, t.FinishedAt = "error", resultErr.Error(), now()
				addEvent(s, "seat_error", t.Seat, resultErr.Error())
				return nil
			})
		}
	}()
	plan, err := deliberation.Resolve(r.Preset, r.Phase)
	if err != nil {
		return err
	}
	contextData, err := e.context(snapshot, index, importedGuidance)
	if err != nil {
		return err
	}
	mustDelegate := requireSubagent && snapshot.LabThread == nil && len(snapshot.Seats) == 1 &&
		settings.MaxChildren >= 1 && settings.MaxSteps >= 2 && budget.canCall()
	if mustDelegate {
		contextData["require_child_delegation"] = true
	}
	requestSession := id + "-" + turn.Seat
	if retry := latestLabRetry(snapshot.Rounds); retry > 0 {
		requestSession += fmt.Sprintf("-retry-%d", retry)
	}
	if epoch := pluginGuidanceEpoch(snapshot.Rounds); epoch > 0 {
		requestSession += fmt.Sprintf("-guidance-%d", epoch)
	}
	if c := snapshot.Continuous; c.active() {
		// A fresh gateway session at each checkpoint prevents a provider from
		// carrying the discarded conversation back into the model request.
		through := 0
		if c.Checkpoint != nil {
			through = c.Checkpoint.ThroughRound
		}
		requestSession = fmt.Sprintf("%s-continuous-%d-%d", requestSession, c.StartRound, through)
	}
	ctx = context.WithValue(ctx, sessionKey{}, requestSession)
	instructions := protocol(false) + "\n" + positionInstructions + "\n" + plan.Instructions() + "\n" + agendaInstructions + "\n" + agendaUpdateInstructions + "\n" + boardInstructions + "\n" + publicBoardContextInstructions
	if snapshot.RoundtablePlan != nil {
		instructions += "\nThe host approved roundtable_plan. Follow its method and the task in roles at your position in members. Address the latest host question directly. During synthesis, answer the original question first, cite the decisive public statements and materials, then explain unresolved disagreements, limits and missing evidence. Explicitly say when the answer is undetermined. Never present a proposed calculation as executed."
	}
	if e.researchReads != nil && snapshot.ProjectID != "" {
		connections := e.researchReads.ResearchConnections(ProjectScope{ID: snapshot.ProjectID, Directory: snapshot.Project})
		if len(connections) > 0 {
			contextData["research_connections"] = connections
			instructions += "\n" + researchProtocol
		}
	}
	if contextData["model_handoff"] != nil {
		instructions += "\nMODEL_HANDOFF: You are taking over the same seat from a previous model. Continue the topic using the public record and its stable point IDs. Evaluate earlier statements independently, including this seat's prior statements, and identify their actual model when attributing them."
	}
	if plan.Synthesis() {
		instructions += "\n" + synthesisFollowupInstructions
	}
	if len(r.PluginGuidance) > 0 {
		instructions += "\n" + roundPluginRules
	}
	ctx = deliberation.WithInstructions(ctx, instructions)
	visibleStatements := contextData["prior_statements"].([]publicStatement)
	recent := visibleStatements
	if snapshot.Continuous.active() {
		ctx = deliberation.WithInstructions(ctx, instructions+"\nCONTINUOUS_RUN: The host enabled continued rounds toward continuous_goal. Use this preset and current permissions. Make concrete progress toward the acceptance criteria. State what is still missing, what you checked, and what another seat can verify. The reviewer determines whether to advance; decisions needing a human remain open. rolling_summary replaces older public statements; use read_statement with the cited round and seat to consult original evidence and its point IDs. archived_points, when present, lists recent discussion points and the last explicit stance per seat as of the checkpoint. Use their stable IDs for positions, and consult newer statements for changes. Past human instructions listed in earlier_host_instructions with text_omitted can also be retrieved by round and seat host. Read relevant omitted host instructions before taking action.")
		if cp := snapshot.Continuous.Checkpoint; cp != nil {
			i := 0
			for i < len(recent) && recent[i].Round <= cp.ThroughRound {
				i++
			}
			recent = recent[i:]
		}
	}
	ctx = withPromptOverride(ctx, r.PromptOverride)
	baseInstructions := deliberation.InstructionsFrom(ctx)
	if mustDelegate {
		ctx = deliberation.WithInstructions(ctx, baseInstructions+"\n"+singleSeatSubagentInstructions)
	}
	if r.LabRun != nil {
		if err := e.recordLabPromptDigest(id, index, ctx); err != nil {
			return err
		}
	}
	inlineStatements := compactStatements(recent)
	contextData["prior_statements"] = inlineStatements
	visiblePoints := priorPointIDs(visibleStatements)
	if snapshot.Continuous.active() && snapshot.Continuous.Checkpoint != nil {
		for _, old := range snapshot.Rounds {
			if old.Number > snapshot.Continuous.Checkpoint.ThroughRound {
				break
			}
			if !old.Auto && old.Note != "" {
				visibleStatements = append(visibleStatements, publicStatement{Round: old.Number, Seat: "host", Text: old.Note})
			}
		}
	}
	statements := newStatementReader(visibleStatements, inlineStatements)
	history := []map[string]any{}
	protocolFailures := 0
	subagentNudged := false
	var privateReviewHistory map[int]bool
	blindRound := 0
	if plan.Independent() {
		blindRound = r.Number
	}
	for step := 0; step < settings.MaxSteps; step++ {
		callCtx := ctx
		if step == 0 && !r.Auto {
			callCtx = e.withVisualMaterials(ctx, snapshot.materialReferences(r.MaterialIDs))
		}
		var finishPreview func()
		requestSnapshot, err := e.checkedSnapshot(ctx, id, func(fresh *Session) {
			callCtx, finishPreview = e.presence.stream(callCtx, fresh, turn.Seat, r.Number)
		})
		if err != nil {
			return err
		}
		// Refresh the editable meeting display for each request while retaining
		// the round's original speaking order, permissions and evidence.
		includeBoardPrompt(contextData, requestSnapshot, blindRound)
		includeLiveAgenda(contextData, requestSnapshot, r.AgendaItemID)
		base := "CONTEXT:\n" + marshal(contextData)
		stepsRemaining := settings.MaxSteps - step
		prompt := actionPrompt(base, stepsRemaining, history)
		contextErr := budget.checkContext(callCtx, prompt)
		if contextErr != nil && mustDelegate {
			// A private review is optional when its guidance would exhaust the context budget.
			mustDelegate = false
			delete(contextData, "require_child_delegation")
			ctx = deliberation.WithInstructions(ctx, baseInstructions)
			callCtx = deliberation.WithInstructions(callCtx, baseInstructions)
			base = "CONTEXT:\n" + marshal(contextData)
			prompt = actionPrompt(base, stepsRemaining, history)
			contextErr = budget.checkContext(callCtx, prompt)
		}
		if contextErr != nil && len(privateReviewHistory) > 0 {
			prompt = compactPrivateReviewPrompt(callCtx, budget, base, stepsRemaining, history, privateReviewHistory)
			contextErr = budget.checkContext(callCtx, prompt)
		}
		if contextErr != nil {
			finishPreview()
			return contextErr
		}
		if mustDelegate && privateReviewHistory == nil {
			privateReviewHistory = make(map[int]bool)
		}
		raw, err := e.invoke(callCtx, turn.Seat, turn.Model, prompt, settings, usageTarget{
			sessionID: id, purpose: callTurn, round: r.Number, turn: index,
		})
		finishPreview()
		if err != nil {
			return err
		}
		if err = e.check(ctx, id); err != nil {
			return err
		}
		a, err := decodeAction(raw)
		var points []DiscussionPoint
		var positions []Position
		if err == nil && a.Action == "say" {
			points, positions, err = parsePositions(a, visiblePoints, r.Number, index)
		}
		if err != nil {
			if saveErr := e.protocolFailure(id, index, step, "", raw, err); saveErr != nil {
				return saveErr
			}
			protocolFailures++
			if protocolFailures > 2 {
				return fmt.Errorf("动作协议累计三次无效，已用完两次纠正机会：%w", err)
			}
			history = append(history, map[string]any{"ok": false, "protocol_error": err.Error(), "correction": protocolCorrection(false)})
			continue
		}
		if a.Action == "say" {
			if a.Text == nil || strings.TrimSpace(*a.Text) == "" {
				return errors.New("say 动作需要非空 text。")
			}
			currentRound := &requestSnapshot.Rounds[len(requestSnapshot.Rounds)-1]
			if mustDelegate && len(currentRound.Turns[index].Children) == 0 && !subagentNudged && stepsRemaining >= 3 && budget.canCall() {
				withCorrection := append(history, map[string]any{
					"ok":    false,
					"error": `单模型圆桌在最终公开发言前必须至少调用一次 {"action":"delegate","task":"..."} 让子代理独立核对或提出异议，再综合结果返回 say。`,
				})
				if budget.checkContext(callCtx, actionPrompt(base, stepsRemaining-1, withCorrection)) == nil {
					privateReviewHistory[len(history)] = true
					history = withCorrection
					subagentNudged = true
					continue
				}
			}
			return e.mutate(id, index, func(s *Session, t *Turn) error {
				if s.CancelRequested || ctx.Err() != nil {
					return context.Canceled
				}
				t.Status, t.Text, t.FinishedAt = "done", *a.Text, now()
				t.Points, t.Positions = points, positions
				t.ProposedAgendaUpdates = parseAgendaUpdates(requestSnapshot, a.AgendaUpdates)
				t.ProposedBoardUpdates = parseBoardUpdates(requestSnapshot, a.BoardUpdates, *a.Text)
				if plan.Synthesis() {
					s.Rounds[len(s.Rounds)-1].ProposedFollowups = eligibleFollowups(s, a.Followups)
				}
				addEvent(s, "seat_done", t.Seat, "Public statement recorded.")
				return nil
			})
		}
		var result any
		if a.Action == "read" || a.Action == "read_statement" || a.Action == "delegate" || a.Action == "research_read" {
			err = budget.reserve()
		}
		if err == nil && (a.Action == "read" || a.Action == "read_statement") {
			err = e.authorizeModelRead(ctx, id, turn.Seat, "", index, a, budget)
		}
		if err == nil {
			switch a.Action {
			case "research_read":
				result, err = e.researchRead(ctx, snapshot, index, a.ResearchRead)
			case "read":
				var path string
				path, err = relative(a.Path)
				if err == nil {
					var f workspace.File
					f, err = e.readProjectFile(snapshot, path)
					if err == nil {
						result = f
						err = e.mutate(id, index, func(s *Session, t *Turn) error {
							if previous, found := t.Reads[path]; found && previous.Version == f.Version {
								result = alreadyReadFile(f)
							}
							t.Reads[path] = f
							addEvent(s, "read", t.Seat, path).FileVersion = f.Version
							return nil
						})
					}
				}
			case "read_statement":
				result, err = statements.read(a)
				if err == nil {
					err = e.mutate(id, index, func(s *Session, t *Turn) error {
						addEvent(s, "read_statement", t.Seat, fmt.Sprintf("R%d · %s", a.Round, a.Seat))
						return nil
					})
				}
			case "write":
				a.Text = nil
				err = errors.New(modelFileEditUnavailable)
			case "delegate":
				result, err = e.delegate(ctx, snapshot, index, a.Task, contextData, visibleStatements, settings, r.PromptOverride, budget)
			default:
				err = errors.New("unknown action: " + a.Action)
			}
		}
		if errors.Is(err, context.Canceled) || errors.Is(err, errSaveModelUsage) {
			return err
		}
		feedback := map[string]any{"action": a, "ok": err == nil}
		if err != nil {
			feedback["error"] = err.Error()
			if saveErr := e.mutate(id, index, func(s *Session, t *Turn) error { addEvent(s, "action_error", t.Seat, err.Error()); return nil }); saveErr != nil {
				return saveErr
			}
		} else {
			if limited := budget.record(result); limited != nil {
				feedback["result"] = limited
			} else {
				feedback["result_omitted"] = true
			}
		}
		if privateReviewHistory != nil && a.Action == "delegate" {
			privateReviewHistory[len(history)] = true
		}
		history = append(history, feedback)
	}
	return errors.New("已达到步骤上限，尚未获得最终公开发言。")
}

func (e *Engine) delegate(ctx context.Context, room *Session, index int, task string, contextData map[string]any, visibleStatements []publicStatement, settings Settings, override *PromptOverride, budget *runningToolBudget) (map[string]any, error) {
	id := room.ID
	if strings.TrimSpace(task) == "" {
		return nil, errors.New("delegate requires a task")
	}
	childID := newID()
	var seat string
	var selected map[string]workspace.File
	err := e.mutate(id, index, func(s *Session, t *Turn) error {
		if s.CancelRequested || ctx.Err() != nil {
			return context.Canceled
		}
		if len(t.Children) >= settings.MaxChildren {
			return errors.New("this seat's child limit has been reached")
		}
		seat = t.Seat
		selected = map[string]workspace.File{}
		for p, f := range t.Reads {
			selected[p] = f
		}
		t.Children = append(t.Children, Child{ID: childID, Task: task, Model: settings.ChildModels[seat], Effort: settings.Efforts[seat], Status: "running", StartedAt: now()})
		addEvent(s, "child_started", seat, task).ChildID = childID
		return nil
	})
	if err != nil {
		return nil, err
	}
	text, err := e.child(ctx, room, index, childID, seat, task, contextData, selected, visibleStatements, settings, override, budget)
	saveErr := e.mutate(id, index, func(s *Session, t *Turn) error {
		for i := range t.Children {
			c := &t.Children[i]
			if c.ID == childID {
				c.FinishedAt = now()
				if err != nil {
					c.Status, c.Error = "error", err.Error()
					addEvent(s, "child_error", seat, err.Error()).ChildID = childID
				} else {
					c.Status, c.Text = "done", text
					addEvent(s, "child_done", seat, "Private result returned to parent.").ChildID = childID
				}
				break
			}
		}
		return nil
	})
	if saveErr != nil {
		return nil, errors.Join(err, saveErr)
	}
	if err != nil {
		return nil, err
	}
	return map[string]any{"child_id": childID, "text": text}, nil
}
func (e *Engine) child(ctx context.Context, room *Session, index int, childID, seat, task string, contextData map[string]any, selected map[string]workspace.File, visibleStatements []publicStatement, settings Settings, override *PromptOverride, budget *runningToolBudget) (string, error) {
	id := room.ID
	// Replace, rather than append to, the parent's stage program. A private
	// helper is never promoted into an extra public participant or chair.
	ctx = context.WithValue(ctx, sessionKey{}, id+"-"+seat+"-"+childID)
	ctx = deliberation.WithInstructions(ctx, protocol(true))
	ctx = withPromptOverride(ctx, override)
	childData := make(map[string]any, len(contextData))
	for key, value := range contextData {
		childData[key] = value
	}
	delete(childData, "plugin_guidance")
	delete(childData, "research_connections")
	delete(childData, "require_child_delegation")
	childData["max_children"] = 0
	evidence := newProjectEvidence()
	paths := make([]string, 0, len(selected))
	for path := range selected {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	selectedFiles := make(map[string]promptFile, len(selected))
	seenFiles := make(map[string]string, len(selected))
	for _, path := range paths {
		f := evidence.file(selected[path])
		selectedFiles[path] = f
		if !f.TextOmitted {
			seenFiles[path] = f.Version
		}
	}
	statements := newStatementReader(visibleStatements, contextData["prior_statements"].([]publicStatement))
	base := "PRIVATE TASK:\n" + marshal(map[string]any{"task": task, "roundtable": childData, "selected_files": selectedFiles})
	history := []map[string]any{}
	protocolFailures := 0
	nameRecorded := false
	for step := 0; step < settings.MaxSteps; step++ {
		if err := e.check(ctx, id); err != nil {
			return "", err
		}
		prompt := actionPrompt(base, settings.MaxSteps-step, history)
		if err := budget.checkContext(ctx, prompt); err != nil {
			return "", err
		}
		raw, err := e.invoke(ctx, seat, settings.ChildModels[seat], prompt, settings, usageTarget{
			sessionID: id, purpose: callChild, round: room.Rounds[len(room.Rounds)-1].Number, turn: index, childID: childID,
		})
		if err != nil {
			return "", err
		}
		if err = e.check(ctx, id); err != nil {
			return "", err
		}
		a, err := decodeAction(raw)
		if err == nil && a.Action != "read" && a.Action != "read_statement" && a.Action != "say" {
			err = errors.New("子任务仅允许 read、read_statement 和 say，禁止写入或继续委派。")
		}
		if err != nil {
			if saveErr := e.protocolFailure(id, index, step, childID, raw, err); saveErr != nil {
				return "", saveErr
			}
			protocolFailures++
			if protocolFailures > 2 {
				return "", fmt.Errorf("子任务动作协议累计三次无效，已用完两次纠正机会：%w", err)
			}
			history = append(history, map[string]any{"ok": false, "protocol_error": err.Error(), "correction": protocolCorrection(true)})
			continue
		}
		// A child may relay its own CLI's name. A parent request carries only the task.
		if name := a.reportedChildName(); !nameRecorded && name != "" {
			if err := e.mutate(id, index, func(_ *Session, t *Turn) error {
				for i := range t.Children {
					if t.Children[i].ID == childID {
						t.Children[i].Name = name
						break
					}
				}
				return nil
			}); err != nil {
				return "", err
			}
			nameRecorded = true
		}
		if a.Action == "say" {
			if a.Text == nil || strings.TrimSpace(*a.Text) == "" {
				return "", errors.New("子任务 say 动作需要非空 text。")
			}
			return *a.Text, nil
		}
		var result any
		eventType, detail := "child_read", ""
		var fileVersion string
		err = budget.reserve()
		if err == nil {
			err = e.authorizeModelRead(ctx, id, seat, childID, index, a, budget)
		}
		if errors.Is(err, context.Canceled) {
			return "", err
		}
		if err == nil && a.Action == "read_statement" {
			eventType, detail = "child_read_statement", fmt.Sprintf("R%d · %s", a.Round, a.Seat)
			result, err = statements.read(a)
		} else if err == nil {
			detail, err = relative(a.Path)
			if err == nil {
				var f workspace.File
				f, err = e.readProjectFile(room, detail)
				if err == nil {
					result = f
					fileVersion = f.Version
					if seenFiles[detail] == f.Version {
						result = alreadyReadFile(f)
					}
					seenFiles[detail] = f.Version
				}
			}
		}
		feedback := map[string]any{"action": a, "ok": err == nil}
		if err != nil {
			feedback["error"] = err.Error()
			eventType, detail = eventType+"_error", err.Error()
		} else {
			if limited := budget.record(result); limited != nil {
				feedback["result"] = limited
			} else {
				feedback["result_omitted"] = true
			}
		}
		history = append(history, feedback)
		if err = e.mutate(id, index, func(s *Session, _ *Turn) error {
			event := addEvent(s, eventType, seat, detail)
			event.ChildID, event.FileVersion = childID, fileVersion
			return nil
		}); err != nil {
			return "", err
		}
	}
	return "", errors.New("子任务已达到步骤上限。")
}
