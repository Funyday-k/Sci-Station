# Changelog

All notable user-facing changes to Sci-Station are tracked in this file.

Development, validation, versioning, and release conventions are maintained in `docs/DEVELOPER.md`.

## [Unreleased]

## [0.2.0] - 2026-12-19

### AI and research workflows

- Filter models by vendor or favorites in Chat, Roundtable and prompt interviews. Star individual routes independently, even when two sources offer the same model. The current workspace remembers favorites when you reopen it.
- Return to an unsent question by switching back to its project or conversation. Attachment selections clear when switching scope. Choosing the current model again leaves discussion plans and reasoning preferences intact.
- Open projects by clicking their cards. Right-click or use the keyboard context menu to edit, archive or remove one. Project sections stay centered, including Papers.
- Schedule tasks from the list or calendar, filter by project, type and tags, and link papers. Home shows scheduled and unscheduled work. Connect Apple Calendar and Reminders in Workspace & Storage.
- Keep several papers open across trips to the library. Reopen a PDF at the saved position. On macOS, highlight, underline or strike out selected text, add comments beside a passage and move text boxes on the page.
- Edit paper metadata or review changes from its source. Choose a citation source and format below the abstract, edit the citation key and configure naming rules in Settings.
- Browse AI history in its own sidebar and find conversations with workspace search. Choose a model by vendor and route. Attach local files or select project materials from the composer.

- Fix Chat Stop during attachment preparation so the draft remains available without starting a model run.

- Use /roundtable or /圆桌 in Chat to review an AI-generated question, discussion method and expected result. Choose models, attach materials, suggest changes and approve the discussion before it starts.
- Reopen linked conversations from the sidebar. Follow progress privately in the original chat, direct questions to participants, withdraw queued messages, pause or finish with a summary. Set the default sharing scope in Settings.
- Protect unsaved settings during navigation, keep the selected project when reopening chats or converting papers, and restore keyboard focus after using the command palette.

### Library and reading

- The library shares home and project navigation. A single tag row sits above the collapsible paper details. Project membership appears with the metadata.
- Review unsaved metadata before navigating away. Save or cancel pending annotations before removing a paper from the current project. Imports reject contradictory arXiv revisions and preserve existing publication details until you review an update.
- Drag column headings and tags to reorder them. The list fits as many tags as the column allows. Right-click a heading to arrange fields and sort by up to three columns. Only sorted headings show a direction arrow.

- Review removals and unsaved annotations in the desktop window. Keep a pending note when the details pane reopens and use the last page you jumped to when adding a note in continuous PDF view.
- Double-click papers in compact windows without the details drawer intercepting the second click. Save BibTeX exports through the system file picker on desktop.

- Double-click a paper to read the original PDF. View and edit annotations from the same resizable details pane in the library and reader. Jump to annotated pages with PDFKit on macOS.
- Right-click a paper for actions, including reviewed removal. Right-click a column heading to customize the list or the details pane to show, hide and reorder its sections. Choose a preset tag color or use the system color picker.
- Use the same filters in the expanded sidebar and the icon rail. Resize columns with their internal dividers. The last column fills the list up to the details pane.
- Filter by any, all or none of the selected tags, find untagged papers, or combine tags with title, author, DOI, reading status, year and journal. Edit each paper’s tags, assign local colors and export only the visible or selected papers.
- Use Shift for ranges or Command/Ctrl for individual papers and right-click the selection for bulk actions. Changing projects cancels pending confirmations and unsent requests.
### Workspace and settings

- Adjust interface fonts and size in Appearance and set library row spacing in Settings. Keep existing per-column names, visibility, widths, ordering and sorting.
- Review and complete pending tasks on project cards, with edit and archive actions in the project menu.
- Customize keyboard shortcuts in Settings, review extension permissions, and manage public MCP resources for each project.
- Recognize Magpie models identified by the gateway, refresh the catalog after registration, and show connection errors. Settings now checks the full CLI inventory, including standalone Antigravity CLI.
- Keep API documentation and read-only conversation archives in the shared desktop interface. Search published operations by path, method, parameter or response status and download the OpenAPI specification.

- Choose among five light and dark color themes and switch between serif and sans-serif reading fonts. The modern desktop uses bundled fonts and renders scientific Markdown and equations offline. The classic interface remains available with `?ui=classic`.
- Connect supported model providers or a local Magpie bridge, edit reusable prompts and review recorded or estimated costs. Project knowledge supports evidence review, revision history and recovery. Windows improvements cover native dialogs, file operations and startup.

### Upgrading from v0.1.0-beta

Back up the workspace before upgrading. Projects and papers require `schema_version: 1` and providers require version 2 of `provider-profiles.json`. Local API clients must send `X-Sci-Station: 1` for writes and protected reads. Favorites are optional interface settings. Source refreshes preserve the original PDF. Use this version to edit new strikeouts and text boxes. Restore a matching backup if an older client cannot read a record. See the [workspace recovery guide](https://github.com/Funyday-k/Sci-Station/blob/v0.2.0/docs/workspaces.md).

## [0.2.0-beta] - 2026-12-08

- Create projects with a primary folder, additional folders, a color and a shaped badge. The project index shows folder roles and opens project-scoped AI discussions.
- Open the prompt manager from **Settings → AI, CLI & Prompts** to create, duplicate, edit and delete templates, set a default or restore the built-in defaults. Draft with Ask and review the proposed template before saving.
- **Models & Providers** offers shortcuts to add a direct provider or connect Magpie. It groups Magpie models by provider, labels each source and reports catalog failures. Installed CLI rows show client logos. Right-click or press Shift+F10 to open the menu for **Copy Path** on all platforms and **Open in Terminal** and **Update** on macOS.
- Expand a contextual Ask conversation into Chat. Opening Chat or Roundtable closes the Ask panel. All three composers keep their tools in one row with popovers. Chat refreshes its model list when you return from Settings. Roundtable fits the topic, discussion mode, rounds and seat models on one setup screen.

- Local API clients must send `X-Sci-Station: 1` on writes and protected reads, including Knowledge V1. The built-in API guide at `/api-docs` and `/api.html` now displays the operations from the workstation’s bundled `/openapi.json`.

- Models & Providers now requires version 2 of `provider-profiles.json` and uses its external Magpie switch and port for both model calls and diagnostics. Project and paper records require `schema_version: 1`. Restore a matching verified backup to recover unsupported records. [Workspace recovery](docs/workspaces.md)
- Chat and Roundtable history now show project and global conversations. Roundtable setup reads workspace-specific drafts, and cost estimates show the rate revisions recorded in each currency total. Wiki links use the saved page path or alias.
- Polish Windows WebView2 typography, scrollbars, contrast, and native platform affordances across desktop surfaces: expand `--workspace-font` (`Segoe UI Variable` / `Microsoft YaHei UI`) and `--workspace-mono` (`Cascadia Mono` / `Microsoft YaHei UI`), remove `font-synthesis: none` in Roundtable so Windows CJK weights and italics render cleanly, add Windows-scoped WCAG-verified thin scrollbars, high-contrast selection/Reader PDF selection/`<mark>` source highlights, dark-safe `<select>` / disabled `<option>` / `<kbd>` styling, align Science Tools inputs and panels with the Living UI Kit, and display `Ctrl` shortcuts and File Explorer labels on Windows while keeping macOS `⌘`, Finder copy, and native overlay scrollbars intact.

- The project Knowledge panel opens claim drafts from Reader, AI Lab and Roundtable. Review the statement, its conditions and local evidence before accepting a claim or relation. The panel includes revision history, archive and restore actions, and interrupted-write recovery. Project Overview and Graph flag accepted claims and relations with stale evidence.

- **Models & Providers** now lets you configure provider presets, models, OS-stored key slots, fallback order and the optional local Magpie bridge. Chat and Roundtable group models by provider and show their vision support and available reasoning levels.

- Wiki notes, paper bodies, AI conversations and meeting reports share a reading width and spacing for text, equations, figures and tables. Chat and Roundtable keep source links beside the evidence and fold activity details. Library and project overviews give titles more prominence than metadata.

- Standardize buttons, preference switches and dialogs across the workstation. Chat and sidebar Ask now show the exact paper excerpts before sending them to the selected model. Switching conversations or projects dismisses the pending review. Windows confirmation dialogs use native Yes/No buttons with the requested action in the title.

- The research API can save, review, archive and restore source-backed claims and their relationships. Project graphs show accepted revisions with current evidence health. Save conflicts and interrupted writes retain recovery copies for inspection.

- Consolidate workstation styles by surface and load the shell, tools and settings through native ES modules. Roundtable continues to load its meeting and document review tools on demand.

- Open **Projects** directly below **Home** or fold the project tree under **My Projects**. On desktop, collapse navigation to an icon rail and hover to preview the tree. Settings can disable the preview. A single **AI** entry opens Chat and Roundtable with separate histories and drafts. The Conversations button opens the default-closed history pane beside the transcript or in a compact drawer, with project labels on conversation cards. The native Workspace menu provides the same destinations and keeps the existing shortcuts.

- Review tokens and costs per turn in AI Lab, by seat in Roundtable, or across saved sessions in **Settings → Models & Providers**. Each view distinguishes reported charges, offline estimates and unpriced calls. Roundtable hosts can set a token budget and choose **Continue next window** after a budget pause.

- AI Lab and Roundtable now save per-attempt token usage and reported or offline-estimated costs. The desktop API returns session, round, seat and workspace totals with measurement and pricing coverage. Continuous Progress accepts a soft token budget and pauses for host confirmation when a settled round reaches it or lacks the counts needed to evaluate it.

- AI Lab and Roundtable can use workspace-configured OpenAI, Anthropic, Gemini, DeepSeek, Ollama, vLLM and custom compatible models. Explicit routes can rotate stored key slots and switch models before an answer starts. Existing direct profiles keep their model IDs and OS credentials. The standalone Magpie connection now requires opt-in.

- Settings now uses `/settings`. Roundtable creation uses `members` and the `projectId` field for project IDs. Removed the prototype recovery command, path-indexed rule archive and obsolete AI Lab Roundtable template picker. Discussion rounds are read-only.

- Settings now opens to General & Appearance and applies display preferences immediately. Six categories group providers, AI tools, storage, extensions and app information. Direct links to Settings sections open their original controls.

- Documented the mandatory 4-step Design-First UI Workflow and canonical desktop IA/control rules in `docs/UI-DESIGN-SYSTEM.md`, added the dev/test-only Living UI Kit gallery (`/dev/ui-kit` via `SCI_STATION_DEV_UI_KIT=1`), and extended `Tools/scripts/check-frontend-metrics.py` with HTML component contract ratchets (`unclassed_buttons`, `button_variants_without_base`, `nonstandard_dialog_footers`, `raw_preference_checkboxes`).

### Fixed

- Fix an intermittent Windows desktop startup crash caused by invoking WebView2 `SetBackgroundColour` before `ICoreWebView2Controller` finishes initializing, fix Windows workspace rename failing with `Access is denied.` by releasing the verified process lock immediately before an identity-checked NTFS directory rename with pinned post-move binding verification and rollback, preserve canonical LF digests for embedded built-in plugins on Windows checkouts so built-in plugins install cleanly, and display platform-accurate credential vault and desktop app messages on Windows while keeping macOS copy unchanged.
- Fix a desktop startup crash when workspace settings change before the native menu is ready, and stop menu updates as soon as the app starts quitting.
- Suppress console window flashes when launching supervised background tools and CLI probes on Windows (`CREATE_NO_WINDOW`) and route fallback `pdftotext` execution through `platformproc`.
- Replace `explorer.exe /select,` shelling with Win32 `SHOpenFolderAndSelectItems` so revealing files and workspaces on Windows supports paths containing commas, avoids false exit-code-1 errors, and shares consistent path validation.
- Align Windows CLI discovery, installed-client inventory, health checks, and `cliedit` supervision across strictly verified trusted-root `.cmd` npm shims, versioned Codex Desktop binaries, a shared constrained Node.js runtime path resolver (`platformproc.ToolPathFor`), and filesystem-identity-backed path authorization (including case-sensitive NTFS directories and approval-time re-verification).
- Use `platformfs.Rename` in `ManagedAtomicWrite` so atomic saves on Windows succeed over read-only targets with open delete-sharing readers.
- Parse RFC 8089 Windows `file:///C:/...` workspace URIs in Cursor project discovery and avoid false symlink errors on Windows case/short-path variants when opening library PDFs while still rejecting symlinks and NTFS directory junctions.
- Eliminate `unsafe.Pointer` conversion warnings in Windows Credential Manager (`internal/credentials/credential_windows.go`), prevent Windows confirmation dialogs from deadlocking if dismissed without matching a button callback (`internal/desktop/desktop_windows.go`), and close resumed thread handles immediately per helper call in Windows process supervision (`internal/platformproc/supervise_windows.go`).
- Enable native Project Material actions on Windows (File Explorer reveal, default app open, VS Code workspace/task launch, PowerShell terminal execution with literal path arguments including Unicode names, and `.venv\Scripts\python.exe` virtual environment detection).
- Use an inert Windows system command path in Codex MCP isolation overrides, harden Windows local stdio MCP servers against UNC/reserved paths and LOLBins while enforcing UTF-8 Python stdio and `platformproc.ToolPath()`, and extend Windows CI / Python governance test portability (`go vet ./...`, Project Materials, and Git Bash resolution).
- Accept Windows `.exe`/`.cmd`/`.bat`/`.com` drive-letter CLI override paths (including forward-slash forms in `internal/cli` discovery) in studio settings and connection diagnostics while rejecting UNC/device namespaces, drive-relative paths, script extensions, and NTFS alternate data streams.
- Add a Windows WebView2 Runtime preflight matching Wails' `ClientState\EBWebView` + `EmbeddedBrowserWebView.dll` resolution, plus a localized native startup error dialog routed from both preflight and Wails' fatal `ErrorHandler` (suppressed when `SCI_STATION_NO_STARTUP_DIALOG=1`).
- Sync the Windows native window background color (releasing replaced GDI brushes), DWM dark/light title bar, and native menu theme with workspace appearance, High Contrast state, system theme changes, and attached workspaces; provide an embedded PNG runtime window icon fallback; and localize Windows native menu labels to File Explorer.
- Embed deterministic Windows PE resources (app icon resource ID 3, `VS_VERSION_INFO` metadata from `VERSION`/`BUILD_NUMBER`, and a Per-Monitor DPIv2 + Windows 10/11 application manifest) during `package-windows-release.ps1` builds under an exclusive lock and verify them structurally in `verify-windows-package.py`.

## [0.1.0-beta] - 2026-11-30

This beta targets Apple Silicon Macs running macOS 15 or later and Windows 11 x64. The Windows Beta focuses on workspaces, projects, the paper library, opening original PDFs, single-seat chat, and multi-seat Roundtable. PDFKit passage selection, page annotations, OCR, local PDF conversion, and integration with Apple Calendar and Reminders belong to the macOS app. Roundtable setup includes a wooden seating plan, a searchable model picker grouped by provider, and private checks for single-seat discussions when the budget allows.

Choose the macOS or Windows package on the release page. On macOS, download the DMG or ZIP and move `Sci-Station.app` to Applications. Both platforms ship under the same tag after their release checks pass. [GitHub Releases](https://github.com/Funyday-k/Sci-Station/releases) · [Report a problem](https://github.com/Funyday-k/Sci-Station/issues)

请在发布页按系统选择安装包。macOS 用户下载 DMG 或 ZIP，将 `Sci-Station.app` 放入「应用程序」。Windows 用户可解压 `windows-amd64` ZIP，然后运行 `Sci-Station.exe`。 [下载安装](https://github.com/Funyday-k/Sci-Station/releases) · [反馈问题](https://github.com/Funyday-k/Sci-Station/issues)

- Keep project previews, Roundtable file reads and reviewed file saves tied to the selected directory throughout each operation.

<details>
<summary>Full beta changelog</summary>

### Added

- Restore the wooden Roundtable tabletop illustration via theme-aware palette tokens, place discussion presets at the top of Roundtable setup, center **Add model** with one-click cross-provider suggestions until a seat is added, group models by provider with a logo rail in the model selector, prompt a single-seat chair to seek a private check when steps and tool budget allow, fold project file access and continuous progress into **Advanced**, and consolidate duplicate composer attachment/plugin buttons into the `+` menu. The chair can finish with the available evidence if the private check fails or the budget runs out.
- Migrate `studio.js` and `research-forms.js` to feature-split native ES modules (`modules/studio/{entry,dom,diff,settings-bridge,setup,room,composer}.js` and `modules/research/{entry,dom,wiki,files}.js`) loaded via a single `<script type="module">` entry per page with no build layer, replace icon/badge/diff/turn/wiki/file/breadcrumb/search `innerHTML`/`outerHTML` sinks with pure DOM APIs (ratcheting `html_sinks` from 48 down to three built-in SVG illustrations), and add `tests/lib/esm-vm-loader.cjs` plus `tests/unit/esm-modules-and-sinks.test.cjs`.
- Decompose `studio.html` into Go partial templates (`partials/studio-setup.html`, `studio-room.html`, `studio-diff.html`, `studio-dialogs.html`), split `studio.css` into per-feature stylesheets (`studio.css` 671 lines, `studio-diff.css`, `studio-setup.css`, `meeting-room.css`), remove dead legacy shell rules (`.topbar`, `.view-tab`, `.sidebar-collapsed`, `.sidebar-open`, `.scrim`, `body { position: fixed }`), and eliminate all `!important` declarations from studio styles (repo total `important_lines` down to 2).
- Apply progressive disclosure (`<details class="disclosure">` titled *Advanced* / *高级选项*) to MCP connector settings, literature discovery & MinerU conversion forms, and collaboration budgets, with auto-opening on non-default values or validation errors, structured add/remove rows for JSON argument arrays, accessible `<label>` + help text, `aria-live` error announcements, and write-only Keychain token references.
- Serve Settings on its own `/settings` shell surface (`settings.html`, `settings.css`, `settings.js`) with a centered readable content column, per-section descriptions, and `role="status"` feedback, loading only settings assets (5 stylesheets, 6 scripts), removing `body.settings-mode`, and preserving legacy `/studio?view=settings|plugins`, `Cmd+,`, and `sci.settings.entry` back-navigation. Both desktop Settings routes support direct model configuration and API key management.
- Declare CSS inline-size containers on shell regions (`.workspace-region`, `#context-rail`, `dialog`), migrate page and component responsive rules to `@container` queries, and consolidate viewport `@media` widths to 3 documented shell breakpoints (`680px`, `999px`, `1000px`).
- Consolidate base form/button/dialog controls and shared workbench components (`card`, `empty-row`, `action-link`, `badge`/`status-badge`, `menu`, `drawer`, `disclosure`, `diff-view`, `page-header`, `toolbar`) into `components.css` with unified focus rings, disabled styling, and reduced-motion support, enforced by `base_control_allowlist` in the frontend metrics ratchet.
- Consolidate all theme palettes, semantic colors, 6-step type ramp, 3-step border radii, 4px spacing scale, and named z-index layers into `tokens.css`; drive dark mode solely via `[data-theme="dark"]`, remove legacy `color-themes.css` alias patches, and verify WCAG AA contrast across all 16 locale × theme × color-theme combinations.

- Introduce pilot semantic tokens (`tokens.css`) and shared card, empty-row, action-link, and quick-add components (`components.css`); deduplicate today’s tasks between Home’s Today and Calendar widgets, render empty AI Review as a compact status row, and organize Project Overview into a top summary strip, two-column work area, and bottom Quick add row for empty modules.
- Highlight added, removed and context lines with `+`/`−` gutters in the CLI file-edit approval dialog with accessible change markers and a unified footer. Large proposals display the complete unified diff as plain text.
- Navigate directly from route-only AI Lab plugin catalog entries (such as Literature recommendations) to the in-app tool with an arrow affordance, preserving project and draft context on return.
- Consolidate the PDF Reader into two header rows (global bar with title/back/byline plus one reader toolbar with primary *Discuss selection* and a keyboard-accessible **More** menu) and adopt semantic light/dark warning tokens for reader notices.
- Consolidate the Roundtable room to two header bars (global bar plus a single page bar holding title, status, seats, agenda, stance summary, and CLI file editing), move Research Records into the meeting overflow menu, combine conversation and viewpoints into tabs of one in-room side panel, and scope global Ask AI to the active meeting.
- Expand only the active project by default in the navigation sidebar while honoring explicitly expanded or collapsed projects, and default the AI conversation sidebar to collapsed (persisted in workspace `shellLayout`) so AI pages start with a single sidebar (≤ 260px).
- Align Home and project widgets to shared grid rows. Browse conversations in a separate sidebar and switch between single chat and Roundtable in one toolbar. The new-chat composer groups the project, files, plugins, model and supported reasoning levels. Research tools have individual views with a back action.
- Manage the shared data and paper location in Settings. A fresh desktop installation starts with a per-user Application Support folder, while existing installations reopen their selected data directory.

- Create a named research workspace from either template, optionally include local examples, and change the workspace name from its menu. Projects can have their own color and symbol.
- Press Space over a selection in the library to preview a local PDF in its default application.
- Manage workspace prompts for agenda planning, discussion and single-seat paper reading. Review changes before applying them and restore the built-in instructions by workflow.
- Set discussion tool budgets and choose whether each model-requested file or statement read needs a one-time decision. Review pending reads in Roundtable, AI Lab or the AI side panel.
- Manage reusable workspace task tags with separate background and text colors, and filter global or project tasks by tag. Deleting a custom definition restores default colors on tasks that use the tag.

- Query project graphs for reading order, core references missing from the project, citation updates, saved research outcomes that need review, claim evidence gaps, method lineage, and connecting paths. Open the supporting source or share a query preview in AI Lab.
- See missing source evidence from published AI Lab results in the project overview and Home, including results that have no saved note or task.
- Restore the inspector and single-seat AI side panel across the workstation, with resizable panels, a collapsible project tree and draggable project tabs remembered by each workspace.
- Rename, search, archive, and reopen single-seat conversations in AI Lab. Save unsent questions and follow-ups to the active research root and recover them without sending a model request.
- Inspect each single-seat run's saved settings, source versions and timeline in AI Lab. Retry an incomplete run from its saved input using current settings and fresh approvals.
- Review supported Codex or Claude Code file-change requests in the desktop meeting. Forward a one-time decision, cancel the run, and check the outcome reported by the CLI that applies the change.
- Import a paper's Markdown source or adopt a verified PDFKit or MinerU conversion. AI Lab can find and cite its sections and lines, reopen a reviewed quote, and display evidence-linked comparison rows or candidate research tasks.
- Inspect MinerU figure attachments before saving, view saved paper figures offline, and locate figure captions in AI Lab. The body preview flags missing images and PDFKit extraction limits.
- Build and launch the combined macOS research workstation with `make run`. Its native window hosts the shared library, PDF reader, project tools, AI Lab, and multi-seat Roundtable.
- Keep one copy of a paper across projects with independent pins, ordering and core status. Preview imports, resume failed items, organize collections and tags, and export citations from the library or reader.
- Follow individual references between Wiki pages, tasks and source passages. Preserve reading position, selected-text offsets and the PDF fingerprint when returning from a meeting.
- Review proposals to write meeting results to notes or tasks, retry a confirmation and recover decisions after a restart. AI Lab can reopen a single-seat session and export redacted diagnostics.
- Let single-seat and Roundtable models propose discovery and reads on trusted project research connections. Review each destination, resource or tool and its arguments in the desktop app, and inspect approval outcomes and retry times in the run timeline.
- Configure project-specific HTTPS and local stdio research connections in AI Lab. Store bearer tokens and device trust in Keychain, review each resource read or allowlisted read-only tool call, and attach a selected excerpt with its consent receipt.
- Preview, enable, and trust local Markdown skills for a specific project. Save an optional public MCP resource endpoint, with confirmation before each connection.
- Ask about a paper by its position, a numbered figure, or an equation in AI Lab and the AI side panel. Preview the matched original passage and confirm it before sending.
- Inspect each single-seat claim’s citations and reopen verified source excerpts. Formal research templates require cited source text before entering human review.
- Search the active project’s Markdown papers, notes and text materials offline. Optionally use deterministic local ranking, rebuild an index and open the verified original passage by line.
- Choose project modules and dashboard widgets, create tasks with optional project and paper associations, and explicitly connect selected Apple calendars and reminders. Literature discovery keeps ranked runs, filters and feedback.
- Save MinerU tokens and credentials for OpenAI-compatible model profiles in macOS Keychain. The desktop model directory shares these profiles between research workflows.
- Added shared coding-agent guidelines in `AGENTS.md`, imported by `CLAUDE.md`, and included both files in documentation checks.

### Changed

- Open AI once, then choose a single research chat or a multi-seat Roundtable. Work without a project or select one explicitly. Review transferred questions, recent public messages and attachments in a draft before sending.
- Edit a project from its sidebar context menu and independently collapse its modules. Home and project overview place cards using their content height and share a compact layout control.
- Start a paper import with a publication link or local PDF. Additional catalog fields are available on demand. Research, AI, Tools and Reader now share the shell layout and panel space.

- Use one shared sidebar for workspaces, projects and page navigation. Project modules sit beneath the active project, settings stay at the bottom, and compact windows open navigation on demand. The top bar keeps history, location and contextual tools.
- Open object details, reader annotations or AI explicitly, and pin a panel when it should remain open across views. Selecting a paper no longer opens details, and closing a panel returns focus to its entry point. The global Inspector button has been removed.
- Use neutral backgrounds and quieter buttons across the workbench, with color reserved for primary actions and meaningful status. Shared text sizes, lighter headings and familiar action icons reduce visual density; the PDF reader follows the selected appearance. Dashboard cards follow their content height.
- Library, Wiki, Tasks and AI Lab prioritize import, creation or starting the current workflow.

- Remember each workspace by its folder identity. If a different folder occupies its saved location, Sci-Station returns to the workspace chooser. Re-selecting a moved workspace retains its existing settings and credential scope.

- Sci-Station now builds from one Go/Wails module at the repository root. The single macOS executable retains the launch animation and uses the Roundtable icon.
- A first launch uses a separately chosen research workspace. Keep the previous app’s files and follow the [workspace recovery guide](https://github.com/Funyday-k/Sci-Station/blob/v0.1.0-beta/docs/workspaces.md) to verify a Go prototype backup and restore it into a separate workspace.
- Roundtable discussions and continuous runs use read-only project file access. AI-file changes go through a host-initiated CLI session and its review controls. Existing meeting histories retain old edit records.

### Fixed

- Keep the PDF Reader controls and More menu on one toolbar row in compact English windows, leaving two header rows above the paper.
- When you confirm a different project directory, single chats, Roundtables and their drafts start fresh. Shared papers, project notes and files in the old and new folders stay available in their original locations.
- Roundtable checks every selected project's combined rule limits before starting a batch import. If a later write fails, the import identifies the projects already completed.
- Roundtable uses the research project ID and its current directory for project operations. Project and paper records adopt version 1 on a normal save.
- Honor the AI module setting for both chat modes, show pending and failed research loads, and defer optional rendering and assistant scripts until first use.
- Resume a known MinerU submission after restarting the app. Check an uncertain batch before explicitly starting another one.
- Restrict the environment used for local model CLI diagnostics.

- Keep the retry time for model-requested MCP reads stable during a cooldown, and honor a longer wait requested by the service.
- Download the local OpenAPI contract for research projects, module settings, shared literature, AI Lab and Roundtable. New AI Lab sessions use `projectId`; existing clients can still create them with `project_id`.
- Project paper imports and linked Wiki saves can complete concurrently. Project removal keeps the shared paper. Shared deletion previews affected records, and Wiki pages with a missing paper retain their source and remain editable.
- Home opens the task calendar directly. Editing a library search term preserves the insertion point and input-method selection.

- When switching workspaces, the previous workspace stays locked until its final meeting, CLI edit and local request writes finish.
- Close the desktop window during an active meeting or a native folder picker. Pending operations are cancelled, committed records are preserved and the next process can immediately reopen the workspace.
- Verify the active folder grant whenever a meeting accesses a project file.

</details>

## Swift preview [0.2.0] - 2026-10-16

### Fixed

- Keep the welcome page scrollable so its content cannot push sidebar navigation outside the window.
- Return local MCP startup/initialize errors without reading the exit status of an unstarted or still-running process.
- Preserve unsaved paper edits when changing project membership, core status, pins and project classification; safely compensate a failed metadata mirror without overwriting newer associations.
- Require actual paper text and references in reading-note writeback drafts; keep experimental sidecar scaffolds out of approval and distinguish source checks from scientific review.
- Keep read pagination arguments optional and let models correct invalid tool JSON within the existing budgets and approval boundaries.
- Preserve paper intent and executed evidence through approval/resume; recheck edited drafts. Older pending paper writes without evidence snapshots remain readable but require a fresh body read before approval.
- Pair a pending write with an explicit not-executed tool result before sending revision feedback, preserving provider protocol ordering.
- Keep exported BibTeX entry keys aligned with app citekeys while preserving provider fields; reject damaged existing bibliography files without overwriting them.

### Changed

- Verify packaged-app navigation with an independent native macOS UI runner using an isolated initial state and a real Library button click.
- Migrate five Markdown repository checks to isolated Swift Testing suites while retaining equivalent assertions and the remaining integration runner.

- Added contribution/security policies, Issue/PR templates, ownership, versioned backlog, ADR/RFC records, and checked app/runtime version boundaries.
- Added documentation/version/traceability/runner-organization gates and an aggregate required CI check; release tags must point to a commit reachable from main.
- Grouped legacy core verification into domain suites and shared fixtures while preserving check identifiers; unmatched local filters now fail explicitly.
- Corrected the 0.1.0 product status to Developer Preview; tag-triggered publication defaults to prerelease.
- Public release automation now uses verified certificate-free distribution: ad-hoc app/sidecar signing, entitlement and bundle-integrity checks, SHA-256 checksums, macOS install/upgrade smoke tests, and GitHub build provenance. Developer ID signing and Apple notarization are intentionally not required.

## [0.1.0] - 2026-07-11

### Added

- Added a cancellable workspace session coordinator so overlapping open/create requests cannot publish stale state.
- Added Swift Testing coverage, macOS CI, repository-hygiene checks, and a Codex build-and-run environment.
- AI Lab now shows a visible collaboration/status rail with runtime, evidence, writeback, Prompt, and MCP summaries derived from existing run state.
- Prompt patch review now records rationale/source, impact scope, rollback hints, and explicit Apply/Reject decisions.
- Skill Manager now exposes catalog/search/import/toggle/trust basics with confirmation before enabling or trusting workspace skills.
- Structured architecture, module, process, testing, versioning, release, roadmap, and template documentation.
- AI-executable Proposal workflow and implementation-summary template.
- Gitignored user feedback intake area for user requests, bugs, questions and feature ideas.
- Design-system foundations: extended `SciStationDesignTokens` and a reusable component kit.
- AI Lab selection actions for explaining, summarizing, and creating Todo drafts from selected PDF text.

### Changed

- Set macOS 15 and Apple Silicon as the supported baseline, aligned local Xcode builds with Sign to Run Locally, and made certificate-free release packaging default to ad-hoc signing with an explicit unsigned option.
- Reworked the AI Lab conversation and composer into a borderless, responsive layout that remains usable at narrow window sizes.
- Tightened home, project, library, settings, PDF, and shell layouts for more stable native macOS resizing and presentation.
- Consolidated tracked development, validation, compatibility, signing, and release guidance in `docs/DEVELOPER.md`; local process notes under `docs/development/` are no longer versioned.
- Updated AI platform documentation to state Swift Loop is the production default, sidecar/Auto remain experimental, and synthetic/sample evidence is not production evidence.
- AI Lab writeback status now treats Brief/Wiki/Tasks as first-class target kinds with target path, diff/summary, risk, and approval state.
- Localized AI Lab assistant modes, refined reasoning and tool-call presentation, and improved the PDF reader right rail.
- Extracted `TodoQueries` and `AgentStreamStore` to reduce unnecessary app-wide updates.

### Fixed

- Prevented workspace-relative file operations from escaping the selected Research Root during imports, moves, and legacy migration.
- Removed SwiftUI state-update loops and unstable layout feedback paths that produced runtime warnings during navigation and resizing.
- AI run records now retain runtime provenance, prompt metadata, and fallback reasons across replay/debug paths.
- Remote MCP status now reports discovery, credential resolution, and liveness instead of collapsing to a generic unsupported state.
- Sidecar production workflows now block artifact drafts when real workspace evidence is unavailable instead of packaging sample evidence as production evidence.
- The AI assistant can now read user-selected PDF text through the selection action bar.

### Known Issues

- Certificate-free distribution requires users to confirm the first launch through Finder or macOS Privacy & Security because the app is not Developer ID signed or notarized.

[Unreleased]: https://github.com/Funyday-k/Sci-Station/compare/v0.2.0-beta...HEAD
[0.2.0-beta]: https://github.com/Funyday-k/Sci-Station/releases/tag/v0.2.0-beta
[0.1.0-beta]: https://github.com/Funyday-k/Sci-Station/releases/tag/v0.1.0-beta
[0.2.0]: https://github.com/Funyday-k/Sci-Station/commit/5fa221683aef9750ba308d024227354f7ac07a8a
[0.1.0]: https://github.com/Funyday-k/Sci-Station/commit/d80d43ee706fdf5179772f326cc1dc390a43a723
