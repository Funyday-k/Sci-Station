package desktop

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"scistation.local/desktop/internal/knowledge"
	"scistation.local/desktop/internal/research"
)

const knowledgeAPIPath = "/api/research/knowledge/"

type knowledgeOperationRequest struct {
	OperationID string `json:"operation_id"`
}

type knowledgeRevisionRequest struct {
	knowledgeOperationRequest
	ID                 string `json:"id"`
	ExpectedByteSHA256 string `json:"expected_byte_sha256"`
}

type knowledgeRecoveryRequest struct {
	knowledgeOperationRequest
	PreviewToken string `json:"preview_token"`
}

// The standard JSON string decoder replaces malformed UTF-8 and unmatched
// surrogates. The record and the bytes the reviewer sees must agree exactly.
type knowledgeJSONText string

func (text *knowledgeJSONText) UnmarshalJSON(raw []byte) error {
	var decoded string
	if len(raw) == 0 || raw[0] != '"' || !utf8.Valid(raw) ||
		json.Unmarshal(raw, &decoded) != nil || hasUnpairedJSONSurrogate(raw) {
		return errors.New("knowledge content must be a valid Unicode JSON string")
	}
	*text = knowledgeJSONText(decoded)
	return nil
}

// raw has already been checked for JSON string syntax.
func hasUnpairedJSONSurrogate(raw []byte) bool {
	for offset := 1; offset < len(raw)-1; {
		if raw[offset] != '\\' {
			offset++
			continue
		}
		if raw[offset+1] != 'u' {
			offset += 2
			continue
		}
		code, _ := strconv.ParseUint(string(raw[offset+2:offset+6]), 16, 16)
		offset += 6
		if code < 0xd800 || code > 0xdfff {
			continue
		}
		if code >= 0xdc00 || offset+6 >= len(raw) || raw[offset] != '\\' || raw[offset+1] != 'u' {
			return true
		}
		low, _ := strconv.ParseUint(string(raw[offset+2:offset+6]), 16, 16)
		if low < 0xdc00 || low > 0xdfff {
			return true
		}
		offset += 6
	}
	return false
}

type knowledgeRouteAccess struct {
	knowledge.Access
	publish func(func()) error
}

type knowledgeResponseAccess func(context.Context, string) (knowledge.Access, func(func()) error)

func (a *apiServer) knowledgeRoutes() http.Handler {
	if a.research == nil {
		return http.NotFoundHandler()
	}
	mux := http.NewServeMux()
	repo := a.research.KnowledgeRepository()
	routeWith := func(accessFor knowledgeResponseAccess, method, path string, handler func(http.ResponseWriter, *http.Request, knowledgeRouteAccess)) {
		mux.HandleFunc(method+" "+knowledgeAPIPath+path, func(w http.ResponseWriter, r *http.Request) {
			projects := r.URL.Query()["project"]
			if len(projects) != 1 || strings.TrimSpace(projects[0]) == "" {
				reject(w, http.StatusBadRequest, "请选择一个科研项目 / Select one research project")
				return
			}
			access, publish := accessFor(r.Context(), projects[0])
			if err := access.Check(); err != nil {
				respondKnowledgeError(w, err)
				return
			}
			handler(w, r, knowledgeRouteAccess{Access: access, publish: publish})
		})
	}
	route := func(method, path string, handler func(http.ResponseWriter, *http.Request, knowledgeRouteAccess)) {
		routeWith(a.research.KnowledgeResponseAccess, method, path, handler)
	}
	routeWith(a.research.KnowledgePassageResponseAccess, http.MethodPost, "sources/preview", func(w http.ResponseWriter, r *http.Request, access knowledgeRouteAccess) {
		var source knowledge.Source
		if !jsonBody(w, r, &source) {
			return
		}
		preview, err := research.PreviewKnowledgeSource(access.Access, source)
		respondKnowledge(w, access, http.StatusOK, preview, err)
	})
	route(http.MethodGet, "records", func(w http.ResponseWriter, _ *http.Request, access knowledgeRouteAccess) {
		rows, err := repo.List(access.Access)
		respondKnowledge(w, access, http.StatusOK, knowledgeRows(rows), err)
	})
	route(http.MethodGet, "records/{id}", func(w http.ResponseWriter, r *http.Request, access knowledgeRouteAccess) {
		entry, err := repo.Read(access.Access, r.PathValue("id"))
		respondKnowledge(w, access, http.StatusOK, entry, err)
	})
	readHistory := func(w http.ResponseWriter, r *http.Request, access knowledgeRouteAccess) {
		entry, err := repo.History(access.Access, r.PathValue("id"), r.PathValue("revision"))
		respondKnowledge(w, access, http.StatusOK, entry, err)
	}
	route(http.MethodGet, "records/{id}/history", readHistory)
	route(http.MethodGet, "records/{id}/history/{revision}", readHistory)
	route(http.MethodGet, "records/{id}/review-parents", func(w http.ResponseWriter, r *http.Request, access knowledgeRouteAccess) {
		rows, err := repo.ReviewParents(access.Access, r.PathValue("id"))
		respondKnowledge(w, access, http.StatusOK, knowledgeRows(rows), err)
	})
	route(http.MethodGet, "lookup", func(w http.ResponseWriter, r *http.Request, access knowledgeRouteAccess) {
		aliases := r.URL.Query()["alias"]
		if len(aliases) != 1 || strings.TrimSpace(aliases[0]) == "" {
			reject(w, http.StatusBadRequest, "请输入查找名称 / Enter a lookup name")
			return
		}
		rows, err := repo.Lookup(access.Access, aliases[0])
		respondKnowledge(w, access, http.StatusOK, knowledgeRows(rows), err)
	})
	route(http.MethodPost, "drafts", func(w http.ResponseWriter, r *http.Request, access knowledgeRouteAccess) {
		var input struct {
			knowledgeOperationRequest
			ExpectedByteSHA256 string            `json:"expected_byte_sha256"`
			Format             string            `json:"format"`
			Raw                knowledgeJSONText `json:"raw"`
		}
		if !jsonBody(w, r, &input) {
			return
		}
		if input.Format != "markdown" && input.Format != "yaml" {
			reject(w, http.StatusBadRequest, "记录格式应为 markdown 或 yaml / Expected markdown or yaml")
			return
		}
		status := http.StatusOK
		if input.ExpectedByteSHA256 == "" {
			status = http.StatusCreated
		}
		entry, err := repo.SaveDraft(access.Access, input.OperationID, input.ExpectedByteSHA256, []byte(input.Raw), input.Format == "markdown")
		respondKnowledge(w, access, status, entry, err)
	})
	route(http.MethodPost, "review/preview", func(w http.ResponseWriter, r *http.Request, access knowledgeRouteAccess) {
		var input struct {
			knowledgeRevisionRequest
			ParentRevisionID string `json:"parent_revision_id"`
		}
		if !jsonBody(w, r, &input) {
			return
		}
		if input.ParentRevisionID != "" {
			preview, err := repo.PreviewWithParent(access.Access, input.OperationID, input.ID, input.ExpectedByteSHA256, input.ParentRevisionID)
			respondKnowledge(w, access, http.StatusOK, preview, err)
			return
		}
		preview, err := repo.Preview(access.Access, input.OperationID, input.ID, input.ExpectedByteSHA256)
		respondKnowledge(w, access, http.StatusOK, preview, err)
	})
	route(http.MethodPost, "review/accept", func(w http.ResponseWriter, r *http.Request, access knowledgeRouteAccess) {
		var input struct {
			knowledgeRevisionRequest
			PayloadSHA256 string `json:"payload_sha256"`
			Reviewer      string `json:"reviewer"`
		}
		if !jsonBody(w, r, &input) {
			return
		}
		entry, err := repo.Accept(access.Access, input.OperationID, input.ID, input.ExpectedByteSHA256, input.PayloadSHA256, input.Reviewer)
		respondKnowledge(w, access, http.StatusOK, entry, err)
	})
	route(http.MethodPost, "review/reject", func(w http.ResponseWriter, r *http.Request, access knowledgeRouteAccess) {
		var input knowledgeOperationRequest
		if !jsonBody(w, r, &input) {
			return
		}
		respondKnowledge(w, access, http.StatusNoContent, nil, repo.Reject(access.Access, input.OperationID))
	})
	for _, action := range []string{"archive", "restore"} {
		route(http.MethodPost, action, func(w http.ResponseWriter, r *http.Request, access knowledgeRouteAccess) {
			var input knowledgeRevisionRequest
			if !jsonBody(w, r, &input) {
				return
			}
			entry, err := repo.Archive(access.Access, input.OperationID, input.ID, input.ExpectedByteSHA256, action == "archive")
			respondKnowledge(w, access, http.StatusOK, entry, err)
		})
	}
	route(http.MethodGet, "recoveries", func(w http.ResponseWriter, _ *http.Request, access knowledgeRouteAccess) {
		rows, err := repo.Recoveries(access.Access)
		respondKnowledge(w, access, http.StatusOK, knowledgeRows(rows), err)
	})
	route(http.MethodPost, "recovery/reconcile", func(w http.ResponseWriter, r *http.Request, access knowledgeRouteAccess) {
		var input knowledgeRecoveryRequest
		if !jsonBody(w, r, &input) {
			return
		}
		respondKnowledge(w, access, http.StatusNoContent, nil, repo.Reconcile(access.Access, input.OperationID, input.PreviewToken))
	})
	route(http.MethodPost, "recovery/cleanup", func(w http.ResponseWriter, r *http.Request, access knowledgeRouteAccess) {
		var input knowledgeRecoveryRequest
		if !jsonBody(w, r, &input) {
			return
		}
		respondKnowledge(w, access, http.StatusNoContent, nil, repo.Cleanup(access.Access, input.OperationID, input.PreviewToken))
	})
	route(http.MethodPost, "rebuild", func(w http.ResponseWriter, r *http.Request, access knowledgeRouteAccess) {
		var input struct{}
		if !jsonBody(w, r, &input) {
			return
		}
		if err := a.research.PublishKnowledgeRebuild(r.Context(), access.Project, func(count int) {
			reply(w, http.StatusOK, map[string]int{"records": count})
		}); err != nil {
			respondKnowledgeError(w, err)
		}
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !trustedRoundtableRequest(r) {
			reject(w, http.StatusForbidden, "请从本机工作区发起操作 / Use the local workspace")
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func knowledgeRows[T any](rows []T) []T {
	if rows == nil {
		return []T{}
	}
	return rows
}

func respondKnowledge(w http.ResponseWriter, access knowledgeRouteAccess, status int, value any, err error) {
	if err != nil {
		respondKnowledgeError(w, err)
		return
	}
	var encoded []byte
	if status != http.StatusNoContent {
		encoded, err = json.Marshal(value)
		if err != nil {
			respondKnowledgeError(w, err)
			return
		}
		encoded = append(encoded, '\n')
	}
	if err := access.publish(func() {
		if encoded != nil {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
		}
		w.WriteHeader(status)
		if encoded != nil {
			_, _ = w.Write(encoded)
		}
	}); err != nil {
		respondKnowledgeError(w, err)
	}
}

func respondKnowledgeError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, knowledge.ErrHidden), errors.Is(err, fs.ErrNotExist):
		reject(w, http.StatusNotFound, "未找到记录或项目 / Record or project not found")
	case errors.Is(err, fs.ErrPermission):
		reject(w, http.StatusForbidden, "当前项目的知识库授权不可用 / Knowledge access is unavailable")
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		reject(w, http.StatusServiceUnavailable, "知识库请求已取消 / Knowledge request canceled")
	case errors.Is(err, errWorkspaceReplaced), errors.Is(err, knowledge.ErrConflict):
		reject(w, http.StatusConflict, err.Error())
	case errors.Is(err, knowledge.ErrInvalid):
		reject(w, http.StatusBadRequest, err.Error())
	default:
		reject(w, http.StatusInternalServerError, "无法访问知识库 / Knowledge storage is unavailable")
	}
}
