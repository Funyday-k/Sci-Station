# ADR-0011 — Research module and plugin boundaries

## Status

**Accepted** in [PR #130](https://github.com/Funyday-k/Sci-Station/pull/130) on 2026-12-28. This record covers the [two decisions in RFC-0008](../rfcs/RFC-0008-task-first-workbenches.md#decisions-requested-first) for [PLAT-001](../BACKLOG.md#plat-001--research-workbench). No production or UI change is authorized by this review.

## Context

Sci-Station 0.2.0 build 5 (`60536eb1`) runs research services in the Go/Wails host. React provides the default desktop interface. Classic still handles some existing work. Researchers must be able to continue using their projects, papers, notes and conversations throughout the refactor, with the same visual style, navigation and defaults.

The architectural question is how to make business capabilities replaceable while preserving domain ownership and keeping installable code isolated. A second decision determines which shell will render future plugin contributions.

## Decision

### 1. Share the registration contract across two execution paths

| Code origin | Execution and access |
| --- | --- |
| First-party modules compiled into the reviewed desktop application | Keep typed Go services in process and retain first-party React views. The owning service validates operations, checks revisions and persists records. |
| Installable packages from any directory, including the official directory | Run all executable guest logic inside isolated WASM. The host broker mediates typed requests and checks live authority. The guest has no direct Go, DOM, Wails, credential or filesystem access. |

Only the reviewed application build can supply native adapters. A signature, official listing, author identity, configuration flag or manifest declaration cannot promote an installed package to native execution. Preserve the existing Roundtable v1 contract, including its declarative guidance and isolated actions.

**Guardrail 1 — Apply the contract at module boundaries.** The following rules apply to new cross-module interactions and to extension points already migrated to the shared contract. Within that scope, built-in modules must resolve capabilities through the contract and must not hard-code a provider, bypass command dispatch or read another module’s store directly. Existing internal calls within the 0.2.0 `internal/research` package are outside this requirement unless they participate in one of those interactions or migrated extension points. The ten existing non-placeholder modules retain their internal functions, storage layouts and business rules.

| Contract | Responsibility |
| --- | --- |
| Capability | Register an owner-qualified service and its version, required dependencies and optional dependencies. Resolve it in the active scope. |
| Command | Dispatch one operation against the current target across its existing entry points. Check authority and revision at use and before publishing a delayed result. |
| Slot | Attach a declared contribution to a host-owned extension point. A service alone creates no navigation item. |
| Lifecycle | Resolve dependency order, own registrations, cancel and drain work on unload, remove contributions and reject results from a superseded generation. |

**Guardrail 2 — Preserve all 15 declarations.** Map the ten non-placeholder modules with their existing identities, defaults and dependencies. Preserve `code`, `datasets`, `experiments`, `writing` and `theory-notes` exactly as placeholders. Mapping them must neither activate them nor add functionality. Preserve existing `modules.json` v1 choices, project overrides, pins and compatible unknown fields. Resolve effective availability without rewriting saved intent.

### 2. Render new plugin UI only in React

The modern React shell owns all v2 plugin UI slots and renders approved platform components. Any separately approved collaboration UI must also use React. Classic retains its current routes, recovery behavior and Roundtable v1 support. Limit Classic work to compatibility maintenance. Do not add features, a second v2 renderer, or indirect entry points that invoke v2 UI commands from Classic.

**Guardrail 3 — Establish React parity before dependent work.** Apply the prerequisite to the operation a plugin or collaboration feature actually needs. Keep each existing Classic path available while its modern equivalent is missing.

| Existing dependency | Required before a dependent feature proceeds |
| --- | --- |
| The [React notes view](../../frontend/src/pages/research/ResearchPage.tsx) displays the selected body. [Classic Wiki](../../web/static/modules/research/wiki-forms.js) supports editing and conflict recovery. | Verify editing, saving, preserving an unsaved draft and recovering from a stale revision in React before starting implementation of any feature that depends on note editing, including shared editing. |
| The [React reader](../../frontend/src/pages/reader/ReaderPage.tsx) opens Classic for PDF conversion. | Verify equivalent conversion from React with the correct paper and project, including failure recovery and return to the source, before starting implementation of any feature that depends on that conversion. |

These prerequisites do not authorize either migration. A missing prerequisite blocks the dependent feature. It does not justify adding the missing mechanism to Classic or retiring an existing route.

## Alternatives

- **Move every built-in module into WASM.** This would require rebuilding native and storage integrations before establishing continuity for existing research work.
- **Give built-ins a separate registration system.** This would leave cross-module dependencies and command behavior outside the shared lifecycle.
- **Render v2 contributions in both shells.** This would duplicate rendering, input handling, accessibility checks and compatibility testing.

## Consequences

The host must enforce the same registration semantics across both execution paths while retaining different privileges. Existing domain services remain responsible for data integrity. A Classic session cannot use v2 UI contributions. Switching shells or falling back when the modern bundle is absent must preserve saved choices and must never substitute a provider or expand a grant.

This record sets no Classic retirement date. [RFC-0009](../rfcs/RFC-0009-plugin-sdk-and-distribution.md) and [RFC-0010](../rfcs/RFC-0010-member-hosted-collaboration.md) were accepted alongside this decision. Their respective scopes are recorded in [ADR-0012](ADR-0012-plugin-sdk-and-distribution.md) and [ADR-0013](ADR-0013-member-hosted-collaboration.md). The frontend migration proposal retains its own status. Any UI work still requires the [design review process](../UI-DESIGN-SYSTEM.md#mandatory-4-step-design-first-ui-workflow).

## Validation

These are requirements for a later implementation review. The existing tests below establish baseline behavior only.

| Check | Evidence required |
| --- | --- |
| Module continuity | Compare the same workspace and project snapshots before and after mapping. Verify all 15 identities, five placeholder flags, effective states, overrides and pins. Opening the workspace must leave saved settings unchanged. |
| Contract enforcement | Trace one cross-module operation through registration, dispatch and cleanup. Verify one applicable registration after remount, rejection of stale output and no direct dependency on another module's private store. |
| Execution isolation | Exercise installable packages from official, author and team directories. Verify that none can select native execution, even when signed or marked first-party. |
| Shell boundary | Check the React default, `?ui=classic`, `SCI_STATION_MODERN_UI=0` and missing-bundle fallback. Verify the existing v1 and recovery paths and zero Classic v2 UI registrations or dispatches. |
| Dependency readiness | Require evidence for the relevant React operation above on macOS and Windows before the dependent work proceeds. Classic completion alone cannot establish React parity. |

## References

- [ADR-0004 — Go/Wails host](ADR-0004-roundtable-workstation.md) and [ADR-0010 — proposed frontend migration](ADR-0010-modern-frontend-framework.md).
- [Research module registry](../../internal/research/modules.go) and [module tests](../../internal/research/modules_test.go), including `TestModuleDependenciesAndPlaceholders` and `TestModulePinsAndProjectOverridesRoundTrip`.
- [Desktop shell selection](../../internal/desktop/workspace_shell.go), [`TestAllWorkspaceRoutesUseModernShellByDefault`](../../internal/desktop/modern_routes_test.go) and [`TestWorkspaceRouteRecoveryIsScopedAndOrdered`](../../internal/desktop/workspace_shell_test.go).
- [Roundtable v1 contract](../plugins.md), [WASM runtime](../../internal/plugins/runtime.go) and [`TestWebAssemblyValidationRejectsImportsAndInvalidABI`](../../internal/plugins/runtime_test.go).
