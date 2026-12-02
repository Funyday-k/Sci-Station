# Issue #72: Settings and workspace sidebar design review

[Issue #72](https://github.com/Funyday-k/Sci-Station/issues/72) ·
[Download the interactive HTML prototype](72-settings-sidebar-preview.html).
Open the downloaded file in a browser. The prototype uses sample data, works
offline, and does not read or persist app settings. The top-right controls
switch between the two surfaces, locales and themes. Resize the window to
900 × 620 or 1380 × 900. Preview platform is under Workspace & Storage.
To inspect both conversation modes, switch to the workspace, open **AI**, then
use the Chat / Roundtable switch in its header. The preview starts in Chat.
Open **Conversations** with the history icon beside the selected AI entry.
The secondary pane opens on the left. Use **+** to start a conversation,
select a title to return to it, or close the pane with **×** or Escape.

## What changes

| Surface | Current behavior | Proposed behavior |
| --- | --- | --- |
| Settings landing | Highlights Model sources, the third item | Opens General & Appearance unless a link names another section |
| Preferences | Language applies immediately; theme and size use a separate form save | Apply all four appearance preferences immediately, with success or rollback feedback |
| Providers | Direct-model form mixes setup, editing and multiple actions | Show a provider list first; Edit reveals credentials and advanced options, with a single explicit Save |
| Workspace sidebar | Projects appears both as a top-level destination and a tree; the page slot can move the tree | Put All projects only under My Projects, retain its index view, and keep the tree above any route-specific content |
| AI navigation | One global entry exists, but Chat and Roundtable present different layouts | Keep one AI entry and use a consistent header switch to change modes. Neither requires selecting a project |
| Platform details | Calendar is a top-level Settings category even off macOS | Nest under Integrations; Windows shows an explanatory unavailable row with no active control |

## One AI workspace, two modes

- Conversation management starts collapsed. On desktop it opens between the
  project sidebar and the transcript. At widths up to 780 px it temporarily
  occupies the primary sidebar column. Closing it restores focus to its toggle.
- The pane lists the current mode’s conversations and provides a new conversation
  button. Switching sessions preserves each draft. Switching modes updates the
  list while keeping the pane in its current open or closed state.
- Both modes share the header switch, title and scope, transcript width, message
  and source styles, and composer. Use icons for familiar actions such as new,
  close and send, with translated tooltips and accessible names. Destinations
  and mode switches pair an icon with their visible label.
- Chat shows the assistant setting. Roundtable adds seat and round controls in
  a collapsible section and indicates speaker and round on the messages. Keep
  these additions out of the shared composer and navigation.
- A mode switch restores the destination mode's last session or empty state
  within the same scope. It does not migrate messages, mix histories, or start
  a run. Keep separate drafts per mode; respect existing unsaved-work prompts
  where a draft cannot safely be retained. Both production routes stay valid.
  Keep Roundtable's full setup reachable without adding a separate main entry.
  Align the shared UI design contract with this navigation decision when
  implementing the workspace PR.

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
  deep links first, then the workspace navigation and shared AI presentation, with project-tree
  and native menu parity. Verify both in the existing native smoke suites before closing #72.

## Review decision

The maintainer approved the interactive prototype at commit `949709a` in
[PR #85](https://github.com/Funyday-k/Sci-Station/pull/85). The approved design
covers the six Settings categories, instant-apply appearance preferences, the
project tree, and one AI entry shared by Chat and Roundtable. Conversation
management opens in a left secondary pane that starts collapsed. Familiar
actions use icons with localized accessible names.

Issue #72 tracks implementation and native acceptance in the two follow-up PRs.
