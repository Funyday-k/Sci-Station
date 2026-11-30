# ADR-0007: Use native desktop adapters and publish one dual-platform release

## Status

Accepted scope for the public Beta. Implementation and platform acceptance evidence are tracked in the release work. [Issue #68](https://github.com/Funyday-k/Sci-Station/issues/68) · [RFC-0005](../rfcs/RFC-0005-windows-desktop-release.md)

## Context

The original workstation decision established a Go/Wails desktop app on macOS with shared research services and a single application-managed permission model. The Beta extends that workstation to Windows 11 x64 and requires simultaneous releases for both platforms. [ADR-0004](ADR-0004-roundtable-workstation.md)

## Decision

- Keep the Go services, application-managed workspace and project grants, and embedded frontend shared. Use WKWebView on macOS and Evergreen WebView2 on Windows.
- Keep file and folder handles, process supervision and credentials behind the appropriate OS adapters. Use protected platform storage for saved secrets. Recheck the current workspace, project and directory grant at the point of access. Bind privileged desktop callbacks to the trusted origin of the active workspace window.
- Include reading original PDFs in the Windows package. Keep the PDFKit text and page tools and EventKit integrations on macOS. Use the shared service interfaces and preserve the existing macOS paths.
- Every published version uses one tag and one release containing the verified macOS arm64 and Windows x64 artifacts, checksums and provenance. Publication depends on both native gates.

## Alternatives

The RFC compares a shared native adapter, a separate Windows client and browser-only delivery. The shared adapter preserves the existing workstation behavior and supports native Windows lifecycle and file handling. [RFC alternatives](../rfcs/RFC-0005-windows-desktop-release.md#alternatives-and-tradeoffs)

## Consequences

Both platform builds use the same public version and release commit. Each OS validates its own installation and workflow evidence. Platform-local credentials and folder grants retain their original security boundary. The macOS release preserves its hardened-runtime signing and installation checks. [Versioning](../VERSIONING.md) · [Release controls](../GOVERNANCE.md#release-controls)

## Validation

Use both packaged apps with isolated workspaces. For Windows, cover native launch and shutdown, reopening the workspace, project and library navigation, opening a local original PDF, and basic chat and Roundtable. Record the exact package, OS and test mode. Windows 11 client validation is pending. [Developer verification](../DEVELOPER.md#verify-a-change)

## References

- [Issue #68](https://github.com/Funyday-k/Sci-Station/issues/68) and [RFC-0005](../rfcs/RFC-0005-windows-desktop-release.md)
- [macOS workstation baseline](ADR-0004-roundtable-workstation.md)
- [WebView2 Runtime distribution](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)
