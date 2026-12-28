# Requests for comments

Use an RFC for a new domain, persistent schema, runtime promotion, permission boundary or other change with significant alternatives. Routine fixes can go directly through an Issue and PR.

1. Copy [TEMPLATE.md](TEMPLATE.md) to the next `RFC-NNNN-short-title.md` and set its status to `Proposed`.
2. Link the requirement, describe the user outcome, alternatives, data/permission effects, migration, validation and rollback.
3. Discuss in the design PR. Record unanswered questions and do not represent proposed behavior as shipped functionality.
4. On acceptance, update status, record the actual decision PR link and create an ADR. Split implementation into Issues with concrete acceptance criteria and release links.

| RFC | Status | Topic |
| --- | --- | --- |
| [RFC-0001](RFC-0001-knowledge-architecture.md) | Accepted | Knowledge Architecture V1 and its [review and recovery contract](RFC-0001-knowledge-v1-review-and-recovery.md) |
| [RFC-0002](RFC-0002-roundtable-workstation.md) | Accepted | One Sci-Station workstation on the Roundtable desktop host |
| [RFC-0003](RFC-0003-project-records-and-conversion-recovery.md) | Accepted | Project and paper record versions and recoverable conversion submissions |
| [RFC-0004](RFC-0004-frontend-build-layer.md) | Accepted | Evaluate a frontend build layer or component framework |
| [RFC-0005](RFC-0005-windows-desktop-release.md) | Accepted | Native Windows desktop Beta and simultaneous macOS and Windows releases |
| [RFC-0006](RFC-0006-embedded-magpie-core.md) | Accepted | Embedded Magpie provider protocols, in-process routing and usage accounting |
| [RFC-0007](RFC-0007-modern-frontend-framework-and-warm-editorial-ui.md) | Proposed | Adopt Vite, React 19, Tailwind CSS v4, and shadcn/ui with Warm Editorial Design System |
| [RFC-0008](RFC-0008-task-first-workbenches.md) | Accepted | Research workbench · [ADR-0011](../architecture/ADR-0011-research-module-and-plugin-boundaries.md) · [PR #130](https://github.com/Funyday-k/Sci-Station/pull/130) |
| [RFC-0009](RFC-0009-plugin-sdk-and-distribution.md) | Accepted | Plugin SDK and distribution · [ADR-0012](../architecture/ADR-0012-plugin-sdk-and-distribution.md) · [PR #130](https://github.com/Funyday-k/Sci-Station/pull/130) |
| [RFC-0010](RFC-0010-member-hosted-collaboration.md) | Accepted | Member-hosted research collaboration · [ADR-0013](../architecture/ADR-0013-member-hosted-collaboration.md) · [PR #130](https://github.com/Funyday-k/Sci-Station/pull/130) |

Status values are `Proposed`, `Accepted`, `Rejected`, and `Superseded`.
