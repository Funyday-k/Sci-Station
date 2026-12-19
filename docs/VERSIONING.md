# Versioning policy

Release identifiers, workspace formats and extension contracts advance independently.

| Component | Authoritative source / contract | Change rule |
| --- | --- | --- |
| App version | Root [VERSION](../VERSION) supplies the full public version for both platforms. The Chinese and English README headers mirror it. | Use `MAJOR.MINOR.PATCH`, optionally followed by `-beta`, `-beta.N` or `-rc.N`. The tag is `v` plus the full version. macOS `CFBundleShortVersionString` uses the three-part numeric core, e.g. `0.2.0` for `0.2.0-rc.1`. |
| App build number | Root [BUILD_NUMBER](../BUILD_NUMBER) supplies the bundle build number. | Use a positive integer greater than the build numbers of supported release tags in the commit's ancestry and of the preceding supported version. A local or CI build can use `SCI_STATION_BUILD_NUMBER` for an isolated install fixture. Published builds use the committed value. |
| Workspace format | `.sci-station-desktop` version 1 identifies an explicitly opened desktop research root. | The host rejects unmarked nonempty directories and unsupported markers before opening records. Commit format changes with supported-input and independent recovery tests. |
| Navigation | `workspace-navigation.json` version 1 records the latest route and selectors. | A missing, unsupported or corrupt record opens Home or the nearest valid route. Preserve research data outside navigation state. |
| Research tasks | `tasks.json` version 1 stores unassigned tasks and optional `tagDefinitions` and `tagRevision` fields for the workspace task tag catalog. Project-owned tasks stay in their original project record. | Preserve task IDs, Apple Reminders links, string tag assignments, and unknown fields. Restore a verified copy if malformed or unsupported input prevents loading. |
| Apple Reminders | Optional `appleReminderId` and `reminderRevision` fields link a task. Workspace `interface.json` version 1 stores optional `syncNewAppleReminders`. | Existing tasks open without a link and auto-publishing starts disabled. Preserve original task and eligible revision identity. |
| Knowledge architecture | [RFC-0001](rfcs/RFC-0001-knowledge-architecture.md) and [ADR-0009](architecture/ADR-0009-knowledge-architecture-v1.md) specify the top-level integer `schema_version: 1` for claim Markdown frontmatter and relation YAML. | [Issue #81](https://github.com/Funyday-k/Sci-Station/issues/81) owns runtime support and compatibility tests. The repository preserves supported extension fields. New records include the creating `project_id` to scope a draft without sources or a relation with a missing endpoint. Back up `research/knowledge/` and `research/.sci-station/knowledge/recovery/` together. Receipts bind retry and cleanup to the original research directory identity. |
| Plugins, research skills and templates | Use each component's declared format. | Advance only the affected component and document supported versions. |

## Persisted schema summary

| Persisted file or record | Current version | Compatibility and recovery |
| --- | --- | --- |
| Workspace marker (`.sci-station-desktop`) | 1 | Opening an unsupported marker or an unmarked nonempty directory fails before records are opened. Recover from a verified workspace copy. |
| `workspace-navigation.json` | 1 | Missing or invalid state falls back to Home or the nearest valid route. A damaged or unsupported file stays on disk. |
| `tasks.json` | 1 | Preserve task IDs, reminder links, tags and unknown fields. Restore a verified copy if loading fails. |
| `interface.json` | 1 | Missing preferences use defaults. Unsupported file versions block updates. Invalid layout entries use defaults on read. Edits preserve unknown settings. |
| `provider-profiles.json` | 2 | Unsupported configurations and OS credential slots stay intact. Restore a verified v2 copy for the same workspace. |
| Project and paper records | `schema_version: 1` | A missing or unsupported version stops loading and preserves the file. Restore the record with its matching workspace. |
| Knowledge atoms (Markdown) and relations (YAML) | `schema_version: 1` | Unsupported schemas fail validation. Preserve supported extension fields and recover the knowledge directory and its recovery receipts together. |
| Paper `markdown_source` | 1 | An absent field means no adopted body. An unknown version blocks reading and replacement. Back up records, blobs and matching assets together. |
| Project `reviews` entries | 1 | Missing queues open empty. Unknown entries remain inspectable and cannot be accepted or rejected. Recover the research root and meeting store together. |
| Round `lab_run` | 1 | For missing or unrecognized metadata, the history view uses recorded round evidence. Historical settings and fingerprints remain unknown. |
| Meeting `usage` | `schema_version: 1` | Missing measurements remain unavailable. Unsupported usage objects are preserved and excluded from usage aggregation. |
| Meeting store `lab-drafts/` | 1 | Malformed, unsupported or unknown-field records block editor saves. Restore drafts with the matching meeting store and research root. |
| `settings.json` → `prompt_library` | 1 | An absent library uses defaults. An unsupported schema fails validation. Restore settings with their matching meeting store. |
| `research/library/mineru/<data_id>.json` receipts | 1 | Invalid receipts fail validation. Restore the library backup and check an uncertain batch before resubmitting. |
| `discovery.json` and `discovery.<project-id>.json` | Schema 1 | Malformed or unsupported records stay intact. Valid updates retain unknown top-level fields. Restore the affected scoped file. |
| `lab-retrieval/` cache | 1 | The next authorized hybrid request rebuilds invalid or mismatched cache data. A failed save falls back to lexical search. |

### Paper dates and annotations

Version 1 paper metadata may carry `published_date` and `source_updated_date`. Both are optional calendar dates with year, month or day precision. Absence means that the source date is unknown. The library's `updated_at` remains the local edit time. A reviewed metadata refresh checks the existing public identifier and record revision, and leaves the local PDF, its reading position, annotations, membership and user notes intact.

The optional `pdf_arxiv` identifies a documented version of the attachment alongside its file hash. It can differ from the catalogue version. Treat an absent value as unknown. A source refresh uses a short-lived preview bound to the current record, its revision and the offered changes. The preview is never stored in the paper record.

Annotation creation can supply an `Idempotency-Key` of 32 lowercase hexadecimal characters. A keyed request uses that value as the annotation ID. Replaying an identical saved annotation returns it without another append. The service rejects a different payload for the same ID. In the PDFKit reader, page rotation and bounded glyph boxes extend the transient text layer. Older word-only results remain readable.

The existing annotation `kind` also supports `strikeout` and `text`. A text box uses the existing note, color and a single normalized page rectangle. This is an overlay in the paper record. Moving a box does not change the source PDF. Use a client that understands these kinds to edit them. Older clients may show a generic mark. The citation naming preference applies to new imports. It does not rename existing keys.

## Pre-1.0 Clean-Slate Policy

Before 1.0, Sci-Station may retire prototype and beta schemas, routes, request aliases and migration tools when a canonical contract replaces them. Each change identifies the supported inputs and user-visible effects in the relevant guide and changelog. A documented recovery path for a supported format remains part of its contract.

These changes preserve credential isolation, workspace identity and project grants at the point of file access. Reviewed writes require the current revision and operation ID. CLI edit approvals apply only to the originating live request.

Provider settings require `provider-profiles.json` version 2. Settings reads and edits this file through `/api/settings/provider-profiles?version=2`. Set `external_magpie.enabled` and `external_magpie.port` here to use a standalone bridge. Reading an unsupported configuration leaves the original file and its OS credential slots intact. To recover, restore a verified v2 copy for the same workspace or open a separate backup with the release that wrote it.

## AI Lab session metadata and unsent drafts

Chat, Roundtable and prompt interviews share the optional `favoriteModelIDs` list in the workspace's version 1 `interface.json`. Each entry is the complete catalog ID, including its route. An absent list starts empty. The picker shows only currently available favorites. A missing provider does not erase preferences. Updates change a single membership while retaining unrelated settings. Restore the workspace's last verified interface settings if the file cannot be read.

New sessions record their original conversation mode as `conversation_mode`.
The values are `single` for Chat and Ask, and `roundtable` for Roundtable.
A Chat session requires exactly one seat. The Studio creation API defaults to
`roundtable` when callers omit the field. Session detail and summary reads
include the mode for saved sessions, including older archives.

For an archive without the field, a single seat with Lab thread metadata or
the generated Lab workflow topic identifies Chat. Older Ask conversations
used the `review` preset, left the agenda draft pending, and had no agenda
from the host, continuous plan or report. Follow-up agenda items proposed
by the model during a reply do not change the classification. A single-seat
archive in a project or global scope matching these conditions is shown in
Chat. Older API meetings that skipped or could not start their agenda draft can match the same
conditions. Other archives are shown in Roundtable. Reading an older
archive leaves its original record intact. Existing session links and
project grants keep their behavior.

Chat and Roundtable history and workspace usage include project-scoped and global sessions. A folder-only archive has no project identity. Its saved transcript and Markdown export remain available through a direct link when the workspace AI module is enabled.

Roundtable setup opens drafts keyed by workspace, project or global scope, and conversation generation. An older setup draft without a workspace identifier stays in local storage and the editor opens a fresh draft.

A single-seat session may include optional `lab_thread` presentation metadata with a title, archive timestamp and compare-and-swap revision. Missing metadata means the conversation is active and uses its original display title. Renaming preserves its topic, session ID, turns and evidence. Archiving preserves the scheduler and report state. Restore an archived conversation before starting a new round.

Rounds can include optional version 1 `lab_run` metadata. It records a SHA-256 fingerprint of the model guidance assembled for the round and the prior round number when a user retries a failed or cancelled attempt. An older round can still show its recorded events, model and source references. Its missing settings and fingerprints remain unknown. A retry appends a separate round with current authorized settings and the saved input. The redacted diagnostics include retry round numbers and event kinds. The local history keeps the detailed records.

Sessions, rounds, turns, child calls and reports can carry an optional `usage` object with `schema_version: 1`. Each provider attempt has a stable ID. Its record preserves measured counters, currency when supplied, and any estimate's offline rate revision. Session and round summaries include per-seat totals and coverage. An absent usage record leaves historical measurements unavailable. The workspace summary at `GET /api/studio/usage` reports coverage across readable sessions and counts unreadable archives separately.

Currency totals can include `estimated_rate_revisions`, the sorted set of offline rate revisions used for that currency's estimates. The cost display reads these revisions from the currency total. If a saved total omits the field, the rate revision is unavailable for that total.

Continuous Progress accepts an optional positive integer `continuous.max_tokens_budget` on the existing session creation and run requests. The desktop editor accepts values through 9,007,199,254,740,991, the largest safe JavaScript integer. A blank field leaves the window unbounded. The budget covers the rounds authorized by that start or resume, including their private calls and progress reviews. A budget pause saves the settled round and its continuation state. An explicit run request with the current `expected_round` and continuous configuration starts the next budget window.

Unsent input lives in version 1 files under the workspace meeting store's `lab-drafts/` directory. Each file is scoped to a project or the explicit global scope, and to a session or a new conversation. It stores only editor text and its revision. Credential-like inputs are rejected. The meeting engine does not load drafts into prompts or diagnostics. Malformed records, unsupported versions and records with unknown fields are retained and cannot be overwritten by an editor save. To recover drafts, close Sci-Station and restore them with the matching meeting store and research root from a verified copy.

## Workstation prompts and tool budgets

The research root's `settings.json` may contain a version 1 `prompt_library` with its own revision and an optional `tool_budget`. Older settings open with an empty prompt library and the standard budget. Saving a reviewed proposal atomically updates the library. Each template keeps a stable ID and adds a revision and SHA-256 fingerprint for edited content. Each new discussion round stores the prompt selected for that round and its effective budget. The active agenda draft stores its selected prompt. A rejected preview is transient, and a read decision applies to one running session request. Committed discussion history records the decision without granting permission to read again.

Open Prompt Management from Settings → AI, CLI & Prompts to choose a default for agenda planning, discussion and follow-ups, or single-seat paper reading. Each use with saved templates must retain at least one. Restoring the built-in default deactivates the custom default and retains the saved templates. Existing round records retain the instructions and budgets used at the time.

The AI interview sends the current conversation and, when editing, the selected saved template to the chosen workspace model. Interview turns and unapplied drafts live in the current view. Confirm a revision-bound review to save the draft and use it as the default for new runs. If the library changes during the interview or before confirmation, reload before preparing another review. Keep `settings.json` and the meeting store together when making a workspace backup.

See [workspaces and recovery](workspaces.md) for folder selection, collections, reading position and direct-provider profiles.

## Paper sources and reviewed writes

A shared paper may carry a version 1 `markdown_source` with its body revision, byte count, SHA-256, origin and blob ID. The original UTF-8 file lives under `library/markdown/`. PDFKit and fingerprint-bound MinerU conversions also record the source PDF hash. Older records without this field have no adopted Markdown body. An unknown body version cannot be read or replaced. The service stages a new blob before the revision-checked record update. Failed or stale updates preserve the published body. A new MinerU source may also have an optional `assets_sha256` for the checked image manifest in the matching Markdown blob's `.assets/` directory. The original Markdown SHA-256 and relative references stay intact. With the manifest, citation and image lookup fingerprints bind both the Markdown and its attachments. Existing records without a manifest keep their previous text fingerprint. Preserve the paper records, Markdown blobs and matching image directories when backing up or restoring a research root.

The AI Lab's optional local retrieval cache lives under `lab-retrieval/` in the active workstation research store. Each project file records the cache format version, ranking model, source fingerprints and deterministic term vectors. Queries, source text and provider credentials are absent from the cache. The service reads current authorized source text before reusing a vector, replaces mismatched or invalid cache formats on the next authorized hybrid request, and falls back to lexical search if it cannot save the cache. The cache is derived and can be rebuilt without changing research records.

A project record can contain a `reviews` object keyed by the operation ID. A version 1 entry stores the destination and its revision, the proposed text, published meeting output, PDF locators and the decision. Older project records open with an empty queue. An unknown review version remains readable for inspection and cannot be accepted or rejected by this version. The application records the accepted result ID and the resulting note or task in the same atomic replacement. A retry of a completed decision returns that receipt, including when a researcher subsequently changes the result.

Use a separate destination and a verified copy of the full research root and meeting store before moving between workstation versions. To roll back, reopen the last known-good copy with the version that created it. This preserves the new root's review history, historical passage locations and decision receipts for reopening with its matching version. An older workstation must not edit a root containing review records it cannot preserve.

## Project records and MinerU receipts

Project and paper files require the top-level integer `schema_version: 1`. A missing or unsupported version stops loading and preserves the original. Restore a verified versioned record with its matching workspace, or open a separate backup in the app version that created it. Project and paper API responses and concurrency revisions keep their existing contracts.

An explicit `managedDirectory` marker identifies a workstation-owned project folder for access and interrupted-move recovery. External folders require a current directory grant. Wiki links resolve canonical paths, explicit aliases, retained paths after a move, and unambiguous leaf names. Use the recorded namespace and spelling in qualified links, for example `[[concepts/Dark Matter]]`.

The project’s existing `path`, `managedDirectory` and `directoryGrant` fields identify its primary folder. Optional `additionalFolders` entries store a stable ID, path and independently checked directory grant. A record without this array has only its primary folder. New and removed selections are saved in one project record. File browsing can select an additional folder by ID. Conversations and CLI working directories continue to use the primary folder. A replaced external directory requires a new picker selection. Removing and adding an additional folder gives it a new ID. Optional `badgeShape` and `badgeLabel` supply a shaped badge and a single Unicode character. Older records retain their existing icon.

A project record may carry its conversation generation and an unfinished directory reassignment. Older projects begin at generation zero. The workstation completes pending cleanup before accepting new conversations for the reassigned project. Recover the project record and its meeting store together from the same backup.

MinerU receipts live in `research/library/mineru/<data_id>.json` under the workstation root. Version 1 uses the existing paper identity and original PDF fingerprint for the filename. The record holds the attempt, submission state and known batch ID. Include the receipt directory in full-library backups. If submission status is uncertain, check the existing batch before requesting another. Earlier libraries can still look up a known batch number manually. See [RFC-0003](rfcs/RFC-0003-project-records-and-conversion-recovery.md).

## Preparing a release

1. Update `VERSION`, the Chinese and English README version headers and the `CHANGELOG.md` release entry together. Advance `BUILD_NUMBER` according to the release-history rule above.
2. Run `python3 Tools/scripts/check-version-consistency.py` and all required CI checks. For a prepared release, also run `python3 Tools/scripts/check-version-consistency.py --tag "v$(cat VERSION)"`.
3. Merge the release preparation PR through protected `main`. Create a new immutable tag on the reviewed commit. The workflow verifies the tag, version, build number and native packages for macOS arm64 and Windows x64. Publish the packages, checksums and provenance for both platforms together under that tag after both gates pass. [Public Release](../.github/workflows/release.yml)

Publish `MAJOR.MINOR.PATCH-beta`, `MAJOR.MINOR.PATCH-beta.N` and `MAJOR.MINOR.PATCH-rc.N` as GitHub prereleases. Each core component is a nonnegative decimal integer without leading zeros. The prerelease number `N` is a positive decimal integer without leading zeros. For a given core, the unnumbered beta precedes numbered betas, followed by numbered release candidates and then the stable release. Numbers within each stage compare numerically. Describe breaking workflows, storage changes, verification and ways to recover even before `1.0.0`. Preserve unknown data where the affected format supports it, and fail explicitly on incompatible input. The [changelog](../CHANGELOG.md) records the status of previously published downloads.

## Workstation discovery records

The workstation stores search history and feedback in `discovery.json` (whole library) and `discovery.<project-id>.json` (one project) alongside settings in the active workspace. Schema 1 stores dated run snapshots, their original candidate metadata and ranking, and feedback keyed by bibliographic work. Archiving removes a run from the history view and preserves its snapshot on disk. Feedback changes identify both the saved run and its candidate. Existing discovery files must declare schema version 1.

A successful mutation atomically replaces the scoped file. Reads reject malformed JSON and unsupported schema versions and leave the file intact. Unrecognized top-level fields are preserved. For recovery, close the app and restore the affected file from the last verified copy of that workspace. Library and task records are stored separately. An interrupted candidate selection can be retried with its original scope, run ID and candidate key.

Schema 1 also accepts optional per-scope recommendation defaults and an append-only record of feedback changes. A daily JSON or JSONL feed is opened explicitly from the discovery screen. The snapshot records the supplied filename and SHA-256 of the imported UTF-8 payload and keeps the ranked metadata for later offline review. It does not copy the entire file or follow its embedded links during discovery. Importing a daily-feed candidate into the library registers its metadata and source link for offline use. Recent library records and core-paper relationships can also be ranked offline. Online arXiv searches record each successful query and the query that returned the retained version of each candidate. The AI Lab link opens the current scope and asks the researcher to confirm an online search before submitting it.

## Workspace interface and shell layout

The classic shell uses the saved `sessionSidebar` and reader pin settings described below. The modern shell opens AI with its conversation pane visible and the reader with its inspector closed. Its open paper tabs are scoped to the window and origin. These defaults leave the saved classic preferences intact.

The research root's version 1 `interface.json` can include an optional `shellLayout` object for panel mode and width, tree expansion, pinning, project fold state (`collapsedProjects`, `expandedProjects`), AI session sidebar preference (`sessionSidebar`) and navigation order. A missing `hoverPeekEnabled` preference defaults to true. Disabling it keeps desktop icon navigation available and suppresses the hover drawer. The primary destinations follow the application order even when an older file contains a custom `topOrder`. The native Reader can restore a pinned inspector. Ask opens explicitly. An older `panelPinned` value for AI does not reopen Ask across routes. Older layouts retain their width, `collapsedProjects` and navigation preferences, defaulting `expandedProjects` to empty (so only the active project expands by default unless explicitly expanded or collapsed) and `sessionSidebar` to `false` (showing only one sidebar by default on AI pages). A missing pin flag defaults to false for every panel mode. Unpinned panels stay hidden until an explicit details, reader-annotation or AI action opens them. Language and layout writes preserve each other's fields and unknown settings; invalid `shellLayout` entries fall back to defaults on read without overwriting the file on write. The shell keeps unsent messages in the active window’s session storage. Its root-specific browser origin remembers the last single-seat conversation ID for each project. The meeting service owns completed turns and their project binding.
