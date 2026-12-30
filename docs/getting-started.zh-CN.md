# Open Skydive 快速上手指南

[English](getting-started.md) · [下载 v0.7.0](../README.zh-CN.md#download) · [从源码运行](../README.zh-CN.md#build) · [v0.7.0 版本说明](releases/v0.7.0.md) · [MCP 指南](mcp.md)

> 本指南适用于 [Open Skydive v0.7.0](../README.zh-CN.md#download)——面向 macOS、Windows 与 Linux 的 `448 × 42` Spotlight 桌面悬浮栏架构。

---

## 1. 首次启动三步上手

三平台桌面安装包均已内置 Electron、原生键鼠驱动与 `134 MB` Apache-2.0 中英文离线流式语音识别引擎，无需另装 Node.js 或 Python。如想免安装先行体验三步引导向导与 Spotlight 悬浮栏交互，可直接在浏览器打开[在线界面预览](https://valen-team.github.io/open-skydive/demo/?lang=zh)或单文件 [`open-skydive.html`](https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/open-skydive.html)。

### 第 1 步 · 开启桌面系统权限

- **macOS（Apple 芯片）** · 按启动向导第 1 步在 **系统设置 → 隐私与安全性** 中开启**录屏**与**辅助功能**权限（[首次启动说明](packaging.md#macos-first-launch)）。若习惯打字操作，麦克风权限可按需跳过。
- **Windows（x64）** · 安装在当前普通用户目录（`%LOCALAPPDATA%\Programs\Open Skydive`），操作目标请使用普通权限窗口。SignPath 证书审核期间 v0.7.0 安装包暂未签名，安装前请先核对 [SHA-256 校验和](packaging.md#install-open-skydive-070)。
- **Linux（x64）** · 完整键鼠控制推荐使用 **X11** 会话（需 `libX11` 与 `libXtst`）；Wayland 门户会话说明见下文 [Linux 桌面与 Wayland](#linux)。

<a id="model-setup"></a>

### 第 2 步 · 连接视觉模型（或仅使用本地离线能力）

内置离线语音识别、常见应用与高频站点秒开、滚动翻页、`1–48` 号控件编号与网格定位均在本地离线完成，无需账号或密钥。如需跨应用执行开放式视觉任务，可任选以下方式连接：

- **云端 API 服务商** · 原生支持 **Google Gemini**、**OpenAI**、**Anthropic**、**DeepSeek**、**Moonshot（Kimi）**、**Z.ai（GLM）**、**ByteDance（Doubao）** 与 **OpenRouter**。填入 API 密钥（勾选记住时由系统钥匙串加密保存）并点击**测试连接**。
- **本机视觉服务（`127.0.0.1`）** · 点击**检测本机模型**即可只读探测本机 **Ollama**（`127.0.0.1:11434`）与 **LM Studio**（`127.0.0.1:1234`），不经代理、不跟随重定向、也不自动下载模型。连接本机回环地址时，画面与指令不出本机。
- **第三方自定义网关** · 支持切换 **Chat Completions**（`/v1/chat/completions`）、**Responses**（`/v1/responses`）与 **Anthropic Messages**（`/v1/messages`）三种协议，填写服务地址、模型 ID 与密钥（非本机/内网地址须使用 HTTPS；回环地址支持空密钥）。
- **CLI 账号免密登录** · 切换到 **CLI 账号免密登录**，直接复用本机已登录的 **Codex CLI**、**Claude Code**、**Antigravity CLI** 或 **OpenCode** 会话，无需填写 API Key（规划会话以只读隔离模式运行，自动拦截外部 CLI 工具调用）。

**“测试连接”会发送什么？** 视觉测试使用内置蓝方块图片和固定提示词。使用第三方 Chat Completions 服务时，应用还会检查能否读懂模型给出的操作指令。如果提示模型可能不支持桌面操作，请尝试其他模型。测试**不会截取桌面或执行动作**。从源码运行时，也可将 [`.env.example`](../.env.example) 复制为 `.env` 配置默认启动参数（应用内已保存的连接优先）。

### 第 3 步 · 呼出 Spotlight 悬浮栏并控制共享范围

- **唤出 / 收起** · 按 <kbd>Ctrl</kbd>+<kbd>Space</kbd>（Windows 默认 <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd>）唤出或收起 `448 × 42` Spotlight 悬浮栏。多显示器环境下悬浮栏自动跟随鼠标所在的活跃屏幕，仅在思考执行、接管确认或回执时于下方展开紧凑的第二行状态胶囊。
- **按需框选工作区** · 需要限定模型可见与可点击范围时，随时在系统托盘菜单点击**框选工作区…**，只共享指定窗口或局部矩形。
- **收起即零采集** · 连按两次 <kbd>Esc</kbd>（或通过托盘隐藏）收起至托盘后，**立即释放录屏、透明遮罩与麦克风**，后台零静默采集。

---

<a id="approval"></a>

## 2. 三档内联权限、随时接管与暂停态直连追问

在 Spotlight 悬浮栏上可随时一键切换三种协作模式：

| 权限档位 | 行为说明 |
| --- | --- |
| **自动执行**（默认） | 自动执行低风险常规操作，仅敏感操作前暂停确认；每次点击前先在透明穿透层由蓝色虚拟指针瞄准落点。 |
| **每步确认** | 每次真实点击、拖拽、文本输入与按键前均暂停并请求人工确认。 |
| **仅做指引** | 仅在屏幕透明覆盖层上画圈标注目标位置，绝不移动系统鼠标或发送键盘输入。 |

在 Windows 10 版本 2004 及更新系统上，Open Skydive 在本地检查画面变化时可以持续显示「待确认」标注。如果系统无法将标注排除在截图之外，标注可能在每次检查时短暂消失。

**跨档位硬安全底线。** 无论处于哪一档（包括**自动执行**与工作流重放），涉及付款、删除、公开发布、系统权限弹窗、终端命令、高危快捷键以及密码/敏感输入框的操作，**始终强制暂停并要求你明确批准**。

<a id="recovery"></a>

### 瞬间接管与暂停态直连追问

1. **随时打断** · 执行过程中按一次 <kbd>Esc</kbd>（或在开启移动鼠标接管时晃动鼠标），即可立即中断当前动作并拿回光标控制权。
2. **在暂停栏直接追问或改口** · 暂停状态下无需重头再来，直接在 Spotlight 输入框内提问（如 `刚才点了哪里？`）或下达修正指令（如 `标题保留不变，把时间改选到晚场`）。助手会重新观察最新画面后再规划下一步；常见应用与高频站点指令也会直接在本地响应。
3. **Windows 输入中断补写** · 在 Windows 支持的文本框中中断输入后的前缀核验与剩余文本补写说明，详见 [Windows 输入中断恢复](windows-input-verifier.zh-CN.md)。

---

<a id="tray"></a>

## 3. 本机离线语音、快捷定位与 `/` 工作流重放

### 100% 本机离线语音包

麦克风音频全程留在本机，绝不上传云端：

- **默认内置包（`134 MB`，Apache-2.0）** · 中英文流式 Zipformer 语音识别（`zh`、`en`），三平台桌面安装包开箱即用。
- **可选 Qwen3-ASR 0.6B + VAD（`838 MB`，Apache-2.0）** · 高精度离线识别包（支持 `auto`、`zh`、`en`、`hi`、`pl`），内置 Silero VAD 预录缓冲与拼音热词。
- **可选多语言 Whisper Base + VAD（`198 MB`，MIT）** · 基于 VAD 分段的离线多语言识别包，扩展支持 `pt`、`bn`、`hi`、`pl` 与 `auto`。

可选语音包可在 **⚙ 设置 → 语言与语音** 内按需下载（自动校验 SHA-256），也可通过自带 `install-voice` 启动脚本、`tools/voice-install.mjs` 或 `SKYDIVE_ASR_DIR` 离线部署本地模型（详见[语音包与离线安装说明](packaging.md#optional-speech-pack)）。如需关闭待命时的本地语音预热，可在启动环境设置 `SKYDIVE_SPEECH_WARMUP=0`。

### 快捷键、本地定位与 `/` 工作流

内置离线语音识别、常见应用与高频站点秒开、滚动翻页、`1–48` 号控件编号与网格定位均在本地执行：

| 功能 | 默认快捷键 / 用法 |
| --- | --- |
| **唤出 / 收起悬浮栏** | macOS 与 Linux 默认 <kbd>Ctrl</kbd>+<kbd>Space</kbd> · Windows 默认 <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd>（可在 **⚙ 设置** 自定义）。 |
| **全局按住说话** | macOS 与 Linux X11 按住 <kbd>Cmd/Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> · Windows 按住 <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd>，在任意应用内不抢焦点说话，松开即提交。 |
| **紧急停止 / 收起回托盘** | 按一次 <kbd>Esc</kbd> 立即中断当前动作；连按两次 <kbd>Esc</kbd> 收起悬浮栏并释放全部采集。 |
| **离线控件编号（`1–48`）** | 输入或说出 `显示编号` / `show numbers`（需开启本机辅助功能控件读取），为最多 `48` 个可见交互控件标号并按编号离线点击。 |
| **递归网格定位** | 输入或说出 `显示网格` / `show grid`，用 `1`–`9` 逐级缩小范围（如 `网格 537` / `grid 537`），蓝色指针预览落点后用 `网格点击` / `grid click` 确认点击（`隐藏网格` / `hide grid` 或按 <kbd>Esc</kbd> 关闭）。 |
| **一键保存与 `/` 重放工作流** | 任务完成后点击状态胶囊上的**存为工作流**，自动提取带 `{{参数}}` 的复用模板；随时在输入框键入 `/` 即可选择工作流填参重放或删除。 |
| **开机自启与版本更新** | 在 **⚙ 设置 → 通用** 中可开关**开机自启**，并一键检查与安装新版本。 |
| **多语言界面** | 在 **⚙ 设置** 中即时切换**中文**、**English**、**Español** 与 **Português**。 |

<a id="demos"></a>

从源码检出目录复现语音示例口令与练习文稿/表格时，可参考 [`examples/voice-commands.md`](examples/voice-commands.md)。

---

## 4. 本地 MCP 服务、Linux 会话与常见问题

### 本地视觉与 OCR MCP 服务（`stdio`）

**v0.7.0** 需要用 **Node.js 22.12+** 从源码目录启动独立 MCP 服务，供 Claude Code、Codex、Cursor 或 OpenCode 使用本机 Tesseract OCR 和可选的 Valen 视觉核验。安装包和从源码启动的桌面应用都已移除 MCP 桌面桥、`--skydive-mcp` 启动参数和自动发现开关。

**独立服务可能截取整个屏幕**，不受桌面应用选区限制。只想分享局部时，请先裁剪图片，再通过 `image_path` 传入文件。在仓库根目录运行以下命令可查看权限并预览客户端配置。

```sh
node desktop/mcp.mjs --status
node desktop/mcp.mjs --print-config claude   # 或 codex | cursor | opencode
```

`permissions.observe` 默认为 `standalone-full-screen`。如需禁止独立服务截屏，请在 MCP 服务进程的环境中设置 `SKYDIVE_MCP_BRIDGE_ONLY=1`，再用 `--status` 确认该字段为 `blocked-bridge-unavailable`。完整配置见 [MCP 说明](mcp.md) 与 [客户端配置 Skill](../skills/open-skydive/SKILL.md)。

<a id="linux"></a>

### Linux 桌面与打包

- **X11（推荐）** · 配合 `libX11` 与 `libXtst` 支持完整指针与键盘控制。Debian / Ubuntu 可安装 `.deb` 包（`sudo apt install ./open-skydive_0.7.0_amd64.deb`），其他发行版可解压[便携包 `.tar.gz`](packaging.md#portable-linux)。
- **Wayland** · 通过 XDG Desktop Portal 工作（需 `Python 3`、`PyGObject` 及 GStreamer PipeWire 插件）。默认仅申请 `ScreenCast` 用于**仅做指引**标注（设置 `SKYDIVE_WAYLAND_PORTAL=0` 可关闭门户且不回退 XWayland）。如需指针点击或滚动，请切换到**每步确认**，按提示完成系统急停快捷键校验（建议 `Ctrl+Alt+Shift+X`），并在系统门户弹窗中选择整块对应显示器；Wayland 下不支持键盘输入、光标归位与移动鼠标接管。
- **AppImage（从源码构建）** · 在已安装 `appimagetool`（位于 `PATH` 或通过 `APPIMAGETOOL` 指定）的 Linux x64 源码目录中，执行 `npm ci && npx install-electron` 后运行 `npm run package:linux -- --appimage`。

<a id="source-capabilities"></a>

### 数据去向与跨平台支持总览

| 连接 / 能力模块 | 留在本机的数据 | 发往外部的数据 |
| --- | --- | --- |
| **内置离线语音、本地指令、`1–48` 编号与网格定位** | 麦克风音频、离线转写、辅助功能命中核验与本机 Tesseract OCR | **无** |
| **本机视觉模型（`127.0.0.1` Ollama / LM Studio）** | 连接本机回环地址时的全部截图、提示词与动作 | **无** |
| **CLI 账号免密登录（`Codex` · `Claude Code` · `Antigravity` · `OpenCode`）** | 登录凭据由各 CLI 在本机管理；自动禁用外部 CLI 工具执行 | 当前共享屏幕/选区截图与任务上下文走你已登录的 CLI 会话 |
| **云端 API 与第三方网关** | 系统钥匙串加密保存的密钥（勾选记住时） | 仅将当前共享屏幕/选区截图、指令与近期步骤发给你所选的接口 |
| **本地 `stdio` MCP（`desktop/mcp.mjs`）** | `skydive_observe` 将图片和可选的本机 OCR 结果返回给客户端 | `skydive_locate`、`skydive_decide`、`skydive_verify` 默认将提示词和输入的图片发往 Valen。可通过 `VALEN_API_URL` 指向本地服务。 |

| 平台 | 桌面控制能力 | 离线语音（内置 `134 MB`） | 11 家 API/本机服务商 + 4 款 CLI 免密登录 | 安装与分发形态 |
| --- | --- | --- | --- | --- |
| **macOS（Apple 芯片）** | 完整支持（录屏 + 辅助功能） | 内置 + 可选扩展包 | 完整支持 | 已签名并经 Apple 公证的 `.dmg` / `.pkg` |
| **Windows（x64）** | 完整支持（普通权限窗口） | 内置 + 可选扩展包 | 完整支持 | 当前用户安装 `.exe`（暂未签名，请校验 SHA-256） |
| **Linux（X11 x64）** | 完整支持（`libX11` + `libXtst`） | 内置 + 可选扩展包 | 完整支持 | `.deb`、便携包 `.tar.gz`、源码构建 AppImage |
| **Linux（Wayland x64）** | 屏幕标注 + 门户指针/滚动（无键入） | 内置 + 可选扩展包 | 完整支持 | `.deb`、便携包 `.tar.gz` |
| **浏览器界面预览** | 仅界面交互预览 | 界面模拟 | 界面预览 | 在线预览页与单文件 `open-skydive.html` |

### 常见问题排查

- **目标窗口无响应** · macOS 请在“隐私与安全性”中确认已授予**录屏**与**辅助功能**权限（覆盖安装后若权限缓存未刷新，可先关再开一次）；Windows 请确认目标窗口未以管理员权限运行；Linux 请检查当前是 X11 还是 [Wayland](#linux) 会话。
- **测试连接时本机模型被拒绝** · 本机 Ollama / LM Studio 模型必须支持视觉图片输入并通过内置蓝方块探测校验，纯文本模型会被拒绝。
- **macOS 终端能运行 CLI，但应用内提示找不到** · 按 `⌘Q` 完全退出 Open Skydive，在能正常运行该 CLI 的终端中执行以下命令启动应用以继承 `PATH`：
  ```sh
  open -a "Open Skydive" --env "PATH=$PATH"
  ```
  （若 Codex 安装在自定义路径，也可附加 `--env "SKYDIVE_CODEX_PATH=$(command -v codex)"`。）
- **密集界面落点偏移** · 通过托盘菜单**框选工作区…**缩小共享范围（保留目标周围文字标签），或输入 `显示编号` 直接按无障碍控件编号点击。
- **可选语音包下载较慢** · 启动前设置 `SKYDIVE_GITHUB_MIRRORS=auto` 启用镜像测速，或按[语音包离线安装说明](packaging.md#optional-speech-pack)通过 `install-voice` / `tools/voice-install.mjs` 离线安装已校验 SHA-256 的 `.tar.bz2` 归档。
- **反馈实机测试** · 欢迎参考[设备测试报告模板](device-report.zh-CN.md)提交真机验证记录。
