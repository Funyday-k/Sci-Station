# Sci-Station developer guide

Use [CONTRIBUTING](../CONTRIBUTING.md) for change review and [GOVERNANCE](GOVERNANCE.md) for required checks and releases. The Go/Wails host shares the research services and embedded frontend across its macOS and Windows desktop adapters. [Workstation architecture](architecture/ADR-0004-roundtable-workstation.md) · [Windows desktop and release decision](architecture/ADR-0007-windows-desktop-release.md)

## Build and run

Use Go 1.26, Node.js for frontend tests and Python 3 for repository and packaging checks. Run commands from the repository root. The Go build uses the committed module checksums and embeds the frontend assets in the executable.

The macOS commands below require Apple Silicon, macOS 15 or newer, and Xcode Command Line Tools. The Windows Beta targets Windows 11 x64 with the Evergreen WebView2 Runtime. Its release job builds and exercises the native Wails executable on a Windows x64 runner. [WebView2 Runtime distribution](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)

```sh
make run          # build and open the desktop app
make test         # fast Go + pure Node unit tests
make check        # repository hygiene, docs, versions, frontend metrics, governance tests
make test-ci      # full CI-parity local check (check + gofmt + vet + race + coverage + Node)
make test-smoke   # build .app and run the standard macOS native smokes
make test-browser # run the classic Playwright compatibility suite against one headless binary
```

`make run` builds and opens the desktop application. `make app` builds and verifies it without opening it (`packaging/macos/build.sh` runs `verify.sh` automatically), and `make verify` re-checks an existing bundle. Use the same `APP_OUTPUT` for both if you choose a separate build location. The app reads its version and build number from [VERSION](../VERSION) and [BUILD_NUMBER](../BUILD_NUMBER). Normal development needs no DMG or ZIP.

Use a disposable workspace for manual checks. The desktop application accepts an explicit root; its native folder chooser and the Workspace menu also let you create and open roots. Browser-only testing uses the same services through a loopback server. Choose a new or disposable data path.

```sh
make headless
build/bin/sci-station-server serve -port 18765 -data-dir /path/to/test-workspace
```

Open `http://127.0.0.1:18765/research`. Open the macOS app to exercise PDFKit, EventKit, dialogs, menus and trusted window callbacks.

## Code map

| Area | Entry points | Responsibility |
| --- | --- | --- |
| Executable | [cmd/sci-station/](../cmd/sci-station/) | Start the shared host in desktop or headless builds. |
| Desktop host and API | [internal/desktop/](../internal/desktop/), including [workspace_shell.go](../internal/desktop/workspace_shell.go) and [api.go](../internal/desktop/api.go) | Coordinate the native Wails adapters, active workspace, validated navigation, loopback origins and API routes. |
| Frontend | [web/static/](../web/static/) | Store the embedded HTML, CSS, JavaScript and assets. The host serves assets at `/static/`. Update shared interface text through the interface catalog. |
| Research records | [internal/research/](../internal/research/), [internal/workspace/](../internal/workspace/) | Workspace and project identity, domain records, versions, revisions, papers, Wiki, material paths, tasks and reviewed writes. |
| Research connectors, discovery & MinerU | [internal/connectors/](../internal/connectors/), [internal/discovery/](../internal/discovery/), [internal/mineru/](../internal/mineru/) | Read-only MCP HTTP/stdio connectors and leak guard, versioned literature discovery and ranking, and MinerU PDF conversion orchestration. |
| AI Lab, meetings and reports | [internal/meeting/](../internal/meeting/), [internal/deliberation/](../internal/deliberation/), [internal/sessionstore/](../internal/sessionstore/) | Shared meeting engine supports single-seat runs and multi-seat Roundtable, stable evidence references, turn history and resumable results. |
| Models, CLI access and credentials | [internal/gateway/](../internal/gateway/), [internal/cliedit/](../internal/cliedit/), [internal/credentials/](../internal/credentials/) | Provider connections, session-specific CLI decisions and platform-protected credential storage. |
| Plugins | [internal/plugins/](../internal/plugins/) | Load and check versioned plugins. |
| Packaging and verification | [packaging/](../packaging/), [tests/](../tests/), [Tools/](../Tools/) | Build and verify platform packages, exercise frontend behavior and native workflows, and run repository and release checks. |

## Loopback HTTP API

Open `/api-docs` or `/api.html` on the running workstation's loopback address for the API guide. Download the machine-readable contract from `/openapi.json`.

Send `X-Sci-Station: 1` on write requests and on reads protected by the local request marker, including Knowledge V1 reads. Use `localhost` or `127.0.0.1` and the listener's current port. If you send an `Origin`, it must match `http://` plus the request's `Host` exactly. Requests subject to the marker check return `403` when `Sec-Fetch-Site` is `cross-site`. Use `application/json` for JSON writes and `multipart/form-data` for uploads. Research `DELETE` requests with no body may omit `Content-Type`.

Desktop operations that require an in-memory window proof also check their own header.

- `X-Sci-Station-Credential-Session` for model profile management and saved MinerU credentials.
- `X-Sci-Station-Connector-Session` for AI Lab connector management and execution.
- `X-Sci-Station-Connector-Review` for external research reads that require one-time approval.
- `X-Sci-Station-CLI-Session` for current-window CLI edit requests.

## Knowledge V1 local API

The desktop listener serves the routes below under `/api/research/knowledge/`. Every request requires `X-Sci-Station: 1` and `?project=<id>`. Send writes as `application/json`. The listener enforces the active workspace, the project's current directory grant and the Citation Graph module. Each record's evidence and linked claims are checked against the same project scope. [Record, review and recovery contract](rfcs/RFC-0001-knowledge-v1-review-and-recovery.md)

| Method and path | Inputs and result |
| --- | --- |
| `GET records` | List visible records with status, source health and byte digest. |
| `GET records/{id}` | Read a visible record, including the primary content for editing. |
| `GET records/{id}/history` | Read the published revision referenced by the record. |
| `GET records/{id}/history/{revision}` | Read a specific accepted revision. |
| `GET records/{id}/review-parents` | List authorized accepted revisions to choose from when the primary or its review metadata needs recovery. |
| `GET lookup` | Query `alias` and return all visible matching candidates. |
| `POST sources/preview` | Read one authorized local Markdown line range or PDF page. Send the source's `representation`, `path`, `locator` and optional `paper_id`. Include its saved `sha256` to check the original binding, or omit it to capture a digest for a draft. The response includes `health`, the matching digest and available passage text (up to 32 KiB). A changed source returns its health alone. |
| `POST drafts` | Pass `operation_id`, `format` (`markdown` or `yaml`) and `raw`. Omit `expected_byte_sha256` when creating a draft. Supply the loaded byte digest when editing. |
| `POST review/preview` | Pass `operation_id`, `id` and `expected_byte_sha256` to get the exact proposal and its review digest. Supply `parent_revision_id` when explicitly selecting a historical parent for recovery. |
| `POST review/accept` | Pass the same `operation_id`, `id` and `expected_byte_sha256`, plus the preview's `payload_sha256` and the human `reviewer`. |
| `POST review/reject` | Pass the original `operation_id` to discard the pending approval. |
| `POST archive` or `POST restore` | Pass a new `operation_id`, `id` and `expected_byte_sha256`. |
| `GET recoveries` | Preview visible recovery copies, affected revisions, disk use and approval tokens. |
| `POST recovery/reconcile` or `POST recovery/cleanup` | Pass `operation_id` and the current `preview_token` after explicit approval. Cleanup removes resolved recovery copies. |
| `POST rebuild` | Pass `{}` to rebuild the authorized projection and return its record count. |

HTTP `409` means the operation must be reviewed against the current record or authorization. Switching workspaces cancels pending requests. Pending review proposals are tied to the live workspace session. Reopen the recovery preview after an interrupted write to inspect its persisted operation before taking further action.

## Desktop layout and AI navigation

The [workspace shell](../web/static/workspace-shell.html) renders navigation, the project tree, a toolbar and a single content region for every desktop route. Pages supply optional sidebar, breadcrumb and tool content through Go templates. Document pages use the shared page heading and gutters. Chat, Roundtable and Reader use the available viewport and own their internal transcript or PDF scroll area. Width and panel placement are managed by the shell. Home and project overviews use a row-aligned CSS grid. AI uses a second independently collapsible pane for conversation history. Settings substitutes its own categories for the regular navigation and restores the originating route on return.

Roundtable declares feature assets in inert `template[data-view-assets]` groups in `studio.html`. The shell activates them at their declared cascade position. Project navigation, handoff and composer controls are shared by setup and the room. Creating a meeting prepares the room before submitting the draft. Document review and plugin tools load at their own entry points, and the AI rail can request the shared Markdown renderer separately.

The sidebar has one AI entry. The native Workspace menu groups Chat and Roundtable under AI. The header changes between Chat at `/lab` and Roundtable at `/studio`. Each mode remembers its last conversation or empty state within the current workspace and project scope. Starting a run and transferring context for review remain explicit actions. Settings has its own route at `/settings`. Link directly to a category or control with `/settings?section=…`.

## Workbench layout rules

UI changes and reviews apply the mandatory 4-step Design-First UI Workflow and visual grammar ("Quiet Chrome, Rich Content") defined in the [UI Design System](UI-DESIGN-SYSTEM.md), alongside these layout and interaction rules across all desktop surfaces:

- **Workspace navigation.** Projects opens the index directly below Home. My Projects folds the project tree independently of the navigation rail. The tree precedes the route-specific sidebar block on every workspace surface. Ask opens beside the current object and can expand into Chat. Chat and Roundtable share a header switch and a Conversations button. The modern AI workspace starts with history open and primary navigation collapsed. Search conversations in the workspace palette. The history drawer replaces the docked pane at widths up to 780 px. Escape returns keyboard focus to its button.
- **Horizontal bars:** render at most two horizontal bars above the main content area (the global workspace bar plus at most one page bar), with an optional single-line status foot below content.
- **Sidebars:** show at most one sidebar by default. Use the icon rail when showing history. In the modern reader, open with the icon rail and a closed inspector. Keep each pane's toggle reachable at both desktop widths.
- **Primary actions:** place at most one primary-styled action per page. Secondary and lower-frequency actions use secondary, ghost, action-link or overflow-menu controls.
- **Empty states:**
  - modules with no data render as a compact row (≤ 56px tall);
  - reserve a full empty card strictly for first-run onboarding;
  - render at most one full empty card per screen.
- **No first-viewport duplication:** the same record (such as an active task, paper or note) appears at most once in the first viewport.
- **Command parity:** frontend menus and toolbars for actions that also exist in the native macOS menu dispatch the same command IDs so behavior and availability stay consistent.

## Shared UI components

`web/static/components.css` owns base element styles (`button`, `input`, `select`, `textarea`, `dialog`) and shared workbench primitives using semantic tokens from `web/static/tokens.css`. Page stylesheets must not declare bare base-element rules for these controls; `Tools/scripts/check-frontend-metrics.py` enforces this through `base_control_allowlist` and tracks HTML component contracts (`unclassed_buttons`, `button_variants_without_base`, `nonstandard_dialog_footers`, `raw_preference_checkboxes`) against [Tools/frontend-metrics.json](../Tools/frontend-metrics.json). All interactive controls share one focus ring (`2px solid var(--focus-ring)` with `2px` offset), one disabled state (`opacity: 0.48; cursor: not-allowed`), one radius per size (`--radius-sm` controls, `--radius-md` cards/menus, `--radius-lg` dialogs), and honor `prefers-reduced-motion: reduce`. See [UI-DESIGN-SYSTEM.md](UI-DESIGN-SYSTEM.md) for the full design system and how to preview all canonical primitives on the dev-only Living UI Kit route (`/dev/ui-kit` when `SCI_STATION_DEV_UI_KIT=1`).

| Component | Markup contract | Localization attributes | Keyboard behaviour |
| --- | --- | --- | --- |
| Buttons | `<button type="button" class="button [primary\|secondary\|ghost\|danger]">` or `.btn-icon` / `.icon-button` / `.workspace-icon` | `data-l10n-text` / `data-en`; icon-only buttons require `aria-label` + `data-l10n-aria-label` (or `data-en-aria-label`) | Native `Enter`/`Space` activation; visible focus ring on `:focus-visible` |
| Form fields & switch | `<label>` wrapping or `for`-linked `<input>`, `<select>`, `<textarea>`, or `<input type="checkbox" role="switch">` | `<label>` text with `data-en` / `data-l10n-text`; input hint attributes localized via `interface-catalog.json` | Standard tab order; switch toggles on `Space` |
| Dialog & footer | `<dialog aria-labelledby="…">` containing a `.dialog-head` header, `.dialog-body`, and `<footer class="dialog-footer">` with optional `.dialog-footer-leading` / `.dialog-footer-trailing` groups | Heading `data-en` / `data-l10n-text`; close button `aria-label` | Modal `Escape` closes and restores focus to opener; `Tab` cycles inside |
| Card variants | `<section class="card card--primary\|card--secondary\|card--compact\|card--empty">` | Heading uses `data-l10n-text` / `data-en` | Static landmark container; interactive children follow normal tab order |
| Empty row | `<section class="empty-row">` with `.empty-row__title` and `.empty-row__meta` (≤ 56px tall) | `data-l10n-text` / `data-en` on title and status text | Non-interactive summary row (optional trailing `.action-link`) |
| Action link | `<a class="action-link" href="…">` or `<button type="button" class="action-link">` | Link label uses `data-l10n-text` / `data-en` (trailing `→` is decorative CSS) | `Enter` activates link (`Enter`/`Space` on button); high-contrast `:focus-visible` ring |
| Quick add strip | `<section class="quick-add-row">` with `.quick-add-row__label` and `.quick-add-row__items` containing `.action-link` items | `aria-label` + label text via `interface-catalog.json` | Sequential tab stops across empty-module action links |
| Badge / status badge | `<span class="badge">` or `<span class="status-badge status-badge--accent\|success\|warning\|danger">` | Status label localized via `interface-catalog.json` | Non-interactive indicator; never convey state by color alone |
| Menu | Trigger with `aria-haspopup="menu"` + `aria-expanded` + `aria-controls`; container `.menu` (`role="menu"`) with `.menu-item` (`role="menuitem"`) | Trigger `aria-label` and item text localized | `ArrowDown`/`ArrowUp`/`Home`/`End` navigate items; `Escape` closes and restores focus to trigger |
| Drawer | `<aside class="drawer">` paired with toggle button (`aria-controls`, `aria-expanded`) | `aria-label` or `aria-labelledby` localized | `Escape` closes overlay drawers and restores focus to trigger |
| Disclosure | `<details class="disclosure"><summary>…</summary>…</details>` | Summary label uses `data-en` / `data-l10n-text` | Native `Enter`/`Space` toggles `<details>`; auto-opens on validation error or non-default value |
| Diff view | `<div class="diff-view" role="region" aria-label="…">` containing `.diff-line` rows (`.diff-add`, `.diff-remove`, `.diff-context`, `.diff-hunk`, `.diff-header`) with `.diff-gutter` + `.diff-text` | Region `aria-label` localized; diff text rendered via `textContent` only | Scrollable region; line gutters (`+`/`−`) preserve non-color meaning |
| Page header & toolbar | `<header class="page-header">` (`.page-header__title`, `.page-header__subtitle`) and `<div class="toolbar">` | Title/subtitle and toolbar control labels localized | Standard horizontal tab order without wrapping above two bars |

Tests and smokes should select interactive targets using stable `id` or `data-*` / `data-testid` attributes rather than styling classes.

### Responsive containers and shell breakpoints

Page and component layouts respond to their owning container's inline size (`@container`) rather than the viewport width, because sidebars and the context rail change the content width inside a 900×620 or 1380×900 native window:

- **Shell containers (`container-type: inline-size`):** `.workspace-region` (`workspace`), `#context-rail` (`context-rail`), and `dialog` (`dialog`), alongside widget containers (`dashboard`, `dashboard-card`, `.room-context`, `#create-form`, `#meeting-board`).
- **Viewport `@media` widths (3 shell-level values maximum):**
  - `680px` (`max-width: 680px`) — compact global `.workspace-bar` utility controls;
  - `999px` (`max-width: 999px`) — switch sidebars and the context rail from docked columns into overlay drawers;
  - `1000px` (`min-width: 1000px`) — dock the context rail beside `.workspace-region` and enable multi-column desktop dashboard tracks.

### Native ES modules and test seams

The Go host embeds the authored JavaScript and CSS directly. `workspace-shell.html` restores the saved theme before the first paint and runs `modules/shell/entry.js` for shared navigation, sidebar and native commands. Research, Reader, AI Lab, Roundtable, Settings and Science Tools each add one surface entry under `web/static/modules/`. The standalone welcome window and Living UI Kit load their own entries. [ADR-0006](architecture/ADR-0006-frontend-build-layer.md)

- Import shared helpers by relative path. Keep surface initialization in its entry so importing a helper cannot mount another screen. Roundtable loads setup, room tools, file review and plugin assets when their views open. Its diff worker imports the same comparison code exercised by the unit tests.
- `tokens.css` and `components.css` supply the theme and controls. Shared navigation and reading styles support the surface stylesheets. Keep view-specific overrides in the owning stylesheet and update the entry-point budgets when removing assets.
- Use the exported navigation API within the frontend. Native menu dispatch enters through `window.SciStationNav.command`. The desktop host supplies document-scoped credential, connector and CLI review capabilities. Keep other feature APIs within the module graph.
- Render workspace text with DOM APIs. Scientific Markdown passes through DOMPurify as a document fragment. The built-in seating and preset illustrations own the three reviewed SVG sinks.
- Unit tests load ES modules in isolated VM contexts with `tests/lib/esm-vm-loader.cjs`. The architecture and DOM tests cover module entry points, global writes and HTML sinks. Run `Tools/scripts/check-js-types.sh` for the modules and JSDoc contracts included in `jsconfig.json`. Both `make check` and the repository hygiene CI job run this check.

## Work within the domain boundaries

- Put persistence and validation in the owning service or repository. The shell coordinates navigation and dispatch, and the frontend presents state. Share one paper and PDF, with per-project state kept as an association. Use test fixtures with conflicting revisions, missing references or partially completed operations when changing state transitions.
- Route project file actions through the current root, stable project ID, and current directory grant. Recheck grants at the point of use, including on cancellation, revoke, directory replacement or root switch. The hardened runtime is a bundle signing setting. The workspace grant is enforced by the application. Apple Calendar and Reminders have their own OS prompts.
- Project AI file edits are delegated to a supported local CLI running with its configured permission policy. Sci-Station presents the CLI's proposed action and forwards a one-time decision to the same live request. App-owned reviewed notes and tasks use the domain repository's revision and operation IDs. Cover refusal, cancellation, conflicts, restart and stale approvals when editing those paths.
- Keep PDF/Markdown evidence addressable by identity and revision. Add providers through the domain and gateway interfaces. Use isolated fixtures and keep provider keys in the platform credential store. Use [workspaces](workspaces.md) and [versioning](VERSIONING.md) when changing storage or recovery behavior.

## Verify a change

Node unit tests and their native helpers live in `tests/unit/`. Browser smokes live in `tests/smoke/browser/`, macOS native smokes and visual baselines in `tests/smoke/macos/`, and Windows checks in `tests/windows/`. Shared helpers and fixtures live in `tests/lib/` and `tests/fixtures/`. The installed-app Xcode UI suite lives in `tests/installed-app-ui/`.

For a new check, test the narrowest owning package first. Use isolated roots and fixtures. Run the repository checks when changing scripts, governance, versions or documentation.

```sh
make test-ci
```

The command above runs `make check` (`check-repository-hygiene.sh`, `check-docs-hygiene.py`, `check-version-consistency.py`, `check-frontend-metrics.py`, `check-js-types.sh`, `Tools/tests`, shell syntax, and release build-number checks), `gofmt`, `go vet -tags nogui ./...`, `go test -race -tags nogui -coverprofile` with the 75.5% coverage floor, and `node --test tests/unit/*.test.cjs`. The frontend metrics ratchet checks `web/static/*.css`, `*.js` and `*.html` against [Tools/frontend-metrics.json](../Tools/frontend-metrics.json); run `python3 Tools/scripts/check-frontend-metrics.py --print-baseline` to print updated counts when lowering a baseline. On a Mac with a logged-in graphical session, run `make test-smoke` (or individual smokes below) against a freshly built bundle.

```sh
make app
app=build/Sci-Station.app
node tests/smoke/macos/scientific-markdown-wkwebview-smoke.cjs
python3 tests/smoke/macos/macos-close-smoke.py "$app"
node tests/smoke/macos/workstation-workflow-smoke.cjs --native "$app"
node tests/smoke/macos/workstation-workbench-smoke.cjs "$app" "$TMPDIR/workbench-ui"
node tests/smoke/macos/workstation-modern-navigation-smoke.cjs "$app" "$TMPDIR/modern-navigation"
node tests/smoke/macos/workstation-modern-navigation-smoke.cjs "$app" "$TMPDIR/modern-picker" --model-picker
node tests/smoke/macos/workstation-native-menu-smoke.cjs "$app"
node tests/smoke/macos/workstation-storage-smoke.cjs "$app"
```

When Playwright is available (or pointed to via `NODE_PATH`), run `make test-browser` or `Tools/scripts/run-browser-smokes.sh <name>` to check classic route compatibility. The built-in browser scripts use classic HTML selectors and default to `SCI_STATION_MODERN_UI=0` for their test processes only. Run the modern navigation command above separately for the React interface.

The modern navigation smoke rebuilds a temporary test bundle from the current checkout and the generated frontend. It launches each viewport, locale and appearance group in an isolated home. Each group records four accents in `matrix.json`. It checks real hit targets, home card alignment, project tab positions, the task list and calendar, conversation search and history, paper details, PDF page navigation, and return to the library. Use it on a display that fits the 1380×900 content viewport. It leaves the user's installed app and research data untouched.

The `--model-picker` run uses one isolated workspace and a local catalog that refuses all model calls. It checks vendor and source search, same-name routes, draft preservation, keyboard dismissal, persistence after reload, star removal, local image decoding, control geometry and contrast across the same 32 combinations.

The shutdown smoke checks the signed app process and uses a separate test driver for window gestures. The workflow smoke exercises native PDF selection, a two-seat discussion, a refusal, confirmed writeback and return to the original passage after reopen, using a local model fixture. The workbench smoke checks calendar navigation, library search and selection, project switching and saved AI Lab appearance at 900×620 and 1440×900 in WKWebView. On the shorter GitHub virtual display, CI passes `--short-display` to exercise the same interactions at exactly 900×620 and 1440×620. It saves screenshots and observed results in the supplied output directory. The storage smoke starts the native app without command-line arguments in a disposable macOS home. It exercises default and custom data locations, scoped reopens, and recovery for missing or damaged selections. The native menu smoke exercises actual menu navigation and revocation of a window capability after switching roots. The Go and Node suites exercise CLI approval protocols with fixtures. To exercise an installed Codex executable against the isolated model fixture, run `SCI_STATION_TEST_CODEX=/path/to/codex node tests/smoke/macos/workstation-cli-edit-smoke.cjs --native "$app"`. Name the binary, model or CLI, OS version and test mode in validation reports. Finder approval, Keychain and EventKit prompts require separate observation.

## Package and install

Every public release publishes the macOS arm64 and Windows x64 packages together under one tag after both platform gates pass. Both sets of assets include SHA-256 checksums and provenance. Download the Beta from the release list. [Release workflow](../.github/workflows/release.yml) · [GitHub Releases](https://github.com/Funyday-k/Sci-Station/releases)

### macOS

Run these commands from the repository root to verify packaging locally.

```sh
Tools/scripts/package-release.sh --app build/Sci-Station.app
Tools/scripts/verify-release.sh path/to/Sci-Station.dmg
Tools/scripts/test-release-install.sh --native-ui path/to/previous.dmg path/to/candidate.dmg
Tools/scripts/test-release-install.sh --native-ui path/to/previous.zip path/to/candidate.zip
```

Installer smokes require two archives with the same app version and a lower build number on the first. Put their SHA-256 sidecars beside the archives. CI makes the lower build from the same checkout and tests both formats on macOS 15 using disposable application and research directories. The fixture verifies install, overwrite, persistent data reopening and rollback for those builds. The `--native-ui` option adds an independent Xcode test target that launches the exact installed bundle and clicks between Home and Library after the initial install and upgrade. It requires a graphical macOS session. CI always enables it for both archive formats. Record any specific historical release upgrade test separately.

The macOS DMG and ZIP contain an ad-hoc signed app with hardened runtime. The verifier checks the expected signature, app layout, arm64 and macOS deployment target, plus archive integrity and checksum. This build stores credentials in the user's file-based login keychain. Enforcing device-only accessibility requires a provisioned access group and the macOS data protection keychain. Downloaders may verify provenance with `gh attestation verify path/to/Sci-Station.dmg --repo Funyday-k/Sci-Station`. If macOS blocks first launch after download, check the download source and hash before explicitly choosing **Open Anyway** for Sci-Station in **System Settings → Privacy & Security**. [Apple keychain implementations](https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains)

### Windows

Use an NTFS directory for the Windows Beta workspace and external project folders. The current grant format records 64-bit file identities and rejects filesystems with wider identifiers, including some ReFS volumes. The app uses an embedded offline PDF parser for import and WebView2 for displaying originals.

Use the Windows x64 package attached to the same release. Verify the package checksum and exercise the actual packaged native window using a disposable profile and workspace. Core checks cover launch and relaunch, workspace and project navigation, library import, opening the original PDF, and a basic chat and Roundtable flow. Document the Windows version and test mode. Native Windows Server runner results, browser-only checks, and cross-compilation each record a different level of evidence from hands-on Windows 11 client validation.

PDFKit passage selection, page annotations, OCR and local PDF conversion remain macOS features. Apple Calendar and Reminders use the macOS EventKit integration. Review those controls separately from the shared library, project and task data.

See [versioning](VERSIONING.md) for tag, macOS bundle version and build number rules. Daily builds and published releases use the same application source and separate acceptance steps.
