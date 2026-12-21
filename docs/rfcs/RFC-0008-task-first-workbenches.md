# RFC-0008 — Research workbench

- Status: Proposed
- Requirement: [PLAT-001](../BACKLOG.md#plat-001--research-workbench)
- Maintainer review: Agreed in principle with the three guardrails in [ADR-0011](../architecture/ADR-0011-research-module-and-plugin-boundaries.md).
- Decision PR: Pending merge. The decisions take effect on merge. Record the actual PR link here and in ADR-0011 at that time. No production or UI change is authorized by this review.

## Decisions requested first

1. Keep the built-in research modules as typed Go services with their existing first-party views. Admit third-party business logic only as isolated WebAssembly guests. Both register capabilities, commands and placements through the same contract.
2. Render new plugin UI slots in the modern React shell only. Keep existing Classic behavior, including its current plugin support, during the transition.

The agreement covers these two boundaries only. The SDK, collaboration, UI approval and any retirement of Classic remain separate decisions. The historical filename is retained for existing links.

## Problem and acceptance criteria

The current audience consists of researchers, working individually or with a research group. A student doing research may read papers, annotate them, review project tasks and take part in group work on the same day. A single task cannot stand in for that person's work.

The 0.2.0 research workbench is the starting configuration. Preserve its functionality, materials, information hierarchy, visual style, interaction patterns and default arrangement. A researcher can use the existing setup without choosing a profession, choosing one activity to the exclusion of others, or configuring plugins. Additional functions and changes to interface style require prior discussion with the maintainer. The earlier offline task chooser is historical material only. It has no design approval.

The [SDK and distribution requirements](RFC-0009-plugin-sdk-and-distribution.md) and [member-hosted collaboration requirements](RFC-0010-member-hosted-collaboration.md) have independent reviews. This document records the existing scope and continuity checks. It grants no authority to change production UI, data or permissions.

## Proposed design and boundaries

Work from the researcher and their current context down to the implementation.

| Level | Constraint |
| --- | --- |
| Researcher | One usable research configuration. A person's activity can change without changing the configuration. |
| Context | Keep the workspace, project, selected paper, current task or conversation and the intended audience unambiguous. A preset grants no access. |
| Interaction | Use the existing action where the researcher already performs it. Keep labels and behavior consistent across views, search, menus and keyboard paths. |
| Configuration | Keep the existing frame. The discussed customization scope covers enabled functions, content, order, size, visibility and shortcuts. Complex workflows belong to the plugin author. |
| Implementation | Break business capabilities into replaceable units behind existing actions. A service registration alone adds no destination. Keep lifecycle, isolation, authorization, native integration and recovery in the host. |

### Cross-surface review

The reference is Sci-Station 0.2.0 build 5 at `60536eb1`. The [UI decision guide](../UI-DECISIONS.md) applies to all existing entry points. This is a source-based comparison, with no new screen specification.

| Researcher's activity | Existing surface and authority | Continuity check |
| --- | --- | --- |
| Start or resume | [Workspace selection](../../internal/desktop/workspace_roots.go), [creation](../../internal/desktop/workspace_creation.go), [home](../../frontend/src/components/research/HomeDashboard.tsx) | Preserve an existing choice. A missing or unreadable root stays recoverable. Do not silently substitute a new directory. |
| Move between a project and its material | [Modern shell](../../frontend/src/components/layout/AppShell.tsx), [classic navigation](../../web/static/modules/shell/workspace-nav.js), [router](../../frontend/src/bridge/router.ts), [desktop menu](../../internal/desktop/desktop_menu.go) | Keep the current project, project tree, selection and filters consistent. A collapsed view retains its existing route back. |
| Read and annotate | [Library](../../frontend/src/pages/research/ResearchPage.tsx), [reader](../../frontend/src/pages/reader/ReaderPage.tsx), [paper tabs](../../frontend/src/components/research/PaperTabs.tsx) | Switch between papers, the library and a task. Check the same document, page, annotation, unsaved state and return point. Closing a tab keeps its data. |
| Check progress or consult AI | [Schedule](../../frontend/src/components/research/schedule.ts), [Chat](../../frontend/src/pages/lab/LabPage.tsx), [Roundtable](../../frontend/src/pages/studio/StudioPage.tsx) | Preserve the identity of each project task, the current conversation and its drafts. Switching context cannot expose another project's material. |
| Adjust settings | [Research modules](../../internal/research/modules.go), [extensions](../../frontend/src/components/settings/ExtensionsPanel.tsx), [evidence access](../../internal/research/knowledge_access.go) | Distinguish hiding a view, deactivating a capability, revoking a grant and deleting data. A layout change cannot alter file access. |
| Pause, return or leave | [Workspace recovery](../workspaces.md) and [agreed team behavior](RFC-0010-member-hosted-collaboration.md) | Preserve existing data and pending work. Keep personal material separate from explicitly shared content. |

### Runtime boundary

Use the [DSH service model](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md) and [Cordis lifecycle](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cordis-tutorial/02-lifecycle-and-effects.md) as references for typed capabilities and reversible registrations. A plugin is a unit of registration and lifecycle. Execution privilege depends on how code enters the application. Only code compiled into the reviewed desktop build can use a typed native adapter. An installable package always uses the guest path, including packages from the official catalog. A signature, a publisher name or a manifest flag cannot opt into native execution.

| Component | Responsibility | Boundary |
| --- | --- | --- |
| Go/Wails host | Workspace identity, dependency resolution, registration lifetimes, dispatch, authorization and native services | Own the live scope, never trust scope supplied by a guest or a UI event. |
| Built-in research adapter | Register existing typed Go operations and first-party React components | Keep domain validation, revision checks and persistence in the owning service. No WASM port of existing research code. |
| Roundtable v1 | Keep [current guidance and action semantics](../plugins.md) | No implied v2 or model grant. Retain enablement, isolation and current render paths. |
| Third-party v2 | A broker translates versioned data to scoped service requests and proposed results | No Go object references, guest JavaScript, direct DOM, filesystem, sockets, credentials or Wails bridge. See [RFC-0009](RFC-0009-plugin-sdk-and-distribution.md). |
| React shell | Render approved placements from the current registration snapshot | The host resolves contributions. The renderer cannot authorize calls or supply an alternative implementation. |

The [0.2.0 registry](../../internal/research/modules.go) has 15 declarations. Preserve the ten non-placeholder IDs (`projects`, `paper-library`, `wiki`, `materials`, `tasks`, `calendar`, `pdf-reader`, `ai-lab`, `citation-graph` and `recommendation`) with their existing defaults and dependencies. Keep the five placeholders (`code`, `datasets`, `experiments`, `writing` and `theory-notes`) as placeholders. A declaration is neither a new feature nor an instruction to activate it.

### Common registration contract

- **Capability.** A stable owner ID and local ID identify a service. Declare its API version, hard requirements and optional dependencies. Resolve compatible providers before activation. An unavailable hard dependency blocks the affected chain. An optional loss removes only its contribution. Compute both effects from the active project snapshot. Never overwrite requested preferences on dependency loss.
- **Command.** One owner-qualified ID identifies a target kind, applicability check, permission check, invocation and result. Bind the live workspace, project, resource ID, revision and mount generation. Search, keyboard, menu and toolbar dispatch the same operation. For a single provider honor the explicit binding. For aggregate formats keep independent choices keyed by owner and format.
- **Slot.** Declare a host location, accepted contribution type, order, localized label and icon. Apply allowed user ordering and break ties by stable ID. Services have no implicit UI. A missing compatible renderer makes the placement unavailable without altering grants or saved configuration.
- **Lifecycle.** Stage registrations as a unit. Reject duplicate IDs, incompatible requirements and cycles before publication. Quarantine malformed declarations and blocked hard dependents without affecting unrelated owners. On unload, stop dispatch, cancel and drain calls, dispose registrations in reverse dependency order and invalidate the generation. A late result from an older mount cannot affect its replacement.

### Shell compatibility

The [desktop router](../../internal/desktop/workspace_shell.go) serves the modern bundle by default on registered surfaces. `?ui=classic`, `SCI_STATION_MODERN_UI=0` and absence of the bundle can lead to the static shell. Both paths must continue to check workspace, module and resource access.

| Situation | Modern React | Classic |
| --- | --- | --- |
| Existing work | Preserve native routing, tabs, settings and project scope. | Preserve supported routes and existing behaviors, including v1 Roundtable actions. |
| New v2 UI contribution | Render the declared slot with platform components. | No second v2 renderer, injected markup, shortcut or hidden invocation of a UI-only command. |
| Renderer unavailable or user switches shells | Preserve data and recheck existing grants. Reject stale actions. | Keep the previous surface usable. Never silently substitute a different provider, rewrite defaults or reroute a draft. |

The two shells have different coverage today. The [modern reader](../../frontend/src/pages/reader/ReaderPage.tsx) still links to Classic for PDF conversion. The [modern project notes view](../../frontend/src/pages/research/ResearchPage.tsx) displays the selected body, while [Classic Wiki](../../web/static/modules/research/wiki-forms.js) includes editing and conflict recovery. Retiring either route requires its own evidence of equivalent completion and recovery. There is no retirement date in this proposal.

## Alternatives and tradeoffs

Moving all first-party code to WASM would require recreating existing native and storage interfaces before validating research continuity. The recommended split retains a trusted first-party codebase subject to application review and a smaller external interface. Maintaining two v2 renderers would duplicate validation, focus, IME and accessibility work. The cost of the React-only choice is that a Classic session cannot use new v2 UI contributions.

## Compatibility, migration and recovery

Keep `modules.json` v1 and project exceptions authoritative. Compare the scoped projection against the existing resolver in read-only tests before changing dispatch. Compare effective states, dependency diagnostics and pins. On mismatch retain the existing resolver. Move a command only after proving the same scope and result across its current entry points.

Keep existing module IDs, requested states, pins, project exceptions, compatible unknown fields, record versions and permission checks. Verify any future migration against a separate copy. Retain the matching previous application and data for rollback. Never rebind external files through a preset. Follow [versioning](../VERSIONING.md) and [workspace recovery](../workspaces.md).

## Validation and rollout

Compare the same research workflow with unmodified 0.2.0. Run modern, forced Classic and missing-bundle cases. Require existing v1 behavior, zero v2 UI dispatches from Classic and exactly one applicable registration after unloading and reloading an owner. Verify that disabling Wiki affects required dependents and optional retrieval sources differently. Reject a damaged saved configuration without rewriting it. Check an existing workspace, two open papers, a private annotation, a task, project-specific AI context, interruption and return. Preserve existing native and accessibility checks. Report source review, fixture results, native behavior and release readiness separately. Earlier prototypes do not establish acceptance of the revised scope.

## Open questions

Formal acceptance of the runtime and renderer boundaries awaits the decision PR merge. The SDK contract and team protocol each require a later decision. An accepted RFC and ADR must precede a new domain, persisted format, permission boundary or runtime. Maintain the [design review gate](../UI-DESIGN-SYSTEM.md) for any later UI work.
