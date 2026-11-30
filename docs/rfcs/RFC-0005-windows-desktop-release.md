# RFC-0005: Add a Windows desktop Beta and publish both platforms together

- Status: Accepted
- Requirement: [Issue #68](https://github.com/Funyday-k/Sci-Station/issues/68)
- Decision: [ADR-0007](../architecture/ADR-0007-windows-desktop-release.md)

## Problem and acceptance criteria

Extend the desktop Beta to Windows 11 x64 while retaining the Apple Silicon build for macOS 15 and later. The first Windows package must launch a native window, reopen a workspace, navigate projects, import a paper and open its original PDF, and complete basic AI chat and multi-seat Roundtable workflows. The public release must include verified packages, checksums and provenance for both platforms under one tag.

## Proposed design and boundaries

Use the shared Go/Wails host, Go services and embedded frontend. Keep platform-specific lifecycle, file and folder selection, filesystem identity, process handling and protected credential storage behind native adapters. Windows uses the Evergreen WebView2 Runtime. Native callbacks that grant access stay bound to the active workspace window and its trusted origin. Project grants remain scoped to the selected directory and are rechecked for protected operations. [Workstation architecture](../architecture/ADR-0004-roundtable-workstation.md) · [WebView2 Runtime distribution](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)

Original PDF access belongs to the Windows core. PDFKit passage selection, page annotations, OCR and local PDF conversion stay on macOS. EventKit integrations with Apple Calendar and Reminders stay on macOS. Record the Windows launch method and any remaining differences in the release notes using observations from the package being released.

## Alternatives and tradeoffs

1. A native Wails adapter reuses the existing services and interface while adding platform-specific integration and native test coverage.
2. A separate Windows client would require separate implementations of navigation, workspace permissions and release checks.
3. Headless browser access exercises shared services and is useful for development. It leaves the Windows desktop lifecycle and installer outside that workflow.

## Compatibility, migration and recovery

Keep shared workspace records and their versioning policy. Workspace registration, approved filesystem identities and protected credential storage are platform-local. Validate reuse or recovery on a disposable copy. Retain the existing macOS installation, upgrade and rollback checks. [Workspace recovery](../workspaces.md) · [Versioning](../VERSIONING.md)

## Validation and rollout

Exercise packaged native executables against disposable workspaces and local fixtures. Windows evidence covers window lifecycle, workspace and project access, original PDF opening, chat and Roundtable. Record Windows Server CI runs separately from hands-on Windows 11 client evidence. Both platforms' package gates must pass before the single GitHub Release is published. [Release controls](../GOVERNANCE.md#release-controls)
