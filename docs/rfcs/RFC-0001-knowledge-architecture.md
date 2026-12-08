# RFC-0001: Knowledge Architecture V1

- Status: Accepted
- Requirement: [KNOW-001](../BACKLOG.md#know-001--knowledge-architecture-v1) · [Issue #80](https://github.com/Funyday-k/Sci-Station/issues/80) · [Epic #82](https://github.com/Funyday-k/Sci-Station/issues/82)
- Decision: [ADR-0009](../architecture/ADR-0009-knowledge-architecture-v1.md). Decision PR pending.
- Implementation: [Issue #81](https://github.com/Funyday-k/Sci-Station/issues/81) owns the production repository, review workflow and graph integration.

## Problem and acceptance criteria

A researcher should be able to select a statement from a paper note, AI Lab result or Roundtable outcome, review its wording and conditions against a local source, and reuse the accepted claim across authorized projects. A reader must be able to distinguish a statement attributed to the source from a reader's or model's inference, identify the accepted revision and see whether the cited passage is still available. Human review determines whether the passage supports the claim. [READ-001](../BACKLOG.md#read-001--source-backed-paper-reading-and-reviewed-writeback)

Today `WorkflowClaims` extracts Markdown lines and citation markers. Its SHA-256 digest covers normalized claim text. The project graph derives links from papers, Wiki notes, tasks and evidence, and includes existing manual project relations. Neither mechanism stores a separately reviewed claim revision. [Claim extraction](../../internal/research/workflow_claims.go) · [Project graph](../../internal/research/graph.go) · [Artifact checks](../../internal/research/graph_workflow_artifacts.go)

## Accepted design and boundaries

| Decision | V1 contract |
| --- | --- |
| Primary records | A `claim` atom is a UTF-8 Markdown file with YAML frontmatter and a body containing the statement and its conditions. A relation is a separate YAML mapping of type `related` or `supports`, with both endpoint UUIDs and their reviewed payload digests. Both formats require the top-level integer `schema_version: 1`. A record UUID survives renames and revisions. |
| Evidence | Each supporting reference identifies a local representation, Research Root-relative path, SHA-256 of the exact source bytes, and paper ID when available. A PDF locator is a 1-based physical page with an optional quote. A UTF-8 Markdown locator is an inclusive 1-based line range. A section, equation label or quote alone cannot anchor a V1 reference. |
| Origin, review and health | `claim_origin` is `source_statement` or `inference`. The effective review status is `draft`, `accepted`, `needs_re_review` or `archived`. Each source is evaluated separately as `fresh`, `changed`, `missing`, `unreadable` or `invalidLocator`. A changed source warns readers of an accepted revision and requires another review before its evidence can be updated. |
| Review digest | Compute SHA-256 over the UTF-8 output of RFC 8785 canonical JSON (JCS). For an atom encode the object with members `frontmatter` and `body`, preserving the exact decoded body including line endings. For a relation encode its mapping directly. Remove only the top-level `review` envelope from the record mapping. Include the version, revision metadata, endpoint digests where applicable and all unknown supported fields. |
| YAML subset | Require unique string keys and JSON-compatible values. Numeric scalars are limited to exact decimal integers from −(2⁵³−1) to 2⁵³−1, checked before floating-point conversion. Use strings for timestamps and decimal scientific values. Reject duplicate keys, tags, aliases, decimal/exponent numbers and out-of-range values. Before enabling writes, require canonical-byte and SHA-256 test vectors for key order, Unicode, integer boundaries, body line endings and unknown nested fields. |
| Review and resolution | Manual selection and extraction create drafts. A claim needs explicit review and at least one supporting source. Every supporting reference must be fresh and valid at review and again before save. Bind each relation to the reviewed revisions of both endpoints. A duplicate UUID blocks resolution, and an ambiguous alias returns candidates. Repeat extraction never merges records automatically. |

The [review and recovery contract](RFC-0001-knowledge-v1-review-and-recovery.md) specifies the record fields, review transitions and save order for #81. Its Go repository belongs in `internal/knowledge`. The Go host supplies workspace identity, project grants and review actions. The UI presents the proposed payload and records the researcher's decision.

## Storage, permissions and recovery

The Research Root for these paths is the research service directory inside the active desktop workspace (`<workspace>/research`). The desktop opener reserves the top-level `.sci-station` marker for legacy Swift roots. Opening an existing workspace creates no V1 directories. [Desktop service construction](../../internal/desktop/main.go) · [Workspace opener](../../internal/desktop/workspace_roots.go)

| Research Root-relative path | Contents |
| --- | --- |
| `knowledge/atoms/` | Unarchived claim Markdown records |
| `knowledge/relations/` | Unarchived relation YAML records |
| `knowledge/history/<record-uuid>/<rev-uuid>.yaml` | Immutable accepted revision with its parent, accepted primary bytes, byte and review digests, and reviewer action |
| `knowledge/archive/` | Archived primary records with their original identities |
| `.sci-station/knowledge/recovery/<op-uuid>/` | Durable staging of the target, expected byte digest or expected absence, and the observed and proposed bytes for a save |

At each file access, #81 must check the active workspace, enabled modules and applicable project/directory grant, and use `platformfs` containment and symlink checks on the path actually opened. This applies to primary records, source reads, history, projection, recovery and cleanup. Switching workspaces or losing the grant cancels pending access. A stored UUID, path or previous review grants no access in another project. [Filesystem primitives](../../internal/platformfs) · [Project grants](../../internal/research/project_directories.go)

An update compares the SHA-256 of the exact bytes loaded with a fresh digest of the on-disk target. Creation requires absence. On conflict preserve the proposal for explicit resolution and review the merged payload. Before replacing a primary, durably stage recovery bytes and, for acceptance, the immutable history entry. A failed replacement leaves the published revision current. Atomic replacement and application locks cannot close the race with an uncooperative external editor. On reopen, present interrupted operations for explicit reconciliation. Only user-triggered, approved cleanup can remove resolved recovery copies after a preview. Accepted history survives cleanup.

## Compatibility and graph projection

Existing paper, Wiki, task and project relation formats retain their current behavior. Explicit import copies a selection into a draft and preserves the original. V1 introduces no bulk migration, destructive atom merge or permanent history deletion. Archive preserves identities and leaves incident relations recoverable. Restore checks UUID conflicts and endpoint availability.

Rebuild the Knowledge projection from active, authorized primaries whose payloads match their recorded reviews. A projected relation also requires two projected endpoints matching the digests it reviewed. Carry source-health warnings on accepted claims. A partial or corrupt scan reports failure and preserves the last complete projection. Rebuilding must never rewrite source files, including atoms, relations or cited evidence.

## Alternatives and tradeoffs

SQLite-only storage would make multi-record transactions simpler but make individual claims harder to inspect and recover outside the app. Graph-only storage would tie the source of a scientific judgment to a rebuildable view. Readable primary records preserve portability at the cost of explicit conflict handling and recovery storage. Automatic acceptance or semantic merging could promote a model inference or erase a difference in conditions without a researcher's decision.

## Validation and rollout

#80 records the architecture. After the accepted RFC and ADR land on main, #81 must verify the codec, source checks, conflict and recovery paths in isolated roots before user-facing rollout. Its fixtures must cover refused review, archive/restore, unchanged input files after graph rebuild, workspace switching, grant loss and normal desktop reopen. UI implementation follows maintainer sign-off on the interactive mockup. The full failure and compatibility cases are in the [implementation validation requirements](RFC-0001-knowledge-v1-review-and-recovery.md#validation-for-issue-81).
