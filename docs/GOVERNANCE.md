# Repository governance

Changes follow **Issue → RFC/ADR when needed → short-lived branch → PR → Required CI → main → versioned release**. See the [contributor entry point](../CONTRIBUTING.md), [backlog](BACKLOG.md) and [cutover decision](architecture/ADR-0004-roundtable-workstation.md).

## Branch and review

`main` is the integration and release branch, and new work starts from its current remote head. The Go/Wails cutover retires the transitional `dev` branch after its needed work has an enduring reference. The protection on `main` requires a PR, an up-to-date base, the GitHub Actions `Required CI` result and resolved review conversations. It covers administrators and disallows force pushes and branch deletion.

The current owner is `@Funyday-k`, recorded in [CODEOWNERS](../.github/CODEOWNERS). The maintainer records a review in the PR. The Go/Wails cutover requires a separate reviewer to check the final diff and acceptance evidence alongside green `Required CI`. Agent-authored work also requires a review by a different agent or the maintainer. GitHub's required approving-review count remains zero during single-maintainer operation because authors cannot approve their own PRs. When another regular maintainer joins, require one approval and code-owner review for architecture, security and release tooling.

## Required CI

The [required CI workflow](../.github/workflows/macos-ci.yml) has no path filters. Its `Required CI` aggregate runs with `always()` and requires the shared checks and both native platform gates to succeed.

| Job | Evidence |
| --- | --- |
| Repository hygiene | Tracked artifact checks, documentation links, app version and build number consistency, frontend metrics ratchet, and governance tool tests. |
| Change traceability | A PR description links a real Issue, a versioned decision or a backlog item. |
| macOS workstation | Go race, coverage and vet, frontend tests, signed arm64 bundle and deployment target, native shutdown and relaunch, PDF-to-Roundtable writeback, native menu navigation, and compact and wide WKWebView editing and appearance checks. Go and Node fixtures cover the CLI approval protocol. |
| macOS install, upgrade and rollback | Verified ZIP, DMG and SHA-256 from the same checkout on Apple Silicon macOS 15, with a lower-build fixture and a disposable workspace. XCTest launches the installed bundle and verifies visible Home and Library navigation after both the initial install and upgrade. |
| Windows workstation | Build and verify the x64 package and checksum. Launch the packaged native Wails/WebView2 app with a disposable Windows profile and exercise core window and workspace workflows. Record the runner OS separately from the Windows 11 client acceptance evidence. |

Reviewers verify the requirement link and the behavior claimed by each change. For a new runtime or permission boundary, the relevant RFC and ADR must record acceptance before implementation. See [developer verification](DEVELOPER.md) for local checks and the limits of controlled fixtures.

## Remote configuration

[Repository settings](../.github/repository-settings.json) describe the intended repository metadata and the protection payload for `main`. Verify the corresponding GitHub settings when auditing the remote.

```sh
gh api repos/Funyday-k/Sci-Station --jq '{default_branch,description,topics}'
gh api repos/Funyday-k/Sci-Station/branches/main/protection
gh api repos/Funyday-k/Sci-Station/private-vulnerability-reporting
```

Keep private reporting, secret scanning and push protection enabled. GitHub settings take effect independently of these files. Preserve the stable aggregate name and update its job dependencies when changing the required workflow. A PR containing workflow changes must pass the revised checks before merging. Use the [GitHub branch protection API](https://docs.github.com/en/rest/branches/branch-protection) and [private reporting documentation](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/configure-for-a-repository) for changes.

## Release controls

The release workflow checks that the tag matches `VERSION`, its commit is reachable from `origin/main` and `BUILD_NUMBER` advances according to the versioning policy. Every release is one GitHub Release with verified macOS arm64 and Windows x64 packages built from the same tagged commit. Both platform gates, checksums and provenance must pass before publication. The macOS gate retains its macOS 15 installation, native navigation and rollback checks. The Windows gate launches the packaged desktop app and verifies core native workflows. [Release workflow](../.github/workflows/release.yml) · [Versioning policy](VERSIONING.md) · [Packaging and installation](DEVELOPER.md#package-and-install)

Tag-triggered releases publish as GitHub prereleases. Beta tags always publish as prereleases. Stable publication requires a numeric tag and an explicit workflow dispatch after readiness review. Only the attestation job has provenance write permissions and only publication can write release assets. Tags are immutable. The [release history](../CHANGELOG.md) preserves the behavior and limitations of earlier downloads.
