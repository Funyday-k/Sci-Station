package research

import (
	"context"
	"errors"
	"maps"
	"slices"
	"strings"

	"scistation.local/desktop/internal/knowledge"
)

var errGraphKnowledgeProjection = errors.New("无法重建知识图谱，请核对知识记录及其审核历史")

type graphKnowledgeRevision struct {
	Status           string `json:"status"`
	RevisionID       string `json:"revisionId"`
	ParentRevisionID string `json:"parentRevisionId,omitempty"`
	PayloadSHA256    string `json:"payloadSha256"`
}

type graphKnowledgeSource struct {
	knowledge.Source
	Health string `json:"health"`
}

type graphKnowledgeClaim struct {
	graphKnowledgeRevision
	Origin  string                 `json:"claimOrigin"`
	Body    string                 `json:"body"`
	Sources []graphKnowledgeSource `json:"sources"`
}

type graphKnowledgeRelation struct {
	graphKnowledgeRevision
	ID                  string `json:"id"`
	SourcePayloadSHA256 string `json:"sourcePayloadSha256"`
	TargetPayloadSHA256 string `json:"targetPayloadSha256"`
}

type graphKnowledgeVersion struct{ id, digest, health string }

// A completed projection is immutable. Sharing it across requests is safe
// only after a complete scan has reverified the same scope and versions.
type graphKnowledgeProjection struct {
	binding string
	version []graphKnowledgeVersion
	nodes   map[string]graphNode
	edges   graphEdges
}

// RebuildKnowledgeProjection refreshes the same projection used by graph
// queries and reports the number of currently visible reviewed records.
func (s *Service) RebuildKnowledgeProjection(ctx context.Context, project string) (int, error) {
	var count int
	err := s.withKnowledgeProjection(ctx, project, func(projection *graphKnowledgeProjection) {
		count = len(projection.nodes) + len(projection.edges)
	})
	return count, err
}

func (s *Service) withGraphKnowledge(ctx context.Context, project string, nodes map[string]graphNode, edges graphEdges, reply func()) error {
	err := s.withKnowledgeProjection(ctx, project, func(projection *graphKnowledgeProjection) {
		maps.Copy(nodes, projection.nodes)
		maps.Copy(edges, projection.edges)
		reply()
	})
	if errors.Is(err, knowledge.ErrAccess) && ctx.Err() == nil {
		reply()
		return nil
	}
	return err
}

// Keep the repository snapshot pinned until the query has captured the
// authorized result. Acquire the research lock only after the scan's scope
// callbacks, in the same repository-to-research order as reviewed writes.
func (s *Service) withKnowledgeProjection(ctx context.Context, project string, use func(*graphKnowledgeProjection)) error {
	access := s.KnowledgeAccess(ctx, project)
	binding, err := access.Binding()
	if err != nil {
		return err
	}
	scanned := false
	err = s.knowledge.WithProjection(access, func(entries []knowledge.Entry) error {
		scanned = true
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.useKnowledgeProjectionLocked(ctx, project, binding, entries, use)
	})
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err == nil || scanned || errors.Is(err, knowledge.ErrAccess) {
		return err
	}
	if err := recheckGraphBinding(access, binding); err != nil {
		return err
	}
	return errGraphKnowledgeProjection
}

func (s *Service) useKnowledgeProjectionLocked(ctx context.Context, project, binding string, entries []knowledge.Entry, use func(*graphKnowledgeProjection)) error {
	access := s.knowledgeAccessLocked(ctx, project, false)
	if err := recheckGraphBinding(access, binding); err != nil {
		return err
	}
	visible, err := visibleGraphKnowledge(access, entries)
	if err != nil {
		return err
	}
	if err := recheckGraphBinding(access, binding); err != nil {
		return err
	}
	versions := make([]graphKnowledgeVersion, 0, len(visible))
	for _, entry := range visible {
		versions = append(versions, graphKnowledgeVersion{entry.Record.ID(), entry.PayloadSHA256, strings.Join(entry.Health, ",")})
	}
	projection := s.knowledgeProjections[project]
	if projection == nil || projection.binding != binding || !slices.Equal(projection.version, versions) {
		projection = buildKnowledgeGraph(binding, versions, visible)
		s.knowledgeProjections[project] = projection
	}
	use(projection)
	return ctx.Err()
}

func recheckGraphBinding(access knowledge.Access, binding string) error {
	current, err := access.Binding()
	if err != nil {
		return err
	}
	if current != binding {
		return knowledge.ErrAccess
	}
	return nil
}

func visibleGraphKnowledge(access knowledge.Access, entries []knowledge.Entry) ([]knowledge.Entry, error) {
	approved := map[string]string{}
	visible := make([]knowledge.Entry, 0, len(entries))
	for _, entry := range entries {
		record := entry.Record
		if !record.IsAtom() || entry.Status != "accepted" {
			continue
		}
		sources := record.Sources()
		allowed := true
		for _, src := range sources {
			err := access.AuthorizeSource(src)
			if errors.Is(err, knowledge.ErrHidden) {
				allowed = false
				break
			}
			if err != nil {
				return nil, err
			}
		}
		if allowed {
			approved[record.ID()] = entry.PayloadSHA256
			visible = append(visible, entry)
		}
	}
	for _, entry := range entries {
		record := entry.Record
		if record.IsAtom() || entry.Status != "accepted" {
			continue
		}
		from, fromDigest := graphKnowledgeEndpoint(record, "source")
		to, toDigest := graphKnowledgeEndpoint(record, "target")
		if approved[from] == fromDigest && approved[to] == toDigest {
			visible = append(visible, entry)
		}
	}
	return visible, nil
}

func buildKnowledgeGraph(binding string, version []graphKnowledgeVersion, entries []knowledge.Entry) *graphKnowledgeProjection {
	projection := &graphKnowledgeProjection{binding: binding, version: version, nodes: map[string]graphNode{}, edges: graphEdges{}}
	for _, entry := range entries {
		record := entry.Record
		if !record.IsAtom() {
			addReviewedGraphEdge(projection.edges, entry)
			continue
		}
		sources := record.Sources()
		references := make([]graphKnowledgeSource, 0, len(sources))
		for i, src := range sources {
			references = append(references, graphKnowledgeSource{Source: src, Health: entry.Health[i]})
		}
		id := record.ID()
		title, _ := record.Fields["title"].(string)
		origin, _ := record.Fields["claim_origin"].(string)
		projection.nodes[id] = graphNode{ID: id, Label: title, Kind: "claim", Knowledge: &graphKnowledgeClaim{
			graphKnowledgeRevision: approvedGraphRevision(entry),
			Origin:                 origin,
			Body:                   record.Body,
			Sources:                references,
		}}
	}
	return projection
}

func addReviewedGraphEdge(edges graphEdges, entry knowledge.Entry) {
	record := entry.Record
	from, fromDigest := graphKnowledgeEndpoint(record, "source")
	to, toDigest := graphKnowledgeEndpoint(record, "target")
	kind, _ := record.Fields["type"].(string)
	id := record.ID()
	edges[graphEdgeKey{source: from, target: to, kind: kind, id: id}] = &graphEdge{
		Source: from, Target: to, Kind: kind,
		Knowledge: &graphKnowledgeRelation{
			graphKnowledgeRevision: approvedGraphRevision(entry),
			ID:                     id,
			SourcePayloadSHA256:    fromDigest,
			TargetPayloadSHA256:    toDigest,
		},
	}
}

func approvedGraphRevision(entry knowledge.Entry) graphKnowledgeRevision {
	revision, _ := entry.Record.Fields["revision_id"].(string)
	parent, _ := entry.Record.Fields["parent_revision_id"].(string)
	return graphKnowledgeRevision{
		Status: entry.Status, RevisionID: revision, ParentRevisionID: parent, PayloadSHA256: entry.PayloadSHA256,
	}
}

func graphKnowledgeEndpoint(record knowledge.Record, side string) (string, string) {
	fields, _ := record.Fields[side].(map[string]any)
	id, _ := fields["id"].(string)
	digest, _ := fields["payload_sha256"].(string)
	return strings.ToLower(id), digest
}
