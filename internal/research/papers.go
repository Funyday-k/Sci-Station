package research

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"scistation.local/desktop/internal/workspace"
)

type AnnotationRect struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}
type PaperAnnotation struct {
	ID             string           `json:"id"`
	Page           int              `json:"page"`
	Kind           string           `json:"kind"`
	SelectedText   string           `json:"selected_text"`
	Note           string           `json:"note"`
	Color          string           `json:"color"`
	Rects          []AnnotationRect `json:"rects"`
	CreatedAt      time.Time        `json:"created_at"`
	SelectionStart *int             `json:"selectionStart,omitempty"`
	SelectionEnd   *int             `json:"selectionEnd,omitempty"`
	OCR            bool             `json:"ocr,omitempty"`
}

// A shared paper has one set of reading choices for each project that uses it.
type PaperProjectLink struct {
	IsPinned   bool     `json:"is_pinned"`
	SortOrder  *int     `json:"sort_order"`
	FolderPath string   `json:"folder_path"`
	UseFor     []string `json:"use_for"`
}

func (link *PaperProjectLink) UnmarshalJSON(data []byte) error {
	if bytes.Equal(bytes.TrimSpace(data), []byte("null")) {
		return fmt.Errorf("%w：项目文献设置应为对象", errInvalidPaper)
	}
	type plainLink PaperProjectLink
	return json.Unmarshal(data, (*plainLink)(link))
}

type PaperMetadata struct {
	ProjectLinks     map[string]PaperProjectLink `json:"project_links,omitempty"`
	Title            string                      `json:"title"`
	PublicationTitle string                      `json:"publication_title,omitempty"`
	Publisher        string                      `json:"publisher,omitempty"`
	Volume           string                      `json:"volume,omitempty"`
	Issue            string                      `json:"issue,omitempty"`
	Pages            string                      `json:"pages,omitempty"`
	ItemType         string                      `json:"item_type,omitempty"`
	Categories       []string                    `json:"categories,omitempty"`
	BibTeX           string                      `json:"bibtex,omitempty"`
	Authors          []string                    `json:"authors"`
	Year             int                         `json:"year"`
	DOI              string                      `json:"doi"`
	Arxiv            string                      `json:"arxiv"`
	URL              string                      `json:"url"`
	Abstract         string                      `json:"abstract"`
	Tags             []string                    `json:"tags"`
	CollectionID     string                      `json:"collection_id,omitempty"`
	ProjectIDs       []string                    `json:"project_ids"`
	CoreProjectIDs   []string                    `json:"core_project_ids"`
	Citekey          string                      `json:"citekey"`
	Status           string                      `json:"status"`
	Notes            string                      `json:"notes"`
	References       []string                    `json:"references"`
	Rating           int                         `json:"rating"`
	Priority         int                         `json:"priority"`
	InspireID        string                      `json:"inspire_id,omitempty"`
	PDFURL           string                      `json:"pdf_url,omitempty"`
	MetadataSource   string                      `json:"metadata_source,omitempty"`

	// Source calendar dates can have year, month or day precision.
	PublishedDate     string `json:"published_date,omitempty"`
	SourceUpdatedDate string `json:"source_updated_date,omitempty"`

	collectionExplicit bool
	attachmentArxiv    string
}
type Paper struct {
	Markdown *PaperMarkdown `json:"markdown_source,omitempty"`
	PaperMetadata
	diskHash        [32]byte
	ID              string              `json:"id"`
	HasPDF          bool                `json:"has_pdf"`
	FileSHA256      string              `json:"file_sha256"`
	PDFArxiv        string              `json:"pdf_arxiv,omitempty"`
	Revision        int                 `json:"revision"`
	CreatedAt       time.Time           `json:"created_at"`
	UpdatedAt       time.Time           `json:"updated_at"`
	Annotations     []PaperAnnotation   `json:"annotations"`
	ReadingPosition *PDFReadingPosition `json:"reading_position,omitempty"`
}
type PaperLibrary struct {
	dir             string
	dirIdentity     DirectoryGrant
	mu              sync.RWMutex
	records         map[string]Paper
	sourcePreviews  map[string]paperSourcePreview
	projectReadLock sync.Locker
	hasProject      func(string) bool
}

var errPaperConflict = errors.New("论文已被修改，请重新打开后再保存")
var errPaperExists = errors.New("已登记相同标识符或引用键")
var errInvalidPaper = errors.New("文献信息无效")
var paperCitekeyPattern = regexp.MustCompile(`^[\p{L}\p{N}_:.+/-]{1,160}$`)
var libraryIDPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)
var arxivPattern = regexp.MustCompile(`(?i)^(?:[0-9]{4}\.[0-9]{4,5}|[a-z][a-z.\-]*/[0-9]{7})(?:v[0-9]+)?$`)
var doiPattern = regexp.MustCompile(`(?i)^10\.[0-9]{4,9}/[^\s<>"]+$`)

func paperID() string {
	var id [16]byte
	// crypto/rand.Read always fills the buffer or terminates the program.
	rand.Read(id[:])
	return hex.EncodeToString(id[:])
}
func NewPaperLibrary(dir string) (*PaperLibrary, error) {
	p := &PaperLibrary{dir: dir, records: make(map[string]Paper)}
	if err := workspace.ManagedMkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	root, err := workspace.ManagedOpenDirectory(dir)
	if err != nil {
		return nil, err
	}
	p.dirIdentity, err = DirectoryIdentity(root)
	root.Close()
	if err != nil {
		return nil, err
	}
	for _, sub := range []string{"records", "pdf", "markdown"} {
		if err := workspace.ManagedMkdirAll(filepath.Join(dir, sub), 0700); err != nil {
			return nil, err
		}
	}
	entries, err := workspace.ManagedReadDir(filepath.Join(dir, "records"))
	if err != nil {
		return nil, err
	}
	if _, _, err := p.readOrganization(); err != nil {
		return nil, err
	}
	for _, ent := range entries {
		name := ent.Name()
		if !strings.HasSuffix(name, ".json") {
			continue
		}
		id := strings.TrimSuffix(name, ".json")
		if !libraryIDPattern.MatchString(id) || !ent.Type().IsRegular() {
			return nil, fmt.Errorf("损坏的文献记录 %q", name)
		}
		body, e := workspace.ManagedReadFile(filepath.Join(dir, "records", name))
		if e != nil {
			return nil, e
		}
		rec, e := decodePaperRecord(id, body)
		if e != nil {
			return nil, e
		}
		p.records[id] = rec
	}
	return p, nil
}

// SetProjectValidator is called once during startup. The desktop validator
// reads the registry under projectReadLock, which is held by the caller.
func (s *PaperLibrary) SetProjectValidator(f func(string) bool) { s.hasProject = f }

// Wiki writes hold the project lock before reading the library. A membership
// change takes the same locks in that order and keeps the project stable
// through the paper commit. A standalone library has no project registry.
func (s *PaperLibrary) holdProjects() func() {
	if s.projectReadLock == nil {
		return func() {}
	}
	s.projectReadLock.Lock()
	return s.projectReadLock.Unlock
}
func (s *PaperLibrary) Snapshot(id string) (Paper, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	p, ok := s.records[id]
	return clonePaper(p), ok
}
func clonePaper(p Paper) Paper {
	if p.Markdown != nil {
		p.Markdown = new(*p.Markdown)
	}
	if p.ProjectLinks != nil {
		links := make(map[string]PaperProjectLink, len(p.ProjectLinks))
		for id, link := range p.ProjectLinks {
			link.UseFor = append([]string{}, link.UseFor...)
			if link.SortOrder != nil {
				order := *link.SortOrder
				link.SortOrder = &order
			}
			links[id] = link
		}
		p.ProjectLinks = links
	}
	p.Authors = append([]string{}, p.Authors...)
	p.Categories = append([]string{}, p.Categories...)
	p.Tags = append([]string{}, p.Tags...)
	p.ProjectIDs = append([]string{}, p.ProjectIDs...)
	p.CoreProjectIDs = append([]string{}, p.CoreProjectIDs...)
	p.References = append([]string{}, p.References...)
	p.Annotations = append([]PaperAnnotation{}, p.Annotations...)
	for i := range p.Annotations {
		annotation := &p.Annotations[i]
		annotation.Rects = append([]AnnotationRect{}, annotation.Rects...)
		if annotation.SelectionStart != nil {
			annotation.SelectionStart = new(*annotation.SelectionStart)
		}
		if annotation.SelectionEnd != nil {
			annotation.SelectionEnd = new(*annotation.SelectionEnd)
		}
	}
	if p.ReadingPosition != nil {
		p.ReadingPosition = new(*p.ReadingPosition)
	}
	return p
}
func (s *PaperLibrary) PDFPath(id string) (string, error) {
	p, ok := s.Snapshot(id)
	if !ok || !p.HasPDF {
		return "", os.ErrNotExist
	}
	return filepath.Join(s.dir, "pdf", p.ID+".pdf"), nil
}
