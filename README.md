<img src="web/static/roundtable-mark.png" alt="Sci-Station 标志" width="88" height="88">

# Sci-Station

读论文、记笔记、开 AI 圆桌的本地科研工作台。

> 当前版本：0.1.0-beta
>
> Beta 测试版 · Apple Silicon Mac（macOS 15 或更新版本）· Windows 11（x64）

[下载安装（GitHub Releases）](https://github.com/Funyday-k/Sci-Station/releases) · [反馈问题（GitHub Issues）](https://github.com/Funyday-k/Sci-Station/issues)

在发布页选择 `v0.1.0-beta`，按系统下载。

- **macOS** 下载 DMG 或 ZIP，将 `Sci-Station.app` 放入「应用程序」。安装包采用 ad-hoc 签名，首次打开可能需要在系统中批准。 [首次打开说明](docs/DEVELOPER.md#macos)
- **Windows 11 x64** 按发布说明选择 Windows 安装包。首版验收覆盖工作区、项目、文献库、PDF 原件阅读、AI 对话和圆桌。Windows 11 的安装与原生操作仍待实测，两端通过发布检查后同步提供。

PDFKit 的选段批注、OCR 和本地 PDF 转换，以及 Apple 日历和提醒事项连接，属于 macOS 功能。

[macOS 中文教程](docs/TUTORIAL.zh-CN.md) · [English](docs/README.en.md)

## 从源码运行（macOS）

安装 Go 1.26 和 Xcode Command Line Tools 后，在仓库根目录执行

```sh
make run
```

## 源码目录

[启动入口](cmd/sci-station/) · [桌面宿主](internal/desktop/) · [科研服务](internal/research/) · [界面资源](web/static/)

[开发指南](docs/DEVELOPER.md) · [工作区与恢复](docs/workspaces.md) · [贡献指南](CONTRIBUTING.md) · [MIT 许可](LICENSE)
