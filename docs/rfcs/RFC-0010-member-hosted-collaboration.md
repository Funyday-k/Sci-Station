# RFC-0010 — Member-hosted research collaboration

- Status: Proposed
- Requirement: [PLAT-001](../BACKLOG.md#plat-001--research-workbench)
- Maintainer review: Agreed in principle with the two decisions in [ADR-0013](../architecture/ADR-0013-member-hosted-collaboration.md).
- Decision PR: Pending merge. The decisions take effect on merge. Record the actual PR link here and in ADR-0013 at that time. No production or UI change is authorized by this review.

## Problem and acceptance criteria

A research group needs to edit one project Wiki note together and see who is online. A member's desktop hosts the session temporarily. The group can work without deploying a permanent server. This is the collaboration portion of [RFC-0008](RFC-0008-task-first-workbenches.md).

1. The first team release must support concurrent editing of the same paragraph and session presence on macOS and Windows. Members must be able to distinguish saved work from changes awaiting correction or confirmation.
2. Only the confirmed host can commit shared work. If that host is permanently lost, a member with prior permission for a specific confirmed snapshot may explicitly save its body as a new local note. The original session remains unavailable.

## Proposed design and boundaries

### One shared Wiki body

The only persistent content edited together is **the complete raw Markdown in `Note.body` of one explicitly selected project Wiki note**. The host confirms the exact source revision, contents and audience before the first transmission.

| Scope | Rule |
| --- | --- |
| Shared text | Preserve the reviewed text, including any YAML frontmatter, comments, quotations and literal link targets. Never silently strip, rewrite or follow a link. |
| Other note fields | Keep title, namespace, aliases, tags, evidence, paper and meeting associations local. Text that repeats those values inside the body is visible to recipients. |
| Other resources | Sharing a link grants no right to fetch its target. Do not send the project, files, PDFs, annotations, conversations, Roundtable records or credentials. |
| Presence | Show current session membership and liveness only to authorized participants. Clear presence on disconnect or expiry. Keep it out of note history and recovery copies. |

**Initial confirmation.** The [paper template](../../internal/research/wiki_template.go) writes metadata and internal paths into the body. [Roundtable review](../../internal/research/reviews.go) can append meeting and evidence links. [Classic Wiki](../../web/static/modules/research/wiki-forms.js) can collapse the YAML. Make the full source visible to the host at confirmation, including normally folded frontmatter and actual internal destinations such as `/reader` and `/studio`. A rendered preview or a link label alone is insufficient. If the full text cannot be reviewed, the host declines, or the source, authority or audience changes before release, send nothing. Require fresh confirmation of the exact content and recipients before proceeding.

Validate the initial body against the same size and frontmatter limits before sending it or issuing a credential. Leave an invalid source local for correction. A later recipient outside the confirmed audience requires the host to review the current snapshot and expanded audience before that recipient gets any text. An invitation or an offline-copy setting cannot expand the audience.

### React prerequisite

Apply [ADR-0011 guardrail 3](../architecture/ADR-0011-research-module-and-plugin-boundaries.md#2-render-new-plugin-ui-only-in-react) **before implementing shared editing**. The [React view](../../frontend/src/pages/research/ResearchPage.tsx) displays the selected note and the [React note type](../../frontend/src/bridge/research-api.ts) lacks `revision`. Classic already supports [saving with a revision](../../web/static/modules/research/wiki-forms.js) and [comparing a conflict while keeping the draft](../../web/static/modules/research/wiki.js).

Require evidence on **both macOS and Windows** that a single user can edit, save, reopen, retain unsaved work on navigation or failure, compare a stale draft with the saved version and deliberately retry in React. Revalidate the selected note on refresh, archive, workspace or project change and access loss. Never write a draft into a different scope. PDF conversion does not gate this work. Keep Classic compatible without adding collaboration mechanisms. This prerequisite authorizes no editor migration or new UI.

### Session ownership

| Situation | Agreed behavior |
| --- | --- |
| Join | macOS and Windows desktop clients support full coediting. The browser guides installation or opens the app. An invitation does not make personal material available. |
| Work together | Keep the audience and shared content distinct from each member's personal material. Check membership and authority for subscriptions, edits and retries. Online presence is separate from document history. |
| End normally | The host device keeps the primary copy by default. Other members do not become owners merely because the session ends. |
| Transfer intentionally | Only an explicit transfer to another authorized member can move the primary copy. Do not allow two devices to accept authoritative writes. |
| Lose the host unexpectedly | Wait for the original host to recover. No automatic election, takeover or silent branch. Unacknowledged changes cannot be presented as delivered. |
| Recover | Recheck the authoritative host, rights, source revision and outstanding work. Preserve private drafts and the user's previous working context. |

The [Alma team reference](https://alma.now/docs/zh/features/team) informs the distinction between personal material and intentional sharing. It does not decide Sci-Station's networking or hosting implementation.

### Write order and conflict boundary

The [current service](../../internal/research/notes.go) replaces the whole body. Its [revision checks](../../internal/research/service_http.go) return 428 for a missing revision and 409 for a stale one. Repeated whole-body PATCH requests cannot merge simultaneous edits. Keep these two progress measures separate.

- **Note revision** tracks the entire local record. A move, metadata edit or archive can advance it without changing the text.
- **Confirmed frontier** identifies the set of shared edits the host has durably accepted. Concurrent edits can start from different earlier frontiers. A rendered change, a pending edit or a WebView closing cannot advance it.

The desktop host service owns membership checks, the authoritative writer, the durable journal and acknowledgements.

1. Privately bind the current workspace, project, note ID and reviewed revision to a session-scoped document ID. Send only the approved body and essential session data.
2. Bind each bounded update to the session, document, host epoch, member session, operation ID and causal dependencies. Authenticate the actor independently. Check current membership, edit rights, epoch and operation identity on admission and again before commit. Reject a stale epoch. A retry may recover an existing receipt only for the same authorized sender and identical payload.
3. Wait for missing dependencies. Merge concurrent text edits and validate the entire resulting body under the rules below. A member may see an optimistic draft while the change is pending.
4. Prepare the validated batch and its operation receipt in the durable journal. Under the project writer recheck the workspace, project and note, grants, expected record revision and [disk snapshot](../../internal/research/service.go). Commit the body and advance the note revision once per batch. Finalize the receipt with the resulting revision and frontier before acknowledging or broadcasting a confirmed state. Hold no project lock across a network wait.
5. After interruption, compare the durable input and expected result with the actual project record. If the input is intact, finish once under valid authority or leave the unacknowledged work pending. If the exact result is durable, finalize its receipt without reapplying the batch. Otherwise pause and preserve both states. A timeout alone establishes no outcome.

#### Blocked persistence and competing writes

| Condition | Required behavior |
| --- | --- |
| The merged UTF-8 body exceeds **2 MiB** or fails the existing [Wiki frontmatter check](../../internal/research/wiki_frontmatter.go) | The host service must tell **every online participant**, including the host, that saving is blocked and give the reason. Retain the uncommitted edits for correction, separate from the last confirmed snapshot. Never silently discard them, report them saved, advance either revision or frontier, or issue a credential for them. Revalidate the corrected merge and clear the blocked state only after durable confirmation. |
| A local edit, move, archive, restore, [Roundtable append](../../internal/research/reviews.go), external disk write or change of project access invalidates the expected source | Pause affected commits. Preserve both versions, recheck scope and authority and reconcile the current revision and disk state. Do not overwrite the competing write or broadcast its new text. Require the host to review any changed source and audience again before including it. Stop access on revocation. |
| A project or journal write fails or its outcome is uncertain | Keep the previous confirmed snapshot distinct from pending work. Report the blocked or uncertain state. Reconcile the exact result before retrying or confirming anything. |

Until durable confirmation, each editing client must keep its own pending changes recoverable across interruption. Transport delivery alone must never clear the last local draft. On reconnection, recheck access and distinguish any continuing block and pending work from the last confirmed snapshot. Do not restore drafts into a different scope.

Loss of membership closes subscriptions, blocks further reads and rejects queued writes. Keep unsent local drafts separate from confirmed work. A late reply cannot restore access.

### Interruption, transfer and permanent host loss

| State | Writer and recovery rule |
| --- | --- |
| Active | Only the confirmed host for the current session and epoch can acknowledge edits. |
| Unexpected outage | Wait for that host. Keep the last confirmed copy and unsent local changes distinguishable. No timeout or majority vote promotes a member. Resume after checking host identity, membership and missing updates. |
| Planned transfer | Pause writes, drain accepted edits and obtain confirmation that the authorized successor has persisted the verified checkpoint and mapped it to an authorized local destination. Before retiring the old writer a confirmed cancellation may return to the original epoch. |
| Transfer committed or uncertain | The old host durably retires its writer before the successor activates a new epoch. If confirmation is lost, reconcile the transfer receipt. An ambiguous owner blocks all authoritative writes. Never reactivate the old epoch on timeout. |
| Permanent loss | The original session remains unavailable. A member may request an independent local copy only under the following rules. Elapsed time neither proves permanent loss nor grants permission. |

### Offline permission and snapshot credentials

**User-level permission.** One explicit switch per member in the session controls whether that member may save a confirmed snapshot as an independent local note while offline. It is **off by default**. The host may enable or revoke it at any time. An invitation, membership or editing rights alone never enable it. No manual approval is needed for each edit or synchronization.

**Protocol-level credential.** Each time the host confirms a synchronized snapshot, it rechecks each recipient's current membership and offline permission and automatically issues a verifiable credential to each permitted member. Issue only for a durably confirmed state, scoped solely to saving that snapshot as an independent local note. Bind the credential to all six values together.

```text
(session, document, host_epoch, member, frontier, content_hash)
```

- The first three values identify the session, shared document and authoritative host term that confirmed the snapshot. Verify the issuer for that term and the actual member using the credential.
- The frontier identifies the accepted edits. The digest covers the exact confirmed UTF-8 body, including frontmatter and link text. Even if the same text recurs, a credential for frontier 20 cannot authorize frontier 21.
- A save acknowledgement establishes durability. A complete local copy and its matching credential establish eligibility for the checks below. An acknowledgement without the credential, or a credential without the full confirmed body, cannot authorize a copy. Never silently fall back to a different snapshot.

**Revocation.** Turning permission off stops issuance immediately at the host. A member who loses session access also loses eligibility. Apply known revocations before considering delayed credentials and again immediately before a local write. Reconnection, restart or a new grant cannot revive credentials from a revoked grant. After a fresh grant, only a credential newly issued at a host confirmation can authorize a copy, even for unchanged text. The six values can repeat after regrant. Require verifiable evidence of which grant authorized issuance. If successive grants cannot be distinguished, deny the copy even when all six values match.

An offline device cannot observe a revocation it has not received. A previously issued credential may remain usable there until the device learns of revocation or the credential expires, if an expiry applies. Keep this permission off for material that requires a current online authorization check. Revocation cannot recall delivered plaintext or erase an independent note already saved. [RFC 7662, section 4](https://www.rfc-editor.org/rfc/rfc7662.html#section-4) describes the same stale authorization risk for cached decisions.

### Independent local copy after permanent host loss

The original session stays unavailable. The member must deliberately choose to preserve a historical snapshot and confirm its source, last confirmed frontier, age, local destination and the risk of missing later work. This action cannot change the authoritative writer. No timeout, outage notification or backup can authorize it.

#### Fail-closed checks

Check all applicable conditions when the member requests a copy and immediately before committing it. Deny the write and explain the blocking condition if any check fails. Preserve the confirmed source and separate drafts. A denied request must never create or overwrite a note.

| Check | Required outcome |
| --- | --- |
| 1. No prior explicit offline grant | Deny. A local setting cannot substitute for the host's permission. |
| 2. Invitation, membership, read or edit rights alone | Deny. None includes offline saving. |
| 3. Cached text or receipt without a valid snapshot credential | Deny even if the text is readable. |
| 4. Known revocation of membership or the applicable grant | Deny late credentials for a revoked grant and any credential whose grant cannot be distinguished from it. |
| 5. Unverified issuer, host term, member identity or session | Deny. A restored host backup cannot establish authority on its own. |
| 6. Document, frontier or content digest mismatch | Deny the requested copy. No substitution. |
| 7. Partial, corrupt or unverifiable snapshot or missing dependencies | Deny until a complete confirmed snapshot can be verified. |
| 8. Expired credential or inability to verify an applicable validity period | Deny. Do not extend validity locally. |
| 9. Detected rollback of authorization state or loss of known revocation history | Deny until trust is re-established. |
| 10. Destination workspace or project inaccessible, archived or unwritable | Deny. Recheck local write authority at commit. |
| 11. Ambiguous or changed destination, or possible overwrite | Deny. Never redirect a pending save. |
| 12. Missing, cancelled or stale member confirmation | Deny. Confirmation binds the exact source snapshot and destination. |
| 13. Only pending edits exist, or they cannot be separated from the confirmed body | Deny. Never present an unacknowledged edit as shared history. |
| 14. All checks pass and the member confirms | Create one independent local note from the exact confirmed body only. |

Use the [local creation rules](../../internal/research/notes.go) with a fresh ID and revision 1. Retain source and checkpoint provenance locally. Keep pending edits separate and leave the original session untouched. Never inherit ownership of the session, membership, presence, grants, invitations, credentials, attachments or private records. A retry of the same confirmed save must not create a duplicate.

If the original host returns, the histories stay independent. Do not merge, redirect, replace the original or push back automatically. Multiple independent copies may exist. None claims to be the latest authoritative version. Sharing a copy requires a new session and new access decisions.

## Alternatives and tradeoffs

- Sharing the entire note record would expose unrelated project associations. Stripping sections before synchronization would require reconstructing the source on every save. Reviewing the complete body keeps one exact text.
- Requiring a live host for every copy gives stronger revocation guarantees but can leave the team unable to recover work after permanent loss. Possession of cached bytes alone would let every reader export. Prior, member-specific permission limits that tradeoff to explicitly authorized snapshots.
- Automatic succession could leave two devices accepting authoritative edits during a partition. Use explicit transfer and keep independent copies outside the original session.

## Compatibility, migration and recovery

Preserve the existing desktop service, workspace and project checks, Classic paths and local record semantics. This proposal changes no listener, public endpoint, credential store or file grant. Keep the host journal and project record consistent across restart on each supported OS. If ownership or the outcome of a write is uncertain, pause and reconcile before resuming.

## Validation and rollout

These are acceptance requirements. The current single-user tests do not demonstrate distributed behavior.

1. **Prerequisite.** Verify [React parity](#react-prerequisite) independently on macOS and Windows before implementing dependent work.
2. **First share.** Use a note with folded YAML, a paper path, `/reader` and `/studio` links. Compare confirmed and delivered bytes. Try invalid initial text, change the source during confirmation and add a later recipient. Verify no unreviewed disclosure. Verify no linked resource is fetched.
3. **Live session.** Use two real, isolated desktop clients and reverse the host OS. Exercise invitation opening, concurrent edits to the same paragraph, duplicate, delayed and reordered updates, presence expiry, revocation and ordinary closure. Compare confirmed bodies and frontiers after convergence.
4. **Blocked save.** Test a malformed YAML mapping and UTF-8 bodies at exactly 2 MiB and one byte over. For each invalid merge, all online members must see the cause, pending text must survive and the last confirmed body, revision and frontier must remain intact. Interrupt and reconnect while blocked. Verify recoverable drafts, a visible reason, no credential for rejected text and one durable commit after correction.
5. **Other writers and recovery.** Race a Roundtable append and a local PATCH against shared edits in both orders. Test archive, access loss and external disk changes even with an unchanged note revision. Inject interruption before and after each journal and project write, including after file replacement but before acknowledgement. Verify no lost confirmed work, duplicate append or unreviewed disclosure.
6. **Authority.** Interrupt before and after transfer retirement. Reconcile a lost receipt and reject writes under the old epoch. Test host loss without a successor. A timeout must never promote a member.
7. **Offline copy.** Exercise every [fail-closed check](#fail-closed-checks). Confirm successive snapshots for two members with different grants. Reject a credential reused at a different frontier even if the text is identical. Reorder delivery of the body, receipt and credential. Revoke, deliver an old credential late, regrant and confirm again at the identical six values. Reject the old or indistinguishable credential and accept only the new one. Reject the old credential even if the body matches. Test revocation or destination change after confirmation, and separately an offline device that has yet to learn of revocation. Verify the independent note and original remain separate after recovery.

## Open questions

The two scope decisions are recorded in ADR-0013. The CRDT library, durable journal implementation, transport and any relay service remain unselected. Credential representation, verification of successive grants and any expiry policy remain implementation review questions. No protocol deployment or UI work is approved here.
