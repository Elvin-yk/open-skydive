<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/wordmark-dark.svg">
    <img src="docs/media/wordmark.svg" width="288" alt="Open Skydive">
  </picture>
</p>

<h3 align="center">随时可接管的开源桌面 AI 助手 · macOS、Windows 与 Linux</h3>

<p align="center">
  一键呼出极简 Spotlight 悬浮栏，动口或打字跨应用协作——蓝色虚拟指针先瞄准再点击，轻按 <kbd>Esc</kbd> 瞬间拿回控制权。
</p>

<p align="center">
  <a href="https://github.com/Valen-Team/open-skydive/releases/tag/v0.7.0"><img src="https://img.shields.io/badge/%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC-v0.7.0-3964FE?style=flat" alt="v0.7.0"></a>
  <img src="https://img.shields.io/badge/macOS-Apple%20%E8%8A%AF%E7%89%87%20%C2%B7%20Apple%20%E5%85%AC%E8%AF%81-34C759?logo=apple&amp;logoColor=white" alt="macOS Apple 芯片已公证">
  <img src="https://img.shields.io/badge/Windows-x64-0078D4" alt="Windows x64">
  <img src="https://img.shields.io/badge/Linux-X11%20%7C%20Wayland-E95420?logo=linux&amp;logoColor=white" alt="Linux X11 | Wayland">
  <a href="https://github.com/Valen-Team/open-skydive/actions/workflows/ci.yml"><img src="https://github.com/Valen-Team/open-skydive/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-555555" alt="Apache 2.0"></a>
</p>

<p align="center">
  <a href="https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/Open-Skydive-0.7.0-mac-arm64.dmg"><img src="https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD-macOS%20DMG-0A84FF?style=for-the-badge&amp;logo=apple&amp;logoColor=white" height="44" alt="下载 macOS DMG"></a>
  <a href="https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/Open-Skydive-0.7.0-windows-x64.exe"><img src="https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD-Windows%20EXE-0078D4?style=for-the-badge" height="44" alt="下载 Windows EXE"></a>
  <a href="https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/open-skydive_0.7.0_amd64.deb"><img src="https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD-Linux%20DEB-E95420?style=for-the-badge&amp;logo=linux&amp;logoColor=white" height="44" alt="下载 Linux DEB"></a>
  <a href="https://valen-team.github.io/open-skydive/demo/?lang=zh"><img src="https://img.shields.io/badge/%E7%95%8C%E9%9D%A2%E9%A2%84%E8%A7%88-%E5%9C%A8%E7%BA%BF%E5%85%8D%E5%AE%89%E8%A3%85-1E232C?style=for-the-badge" height="44" alt="浏览器在线界面预览"></a>
  <br>
  <sub>另提供：<a href="https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/Open-Skydive-0.7.0-mac-arm64.pkg">macOS PKG</a> · <a href="https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/open-skydive-linux-x64.tar.gz">Linux 便携包</a> · <a href="https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/SHA256SUMS.txt">SHA-256 校验和</a></sub>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> ·
  <a href="#download">安装上手</a> ·
  <a href="#privacy">模型与隐私</a> ·
  <a href="#mcp">MCP 工具</a> ·
  <a href="https://valen-team.github.io/zh-Hans/open-skydive/">完整文档</a> ·
  <a href="https://github.com/Valen-Team">by Valen Team ↗</a>
</p>

<a id="product-demo"></a>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-070-zh-dark.gif">
    <img src="docs/media/hero-070-zh-light.gif" width="100%" alt="Open Skydive v0.7.0 跨应用实操演示：左侧对比供应商报价、蓝色虚拟指针在右侧自动填写邮件、按 Esc 拦截直接发送并一句话改存为草稿。">
  </picture>
</p>

> **[v0.7.0](docs/releases/v0.7.0.md) 更新**：全面收敛为 `448 × 42` Spotlight 双行悬浮栏架构，内置三档内联权限切换、11 家云端/本机服务商与 4 款 CLI 免密登录、多显示器光标自动跟随，以及收起后后台零截屏零收音。

---

## 为什么选择 Open Skydive？

- **极简 Spotlight 悬浮栏，收起即零采集。** 日常仅呈现一条 `448 × 42` 单行输入框，随鼠标自动跟随当前活跃屏幕，执行时仅在下方浮出紧凑状态胶囊；连按两次 <kbd>Esc</kbd> 收起至托盘后，**立即释放录屏、透明遮罩与麦克风**，后台零静默采集。
- **100% 本机离线语音与高频秒开。** 三平台安装包内置 `134 MB` Apache-2.0 中英离线流式语音识别（设置内可按需下载 Qwen3-ASR 与多语言 Whisper Base），麦克风音频绝不上传云端；常用应用、高频网站、页面滚动、1–48 控件编号与快捷键均在本地直达执行。
- **三档内联权限 + 硬安全底线。** 悬浮栏内一键切换 **`自动执行`（默认） / `每步确认` / `仅做指引`**（只在屏幕上画圈指引位置，不代为点击）。付款、删除、发布、系统权限、终端命令与敏感输入始终强制人工确认；按 <kbd>Esc</kbd> 或晃动鼠标即可瞬间接管，并直接在输入框下达新指令。
- **API、本机模型与 CLI 免密登录全覆盖。** 原生直连 **Gemini、OpenAI、Anthropic、DeepSeek、Kimi、GLM、Doubao、OpenRouter**、本机 **Ollama / LM Studio** 及支持 `Chat Completions / Responses / Anthropic Messages` 三协议切换的第三方网关；也可直接免密复用本机已登录的 **Codex CLI、Claude Code、Antigravity CLI 或 OpenCode** 账号。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/modes-070-zh-dark.png">
    <img src="docs/media/modes-070-zh-light.png" width="100%" alt="三种真实桌面协作模式：GitHub PR 自动执行、云存储桶删除前强制确认把关、营收看板导出 SVG 仅画圈指引不代点。">
  </picture>
</p>

### 它能帮你干哪些真活

| 场景 | 直接说或输入 |
| --- | --- |
| **跨应用比价填表** | 对比左边的 8 套工具包报价，选含运费 400 美元内且 2 个工作日内到货最便宜的一家，填进右侧采购单并保存草稿。 |
| **应用与高频站点秒开** | 打开 Chrome 进入 B 站热门，找到第一条技术评测视频并全屏播放。 |
| **仅做指引，不代点** | 切到**仅做指引**：在屏幕上标出这个图表导出 SVG 的按钮位置，我自己来点。 |
| **中途接管与改口** | 按 <kbd>Esc</kbd> 或移动鼠标接管后直接在输入框追问：标题保留不变，把时间改选到晚场。 |

---

<a id="download"></a>

## 下载与三步上手

三平台桌面安装包均已内置 Electron、原生键鼠驱动与 `134 MB` 中英文离线流式语音包。

| 平台 | 下载 v0.7.0 | 说明 |
| --- | --- | --- |
| **macOS · Apple 芯片** | [DMG](https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/Open-Skydive-0.7.0-mac-arm64.dmg) · [PKG](https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/Open-Skydive-0.7.0-mac-arm64.pkg) | Developer ID 签名与 Apple 公证。首次启动按引导开启[录屏与辅助功能权限](docs/packaging.md#macos-first-launch)。 |
| **Windows · x64** | [EXE](https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/Open-Skydive-0.7.0-windows-x64.exe) | 安装到当前用户（无需管理员权限）。SignPath 证书审核中暂未签名，请核对 [SHA-256](https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/SHA256SUMS.txt)；目标窗口需为普通权限。 |
| **Linux · x64** | [DEB](https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/open-skydive_0.7.0_amd64.deb) · [便携包 `.tar.gz`](https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/open-skydive-linux-x64.tar.gz) | 完整桌面控制推荐 **X11**（`libX11`、`libXtst`）。[Wayland](docs/getting-started.zh-CN.md#linux) 通过 XDG 门户默认仅标注。 |
| **浏览器界面预览** | [在线界面预览](https://valen-team.github.io/open-skydive/demo/?lang=zh) · [单文件 HTML](https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/open-skydive.html) | 免安装在线预览三步引导向导与 Spotlight 悬浮栏交互。 |

**从 v0.6.x 升级** · 在悬浮栏 **设置（⚙）→ 检查更新** 按提示操作，或退出应用后用 v0.7.0 安装包覆盖安装并保留原有用户数据目录（[版本说明](docs/releases/v0.7.0.md) · [全部版本](https://github.com/Valen-Team/open-skydive/releases)）。

<details>
<summary>通过终端一行命令或 Homebrew 安装</summary>

```sh
# macOS（Apple 芯片）或 Linux（x64）——安装前自动校验 SHA-256
curl -fsSL https://raw.githubusercontent.com/Valen-Team/open-skydive/main/scripts/install.sh | sh

# macOS Homebrew
brew tap valen-team/skydive https://github.com/Valen-Team/open-skydive
brew install --cask valen-team/skydive/open-skydive
```

```powershell
# Windows（64 位 PowerShell）
irm https://raw.githubusercontent.com/Valen-Team/open-skydive/main/scripts/install.ps1 | iex
```

</details>

<a id="first-run"></a>

1. **开启系统权限。** 按启动向导第 1 步开启录屏与辅助功能权限（麦克风权限按需可选）。
2. **连接视觉模型。** 选择任一云端 API 服务商、一键扫描本机 `127.0.0.1` 的 **Ollama / LM Studio**，或切换到 **CLI 账号免密登录** 直接复用 Codex、Claude Code、Antigravity 或 OpenCode。
3. **呼出悬浮栏开用。** 按 <kbd>Ctrl</kbd>+<kbd>Space</kbd>（Windows 为 <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd>）唤出或收起 Spotlight 悬浮栏；需要限定视野时在托盘菜单点**框选工作区…**；任务完成后可一键**存为工作流**，下次输入 `/` 直接重放。

---

<a id="connections"></a>
<a id="privacy"></a>

## 模型、隐私与快捷键

| 连接方式 | 配置方式 | 会发往外部的数据 |
| --- | --- | --- |
| **内置离线语音与本地指令** | 开箱内置（免账号、免密钥） | **无。** 麦克风音频、离线语音转写、控件编号与本地 OCR 全部留在本机。 |
| **本机视觉模型（Ollama / LM Studio）** | 一键扫描本机 `127.0.0.1` | 连接本机回环地址时，**数据不出本机**。 |
| **CLI 账号免密登录（Codex · Claude Code · Antigravity · OpenCode）** | 直接复用本机已登录 CLI（免填 Key） | 当前共享屏幕/选区截图与任务上下文走你已登录的 CLI 会话（自动拦截外部工具调用）。 |
| **云端 API 与第三方网关** | API 密钥（勾选记住时由系统钥匙串加密保存） | 仅将当前共享屏幕/选区截图、指令与近期步骤发给你所选的那一家接口。 |

全程零遥测。需要限制模型可见区域时，通过托盘菜单**框选工作区…**即可只共享指定窗口范围。参考：[快速上手](docs/getting-started.zh-CN.md) · [隐私策略](https://valen-team.github.io/zh-Hans/open-skydive/start/models-and-privacy/#privacy-policy) · [`.env.example`](.env.example)

<details>
<summary>展开预览：11 家 API/本机服务商与 CLI 免密登录连接面板</summary>

<br>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/connect-070-zh-dark.png">
    <img src="docs/media/connect-070-zh-light.png" width="720" alt="Open Skydive v0.7.0 模型连接面板：11 家 API 与本机服务商及 4 款 CLI 免密登录。">
  </picture>
</p>

</details>

<details>
<summary>展开查看：默认快捷键、工作流重放与常见问题</summary>

| 操作 | 默认快捷键 / 方式 |
| --- | --- |
| **唤出 / 收起悬浮栏** | macOS 与 Linux 默认 <kbd>Ctrl</kbd>+<kbd>Space</kbd> · Windows 默认 <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd>（可在 **⚙ 设置** 自定义）。 |
| **全局按住说话** | macOS 与 Linux 按住 <kbd>Cmd/Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> · Windows 按住 <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd>（可自定义）。 |
| **紧急停止 / 收起回托盘** | 按一次 <kbd>Esc</kbd> 立即中断当前动作；连按两次 <kbd>Esc</kbd> 收起悬浮栏并释放全部采集。 |
| **保存与重放工作流** | 任务完成后点击胶囊上的**存为工作流**；在输入框输入 `/` 即可选工作流填参重放。 |
| **控件编号与网格定位** | 输入 `显示编号`（标出 `1–48` 号无障碍控件）或 `显示网格`。 |
| **切换界面语言** | 在 **⚙ 设置** 中即时切换**简体中文**、**English**、**Español** 与 **Português (Brasil)**。 |

- **是否免费开源？** 基于 Apache 2.0 协议免费开源。内置离线语音与本机 Ollama / LM Studio 完全免费；云端 API 与 CLI 免密登录使用你自己的密钥或账号额度。
- **需要先装 Node.js 或 Python 吗？** 不需要。桌面安装包已内置运行环境与 `134 MB` 中英流式 Zipformer 语音包；可选的 Qwen3-ASR 与多语言 Whisper Base 语音包可在 **⚙ 设置** 内按需下载。

</details>

---

## 开发者入口

<a id="mcp"></a>

### 本地视觉与 OCR MCP 服务（`stdio`）

**v0.7.0** 需要用 **Node.js 22.12+** 从源码目录启动独立 MCP 服务，供 Claude Code、Codex、Cursor 或 OpenCode 使用本机 Tesseract OCR 和可选的 Valen 视觉核验。安装包和从源码启动的桌面应用都已移除 MCP 桌面桥、`--skydive-mcp` 启动参数和自动发现开关。

**独立服务可能截取整个屏幕**，不受桌面应用选区限制。只想分享局部时，请先裁剪图片，再通过 `image_path` 传入文件。在仓库根目录运行以下命令可查看权限并预览客户端配置。

```sh
node desktop/mcp.mjs --status
node desktop/mcp.mjs --print-config claude   # 或 codex | cursor | opencode
```

详见[客户端配置指南](skills/open-skydive/SKILL.md)与 [MCP 说明](docs/mcp.md)。

<a id="build"></a>

<details>
<summary>从源码运行与测试（需要 Node.js 22.12+ 与 npm）</summary>

```sh
git clone https://github.com/Valen-Team/open-skydive.git
cd open-skydive
npm ci
npx install-electron
npm start

# 运行单元与集成测试套件
npm test
```

[完整文档](https://valen-team.github.io/zh-Hans/open-skydive/) · [测试指南](docs/testing.md) · [性能实测](docs/performance.md) · [从源码打包](docs/packaging.md#build-from-source) · [Hugging Face Space](https://huggingface.co/spaces/Valen-Team/Open-Skydive?lang=zh)

</details>

---

<a id="more-from-valen-team"></a>

## 来自 Valen Team 开源生态

[Valen Team · 万澜](https://github.com/Valen-Team) 致力于构建面向快速决策与自进化智能体的开源技术栈，覆盖**决策模型**、**轨迹与评测基建**以及**桌面级 AI 助手**。

<div align="center">
<table>
  <tr>
    <td width="50%" valign="top" align="center">
      <a href="https://github.com/Valen-Team/Valen/blob/main/README_zh.md"><img src="https://raw.githubusercontent.com/Valen-Team/.github/main/profile/assets/project-valen.svg" width="280" alt="Valen-Decision"></a><br>
      <strong><a href="https://github.com/Valen-Team/Valen/blob/main/README_zh.md">Valen-Decision →</a></strong><br>
      探索面向智能体实时状态判断与多模态视觉核验的开源轻量决策模型。
    </td>
    <td width="50%" valign="top" align="center">
      <a href="https://github.com/Valen-Team/Roller/blob/main/README_zh-CN.md"><img src="https://raw.githubusercontent.com/Valen-Team/.github/main/profile/assets/project-roller.svg" width="280" alt="Roller"></a><br>
      <strong><a href="https://github.com/Valen-Team/Roller/blob/main/README_zh-CN.md">Roller →</a></strong><br>
      日常在用 Claude Code 或 Codex？一条命令导入本机历史会话，可视化回放工具调用并导出 SFT 训练数据。
    </td>
  </tr>
</table>
</div>

<p align="center">
  <a href="https://github.com/Valen-Team"><img src="https://img.shields.io/badge/Follow-%40Valen--Team-0A84FF?style=for-the-badge&amp;logo=github&amp;logoColor=white" alt="在 GitHub 关注 @Valen-Team"></a>
  <br>
  <sub>在 GitHub 关注 <strong>Valen Team</strong>，第一时间获取新开源决策模型、Agent 评测基建与桌面助手发布动态。</sub>
</p>

---

## 社区与贡献

**你最想交给它哪件事？** 欢迎[反馈问题或提出功能建议](https://github.com/Valen-Team/open-skydive/issues/new/choose)（请使用示例数据，并遮挡截图中的隐私信息）。

**[先提 Issue](CONTRIBUTING.md#先提-issue)。** 请等维护者标记 `ready for PR` 后留言认领，获分配后再提 PR。每人同时待审的 PR 最多两个，例外情况见贡献指南。

[贡献指南](CONTRIBUTING.md#简体中文) · [Pull Request](https://github.com/Valen-Team/open-skydive/pulls) · [行为准则](CODE_OF_CONDUCT.md#简体中文) · [私下报告安全漏洞](SECURITY.md#私下报告安全漏洞) · [Discord](https://discord.gg/TcVX8ks7bw) · [微信交流群](https://valen-team.github.io/zh-Hans/community/)

所有项目的最新微信交流群二维码统一在[官网社区页](https://valen-team.github.io/zh-Hans/community/)维护，点击即可扫码入群。

Open Skydive 是 [Valen Team](https://github.com/Valen-Team) 独立开发的 [OpenAI Skydive](https://openai.com/index/meet-skydive/) 开源替代方案，与 OpenAI 无隶属关系。[技术观察与局限](docs/observations.md) · [Apache 2.0 许可证](LICENSE)

<a id="贡献者"></a>
<a href="https://github.com/Valen-Team/open-skydive/graphs/contributors">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Valen-Team/open-skydive/contributor-cards/contributors-zh-dark.svg">
    <img src="https://raw.githubusercontent.com/Valen-Team/open-skydive/contributor-cards/contributors-zh-light.svg" width="1080" alt="Open Skydive 贡献者">
  </picture>
</a>

<details>
<summary>贡献者主页</summary>

[查看实时更新的完整名单](https://github.com/Valen-Team/open-skydive/tree/contributor-cards)

<!-- profiles:start -->

[@Liuziyu77](https://github.com/Liuziyu77) · [@SYuan03](https://github.com/SYuan03) · [@yuhangzang](https://github.com/yuhangzang) · [@qiaowoo](https://github.com/qiaowoo) · [@caseclose](https://github.com/caseclose) · [@FreeCodeBaby](https://github.com/FreeCodeBaby) · [@nickhuuu](https://github.com/nickhuuu) · [@wenkangwei](https://github.com/wenkangwei) · [@yumestk](https://github.com/yumestk) · [@brixtonpham](https://github.com/brixtonpham) · [@Yihao-Xu-777](https://github.com/Yihao-Xu-777) · [@o0stinger0o](https://github.com/o0stinger0o) · [@cbbtoagi](https://github.com/cbbtoagi) · [@Aaryanxvi](https://github.com/Aaryanxvi) · [@hailong-oki](https://github.com/hailong-oki) · [@jigs1188](https://github.com/jigs1188) · [@ARG-NILLS](https://github.com/ARG-NILLS) · [@bartoopl](https://github.com/bartoopl) · [@xjackzenvey](https://github.com/xjackzenvey) · [@AmeyaP25](https://github.com/AmeyaP25) · [@lliooly](https://github.com/lliooly) · [@CHiSwsz](https://github.com/CHiSwsz) · [@raysun0501](https://github.com/raysun0501) · [@jusbenny0](https://github.com/jusbenny0) · [@abddba1313-art](https://github.com/abddba1313-art) · [@fazal-bhinder](https://github.com/fazal-bhinder) · [@jay23606](https://github.com/jay23606) · [@AbhijitK20](https://github.com/AbhijitK20) · [@Abdullah-5603](https://github.com/Abdullah-5603) · [@Torch4084](https://github.com/Torch4084) · [@layneyu](https://github.com/layneyu) · [@Gamedirection](https://github.com/Gamedirection) · [@SVolsa](https://github.com/SVolsa) · [@nabeelbaghoor](https://github.com/nabeelbaghoor) · [@JayChauhan2](https://github.com/JayChauhan2) · [@pabbl](https://github.com/pabbl)

<!-- profiles:end -->

</details>
