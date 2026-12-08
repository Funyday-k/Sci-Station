package desktop

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"

	"scistation.local/desktop/internal/meeting"
	"scistation.local/desktop/internal/sessionstore"
	"scistation.local/desktop/internal/workspace"
)

func reply(w http.ResponseWriter, code int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(value)
}

func reject(w http.ResponseWriter, code int, msg string) {
	reply(w, code, map[string]string{"error": msg})
}

const localRequestHeader = "X-Sci-Station"

func trustedLocalRequest(r *http.Request) bool {
	return r.Header.Get(localRequestHeader) == "1" && localRequestOriginAllowed(r)
}

func localRequestOriginAllowed(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	return (origin == "" || origin == "http://"+r.Host) && r.Header.Get("Sec-Fetch-Site") != "cross-site"
}

func jsonBody(w http.ResponseWriter, r *http.Request, out any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(out); err != nil {
		reject(w, 400, "请求内容格式有误或超出大小限制")
		return false
	}
	var extra any
	if dec.Decode(&extra) != io.EOF {
		reject(w, 400, "请求应包含一个 JSON 对象")
		return false
	}
	return true
}

func fail(w http.ResponseWriter, err error) {
	if replyUnreadableSession(w, err) {
		return
	}
	status := 400
	if errors.Is(err, errModelCatalog) {
		status = http.StatusBadGateway
	}
	if errors.Is(err, os.ErrPermission) {
		status = 403
	}
	if errors.Is(err, os.ErrNotExist) {
		status = 404
	}
	if errors.Is(err, os.ErrPermission) {
		status = http.StatusForbidden
	}
	if errors.Is(err, meeting.ErrConflict) || errors.Is(err, workspace.ErrConflict) {
		status = 409
	}
	reject(w, status, err.Error())
}

func replyUnreadableSession(w http.ResponseWriter, err error) bool {
	var issue *sessionstore.Unreadable
	if !errors.As(err, &issue) {
		return false
	}
	reply(w, http.StatusUnprocessableEntity, map[string]any{"error": issue.Error(), "unreadable_session": issue})
	return true
}
