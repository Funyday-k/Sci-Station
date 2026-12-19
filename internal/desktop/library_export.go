package desktop

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"strings"

	"scistation.local/desktop/internal/research"
)

var citationExtensions = map[string]string{"bibtex": "bib", "original": "bib", "ris": "ris", "apa": "txt", "mla": "txt", "chicago": "txt", "ieee": "txt", "gb7714": "txt"}

func (a *apiServer) exportSelectedCitations(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		reject(w, http.StatusMethodNotAllowed, "请从文献库导出引文")
		return
	}
	var input struct {
		Format string                       `json:"format"`
		Papers []research.CitationSelection `json:"papers"`
	}
	if !jsonBody(w, r, &input) {
		return
	}
	ext := citationExtensions[input.Format]
	if ext == "" || input.Format == "original" || len(input.Papers) == 0 {
		reject(w, http.StatusBadRequest, "请检查所选文献或格式")
		return
	}
	text, err := a.research.SelectedCitations(input.Papers, input.Format)
	if errors.Is(err, research.ErrPaperCitekeys) {
		reject(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	if err != nil {
		reject(w, http.StatusConflict, err.Error())
		return
	}
	if a.savePicker() == nil || !strings.Contains(r.UserAgent(), desktopUserAgent) {
		reply(w, http.StatusOK, map[string]any{"browser_download": true, "text": text})
		return
	}
	a.saveBibliographyText(w, r, text, ext)
}

func (a *apiServer) saveLibraryBibtex(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		reject(w, http.StatusMethodNotAllowed, "请从文献库保存 BibTeX")
		return
	}
	var input *struct{}
	if !jsonBody(w, r, &input) {
		return
	}
	if input == nil {
		reject(w, http.StatusBadRequest, "请提交空对象")
		return
	}
	library := a.research
	if library == nil {
		reject(w, http.StatusServiceUnavailable, "文献库不可用")
		return
	}
	contents, err := library.LibraryBibtex(r.URL.Query())
	if errors.Is(err, research.ErrPaperCitekeys) {
		reject(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	if errors.Is(err, research.ErrPaperSelectionChanged) {
		reject(w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		fail(w, err)
		return
	}
	if contents == "" {
		reject(w, http.StatusNotFound, "没有符合筛选条件的文献")
		return
	}
	a.saveBibliographyText(w, r, contents, "bib")
}

func (a *apiServer) savePaperCitation(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		reject(w, http.StatusMethodNotAllowed, "请从文献库保存引文")
		return
	}
	var input struct {
		Revision     int    `json:"revision"`
		Format       string `json:"format"`
		Text         string `json:"text"`
		Confirmation string `json:"confirmation"`
	}
	if !jsonBody(w, r, &input) {
		return
	}
	ext := citationExtensions[input.Format]
	if input.Revision < 1 || ext == "" || strings.TrimSpace(input.Text) == "" || strings.ContainsRune(input.Text, '\x00') {
		reject(w, http.StatusBadRequest, "引文内容或格式无效")
		return
	}
	id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/research/papers/"), "/citation/save")
	paper, ok := a.research.ConversionPaper(id)
	if !ok {
		reject(w, http.StatusNotFound, "未找到文献")
		return
	}
	if paper.Revision != input.Revision || paper.CitationConfirmation(input.Format, input.Text) != input.Confirmation {
		reject(w, http.StatusConflict, "文献或预览内容已变化，请重新预览引文")
		return
	}
	// Export the preview verbatim. Re-querying a provider here could send a
	// second request or silently save different data from the user's preview.
	a.saveBibliographyText(w, r, input.Text, ext)
}

func (a *apiServer) saveBibliographyText(w http.ResponseWriter, r *http.Request, contents, ext string) {
	pick := a.savePicker()
	if pick == nil || !strings.Contains(r.UserAgent(), desktopUserAgent) {
		reply(w, http.StatusOK, map[string]bool{"browser_download": true})
		return
	}
	if !a.saveDialog.TryLock() {
		reject(w, http.StatusConflict, "请先处理已打开的保存窗口")
		return
	}
	defer a.saveDialog.Unlock()
	if r.Context().Err() != nil {
		return
	}
	path, err := pick("references."+ext, ext)
	if r.Context().Err() != nil {
		return
	}
	if errors.Is(err, context.Canceled) || (err == nil && path == "") {
		reply(w, http.StatusOK, map[string]bool{"saved": false})
		return
	}
	if err != nil {
		fail(w, err)
		return
	}
	if !strings.EqualFold(filepath.Ext(path), "."+ext) {
		reject(w, http.StatusBadRequest, "请选择 ."+ext+" 文件")
		return
	}
	if err = writeNativeExport(r.Context(), path, strings.NewReader(contents)); err != nil {
		if r.Context().Err() == nil {
			fail(w, err)
		}
		return
	}
	reply(w, http.StatusOK, map[string]bool{"saved": true})
}
