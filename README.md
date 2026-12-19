<img src="web/static/roundtable-mark.png" alt="Sci-Station 标志" width="88" height="88">

# Sci-Station

读论文、记笔记、开 AI 圆桌的本地科研工作台。

> 当前版本：0.2.0
>
> Apple Silicon Mac（macOS 15 或更新版本）· Windows 11（x64）

[下载安装（GitHub Releases）](https://github.com/Funyday-k/Sci-Station/releases) · [反馈问题（GitHub Issues）](https://github.com/Funyday-k/Sci-Station/issues)

在发布页选择 [v0.2.0 预发布版](https://github.com/Funyday-k/Sci-Station/releases/tag/v0.2.0)，按系统下载。

- **macOS** 下载 DMG 或 ZIP，将 `Sci-Station.app` 放入「应用程序」。安装包采用 ad-hoc 签名，首次打开可能需要在系统中批准。 [首次打开说明](docs/DEVELOPER.md#macos)
- **Windows 11 x64** 解压名称含 `windows-amd64` 的 ZIP，双击 `Sci-Station.exe`。若使用安装程序，选择同版本的 `setup.exe`。首次启动需要 Microsoft Edge WebView2。

PDFKit 的选段批注、OCR 和本地 PDF 转换，以及 Apple 日历和提醒事项连接，属于 macOS 功能。

在聊天、圆桌席位或提示词访谈中打开模型菜单，左侧可按厂商筛选。点模型右侧的星标即可收藏这个来源，当前模型保持不变。同一工作区的三个入口共用收藏。

[macOS 中文教程](docs/TUTORIAL.zh-CN.md) · [English](docs/README.en.md)

## 从源码运行（macOS）

安装 Go 1.26 和 Xcode Command Line Tools 后，在仓库根目录执行

```sh
make run
```

## 源码目录

[启动入口](cmd/sci-station/) · [桌面宿主](internal/desktop/) · [科研服务](internal/research/) · [界面资源](web/static/)

[开发指南](docs/DEVELOPER.md) · [工作区与恢复](docs/workspaces.md) · [贡献指南](CONTRIBUTING.md) · [MIT 许可](LICENSE)
