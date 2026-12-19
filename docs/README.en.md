# Sci-Station

> Current version: 0.2.0
>
> Apple Silicon Mac with macOS 15 or later, and Windows 11 x64

[Download and install (GitHub Releases)](https://github.com/Funyday-k/Sci-Station/releases) · [Report an issue (GitHub Issues)](https://github.com/Funyday-k/Sci-Station/issues)

Sci-Station is a local-first research workstation. Its Go/Wails desktop app brings together a shared paper library, PDF reading, project Wiki and materials, tasks, AI Lab, and a multi-seat Roundtable. Papers, notes, tasks, and meeting history live in a research workspace you choose. You can grant individual projects access to their existing folders.

[中文](../README.md) · [macOS tutorial](TUTORIAL.md)

## Get started

Select the [v0.2.0 prerelease](https://github.com/Funyday-k/Sci-Station/releases/tag/v0.2.0) on GitHub Releases and choose the package for your system.

- **macOS** Download the DMG or ZIP and move `Sci-Station.app` to Applications. The app uses ad-hoc signing. macOS may ask you to approve the app on first launch. [First-launch instructions](DEVELOPER.md#macos)
- **Windows 11 x64** Extract the `windows-amd64` ZIP and run `Sci-Station.exe`, or use the matching `setup.exe` when available. The desktop window uses Microsoft Edge WebView2.

Use **Workspace → Create Workspace** and select an empty folder. You can reopen it from the same menu. Create a project, import a PDF into the library, and add the paper to the project. On macOS, select a passage in the reader to save an annotation or send it to a project Roundtable.

If you are switching from an older app, start a new workspace and keep your original research and backups. [Workspace and recovery guide](workspaces.md)

## What you can do

- In Chat, Roundtable or a prompt interview, open the model menu and choose a vendor. Use the star next to a model to save that exact route in **Favorites** for this workspace. Selecting a star leaves the conversation model unchanged.
- Share a paper and its PDF across projects, with separate project membership, pins, order, and core-paper status. Organize the library with collections and tags and export citations.
- Keep project notes, Wiki links, citation graphs and working files together. Grant and revoke access to external project folders from project settings.
- Link tasks to projects and papers. Run literature searches, review recorded candidates, or import a daily recommendation feed.
- Use either a single run in AI Lab or a multi-seat discussion in Roundtable with source excerpts. Review a proposed note or task before saving it. A supported local CLI can request file-edit approval through Roundtable and carries out the permitted edit itself.

PDFKit passage selection, page annotations, OCR and local PDF conversion are macOS features. Apple Calendar and Reminders integrations are also specific to macOS. Optional model connections use a local Magpie gateway or a configured direct provider. On macOS, the app can store direct-provider keys and the optional MinerU token in Keychain. Network imports, arXiv discovery and external services connect when invoked. [macOS tutorial](TUTORIAL.md)

## Contribute

- To build and open the macOS app from source, install Go 1.26 and Xcode Command Line Tools, then run `make run` from the repository root.
- [`cmd/sci-station`](../cmd/sci-station/) starts the app. [`internal/desktop`](../internal/desktop/) implements the desktop host and API, [`web/static`](../web/static/) contains the embedded frontend, and [`internal/research`](../internal/research/) owns research records.
- [Developer guide](DEVELOPER.md) for architecture, builds and tests.
- [Contributing](../CONTRIBUTING.md) and [repository governance](GOVERNANCE.md) for review and release policy.
- [Changelog](../CHANGELOG.md) for current changes and release history.
- [Security policy](../SECURITY.md) for private reporting.

Sci-Station uses the [MIT License](../LICENSE). See [brand assets](brand-assets.md) for third-party artwork provenance.
