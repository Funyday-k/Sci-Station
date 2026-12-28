# Architecture decision records

ADRs record decisions and their consequences. Use an [RFC](../rfcs/README.md) to propose a significant change before implementation. After review, add a numbered ADR, link its requirement and implementation PR, and update this index. Never invent an approval, Issue number or historical rationale that cannot be established from the code or discussion.

ADR-0002, ADR-0003 and the [behavioral coverage report](../migration/behavioral-coverage.md) are historical records of the Swift-to-Go migration.

| ADR | Status | Decision |
| --- | --- | --- |
| [ADR-0001](ADR-0001-repository-governance.md) | Accepted for this change | PR-based delivery and required CI |
| [ADR-0002](ADR-0002-application-state-and-testing.md) | Historical | Predecessor state and test migration, superseded by ADR-0004 |
| [ADR-0003](ADR-0003-paper-project-membership.md) | Historical | Predecessor paper associations and conditional compensation, superseded by ADR-0004 |
| [ADR-0004](ADR-0004-roundtable-workstation.md) | Accepted | One Go/Wails host for Sci-Station and Roundtable |
| [ADR-0005](ADR-0005-project-records-and-conversion-recovery.md) | Accepted | Research project authority, record versions and local conversion receipts |
| [ADR-0006](ADR-0006-frontend-build-layer.md) | Accepted | Zero-build native ES modules with opt-in JSDoc type checking |
| [ADR-0007](ADR-0007-windows-desktop-release.md) | Accepted | Native desktop adapters and one release for macOS and Windows |
| [ADR-0008](ADR-0008-embedded-magpie-core.md) | Accepted | In-process provider routing, OS-bound credentials and per-session usage |
| [ADR-0009](ADR-0009-knowledge-architecture-v1.md) | Accepted | Source-backed claim and relation records, immutable review history and rebuildable graph projection |
| [ADR-0010](ADR-0010-modern-frontend-framework.md) | Proposed | Adopt pnpm, Vite, React 19, TypeScript, Tailwind CSS v4, and shadcn/ui for the desktop frontend |
| [ADR-0011](ADR-0011-research-module-and-plugin-boundaries.md) | Accepted | Research module and plugin boundaries · [RFC-0008](../rfcs/RFC-0008-task-first-workbenches.md) · [PR #130](https://github.com/Funyday-k/Sci-Station/pull/130) |
| [ADR-0012](ADR-0012-plugin-sdk-and-distribution.md) | Accepted | Plugin SDK v2.0 and distribution · [RFC-0009](../rfcs/RFC-0009-plugin-sdk-and-distribution.md) · [PR #130](https://github.com/Funyday-k/Sci-Station/pull/130) |
| [ADR-0013](ADR-0013-member-hosted-collaboration.md) | Accepted | Member-hosted research collaboration · [RFC-0010](../rfcs/RFC-0010-member-hosted-collaboration.md) · [PR #130](https://github.com/Funyday-k/Sci-Station/pull/130) |

Use the following structure: **Status; Context; Decision; Alternatives; Consequences; Validation; References**. Accepted records remain as history; supersede them with a new linked ADR instead of rewriting the original decision. Rejected and superseded records remain indexed. Reference implementation paths and test names so the decision can be audited.
