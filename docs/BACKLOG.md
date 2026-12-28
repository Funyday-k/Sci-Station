# Versioned backlog

Entries are repository-local identifiers. Where applicable, each has a GitHub tracking link. Completion requires implementation and verification appropriate to the scope.

## GOV-001 — Repository governance and delivery gates

- GitHub tracking: [Issue #1](https://github.com/Funyday-k/Sci-Station/issues/1).
- Preserve the protections on `main` and `dev`. Run `Required CI` on pushes and PRs targeting either branch. Recheck edited PR descriptions on both targets without starting new desktop builds. Keep private reporting and `main`-based releases unchanged.
- [ADR-0001](architecture/ADR-0001-repository-governance.md) records the original gates. [ADR-0004](architecture/ADR-0004-roundtable-workstation.md) records the earlier Go/Wails cutover.
- Evidence and live verification commands are in [governance](GOVERNANCE.md).

## GOV-002 — Shared coding-agent guidelines

- GitHub tracking: [Issue #8](https://github.com/Funyday-k/Sci-Station/issues/8).
- [AGENTS.md](../AGENTS.md) maps change types to checks and requires reporting skipped verification. [CLAUDE.md](../CLAUDE.md) imports the same instructions. Agent changes follow the same acceptance and review rules as any other contribution.

## ARCH-001 — Application state boundaries

- GitHub tracking: [Issue #3](https://github.com/Funyday-k/Sci-Station/issues/3).
- Historical decisions for application state and association failures are in [ADR-0002](architecture/ADR-0002-application-state-and-testing.md) and [ADR-0003](architecture/ADR-0003-paper-project-membership.md). The current ownership and file recovery paths are described in the [developer guide](DEVELOPER.md) and [workspace guide](workspaces.md).

## TEST-001 — Domain-based legacy verification

- GitHub tracking: [Issue #4](https://github.com/Funyday-k/Sci-Station/issues/4).
- The prior verifier reorganization is part of the historical [state and testing decision](architecture/ADR-0002-application-state-and-testing.md). The Go/Wails regression entry points and cutover obligations are in the [developer guide](DEVELOPER.md) and [RFC-0002](rfcs/RFC-0002-roundtable-workstation.md#validation-and-rollout).

## KNOW-001 — Knowledge Architecture V1

- Design accepted in [RFC-0001](rfcs/RFC-0001-knowledge-architecture.md) and [ADR-0009](architecture/ADR-0009-knowledge-architecture-v1.md) for [Issue #80](https://github.com/Funyday-k/Sci-Station/issues/80), part of [Epic #82](https://github.com/Funyday-k/Sci-Station/issues/82). The original requirement is [Issue #5](https://github.com/Funyday-k/Sci-Station/issues/5).
- Production implementation and verification are tracked in [Issue #81](https://github.com/Funyday-k/Sci-Station/issues/81), covering reviewed claims and relations, source health, conflict recovery, immutable history and graph projection.

## REL-001 — Verified certificate-free public distribution

- GitHub tracking: [Issue #6](https://github.com/Funyday-k/Sci-Station/issues/6).
- Acceptance: tag on `main`, consistent version and increasing build number, complete tests, ad-hoc signing with hardened runtime, arm64 deployment target checks, ZIP and DMG with checksums, macOS 15 installation and rollback smoke tests, and GitHub provenance.
- The [release workflow](../.github/workflows/release.yml) enforces the packaging gates. The [developer guide](DEVELOPER.md#package-and-install) documents installation evidence and first-launch Gatekeeper handling.

## READ-001 — Source-backed paper reading and reviewed writeback

- Goal: Show the actual paper body and source locators before a human accepts a proposed research note or task. Preserve annotations, citation keys, chosen evidence and review decisions across reopen, including refusal and stale revisions.
- The prior app validated bounded examples with arXiv 2404.10066v1, 2402.18535v2 and 2405.12267v2. The real PDFs imported and yielded PDFKit text; metadata, project links, notes, tasks and bibliography survived reopen. Model drafts used public HTML-derived body text and verified metadata. PDFKit did not supply structured equations or figure assets in those checks. Bounded feedback improved specific errors while leaving citation precision, parameter conditions and compression unresolved. Human scientific acceptance remains necessary even when checks of source hashes and locators pass.
- For the Go/Wails workflow and its native test, see the [cutover evidence map](rfcs/RFC-0002-roundtable-workstation.md#implementation-and-release-evidence). Fixture-assisted workflow evidence and live provider output are evaluated independently.

## WORK-001 — Single Go/Wails research workstation

- GitHub tracking: [Issue #13](https://github.com/Funyday-k/Sci-Station/issues/13).
- The [accepted RFC](rfcs/RFC-0002-roundtable-workstation.md) and [desktop ADR](architecture/ADR-0004-roundtable-workstation.md) cover one macOS application, research and CLI permissions, and the acceptance evidence required for cutover. Current workspace and API compatibility follows the [pre-1.0 policy](VERSIONING.md#pre-10-clean-slate-policy).

## UI-001 — Warm Editorial design system and modern frontend framework

- Goal: Upgrade Sci-Station's visual craft to a lighter, harmonized five-suite Warm Editorial design system (`terracotta` default + `iris`, `teal`, `amber`, `blue` across light and dark modes, with sans UI chrome and default editorial serif reading prose) and adopt a long-term modern frontend architecture (`pnpm` + Vite + React 19 + TypeScript + Tailwind CSS v4 + shadcn/ui) via Strangler Fig incremental migration.
- Proposed design: [RFC-0007](rfcs/RFC-0007-modern-frontend-framework-and-warm-editorial-ui.md) and [ADR-0010](architecture/ADR-0010-modern-frontend-framework.md) (reopening [RFC-0004](rfcs/RFC-0004-frontend-build-layer.md) and [ADR-0006](architecture/ADR-0006-frontend-build-layer.md)).
- Acceptance:
  - Phase 1: Shared five-suite Warm Editorial tokens (`web/static/tokens.css`), `terracotta` default + serif/sans reading font preference across `theme-bootstrap.js` and `appearance.js`, `frontend/` Vite + React 19 + Tailwind v4 + shadcn/ui foundation with `/dev/ui-kit` v2 preview surface, `web/app/` Go embed and `make frontend` build/CI integration.
  - Phase 2: Unified desktop App Shell, global `⌘K` command palette, and `/settings` migration.
  - Phase 3–5: Incremental migration of `/lab`, `/reader`, `/research`, `/studio`, remaining surfaces, WKWebView startup comparison evidence, and retirement of legacy static modules.

## UI-002 — Project navigation, reading, scheduling and AI

- Reuse the existing workspace, project lifecycle, shared library, PDF position, task, calendar and conversation services. Keep the classic routes and user data compatible.
- Home aligns the schedule and project cards. Calendar access and reminder preferences live under Workspace & Storage. Project cards open directly, keep task controls independent, and provide a keyboard-accessible context menu for editing, archiving and reviewed trash with restore.
- Center project tabs across all sections, keep library tools with the table, and retain an icon rail when collapsed. Open Chat with a separate conversation history pane and include scoped conversations and linked roundtables in workspace search.
- Keep multiple papers open across library visits. Only explicit tab closure removes a tab. Start reading with both panes collapsed, preserve unsaved annotations and resume each matching PDF independently after close and reopen.
- Show the same project tasks in lists, cards, a selectable month and the daily agenda. Cover reading tasks, date ranges, due times, priorities, status, tags, project and paper associations, conflict handling and operation without system calendar access.
- Use the UI decision guide to justify adding, folding and removing controls. Preserve discoverability, work in progress, clear scope and recovery on both keyboard and pointer paths.
- Select paper rows directly with platform range and toggle modifiers. Keep the last column flush to the pane, share folded and expanded filters, and act on the actual selection through contextual project, tag, metadata, version, export and removal commands.
- Show tags and their add action on one line. Use a single details toggle with independently collapsible metadata, larger abstract, citations, attachments and annotations. Distinguish publication and upstream revision dates from local edits.
- Preview source updates before saving, keep the annotated original, and support source-specific citations and multiple formats. Let people edit a key and set how new keys use official source values or naming rules.
- Use one marking tool for highlights, underlines and strikeouts. Keep fit width in the zoom menu. Anchor small comment editors near selections and place movable text in page coordinates. Select a mark on one click and reveal its sidebar entry on double-click. Keep integrity checks and actionable errors without a persistent verification badge.
- Group model choices by vendor with verified first-party marks and distinguish routes. The composer offers external files and explicit project material selection, with safe cancellation and no cross-scope attachment leakage.
- In Chat, Roundtable and the prompt interview, filter the picker by vendor, search within the current list and star individual model routes. Keep favorites in the active workspace across restarts. Changing a filter or a star leaves the selected model and draft untouched. Preserve favorites for temporarily unavailable models and offer a retry when saving fails.
- Check light and dark layouts at compact and standard desktop widths, keyboard navigation, both locales, isolated native workflows, and the repository's verification gates.

<a id="plat-001--task-first-workbenches"></a>

## PLAT-001 — Research workbench

The current scope is research work only. Use Sci-Station 0.2.0 as the baseline for existing functionality, materials, visual style, navigation and defaults. Keep personal research and work with a research group in scope. A research student uses the same workbench across tasks. Do not ask them to choose between reading, meeting and other activities, or to assemble the application from individual plugins.

Review the three documents in order. Each remains a proposal until separately accepted.

1. [Research workbench](rfcs/RFC-0008-task-first-workbenches.md) · Decide whether first-party modules stay in process and whether the modern React shell alone renders new plugin slots. Preserve existing Classic routes, saved work and release behavior.
2. [Plugin SDK and distribution](rfcs/RFC-0009-plugin-sdk-and-distribution.md) · Trace a custom format through the existing selected-paper citation export. Review guest isolation, broker limits, model and MCP access, host-readable records and trust across all three sources.
3. [Member-hosted research collaboration](rfcs/RFC-0010-member-hosted-collaboration.md) · Review the first shared object and the distinction between host recovery, explicit transfer and an independently saved copy. Retain the agreed macOS and Windows coediting and presence requirements.

Only discussed requirements belong to this work. Additional features or a change in interface style require discussion with the maintainer first. The [design workflow](UI-DESIGN-SYSTEM.md) and separate RFC decisions remain in force. No production rollout or release date follows from this planning item.
