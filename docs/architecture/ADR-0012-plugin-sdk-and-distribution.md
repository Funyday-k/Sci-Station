# ADR-0012 — Plugin SDK v2.0 and distribution

## Status

**Proposed — agreed in principle by the maintainer, pending merge of the decision PR.** This record covers [RFC-0009](../rfcs/RFC-0009-plugin-sdk-and-distribution.md) under [PLAT-001](../BACKLOG.md#plat-001--research-workbench). The decisions take effect only when the decision PR merges. Record the actual link in both documents on merge. No implementation, UI change, signing operation or deployment is authorized here.

## Context

A researcher needs to export selected papers in a third-party format without changing how selections, access checks or saving work. An author needs a practical compiler target, a way to test before publishing and a clear answer about who maintains trust after publication.

The [citation experiment](../rfcs/RFC-0009-plugin-sdk-and-distribution.md#review-evidence-for-the-512-kib-ceiling) found that all six optimized releases fit both byte budgets. The largest used 230,102 bytes of WASM and 307,338 bytes packaged. The current host rejects standard Rust builds at `memory.copy` and TinyGo builds at the type section. A separate feature check recovered both standard Rust builds at all four batch sizes. These measurements cover synthetic citations on one Mac.

## Decision

### 1. Freeze a stateless first profile

Limit SDK v2.0 to isolated computation, declarative placement and signed distribution. Validate it through `library.citations.format@1` in the existing React selector. The host authorizes the ordered selection, releases only the approved metadata and rechecks it before saving. The guest returns one bounded text result. Preserve all seven built-in formats, the Classic compatibility path and the v1 Roundtable contract.

Keep `model.generate@1` and host-managed structured records outside the first schema. Each needs an independent decision, grant and acceptance tests. Model access requires enforceable cost and token limits and at most one actual outbound attempt across Magpie routes and keys. Storage requires scoped ownership, revision checks, recovery and export without the guest.

### 2. Support standard Rust within a bounded v2 interpreter

Recommend `wasm32-unknown-unknown` with `std` for the first SDK. Require final binary validation. Retain 512 KiB decoded WASM, 1 MiB complete JSON, 16 MiB linear memory and one second including compilation per export. Keep the [v1 interpreter](../../internal/plugins/runtime.go) unchanged.

For v2 add `CoreFeatureBulkMemoryOperations` and `CoreFeatureReferenceTypes` explicitly to the existing feature set, following [wazero 1.12.0](https://github.com/tetratelabs/wazero/blob/v1.12.0/api/features.go#L30-L59). Of the additional instructions, admit only `memory.copy` and `memory.fill`. Reject `table.grow` and other new table or reference instructions under the [restricted profile](../rfcs/RFC-0009-plugin-sdk-and-distribution.md#execution-and-budgets). Enforce zero imports, no WASI, no start section or initializer call, bounded active segments and at most one `funcref` table with a declared maximum of at most 1,024 entries. Keep the 32-parameter ceiling. Defer TinyGo pending separate evidence for its 45-parameter signature and `_initialize` lifecycle.

### 3. Apply one verification policy with independent operators

Require TUF metadata signed with Ed25519 and exact artifact length and SHA-256 checks for every distributed v2 package. Pin source trust independently, verify publisher scope and freshness, and reject rollback or mixed metadata. Signing confers no native execution or access to user data.

- **Official selection.** Sci-Station maintains only its curated repository through GitHub Actions, TUF-on-CI and static hosting. Review inclusion and delegate restricted paths. Require the delegated author signature threshold for installs and updates. A top-level publisher label alone is insufficient.
- **Personal subscriptions and team-private directories.** Provide a reusable CI template for self-hosting or operation by an independently chosen community. CI renews online metadata. Each operator owns trust bootstrap, key protection, availability and recovery. Require authenticated private hosting for team sources. Sci-Station provides no shared subscription signing or delegation recovery service.
- **Local development.** Allow an explicit, default-off load of an unsigned local path for the current session. Clearly identify its unsigned status. Keep identical runtime and data restrictions. Give it no verified publisher identity, inherited grant, installation, sharing, update or override path. A failed signature check cannot enter this mode.

## Alternatives

Requiring `no_std` would raise the entry cost for authors. Enabling all of Core V2 would exceed the demonstrated instruction need. Larger JSON packages would retain base64 overhead. If a measured optimized workload outgrows the budgets, evaluate separate manifest and WASM downloads with authenticated lengths and SHA-256 binding before changing either limit.

A platform-wide subscription service would make the project responsible for other publishers' availability and recovery. Simple checksums or standalone signatures would leave freshness and rollback unresolved.

## Consequences

Authors can develop locally before setting up a repository. Independent operators remain responsible for renewals even without new releases. CI reduces routine work and still requires a supported online signer and protected offline keys. The host must check table bounds independently of linear memory. The later profiles cannot delay or silently extend the first profile.

## Validation

Use the [v2.0 acceptance cases](../rfcs/RFC-0009-plugin-sdk-and-distribution.md#sdk-v20-acceptance) before claiming support. Exercise the external formatter on macOS and Windows, test stale selections and cancelled saves, enforce resource and feature limits, and prove local loads cannot bypass distribution policy. Test every source through bootstrap, renewal, tampering, revocation, rotation and recovery with an Ed25519-compatible template. These checks remain pending. The 5,600 timed invocations and 72 separate compatibility checks establish fixture behavior only.

Retain [v1 runtime tests](../../internal/plugins/runtime_test.go) including `TestWebAssemblyValidationRejectsImportsAndInvalidABI` and [selection tests](../../internal/research/papers_citations_test.go) including `TestSelectedCitationsUseCurrentMetadataAndRejectPartialExports` as regression checks.

## References

- [ADR-0011 · Research module and plugin boundaries](ADR-0011-research-module-and-plugin-boundaries.md)
- [RFC-0009 · Source ownership and verification](../rfcs/RFC-0009-plugin-sdk-and-distribution.md#signed-distribution)
- [TUF specification](https://theupdateframework.github.io/specification/latest/) and [TUF-on-CI repository maintenance](https://github.com/theupdateframework/tuf-on-ci/blob/main/docs/REPOSITORY-MAINTENANCE.md)
