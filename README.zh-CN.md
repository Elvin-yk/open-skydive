<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/wordmark-dark.svg">
    <img src="docs/media/wordmark.svg" width="288" alt="Valen Skydive">
  </picture>
</p>

<h3 align="center">随时可接管的开源桌面 AI 助手 · macOS、Windows 与 Linux</h3>

<p align="center">
  受 <a href="https://openai.com/index/meet-skydive/">OpenAI Skydive</a> 启发的独立开源桌面助手。<br>
  在悬浮栏里说出或键入任务。让助手标出位置、逐步操作，或按 <kbd>Esc</kbd> 随时接管。
</p>

<p align="center">
  <a href="https://github.com/Valen-Team/valen-skydive/releases/latest"><img src="https://img.shields.io/github/v/release/Valen-Team/valen-skydive?color=3964FE" alt="最新版本"></a>
  <img src="https://img.shields.io/badge/macOS-Apple%20%E8%8A%AF%E7%89%87%20%C2%B7%20Apple%20%E5%85%AC%E8%AF%81-34C759?logo=apple&amp;logoColor=white" alt="macOS Apple 芯片已公证">
  <img src="https://img.shields.io/badge/Windows-x64-0078D4" alt="Windows x64">
  <img src="https://img.shields.io/badge/Linux-X11%20%7C%20Wayland-E95420?logo=linux&amp;logoColor=white" alt="Linux X11 | Wayland">
  <a href="https://github.com/Valen-Team/valen-skydive/actions/workflows/ci.yml"><img src="https://github.com/Valen-Team/valen-skydive/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-555555" alt="Apache 2.0"></a>
</p>

<a id="download"></a>
<a id="first-run"></a>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> ·
  <a href="https://valen-team.github.io/zh-Hans/skydive/docs/start/packaging/"><strong>下载安装</strong></a> ·
  <a href="https://valen-team.github.io/zh-Hans/skydive/docs/start/quickstart/">快速上手</a> ·
  <a href="https://valen-team.github.io/zh-Hans/skydive/demo/">浏览器预览</a> ·
  <a href="https://valen-team.github.io/zh-Hans/skydive/docs/">文档</a> ·
  <a href="https://github.com/Valen-Team/valen-skydive/discussions">讨论区</a>
</p>

<a id="product-demo"></a>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-070-zh-dark.gif">
    <img src="docs/media/hero-070-zh-light.gif" width="100%" alt="Valen Skydive 跨应用实操演示：左侧对比供应商报价、蓝色虚拟指针在右侧自动填写邮件、按 Esc 拦截直接发送并一句话改存为草稿。">
  </picture>
</p>

## 为什么选择 Valen Skydive

| | 核心特性 |
| --- | --- |
| **全平台桌面端** | 提供 macOS（Apple 芯片，已 Apple 公证）、Windows x64 与 Linux 安装包（X11 支持完整键鼠控制；Wayland 默认只做标注，指针控制需额外授权，键盘输入需要 X11）。 |
| **接入自己的视觉模型** | 支持 Ollama / LM Studio 完全本地运行，也可复用已登录 CLI 或接入自己的云端 API。 |
| **本地语音 + 打字** | 内置本地中英文语音识别；不授权麦克风也可直接打字使用。 |
| **随时可接管** | 支持「仅做指引」圈出位置、逐步确认，或自动执行时按 <kbd>Esc</kbd> 随时打断改向。 |
| **开源可扩展** | Apache 2.0 协议开源，并提供面向编程助手的[独立 MCP 服务](https://valen-team.github.io/zh-Hans/skydive/docs/start/mcp/)。 |

**下载安装：** [macOS](https://valen-team.github.io/zh-Hans/skydive/docs/start/packaging/#macos-first-launch) · [Windows](https://valen-team.github.io/zh-Hans/skydive/docs/start/packaging/#windows) · [Linux](https://valen-team.github.io/zh-Hans/skydive/docs/start/packaging/#linux) · [终端与 Homebrew 安装](https://valen-team.github.io/zh-Hans/skydive/docs/start/packaging/#one-line-install) · [所有发行包与校验和](https://github.com/Valen-Team/valen-skydive/releases/latest) · [代码签名策略](docs/packaging.md#code-signing-policy) · [隐私策略](#privacy)

## 第一次使用

桌面版需要一个能看图的模型。可以复用已登录的 CLI，接入云端 API，或在本机运行 Ollama / LM Studio。内置中英文语音识别在本机运行，打字可跳过麦克风授权。

建议从[圈出浏览器的刷新按钮](https://valen-team.github.io/zh-Hans/skydive/docs/start/quickstart/#first-task)开始。再试试日常任务。

| 你想做什么 | 可以这样说 |
| --- | --- |
| 学用一个新工具 | 圈出把图表导出为 SVG 的按钮，我自己来点。 |
| 跨窗口整理信息 | 对比左边的两份报价，把交期和含税价填到右边的表格里。 |
| 中途改变计划 | 按 Esc 中断，再输入「只保留交期，保存草稿」。 |

<a id="connections"></a>
<a id="privacy"></a>

**提交前检查权限档位和共享范围。** 新安装默认为「自动执行」。使用云端模型时，即使选「仅做指引」，截图也可能发给服务商。[模型、权限与隐私](https://valen-team.github.io/zh-Hans/skydive/docs/start/models-and-privacy/) · [所有发行包与校验和](https://github.com/Valen-Team/valen-skydive/releases/latest)

[隐私策略](https://valen-team.github.io/zh-Hans/skydive/docs/start/models-and-privacy/#privacy-policy) · [代码签名策略](docs/packaging.md#code-signing-policy)

<a id="build"></a>

## 开发者

[从源码运行](https://valen-team.github.io/zh-Hans/skydive/docs/reference/testing/) · [测试指南](docs/testing.md) · [构建安装包](docs/packaging.md#build-from-source) · [历史性能数据](docs/performance.md)

<a id="mcp"></a>

**[独立 MCP 服务](https://valen-team.github.io/zh-Hans/skydive/docs/start/mcp/)** 需要从源码运行，可截取整个屏幕。桌面应用的工作区选框对它无效。只需局部时，请先裁剪图片，再通过 `image_path` 传入。[编程助手配置](skills/valen-skydive/SKILL.md)

<a id="more-from-valen-team"></a>

[Valen-Decision](https://github.com/Valen-Team/Valen) · [Roller](https://github.com/Valen-Team/Roller) · [Hugging Face Space](https://huggingface.co/spaces/Valen-Team/Valen-Skydive)

## 社区与贡献

**[Show & Tell](https://github.com/Valen-Team/valen-skydive/discussions/600)** 欢迎分享你用 Skydive 自动化的桌面任务，或提交**[快速反馈](https://github.com/Valen-Team/valen-skydive/issues/new?template=feedback.yml)**（中英文均可，几句话就够了，请使用虚构示例）。

**想参与开发？** [查看可认领任务](https://github.com/Valen-Team/valen-skydive/issues?q=is%3Aissue+is%3Aopen+no%3Aassignee+label%3A%22ready+for+PR%22)，或[提出改动建议](https://github.com/Valen-Team/valen-skydive/issues/new?template=feature_request.yml)。请按[贡献指南](CONTRIBUTING.md#先提-issue)认领标有 `ready for PR` 的 Issue，等维护者分配给你后再提 PR。

[讨论区](https://github.com/Valen-Team/valen-skydive/discussions) · [报告故障](https://github.com/Valen-Team/valen-skydive/issues/new?template=bug_report.yml) · [Pull Request](https://github.com/Valen-Team/valen-skydive/pulls) · [行为准则](CODE_OF_CONDUCT.md#简体中文) · [私下报告安全漏洞](SECURITY.md#私下报告安全漏洞) · [Discord](https://discord.gg/TcVX8ks7bw) · [微信交流群](https://valen-team.github.io/zh-Hans/community/)

Valen Skydive 是 [Valen Team](https://github.com/Valen-Team) 独立开发的 [OpenAI Skydive](https://openai.com/index/meet-skydive/) 开源替代方案，与 OpenAI 无隶属关系。[技术观察与局限](docs/observations.md) · [Apache 2.0 许可证](LICENSE)

<a id="贡献者"></a>
<a href="https://github.com/Valen-Team/valen-skydive/graphs/contributors">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Valen-Team/valen-skydive/contributor-cards/contributors-zh-dark.svg">
    <img src="https://raw.githubusercontent.com/Valen-Team/valen-skydive/contributor-cards/contributors-zh-light.svg" width="1080" alt="Valen Skydive 贡献者">
  </picture>
</a>

<details>
<summary>贡献者主页</summary>

[查看实时更新的完整名单](https://github.com/Valen-Team/valen-skydive/tree/contributor-cards)

<!-- profiles:start -->

[@Liuziyu77](https://github.com/Liuziyu77) · [@SYuan03](https://github.com/SYuan03) · [@yuhangzang](https://github.com/yuhangzang) · [@qiaowoo](https://github.com/qiaowoo) · [@caseclose](https://github.com/caseclose) · [@FreeCodeBaby](https://github.com/FreeCodeBaby) · [@nickhuuu](https://github.com/nickhuuu) · [@wenkangwei](https://github.com/wenkangwei) · [@yumestk](https://github.com/yumestk) · [@brixtonpham](https://github.com/brixtonpham) · [@Yihao-Xu-777](https://github.com/Yihao-Xu-777) · [@o0stinger0o](https://github.com/o0stinger0o) · [@cbbtoagi](https://github.com/cbbtoagi) · [@Aaryanxvi](https://github.com/Aaryanxvi) · [@hailong-oki](https://github.com/hailong-oki) · [@jigs1188](https://github.com/jigs1188) · [@ARG-NILLS](https://github.com/ARG-NILLS) · [@bartoopl](https://github.com/bartoopl) · [@xjackzenvey](https://github.com/xjackzenvey) · [@AmeyaP25](https://github.com/AmeyaP25) · [@lliooly](https://github.com/lliooly) · [@CHiSwsz](https://github.com/CHiSwsz) · [@raysun0501](https://github.com/raysun0501) · [@jusbenny0](https://github.com/jusbenny0) · [@abddba1313-art](https://github.com/abddba1313-art) · [@fazal-bhinder](https://github.com/fazal-bhinder) · [@jay23606](https://github.com/jay23606) · [@AbhijitK20](https://github.com/AbhijitK20) · [@Abdullah-5603](https://github.com/Abdullah-5603) · [@Torch4084](https://github.com/Torch4084) · [@layneyu](https://github.com/layneyu) · [@Gamedirection](https://github.com/Gamedirection) · [@SVolsa](https://github.com/SVolsa) · [@nabeelbaghoor](https://github.com/nabeelbaghoor) · [@JayChauhan2](https://github.com/JayChauhan2) · [@pabbl](https://github.com/pabbl) · [@Echolonius](https://github.com/Echolonius) · [@kritagyagour19](https://github.com/kritagyagour19) · [@maxrodes74-dot](https://github.com/maxrodes74-dot) · [@musatoktas](https://github.com/musatoktas) · [@Krinz-hub](https://github.com/Krinz-hub) · [@kristoff-ZZH](https://github.com/kristoff-ZZH) · [@sablea](https://github.com/sablea)

<!-- profiles:end -->

</details>
