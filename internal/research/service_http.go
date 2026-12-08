package research

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

func jsonReply(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
func jsonFail(w http.ResponseWriter, status int, message string) {
	jsonReply(w, status, map[string]string{"error": message})
}
func readPayload(r *http.Request, out any) error {
	data, err := io.ReadAll(io.LimitReader(r.Body, (4<<20)+1))
	if err != nil {
		return err
	}
	if len(data) > 4<<20 {
		return errors.New("请求内容过大")
	}
	dec := json.NewDecoder(strings.NewReader(string(data)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(out); err != nil {
		return errors.New("JSON 对象或字段无效")
	}
	if dec.Decode(new(any)) != io.EOF {
		return errors.New("只接受一个 JSON 对象")
	}
	return nil
}
func payload(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := readPayload(r, v); err != nil {
		jsonFail(w, 400, err.Error())
		return false
	}
	return true
}
func label(s string, max int) bool {
	return strings.TrimSpace(s) != "" && utf8.ValidString(s) && utf8.RuneCountInString(s) <= max && strings.IndexFunc(s, unicode.IsControl) < 0
}
func revisionOK(w http.ResponseWriter, actual, provided int) bool {
	if provided < 1 {
		jsonFail(w, 428, "请携带已读取的 revision")
		return false
	}
	if provided != actual {
		jsonFail(w, 409, "内容已改变，请重新加载")
		return false
	}
	return true
}
func queryRevision(q url.Values) int { n, _ := strconv.Atoi(q.Get("revision")); return n }
func found(w http.ResponseWriter, ok bool) bool {
	if !ok {
		jsonFail(w, 404, "未找到这条记录")
	}
	return ok
}
func (s *Service) loadProject(w http.ResponseWriter, id string) (projectData, bool) {
	d, ok := s.projects[id]
	return d, found(w, ok && !d.Archived)
}
func (s *Service) save(w http.ResponseWriter, d projectData) bool {
	if err := s.commit(d); err != nil {
		if errors.Is(err, errProjectRecordChanged) {
			jsonFail(w, 409, "项目文件在应用之外已改变，请重新打开科研工作区")
			return false
		}
		jsonFail(w, 500, "无法保存科研数据")
		return false
	}
	return true
}
