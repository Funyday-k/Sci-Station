<img src="web/static/roundtable-mark.png" alt="Sci-Station 标志" width="88" height="88">

# Sci-Station

读论文、记笔记、开 AI 圆桌的本地科研工作台。

> 当前版本：0.1.0-beta
>
> Beta 测试版 · Apple Silicon Mac · macOS 15 或更新版本

[下载安装（GitHub Releases）](https://github.com/Funyday-k/Sci-Station/releases) · [反馈问题（GitHub Issues）](https://github.com/Funyday-k/Sci-Station/issues)

在发布页选择 `v0.1.0-beta`，下载 DMG 或 ZIP，将 `Sci-Station.app` 放入「应用程序」。Beta 安装包采用 ad-hoc 签名，首次打开可能需要在 macOS 中批准。 [首次打开说明](docs/DEVELOPER.md#package-and-install)

[中文教程](docs/TUTORIAL.zh-CN.md) · [English](docs/README.en.md)

## 从源码运行

安装 Go 1.26 和 Xcode Command Line Tools 后，在仓库根目录执行

```sh
make run
```

## 源码目录

[启动入口](cmd/sci-station/) · [桌面宿主](internal/desktop/) · [科研服务](internal/research/) · [界面资源](web/static/)

[开发指南](docs/DEVELOPER.md) · [工作区与恢复](docs/workspaces.md) · [贡献指南](CONTRIBUTING.md) · [MIT 许可](LICENSE)
