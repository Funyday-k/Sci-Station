# Repository governance

Changes follow **requirement → RFC/ADR when needed → short-lived branch → PR → Required CI → reviewed merge**. See the [contributor entry point](../CONTRIBUTING.md) and [backlog](BACKLOG.md#gov-001--repository-governance-and-delivery-gates).

## Branch and review

`dev` is the long-lived development integration branch. `main` is the default branch and the sole release source. The [Go/Wails cutover](architecture/ADR-0004-roundtable-workstation.md#cutover-and-branch-policy) records the earlier transitional branch policy.

Target `dev` for ongoing development. Use a separate PR to bring reviewed work to `main`. Changes intended directly for `main` can target it explicitly. Bring changes back from `main` through a reviewed PR to `dev`, even when Git could fast-forward. Keep both branches after merging.

Both branches require a PR, an up-to-date base, a successful GitHub Actions `Required CI` result and resolved review conversations. These rules cover administrators and prohibit force pushes. Verify the latest head and intended base before merging. If the base changes, verify that CI ran against the new target.

The current owner is `@Funyday-k`, recorded in [CODEOWNERS](../.github/CODEOWNERS). The maintainer records a review in the PR. The Go/Wails cutover requires a separate reviewer to check the final diff and acceptance evidence alongside green `Required CI`. Agent-authored work also requires a review by a different agent or the maintainer. GitHub's required approving-review count remains zero during single-maintainer operation because authors cannot approve their own PRs. When another regular maintainer joins, require one approval and code-owner review for architecture, security and release tooling.

## Required CI

The [required CI workflow](../.github/workflows/macos-ci.yml) runs on pushes to `main` and `dev` and on PRs targeting either branch when opened, synchronized, reopened or marked ready for review. The [path classifier](../Tools/scripts/classify-ci-changes.py) compares the PR against its actual base or a push against its previous commit. The `Required CI` aggregate runs with `always()` and fails if any expected job did not succeed.

[PR Traceability](../.github/workflows/pr-traceability.yml) covers the same PR events plus edits on both targets. Editing the description reruns only this lightweight check. If an earlier aggregate failed on a missing reference, correct the description and rerun the failed CI jobs. An edited description alone cannot clear a failed `Required CI` result.

| Job | Scope & Evidence |
| --- | --- |
| Detect changed scope | Classifies changed files (`run_macos`, `run_windows`, `run_ui_baselines`, `macos_install_mode`); falls back to a full run on `workflow_dispatch` or unavailable diffs. |
| Repository hygiene | Always runs. Go formatting (`gofmt`), tracked artifact checks, documentation links, app version and build number consistency, frontend metrics ratchet, JSDoc type checking for `jsconfig.json`, shell syntax, and governance tool tests. |
| Change traceability | Always runs on PRs (`macos-ci.yml` gates merges; `pr-traceability.yml` re-checks PR description edits). A PR description links a real Issue, a versioned decision or a backlog item. |
| Desktop tests and macOS build | Runs unless changes are docs/hygiene-only or Windows-only. Go vet, race tests and coverage floor, Node frontend/bridge tests in `tests/unit/`, signed arm64 bundle build and verification, plus conditional candidate/rollback archive packaging. |
| macOS native smokes (2 parallel jobs) | Runs alongside build output (`macos-smoke-core` and `macos-smoke-workbench`). Scripts in `tests/smoke/macos/` cover offline WKWebView scientific Markdown rendering, native shutdown and relaunch, storage selection and recovery, native menu navigation and capability revocation, PDF-to-Roundtable writeback, and compact/wide WKWebView workbench checks. |
| Visual baselines for UI changes | Runs in parallel when `web/static/` or visual-baseline scripts change (or on manual dispatch). Captures the current workbench visual matrix without rebuilding historical pre-redesign binaries. |
| macOS install, upgrade and rollback | On PRs and `dev` pushes, desktop runtime changes exercise `.zip`. Packaging, version and primary CI workflow changes exercise `.zip` and `.dmg`. A `main` push that runs the macOS build exercises both formats. Documentation-only changes skip native jobs. |
| Windows workstation | Runs unless changes are docs/hygiene-only or macOS-only. Builds and verifies the x64 package and checksum, launches the packaged native Wails/WebView2 app with a disposable profile, and exercises core window and installer workflows from `tests/windows/`. |

Reviewers verify the requirement link and the behavior claimed by each change. For a new runtime or permission boundary, the relevant RFC and ADR must record acceptance before implementation. See [developer verification](DEVELOPER.md) for local checks and the limits of controlled fixtures.

## Remote configuration

[Repository settings](../.github/repository-settings.json) describe the intended repository metadata and the protection payload for `main`. Audit both live policies independently. The `main` payload also disables branch deletion. Do not copy it over the existing `dev` settings when updating workflow triggers.

```sh
gh api repos/Funyday-k/Sci-Station --jq '{default_branch,description,topics}'
gh api repos/Funyday-k/Sci-Station/branches/main/protection
gh api repos/Funyday-k/Sci-Station/branches/dev/protection
gh api repos/Funyday-k/Sci-Station/private-vulnerability-reporting
```

Keep private reporting, secret scanning and push protection enabled. GitHub settings take effect independently of these files. Preserve the stable aggregate name and update its job dependencies when changing the required workflow. A PR containing workflow changes must pass the revised checks before merging. Use the [GitHub branch protection API](https://docs.github.com/en/rest/branches/branch-protection) and [private reporting documentation](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/configure-for-a-repository) for changes.

## Release controls

The release workflow checks that the tag matches `VERSION`, its commit is reachable from `origin/main` and `BUILD_NUMBER` advances according to the versioning policy. Every release is one GitHub Release with verified macOS arm64 and Windows x64 packages built from the same tagged commit. Both platform gates, checksums and provenance must pass before publication. The macOS gate retains its macOS 15 installation, native navigation and rollback checks. The Windows gate launches the packaged desktop app and verifies core native workflows. [Release workflow](../.github/workflows/release.yml) · [Versioning policy](VERSIONING.md) · [Packaging and installation](DEVELOPER.md#package-and-install)

Tag-triggered releases publish as GitHub prereleases. Beta tags always publish as prereleases. Stable publication requires a numeric tag and an explicit workflow dispatch after readiness review. Only the attestation job has provenance write permissions and only publication can write release assets. Tags are immutable. The [release history](../CHANGELOG.md) preserves the behavior and limitations of earlier downloads.
