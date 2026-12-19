package desktop

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"

	"scistation.local/desktop/internal/meeting"
	"scistation.local/desktop/internal/workspace"
)

func (a *apiServer) studioSessions(w http.ResponseWriter, r *http.Request, path string) {
	if path == "sessions" {
		if r.Method == "GET" {
			list, unreadable, e := a.meetings.ListWithRecovery()
			if e != nil {
				reject(w, http.StatusInternalServerError, "无法访问圆桌存档目录，请检查目录和本机权限后重试。")
				return
			}
			reply(w, 200, map[string]any{"sessions": list, "unreadable_sessions": unreadable})
			return
		}
		if r.Method == "POST" {
			var b struct {
				meeting.RoundtableLink
				Topic, Project         string
				ProjectID              string `json:"projectId"`
				ConversationGeneration uint64 `json:"conversationGeneration"`
				Scope                  string `json:"scope"`
				Members                []meeting.Member
				Preset                 string
				Agenda                 []json.RawMessage
				Continuous             *meeting.ContinuousConfig `json:"continuous"`
				MaterialIDs            []string                  `json:"material_ids"`
				StartAgenda            *bool                     `json:"start_agenda_draft"`
				ConversationMode       json.RawMessage           `json:"conversation_mode"`
			}
			if !jsonBody(w, r, &b) {
				return
			}
			if err := meeting.ValidateTopic(b.Topic); err != nil {
				fail(w, err)
				return
			}
			scope, e := a.meetingScope(b.ProjectID, b.Project, b.Scope)
			if e != nil {
				fail(w, e)
				return
			}
			if err := a.meetings.CheckAI(scope); err != nil {
				fail(w, err)
				return
			}
			scope.ConversationGeneration = b.ConversationGeneration
			var mode meeting.ConversationMode
			if b.ConversationMode == nil {
				mode = meeting.ConversationRoundtable
			} else if err := json.Unmarshal(b.ConversationMode, &mode); err != nil {
				reject(w, 400, "未知对话模式")
				return
			}
			if err := mode.Validate(len(b.Members)); err != nil {
				fail(w, err)
				return
			}
			members, err := a.validateMembers(r.Context(), b.Members)
			if err != nil {
				fail(w, err)
				return
			}
			var items []meeting.AgendaInput
			for _, raw := range b.Agenda {
				var item meeting.AgendaInput
				if err := json.Unmarshal(raw, &item.Title); err != nil {
					if err := json.Unmarshal(raw, &item); err != nil {
						reject(w, 400, "议程项需要标题和类型")
						return
					}
				}
				items = append(items, item)
			}
			s, e := a.meetings.CreateLinkedConversation(b.RoundtableLink, b.Topic, scope, mode, members, b.Preset, b.Continuous, b.MaterialIDs, items...)
			if e != nil {
				fail(w, e)
				return
			}
			if s.ParentSessionID == "" && (b.StartAgenda == nil || *b.StartAgenda) {
				// The session already exists even if the service is closing before a
				// draft can start. Returning its ID allows the host to reopen/retry.
				if started, err := a.meetings.StartAgendaDraft(s.ID, &s.AgendaVersion); err == nil {
					s = started
				}
			}
			reply(w, 201, s)
			return
		}
	}
	parts := strings.Split(path, "/")
	if len(parts) < 2 || len(parts) > 3 || parts[0] != "sessions" {
		reject(w, 404, "未找到接口")
		return
	}
	id := parts[1]
	if len(parts) == 3 && r.Method == http.MethodGet && parts[2] == "export.md" {
		record, err := a.meetings.Stored(id)
		if err != nil {
			fail(w, err)
			return
		}
		if record.PathOnly() && a.research != nil && !checkLabModule(w, a.research, "") {
			return
		}
		w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="meeting-%s.md"`, url.PathEscape(id)))
		_, _ = io.WriteString(w, record.Markdown())
		return
	}
	// No session mutation is available for a historical record without a
	// stable project identity, including actions dispatched to other services.
	if len(parts) == 3 && r.Method == http.MethodPost && a.research != nil && a.meetings != nil {
		record, err := a.meetings.Stored(id)
		if err != nil {
			fail(w, err)
			return
		}
		if record.PathOnly() {
			reject(w, http.StatusForbidden, "旧会话仅支持查看和导出记录")
			return
		}
	}

	if len(parts) == 3 && parts[2] == "read-review" {
		a.serveReadReview(w, r, id)
		return
	}
	if len(parts) == 3 && parts[2] == "cli-edits" {
		a.serveCLIEdits(w, r, id)
		return
	}
	if len(parts) == 3 && parts[2] == "research-reviews" {
		a.meetingReviews(w, r, id)
		return
	}
	if len(parts) == 3 && parts[2] == "plugin-action" {
		a.pluginAction(w, r, id)
		return
	}
	if len(parts) == 3 && (parts[2] == "report" || parts[2] == "report.md") {
		a.report(w, r, id, parts[2])
		return
	}
	if len(parts) == 3 && parts[2] == "board-presence" {
		a.boardPresence(w, r, id)
		return
	}
	if len(parts) == 3 && parts[2] == "board" {
		a.changeBoard(w, r, id)
		return
	}
	if len(parts) == 3 && parts[2] == "members" {
		a.sessionMembers(w, r, id)
		return
	}
	if len(parts) == 3 && parts[2] == "agenda" {
		a.agenda(w, r, id)
		return
	}
	if len(parts) == 3 && parts[2] == "title" {
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			reject(w, http.StatusMethodNotAllowed, "请通过圆桌请求任务标题")
			return
		}
		var request *struct{}
		if !jsonBody(w, r, &request) {
			return
		}
		if request == nil {
			reject(w, http.StatusBadRequest, "请提交空对象")
			return
		}
		title, err := a.meetings.GenerateTitle(r.Context(), id)
		if err != nil {
			if replyUnreadableSession(w, err) {
				return
			}
			switch {
			case errors.Is(err, os.ErrNotExist):
				reject(w, http.StatusNotFound, "未找到圆桌")
			case errors.Is(err, meeting.ErrAIDisabled):
				fail(w, err)
			case errors.Is(err, meeting.ErrConflict):
				reject(w, http.StatusConflict, "圆桌正在关闭，请稍后重试")
			default:
				reject(w, http.StatusBadGateway, "第一席暂未返回任务标题，可从会话菜单重试")
			}
			return
		}
		reply(w, http.StatusOK, map[string]string{"title": title})
		return
	}
	if len(parts) == 3 && parts[2] == "review" {
		a.review(w, r, id)
		return
	}
	if len(parts) == 2 && r.Method == http.MethodGet {
		requestTags := strings.Split(r.Header.Get("If-None-Match"), ",")
		session, revision, err := a.meetings.Snapshot(id, func(stamp string) bool {
			for _, tag := range requestTags {
				if strings.TrimPrefix(strings.TrimSpace(tag), "W/") == `"`+stamp+`"` {
					return true
				}
			}
			return false
		})
		if err != nil {
			fail(w, err)
			return
		}
		if session != nil && session.PathOnly() && a.research != nil && !checkLabModule(w, a.research, "") {
			return
		}
		w.Header().Set("ETag", `W/"`+revision+`"`)
		if session == nil {
			w.WriteHeader(http.StatusNotModified)
		} else {
			reply(w, http.StatusOK, session)
		}
		return
	}
	s, e := a.meetings.Get(id)
	if e != nil {
		if errors.Is(e, os.ErrNotExist) {
			reject(w, http.StatusNotFound, "未找到圆桌")
		} else if !replyUnreadableSession(w, e) {
			reject(w, http.StatusInternalServerError, "无法读取圆桌存档，请检查本机存档后重试。")
		}
		return
	}
	if len(parts) != 3 {
		reject(w, 405, "不支持这个操作")
		return
	}
	route := r.Method + " " + parts[2]
	switch route {
	case "GET files":
		var files []string
		e := a.meetings.WithProjectDirectory(s, func(dir *os.Root) error {
			var err error
			files, err = workspace.CatalogAt(dir)
			return err
		})
		if e != nil {
			fail(w, e)
			return
		}
		reply(w, 200, map[string]any{"files": files})
	case "GET file":
		var file workspace.File
		e := a.meetings.WithProjectDirectory(s, func(dir *os.Root) error {
			var err error
			file, err = workspace.ReadAt(dir, r.URL.Query().Get("path"))
			return err
		})
		if e != nil {
			fail(w, e)
			return
		}
		reply(w, 200, file)
	case "POST file":
		var b struct{ Path, Text, Version string }
		if !jsonBody(w, r, &b) {
			return
		}
		change, e := a.meetings.UserWrite(id, b.Path, b.Text, b.Version)
		if e != nil {
			fail(w, e)
			return
		}
		reply(w, 200, change)
	case "POST run":
		var b struct {
			Note, Target, Preset, Phase string
			Expected                    *int                      `json:"expected_round"`
			ExpectedModel               string                    `json:"expected_model,omitempty"`
			RequestID                   string                    `json:"request_id,omitempty"`
			AgendaVersion               *int                      `json:"agenda_version"`
			RequireSubagent             bool                      `json:"require_subagent"`
			Continuous                  *meeting.ContinuousConfig `json:"continuous"`
			MaterialIDs                 []string                  `json:"material_ids"`
		}
		if !jsonBody(w, r, &b) {
			return
		}
		if b.Expected == nil {
			reject(w, 400, "需要当前轮号")
			return
		}
		next, e := a.meetings.StartRound(id, b.Note, b.Target, *b.Expected, meeting.RoundOptions{
			Continuous: b.Continuous, Preset: b.Preset, Phase: b.Phase, AgendaVersion: b.AgendaVersion,
			ExpectedModel: b.ExpectedModel, RequestID: b.RequestID, MaterialIDs: b.MaterialIDs, RequireSubagent: b.RequireSubagent,
		})
		if e != nil {
			fail(w, e)
			return
		}
		reply(w, 202, next)
	case "POST questions":
		var b meeting.QuestionAction
		if !jsonBody(w, r, &b) {
			return
		}
		next, err := a.meetings.ChangeQuestion(id, b)
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, http.StatusOK, next)
	case "POST control":
		var b struct {
			Action   string `json:"action"`
			Expected *int   `json:"expected_round"`
		}
		if !jsonBody(w, r, &b) {
			return
		}
		if b.Expected == nil {
			reject(w, http.StatusBadRequest, "需要当前轮号")
			return
		}
		next, err := a.meetings.ControlRoundtable(id, b.Action, *b.Expected)
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, http.StatusAccepted, next)
	case "POST cancel":
		b := &struct {
			Expected  json.RawMessage `json:"expected_round"`
			RequestID json.RawMessage `json:"request_id"`
		}{}
		if r.ContentLength != 0 {
			if !jsonBody(w, r, &b) {
				return
			}
			if b == nil {
				reject(w, 400, "请提交取消请求对象")
				return
			}
		}
		var next *meeting.Session
		if b.Expected == nil && b.RequestID == nil {
			next, e = a.meetings.Cancel(id)
		} else {
			var round int
			var requestID string
			if json.Unmarshal(b.Expected, &round) != nil || round < 1 ||
				(b.RequestID != nil && (json.Unmarshal(b.RequestID, &requestID) != nil || requestID == "")) {
				reject(w, 400, "请提供有效的运行轮次和请求标识")
				return
			}
			next, e = a.meetings.CancelSubmission(id, round, requestID)
		}
		if e != nil {
			fail(w, e)
			return
		}
		reply(w, 202, next)
	default:
		reject(w, 404, "未找到接口")
	}
}
