# ADR-0008: Run provider adapters and routing in the Sci-Station Go host

## Status

Accepted. Issue #75 records the architecture for Epic #82. Provider integration and usage accounting are implementation work for #76 and #77. [RFC-0006](../rfcs/RFC-0006-embedded-magpie-core.md)

## Context

Today the gateway reads a standalone Magpie catalog over loopback and can select Responses or Chat Completions for those models. Direct profiles support Chat Completions with automatic reasoning effort. The gateway parses usage in provider replies, but its public generation call returns the answer text. Researchers need to select native models in a fresh desktop installation and recover the usage of a multi-seat discussion after reopening it. [Gateway](../../internal/gateway/gateway.go) · [Direct provider](https://github.com/Funyday-k/Sci-Station/blob/bd897682ae8e41b625395f7494c7ebceb36dae35/internal/gateway/compatible.go)

## Decision

- **Embed selected Go code.** Adapt the audited protocol encoders, stream decoders, model capabilities, reasoning efforts and pricing arithmetic from `yetone/magpie` at `4716a77ff9f8e6bd7ff64780f81674de0fee805e`. The host calls the router in process. It selects a configured OpenAI Responses or Chat, Anthropic Messages, Gemini, DeepSeek, local Ollama/vLLM or custom compatible endpoint for each attempt. Fallback uses explicitly configured candidates and stops once output is committed. [Package audit](../rfcs/RFC-0006-embedded-magpie-core.md#source-audit-and-ownership)
- **Keep credentials and destination authority in Sci-Station.** Persist only public profile metadata and opaque key-slot IDs. Resolve saved secrets through macOS Keychain or Windows Credential Manager for the active workspace, profile, endpoint and slot. Use trusted desktop write-only controls, redacted diagnostics, HTTPS for remote traffic and HTTP only on loopback. Standalone Magpie is a separately selected outbound loopback client, disabled by default. CLI mutation, cloud sync, daemons, telemetry export, push, LAN/browser sharing and third-party runtimes stay outside the embedded service. [Credential and network boundary](../rfcs/RFC-0006-embedded-magpie-core.md#credential-and-network-boundary)
- **Use one canonical provider format.** #76 introduced v2 profiles and a temporary v1 reader. #107 retired the reader. Metadata edits remain atomic and keep the v2 OS credential bindings. This pre-1.0 transition requires no parallel prototype writer. A future schema or endpoint change must preserve the recovery and credential boundaries. [Profile schema](../rfcs/RFC-0006-embedded-magpie-core.md#provider-profiles-and-outbound-calls) · [Recovery](../rfcs/RFC-0006-embedded-magpie-core.md#compatibility-migration-and-recovery)
- **Let the meeting own usage and budgets.** #76 returns usage evidence for every dispatched attempt, including failed fallbacks. #77 normalizes it and attaches optional versioned usage to session turns and rounds. Preserve reported counts, missing measurements and cost provenance. Cache tokens and reasoning each contribute once to the total. Price estimates use a versioned offline table. Continuous Progress settles in-flight work and pauses at the next scheduling boundary for host confirmation. [Usage contract](../rfcs/RFC-0006-embedded-magpie-core.md#usage-contract)

## Alternatives

Requiring a separate Magpie installation preserves its full feature set at the cost of a second setup for every researcher. Bundling its entire server brings a listener, a second credential authority and plugin lifecycle into the desktop app. A completely new adapter for each protocol duplicates tested wire mappings. Selective adaptation confines the upstream dependency to the behavior the workstation uses. [RFC alternatives](../rfcs/RFC-0006-embedded-magpie-core.md#alternatives-and-tradeoffs)

## Consequences

Sci-Station will maintain the extracted codecs and review upstream fixes against its own fixtures. The first source adaptation must retain `Copyright (c) 2026 yetone` and the complete upstream MIT notice in the repository license and both packaged distributions. A workspace copy carries only non-secret configuration. Moving it to a different credential scope requires re-entry. Historical sessions without usage will continue to open with the missing measurements identified. [Source and distribution notices](../rfcs/RFC-0006-embedded-magpie-core.md#source-and-distribution-notices) · [Versioning policy](../VERSIONING.md)

## Validation

#76 must exercise native protocols, authorized fallback, cancellation, vision, key binding and bridge opt-in using isolated fixtures, then verify the vault and installed notice on each OS. Extend `TestProviderKeyUpdateChecksExpectedEndpoint` and `TestGatewayImageFallbackIsExplicitAndSelective` when introducing the new routes. #77 must show single counting across stream updates and retries, old-session loading, unpriced calls and restart-safe budget pause/resume. Extend `TestContinuousPauseDuringReviewCanResumeWithoutRepeatingRound` for that boundary. Both issues require mockup sign-off and native UI checks. Withdraw an implementation that crosses a trust boundary, loses data or starts another round past a saved pause. [Provider tests](../../internal/desktop/provider_profiles_test.go) · [Image tests](../../internal/gateway/gateway_images_test.go) · [Scheduler tests](../../internal/meeting/continuous_lifecycle_test.go) · [Rollout and rollback criteria](../rfcs/RFC-0006-embedded-magpie-core.md#validation-and-rollout)

## References

- Design and roadmap. Issue #75 <https://github.com/Funyday-k/Sci-Station/issues/75> · Epic #82 <https://github.com/Funyday-k/Sci-Station/issues/82>
- Implementation. Providers and Settings #76 <https://github.com/Funyday-k/Sci-Station/issues/76> · Usage, budgets and presentation #77 <https://github.com/Funyday-k/Sci-Station/issues/77>
- [Workstation host decision](ADR-0004-roundtable-workstation.md) · [Native platform adapters](ADR-0007-windows-desktop-release.md) · [Pinned Magpie reference](../archive/magpie-ui.md)
