package desktop

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"scistation.local/desktop/internal/platformfs"
)

func (a *apiServer) openLibraryPDF(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		reject(w, http.StatusMethodNotAllowed, "请从文献库打开 PDF")
		return
	}
	if !supportedNativeDesktop() || !a.desktop || !strings.Contains(r.UserAgent(), desktopUserAgent) {
		reject(w, http.StatusNotImplemented, "此操作需要 macOS 或 Windows 桌面应用")
		return
	}
	library := a.research
	if library == nil {
		reject(w, http.StatusServiceUnavailable, "文献库不可用")
		return
	}
	var input struct {
		Action string `json:"action"`
	}
	if !jsonBody(w, r, &input) {
		return
	}
	if input.Action != "open" && input.Action != "reveal" {
		reject(w, http.StatusBadRequest, "无法识别 PDF 操作")
		return
	}
	id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/research/papers/"), "/native-file")
	path, err := library.PaperPDFPath(id)
	if err == nil {
		err = regularLibraryPDF(path)
	}
	if err != nil {
		fail(w, err)
		return
	}
	// The helper receives one resolved library resource and no caller-supplied
	// path, application, or option.
	if err = openNativePath(r.Context(), path, input.Action == "reveal"); err != nil {
		if r.Context().Err() == nil {
			reject(w, http.StatusInternalServerError, "无法在系统中打开 PDF")
		}
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func regularLibraryPDF(path string) error {
	if !filepath.IsAbs(path) || !strings.EqualFold(filepath.Ext(path), ".pdf") {
		return errors.New("无效的文献 PDF 路径")
	}
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || platformfs.IsLink(info) {
		return errors.New("文献 PDF 不是普通文件")
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return err
	}
	if runtime.GOOS == "windows" {
		if err := rejectLinkedAncestors(path); err != nil {
			return err
		}
		target, err := os.Lstat(resolved)
		if err != nil || !target.Mode().IsRegular() || platformfs.IsLink(target) || !os.SameFile(info, target) {
			return errors.New("文献 PDF 路径不能包含符号链接")
		}
		return nil
	}
	if resolved != path {
		return errors.New("文献 PDF 路径不能包含符号链接")
	}
	return nil
}

func rejectLinkedAncestors(path string) error {
	curr := filepath.Clean(path)
	for {
		info, err := os.Lstat(curr)
		if err != nil {
			return err
		}
		if platformfs.IsLink(info) {
			return errors.New("文献 PDF 路径不能包含符号链接")
		}
		parent := filepath.Dir(curr)
		if parent == curr {
			return nil
		}
		curr = parent
	}
}
