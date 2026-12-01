# Issue #72: Settings and workspace sidebar design review

[Issue #72](https://github.com/Funyday-k/Sci-Station/issues/72) ·
[Download the interactive HTML prototype](72-settings-sidebar-preview.html).
Open the downloaded file in a browser. The prototype uses sample data, works
offline, and does not read or persist app settings. The top-right controls
switch between the two surfaces, locales and themes. Resize the window to
900 × 620 or 1380 × 900. Preview platform is under Workspace & Storage.

## What changes

| Surface | Current behavior | Proposed behavior |
| --- | --- | --- |
| Settings landing | Highlights Model sources, the third item | Opens General & Appearance unless a link names another section |
| Preferences | Language applies immediately; theme and size use a separate form save | Apply all four appearance preferences immediately, with success or rollback feedback |
| Providers | Direct-model form mixes setup, editing and multiple actions | Show a provider list first; Edit reveals credentials and advanced options, with a single explicit Save |
| Workspace sidebar | Projects appears both as a top-level destination and a tree; the page slot can move the tree | Put All projects only under My Projects, retain its index view, and keep the tree above any route-specific content |
| AI navigation | A global AI entry leads to further mode selection | Make Chat and Roundtable separate, directly reachable destinations; neither requires selecting a project |
| Platform details | Calendar is a top-level Settings category even off macOS | Nest under Integrations; Windows shows an explanatory unavailable row with no active control |

## Compatibility contract for the implementation PR

- Keep the existing `/settings?section=...` targets. Route appearance to
  General & Appearance; models to Models & Providers; tools, collaboration and
  prompts to their rows under AI, CLI & Prompts; storage, modules and calendar
  to their rows under Workspace & Storage; plugins to Extensions. Explicit
  section takes precedence over the legacy `/studio?view=plugins` shortcut.
  Preserve the original return location, including project context, through
  Cmd+, and restore existing browser navigation state.
- Keep the previous All Projects view as a row under My Projects. Preserve
  active-project selection independently of expansion state; keep narrow and
  wide layouts, stored `shellLayout` and native Workspace menu shortcuts intact.
- Keep the current workspace/module eligibility checks. Global Chat/Roundtable
  remain projectless; deliberate project-scoped entries retain their project.
  Preserve previously saved lab/studio sessions and their URL semantics.
- No settings or provider schema changes. Apply appearance fields through their
  existing APIs: protect against stale responses replacing newer selections and
  visibly restore the last saved value on error. Require explicit save or
  confirmation for secrets, prompts, workspace-folder changes and destructive
  actions. No provider protocol or credential handling change.
- Implement in two follow-up PRs after design sign-off: Settings grouping and
  deep links first, then workspace destinations, project tree and native menu
  parity. Verify both in the existing native smoke suites before closing #72.

## Review decision

Approve the category order and the location of All projects, Chat and Roundtable
before production changes. The main branch does not need to pick up this draft
to review it. This proposal does not close the issue.
