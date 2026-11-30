package meeting

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"scistation.local/desktop/internal/deliberation"
	"scistation.local/desktop/internal/workspace"
)

type action struct {
	ResearchRead
	BoardUpdates  json.RawMessage `json:"board_updates,omitempty"`
	Points        json.RawMessage `json:"points,omitempty"`
	Positions     json.RawMessage `json:"positions,omitempty"`
	AgendaUpdates json.RawMessage `json:"agenda_updates,omitempty"`
	Followups     json.RawMessage `json:"followups,omitempty"`
	Action        string          `json:"action"`
	Round         int             `json:"round,omitempty"`
	Seat          string          `json:"seat,omitempty"`
	Path          string          `json:"path,omitempty"`
	Text          *string         `json:"text,omitempty"`
	Task          string          `json:"task,omitempty"`
	Name          json.RawMessage `json:"name,omitempty"`
	Nickname      json.RawMessage `json:"nickname,omitempty"`
	DisplayName   json.RawMessage `json:"display_name,omitempty"`
}

func (a action) reportedChildName() string {
	for _, value := range []json.RawMessage{a.Name, a.Nickname, a.DisplayName} {
		var name string
		if json.Unmarshal(value, &name) == nil && strings.TrimSpace(name) != "" {
			return name
		}
	}
	return ""
}

func decodeAction(raw string) (action, error) {
	value := strings.TrimSpace(raw)
	if a, found, err := wholeAction(value, 0); found || err != nil {
		return a, err
	}
	// Only outermost JSON blocks are candidates. Never search recursively in
	// an example object, an array, or a quoted prose string for a write action.
	var selected action
	found := false
	for _, block := range outerJSONBlocks(value) {
		a, candidate, err := wholeAction(block, 0)
		if err != nil {
			return action{}, err
		}
		if !candidate {
			continue
		}
		if found && marshal(a) != marshal(selected) {
			return action{}, errors.New("回复包含多个不同动作，存在歧义；未执行任何动作。请只返回一个动作 JSON。")
		}
		selected, found = a, true
	}
	if !found {
		return action{}, errors.New("回复中没有唯一有效的动作 JSON；未执行任何动作。请只返回一个动作对象。")
	}
	return selected, nil
}

// wholeAction accepts a whole action, JSON-string quoting of a whole action,
// and the existing single-key result/output transport envelopes. Arbitrary
// text/content/example fields are deliberately not recursively interpreted.
func wholeAction(value string, depth int) (action, bool, error) {
	if depth >= 5 {
		return action{}, false, errors.New("动作 JSON 包装层数过多；请直接返回一个动作对象。")
	}
	var quoted string
	if json.Unmarshal([]byte(value), &quoted) == nil {
		return wholeAction(strings.TrimSpace(quoted), depth+1)
	}
	var object map[string]json.RawMessage
	if json.Unmarshal([]byte(value), &object) != nil || object == nil {
		return action{}, false, nil
	}
	if duplicateObjectFields(value) {
		return action{}, true, errors.New("动作 JSON 含重复字段，存在歧义；未执行任何动作。")
	}
	if _, hasAction := object["action"]; !hasAction {
		if len(object) == 1 {
			for _, key := range []string{"result", "output"} {
				if encoded, ok := object[key]; ok && json.Unmarshal(encoded, &quoted) == nil {
					return wholeAction(strings.TrimSpace(quoted), depth+1)
				}
			}
		}
		return action{}, false, nil
	}
	var a action
	if json.Unmarshal([]byte(value), &a) != nil {
		return action{}, true, errors.New("动作字段类型无效；action、path、task、text、seat 须为字符串，round 须为整数。")
	}
	switch a.Action {
	case "research_read":
		for key := range object {
			switch key {
			case "action", "connection", "operation", "resource", "definition", "arguments":
			default:
				return action{}, true, errors.New("科研读取提议包含不支持的字段")
			}
		}
		if a.Connection == "" || a.Operation == "" {
			return action{}, true, errors.New("科研读取提议需要已配置的连接名称和具体操作")
		}
	case "read":
		if strings.TrimSpace(a.Path) == "" {
			return action{}, true, errors.New("read 动作缺少有效 path。")
		}
	case "read_statement":
		if a.Round < 1 || strings.TrimSpace(a.Seat) == "" {
			return action{}, true, errors.New("read_statement 动作需要正整数 round 和有效 seat。")
		}
	case "write":
		if strings.TrimSpace(a.Path) == "" || a.Text == nil {
			return action{}, true, errors.New("write 动作必须同时提供 path 和完整 text；未执行写入。")
		}
	case "delegate":
		if strings.TrimSpace(a.Task) == "" {
			return action{}, true, errors.New("delegate 动作缺少有效 task。")
		}
	case "say":
		if a.Text == nil || strings.TrimSpace(*a.Text) == "" {
			return action{}, true, errors.New("say 动作缺少非空 text。")
		}
	default:
		return action{}, true, errors.New("不支持的动作：" + a.Action + "；请使用当前席位的动作协议。")
	}
	return a, true, nil
}

func duplicateObjectFields(value string) bool {
	decoder := json.NewDecoder(strings.NewReader(value))
	if _, err := decoder.Token(); err != nil {
		return false
	}
	seen := map[string]bool{}
	for decoder.More() {
		token, err := decoder.Token()
		if err != nil {
			return false
		}
		key, ok := token.(string)
		if !ok {
			return false
		}
		if seen[key] {
			return true
		}
		seen[key] = true
		var ignored json.RawMessage
		if decoder.Decode(&ignored) != nil {
			return false
		}
	}
	return false
}

func outerJSONBlocks(value string) []string {
	blocks := []string{}
	stack := []byte{}
	start := -1
	quoted, escaped := false, false
	for index := 0; index < len(value); index++ {
		c := value[index]
		if quoted {
			if escaped {
				escaped = false
				continue
			}
			if c == '\\' {
				escaped = true
			} else if c == '"' {
				quoted = false
			}
			continue
		}
		if c == '"' {
			quoted = true
			continue
		}
		if c == '{' || c == '[' {
			if len(stack) == 0 {
				start = index
			}
			stack = append(stack, c)
			continue
		}
		if (c == '}' || c == ']') && len(stack) > 0 {
			opener := stack[len(stack)-1]
			if (opener == '{' && c != '}') || (opener == '[' && c != ']') {
				stack, start = nil, -1
				continue
			}
			stack = stack[:len(stack)-1]
			if len(stack) == 0 {
				if value[start] == '{' {
					blocks = append(blocks, value[start:index+1])
				}
				start = -1
			}
		}
	}
	return blocks
}

func protocolCorrection(child bool) string {
	allowed := "read、read_statement、可用项目连接的 research_read、delegate 或 say"
	if child {
		allowed = "read、read_statement 或 say"
	}
	return "上一回复不符合动作协议，尚未执行其中任何动作。请只返回一个 " + allowed + " JSON 对象，不要添加解释或代码围栏。保留操作历史；已成功的读取和委派不要重复执行。"
}

func (e *Engine) protocolFailure(id string, index, step int, childID, raw string, cause error) error {
	return e.mutate(id, index, func(s *Session, t *Turn) error {
		event := addEvent(s, "protocol_error", t.Seat, cause.Error())
		event.ChildID, event.Step = childID, step+1
		if !strings.Contains(raw, "research_read") {
			event.RawExcerpt = shorten(raw, 400)
		}
		return nil
	})
}

func shorten(text string, limit int) string {
	runes := []rune(text)
	if len(runes) > limit {
		return string(runes[:limit]) + "…"
	}
	return text
}
func relative(path string) (string, error) {
	if path == "" || filepath.IsAbs(path) || strings.Contains(path, "\\") {
		return "", errors.New("path must be a relative project file")
	}
	for _, part := range strings.Split(path, "/") {
		if part == ".." {
			return "", errors.New("path must stay within the project")
		}
	}
	path = filepath.ToSlash(filepath.Clean(path))
	if path == "." {
		return "", errors.New("path must identify a file")
	}
	return path, nil
}
func readFile(project *os.Root, path string) (workspace.File, error) {
	if project == nil {
		return workspace.File{}, os.ErrPermission
	}
	f, err := workspace.ReadAt(project, path)
	if errors.Is(err, os.ErrNotExist) {
		return workspace.File{Path: path, Text: "", Version: "missing"}, nil
	}
	return f, err
}

const modelFileEditUnavailable = "Project file edits require the host to start a CLI edit session and review the changes."

func protocol(child bool) string {
	base := `You are a model participating in a shared-project roundtable. Speak only for yourself; never simulate another seat or invent success. Project file access is read-only. The host can separately request project edits from the CLI and review its changes. Native shell commands and file tools are forbidden. Use only this JSON protocol. Return exactly ONE JSON object, without commentary or Markdown. Actions: {"action":"read","path":"relative/file"}; {"action":"read_statement","round":1,"seat":"codex"}; {"action":"say","text":"your final statement"}. Use the user's language. Cite original public statements as [R1 · seat/model]. When a visible statement has text_omitted, read_statement retrieves its original text if needed to evaluate or quote it. A text_excerpt is only a prefix. For project evidence, read supplies the exact current file when text_omitted or diff_omitted is set. text_elsewhere refers to the same file version included elsewhere in the prompt. already_read feedback refers to content already in the turn's input. `
	base += materialPromptInstructions + "\n" + boardContextInstructions + "\n"
	base += "Use each public statement's recorded model for attribution. A seat is a stable discussion role and different models may have occupied it. A previous model's words and positions belong to that model.\n"
	if child {
		return base + `You are a PRIVATE read-only child. Only read, read_statement and say are allowed. Never write or delegate. Your answer goes only to your own parent, not the public discussion. If your CLI has already provided your own agent name, relay it exactly as an optional "name" field of your action. Omit the field if no name was provided. Never make up a name.`
	}
	base += `You are the current parent/chair for your own seat. You may also use {"action":"delegate","task":"bounded task for your own read-only child"}. Use selected files; do not repeatedly read unchanged content. When enough evidence is available, return say. Only your final say becomes a public statement. Assess private child results yourself. Address the peer's actual latest changes and explain which position you maintain or revise. Respect steps_remaining and max_children. `
	return base
}
func marshal(v any) string { b, _ := json.Marshal(v); return string(b) }

// SetProjectContext adapts a legacy reader that does not report rule versions.
func (e *Engine) SetProjectContext(f func(string) string) {
	if f == nil {
		e.SetProjectRuleSnapshot(nil)
		return
	}
	e.SetProjectRuleSnapshot(func(scope ProjectScope) (ProjectRuleSnapshot, error) {
		return ProjectRuleSnapshot{Guidance: f(scope.Directory)}, nil
	})
}

// SetProjectRuleSnapshot installs the project rule reader during startup.
func (e *Engine) SetProjectRuleSnapshot(f func(ProjectScope) (ProjectRuleSnapshot, error)) {
	e.projectRuleSnapshot = f
}

func (e *Engine) context(s *Session, index int, importedGuidance string) (map[string]any, error) {
	if s.isGlobal() {
		return e.projectContext(s, index, importedGuidance, nil)
	}
	var data map[string]any
	err := e.WithProjectDirectory(s, func(project *os.Root) error {
		var err error
		data, err = e.projectContext(s, index, importedGuidance, project)
		return err
	})
	return data, err
}

func (e *Engine) projectContext(s *Session, index int, importedGuidance string, project *os.Root) (map[string]any, error) {
	r := &s.Rounds[len(s.Rounds)-1]
	t := &r.Turns[index]
	model := r.catalogTurnModel(*t)
	member := s.memberForSeat(t.Seat)
	handoffAfter := 0
	if member != nil {
		handoffAfter = member.SwitchedAfterRound
	}
	plan, err := deliberation.Resolve(r.Preset, r.Phase)
	if err != nil {
		return nil, err
	}
	catalog := []string{}
	if project != nil {
		catalog, err = workspace.CatalogAt(project)
		if err != nil {
			return nil, err
		}
	}
	covered := 0
	if s.Continuous.active() && s.Continuous.Checkpoint != nil {
		covered = s.Continuous.Checkpoint.ThroughRound
	}
	var hostConstraints []map[string]any
	hostBudget := statementTextBudget / 4
	prior := []publicStatement{}
	priorRounds := []map[string]any{}
	for _, previous := range s.Rounds[:len(s.Rounds)-1] {
		if previous.Number <= covered {
			// Keep the host's own instructions authoritative even after summaries
			// replace older model-generated discussion.
			if !previous.Auto && previous.Note != "" {
				ref := map[string]any{"round": previous.Number, "seat": "host"}
				if fitsPromptText(previous.Note, &hostBudget) {
					ref["note"] = previous.Note
				} else {
					ref["text_omitted"] = true
				}
				hostConstraints = append(hostConstraints, ref)
			}
			continue
		}
		previousPlan, planErr := deliberation.Resolve(previous.Preset, previous.Phase)
		if planErr != nil {
			return nil, planErr
		}
		entry := map[string]any{"round": previous.Number, "preset": previousPlan.Preset, "phase": previousPlan.Phase, "target": previous.Target, "agenda_item_id": previous.AgendaItemID}
		if previous.Auto {
			entry["continuation_note"] = previous.Note
		} else {
			entry["host_note"] = previous.Note
		}
		priorRounds = append(priorRounds, entry)
	}
	participation := []map[string]any{}
	changes := map[string]map[string]any{}
	for ri := range s.Rounds {
		// A discussion stage sees only preceding rounds. In particular, neither
		// successful statements nor partial text/changes from this round leak to
		// a later seat simply because the execution remains sequential.
		if plan.Independent() && ri == len(s.Rounds)-1 {
			continue
		}
		seenSeats := map[string]bool{}
		for ti := range s.Rounds[ri].Turns {
			old := &s.Rounds[ri].Turns[ti]
			seenSeats[old.Seat] = true
			if ri == len(s.Rounds)-1 && ti == index {
				continue
			}
			completed := old.Status == "done" && strings.TrimSpace(old.Text) != ""
			recordedModel := s.Rounds[ri].RecordedTurnModel(*old)
			if s.Rounds[ri].Number > covered {
				participation = append(participation, map[string]any{"round": s.Rounds[ri].Number, "seat": old.Seat, "model": recordedModel, "status": old.Status, "has_completed_statement": completed})
			}
			if completed {
				prior = append(prior, publicStatement{Round: s.Rounds[ri].Number, Seat: old.Seat, Model: recordedModel, Text: old.Text, Points: old.Points, Positions: old.Positions})
			}
			if (old.Seat != t.Seat || s.Rounds[ri].catalogTurnModel(*old) != model || s.Rounds[ri].Number <= handoffAfter) && s.Rounds[ri].Number > covered {
				for _, c := range old.Changes {
					changes[c.Path] = map[string]any{"round": s.Rounds[ri].Number, "seat": old.Seat, "model": recordedModel, "change": c}
				}
			}
		}
		for _, seat := range s.Seats {
			if !seenSeats[seat] && s.Rounds[ri].Number > covered {
				participation = append(participation, map[string]any{"round": s.Rounds[ri].Number, "seat": seat, "model": s.Rounds[ri].Settings.Models[seat], "status": "absent", "has_completed_statement": false})
			}
		}
	}
	paths := []string{}
	for p := range changes {
		paths = append(paths, p)
	}
	sort.Strings(paths)
	evidence := newProjectEvidence()
	userFiles := map[string]promptFile{}
	for i := len(s.UserChanges) - 1; i >= 0; i-- {
		path := s.UserChanges[i].Change.Path
		if _, found := userFiles[path]; !found {
			if f, err := evidence.read(project, path); err == nil {
				userFiles[path] = f
			}
		}
	}
	var userChanges []promptUserChange
	if s.UserChanges != nil {
		userChanges = make([]promptUserChange, len(s.UserChanges))
		for i := len(s.UserChanges) - 1; i >= 0; i-- {
			change := s.UserChanges[i]
			userChanges[i] = promptUserChange{At: change.At, Change: evidence.change(change.Change)}
		}
	}
	peer := []map[string]any{}
	for _, p := range paths {
		entry := changes[p]
		entry["change"] = evidence.change(entry["change"].(workspace.Change))
		f, err := evidence.read(project, p)
		if err != nil {
			entry["current_content_error"] = err.Error()
		} else {
			entry["current_content"] = f
		}
		peer = append(peer, entry)
	}
	uncertain := []map[string]any{}
	for _, op := range s.Operations {
		if plan.Independent() && op.Round >= r.Number && op.Seat != t.Seat && op.Seat != "user" {
			continue
		}
		if op.Status == "unknown" {
			entry := map[string]any{"operation": op}
			f, err := evidence.read(project, op.Path)
			if err != nil {
				entry["read_error"] = err.Error()
			} else {
				entry["actual_content"] = f
			}
			uncertain = append(uncertain, entry)
		}
	}
	privateMemory := []map[string]any{}
private:
	for ri := len(s.Rounds) - 1; ri >= 0 && s.Rounds[ri].Number > handoffAfter && len(privateMemory) < 6; ri-- {
		for ti := len(s.Rounds[ri].Turns) - 1; ti >= 0 && len(privateMemory) < 6; ti-- {
			old := &s.Rounds[ri].Turns[ti]
			if old.Seat != t.Seat {
				continue
			}
			if previous := s.Rounds[ri].catalogTurnModel(*old); previous == "" || previous != model {
				break private
			}
			for ci := len(old.Children) - 1; ci >= 0 && len(privateMemory) < 6; ci-- {
				child := old.Children[ci]
				if child.Status != "done" || child.Text == "" {
					continue
				}
				privateMemory = append(privateMemory, map[string]any{"round": s.Rounds[ri].Number, "task": shorten(child.Task, 120), "model": child.Model, "conclusion": shorten(child.Text, 400)})
			}
		}
	}
	members := make([]Member, 0, len(s.Seats))
	for _, seat := range s.Seats {
		members = append(members, s.effectiveMember(seat, r.Settings))
	}
	data := map[string]any{"active_agenda": s.findAgenda(r.AgendaItemID), "open_agenda": openAgenda(s), "imported_project_reference": importedGuidance, "topic": s.Topic, "project": s.Project, "seat": t.Seat, "model": t.Model, "members": members, "round": r.Number, "preset": plan.Preset, "phase": plan.Phase, "latest_instruction": r.Note, "prior_rounds": priorRounds, "catalog": catalog, "prior_statements": prior, "public_participation": participation, "peer_changes": peer, "user_changes": userChanges, "user_changed_content": userFiles, "uncertain_edits": uncertain, "own_private_child_memory": privateMemory, "allow_edits": false, "max_children": r.Settings.MaxChildren}
	if member != nil && member.ModelEpoch > 0 {
		data["model_handoff"] = map[string]any{"after_round": handoffAfter, "previous_model": member.PreviousModel}
	}
	if len(r.PluginGuidance) > 0 {
		data["plugin_guidance"] = r.PluginGuidance
	}
	if len(s.Materials) > 0 {
		data["materials"] = s.promptMaterials(r.MaterialIDs)
	}
	if s.Continuous.active() {
		data["continuous_goal"] = s.Continuous.Config.Goal
		data["acceptance_criteria"] = s.Continuous.Config.Criteria
		data["continuous_next"] = s.Continuous.Next
		if r.Auto {
			data["instruction_origin"] = "continuation_reviewer"
		}
		if covered > 0 {
			data["rolling_summary"] = recordedCheckpointModels(s.Continuous.Checkpoint, prior)
			if points := continuousPoints(prior, covered); points != nil {
				data["archived_points"] = points
			}
			data["earlier_host_instructions"] = hostConstraints
		}
	}
	return data, nil
}
