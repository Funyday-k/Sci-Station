# RFC-0007: Adopt Vite, React 19, Tailwind CSS v4, and shadcn/ui with Warm Editorial Design System

- Status: Proposed
- Requirement: [UI-001](../BACKLOG.md#ui-001--warm-editorial-design-system-and-modern-frontend-framework) (reopens [RFC-0004](RFC-0004-frontend-build-layer.md) and [ADR-0006](../architecture/ADR-0006-frontend-build-layer.md))
- Decision PR: Pending review on the Phase 1 PR.

## Problem and acceptance criteria

Sci-Station embeds 12 Go-templated HTML entry points and 144 authored ES module files under `web/static/` without a bundler or component framework ([ADR-0006](../architecture/ADR-0006-frontend-build-layer.md)). Product growth has triggered multiple revisit criteria defined in [RFC-0004](RFC-0004-frontend-build-layer.md#revisit-triggers):

1. **Module-count and reactive complexity threshold exceeded:** `web/static/modules/studio` has reached 44 modules (exceeding RFC-0004's ~40-module revisit threshold), while `research` (25), `shared` (25), and `lab` (18) increasingly manage nested reactive state (streaming transcripts, multi-seat deliberation, CLI edit review diffs, Knowledge V1 conflict recovery, and paper passage annotations).
2. **Ecosystem requirement for desktop-grade craft:** Delivering modern AI workstation ergonomics (accessible custom selects/popovers, global `⌘K` command palette, floating composers, collapsible reasoning/tool cards, and offline syntax-highlighted scientific prose) depends on composable accessible primitives that cannot be practically vendored as standalone zero-build scripts under `web/static/research-vendor/`.
3. **Visual fatigue and single-accent theme drift:** The previous cold neutral defaults (`#f7f7f8` / `#ffffff` / `#e2e5ea`) only swapped accent hues without harmonizing surfaces, borders, and inks across color themes.

### Acceptance criteria

- Adopt a pinned, reproducible `pnpm` + **Vite + React 19 + TypeScript (strict) + Tailwind CSS v4 + shadcn/ui** frontend workspace under `frontend/`, emitting deterministic offline bundles into gitignored `web/app/` (with a tracked placeholder file so bare `go test -tags nogui ./...` compiles cleanly without generated bundles in Git).
- Deliver the **Warm Editorial** design system across all surfaces:
  - Five lighter, fully harmonized editorial paper suites coordinating canvas, reading surface, elevated surface, subtle/hover states, inks, translucent hairline borders, and accents in both light and dark modes (10 suites × 2 locales = 20 WCAG AA verified combinations, ≥ `4.61:1`): default **Terracotta / Warm Clay** (`#F7F5F0` / `#FDFCF9` / `#BD532E` light; `#1D1B19` / `#252320` / `#EDA082` dark), **Iris / Mist Iris**, **Teal / Celadon**, **Amber / Parchment**, and **Blue / Nordic Blue**.
  - Dual-voice typography: crisp sans-serif UI chrome paired with default warm editorial serif prose in AI responses, paper reading, and notes, with an instant-apply serif/sans toggle (`studio.reading-font`) persisted alongside existing appearance preferences.
  - Zero external CDN dependencies: offline-compatible local assets and font stacks.
- Preserve Go domain ownership, loopback HTTP security headers (`X-Sci-Station: 1` and four window-scoped session headers), and native menu dispatch (`window.SciStationNav.command`).
- Migrate surfaces incrementally in Strangler Fig order (`Settings` → `AI Lab (/lab)` → `Paper Reader (/reader)` & `Research (/research)` → `Roundtable (/studio)` → remaining surfaces).

## Proposed design and boundaries

### 1. Ownership and security boundaries

- Go services (`internal/research/`, `internal/meeting/`, `internal/gateway/`, `internal/cliedit/`, `internal/credentials/`, `internal/knowledge/`) remain authoritative for workspace identity, directory grants, persisted records, and credentials.
- `frontend/src/bridge/api-client.ts` centralizes loopback HTTP requests, enforcing `X-Sci-Station: 1` and window-scoped session proof headers.
- Untrusted workspace text never uses raw HTML injection. Static checks prohibit unreviewed `dangerouslySetInnerHTML`.

### 2. Dual-engine asset embedding and Strangler Fig routing

- `frontend/` builds deterministic assets and `web/app/manifest.json` via `make frontend`.
- `web/assets.go` embeds both `static/*` (legacy surfaces during migration) and `app/*` (modern React surfaces, with a tracked `web/app/README.md` keeping `//go:embed` valid on clean checkouts without violating `Tools/scripts/check-repository-hygiene.sh`).
- `internal/desktop/workspace_shell.go` serves modern surfaces (starting with `/dev/ui-kit` when `SCI_STATION_DEV_UI_KIT=1`, then incrementally `/settings`, `/lab`, `/reader`, `/research`, `/studio`) from the Vite manifest while falling back cleanly to legacy templates when unbuilt or toggled off.
- `web/static/tokens.css` and `frontend/src/styles/tokens.css` share the same semantic CSS custom properties mapped into Tailwind CSS v4 `@theme`, keeping legacy and migrated surfaces visually cohesive throughout the rollout.

## Alternatives and tradeoffs

| Option | Pros | Cons | Verdict |
| --- | --- | --- | --- |
| **A. Zero-build ESM + CSS restyle only** | No build-step change. | Leaves manual DOM assembly across 144+ modules intact; lacks accessible composable desktop primitives (`⌘K`, popovers, comboboxes) and AI UI ecosystem. | Rejected for long-term architecture. |
| **B. Web Components + ESM** | No framework runtime. | Smaller AI component ecosystem; Shadow DOM styling friction against shared design tokens and Tailwind. | Rejected. |
| **C. pnpm + Vite + React 19 + TS + Tailwind v4 + shadcn/ui** | In-repo accessible primitives, CSS-first Tailwind v4 token parity, strict TS + Vitest coverage, direct reuse of AI workstation patterns, incremental Strangler Fig rollout. | Adds `make frontend` build step before embedding binaries; requires WKWebView startup comparison and dual-engine maintenance until Phase 5. | **Selected.** |

## Compatibility, migration and recovery

- Persisted workspace files, Knowledge V1 records, Keychain credentials, and HTTP API contracts remain 100% compatible.
- Saved `studio.color-theme` values (`iris`, `teal`, `amber`, `blue`) remain valid; unset defaults resolve to `terracotta`. New `studio.reading-font` (`serif` | `sans`) defaults to `serif` and safely degrades on older builds.
- Any migrated route can be rolled back to its Go template in `internal/desktop/workspace_shell.go` without data migration.

## Validation and rollout

1. **Phase 1 (this cycle):** Shared five-suite Warm Editorial tokens in `web/static/tokens.css`, `theme-bootstrap.js`, and `appearance.js`; `frontend/` scaffold with Vite + React 19 + TS + Tailwind v4 + shadcn/ui primitives + Vitest; `/dev/ui-kit` v2 gallery wired through `web/app/` embed; `Makefile` and hygiene checks updated.
2. **Pre-cutover WKWebView benchmark (per RFC-0004):** Record ≥ 20 cold and ≥ 20 warm WKWebView startup trials on macOS Apple Silicon comparing legacy ESM vs. modern React surfaces before retiring legacy modules.
3. **Phases 2–5:** Migrate App Shell + `⌘K` + `/settings` → `/lab` → `/reader` & `/research` → `/studio` & remaining surfaces → retire legacy `web/static/modules/*`.

## Open questions

1. Confirm the GitHub Issue tracking link once opened on `origin/main` and record it in [BACKLOG.md](../BACKLOG.md#ui-001--warm-editorial-design-system-and-modern-frontend-framework).
2. Verify CJK serif font fallback metrics on Windows 11 WebView2 (`"Noto Serif SC"` / `"STSong"` / `"SimSun"`) during native Windows verification.
