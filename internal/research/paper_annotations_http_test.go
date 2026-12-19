package research

import (
	"bytes"
	"encoding/json"
	"math"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestPaperMarkupValidation(t *testing.T) {
	box := AnnotationRect{X: .75, Y: .5, Width: .25, Height: .5}
	start, end := 0, 3
	text := PaperAnnotation{Page: 1, Kind: "text", Note: "Text", Rects: []AnnotationRect{box}}
	strike := PaperAnnotation{Page: 1, Kind: "strikeout", SelectedText: "🔎a", Color: "#A0b2ef",
		SelectionStart: &start, SelectionEnd: &end, Rects: []AnnotationRect{box}, OCR: true}
	if !validAnnotation(&text) || text.Color != "#000000" || !validAnnotation(&strike) {
		t.Fatal("rejected a box touching the page edge or a UTF-16 selection")
	}
	for name, edit := range map[string]func(*PaperAnnotation){
		"blank text":       func(a *PaperAnnotation) { a.Note = " \n" },
		"too long":         func(a *PaperAnnotation) { a.Note = strings.Repeat("文", 21846) },
		"no box":           func(a *PaperAnnotation) { a.Rects = nil },
		"two boxes":        func(a *PaperAnnotation) { a.Rects = []AnnotationRect{box, box} },
		"has selection":    func(a *PaperAnnotation) { a.SelectedText = "not free text" },
		"ocr without text": func(a *PaperAnnotation) { a.OCR = true },
		"unknown kind":     func(a *PaperAnnotation) { a.Kind = "unknown" },
		"color":            func(a *PaperAnnotation) { a.Color = "#xyz123" },
		"css value":        func(a *PaperAnnotation) { a.Color = "var(--canvas)" },
		"invalid page":     func(a *PaperAnnotation) { a.Page = 0 },
		"left":             func(a *PaperAnnotation) { a.Rects[0].X = -.1 },
		"top":              func(a *PaperAnnotation) { a.Rects[0].Y = -.1 },
		"right":            func(a *PaperAnnotation) { a.Rects[0].Width = .26 },
		"bottom":           func(a *PaperAnnotation) { a.Rects[0].Height = .51 },
		"empty box":        func(a *PaperAnnotation) { a.Rects[0].Width = 0 },
		"nonfinite":        func(a *PaperAnnotation) { a.Rects[0].Y = math.NaN() },
	} {
		a := text
		a.Rects = []AnnotationRect{box}
		edit(&a)
		if validAnnotation(&a) {
			t.Errorf("accepted invalid text box: %s", name)
		}
	}
	for _, edit := range []func(*PaperAnnotation){
		func(a *PaperAnnotation) { a.SelectedText = " " },
		func(a *PaperAnnotation) { a.Rects = nil },
		func(a *PaperAnnotation) { a.SelectionEnd = nil },
		func(a *PaperAnnotation) { a.SelectionEnd = new(2) },
		func(a *PaperAnnotation) { a.Rects = make([]AnnotationRect, 2049) },
		func(a *PaperAnnotation) { a.SelectedText = strings.Repeat("a", 131073) },
	} {
		a := strike
		edit(&a)
		if validAnnotation(&a) {
			t.Error("accepted an invalid strikeout")
		}
	}
}

func TestPaperMarkupMoveAndReopen(t *testing.T) {
	lib := testPaperLib(t)
	pdf, err := os.ReadFile(readerFixture(t))
	if err != nil {
		t.Fatal(err)
	}
	p := uploadTestPDF(t, lib, string(pdf), `{"title":"Markup fixture"}`)
	path := "/" + p.ID + "/annotations"
	call := func(method, suffix string, rev int, body string, status int) PaperAnnotation {
		t.Helper()
		if rev != 0 {
			suffix += "?revision=" + strconv.Itoa(rev)
		}
		w := testPaperRequest(t, lib, method, path+suffix, body)
		if w.Code != status {
			t.Fatalf("%s %s: got %d, wanted %d: %s", method, suffix, w.Code, status, w.Body)
		}
		var a PaperAnnotation
		if status == 201 || status == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil {
				t.Fatal(err)
			}
		}
		return a
	}
	strike := call("POST", "", 1, `{"kind":"strikeout","page":2,"selected_text":"Evidence","selectionStart":0,"selectionEnd":8,"color":"#aa22dd","rects":[{"x":0.1,"y":0.2,"width":0.4,"height":0.05}]}`, 201)
	box := `{"kind":"text","page":1,"note":"First","rects":[{"x":0.25,"y":0.5,"width":0.3,"height":0.1}]}`
	call("POST", "", 1, box, 409)
	text := call("POST", "", 2, box, 201)
	if text.Color != "#000000" || text.ID == "" || text.CreatedAt.IsZero() || strike.Kind != "strikeout" {
		t.Fatalf("unexpected marks: %+v %+v", text, strike)
	}

	// Model a record from a version with additional annotation and box data.
	file := filepath.Join(lib.dir, "records", p.ID+".json")
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var record map[string]any
	if err := json.Unmarshal(data, &record); err != nil {
		t.Fatal(err)
	}
	marks := record["annotations"].([]any)
	entry := marks[1].(map[string]any)
	entry["extension"] = "keep note metadata"
	entry["rects"].([]any)[0].(map[string]any)["layout"] = "keep box metadata"
	data, err = json.Marshal(record)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(file, data, 0600); err != nil {
		t.Fatal(err)
	}
	reopen := func() {
		t.Helper()
		fresh, err := NewPaperLibrary(lib.dir)
		if err != nil {
			t.Fatal(err)
		}
		lib = fresh
	}
	reopen()
	// A classic selector has no option for strikeout, so it sends kind="".
	updated := call("PUT", "/"+strike.ID, 3, `{"kind":"","page":2,"note":"Classic edit","color":"#aa22dd","selected_text":"Evidence","selectionStart":0,"selectionEnd":8,"rects":[{"x":0.1,"y":0.2,"width":0.4,"height":0.05}]}`, 200)
	if updated.Kind != "strikeout" || updated.Color != strike.Color || updated.SelectionStart == nil || *updated.SelectionStart != 0 {
		t.Fatalf("classic edit dropped mark properties: %+v", updated)
	}
	move := `{"kind":"text","page":1,"note":"Moved","color":"#00bbdd","rects":[{"x":0.7,"y":0.9,"width":0.3,"height":0.1}]}`
	call("PUT", "/"+text.ID, 0, move, 409)
	call("PUT", "/"+text.ID, 3, move, 409)
	call("PUT", "/"+text.ID, 4, strings.Replace(move, "0.7", "0.8", 1), 400)
	// A failed disk write must leave the in-memory record and revision intact.
	if err := os.Rename(file, file+".backup"); err != nil {
		t.Fatal(err)
	}
	call("PUT", "/"+text.ID, 4, move, 404)
	if current, ok := lib.Snapshot(p.ID); !ok || current.Revision != 4 || current.Annotations[1].Note != text.Note {
		t.Fatal("failed move changed the live record")
	}
	if err := os.Rename(file+".backup", file); err != nil {
		t.Fatal(err)
	}
	moved := call("PUT", "/"+text.ID, 4, move, 200)
	if moved.ID != text.ID || !moved.CreatedAt.Equal(text.CreatedAt) {
		t.Fatal("moving a box changed its identity")
	}
	call("DELETE", "/"+text.ID, 4, "", 409)
	reopen()
	fresh, ok := lib.Snapshot(p.ID)
	if !ok || fresh.Revision != 5 || len(fresh.Annotations) != 2 || fresh.Annotations[0].Kind != "strikeout" {
		t.Fatalf("reopened record: %+v", fresh)
	}
	got := fresh.Annotations[1]
	if got.Kind != "text" || got.ID != text.ID || got.Note != "Moved" || got.Color != "#00bbdd" ||
		len(got.Rects) != 1 || got.Rects[0] != (AnnotationRect{X: .7, Y: .9, Width: .3, Height: .1}) {
		t.Fatalf("reopened text box: %+v", got)
	}
	data, err = os.ReadFile(file)
	if err != nil || !bytes.Contains(data, []byte("keep note metadata")) || !bytes.Contains(data, []byte("keep box metadata")) {
		t.Fatalf("lost extensions: %v %s", err, data)
	}
	original, err := lib.PDFPath(p.ID)
	if err != nil {
		t.Fatal(err)
	}
	if actual, err := os.ReadFile(original); err != nil || !bytes.Equal(actual, pdf) {
		t.Fatalf("original PDF changed: %v", err)
	}
	call("DELETE", "/"+text.ID, 5, "", 204)
	reopen()
	if fresh, ok := lib.Snapshot(p.ID); !ok || fresh.Revision != 6 || len(fresh.Annotations) != 1 || fresh.Annotations[0].ID != strike.ID {
		t.Fatal("deleting a text box affected the other mark")
	}
}

func TestPaperMarkupClassicCompatibility(t *testing.T) {
	lib := testPaperLib(t)
	p, _, err := lib.create(PaperMetadata{Title: "Classic annotations"}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	path := "/" + p.ID + "/annotations"
	for i, kind := range []string{"highlight", "underline", "note"} {
		body := `{"kind":"` + kind + `","page":1,"color":"yellow","note":"Old","rects":[{"x":-0.01,"y":0.2,"width":0.4,"height":0.9}]}`
		w := testPaperRequest(t, lib, "POST", path, body)
		var a PaperAnnotation
		if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &a) != nil {
			t.Fatalf("classic %s: %d %s", kind, w.Code, w.Body)
		}
		edit := strings.Replace(body, "Old", "Updated", 1)
		w = testPaperRequest(t, lib, "PUT", path+"/"+a.ID+"?revision="+strconv.Itoa(2+i*2), edit)
		var got PaperAnnotation
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil || got.Kind != kind ||
			got.Color != "yellow" || got.Note != "Updated" || len(got.Rects) != 1 || got.Rects[0] != a.Rects[0] {
			t.Fatalf("classic %s changed: %d %s", kind, w.Code, w.Body)
		}
	}
}

func TestPaperMarkupCreateReplayChecksSavedBody(t *testing.T) {
	lib := testPaperLib(t)
	p, _, err := lib.create(PaperMetadata{Title: "Lost response"}, "", "")
	if err != nil {
		t.Fatal(err)
	}
	path := "/api/research/papers/" + p.ID + "/annotations?revision="
	write := func(key, rev, body string, status int) {
		t.Helper()
		req := httptest.NewRequest("POST", path+rev, strings.NewReader(body))
		req.Header.Set("Idempotency-Key", key)
		w := httptest.NewRecorder()
		lib.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("keyed create: %d, expected %d: %s", w.Code, status, w.Body)
		}
	}
	key := paperID()
	body := `{"kind":"strikeout","page":1,"selected_text":"quote","selectionStart":0,"selectionEnd":5,"rects":[{"x":0.2,"y":0.3,"width":0.2,"height":0.05}]}`
	write("invalid", "1", body, 400)
	write(key, "1", body, 201)
	lib, err = NewPaperLibrary(lib.dir)
	if err != nil {
		t.Fatal(err)
	}
	write(key, "1", body, 200)
	write(key, "2", strings.Replace(body, "0.3", "0.6", 1), 409)
	write(key, "2", strings.Replace(body, "quote", "other", 1), 409)
	write(key, "2", `{"kind":"note","page":1,"note":"different"}`, 409)
	write(paperID(), "1", body, 409)
	note := `{"kind":"note","page":1,"note":"no geometry"}`
	second := paperID()
	write(second, "2", note, 201)
	write(second, "2", note, 200)
	saved, ok := lib.Snapshot(p.ID)
	if !ok || saved.Revision != 3 || len(saved.Annotations) != 2 ||
		saved.Annotations[0].ID != key || saved.Annotations[0].SelectedText != "quote" || saved.Annotations[1].ID != second {
		t.Fatalf("replay changed annotations: %+v", saved)
	}
}
