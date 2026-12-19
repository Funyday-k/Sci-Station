# Sci-Station UI Design System and Workflow

This document defines Sci-Station's visual design grammar, information-architecture (IA) conventions, canonical component contracts, and the mandatory **Design-First UI Workflow** for every frontend and desktop shell change.

Use [DEVELOPER.md](DEVELOPER.md) for architecture and test commands, [web/static/tokens.css](../web/static/tokens.css) for semantic tokens, and [web/static/components.css](../web/static/components.css) for shared component styles.

Work from [the user's result down to the implementation](UI-DECISIONS.md#start-with-the-result) before choosing components. Apply the same placement and action rules to first-party views and extensions. A new capability can fit an existing action without adding a new surface.

## Mandatory 4-Step Design-First UI Workflow

All UI changes—whether fixing a visual defect, adjusting layout or navigation, or adding a new view—MUST follow these four steps in order. Do not ship isolated single-file patches directly to HTML, CSS, or DOM scripts.

1. **Systemic pattern audit**
   - Apply the [UI decision guide](UI-DECISIONS.md) to every changed control and piece of information. Explain the task, what the existing design already provides, and what adding, collapsing or removing the element costs. Include the alternative route and failure recovery in the audit.
   - Audit every HTML entry point (`web/static/*.html`, `web/static/partials/*.html`) and first-party JS DOM builder for the affected pattern (buttons, switches, dialogs, setting rows, cards, reading typography, or navigation anchors).
   - Treat recurring visual or structural drift as a shared contract issue in `tokens.css` and `components.css`, not a page-local CSS override.
2. **Interactive high-fidelity visual mockup review**
   - Produce an interactive HTML/CSS mockup (or prototype sheet) showing the target information architecture, spacing rhythm, light and dark themes, and both `900×620` (compact desktop) and `1380×900` (standard desktop) layouts.
   - Demonstrate the primary task and the consequence of hiding or removing controls, including how people return, find active constraints, cancel and recover. Use the existing preview and review record.
   - Obtain explicit maintainer sign-off on the visual design before modifying production templates, stylesheets, or scripts.
3. **Living UI Kit assembly**
   - Build and update screens exclusively from the approved component archetypes in `web/static/tokens.css` and `web/static/components.css`.
   - Inspect new or modified primitives side by side across themes, color accents, text sizes, and locales in the dev/test Living UI Kit (`/dev/ui-kit` with `SCI_STATION_DEV_UI_KIT=1`).
4. **HTML/DOM contract ratchet and native visual verification**
   - Run `python3 Tools/scripts/check-frontend-metrics.py` (verifying CSS tokens, HTML component contracts, entry-point asset budgets, and `html_sinks <= 3`) and `node --test tests/unit/*.test.cjs`.
   - Exercise the real native WKWebView or WebView2. On macOS, use `tests/smoke/macos/workstation-modern-navigation-smoke.cjs` for the modern workspace and `tests/smoke/macos/workstation-workbench-smoke.cjs` for classic compatibility. Check horizontal overflow, clipped controls and WCAG AA contrast in both window sizes across all 16 combinations (2 locales × 2 themes × 4 color accents). Use `tests/smoke/macos/workbench-visual-baselines-smoke.cjs` for supplementary Chromium captures. Keep native and browser evidence separate.

## Visual design grammar: "Quiet Chrome, Rich Content"

Sci-Station is a research workstation where papers, equations, citations, code diffs, and scientific discussions carry the primary visual weight.

- **Quiet chrome:** Use neutral canvas (`--bg-canvas`) and surface (`--bg-surface` / `--bg-subtle`) separation with subtle hairline borders (`--line`). Avoid nested "box-inside-box" card borders and competing decorative backgrounds.
- **Restrained accent:** Reserve `--accent` for primary actions (`.button.primary`), active navigation/selection states, focus rings (`--focus-ring`), and interactive `.action-link` affordances.
- **Semantic status:** Pair color with explicit text, icons, or diff gutters (`+` / `−`). Never convey state by color alone.
- **Unified interaction physics:** All interactive controls share one focus ring (`2px solid var(--focus-ring)` with `2px` offset), one disabled state (`opacity: 0.48; cursor: not-allowed`), and honor `prefers-reduced-motion: reduce`.
- **Contrast guarantee:** Every surface and control must meet WCAG AA contrast in both light and dark modes (`[data-theme="dark"]`) across all four color themes (`iris`, `teal`, `amber`, `blue`) and both supported locales (`zh-CN`, `en`).

## Desktop information-architecture (IA) rules

### Main workspace sidebar and AI concepts

- **AI** is a single primary destination. Its header has labeled, icon-backed links for **Chat** (`/lab`) and **Roundtable** (`/studio`). Both work globally or within a project. Switching modes restores the destination’s conversation or empty state in the same scope. **Ask** provides assistance with the current paper, note, task or meeting inside `#context-rail`.
- **Conversations** occupies the secondary sidebar between navigation and the transcript. In the modern AI workspace, open history on entry with the primary rail reduced to icons. Use the history button to hide or restore it. At widths up to 780 px it uses the drawer slot. Search past conversations with the workspace search command. Retain the conversation's original project when opening a result.
- **Projects** opens the project index directly below Home. **My Projects** groups the project tree and can be collapsed independently. Collapsing the tree preserves the selected project.
- **Desktop navigation** in the modern shell uses a 58 px icon rail and a default expanded width of 236 px. Keep project navigation centered as its content changes. A library command belongs with the list. The classic shell retains its 232 px sidebar, 52 px icon rail and optional hover preview.
- **Reading** starts with navigation reduced to icons and the inspector closed. Preserve paper tabs on trips to the library. The close action applies to a tab, and the library owns removal. The reader toolbar keeps fit width in the zoom menu. A single click selects a mark in place. A double-click reveals it in the inspector.
- **Ask** expands into Chat. Main Chat and Roundtable occupy the full AI workspace. Prompt Management opens from **AI, CLI & Prompts** and has its own explicit Ask entry for drafting templates.
- **Bar and sidebar discipline:** Render at most **two horizontal bars** above main content (`.workspace-bar` plus at most one page toolbar). Keep at most **one sidebar open** by default. Choose the one that supports the current task. Leave the other panes recoverable from a single control each.

### Desktop Settings ordering

Settings categories follow conventional desktop grouping, opening item #1 by default when no explicit `?section=` query parameter is provided:

1. **General & Appearance** (interface language, light/dark mode, color theme, reading text size)
2. **Models & Providers** (model sources, provider profiles, API keys)
3. **AI, CLI & Prompts** (execution/approval rules, detected local CLIs, entry to workspace prompt management)
4. **Workspace & Storage** (data folder location, workspace/project module toggles, platform-aware integrations such as MinerU and macOS Calendar/Reminders)
5. **Extensions** (plugin catalogs and installed extensions)
6. **About** (application version, build number, platform/runtime summary, open-source notices, diagnostics/feedback links)

## Form persistence: instant-apply vs explicit-save

Never mix instant-apply controls and submit-button controls inside the same form card.

- **Instant-apply (`input[type="checkbox"][role="switch"]`, theme/locale/text-size selectors):** Low-risk preference changes apply immediately on change and announce completion in an adjacent `role="status"` live region.
- **Explicit-save or confirmation dialog:** Multi-field edits, write-only credentials stored in OS Keychain / Windows Credential Manager (`internal/credentials`), prompt template changes, workspace/project folder moves, and destructive resets require an explicit Save/Apply action (or `<dialog>` confirmation) backed by revision or operation IDs.

## Card and action density limits

- **Primary action ceiling:** Place at most **one** `.button.primary` per page and at most **one** `.button.primary` inside any `<dialog>`.
- **Card action ceiling:** Keep at most **2–3** directly visible action buttons per card. Fold lower-frequency or destructive actions into a `.menu` overflow or a `<details class="disclosure">` (*Advanced* / *高级选项*).
- **Empty states:** Render empty workspace/project modules as compact `.empty-row` strips (`<= 56px` tall). Reserve `.card--empty` strictly for first-run onboarding, with at most one full empty card per screen.

## Typography, spacing, radius, layering, and responsive scales

All measurements come from [web/static/tokens.css](../web/static/tokens.css) and [web/static/components.css](../web/static/components.css):

| Scale | Approved tokens | Rules |
| --- | --- | --- |
| Font sizes | `--text-xs` (`11px`), `--text-sm` (`13px`), `--text-md` (`14px`), `--text-lg` (`16px`), `--text-xl` (`20px`), `--text-2xl` (`24px`), plus `inherit` | Each scales with `--workspace-text-increase` (`0px`, `2px`, `4px`); reading prose targets `68–76ch` line length |
| Spacing | `--space-1` (`4px`), `--space-2` (`8px`), `--space-3` (`12px`), `--space-4` (`16px`), `--space-5` (`20px`), `--space-6` (`24px`), `--space-8` (`32px`) | 4px grid rhythm; never invent ad-hoc spacing tokens |
| Border radii | `--radius-sm` (`6px`), `--radius-md` (`10px`), `--radius-lg` (`14px`), `--radius-pill` (`999px`) | `sm` for buttons/inputs, `md` for cards/menus/disclosures, `lg` for dialogs, `pill` for switches/badges |
| Z-index layers | `--z-behind` (`-1`), `--z-sticky` (`10`), `--z-drawer` (`20`), `--z-modal` (`30`), `--z-toast` (`40`) | Zero raw numeric `z-index` values outside `tokens.css` |
| Responsive layout | `@container` on `.workspace-region`, `#context-rail`, `dialog`, and panels; 3 shell `@media` widths (`680px`, `999px`, `1000px`) | Do not add new viewport `@media` width breakpoints |

## Canonical HTML component contracts and ratchet

First-party HTML templates under `web/static/`, including partials, are checked by `Tools/scripts/check-frontend-metrics.py` against [Tools/frontend-metrics.json](../Tools/frontend-metrics.json). The ratchet is a static source check, not a rendered DOM or accessibility audit: controls generated by JavaScript, conditional visibility, and keyboard behavior still need browser or native verification. All six HTML component drift limits are zero.

- **Buttons (`unclassed_buttons`, `buttons_without_component`):** Text buttons use `.button` with one of `.primary`, `.secondary`, `.ghost` or `.danger`; add `.small` for compact actions. Other controls use `.btn-icon`, `.icon-button`, `.workspace-icon`, `.action-link`, `.menu-item`, or an explicit tab, switch, option or menuitem role. Page-local classes may supplement, but not replace, those contracts. Icon-only buttons require a localized accessible name, verified separately.
- **Button base class (`button_variants_without_base`):** Every `<button>` using a variant class (`primary`, `secondary`, `ghost`, or `danger`) MUST also include `.button`.
- **Boolean preference switches (`raw_preference_checkboxes`):** Boolean preference toggles MUST use `<input type="checkbox" role="switch">`. Multi-row batch-selection checkboxes (such as library table rows) retain standard checkboxes and opt out explicitly with `data-checkbox-role="selection"`.
- **Dialogs (`nonstandard_dialog_footers`, `dialogs_with_multiple_primary_buttons`):** Use a named `<dialog>` with a `.dialog-head` header, scrollable `.dialog-body` and `<footer class="dialog-footer">`. A form or `.dialog-shell` can group these sections. Put tertiary actions at the leading edge and Cancel beside the single trailing confirmation. Use `.button.danger` for a destructive confirmation. The static check counts all `.button.primary` buttons in the dialog regardless of visibility; verify any existing conditional states in the rendered dialog.
- **Safe DOM rendering (`html_sinks`):** Render untrusted workspace data exclusively via pure DOM APIs (`createElement`, `textContent`, `replaceChildren`) or DOMPurify fragments. Keep `html_sinks` limited to reviewed static SVG illustrations with adjacent `/* html-sink: ... */` comments.

## Living UI Kit preview surface

Sci-Station includes a dev/test-only Living UI Kit gallery (`web/static/ui-kit.html`) that renders every canonical primitive from `tokens.css` and `components.css` with static sample states (no workspace mutations and no network requests):

```sh
make headless
SCI_STATION_DEV_UI_KIT=1 build/bin/sci-station-server serve -port 18765 -data-dir /tmp/ui-kit-workspace
```

Open `http://127.0.0.1:18765/dev/ui-kit` to inspect buttons, switches, setting rows, cards, empty rows, badges, disclosures, menus, diff views, and standard `<dialog>` modals across light/dark modes, all four color themes, reading text sizes, and `zh-CN` / `en` locales. When `SCI_STATION_DEV_UI_KIT` is unset or not `1`, `/dev/ui-kit` returns `404` and does not appear in normal workspace navigation.
