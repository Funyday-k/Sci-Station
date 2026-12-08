package research

import (
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

func validAnnotation(a *PaperAnnotation) bool {
	if a.Kind == "" {
		a.Kind = "highlight"
	}
	if a.Kind != "highlight" && a.Kind != "underline" && a.Kind != "note" {
		return false
	}
	if a.Color == "" {
		a.Color = "#ffdd55"
	}
	if a.Page <= 0 || a.Page > 1000000 || len(a.Note) > 65536 || len(a.SelectedText) > 131072 || len(a.Rects) > 2048 || len(a.Color) > 40 {
		return false
	}
	if !validPDFSelectionRange(a.SelectionStart, a.SelectionEnd) || (a.SelectionStart != nil || a.OCR) && strings.TrimSpace(a.SelectedText) == "" {
		return false
	}
	if strings.TrimSpace(a.Note) == "" && strings.TrimSpace(a.SelectedText) == "" && len(a.Rects) == 0 {
		return false
	}
	for _, rect := range a.Rects {
		if rect.Width <= 0 || rect.Height <= 0 {
			return false
		}
	}
	return true
}
func (s *PaperLibrary) annotationsHTTP(w http.ResponseWriter, r *http.Request, p Paper, tail []string) {
	if r.Method == "GET" && len(tail) == 0 {
		paperReply(w, 200, p.Annotations)
		return
	}
	var req PaperAnnotation
	if r.Method == "POST" && len(tail) == 0 || r.Method == "PUT" && len(tail) == 1 {
		if e := paperDecode(http.MaxBytesReader(w, r.Body, 1<<20), &req); e != nil {
			paperError(w, e)
			return
		}
		if !validAnnotation(&req) {
			paperError(w, errInvalidPaper)
			return
		}
	} else if r.Method != "DELETE" || len(tail) != 1 {
		paperMethod(w, "GET, POST, PUT, DELETE")
		return
	}
	s.mu.Lock()
	p, ok := s.records[p.ID]
	if !ok {
		s.mu.Unlock()
		paperError(w, os.ErrNotExist)
		return
	}
	p = clonePaper(p)
	// Appends are independent. Edits and deletions must name the revision read.
	if raw := r.URL.Query().Get("revision"); raw != "" || len(tail) == 1 {
		rev, _ := strconv.Atoi(raw)
		if rev < 1 || rev != p.Revision {
			s.mu.Unlock()
			paperError(w, errPaperConflict)
			return
		}
	}
	code := 200
	if len(tail) == 0 {
		req.ID = paperID()
		req.CreatedAt = time.Now().UTC()
		p.Annotations = append(p.Annotations, req)
		code = 201
	} else {
		i := -1
		for n, a := range p.Annotations {
			if a.ID == tail[0] {
				i = n
				break
			}
		}
		if i < 0 {
			s.mu.Unlock()
			paperError(w, os.ErrNotExist)
			return
		}
		if r.Method == "DELETE" {
			p.Annotations = append(p.Annotations[:i], p.Annotations[i+1:]...)
			code = 204
		} else {
			req.ID = tail[0]
			req.CreatedAt = p.Annotations[i].CreatedAt
			p.Annotations[i] = req
		}
	}
	changePaper(&p)
	err := s.saveLocked(p)
	s.mu.Unlock()
	if err != nil {
		paperError(w, err)
		return
	}
	if code == 204 {
		w.WriteHeader(code)
	} else {
		paperReply(w, code, req)
	}
}
