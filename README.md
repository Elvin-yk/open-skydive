<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/wordmark-dark.svg">
    <img src="docs/media/wordmark.svg" width="288" alt="Open Skydive">
  </picture>
</p>

<h3 align="center">The interruptible open-source AI desktop assistant · macOS, Windows &amp; Linux</h3>

<p align="center">
  Summon a compact Spotlight bar, speak or type across any app, watch the blue pointer aim, or press <kbd>Esc</kbd> to take back control instantly.
</p>

<p align="center">
  <a href="https://github.com/Valen-Team/open-skydive/releases/tag/v0.7.0"><img src="https://img.shields.io/badge/Release-v0.7.0-3964FE?style=flat" alt="v0.7.0"></a>
  <img src="https://img.shields.io/badge/macOS-Apple%20Silicon%20%C2%B7%20Notarized-34C759?logo=apple&amp;logoColor=white" alt="macOS Apple Silicon Notarized">
  <img src="https://img.shields.io/badge/Windows-x64-0078D4" alt="Windows x64">
  <img src="https://img.shields.io/badge/Linux-X11%20%7C%20Wayland-E95420?logo=linux&amp;logoColor=white" alt="Linux X11 | Wayland">
  <a href="https://github.com/Valen-Team/open-skydive/actions/workflows/ci.yml"><img src="https://github.com/Valen-Team/open-skydive/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-555555" alt="Apache 2.0"></a>
</p>

<p align="center">
  <a href="https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/Open-Skydive-0.7.0-mac-arm64.dmg"><img src="https://img.shields.io/badge/Download-macOS%20DMG-0A84FF?style=for-the-badge&amp;logo=apple&amp;logoColor=white" height="44" alt="Download macOS DMG"></a>
  <a href="https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/Open-Skydive-0.7.0-windows-x64.exe"><img src="https://img.shields.io/badge/Download-Windows%20EXE-0078D4?style=for-the-badge" height="44" alt="Download Windows EXE"></a>
  <a href="https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/open-skydive_0.7.0_amd64.deb"><img src="https://img.shields.io/badge/Download-Linux%20DEB-E95420?style=for-the-badge&amp;logo=linux&amp;logoColor=white" height="44" alt="Download Linux DEB"></a>
  <a href="https://valen-team.github.io/open-skydive/demo/?lang=en"><img src="https://img.shields.io/badge/UI%20Preview-In%20Browser-1E232C?style=for-the-badge" height="44" alt="Interactive UI preview in browser"></a>
  <br>
  <sub>Also available: <a href="https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/Open-Skydive-0.7.0-mac-arm64.pkg">macOS PKG</a> · <a href="https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/open-skydive-linux-x64.tar.gz">Linux Portable</a> · <a href="https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/SHA256SUMS.txt">SHA-256 Checksums</a></sub>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> ·
  <a href="#download">Install</a> ·
  <a href="#privacy">Models &amp; Privacy</a> ·
  <a href="#mcp">MCP Tools</a> ·
  <a href="https://valen-team.github.io/open-skydive/">Docs</a> ·
  <a href="https://github.com/Valen-Team">by Valen Team ↗</a>
</p>

<a id="product-demo"></a>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-070-en-dark.gif">
    <img src="docs/media/hero-070-en-light.gif" width="100%" alt="Open Skydive v0.7.0 in action: comparing supplier quotes in Chrome, drafting an email in Mail with the blue virtual pointer, intercepting Send via Esc, and redirecting to Save Draft.">
  </picture>
</p>

> **[v0.7.0](docs/releases/v0.7.0.md)** redesigns Open Skydive around a `448 × 42` Spotlight bar with two-row status capsules, inline 3-tier permissions, 11 API/local providers plus 4 keyless CLI sign-ins, multi-display cursor follow, and zero background capture when hidden.

---

## Why Open Skydive?

- **Minimal Spotlight bar, zero background capture.** Stay focused with a single `448 × 42` input bar that follows your active display and expands only a compact status pill while working. Double-press <kbd>Esc</kbd> to hide to tray—immediately releasing screen capture, overlays, and the microphone.
- **100% on-device speech & instant local actions.** Native installers bundle a `134 MB` Apache-2.0 Mandarin/English streaming recognizer (plus optional Qwen3-ASR and multilingual Whisper Base packs). Common apps, popular sites, scrolling, `1–48` control numbers, and shortcuts launch locally with zero cloud audio upload.
- **Inline 3-tier permissions with a hard safety floor.** Switch anytime on the bar between **Auto-run** (default), **Confirm Each Step**, and **Guide Only** (circle targets on screen without clicking). Payments, deletions, publishing, permissions, terminal commands, and sensitive inputs always pause for explicit approval—and <kbd>Esc</kbd> or moving your mouse yields control immediately.
- **Bring your own API, local server, or existing CLI login.** Connect **Gemini, OpenAI, Anthropic, DeepSeek, Kimi, GLM, Doubao, OpenRouter**, local **Ollama / LM Studio**, or any **Chat Completions / Responses / Anthropic Messages** gateway—or sign in keylessly with your installed **Codex CLI, Claude Code, Antigravity CLI, or OpenCode** account.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/modes-070-en-dark.png">
    <img src="docs/media/modes-070-en-light.png" width="100%" alt="Three collaboration modes on real apps: Auto-run on GitHub PRs, Hard Safety Floor approval before deleting a cloud bucket, and Guide Only highlighting Export SVG on a chart.">
  </picture>
</p>

### Everyday workflows

| Goal | What you say or type |
| --- | --- |
| **Compare & fill across windows** | Compare quotes on the left under $400 shipped within 2 business days, fill in the Decision Log on the right, and save draft. |
| **Instant app & web navigation** | Open Chrome, go to GitHub notifications, and filter unread review requests. |
| **Learn an interface (Guide Only)** | Switch to **Guide Only**: show me where to export this chart as SVG without clicking for me. |
| **Take over & redirect mid-run** | Press <kbd>Esc</kbd> or move the mouse, then type right into the paused bar: keep the title, switch to the evening slot instead. |

---

<a id="download"></a>

## Download & 3-Step Quick Start

Desktop packages bundle Electron, native input drivers, and the `134 MB` offline Mandarin/English speech pack.

| Platform | Download (v0.7.0) | Notes |
| --- | --- | --- |
| **macOS · Apple silicon** | [DMG](https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/Open-Skydive-0.7.0-mac-arm64.dmg) · [PKG](https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/Open-Skydive-0.7.0-mac-arm64.pkg) | Developer ID signed and Apple notarized. Grant [Screen Recording & Accessibility](docs/packaging.md#macos-first-launch) on first launch. |
| **Windows · x64** | [EXE](https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/Open-Skydive-0.7.0-windows-x64.exe) | Per-user installer (no admin needed). Unsigned while SignPath review is pending; verify [SHA-256](https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/SHA256SUMS.txt). Target non-elevated windows. |
| **Linux · x64** | [DEB](https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/open-skydive_0.7.0_amd64.deb) · [Portable `.tar.gz`](https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/open-skydive-linux-x64.tar.gz) | Full control on **X11** (`libX11`, `libXtst`). [Wayland](docs/getting-started.md#linux) uses XDG Desktop Portal (annotations by default). |
| **Browser UI preview** | [Open UI preview](https://valen-team.github.io/open-skydive/demo/?lang=en) · [Standalone HTML](https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/open-skydive.html) | Inspect the onboarding wizard and Spotlight interface in your browser without installing. |

**Upgrading from v0.6.x** · Open **Settings (⚙) → Check for updates**, or install the v0.7.0 package over your existing app while keeping your user data directory ([release notes](docs/releases/v0.7.0.md) · [all releases](https://github.com/Valen-Team/open-skydive/releases)).

<details>
<summary>Install via terminal one-liner or Homebrew</summary>

```sh
# macOS (Apple silicon) or Linux (x64) — verifies SHA-256 before installing
curl -fsSL https://raw.githubusercontent.com/Valen-Team/open-skydive/main/scripts/install.sh | sh

# macOS with Homebrew
brew tap valen-team/skydive https://github.com/Valen-Team/open-skydive
brew install --cask valen-team/skydive/open-skydive
```

```powershell
# Windows (64-bit PowerShell)
irm https://raw.githubusercontent.com/Valen-Team/open-skydive/main/scripts/install.ps1 | iex
```

</details>

<a id="first-run"></a>

1. **Grant desktop permissions.** Follow Step 1 of the startup wizard to enable Screen Recording and Accessibility (microphone is optional).
2. **Connect a vision model.** Pick an API provider, scan local **Ollama / LM Studio** on `127.0.0.1`, or switch to **CLI Account Sign-in** to reuse Codex, Claude Code, Antigravity, or OpenCode.
3. **Summon & speak or type.** Press <kbd>Ctrl</kbd>+<kbd>Space</kbd> (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> on Windows) to toggle the Spotlight bar, choose **Select Workspace…** from the tray menu whenever you want to restrict sharing to one region, and save repeatable runs as `/` workflows with one click.

---

<a id="connections"></a>
<a id="privacy"></a>

## Models, Privacy & Shortcuts

| Connection mode | Setup | What leaves your device |
| --- | --- | --- |
| **Built-in speech & local commands** | Bundled offline (no account or key) | **Nothing.** Microphone audio, local speech recognition, control numbers, and local OCR stay on device. |
| **Local vision (Ollama / LM Studio)** | One-click `127.0.0.1` scan | **Nothing** when connected to a loopback server. |
| **CLI account sign-in (Codex · Claude Code · Antigravity · OpenCode)** | Reuse local CLI login (no API key needed) | Active display/region screenshots and task context via your signed-in CLI session, with tool execution blocked. |
| **Cloud API & custom gateways** | API key (encrypted via OS keychain when remembered) | Active display/region screenshots, instructions, and recent step context sent only to your selected endpoint. |

Zero telemetry is collected. Use **Tray → Select Workspace…** to crop what the model can see and click. Details: [Getting started](docs/getting-started.md) · [Privacy policy](https://valen-team.github.io/open-skydive/start/models-and-privacy/#privacy-policy) · [`.env.example`](.env.example)

<details>
<summary>Preview the 11-provider &amp; keyless CLI connection console</summary>

<br>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/connect-070-en-dark.png">
    <img src="docs/media/connect-070-en-light.png" width="720" alt="Open Skydive v0.7.0 model connection console: 11 API and local providers plus keyless CLI account sign-in.">
  </picture>
</p>

</details>

<details>
<summary>Default hotkeys, saved workflows &amp; FAQ</summary>

| Action | Default shortcut / gesture |
| --- | --- |
| **Show / Hide Spotlight bar** | <kbd>Ctrl</kbd>+<kbd>Space</kbd> on macOS & Linux · <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> on Windows (customizable in **⚙ Settings**). |
| **Global push-to-talk** | Hold <kbd>Cmd/Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> on macOS & Linux · <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> on Windows (customizable). |
| **Interrupt / Hide to tray** | <kbd>Esc</kbd> once stops the current run immediately; <kbd>Esc</kbd> twice hides the bar and stops all capture. |
| **Save & replay workflows** | Click **Save as workflow** after a completed task; type `/` in the Spotlight bar to fill parameters and replay. |
| **Control numbers & grid** | Type `show numbers` (`1–48` Accessibility labels) or `show grid` for local aiming. |
| **Interface languages** | **English**, **简体中文**, **Español**, and **Português (Brasil)** in **⚙ Settings**. |

- **Free and open source?** Yes—Apache 2.0. Built-in offline speech and local Ollama / LM Studio cost nothing; cloud APIs and CLI accounts use your own key or subscription.
- **Need Node.js or Python installed?** No. Native desktop installers bundle the full runtime and the `134 MB` Mandarin/English Zipformer voice pack; optional Qwen3-ASR and Whisper Base packs download on demand in **⚙ Settings**.

</details>

---

## For Developers

<a id="mcp"></a>

### Local Vision & OCR MCP Server (`stdio`)

In **v0.7.0**, run the standalone MCP server from a source checkout with **Node.js 22.12+**. Claude Code, Codex, Cursor and OpenCode can use local Tesseract OCR and optional Valen visual checks. The desktop app has no MCP bridge, `--skydive-mcp` launcher or auto-discovery switch, even when started from source.

**Standalone tools can capture the entire screen** regardless of the area selected in the desktop app. To share only a region, crop it first and pass the file as `image_path`. Run these commands from the repository root to check permissions and preview the client configuration.

```sh
node desktop/mcp.mjs --status
node desktop/mcp.mjs --print-config claude   # or: codex | cursor | opencode
```

See [agent setup skill](skills/open-skydive/SKILL.md) and [MCP guide](docs/mcp.md).

<a id="build"></a>

<details>
<summary>Run &amp; test from source (Node.js 22.12+ &amp; npm)</summary>

```sh
git clone https://github.com/Valen-Team/open-skydive.git
cd open-skydive
npm ci
npx install-electron
npm start

# Run the unit & integration test suite
npm test
```

[Full documentation](https://valen-team.github.io/open-skydive/) · [Testing](docs/testing.md) · [Performance](docs/performance.md) · [Build installers](docs/packaging.md#build-from-source) · [Hugging Face Space](https://huggingface.co/spaces/Valen-Team/Open-Skydive)

</details>

---

<a id="more-from-valen-team"></a>

## More from Valen Team

[Valen Team](https://github.com/Valen-Team) (万澜) builds an open-source stack for fast decisions and self-evolving agents—spanning **decision models**, **trajectory infrastructure**, and **everyday desktop agents**.

<div align="center">
<table>
  <tr>
    <td width="50%" valign="top" align="center">
      <a href="https://github.com/Valen-Team/Valen"><img src="https://raw.githubusercontent.com/Valen-Team/.github/main/profile/assets/project-valen.svg" width="280" alt="Valen-Decision"></a><br>
      <strong><a href="https://github.com/Valen-Team/Valen">Valen-Decision →</a></strong><br>
      Explore the open-weight System One decision model for fast multimodal agent state and visual checks.
    </td>
    <td width="50%" valign="top" align="center">
      <a href="https://github.com/Valen-Team/Roller"><img src="https://raw.githubusercontent.com/Valen-Team/.github/main/profile/assets/project-roller.svg" width="280" alt="Roller"></a><br>
      <strong><a href="https://github.com/Valen-Team/Roller">Roller →</a></strong><br>
      Using Claude Code or Codex? Import your local sessions in one command to replay tool calls and export SFT data.
    </td>
  </tr>
</table>
</div>

<p align="center">
  <a href="https://github.com/Valen-Team"><img src="https://img.shields.io/badge/Follow-%40Valen--Team-0A84FF?style=for-the-badge&amp;logo=github&amp;logoColor=white" alt="Follow @Valen-Team on GitHub"></a>
  <br>
  <sub>Follow <strong>Valen Team</strong> on GitHub for new open-weight decision models, agent benchmarks, and desktop AI releases.</sub>
</p>

---

## Community & Contributions

**What desktop task would you hand over next?** [Report a bug or suggest a feature](https://github.com/Valen-Team/open-skydive/issues/new/choose) (please use sample data and redact private details from screenshots).

**[Start with an issue](CONTRIBUTING.md#issue-first).** Wait for a maintainer to mark it `ready for PR`, then comment to claim the work and wait for assignment. Keep at most two PRs awaiting review. The guide lists exceptions.

[Contributing guide](CONTRIBUTING.md) · [Pull requests](https://github.com/Valen-Team/open-skydive/pulls) · [Code of conduct](CODE_OF_CONDUCT.md) · [Report a vulnerability](SECURITY.md) · [Discord](https://discord.gg/TcVX8ks7bw) · [WeChat Group](https://valen-team.github.io/community/)

We maintain always-current WeChat group QR codes on our [Community page](https://valen-team.github.io/community/) so links here never expire.

Open Skydive is an independent, open-source alternative to [OpenAI Skydive](https://openai.com/index/meet-skydive/) by [Valen Team](https://github.com/Valen-Team), with no affiliation with OpenAI. [Technical observations](docs/observations.md) · [Apache 2.0 license](LICENSE)

<a id="contributors"></a>
<a href="https://github.com/Valen-Team/open-skydive/graphs/contributors">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Valen-Team/open-skydive/contributor-cards/contributors-en-dark.svg">
    <img src="https://raw.githubusercontent.com/Valen-Team/open-skydive/contributor-cards/contributors-en-light.svg" width="1080" alt="Open Skydive contributors">
  </picture>
</a>

<details>
<summary>Contributor profiles</summary>

[View the latest list of contributor profiles](https://github.com/Valen-Team/open-skydive/tree/contributor-cards)

<!-- profiles:start -->

[@Liuziyu77](https://github.com/Liuziyu77) · [@SYuan03](https://github.com/SYuan03) · [@yuhangzang](https://github.com/yuhangzang) · [@qiaowoo](https://github.com/qiaowoo) · [@caseclose](https://github.com/caseclose) · [@FreeCodeBaby](https://github.com/FreeCodeBaby) · [@nickhuuu](https://github.com/nickhuuu) · [@wenkangwei](https://github.com/wenkangwei) · [@yumestk](https://github.com/yumestk) · [@brixtonpham](https://github.com/brixtonpham) · [@Yihao-Xu-777](https://github.com/Yihao-Xu-777) · [@o0stinger0o](https://github.com/o0stinger0o) · [@cbbtoagi](https://github.com/cbbtoagi) · [@Aaryanxvi](https://github.com/Aaryanxvi) · [@hailong-oki](https://github.com/hailong-oki) · [@jigs1188](https://github.com/jigs1188) · [@ARG-NILLS](https://github.com/ARG-NILLS) · [@bartoopl](https://github.com/bartoopl) · [@xjackzenvey](https://github.com/xjackzenvey) · [@AmeyaP25](https://github.com/AmeyaP25) · [@lliooly](https://github.com/lliooly) · [@CHiSwsz](https://github.com/CHiSwsz) · [@raysun0501](https://github.com/raysun0501) · [@jusbenny0](https://github.com/jusbenny0) · [@abddba1313-art](https://github.com/abddba1313-art) · [@fazal-bhinder](https://github.com/fazal-bhinder) · [@jay23606](https://github.com/jay23606) · [@AbhijitK20](https://github.com/AbhijitK20) · [@Abdullah-5603](https://github.com/Abdullah-5603) · [@Torch4084](https://github.com/Torch4084) · [@layneyu](https://github.com/layneyu) · [@Gamedirection](https://github.com/Gamedirection) · [@SVolsa](https://github.com/SVolsa) · [@nabeelbaghoor](https://github.com/nabeelbaghoor) · [@JayChauhan2](https://github.com/JayChauhan2) · [@pabbl](https://github.com/pabbl)

<!-- profiles:end -->

</details>
