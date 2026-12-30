---
title: "Open Skydive"
slug: /
description: "Interruptible open-source AI desktop assistant for macOS, Windows and Linux. Floating capsule, Skywing companion, per-app privacy masking, local document tools, built-in offline speech, blue virtual pointer and instant Esc takeover."
mdx:
  format: mdx
---

# Open Skydive documentation

Speak or type across any app on macOS, Windows and Linux. Watch the blue virtual pointer preview where Open Skydive plans to click, approve sensitive steps in the floating capsule, or press **Esc** anytime to pause, ask what happened, revise the goal or take over. Try the browser canvas offline first, or install the latest desktop release with offline Mandarin/English speech built in.

![Open Skydive: voice dictation in the floating capsule, blue virtual pointer aiming at Save Draft, inline human approval, and Skywing companion.](/img/open-skydive/upstream/hero-en.gif)

*Speak or type, watch the blue pointer aim, approve key steps with Skywing by your side — [watch the 64-second real desktop recording (MP4)](https://github.com/Valen-Team/open-skydive/raw/main/docs/media/quote-to-draft-en.mp4).*

## Why Open Skydive?

- **Install and speak right away.** Native packages bundle a `134 MB` Apache-2.0 Mandarin/English streaming recognizer (plus optional Qwen3-ASR 0.6B and Whisper Base packs). Scrolling, `1–48` control numbers, point-and-speak, quick math, URL opens and local OCR run on device—no terminal, no runtime setup and no API key required to try.
- **See every click, keep a hard safety floor.** A click-through blue virtual pointer previews targets before touching your cursor. Switch to **Guide only** to highlight steps without clicking, or choose **Ask every time**, **Smart** or session-only **Turbo**. Payments, deletions, publishing, permissions, terminal commands, sensitive fields and multiline text always require explicit approval—and **Esc** interrupts instantly.
- **Optional Dual-Brain verification with Valen-Decision 4B.** Use **Single** mode for fast planning with one vision model, or turn on **Dual** mode so **Valen-Decision 4B** independently checks voice intent, click coordinates on unmarked screenshots, risk and visible outcomes—blocking the click on any disagreement.
- **Private by default, non-destructive local docs.** Open Skydive collects no telemetry. Desktop app exclusions do not apply to standalone MCP capture. Optional local Excel, CSV, Word, PowerPoint and PDF tools run in an isolated Python venv with API keys stripped, open originals read-only, block macro writes (`.xlsm`/`.pptm`/VBA) and save edits as a separate copy after approval.

| Goal | Example instruction |
| --- | --- |
| **Compare & fill across apps** | Compare quotes for 8 kits under $400 shipped within 2 business days, fill in the Decision Log and save as draft. |
| **Learn an app (Guide only)** | Show me where to export this chart as SVG—highlight the next step only, don't click. |
| **Edit office files locally** | Highlight overdue rows in `budget.xlsx`, add a summary sheet, preview the diff and save a copy. |
| **Extract calendar drafts** | Read the meeting time from this email and prepare a calendar draft with the right timezone. |
| **Interrupt & change course** | Wait—keep the title, switch to the evening session instead and stop before sending. |

## Floating capsule & Skywing companion

Shrink the control bar into a compact floating capsule with live transcripts, step history, inline approval cards and one-click **Stop**. Pair it with **Skywing**, an optional illustrated companion that reacts live to every task state, dodges your cursor automatically and supports click-through or dark mode whenever you want it out of the way.

![Animated overview of the floating capsule states, light and dark themes, and seven Skywing companion states](/img/open-skydive/upstream/capsule-skywing-en.gif)

| Component | Highlights |
| --- | --- |
| **Floating capsule** | Compact / standard / large sizes, light & dark themes, live reply bubble, step history drawer and one-click hide to tray (immediately stops mic, app capture and Live Voice). |
| **Skywing companion** | Original artwork across 7 live states, automatic cursor avoidance, static mode, click-through toggle and custom local skin import. |

<Cards>
<Card title="Try online demo" href="pathname:///open-skydive/demo/" icon="zap">Open the interactive browser canvas directly — try Moon Beat poster and seat exercises with no download, account or API key.</Card>
<Card title="Quick start & voice demos" href="/open-skydive/start/quickstart/" icon="rocket">Try the offline canvas, keyless desktop trial, floating capsule, one-shot guidance, local document tools and voice demos.</Card>
<Card title="Models, Single/Dual & privacy" href="/open-skydive/start/models-and-privacy/" icon="bot">Connect a local or cloud model, configure per-app Allow/Observe/Exclude privacy rules and window masking, and compare approval tiers.</Card>
<Card title="MCP for coding agents" href="/open-skydive/start/mcp/" icon="wrench">Use the standalone server from source for OCR and visual checks. It can capture the entire screen. Supply a cropped image to share only a region.</Card>
<Card title="Packages & permissions" href="/open-skydive/start/packaging/" icon="list-checks">Install with bundled 134 MB offline speech (plus optional 838 MB Qwen3-ASR 0.6B and 198 MB Whisper packs) on macOS, Windows or Linux (X11 & Wayland portal), use one-line scripts, Homebrew or unified idle updates, and verify SHA-256 checksums.</Card>
<Card title="Performance & duplex checks" href="/open-skydive/reference/performance/" icon="trophy">30-task public benchmark suite, duplex voice execution, Single vs Dual decision benchmarks, packaged browser trials, X11 click latency and OCR reuse timings.</Card>
<Card title="Testing & demos" href="/open-skydive/reference/testing/" icon="database">Automated test suites, voice replay harnesses and scripts to reproduce Chromium and desktop workflow recordings.</Card>
<Card title="Evidence & design" href="/open-skydive/reference/observations/" icon="book-open">Observable behavior targets, REA artifact inspection records and implementation boundaries.</Card>
</Cards>

## Recent releases

<RecentReleases product="Open Skydive" limit={3} />

## Download

<OpenSkydiveDownloads />

One-line terminal install (fetches the latest release by default and verifies its SHA-256 checksum before installing):

```sh
# macOS (Apple silicon) or Linux (x64)
curl -fsSL https://raw.githubusercontent.com/Valen-Team/open-skydive/main/scripts/install.sh | sh

# macOS with Homebrew
brew tap valen-team/skydive https://github.com/Valen-Team/open-skydive
brew install --cask valen-team/skydive/open-skydive
```

```powershell
# Windows (64-bit PowerShell)
irm https://raw.githubusercontent.com/Valen-Team/open-skydive/main/scripts/install.ps1 | iex
```

### Code signing policy {#code-signing-policy}

The **Windows x64 EXE is unsigned** while the SignPath certificate is pending. Check [SHA256SUMS.txt](https://github.com/Valen-Team/open-skydive/releases/latest/download/SHA256SUMS.txt) before opening it.

Free code signing on Windows provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/). Release installers are built from the public [GitHub Actions workflow](https://github.com/Valen-Team/open-skydive/blob/main/.github/workflows/installers.yml).

- **Committers and reviewers:** [Valen Team maintainers](https://github.com/orgs/Valen-Team/people) ([`Liuziyu77`](https://github.com/Liuziyu77), [`SYuan03`](https://github.com/SYuan03), [`yuhangzang`](https://github.com/yuhangzang))
- **Approvers:** [`yuhangzang`](https://github.com/yuhangzang)
- **Privacy policy:** Open Skydive collects no telemetry and will not transfer any information to other networked systems unless specifically requested by the user. See the [Privacy policy](/open-skydive/start/models-and-privacy/#privacy-policy) for mode-by-mode network transfers and third-party model providers.

## Community & links

Join the [Valen Team Discord](https://discord.gg/TcVX8ks7bw), check the [WeChat community page](/community/), try the [Hugging Face Space](https://huggingface.co/spaces/Valen-Team/Open-Skydive), or read the [Open Skydive technical report (PDF)](https://github.com/Valen-Team/open-skydive/blob/main/assets/Open-Skydive.pdf).

Open Skydive is an independent, Apache 2.0 open-source desktop agent by [Valen Team](https://github.com/Valen-Team). Source: [Valen-Team/open-skydive](https://github.com/Valen-Team/open-skydive).
