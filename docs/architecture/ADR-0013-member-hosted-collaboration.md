# ADR-0013 — Member-hosted research collaboration

## Status

**Proposed — agreed in principle by the maintainer, pending merge of the decision PR.** This record covers the two decisions in [RFC-0010](../rfcs/RFC-0010-member-hosted-collaboration.md) under [PLAT-001](../BACKLOG.md#plat-001--research-workbench). The decisions take effect only when the decision PR merges. Record its actual link in both documents on merge. No implementation, deployment or UI change is authorized here.

## Context

A research group needs real-time editing and presence on macOS and Windows without deploying a permanent server. A member's desktop temporarily holds the primary copy. A browser may open the application or guide installation. A host failure must not create competing owners or turn unconfirmed drafts into team records.

The [current note writer](../../internal/research/notes.go) updates an entire record. [Paper templates](../../internal/research/wiki_template.go) put YAML and internal paths in its body. [Roundtable reviews](../../internal/research/reviews.go) can append links and advance the same revision. The exact text shared and the authority to preserve a local copy both need explicit limits.

## Decision

### 1. Share one reviewed Wiki body after React editing parity

Limit persistent coediting to the complete raw Markdown of **one project Wiki `Note.body`**. Before sending any text, make normally folded YAML frontmatter and internal link targets, including `/reader` and `/studio`, visible to the host. Validate the initial body and require confirmation of the exact revision, source and audience. Review the current snapshot before disclosing it to anyone outside that audience. Do not share other record fields or grant access to linked resources. Presence lasts only for the session.

Apply [ADR-0011 guardrail 3](ADR-0011-research-module-and-plugin-boundaries.md#2-render-new-plugin-ui-only-in-react). Before implementing shared editing, verify single-user editing, saving, draft protection and stale-revision comparison and recovery in React on **both macOS and Windows**. PDF conversion is independent. Preserve Classic compatibility without adding collaboration mechanisms.

Only the current host may acknowledge durable batches. Separate the shared edit frontier from the whole-note revision. Pause on competing local or Roundtable writes, external changes, archive or changed access. Preserve both states and recheck authority and the reviewed source before resuming. Never silently share the competing write.

If the merged UTF-8 body exceeds **2 MiB** or fails [Wiki frontmatter validation](../../internal/research/wiki_frontmatter.go), tell **all online participants** that saving is blocked and why. Keep pending edits recoverable for correction across interruption and reconnection. Keep the prior confirmed state unchanged. Do not acknowledge the invalid batch, report it saved or issue a credential for it. Revalidate and commit the corrected result before confirming it.

### 2. Preserve authorized snapshots without transferring ownership

The host retains the primary copy on normal closure. On unexpected loss, wait for recovery. Only explicit transfer to an authorized successor can change the writer. Retire the original writer durably before the successor activates. Uncertain ownership blocks authoritative writes. Neither a timeout nor a vote can elect a host.

- **User permission.** An explicit switch per member in the session allows saving a confirmed snapshot as an independent note while offline. It defaults to off. The host can enable or revoke it at any time. Invitations, read access, edit access and cached data grant no such right.
- **Snapshot credential.** At each confirmed synchronization the host automatically issues each currently authorized member a verifiable credential bound to `(session, document, host_epoch, member, frontier, content_hash)`. Cover the exact confirmed body. No per-edit approval is required. An acknowledgement alone cannot authorize a copy.
- **Revocation.** Stop issuance on revocation. Reject a revoked grant even if a credential arrives late. A new grant can bind the same six values. Deny any credential that cannot be verifiably tied to the applicable grant. An offline device cannot detect unseen revocations. Keep this permission off where every export requires current online verification.
- **Independent copy.** After permanent host loss, require the [fail-closed checks](../rfcs/RFC-0010-member-hosted-collaboration.md#fail-closed-checks) and the member's explicit confirmation of the snapshot, age, possible missing work and destination. Recheck before writing. Save only the verified, confirmed body under a new local note ID and revision sequence. Keep provenance local and pending drafts separate. Inherit no host authority, membership, grants or invitations. Never merge back automatically if the host returns.

## Alternatives

Sharing complete project records expands disclosure. Filtering the Markdown before synchronization complicates faithful recovery. Requiring a live host for every copy can strand confirmed work. Treating cached text as sufficient authority defeats the separate permission. Automatic takeover risks two authoritative writers during a network partition.

## Consequences

A group can preserve an authorized historical copy while the original session remains unavailable. Later work may be missing. Revocation cannot recall plaintext already delivered. A grant may remain usable on an offline device until revocation is learned or an applicable expiry is reached. The CRDT library, journal implementation, transport and any relay service remain open.

## Validation

Apply the [RFC-0010 acceptance cases](../rfcs/RFC-0010-member-hosted-collaboration.md#validation-and-rollout) with real desktops in both host roles. Verify source visibility, concurrent edits, presence, blocked persistence and repair, competing writes, crash recovery, interrupted transfers, reordered receipts and credentials, revocation and regrant. A credential for frontier 20 must fail at 21 even with identical text. Recover the original host after an independent save and verify the histories remain separate.

Existing single-user regressions include [`TestWikiFrontmatterParsesLegacySemanticsAndPreservesRawBytes`](../../internal/research/wiki_tools_test.go), [`TestWikiRecordExtensionsAndFailedMove`](../../internal/research/wiki_test.go) and [`TestReviewDecisionTransactions`](../../internal/research/reviews_test.go). Cross-device acceptance remains pending.

## References

- [RFC-0010 · Member-hosted research collaboration](../rfcs/RFC-0010-member-hosted-collaboration.md)
- [ADR-0011 · Research module and plugin boundaries](ADR-0011-research-module-and-plugin-boundaries.md)
- [Local workspace ownership and recovery](../workspaces.md)
