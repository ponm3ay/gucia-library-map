# Gucia Library · Windows 桌面启动器与安装包

![Gucia Library Windows 启动器主界面](docs/screenshots/launcher-home.png)

这是 [Gucia Library · 白银之城全收集地图](https://github.com/Mercynuonuo/gucia-library-map) 的第三方 Windows 桌面封装，发布在 fork `ponm3ay/gucia-library-map`。**地图原作者是五号（Hyperlayer）**，本 fork 保留上游全部提交历史和原版地图文件，只额外增加了本地启动器源码（[`launcher/`](launcher/)）、文档与安装包 Release，不修改地图内容，也不代表原作者发布或背书。

| 原作者 / 相关链接 | 地址 |
| --- | --- |
| 五号（Hyperlayer）· GitHub | <https://github.com/Mercynuonuo> |
| 五号（Hyperlayer）· B站 | <https://space.bilibili.com/544927780> |
| 地图项目仓库（上游） | <https://github.com/Mercynuonuo/gucia-library-map> |
| 在线网页 | <https://gucia-library.pages.dev/> |

启动器主界面的三张资源卡与「使用说明」弹窗都提供上述链接，帮助访客直接找到原作者。

---

## 下载安装

从本 fork 的 [Releases](https://github.com/ponm3ay/gucia-library-map/releases/latest) 下载：

- 安装包：[GuciaLibrary-Setup-1.1.0.exe](https://github.com/ponm3ay/gucia-library-map/releases/download/v1.1.0/GuciaLibrary-Setup-1.1.0.exe)
- 校验文件：同页面的 `.sha256` 附件

| 安装包信息 | 值 |
| --- | --- |
| 文件名 | `GuciaLibrary-Setup-1.1.0.exe` |
| 大小 | `335,703,101` 字节（约 320.15 MB） |
| SHA-256 | `b7bbccfc9dfd91d6cb834adc007f3dad8879ec9c36623f22246ae094084c5460` |
| 启动器版本 | `1.1.0` |
| 内置地图版本 | 官方 `v1.0.3`（`dcf0e7e87e89793ce8ba7c2fa4d2e11be8b2d69c`） |
| 系统要求 | Windows 10/11 x64；无需安装 Node.js |
| 许可 | 启动器 MIT；地图代码 MulanPSL-1.0，数据与素材适用各自条款 |

> 上表对应本 fork Release 中由 GitHub Actions 构建并发布的安装包附件，下载页同时提供同名 `.sha256` 文件。

### 安装

1. 双击 `GuciaLibrary-Setup-1.1.0.exe`，按向导安装；默认按当前用户安装到 `%LOCALAPPDATA%\Programs\GuciaLibrary`，无需管理员权限，可以自选目录。
2. 安装器会在桌面与开始菜单创建 **Gucia Library** 快捷方式。
3. 启动后点击 **打开地图**，地图会在默认浏览器中打开（本机实测 Microsoft Edge）。
4. 更新时：从托盘退出旧启动器，运行新版安装包覆盖安装；不要清除浏览器站点数据。
5. 卸载：在 Windows「设置 → 应用 → 已安装的应用」中找到 **Gucia Library · 白银之城本地藏书馆**，或运行安装目录里的 `Uninstall GuciaLibrary.exe`。卸载会删除程序与快捷方式，但不会删除浏览器里的地图进度，也会保留 `%APPDATA%\GuciaLibrary` 下的启动器配置供你自行处理。

静默安装（批量部署用）：

```powershell
.\GuciaLibrary-Setup-1.1.0.exe /S /D=D:\GuciaLibrary
```

`/D=` 必须放在最后，且路径不要加引号。安装包未做代码签名，首次运行可能触发 SmartScreen；请先核对 SHA-256。

---

## 启动器做了什么

- **原作者与在线入口**：原本的本地地址栏不再显示；主界面改为「原作者 GitHub」「原作者 B站」「在线网页」三张资源卡，帮助弹窗里另有项目仓库链接；封面、页脚、帮助、README 与安装包元数据均署名原作者五号（Hyperlayer）。
- **每个玩家自动适配端口**：先尝试记住的端口（首次是 `41731`）。如果被占用，就自动顺延到下一个空闲端口（最多检查后续 32 个；都不可用则让系统分配），并把选中的端口写入本机配置，下次启动继续使用，保持浏览器存档地址稳定。界面会显示「端口 41731 已被占用，已自动改用 41732 并保存」。
- **手动改端口**：在「服务设置」可手动指定；填写的端口不可用时明确报错并回滚到之前的可用端口，不会静默改用别的端口。
- **一键探索**：自动启动本地服务并打开默认浏览器；也可以只启动服务。`Ctrl + Enter` 快速打开地图。
- **托盘驻留**：服务运行时关闭窗口会留在系统托盘（橙色星标），右键可重新打开、打开地图或彻底退出；停止服务后关闭窗口则退出启动器。
- **离线界面**：Inter、Noto Serif SC、Cormorant Garamond 字体与图标全部打包，不依赖外网；暖白纸张 + 深墨星图封面，支持默认 `1080×700` 和最小 `900×600` 窗口。
- **服务安全**：静态服务只监听 `127.0.0.1`，支持 `GET`/`HEAD`、`Range`、`ETag 304`、路径穿越拦截，并复制上游的安全响应头。

| 服务设置 | 使用说明 |
| --- | --- |
| ![服务设置](docs/screenshots/launcher-settings.png) | ![使用说明](docs/screenshots/launcher-help.png) |

更多实机截图：[紧凑窗口](docs/screenshots/launcher-compact.png) · [手动改端口冲突提示](docs/screenshots/launcher-port-error.png) · [真实浏览器里的地图](docs/screenshots/map-home.png)

---

## 进度与数据（重要）

**地图收集进度保存在当前浏览器里，不在启动器目录或安装包里。** 启动器只把地图发给本机浏览器，不会上传进度。

- 浏览器把「协议 + 地址 + 端口」当作一个站点；首次默认是 `http://127.0.0.1:41731/`。
- 新玩家的机器上如果 `41731` 被占用，启动器会自动选用一个空闲端口并保存；之后一直使用这个端口，使该玩家的收集进度保持对应。
- 如果之后保存的端口又被占用，启动器会再次自动切换。旧进度仍属于旧端口那个站点：旧端口可临时空出来时，在旧端口打开地图并「设置 → 进度管理 → 导出进度」，或从已有的 JSON 备份导入到新端口。
- **换电脑、换浏览器、清理浏览器站点数据或改端口前，请先在地图「设置 → 进度管理」导出 JSON 备份**，保存在地图目录之外。不同浏览器或不同端口不会自动共享进度。
- 之前玩过官方在线版或旧地址：属于不同站点，需要先在旧地址导出，再在这里导入。

| 内容 | 位置 |
| --- | --- |
| 启动器配置、日志、Electron 缓存（安装版） | `%APPDATA%\GuciaLibrary`；界面底部「数据目录」会显示实际路径，帮助弹窗可一键打开 |
| 地图本体（安装版） | 安装目录 `resources\gucia-app`，升级时随安装包替换 |
| 地图收集进度 | 默认浏览器的本地站点存储 |
| 开发模式数据 | 项目根目录 `data\`（不提交） |

---

## 从源码构建

需要 Windows x64、Node.js 22+（构建机为 Node 24.21）、Git 和 PowerShell。上游原版地图位于仓库根目录；启动器的 NSIS 构建需要先把官方离线玩家包解压为根目录的 `app\`（该目录不提交）。

```powershell
git clone https://github.com/ponm3ay/gucia-library-map.git
cd gucia-library-map

# 1. 准备地图输入（与上游 Release 完全一致，先校验 SHA-256）
New-Item -ItemType Directory -Force releases | Out-Null
curl.exe -fL --retry 3 -o releases/Gucia-Library-v1.0.3-Web.zip `
  https://github.com/Mercynuonuo/gucia-library-map/releases/download/v1.0.3/Gucia-Library-v1.0.3-Web.zip
(Get-FileHash -Algorithm SHA256 releases/Gucia-Library-v1.0.3-Web.zip).Hash.ToLower()
# 应为 7f875824716a688e6bbbd55391b9baf84bd20ec8a1c97f786c096be4416e56bc
Expand-Archive -LiteralPath releases/Gucia-Library-v1.0.3-Web.zip -DestinationPath releases/.extract -Force
Move-Item -LiteralPath releases/.extract/Gucia-Library-Web -Destination app

# 2. 构建与验证
cd launcher
npm ci
node node_modules/electron/install.js   # Electron 45 按需下载运行时，构建前先准备好
npm test
npm run test:e2e
npm run build                           # 输出 ..\release\GuciaLibrary-Setup-1.1.0.exe
npm run test:e2e:built
npm run test:installer                  # 静默安装到隔离目录 → E2E → 卸载清理
```

- 构建使用 `electron-builder` + NSIS（`oneClick: false`、`perMachine: false`）。所有图标、侧栏位图和安装器资源都由 `npm run build` 从源码生成。
- 仓库还带有 `.github/workflows/build-installer.yml`：在 GitHub 的 Actions 页手动运行 **Build and publish Windows installer**，云端 Windows 运行器会校验官方地图包、重新构建安装包并创建同名 GitHub Release（需要仓库的 Actions 已启用）。
- `launcher/` 是完整启动器源码；`docs/screenshots/` 是实机截图；`deployment.json` 记录上游版本、提交号、SHA-256、作者链接与发布信息。
- `.gitignore` 排除了 `app\`、`release\`、`launcher\node_modules\`、`launcher\build\`、`data\`、`releases\*.zip` 等生成物；GitHub Release 只附带最终安装包，不把 320 MB 二进制塞进 Git 历史。
- 测试用 `GUCIA_DATA_DIR` 把数据隔离在 `data\e2e-runtime`，不读取或污染 `%APPDATA%\GuciaLibrary`。

### 已验证内容

- `npm test`：9 项全部通过（静态服务、MIME、Range、ETag、路径穿越、端口占用、配置读写、自动端口候选回绕）。
- 开发版、`release\win-unpacked`、由安装包真正安装后的程序均通过完整 E2E：
  - 版本 `1.1.0` / 上游 `v1.0.3` / 固定提交号 / 原作者署名 / 外部链接；
  - 本地地址栏与复制入口已移除，三张资源卡的文字、完整 URL 与点击目标正确；
  - 真实 Edge 加载官方地图（底图 6144×4096、首屏标记、无坏图/无 JS 错误/刷新正常）；
  - 启停、仅启动、托盘驻留、退出、手动端口校验与冲突回滚；
  - **自动端口适配**：同时占用 `41731` 和 `41732` 后启动，自动选择 `41733` 并保存，界面提示正常；下一次启动直接复用 `41733`；端口释放后可恢复 `41731`；
  - 默认尺寸与最小 `900×600` 布局不重叠不溢出。
- `npm run test:installer`：静默安装到隔离目录，检查安装后的程序、资源布局、桌面与开始菜单快捷方式，针对安装后的程序跑完整 E2E，再静默卸载并确认快捷方式与安装目录清理干净。
- 官方 `Gucia-Library-v1.0.3-Web.zip` 与发布页 SHA-256 校验一致。

---

## 许可与归属

- **地图原作者 / 版权方**：五号（Hyperlayer）。GitHub：<https://github.com/Mercynuonuo>；B站：<https://space.bilibili.com/544927780>；在线网页：<https://gucia-library.pages.dev/>。
- **地图**：`Copyright (c) 2026 Hyperlayer`。原创程序代码采用 MulanPSL-1.0；点位数据、截图、音频、视频、角色图、游戏名称与标志等素材适用各自条款。详见上游 [`LICENSE`](LICENSE)、[`README.md`](README.md)、[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。本 fork 的包装不主张对地图数据或美术素材的任何额外权利。
- **本地启动器**：源码采用 MIT，见 [`launcher/LICENSE`](launcher/LICENSE)。安装包元数据中的作者栏署名为原作者五号（Hyperlayer）。
- **第三方组件**：Electron / Chromium、Inter、Noto Serif SC、Cormorant Garamond 的声明见 [`launcher/THIRD_PARTY_NOTICES.md`](launcher/THIRD_PARTY_NOTICES.md)；OFL 许可全文位于 `launcher/licenses/`，随安装包一并分发。

[![powered by dsh](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
