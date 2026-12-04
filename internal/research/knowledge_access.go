package research

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"scistation.local/desktop/internal/knowledge"
	"scistation.local/desktop/internal/platformfs"
	"scistation.local/desktop/internal/workspace"
)

type knowledgeWorkspaceCheckKey struct{}

// WithKnowledgeWorkspaceCheck binds a desktop workspace identity check to
// each access, including when a caller uses a previously built projection.
func WithKnowledgeWorkspaceCheck(ctx context.Context, check func() error) context.Context {
	return context.WithValue(ctx, knowledgeWorkspaceCheckKey{}, check)
}

func checkKnowledgeWorkspace(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if check, ok := ctx.Value(knowledgeWorkspaceCheckKey{}).(func() error); ok && check != nil {
		return check()
	}
	return nil
}

// KnowledgeAccess applies the research service's current authority at every
// check and read. The requesting context belongs to the active workspace.
func (s *Service) KnowledgeAccess(ctx context.Context, project string) knowledge.Access {
	return s.knowledgeAccess(ctx, project, false)
}

func (s *Service) knowledgeAccess(ctx context.Context, project string, documentsOnly bool) knowledge.Access {
	access := s.knowledgeAccessLocked(ctx, project, documentsOnly)
	return knowledge.Access{
		Context: ctx, Project: project,
		Check: func() error {
			s.mu.RLock()
			defer s.mu.RUnlock()
			return access.Check()
		},
		Binding: func() (string, error) {
			s.mu.RLock()
			defer s.mu.RUnlock()
			return access.Binding()
		},
		AuthorizeSource: func(source knowledge.Source) error {
			s.mu.RLock()
			defer s.mu.RUnlock()
			return access.AuthorizeSource(source)
		},
		SourceBinding: func(source knowledge.Source) (string, error) {
			s.mu.RLock()
			defer s.mu.RUnlock()
			return access.SourceBinding(source)
		},
		ReadSource: func(source knowledge.Source) ([]byte, error) {
			s.mu.RLock()
			defer s.mu.RUnlock()
			return access.ReadSource(source)
		},
	}
}

// knowledgeAccessLocked is for callers already holding the research lock.
// These callbacks must never be passed to a repository operation holding its
// own mutex when other repository callers obtain the research lock from it.
func (s *Service) knowledgeAccessLocked(ctx context.Context, project string, documentsOnly bool) knowledge.Access {
	return knowledge.Access{
		Context: ctx, Project: project,
		Check: func() error {
			return s.withKnowledgeScope(ctx, project, nil)
		},
		Binding: func() (string, error) {
			var binding string
			err := s.withKnowledgeScope(ctx, project, func(scope knowledgeScope) error {
				var err error
				binding, err = scope.binding()
				return err
			})
			return binding, err
		},
		AuthorizeSource: func(source knowledge.Source) error {
			return s.withKnowledgeScope(ctx, project, func(scope knowledgeScope) error {
				_, err := s.withKnowledgeSource(scope, source, documentsOnly, nil)
				return err
			})
		},
		SourceBinding: func(source knowledge.Source) (string, error) {
			var binding string
			err := s.withKnowledgeScope(ctx, project, func(scope knowledgeScope) error {
				var err error
				binding, err = s.withKnowledgeSource(scope, source, documentsOnly, nil)
				if err != nil || binding != "" {
					return err
				}
				binding, err = scope.binding()
				return err
			})
			if err != nil {
				return "", err
			}
			return binding, nil
		},
		ReadSource: func(source knowledge.Source) ([]byte, error) {
			var data []byte
			err := s.withKnowledgeScope(ctx, project, func(scope knowledgeScope) error {
				_, err := s.withKnowledgeSource(scope, source, documentsOnly, func(root *os.Root, path string) error {
					limit := int64(maxPaperBody)
					if source.Representation == "pdf" {
						limit = maxPaperPDF
					}
					var err error
					data, err = readKnowledgeFile(root, path, limit)
					return err
				})
				return err
			})
			if err != nil {
				return nil, err
			}
			return data, nil
		},
	}
}

type knowledgeScope struct {
	research, directory *os.Root
	project             Project
	modules             moduleConfig
}

// The project revision records explicit grant and lifecycle changes. Module
// settings also include the current file's modification time to distinguish a
// settings edit that was reverted to the same bytes.
func (scope knowledgeScope) binding() (string, error) {
	directory, err := DirectoryIdentity(scope.directory)
	if err != nil {
		return "", fmt.Errorf("%w: %w", knowledge.ErrAccess, err)
	}
	var moduleTime int64
	settings, err := scope.research.Lstat(moduleSettingsFile)
	if err == nil {
		moduleTime = settings.ModTime().UnixNano()
	} else if !errors.Is(err, fs.ErrNotExist) {
		return "", fmt.Errorf("%w: %w", knowledge.ErrAccess, err)
	}
	return fmt.Sprintf("%d:%d:%d:%s:%d", directory.Device, directory.Inode,
		scope.project.Revision, scope.modules.revision, moduleTime), nil
}

func (s *Service) withKnowledgeScope(ctx context.Context, project string, use func(knowledgeScope) error) error {
	if err := checkKnowledgeWorkspace(ctx); err != nil {
		return fmt.Errorf("%w: %w", knowledge.ErrAccess, err)
	}
	d, ok := s.projects[project]
	if !ok || d.Archived || d.Trashed || d.Project.ConversationResetPending {
		return fmt.Errorf("%w: %w", knowledge.ErrAccess, fs.ErrPermission)
	}
	root, err := workspace.ManagedOpenDirectory(s.dir)
	if err != nil {
		return fmt.Errorf("%w: %w", knowledge.ErrAccess, err)
	}
	defer root.Close()
	identity, err := DirectoryIdentity(root)
	if err != nil || identity != s.knowledgeRootIdentity {
		return fmt.Errorf("%w: %w", knowledge.ErrAccess, fs.ErrPermission)
	}
	var directory *os.Root
	if d.Project.ManagedDirectory {
		directory, err = platformfs.OpenDirectoryAt(root, filepath.Join("workspaces", project))
	} else {
		directory, err = s.openProjectRoot(d)
	}
	if err != nil {
		return fmt.Errorf("%w: %w", knowledge.ErrAccess, err)
	}
	defer directory.Close()
	config, err := s.readModuleConfig(project)
	if err != nil {
		return fmt.Errorf("%w: %w", knowledge.ErrAccess, err)
	}
	if !config.effective("citation-graph", project) {
		return fmt.Errorf("%w: %w", knowledge.ErrAccess, fs.ErrPermission)
	}
	if use == nil {
		return nil
	}
	err = use(knowledgeScope{research: root, directory: directory, project: d.Project, modules: config})
	if checkErr := checkKnowledgeWorkspace(ctx); checkErr != nil {
		return fmt.Errorf("%w: %w", knowledge.ErrAccess, checkErr)
	}
	return err
}

func (s *Service) withKnowledgeSource(scope knowledgeScope, source knowledge.Source, documentsOnly bool, read func(*os.Root, string) error) (string, error) {
	if !fs.ValidPath(source.Path) || source.Path == "." ||
		strings.ContainsAny(source.Path, "\\:\x00") {
		return "", knowledge.ErrHidden
	}
	if source.Representation == "pdf" && !scope.modules.effective("pdf-reader", scope.project.ID) {
		return "", knowledge.ErrHidden
	}
	if documentsOnly && !knowledgeDocumentType(source) {
		return "", knowledge.ErrInvalid
	}
	top, rest, _ := strings.Cut(source.Path, "/")
	switch top {
	case "library":
		return s.withKnowledgePaperSource(scope, source, rest, read)
	case "workspaces":
		id, relative, _ := strings.Cut(rest, "/")
		if !scope.project.ManagedDirectory || id != scope.project.ID || relative == "" || source.PaperID != "" {
			return "", knowledge.ErrHidden
		}
		if documentsOnly && !workspace.VisibleProjectPath(relative) {
			return "", knowledge.ErrHidden
		}
		return "", withKnowledgeEvidence(scope.directory, relative, false, documentsOnly, read)
	default:
		return "", knowledge.ErrHidden
	}
}

func knowledgeDocumentType(source knowledge.Source) bool {
	ext := strings.ToLower(path.Ext(source.Path))
	return source.Representation == "markdown" && (ext == ".md" || ext == ".markdown") ||
		source.Representation == "pdf" && ext == ".pdf"
}

func (s *Service) withKnowledgePaperSource(scope knowledgeScope, source knowledge.Source, relative string, read func(*os.Root, string) error) (string, error) {
	folder, name, _ := strings.Cut(relative, "/")
	var id string
	switch source.Representation {
	case "pdf":
		if folder != "pdf" || !strings.HasSuffix(name, ".pdf") {
			return "", knowledge.ErrHidden
		}
		id = strings.TrimSuffix(name, ".pdf")
	case "markdown":
		if folder != "markdown" || !strings.HasSuffix(name, ".md") {
			return "", knowledge.ErrHidden
		}
		paperID, blob, _ := strings.Cut(strings.TrimSuffix(name, ".md"), "-")
		if !validID(blob) {
			return "", knowledge.ErrHidden
		}
		id = paperID
	default:
		return "", knowledge.ErrHidden
	}
	if !validID(id) || source.PaperID != "" && source.PaperID != id {
		return "", knowledge.ErrHidden
	}

	s.papers.mu.RLock()
	defer s.papers.mu.RUnlock()
	root, err := platformfs.OpenDirectoryAt(scope.research, "library")
	if err != nil {
		return "", fmt.Errorf("%w: %w", knowledge.ErrAccess, err)
	}
	defer root.Close()
	identity, err := DirectoryIdentity(root)
	if err != nil || identity != s.papers.dirIdentity {
		return "", fmt.Errorf("%w: %w", knowledge.ErrAccess, fs.ErrPermission)
	}
	// Grant changes made to the library record on disk apply immediately.
	record, err := readKnowledgeFile(root, "records/"+id+".json", maxPaperBody)
	if errors.Is(err, fs.ErrNotExist) {
		return "", knowledge.ErrHidden
	}
	if err != nil {
		return "", fmt.Errorf("%w: %w", knowledge.ErrAccess, err)
	}
	paper, err := decodePaperRecord(id, record)
	if err != nil {
		return "", fmt.Errorf("%w: %w", knowledge.ErrAccess, err)
	}
	if !slices.Contains(paper.ProjectIDs, scope.project.ID) {
		return "", knowledge.ErrHidden
	}
	obsolete := !paper.HasPDF
	if source.Representation == "markdown" {
		if paper.Markdown != nil && !paper.Markdown.valid() {
			return "", knowledge.ErrHidden
		}
		obsolete = paper.Markdown == nil || name != paper.ID+"-"+paper.Markdown.BlobID+".md"
	}
	if err := withKnowledgeEvidence(root, relative, obsolete, false, read); err != nil {
		return "", err
	}
	// Library writes advance this revision when they change membership.
	return "paper:" + paper.ID + ":" + strconv.Itoa(paper.Revision), nil
}

func withKnowledgeEvidence(root *os.Root, path string, obsolete, documentsOnly bool, read func(*os.Root, string) error) error {
	parent, name, err := knowledgeEvidenceParent(root, path, documentsOnly)
	if parent != nil {
		defer parent.Close()
	}
	// A replaced Markdown body uses a new path. Retain the missing warning
	// for a prior reference to this paper while withholding unregistered files.
	if obsolete && !errors.Is(err, fs.ErrNotExist) {
		return knowledge.ErrHidden
	}
	if err != nil {
		if read == nil && !errors.Is(err, knowledge.ErrHidden) {
			return nil
		}
		return err
	}
	if read == nil {
		return nil
	}
	if err := read(parent, name); err != nil {
		if info, checkErr := parent.Lstat(name); checkErr == nil && platformfs.IsLink(info) {
			return knowledge.ErrHidden
		}
		return err
	}
	return nil
}

// Each lookup is relative to a pinned directory. Inspect links explicitly
// to distinguish denied paths from an authorized but unreadable file.
func knowledgeEvidenceParent(root *os.Root, path string, documentsOnly bool) (*os.Root, string, error) {
	parent, err := root.OpenRoot(".")
	if err != nil {
		return nil, "", err
	}
	for {
		name, remaining, more := strings.Cut(path, "/")
		if !platformfs.ValidName(name) {
			parent.Close()
			return nil, "", knowledge.ErrHidden
		}
		info, err := parent.Lstat(name)
		if err != nil {
			parent.Close()
			return nil, "", err
		}
		if platformfs.IsLink(info) {
			parent.Close()
			return nil, "", knowledge.ErrHidden
		}
		if !more {
			return parent, name, nil
		}
		next, err := platformfs.OpenDirectoryAt(parent, name)
		if err != nil {
			if info, checkErr := parent.Lstat(name); checkErr == nil && platformfs.IsLink(info) {
				err = knowledge.ErrHidden
			}
			parent.Close()
			return nil, "", err
		}
		if documentsOnly && workspace.HasWorkspaceMarker(next, ".") {
			next.Close()
			parent.Close()
			return nil, "", knowledge.ErrHidden
		}
		parent.Close()
		parent, path = next, remaining
	}
}

func readKnowledgeFile(root *os.Root, path string, limit int64) ([]byte, error) {
	file, err := platformfs.OpenFile(root, path, os.O_RDONLY, 0)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, errors.New("knowledge source exceeds the supported file size")
	}
	return data, nil
}
