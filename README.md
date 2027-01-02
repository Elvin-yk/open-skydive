<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/wordmark-dark.svg">
    <img src="docs/media/wordmark.svg" width="288" alt="Valen Skydive">
  </picture>
</p>

<h3 align="center">The interruptible open-source AI desktop assistant · macOS, Windows &amp; Linux</h3>

<p align="center">
  An independent, open-source desktop assistant inspired by <a href="https://openai.com/index/meet-skydive/">OpenAI Skydive</a>.<br>
  Speak or type a task in the floating bar. Ask for a visual hint, approve each step or take over with <kbd>Esc</kbd>.
</p>

<p align="center">
  <a href="https://github.com/Valen-Team/valen-skydive/releases/latest"><img src="https://img.shields.io/github/v/release/Valen-Team/valen-skydive?color=3964FE" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/macOS-Apple%20Silicon%20%C2%B7%20Notarized-34C759?logo=apple&amp;logoColor=white" alt="macOS Apple Silicon Notarized">
  <img src="https://img.shields.io/badge/Windows-x64-0078D4" alt="Windows x64">
  <img src="https://img.shields.io/badge/Linux-X11%20%7C%20Wayland-E95420?logo=linux&amp;logoColor=white" alt="Linux X11 | Wayland">
  <a href="https://github.com/Valen-Team/valen-skydive/actions/workflows/ci.yml"><img src="https://github.com/Valen-Team/valen-skydive/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-555555" alt="Apache 2.0"></a>
</p>

<a id="download"></a>
<a id="first-run"></a>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> ·
  <a href="https://valen-team.github.io/skydive/docs/start/packaging/"><strong>Download</strong></a> ·
  <a href="https://valen-team.github.io/skydive/docs/start/quickstart/">Quick start</a> ·
  <a href="https://valen-team.github.io/skydive/demo/">Browser preview</a> ·
  <a href="https://valen-team.github.io/skydive/docs/">Docs</a> ·
  <a href="https://github.com/Valen-Team/valen-skydive/discussions">Discussions</a>
</p>

<a id="product-demo"></a>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-070-en-dark.gif">
    <img src="docs/media/hero-070-en-light.gif" width="100%" alt="Valen Skydive in action: comparing supplier quotes in Chrome, drafting an email in Mail with the blue virtual pointer, intercepting Send via Esc, and redirecting to Save Draft.">
  </picture>
</p>

## Why Valen Skydive

| | What you get |
| --- | --- |
| **Cross-platform** | Native desktop installers for macOS (Apple Silicon, notarized), Windows x64, and Linux (X11; Wayland starts with annotations only, pointer control requires extra permission, and keyboard input requires X11). |
| **Bring your own vision model** | Run fully locally with Ollama or LM Studio, reuse a signed-in CLI, or connect your own cloud API. |
| **Local voice + text** | Built-in local Mandarin and English speech recognition, or skip microphone access and type. |
| **Interruptible control** | Highlight elements in Guide Only mode, approve each action, or let it run and take over anytime with <kbd>Esc</kbd>. |
| **Open & extensible** | Apache 2.0 licensed, with a [Standalone MCP](https://valen-team.github.io/skydive/docs/start/mcp/) server for coding agents. |

**Download:** [macOS](https://valen-team.github.io/skydive/docs/start/packaging/#macos-first-launch) · [Windows](https://valen-team.github.io/skydive/docs/start/packaging/#windows) · [Linux](https://valen-team.github.io/skydive/docs/start/packaging/#linux) · [Terminal & Homebrew install](https://valen-team.github.io/skydive/docs/start/packaging/#one-line-install) · [All releases & checksums](https://github.com/Valen-Team/valen-skydive/releases/latest) · [Code signing policy](docs/packaging.md#code-signing-policy) · [Privacy policy](#privacy)

## First run

The desktop app needs a vision model. Use a signed-in CLI, connect an API or run a model locally with Ollama or LM Studio. Built-in Mandarin and English speech recognition runs locally. You can skip microphone access and type.

Start by [finding the reload button](https://valen-team.github.io/skydive/docs/start/quickstart/#first-task). Then try a task in your own apps.

| Goal | Try saying |
| --- | --- |
| Learn a new tool | Circle the button that exports this chart as SVG. I'll click it myself. |
| Compare two windows | Compare the two quotes on the left and fill in delivery dates and prices including tax in the table on the right. |
| Change course | Press Esc, then type “Keep just the delivery dates and save a draft.” |

<a id="connections"></a>
<a id="privacy"></a>

**Check the mode and shared area before sending a task.** Fresh installs start in Auto-run. Cloud providers can receive screenshots even in Guide Only. [Models, permissions and privacy](https://valen-team.github.io/skydive/docs/start/models-and-privacy/) · [All downloads and checksums](https://github.com/Valen-Team/valen-skydive/releases/latest)

[Privacy policy](https://valen-team.github.io/skydive/docs/start/models-and-privacy/#privacy-policy) · [Code signing policy](docs/packaging.md#code-signing-policy)

<a id="build"></a>

## For developers

[Run from source](https://valen-team.github.io/skydive/docs/reference/testing/) · [Test a build](docs/testing.md) · [Build installers](docs/packaging.md#build-from-source) · [Performance archive](docs/performance.md)

<a id="mcp"></a>

**[Standalone MCP](https://valen-team.github.io/skydive/docs/start/mcp/)** runs from source and can capture your entire screen independently of the desktop app's workspace selection. To share a region, crop the image first and pass it as `image_path`. [Agent setup](skills/valen-skydive/SKILL.md)

<a id="more-from-valen-team"></a>

[Valen-Decision](https://github.com/Valen-Team/Valen) · [Roller](https://github.com/Valen-Team/Roller) · [Hugging Face Space](https://huggingface.co/spaces/Valen-Team/Valen-Skydive)

## Community & Contributions

**[Show & Tell](https://github.com/Valen-Team/valen-skydive/discussions/600)** Share what desktop task you automate with Skydive, or send **[quick feedback](https://github.com/Valen-Team/valen-skydive/issues/new?template=feedback.yml)** (a few words in English or Chinese are enough; please use fictional examples).

**Want to contribute?** [Browse available tasks](https://github.com/Valen-Team/valen-skydive/issues?q=is%3Aissue+is%3Aopen+no%3Aassignee+label%3A%22ready+for+PR%22) or [propose a change](https://github.com/Valen-Team/valen-skydive/issues/new?template=feature_request.yml). [Claim an issue](CONTRIBUTING.md#issue-first) marked `ready for PR` and wait for assignment before opening a PR.

[Discussions](https://github.com/Valen-Team/valen-skydive/discussions) · [Report a bug](https://github.com/Valen-Team/valen-skydive/issues/new?template=bug_report.yml) · [Pull requests](https://github.com/Valen-Team/valen-skydive/pulls) · [Code of conduct](CODE_OF_CONDUCT.md) · [Report a vulnerability](SECURITY.md) · [Discord](https://discord.gg/TcVX8ks7bw) · [WeChat Group](https://valen-team.github.io/community/)

Valen Skydive is an independent, open-source alternative to [OpenAI Skydive](https://openai.com/index/meet-skydive/) by [Valen Team](https://github.com/Valen-Team), with no affiliation with OpenAI. [Technical observations](docs/observations.md) · [Apache 2.0 license](LICENSE)

<a id="contributors"></a>
<a href="https://github.com/Valen-Team/valen-skydive/graphs/contributors">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Valen-Team/valen-skydive/contributor-cards/contributors-en-dark.svg">
    <img src="https://raw.githubusercontent.com/Valen-Team/valen-skydive/contributor-cards/contributors-en-light.svg" width="1080" alt="Valen Skydive contributors">
  </picture>
</a>

<details>
<summary>Contributor profiles</summary>

[View the latest list of contributor profiles](https://github.com/Valen-Team/valen-skydive/tree/contributor-cards)

<!-- profiles:start -->

[@Liuziyu77](https://github.com/Liuziyu77) · [@SYuan03](https://github.com/SYuan03) · [@yuhangzang](https://github.com/yuhangzang) · [@qiaowoo](https://github.com/qiaowoo) · [@caseclose](https://github.com/caseclose) · [@FreeCodeBaby](https://github.com/FreeCodeBaby) · [@nickhuuu](https://github.com/nickhuuu) · [@wenkangwei](https://github.com/wenkangwei) · [@yumestk](https://github.com/yumestk) · [@brixtonpham](https://github.com/brixtonpham) · [@Yihao-Xu-777](https://github.com/Yihao-Xu-777) · [@o0stinger0o](https://github.com/o0stinger0o) · [@cbbtoagi](https://github.com/cbbtoagi) · [@Aaryanxvi](https://github.com/Aaryanxvi) · [@hailong-oki](https://github.com/hailong-oki) · [@jigs1188](https://github.com/jigs1188) · [@ARG-NILLS](https://github.com/ARG-NILLS) · [@bartoopl](https://github.com/bartoopl) · [@xjackzenvey](https://github.com/xjackzenvey) · [@AmeyaP25](https://github.com/AmeyaP25) · [@lliooly](https://github.com/lliooly) · [@CHiSwsz](https://github.com/CHiSwsz) · [@raysun0501](https://github.com/raysun0501) · [@jusbenny0](https://github.com/jusbenny0) · [@abddba1313-art](https://github.com/abddba1313-art) · [@fazal-bhinder](https://github.com/fazal-bhinder) · [@jay23606](https://github.com/jay23606) · [@AbhijitK20](https://github.com/AbhijitK20) · [@Abdullah-5603](https://github.com/Abdullah-5603) · [@Torch4084](https://github.com/Torch4084) · [@layneyu](https://github.com/layneyu) · [@Gamedirection](https://github.com/Gamedirection) · [@SVolsa](https://github.com/SVolsa) · [@nabeelbaghoor](https://github.com/nabeelbaghoor) · [@JayChauhan2](https://github.com/JayChauhan2) · [@pabbl](https://github.com/pabbl) · [@Echolonius](https://github.com/Echolonius) · [@kritagyagour19](https://github.com/kritagyagour19) · [@maxrodes74-dot](https://github.com/maxrodes74-dot) · [@musatoktas](https://github.com/musatoktas) · [@Krinz-hub](https://github.com/Krinz-hub) · [@kristoff-ZZH](https://github.com/kristoff-ZZH) · [@sablea](https://github.com/sablea)

<!-- profiles:end -->

</details>
