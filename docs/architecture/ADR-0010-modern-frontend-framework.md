# ADR-0010: Adopt pnpm, Vite, React 19, TypeScript, Tailwind CSS v4, and shadcn/ui for the desktop frontend

## Status

Proposed — tracks [RFC-0007](../rfcs/RFC-0007-modern-frontend-framework-and-warm-editorial-ui.md) for [UI-001](../BACKLOG.md#ui-001--warm-editorial-design-system-and-modern-frontend-framework). Intended to supersede [ADR-0006](ADR-0006-frontend-build-layer.md) once the RFC PR and WKWebView startup comparison are accepted.

## Context

Under [ADR-0006](ADR-0006-frontend-build-layer.md), Sci-Station retained zero-build native ES modules under `web/static/`. First-party frontend code has since grown to 12 HTML entry points and 144 JS modules (`web/static/modules/studio` reaching 44 modules), triggering the revisit conditions in [RFC-0004](../rfcs/RFC-0004-frontend-build-layer.md). Simultaneously, delivering five harmonized Warm Editorial themes and desktop-grade AI workstation ergonomics across macOS WKWebView and Windows WebView2 requires composable accessible UI primitives beyond manual DOM assembly.

## Decision

Adopt an isolated `frontend/` workspace managed by pinned `pnpm`, using **Vite**, **React 19**, **TypeScript (strict)**, **Tailwind CSS v4**, and **shadcn/ui** primitives, paired with the five-suite Warm Editorial design token contract (`terracotta` default + `iris`, `teal`, `amber`, `blue`, sans UI chrome + default serif reading prose with instant toggle).

- Build deterministic production assets into gitignored `web/app/` via `make frontend` prior to embedding in Go binaries (`make app`, `make headless`, and release packaging).
- Embed `web/app/*` alongside legacy `web/static/*` in [web/assets.go](../../web/assets.go) during incremental Strangler Fig migration (`Settings` → `AI Lab` → `Paper Reader` & `Research` → `Roundtable` → remaining surfaces).
- Keep all domain authority, file grants, credential storage, and request-header enforcement in the Go/Wails host.

## Alternatives

1. **Retain zero-build ESM and restyle CSS only:** Insufficient for deeply nested reactive surfaces and accessible desktop primitives (`⌘K`, popovers, custom selects, streaming AI cards).
2. **Web Components with zero-build ESM:** Narrower AI UI ecosystem and Shadow DOM friction against shared design tokens.

## Consequences

- Full desktop builds and frontend development require Node.js and `pnpm` to run `make frontend`; bare `go test -tags nogui ./...` remains fast and self-contained via the tracked placeholder under `web/app/`.
- Migrated surfaces gain compile-time TypeScript checks, Vitest accessibility/interaction tests, and shared accessible UI primitives while remaining 100% offline.
- Legacy `web/static/` metrics and tests remain enforced until Phase 5 retirement.

## Validation

- `pnpm --dir frontend run typecheck`, `pnpm --dir frontend run test`, and `pnpm --dir frontend run build`.
- `make check` and `make test-ci` (repository hygiene, docs hygiene, frontend metrics, Go vet, race tests, coverage floor, and Node unit tests).
- Cold/warm WKWebView startup comparison per [RFC-0004](../rfcs/RFC-0004-frontend-build-layer.md#measuring-startup-before-changing-the-build) before Phase 5 cutover.

## References

- [RFC-0007](../rfcs/RFC-0007-modern-frontend-framework-and-warm-editorial-ui.md)
- [UI-001](../BACKLOG.md#ui-001--warm-editorial-design-system-and-modern-frontend-framework)
- [ADR-0006](ADR-0006-frontend-build-layer.md) and [RFC-0004](../rfcs/RFC-0004-frontend-build-layer.md)
- [UI Design System](../UI-DESIGN-SYSTEM.md)
