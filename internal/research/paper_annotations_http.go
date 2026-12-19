package research

import (
	"net/http"
	"os"
	"reflect"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
)

func validAnnotation(a *PaperAnnotation) bool {
	if a.Kind == "" {
		a.Kind = "highlight"
	}
	if a.Page <= 0 || a.Page > 1000000 || len(a.Note) > 65536 || len(a.SelectedText) > 131072 || len(a.Rects) > 2048 || len(a.Color) > 40 {
		return false
	}
	hasQuote := strings.TrimSpace(a.SelectedText) != ""
	if !validPDFSelectionRange(a.SelectionStart, a.SelectionEnd) || (a.SelectionStart != nil || a.OCR) && !hasQuote {
		return false
	}
	if strings.TrimSpace(a.Note) == "" && !hasQuote && len(a.Rects) == 0 {
		return false
	}
	switch a.Kind {
	case "highlight", "underline", "note":
	case "strikeout":
		if !hasQuote || len(a.Rects) == 0 {
			return false
		}
		if a.SelectionStart != nil && *a.SelectionEnd-*a.SelectionStart != len(utf16.Encode([]rune(a.SelectedText))) {
			return false
		}
	case "text":
		if strings.TrimSpace(a.Note) == "" || a.SelectedText != "" || len(a.Rects) != 1 {
			return false
		}
		if a.Color == "" {
			a.Color = "#000000"
		}
	default:
		return false
	}
	if a.Color == "" {
		a.Color = "#ffdd55"
	}
	// Preserve the classic API's color and rectangle contract. Only the two
	// new kinds require RGB and boxes fully contained in the displayed page.
	strict := a.Kind == "text" || a.Kind == "strikeout"
	if strict && !tagColor.MatchString(a.Color) {
		return false
	}
	for _, rect := range a.Rects {
		if !(rect.Width > 0 && rect.Height > 0) {
			return false
		}
		if strict && !(rect.X >= 0 && rect.Y >= 0 && rect.X+rect.Width <= 1 && rect.Y+rect.Height <= 1) {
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
	operation := r.Header.Get("Idempotency-Key")
	if operation != "" && (r.Method != "POST" || len(tail) != 0 || !libraryIDPattern.MatchString(operation)) {
		paperError(w, errInvalidPaper)
		return
	}
	if r.Method == "POST" && len(tail) == 0 || r.Method == "PUT" && len(tail) == 1 {
		if e := paperDecode(http.MaxBytesReader(w, r.Body, 1<<20), &req); e != nil {
			paperError(w, e)
			return
		}
		if len(tail) == 0 && !validAnnotation(&req) {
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
	// A keyed creation uses its random operation ID as the annotation ID.
	// A lost response can be replayed even after the revision advanced, but
	// only if the saved body still agrees with every field of the request.
	if operation != "" {
		if req.ID != "" && req.ID != operation {
			s.mu.Unlock()
			paperError(w, errInvalidPaper)
			return
		}
		req.ID = operation
		for _, existing := range p.Annotations {
			if existing.ID != operation {
				continue
			}
			s.mu.Unlock()
			req.CreatedAt = existing.CreatedAt
			req.Rects = append([]AnnotationRect{}, req.Rects...)
			if !reflect.DeepEqual(existing, req) {
				paperError(w, errPaperConflict)
				return
			}
			paperReply(w, http.StatusOK, existing)
			return
		}
	}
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
		if operation == "" {
			req.ID = paperID()
		}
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
			// Classic readers submit an empty value for a kind their selector
			// does not recognize. Keep the mark when editing just its note.
			previous := p.Annotations[i]
			if req.Kind == "" {
				req.Kind = previous.Kind
			}
			if req.Color == "" && req.Kind == previous.Kind {
				req.Color = previous.Color
			}
			if !validAnnotation(&req) {
				s.mu.Unlock()
				paperError(w, errInvalidPaper)
				return
			}
			req.ID = tail[0]
			req.CreatedAt = previous.CreatedAt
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
