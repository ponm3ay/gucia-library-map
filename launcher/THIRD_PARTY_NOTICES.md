# 本地启动器 · 第三方组件声明

本地启动器（`src/`、`scripts/`、`assets/icon.svg` 等）是独立于上游地图的 MIT 授权代码。它随包附带、引用或打包了以下第三方组件：

| 组件 | 版本 / 文件 | 许可 | 用途与位置 |
| --- | --- | --- | --- |
| Electron | 45.8.2 | MIT | 桌面运行时；安装后的许可文本位于 `%LOCALAPPDATA%\Programs\GuciaLibrary\LICENSE.electron.txt`，Chromium 相关声明见同目录 `LICENSES.chromium.html` |
| Chromium | Electron 内置 | BSD 风格及各自组件许可 | 渲染启动器界面；完整许可见 Electron 分发包 |
| Inter（variable） | `@fontsource-variable/inter` 6.0.0，`inter-latin-wght-normal.woff2` | SIL Open Font License 1.1 | 启动器拉丁字体与数字；许可全文见 `licenses\Inter-LICENSE.txt` |
| Noto Serif SC（600） | `@fontsource/noto-serif-sc` 6.0.0，中文分片子集 | SIL Open Font License 1.1 | 封面与标题的中文衬线字体；许可见 `licenses\NotoSerifSC-LICENSE.txt`，字体在 `src\renderer\assets\fonts\noto-serif-sc\` |
| Cormorant Garamond（500 italic） | `@fontsource/cormorant-garamond` 6.0.0，Latin 子集 | SIL Open Font License 1.1 | 封面手写体“Gucia Library”；许可见 `licenses\CormorantGaramond-LICENSE.txt` |
| Leaflet | 随上游 `app\assets\vendor\leaflet` 附带 | BSD-2-Clause | 地图交互库，未修改；声明见 `app\THIRD_PARTY_NOTICES.md` 与 `app\assets\vendor` |

## 说明

- 字体包只用于让界面离线可用；以上许可文本放在 `launcher\licenses\`，并通过 `electron-builder.yml` 的 `files` 列表随 `app.asar` 一起安装。Electron/Chromium 的完整许可文本位于安装目录中可执行文件所在目录。
- 开发、构建与测试阶段使用 `electron-builder`、NSIS、`playwright-core`、`sharp`、`png-to-ico` 及 Fontsource 包；它们不会作为 Node 依赖打进 `app.asar`，其许可随各自软件包分发。安装包的引导程序由 NSIS 生成，Electron 运行时许可文本随安装目录一并提供。
- 上游 Gucia Library 地图的代码、数据、点位截图、音频、视频、角色图、游戏名称与标志等，不在本地启动器的 MIT 许可范围内。其许可与第三方声明以 `app\LICENSE`、`app\README.md`、`app\THIRD_PARTY_NOTICES.md` 为准。
- 本启动器没有修改上游文件。`app` 文件夹完整来自官方 Release `v1.0.3` 的 `Gucia-Library-v1.0.3-Web.zip`，SHA-256 记录在根目录 `deployment.json` 中。

[![powered by dsh](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
