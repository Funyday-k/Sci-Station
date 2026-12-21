# RFC-0009 — Plugin SDK and distribution

- Status: Proposed
- Requirement: [PLAT-001](../BACKLOG.md#plat-001--research-workbench)
- Maintainer review: Agreed in principle with the three decisions in [ADR-0012](../architecture/ADR-0012-plugin-sdk-and-distribution.md).
- Decision PR: Pending merge. The decisions take effect on merge. Record the actual PR link here and in ADR-0012 at that time. No production or UI change is authorized by this review.

## Problem and acceptance criteria

A researcher should be able to export an ordered selection of papers in an author-supplied format through the existing Sci-Station controls. A third-party author should be able to build the formatter with standard Rust, test it locally and publish it without operating a shared service for other authors. The host owns the selection, permissions and file write. The formatter receives only the approved metadata and returns plain text.

### Scope of the first SDK

**SDK v2.0** names the proposed plugin contract, independent of the desktop release number. Freeze only stateless computation, the declarative `library.citations.format@1` slot and signed distribution across all three sources. The acceptance case is one external formatter that works alongside all seven built-ins in React. Local debugging uses the same execution limits. Keep the [RFC-0008 boundaries](RFC-0008-task-first-workbenches.md#decisions-requested-first) pending their own decision PR.

| Review | What must work | What this authorizes |
| --- | --- | --- |
| SDK v2.0 | One selected-paper event, one isolated step, one checked result. Verify the same package policy in all three catalogs. | Selected citation metadata for this operation only. Reject undeclared capabilities and unknown fields. |
| Later model profile | Prove one actual outbound attempt at most, with enforceable token and cost ceilings. | Separate review and grant for `model.generate@1`. |
| Later records profile | Prove scoped revisions, recovery and export with the guest absent. | Separate review and grant for host-managed structured records. |

Neither later profile gates v2.0 or follows from installing a formatter. Their draft types and budgets are excluded from the v2.0 validator and compatibility promise.

## Proposed design and boundaries

### Review slice and current behavior

The [React bridge](../../frontend/src/bridge/paper-citations.ts) sends an ordered array of `{id,revision}` plus a format to `POST /api/research/papers/citations/export`. The [desktop handler](../../internal/desktop/library_export.go) accepts a fixed allowlist. [SelectedCitations](../../internal/research/papers_citations.go) checks the whole selection under one library snapshot and rejects duplicates, missing records and stale revisions.

Preserve the seven built-in formats (BibTeX, RIS, APA, GB/T 7714, MLA, Chicago and IEEE), the single-paper preview and confirmation path, and the separate library-wide BibTeX export. `original` remains unavailable for a selection. The candidate adds a **registration contract** at the existing format choice. It does not repurpose a built-in ID or change the appearance of that control. The following examples are review fixtures only.

### Candidate manifest and placement

Use a separate `schema_version: 2` validator. Keep the v1 single-file JSON container with a base64 `module` and the signed catalog binding described below. The payload below shows the manifest section without the executable. The TypeScript types describe closed JSON shapes, with all unknown keys rejected in this profile.

```ts
type Format = {
  id: string
  slot: "library.citations.format@1"
  component: "option"
  label: { "zh-CN": string, en: string }
  accepts: "selected-citation-metadata@1"
  returns: "text/plain"
}
type CitationManifest = {
  schema_version: 2
  id: string
  version: string
  name: string
  author: string
  description: string
  host_api: { major: 2, min_minor: number, max_minor: number }
  abi: "sci.step/1"
  permissions: ["citations.selected.read"]
  contributions: { formats: [Format] }
}
```

```json
{
  "schema_version": 2,
  "id": "org.example.citation",
  "version": "1.0.0",
  "name": "Citation fixture",
  "author": "Example Lab",
  "description": "Format the selected citation metadata locally.",
  "host_api": {"major": 2, "min_minor": 0, "max_minor": 0},
  "abi": "sci.step/1",
  "permissions": ["citations.selected.read"],
  "contributions": {"formats": [{
    "id": "short", "slot": "library.citations.format@1", "component": "option",
    "label": {"zh-CN": "示例短引文", "en": "Example short citation"},
    "accepts": "selected-citation-metadata@1", "returns": "text/plain"
  }]}
}
```

Reuse [v1 metadata validation](../../internal/plugins/manifest.go) for names, reverse-domain package IDs, numeric release triples and local action IDs. Require nonempty single-line localized labels up to 128 UTF-8 bytes. Require a shared API major and overlapping nonnegative integer minor ranges, then select the highest common minor. Check ABI and each service major independently. Reject duplicate keys, unsupported required shapes and collisions before mounting.

For distributed packages the host binds a verified publisher to a package ID. The external format key is `org.example.citation:short`. Reject a different publisher claiming the binding. React resolves accepted descriptors into the existing format selector. Host code owns ordering, translations, focus, local draft state, validation and IME composition. No keystroke stream, raw markup, callback or script enters the contract. Further authors can contribute a format without editing the library once the host supports the slot. An unavailable contribution cannot replace an explicit selection. Aggregated formats and single-provider preferences follow distinct [binding rules](RFC-0008-task-first-workbenches.md#common-registration-contract).

### Broker and event schema

```ts
type Selection = { id: string, revision: number }
type ExportRequest = { format: string, papers: Selection[] }
type EventContext = { operation: string, generation: number }
type CitationEvent = EventContext & {
  type: "citations.format"
  format: string
  items: { index: number, title: string, authors: string[], year: number | null }[]
}
type GuestReply = EventContext & (
  | { type: "result", text: string }
  | { type: "error", code: "invalid_input" | "unsupported_metadata" }
)
```

```json
{"format":"org.example.citation:short","papers":[{"id":"p17","revision":4}]}
```

```json
{"operation":"op-17","generation":3,"type":"citations.format","format":"short","items":[{"index":0,"title":"Test paper","authors":["A. Example"],"year":2026}]}
```

```json
{"operation":"op-17","generation":3,"type":"result","text":"A. Example (2026). Test paper."}
```

**New authority required.** The current [local request check](../../internal/desktop/api.go) and selection body do not prove which renderer, project or live selection originated the call. The current service checks a workspace library snapshot. For a guest format, require an additional host-issued, single-use authorization bound to the active native window, React document generation, scope and exact ordered request. Resolve it from the trusted desktop invocation context outside the JSON body. A user agent, a renderer-provided project ID or an arbitrary request marker cannot substitute for this binding. If the host cannot attest the context, deny the guest dispatch. Built-ins retain the existing route.

1. Keep the existing HTTP body. Built-in keys follow their unchanged handler. A namespaced format must resolve to an active and authorized descriptor from the current React session. Reject unknown, unloaded or incompatible keys before any guest invocation. Never pass an unchecked extension into the native file picker.
2. Capture the live actor, workspace, project if present, owner, mount generation, selected format, permission epoch and ordered unique ID/revision pairs. Verify each paper is currently allowed in that scope and capture one snapshot. No partial results. Use positive integer revisions and a host-issued unique operation ID. Only the host retains the authorization context and source IDs.
3. Pass a dense zero-based index and the allowlisted fields from the snapshot, with `null` for an unknown year. No PDFs, raw BibTeX, annotations, file paths, project contents, conversations or credentials. Release storage locks before invoking the guest.
4. Check the reply shape, operation and generation. For a valid error, return the declared `invalid_input` or `unsupported_metadata` code without opening a picker or writing. A result requires nonempty bounded UTF-8 plain text without NUL. Reject guest-specified paths or file extensions. The host alone chooses `.txt`. Recheck the binding, actor, scope, access and source revisions before returning output or committing a file, including after a native picker delay. Save the checked bytes exactly once. Cancellation produces no write.
5. Report `invalid_request` for invalid shapes, `denied` for lost authority, `conflict` for a stale selection, `provider_unavailable` for a lost binding and `cancelled`, `limit_exceeded` or `invalid_output` for failed runs. No automatic provider substitution, repeated dispatch or silent truncation. Keep the existing single-paper confirmation binding intact.

### Execution and budgets

Use a fresh, import-free interpreter for each step. The v2 ABI exports `memory`, `alloc(i32) → i32` and `step(i32,i32) → i64`. Use UTF-8 JSON, a checked input range and the v1 high-32 pointer and low-32 length result convention. Reject all imports, WASI and the WASM start section. The host calls no initializer. The guest has no direct network, filesystem, DOM or bridge access. Keep the [v1 runtime](../../internal/plugins/runtime.go) unchanged.

**Proposed v2.0 build target.** Support standard Rust [`wasm32-unknown-unknown`](https://doc.rust-lang.org/rustc/platform-support/wasm32-unknown-unknown.html). Authors can use `std` within the import-free subset. Keep `wasm32v1-none` as an optional comparison build. Require each final binary to pass admission, regardless of its toolchain or signature.

- **Interpreter.** Add `api.CoreFeatureBulkMemoryOperations` and its documented companion `api.CoreFeatureReferenceTypes` to the current v1 feature mask for v2 only. [wazero 1.12.0](https://github.com/tetratelabs/wazero/blob/v1.12.0/api/features.go#L30-L59) couples these features. Set both explicitly. Keep SIMD and multi-value disabled. No host import accompanies `memory.copy` or `memory.fill`.
- **Admission.** Of the additional instructions, admit only `memory.copy` and `memory.fill`. Reject `table.grow` and all other new table, reference and segment instructions, including in unused functions. Validate decoded instructions and types before activation. Keep numeric function signatures with at most 32 parameters, one bounded memory and at most one `funcref` table. Require an explicit table maximum of at most 1,024 entries whenever a table is present. The [engine can grow tables](https://github.com/tetratelabs/wazero/blob/v1.12.0/internal/wasm/table.go#L293-L308) independently of linear memory. Keep the existing active segment encodings and initial range checks. Reject passive segments and `DataCount`. The feature mask alone does not enforce these restrictions.
- **Lifecycle.** On disable or upgrade, stop dispatch, cancel pending work, discard stale results and drain before reusing the owner ID. TinyGo support requires separate review of the signature limit and bounded `_initialize` handling. Neither exception is part of v2.0.

| Candidate limit | Failure behavior |
| --- | --- |
| Package ≤ 1 MiB, decoded module ≤ 512 KiB, memory ≤ 256 WASM pages (16 MiB) | Reject before activation or fail the call on invalid memory access. Preserve the previous mount. |
| Event ≤ 256 KiB, reply ≤ 128 KiB including the envelope | Reject an oversized selection as a whole. Preserve the current built-in export limits. |
| Two workers globally, one step per citation export, one second including compilation and execution | Cancel expired calls. Keep the worker occupied until the underlying work stops. Reject late responses. |
| No nested service calls for this profile | Reject undeclared requests. A formatting guest cannot call a model, another provider, storage or a connector. |

### Review evidence for the 512 KiB ceiling

**Proposed limit.** Keep 512 KiB for decoded release WASM and 1 MiB for the UTF-8 JSON package for this citation profile. Review execution compatibility separately. This sample cannot establish a universal limit for every scientific business plugin.

The 2026-12-21 local experiment used a Mac with Apple M4 Pro, macOS 27.2.1 arm64, Go 1.26.0, wazero 1.12.0 and the unmodified 0.2.0 [runtime](../../internal/plugins/runtime.go). Rust 1.100.1 used Serde 1.0.230 and serde_json 1.0.157. Release builds used LTO, one codegen unit, panic abort and stripped symbols. The `wasm32v1-none` variant used `no_std` with alloc and dlmalloc 0.2.14. TinyGo 0.45.0 used `encoding/json`, `-target=wasm-unknown -no-debug -panic=trap` and Binaryen 134.a. All six release artifacts had zero imports and no WASM start section. Both language implementations exposed the proposed `step` and a forwarding `run` for exercising the existing v1 ABI.

Each module parsed real JSON, formatted ordered short references, and serialized the result. The one-item case matched the event and reply above. Larger synthetic batches tested missing dates, zero to four authors, Latin and Chinese text, Unicode punctuation, quotes and escaping. A separate Python reference generated expected responses. After each timed call, a JSON decoder compared the response fields, text and order with the reference. This checks decoded equality. It does not check byte-for-byte JSON identity or reject duplicate keys. This measures short citations with synthetic metadata, without network, file dialogs, model inference, CSL style resolution or a live user library.

The table uses a common **diagnostic** wazero Core V2 interpreter to compare all languages. Each sample creates a fresh interpreter, compiles, instantiates, calls `_initialize` when exported, copies input, executes `step`, copies the response and closes the instance. Each cell shows median / p95 milliseconds for 100 calls after three warmups. Input sizes for 1, 10, 100 and 1,000 records were 159, 1,171, 10,989 and 111,124 bytes. The largest output was 70,580 bytes. Trials ran serially in seeded interleaved order with `GOMAXPROCS=1`. All timed invocations used the 16 MiB memory ceiling and a one-second context. For the cached diagnostic, compilation took place outside that context and the timed interval. Package bytes are exact compact JSON sizes with this fixture's manifest and base64 module, excluding external catalog metadata.

| Compiler target and optimization | WASM bytes | Package bytes | 1 record | 100 records | 1,000 records |
| --- | ---: | ---: | ---: | ---: | ---: |
| Rust `wasm32-unknown-unknown` z | 72,207 | 96,810 | 1.56 / 2.70 | 7.03 / 9.34 | 57.08 / 62.90 |
| Rust `wasm32-unknown-unknown` 3 | 98,805 | 132,274 | 1.76 / 3.54 | 5.51 / 6.98 | 40.26 / 45.31 |
| Rust `wasm32v1-none` z | 59,462 | 79,818 | 1.41 / 2.29 | 8.24 / 10.03 | 72.36 / 78.43 |
| Rust `wasm32v1-none` 3 | 87,277 | 116,906 | 1.59 / 3.00 | 6.54 / 8.06 | 53.65 / 59.10 |
| TinyGo `wasm-unknown` z | 182,497 | 243,866 | 4.54 / 6.43 | 23.93 / 29.08 | 201.67 / 208.37 |
| TinyGo `wasm-unknown` 2 | 230,102 | 307,338 | 5.44 / 8.20 | 21.69 / 27.03 | 171.95 / 179.05 |

**Compatibility with `plugins.Run`.** The current host checks sections and calls `alloc` and `run` in a fresh, restricted interpreter. It does not call `_initialize`. A v1 runtime success here validates the adapter and execution only. The v2 manifest, citation dispatch and installation flow remain unimplemented.

| Release build | Unmodified host result | Consequence for the SDK review |
| --- | --- | --- |
| Rust `wasm32v1-none` z / 3 | Both passed all batch sizes. For 100 citations the median / p95 was 8.28 / 12.46 ms and 6.64 / 10.88 ms respectively. At 1,000 citations it was 72.25 / 78.21 ms and 53.78 / 59.09 ms. | A functioning reference path exists at the current limits. Retain both a correctness fixture and the checked byte budgets. |
| Rust `wasm32-unknown-unknown` z / 3 | Both failed compilation at `memory.copy` with bulk memory disabled. | Document the difference between the [default Rust target](https://doc.rust-lang.org/rustc/platform-support/wasm32-unknown-unknown.html) and [the v1 target](https://doc.rust-lang.org/rustc/platform-support/wasm32v1-none.html). |
| TinyGo `wasm-unknown` z / 2 | Both failed the type-section check. Each had one 45-parameter signature above the 32-parameter cap. An independent interpreter using the host feature set trapped without initialization and succeeded after calling the exported `_initialize`. | A size increase would address neither issue. Review the compiler profile, signature constraints and bounded initialization before claiming TinyGo support. An exported initializer and a WASM start section are distinct. |

The complete comparison covered 5,600 timed successful results across 56 conditions. Of these, 2,400 used the common cold diagnostic, 2,400 used the precompiled-module diagnostic with a fresh instance and 800 used the two compatible builds through the real runtime. A TinyGo z control built with debug information was 1,682,060 bytes (2,243,282 packaged) and failed the host byte limit. It was excluded from timed release runs. The largest release build used 43.9% of the module budget. Optimize release artifacts before evaluating a higher ceiling.

**Separate feature check.** Reused the same six release binaries and four batch sizes for 72 untimed checks. The control called unmodified `plugins.Run`. An isolated copy of the same interpreter path added only the two feature flags for the `run` comparison, then selected `step` directly for the third path. Each successful reply matched the decoded reference. The four Rust builds declared fixed table maxima of 25–53 entries. Inspection with Binaryen `wasm-dis` found copy and fill in both standard Rust builds and no new table or reference instructions in any of the four.

| Builds × batches | v1 host, `run` | Paired features, `run` | Paired features, `step` |
| --- | --- | --- | --- |
| Standard Rust, 2 × 4 | 8 blocked at `memory.copy` | 8 passed | 8 passed |
| Rust `wasm32v1-none`, 2 × 4 | 8 passed | 8 passed | 8 passed |
| TinyGo, 2 × 4 | 8 rejected in type section | 8 rejected in type section | 8 rejected in type section |

This isolates compatibility on these fixtures. The probe retained the existing preflight. It did not implement stricter v2 admission, install packages or exercise the export broker. The 40.26 and 53.65 ms medians above compare different optimized Rust builds on the diagnostic Core V2 interpreter. Target, standard library and allocator also differ, so the timing gap cannot be attributed to the feature flags.

| Byte policy | Effect on the evidence | Recommendation |
| --- | --- | --- |
| Keep 512 KiB / 1 MiB | All six release builds fit. A 512 KiB module with this 534-byte envelope occupies 699,586 bytes. | Retain for this profile. Require compatibility tests as well as size checks. |
| Raise only the module limit to 1 MiB | This envelope can carry at most 786,030 raw bytes inside 1 MiB after base64. The debug build still fails. | No benefit demonstrated. |
| Revisit both limits | A larger business guest may have different dependencies and performance. | Reopen when a representative optimized release exceeds a bound. Measure both OS targets and resource use before changing either limit. |

If an optimized business plugin later justifies a larger budget, first evaluate separate manifest and `.wasm` downloads. Bind both exact lengths and SHA-256 digests in authenticated targets metadata, bind the binary digest in the manifest and verify the pair before activation. This would require a separate format decision. Keep the single JSON package and both byte limits for v2.0.

### Signed distribution

**One client policy, separate operators.** All v2 catalog installs and updates require TUF verification. Sci-Station operates only the official curated catalog. It assumes no shared signing, key custody, feed availability or delegation recovery duty for personal or team repositories. Show the source and its operator distinctly. A verified source grants neither access to research material nor native execution.

Use an established implementation of the [TUF specification](https://theupdateframework.github.io/specification/latest/#roles-and-pki) for root, timestamp, snapshot, targets and any delegated publisher metadata, with [Ed25519](https://pkg.go.dev/crypto/ed25519) keys. Retain SHA-256 and length checks for the exact artifact. The [v1 catalog](../../internal/plugins/catalog.go) digest alone cannot establish publisher identity.

#### Responsibility by source

| Source | Trust and operator | Author and operator duties |
| --- | --- | --- |
| Official curated catalog | A reviewed app release pins the official root. Sci-Station maintains the top-level roles, curation policy and recovery for this catalog only. | After review, delegate a restricted package path. The author signs delegated targets metadata for that path and renews it. The project uses GitHub Actions and TUF-on-CI to publish verified metadata and artifacts to static hosting. |
| Personal author subscription | Pin the independently verified source root and publisher namespace. The author runs the source or chooses an independent community operator. | A self-hosting author owns setup and recovery. Under a community root, the author signs the assigned delegated targets and that operator controls delegation and recovery. Neither arrangement implies official selection. |
| Team-private directory | Pin the team root through authenticated team policy or an independently verified administrator fingerprint. The team selects and controls its operator. | The administrator manages access, delegates team paths and owns recovery. Require authenticated access to private metadata and artifacts. Keep credentials and trust scoped to the team. |

**Proposed author and team template.** Supply a reusable [GitHub Actions / TUF-on-CI repository template](https://github.com/theupdateframework/tuf-on-ci-template) for independently operated sources. The operator establishes and distributes the initial trusted root through an independent channel, protects offline keys, defines thresholds and renewal windows, and configures the online signer and hosting. Authors sign release metadata for their paths. CI publishes consistent snapshots and timestamps and renews online metadata before expiry, including between releases. The operator handles failed jobs, expiring offline roles, rotation and key loss. An independently chosen community operator can run this process under its own trust root.

Static hosting avoids an always-on Sci-Station application server. It still requires working CI, protected signing infrastructure and recovery. Verify Ed25519 interoperability for every role with the chosen [online signing backend](https://github.com/theupdateframework/tuf-on-ci/blob/main/docs/ONLINE-SIGNING-SETUP.md) and client before promising a working template. A private repository alone does not guarantee [private Pages access](https://docs.github.com/en/pages/getting-started-with-github-pages/changing-the-visibility-of-your-github-pages-site). No repository, key or deployment is created by this proposal.

**Alternatives.** A project-run subscription service would centralize recovery and ongoing maintenance for unrelated authors. The proposed template leaves those duties with the chosen operator. A platform-only signature cannot prove independent publisher approval. A detached signature and checksum alone lack a consistent, fresh repository view and rollback protection. Neither substitutes for the distribution contract.

#### Evidence for the maintenance tradeoff

The [TUF FAQ](https://theupdateframework.io/docs/faq/) discusses delegating project paths to developers and automating frequently refreshed roles. The [TUF-on-CI maintenance guide](https://github.com/theupdateframework/tuf-on-ci/blob/main/docs/REPOSITORY-MAINTENANCE.md) and [signer manual](https://github.com/theupdateframework/tuf-on-ci/blob/main/docs/SIGNER-MANUAL.md) distinguish repository administration from signing an individual change.

A read-only check of the public `sigstore/root-signing` repository found **26 distinct timestamp-only signing commits** in November 2026 UTC. The first and last observed commits were [November 1](https://github.com/sigstore/root-signing/commit/c9aa2600c1492365922f1b3f351a208aa17d0e64) and [November 30](https://github.com/sigstore/root-signing/commit/cbd1f1be74faea437e3237c5e185800e14ab422a). The [online-sign workflow](https://github.com/sigstore/root-signing/blob/cbd1f1be74faea437e3237c5e185800e14ab422a/.github/workflows/online-sign.yml) schedules four checks per day and also accepts event triggers. The count uses exact subjects `Online sign (timestamp)` in default-branch history, cross-checked against a commit-date search. These commits show recurring automated maintenance. They do not measure human effort, the number of releases, workflow executions or a universal renewal interval. No live signing experiment or key operation was performed.

For a simple comparison, ten independent single-author repositories have ten sets of four top-level roles. One shared repository with ten distinct author delegations has one set of four top-level roles and ten delegated roles. This is an illustrative responsibility count. Neither role count nor commit count determines the number of humans, key copies or paid jobs.

#### Verification and recovery

A signed targets entry binds the artifact path, byte length, `hashes.sha256` and `custom` fields `package_id`, `version`, `publisher_id`, `schema_version` and `host_api`. Match the installed source/root lineage and delegated namespace, compare embedded metadata with signed values and reject an existing version with different bytes. For an official or otherwise delegated package, require a valid signature threshold from the assigned author role for that exact path on first install and every update. A top-level entry naming the publisher cannot substitute for the delegated signature. A guest cannot supply the root or choose another namespace.

- Verify successive roots under both old and new thresholds. Persist monotonically increasing trusted metadata versions and validate expiry, snapshot consistency and delegated targets before installing or updating. Fail closed on rollback, mixing, expiry or unavailable verification. Keep the last known-good, unrevoked compatible package available offline within its existing policy.
- For a delegated key, require verified parent authorization for rotation or recovery within the same namespace. For a top-level signing key, the repository owner follows the trusted root policy. Loss of a root quorum freezes updates until trust is independently re-established. Never accept a replacement key solely from the affected feed.
- Delisting alone prevents fresh installs from that source without revoking an installed copy. To stop an installed copy, require an explicit revocation authorized by the source under current verified targets metadata, scoped to the publisher or artifact digest. It stops activation, drains calls and invalidates grants. Preserve data. Do not roll back to revoked code. Offline clients cannot know about unseen revocations. An expired or untrusted source cannot add permissions.

### Local development

Keep unsigned loading off by default. An author explicitly enables local development and selects a local package path. Identify the resulting binding as **unsigned · local development only** throughout use. Bind it to that local session and exact bytes. A changed file requires another explicit load. Use a separate untrusted identity with no publisher claim, signed-package override or inherited grants. Apply the same manifest, import, runtime, scope, selection and output checks as for a signed formatter. Disable or session end removes the binding and cancels outstanding work.

This exception applies only to local debugging. It cannot install, publish, share, synchronize, subscribe to or update a package. A URL or failed catalog verification can never select this path. Any later distributed copy must enter through normal TUF verification and fresh authorization.

### Later profiles requiring independent acceptance

The following sketches preserve constraints for separate reviews. Each requires its own schema, grants, tests and approval. SDK v2.0 rejects these declarations and service requests.

#### Model and MCP boundary

**Later model profile.** A separately authorized third-party package could request one host-mediated inference on a route the researcher already configured. The citation profile above has no such permission. A different profile must declare its purpose, exact allowed fields, destination class, response limit and maximum cost before a call can be considered. Installation alone cannot authorize an outbound call.

```ts
type ModelGrantRequest = {
  service: "model.generate@1"
  purpose: string
  input: "selected-passage"
  fields: ["text"]
  destination: "local-only" | "approved-remote"
  max_input_tokens: number
  max_output_tokens: number
  max_cost_microusd: number
  max_attempts: 1
}
type ModelCall = EventContext & {
  type: "request"
  service: "model.generate@1"
  selection_handle: string
  instruction_id: string
}
```

The selection handle is opaque, short-lived and bound to a single operation, owner, user, workspace, project, paper, exact selection and source revision. The instruction ID refers to reviewed static package text. Do not accept arbitrary guest-authored input, paths, URLs or IDs as authority. A package cannot pass a second paper or another tool's output as the selected passage.

1. **Resolve at the host.** The host verifies document access, resolves the named selection again and intersects the declared fields with the user's actual scope. Bind the exact input and instruction, concrete route, model, provider, local or remote destination and pricing version. No membership or grant is inferred from Chat or Roundtable.
2. **Bound the call.** Require explicit authorization covering that payload, recipient and cost. Use positive integer token limits and a nonnegative integer cost in millionths of a US dollar. Reserve the worst-case billable amount within the lower of the declared and approved limits. If any billable component or upper bound is unknown, deny the call. Free local calls still require a permitted input and route. Block unapproved fallback, external bridges, automatic retries and tool calls.
3. **Dispatch once.** The [current router](../../internal/gateway/provider_router.go) can try several members and credential slots. The [current request adapter](../../internal/gateway/provider_request.go) reads output limits from the model profile. A single gateway call therefore cannot guarantee a single attempt or the approved limit. Require the host to constrain actual outbound attempts across all members and slots to one, enforce the lower applicable token ceiling per request without editing the profile, and deny dispatch when enforcement is unavailable. Within those constraints the host uses the existing [embedded Magpie boundary](../architecture/ADR-0008-embedded-magpie-core.md) and [gateway](../../internal/gateway/gateway.go) from [RFC-0006](RFC-0006-embedded-magpie-core.md). Recheck immediately before sending. The host resolves credentials in the OS store. The guest receives only validated text and normalized usage, never a key, endpoint configuration, request headers, raw errors, hidden context or session history. Record usage for actual attempts even if a late result is discarded. An uncertain bill remains reserved pending reconciliation.
4. **Return safely.** Check source revision, recipient, scope, owner generation and permission epoch again. Bound a pending model call at 30 seconds outside the guest execution budget. Cancel on revocation and discard stale output. Cancellation cannot undo data already transmitted or costs already incurred.

MCP remains closed to guests in this candidate. [Project public HTTPS resources](../../frontend/src/bridge/extensions-api.ts) and [AI Lab connector sessions](../../internal/desktop/ai_lab_connectors.go) retain their separate permissions and credentials. Neither a model grant nor access to the selected paper authorizes MCP discovery or execution, CLI calls, private roundtable turns, a chat transcript or arbitrary retrieval.

For a separately granted business operation, model broker requests as typed steps. Retire the guest before the host awaits an authorized result. Resume with a new instance and a bounded continuation. Proposed ceiling is eight total steps, depth three, 16 KiB continuation and 1 MiB aggregate messages per operation. A child cannot reset the parent's budget. Reject repeated owners in the call chain and calls without an agreed service version. These limits are proposals for that later review.

#### Host-managed structured records

**Later records profile.** Consider host-owned typed rows with unchanged native Paper and Project schemas. The host would grant access separately for each package and scope.

```ts
type OwnerScope = {
  workspace: string, project: string | null, actor: string,
  publisher: string, package_id: string
}
type RecordSchema = {
  kind: string, version: number, label: string,
  fields: { id: string, label: string, type: "text" | "integer" | "boolean", required: boolean }[]
}
type RecordVersion = {
  owner: OwnerScope, kind: string, schema_version: number, record_id: string,
  revision: number, operation: string, deleted: boolean,
  values: Record<string, string | number | boolean>
}
```

The host derives the owner from the live context and pins the immutable field definition by owner, kind and schema version. Reject unknown or duplicate fields, executable values, opaque encoded payloads and unsupported types. Cap a row at 64 KiB of UTF-8 JSON and an owner scope at 64 MiB including history. Require an integer base revision for updates. Atomically commit a new immutable revision, current pointer and idempotent receipt. Repeat an identical operation by returning its prior receipt. Reject a changed payload under the same ID or a stale revision. Quota errors cannot silently prune history.

Uninstall stops execution and removes bindings and grants. The host retains definitions, rows and revisions. An authorized owner can read and export the schema and values as plain JSON without guest code. Never restore access based on a matching package name alone. Reinstall requires the same verified identity and a fresh grant. Application-owned source records, credentials and file grants stay outside the export.

## Alternatives and tradeoffs

Requiring `no_std` would restrict the standard Rust build despite the compatibility results. Enabling the full Core V2 feature set would widen admission beyond the measured need. Raising byte limits would leave the observed type and initialization failures unresolved. Separate capability profiles keep a formatter from inheriting other permissions and let each profile demonstrate its own failure handling. The existing [Roundtable v1 contract](../plugins.md) remains independent.

## Compatibility, migration and recovery

Keep v1 packages and their validator, runtime and Classic behavior unchanged. Apply the [version contracts](../VERSIONING.md) independently to v2. Stage and verify a candidate before activation. Added permissions or a changed publisher require a fresh decision. A failed update preserves the previous compatible, unrevoked state. Local development cannot replace it.

For the later profiles, a changed recipient or price also requires renewed consent. Test storage migrations on a verified copy. Switch the package and matching data generation together. Do not restore an old schema over later writes.

## Validation and rollout

### SDK v2.0 acceptance

1. **Guest admission.** Rebuild the external Rust formatter and check the final bytes and decoded replies on macOS and Windows. Cover both byte ceilings at the limit and one byte over. Exercise copy and fill, reject imports, WASI, start sections, passive segments, unsupported features and missing or excessive table maxima. Reject `table.grow` even with a small declared maximum. Verify timeout, memory and output failures. Rerun v1 regressions.
2. **Selected-paper export.** Verify one added format alongside the seven built-ins, input order and one host-controlled write. Reject duplicate, missing, stale or out-of-scope selections and a copied Classic request lacking trusted React context. Unload during dispatch and cancel during the picker. Check for stale writes, duplicate registration and attempted access to files, network, models, MCP or storage.
3. **Distribution.** For each source, verify bootstrap, first publication, update, expiry without a release, unavailable CI, rotation, revocation, recovery and rejection of a neighboring namespace. Distinguish delisting from revocation. Reject top-level substitution for a delegated author, rollback, mixed metadata, tampered bytes and unauthorized private fetches. Confirm scheduled renewal and end-to-end Ed25519 verification with the proposed template. Record manual interventions for each operator.
4. **Local debugging.** Verify explicit local loading, visible unsigned status, changed bytes, identity collisions, session teardown and the absence of an unsigned fallback on signature failure. Confirm identical isolation and no transfer of trust.

### Independent later checks

- **Model.** Reject revoked handles, substituted routes and unknown pricing. Force retryable failures across multiple configured members and keys. Count actual outbound attempts and inspect the token cap sent to each adapter. Verify reservation, cancellation and reconciliation.
- **Records.** Test isolation, duplicate and conflicting operation IDs, concurrent revisions, quotas, interrupted migrations, reinstall and export with the guest absent.
- **TinyGo compatibility.** Revisit the 45-parameter signature and bounded initialization independently. No change to the v2.0 signature limit or initializer policy follows from the size results.

## Open questions

Which signed representation will carry explicit revocations? Which TUF client and signing backend pass the full Ed25519 and recovery tests for all three sources? Which Rust toolchain versions pass the restricted profile on both desktop platforms? The local measurements cover one macOS machine. These questions remain open for implementation verification. This proposal authorizes no production, UI or deployment change.
