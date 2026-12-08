# ADR-0009: Store reviewed claims and relations as versioned research records

## Status

Accepted. Issue #80 records the KNOW-001 decision for Epic #82. Issue #81 owns the production implementation after the accepted decision lands on main. [RFC-0001](../rfcs/RFC-0001-knowledge-architecture.md)

## Context

AI Lab and Roundtable output can already be reviewed into a Wiki note or task. The claim checker identifies Markdown lines and citation markers, and the project graph derives links from research records. Researchers also need to carry a particular scientific statement and its conditions between authorized projects, inspect the revision a person accepted, and see when its cited source has changed. [Reviewed writeback](../../internal/research/reviews.go) · [Claim checker](../../internal/research/workflow_claims.go) · [Project graph](../../internal/research/graph.go)

## Decision

- **Use readable primary records.** Store one `claim` as Markdown with YAML frontmatter and each `related` or `supports` relation as a separate YAML mapping. Both require `schema_version: 1` and a stable record UUID. Bind a relation to both endpoint UUIDs and their reviewed payload digests. Repeated extraction can suggest a duplicate. The researcher decides whether to keep a distinct claim. [Record contract](../rfcs/RFC-0001-knowledge-v1-review-and-recovery.md#record-ownership-and-identity)
- **Bind a review to the statement and its evidence.** Start from a draft and record the human decision on the exact payload. Compute SHA-256 over RFC 8785 canonical JSON using the restricted YAML subset. Atoms cover frontmatter and the exact Markdown body. Relations cover their mapping. Both exclude the top-level review envelope. Every supporting source must have a valid 1-based physical PDF page or inclusive 1-based UTF-8 Markdown line range and a matching SHA-256 of the exact source bytes. Quotes are optional. Equation-only locators are deferred. [Review digest](../rfcs/RFC-0001-knowledge-v1-review-and-recovery.md#review-digest) · [Source locators](../rfcs/RFC-0001-knowledge-v1-review-and-recovery.md#evidence-and-source-health)
- **Keep attribution, approval and source health independent.** `claim_origin` distinguishes `source_statement` from `inference`. Review status distinguishes `draft`, `accepted`, `needs_re_review` and `archived`. Evaluate `fresh`, `changed`, `missing`, `unreadable` or `invalidLocator` for each source. If a PDF changes after acceptance, retain the reviewed revision and show the change wherever its support is referenced. [Review states](../rfcs/RFC-0001-knowledge-v1-review-and-recovery.md#drafts-review-and-revisions)
- **Preserve accepted history and recover interrupted saves.** Under the active Research Root, keep primaries in `knowledge/atoms/` and `knowledge/relations/` and archived primaries in `knowledge/archive/`. Compare exact on-disk byte digests on update and require absence on create. Stage old and proposed bytes under `.sci-station/knowledge/recovery/<op-uuid>/` and durably record each acceptance in `knowledge/history/<record-uuid>/<rev-uuid>.yaml` before publishing the primary. Reconcile failures explicitly. Only approved, user-triggered cleanup can remove resolved recovery copies, and immutable history survives it. [Save and recovery order](../rfcs/RFC-0001-knowledge-v1-review-and-recovery.md#save-conflicts-accepted-history-and-recovery)
- **Derive the graph under current permissions.** Require `platformfs` containment and symlink checks and recheck the active workspace, enabled modules and applicable project grant at file access. Project only active, reviewed primaries with matching payloads and links to matching, visible endpoints. Carry source-health warnings through queries. Rebuilds never rewrite primary records or cited sources. [Permissions and projection](../rfcs/RFC-0001-knowledge-v1-review-and-recovery.md#permissions-archive-and-graph-projection)

## Alternatives

A SQLite-only store would simplify transactions across records but make claims harder to inspect and share as files. Using graph nodes as primary records would couple accepted scientific judgments to a rebuildable index. Automatic acceptance and destructive deduplication would lose the distinction between a source's statement and a researcher's interpretation under different conditions.

## Consequences

A claim can survive a rename, archive or index rebuild with its identity and acceptance history intact. Existing notes, tasks and project graph relations keep their formats. Explicit import copies a selection into a draft. External editors can race the last byte check, so recovery requires disk space and may require a user to resolve competing revisions. Corrupt or unsupported records must remain available for recovery. [Compatibility and rollback](../rfcs/RFC-0001-knowledge-v1-review-and-recovery.md#compatibility-and-rollback)

## Validation

#80 verifies the decision documents and governance checks. For #81, require fixed canonicalization vectors for atoms and relations, source and endpoint changes between review and save, refused writes, external-edit conflicts, interruption after history creation, and reopen and cleanup without history loss. Test revoked grants, workspace switching, symlink rejection, archive/restore and byte-identical source files after graph rebuild. Preserve the existing graph behavior covered by `TestProjectGraphKeepsOccurrencesAndRebuildsOffline` and `TestGraphWorkflowChecksAcceptedArtifactsAndFeedsDashboard`. The V1 workflow needs its own Go, Node and native verification. [Existing graph tests](../../internal/research/graph_test.go) · [Workflow tests](../../internal/research/graph_workflow_test.go) · [Implementation acceptance criteria](../rfcs/RFC-0001-knowledge-v1-review-and-recovery.md#validation-for-issue-81)

## References

- [KNOW-001](../BACKLOG.md#know-001--knowledge-architecture-v1) · [Decision issue #80](https://github.com/Funyday-k/Sci-Station/issues/80) · [Epic #82](https://github.com/Funyday-k/Sci-Station/issues/82)
- [Implementation issue #81](https://github.com/Funyday-k/Sci-Station/issues/81) · [Versioning policy](../VERSIONING.md) · [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785.html)
