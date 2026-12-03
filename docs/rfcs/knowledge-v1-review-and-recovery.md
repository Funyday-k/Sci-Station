# Knowledge Architecture V1: Review and recovery

- Status: Accepted with [RFC-0001](RFC-0001-knowledge-architecture.md) and [ADR-0009](../architecture/ADR-0009-knowledge-architecture-v1.md).
- Requirement: [KNOW-001](../BACKLOG.md#know-001--knowledge-architecture-v1) · [Decision #80](https://github.com/Funyday-k/Sci-Station/issues/80) · [Implementation #81](https://github.com/Funyday-k/Sci-Station/issues/81)
- Design history: [draft PR #12](https://github.com/Funyday-k/Sci-Station/pull/12).

## Record ownership and identity

These are requirements for the Go repository in #81. Store one UTF-8 Markdown file with YAML frontmatter per atom under `knowledge/atoms/` and one YAML mapping per relation under `knowledge/relations/`. All paths in this contract are relative to the active research service's root, `<desktop workspace>/research`. Create directories only when the user explicitly stages or saves a record. A missing collection is empty. Failure to read an existing collection is an error.

| Record | Fields |
| --- | --- |
| Both | Require the top-level integer `schema_version: 1`, a stable UUID `id`, `provenance` recording manual or model origin and available tool/model identifiers, and quoted UTC timestamps `created_at` and `updated_at`. Exclude credentials and private model reasoning. |
| Atom | `kind: claim`, `title`, optional list of string `aliases`, `claim_origin` and a list of `sources`. The Markdown body carries the claim text and its conditions. |
| Relation | `type` is `related` or `supports`. The `source` and `target` mappings each contain the endpoint atom's `id` and reviewed `payload_sha256`. For `supports`, the source claim supports the target claim. Record the relation's own provenance and review. |
| Acceptance metadata | Assign a new UUID `revision_id` and, after first acceptance, `parent_revision_id` before presenting the proposed revision. The top-level `review` envelope records the reviewer, acceptance action, time and `payload_sha256`. History retains that envelope for the revision. |

Titles, filenames, citation keys and aliases aid lookup. Two files claiming the same UUID are a load conflict. Ambiguous aliases yield a candidate list for user selection. Repeat extraction may suggest duplicates from text and source identity. The user can discard a draft or keep a distinct claim with different conditions. V1 has no destructive merge or redirects. Renaming a file preserves its UUID and review.

## Evidence and source health

Each source entry records `representation` (`pdf` or `markdown`), a Research Root-relative `path`, the `sha256` of the **entire source file's exact bytes**, a `locator` mapping, optional `quote`, and `paper_id` when available. A converted Markdown file has its own byte digest and line numbers. An external URL does not qualify as local evidence.

| Representation | Locator |
| --- | --- |
| PDF | `page` is a 1-based physical page index in the hashed PDF. An optional printed page label and quote help the reviewer find the passage. |
| UTF-8 Markdown | `start_line` and `end_line` are 1-based and inclusive, with start ≤ end. LF and CRLF each count as one line break. A final terminator adds no addressable line. Preserve the original line endings when hashing. An optional heading gives context. |

Reject out-of-bounds anchors. Sections, equation labels, character offsets and URL fragments alone are outside V1. A quoted equation must still carry a supported page or line anchor.

Evaluate health for **each authorized reference** against the current local source. A missing file is `missing`. A file that cannot be read is `unreadable`. If the bytes can be read, compare their SHA-256 first. A mismatch is `changed`. On matching bytes, a locator that cannot resolve against the declared representation is `invalidLocator`, and a valid locator is `fresh`. A changed file cannot silently acquire a new anchor. Loss of authorization stops access and suppresses protected content.

## Drafts, review and revisions

`claim_origin` answers whose statement the claim expresses. Use `source_statement` for a statement attributed to the source and `inference` for a reader's or model's inference. Either can be drafted manually or by a model. Provenance records who or what produced the draft. Acceptance records the human decision on its wording, conditions and evidence.

| Effective review status | Rule |
| --- | --- |
| `draft` | Manual selections and machine extractions start here. The record has no published acceptance yet. |
| `accepted` | The primary's canonical payload matches its published review in immutable history. A change to a reviewed endpoint digest invalidates a relation's review. An unavailable endpoint suspends projection until the digest can be checked again. |
| `needs_re_review` | A previously reviewed payload has changed, or a relation's endpoint has a different payload digest. A new human decision is required to publish the revised claim or link. |
| `archived` | The primary is in `knowledge/archive/`. Its history remains readable with the same grants. Restore reevaluates the applicable review. |

Determine the status from the primary, its location and its review history. A change in evaluated source health leaves the historical approval intact. For example, an unedited accepted claim can have a `changed` source. Show that warning wherever the claim is projected. To update its supporting reference the user must review and accept a new revision. A fresh reference establishes that the cited location is available, while the reviewer judges scientific support.

For claim acceptance and re-review, require at least one supporting reference and verify that **every** attached reference is fresh, readable and locator-valid both during review and immediately before persistence. Resolve or remove unavailable references from the proposal. For relation acceptance, present the type, the two accepted endpoints and the exact payload digests being linked. Recheck both before persistence. Reviewing a relation cannot accept an endpoint. Rejecting a proposal publishes no accepted record. App-owned reviewed writes use the original operation ID, revision and approval. Direct CLI edits remain subject to the selected CLI's permission policy.

### Review digest

1. Parse one YAML 1.2 mapping. Allow nested mappings with unique string keys, arrays, Unicode strings, the JSON literals `true`, `false`, `null` and decimal integers in the inclusive range −(2⁵³−1) to 2⁵³−1. Require JSON integer spelling (`-?(0|[1-9][0-9]*)`), and parse and range-check integers before any floating-point conversion. Quote timestamps and scientific decimals. Reject duplicate or non-string keys, explicit tags, aliases, merge keys, implicit timestamps, non-finite numbers, decimal/exponent numbers, other numeric spellings (such as `0x10`), out-of-range integers and invalid Unicode. Unknown fields within the subset must round-trip, including nested values. Malformed input, missing required fields, unsupported versions and unknown kinds or relation types block writes to the record.
2. For an atom, delimit frontmatter with opening and closing `---` lines. Use the object with members `frontmatter` (the entire mapping after removing its top-level `review`) and `body` (the exact UTF-8 text after the closing delimiter line, including all subsequent line endings). For a relation, use its entire mapping after removing its top-level `review`, with no wrapper or body. Keep unknown supported fields, ordered arrays, version, revision metadata, provenance and all source or endpoint digests. Evaluated health, effective review status and graph indexes are derived outside the payload.
3. Serialize with RFC 8785 JCS and compute SHA-256 over the resulting UTF-8 bytes. Preserve Unicode without normalization and preserve LF and CRLF in the decoded body. Timestamps, revision and parent IDs, and all other writer-supplied payload fields must be final at preview. Add the review envelope after approval, reparse the prepared primary bytes and verify their payload digest. If it differs, present the changed payload for renewed review. [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785.html)
4. Before enabling writes, #81 must supply fixed test vectors with input records, expected canonical UTF-8 bytes and SHA-256 digests, or an expected rejection. Cover **both** payload shapes, reordered keys (including UTF-16 key ordering), composed and decomposed Unicode, escaped strings, safe integer boundaries and overflow, LF/CRLF and a final newline, array order and unknown nested fields. Vary only the envelope to confirm digest stability. Vary the source locator or either endpoint digest to confirm the digest changes.

## Save conflicts, accepted history and recovery

1. **Load and compare.** Return a concurrency token computed from the exact primary file bytes on disk. On update, reread the target and compare a new SHA-256 with the loaded token. Creation requires absence. Even a formatting-only external edit can cause this conflict. A digest written in frontmatter or a timestamp cannot authorize overwrite. Keep both the current file and the user's proposal available. A merge requires reload and explicit review of the merged payload.
2. **Stage recovery.** Before replacing the primary, durably store the operation under `.sci-station/knowledge/recovery/<op-uuid>/` with its intended target, expected byte digest or expected absence, observed old bytes when present, and prepared new bytes. Insufficient space or failed preparation leaves the primary intact.
3. **Preserve acceptance.** For each accepted atom or relation, durably create `knowledge/history/<record-uuid>/<rev-uuid>.yaml` before publishing the primary. Store record kind and UUID, revision UUID, parent UUID when present, exact accepted primary bytes encoded losslessly, their byte digest, the reviewed payload digest and the reviewer envelope. Never replace an existing revision with different content. Divergent accepted proposals retain their own revision IDs and parent links for explicit resolution.
4. **Publish.** Recheck authority, the target byte token (or absence), and the evidence and endpoint checks applicable to the decision. Atomically replace a single primary or create it without clobbering another file. The published primary identifies the current revision. A staged history entry alone cannot advance that pointer or enter the graph. Detect post-write mismatches when possible. An application lock serializes cooperating calls, but an external writer can race the last check. Multiple files do not form an atomic transaction.
5. **Verify the published review.** Check the referenced history entry's record and revision IDs, parent link, reviewer envelope, byte digest of its saved bytes, and canonical payload digest of those bytes. Missing or inconsistent history is an integrity error. To apply that approval to the current primary, require the same review envelope and recompute the primary's canonical digest. Changed wording needs re-review. YAML formatting alone can change the file's byte digest while leaving its review valid.
6. **Reconcile and clean up.** A failed replacement retains recovery copies and any prepared history. After interruption or a lost response, match the retained operation ID, workspace, target and proposed revision. If the published primary matches the staged bytes and any required acceptance history verifies, return the published result without repeating the write. Refuse reuse of a retained operation ID for a different proposal. If publication is uncertain, keep the operation unresolved until the user inspects it and chooses to keep the current file or review a replacement under current grants. Staging alone cannot authorize replay. Retain recovery files without automatic expiration. User-triggered cleanup previews affected operations, revisions and disk use, requires normal write approval, and refuses unresolved operations. Cleanup never removes immutable accepted history. V1 has no permanent history deletion.

## Permissions, archive and graph projection

The Go repository must check the active workspace identity, enabled modules and applicable project/directory grant at the point of each access. Use the host's managed filesystem operations backed by `platformfs` to enforce containment and reject symlink traversal, including parent components and the target. Apply these checks to evidence, record scans, writes, archive/restore, history, recovery and cleanup. Cancel pending work and approvals on a workspace switch or grant loss. [Managed filesystem primitives](../../internal/platformfs) · [Project directory access](../../internal/research/project_directories.go) · [Research modules](../../internal/research/modules.go)

For cross-project reuse, resolve each source against the requesting project's current library access and directory grants. If a source is outside that scope, withhold the claim and incident relations, including body, locators and identifying query results. An authorized path whose file has disappeared can still report `missing`. Direct lookups, graph results and Agent queries must apply the current scope even when serving a previously complete projection. [Existing workflow source checks](../../internal/research/workflow_evidence.go)

Archive moves a primary to `knowledge/archive/` and retains its identity and history. If an endpoint is archived or missing, its incident relations remain recoverable but inactive. Restore checks UUID conflicts, review applicability, endpoint availability and endpoint digests before returning a record to the projection. A changed endpoint requires renewed relation review even after that atom is accepted again.

Build the Knowledge projection from current, authorized, active primaries whose review digest matches their current canonical payload. Include a relation only when both endpoints are projected and match the relation's reviewed endpoint digests. Report current source health alongside each claim. Keep drafts and edited records in the review workflow. On a partial or corrupt scan report failure and preserve the last complete projection within its authorized scope. Never rewrite primary records, cited source files, history or recovery data during rebuild. Authorized Agent queries return record identity, reviewed revision, source references, health and unresolved ambiguities.

## Compatibility and rollback

Existing papers, Wiki pages, project notes, tasks and manual graph relations retain their formats. Explicit import copies selected material into a draft, records its origin and preserves the original. Opening an existing workspace performs no conversion. For rollback, retain a verified copy of the research root, including its history and unresolved recovery operations. Reopen a compatible pre-change copy with the older build and preserve the newer copy for recovery with its matching version.

## Validation for Issue #81

These are implementation acceptance tests. #80 records the design.

- Round-trip both record types and unknown nested fields. Run the canonicalization vectors above. Reject unsupported input without overwriting it. Check UUID stability on rename, duplicate UUID conflicts, alias ambiguity and repeat extraction without merging.
- Exercise page/line boundaries, changed bytes, missing and unreadable files, invalid locators, and an evidence change between preview and save. Rejecting review must publish nothing. Editing a reviewed field invalidates its review. Accepting a revised endpoint must not reactivate an old relation.
- Use isolated roots for create collisions, forged frontmatter hashes or review envelopes, mismatched history pointers, formatting-only edits, concurrent saves and injected external edits before and after the last byte check. Exercise failed staging, failed replacement after durable history creation, lost responses, idempotent retry, interruption and normal desktop reopen. Verify that an unpublished revision stays out of the graph.
- Check archive/rename/restore, missing endpoints, conflicts on restore and immutable history after recovery cleanup. Verify cleanup requires a user decision and refuses unresolved operations. Hash the inputs before and after a graph rebuild. A failed partial scan must preserve the previous complete projection.
- Exercise module disablement, workspace switching, revoked project grants, symlink paths and authorized cross-project reuse. Check graph and Agent queries for source-health warnings and enforcement of the caller's scope.
- Verify isolated Go race and Node suites and exercise the selected-statement workflow through acceptance, edit, re-review and archive. Apply the project's design-first mockup sign-off before implementing the UI. [Issue #81](https://github.com/Funyday-k/Sci-Station/issues/81) · [UI design workflow](../UI-DESIGN-SYSTEM.md)
