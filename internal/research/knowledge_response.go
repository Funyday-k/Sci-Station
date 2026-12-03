package research

import (
	"context"

	"scistation.local/desktop/internal/knowledge"
)

// KnowledgeResponseAccess tracks the source grants used by one synchronous
// request. Publish rechecks them while cooperating grant changes are excluded.
// Repository calls must finish before invoking publish.
func (s *Service) KnowledgeResponseAccess(ctx context.Context, project string) (access knowledge.Access, publish func(func()) error) {
	return s.knowledgeResponseAccess(ctx, project, false)
}

// KnowledgePassageResponseAccess only exposes supported document passages.
// It applies the same restricted scope again before serializing the response.
func (s *Service) KnowledgePassageResponseAccess(ctx context.Context, project string) (access knowledge.Access, publish func(func()) error) {
	return s.knowledgeResponseAccess(ctx, project, true)
}

func (s *Service) knowledgeResponseAccess(ctx context.Context, project string, documentsOnly bool) (access knowledge.Access, publish func(func()) error) {
	access = s.knowledgeAccess(ctx, project, documentsOnly)
	authorize, read := access.AuthorizeSource, access.ReadSource
	sources := make(map[knowledge.Source]struct{})
	access.AuthorizeSource = func(source knowledge.Source) error {
		if err := authorize(source); err != nil {
			return err
		}
		sources[source] = struct{}{}
		return nil
	}
	access.ReadSource = func(source knowledge.Source) ([]byte, error) {
		data, err := read(source)
		if err == nil {
			sources[source] = struct{}{}
		}
		return data, err
	}
	return access, func(write func()) error {
		s.mu.Lock()
		defer s.mu.Unlock()
		current := s.knowledgeAccessLocked(ctx, project, documentsOnly)
		if err := current.Check(); err != nil {
			return err
		}
		for source := range sources {
			if err := current.AuthorizeSource(source); err != nil {
				return err
			}
		}
		if err := checkKnowledgeWorkspace(ctx); err != nil {
			return err
		}
		write()
		return nil
	}
}

// PublishKnowledgeRebuild reports a successful rebuild under the same grants
// used by the graph response, including the sources of its projected records.
func (s *Service) PublishKnowledgeRebuild(ctx context.Context, project string, publish func(int)) error {
	return s.withKnowledgeProjection(ctx, project, func(projection *graphKnowledgeProjection) {
		publish(len(projection.nodes) + len(projection.edges))
	})
}
