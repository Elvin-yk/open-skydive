# Getting Started with Open Skydive

[简体中文](getting-started.zh-CN.md) · [Download v0.7.0](../README.md#download) · [Run from source](../README.md#build) · [Release notes](releases/v0.7.0.md) · [MCP setup](mcp.md)

> This guide covers [Open Skydive v0.7.0](../README.md#download)—the `448 × 42` Spotlight floating bar for macOS, Windows, and Linux.

---

## 1. Three-step setup on first launch

Desktop installers bundle Electron, native input drivers, and the `134 MB` Apache-2.0 Mandarin/English offline streaming speech recognizer—no separate Node.js or Python installation is required. To preview the onboarding wizard and Spotlight bar without installing, open the [browser UI preview](https://valen-team.github.io/open-skydive/demo/?lang=en) or the standalone [`open-skydive.html`](https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/open-skydive.html).

### Step 1 · Grant desktop permissions

- **macOS (Apple silicon)** · Follow Step 1 of the startup wizard to enable **Screen Recording** and **Accessibility** under **System Settings → Privacy & Security** ([first-launch notes](packaging.md#macos-first-launch)). Microphone permission is optional if you prefer typing.
- **Windows (x64)** · Runs under your standard user account (`%LOCALAPPDATA%\Programs\Open Skydive`). Target non-elevated windows. The v0.7.0 EXE is unsigned while SignPath review is pending—verify its [SHA-256 checksum](packaging.md#install-open-skydive-070) before installing.
- **Linux (x64)** · Use an **X11** session with `libX11` and `libXtst` for full pointer and keyboard control. See [Linux desktop & Wayland](#linux) below for Wayland portal sessions.

<a id="model-setup"></a>

### Step 2 · Connect a vision model (or use local-only actions)

Built-in offline speech, local app/site launches, scrolling, `1–48` control numbers, and grid aiming work offline with no account or API key. For open-ended visual tasks across apps, connect one of:

- **Cloud API providers** · **Google Gemini**, **OpenAI**, **Anthropic**, **DeepSeek**, **Moonshot (Kimi)**, **Z.ai (GLM)**, **ByteDance (Doubao)**, or **OpenRouter**. Paste your API key (encrypted via the OS keychain when **Remember** is checked) and click **Test connection**.
- **Local vision servers (`127.0.0.1`)** · Click **Scan local models** to run a read-only probe against **Ollama** (`127.0.0.1:11434`) and **LM Studio** (`127.0.0.1:1234`) without proxies, redirects, or automatic downloads. No data leaves your machine when connected to a loopback model.
- **Custom third-party gateways** · Choose **Chat Completions** (`/v1/chat/completions`), **Responses** (`/v1/responses`), or **Anthropic Messages** (`/v1/messages`), then enter your base URL, model ID, and credential (HTTPS required for non-private hosts; loopback endpoints allow blank keys).
- **Keyless CLI account sign-in** · Switch to **CLI Account Sign-in** to reuse an existing local login from **Codex CLI**, **Claude Code**, **Antigravity CLI**, or **OpenCode** without entering an API key. Planning sessions run read-only with external CLI tool execution blocked.

**What "Test connection" sends.** Vision tests use a built-in image of a blue square and a fixed prompt. For custom Chat Completions endpoints, it also checks whether the model can give instructions the app understands. If the test reports that desktop control may be unsupported, try another model. The test never captures your desktop or executes actions. In a source checkout, you can also copy [`.env.example`](../.env.example) to `.env` for launch defaults (an active saved in-app connection takes precedence).

### Step 3 · Summon the Spotlight bar & choose your scope

- **Summon / hide** · Press <kbd>Ctrl</kbd>+<kbd>Space</kbd> on macOS & Linux (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> on Windows) to toggle the `448 × 42` Spotlight bar. The bar automatically follows the display where your cursor is active, expanding a compact second-row status capsule only during execution, prompts, or replies.
- **Restrict what is shared** · Open the system tray menu and choose **Select Workspace…** whenever you want screenshots and clicks restricted to a specific window or rectangle.
- **Zero background capture when hidden** · Double-press <kbd>Esc</kbd> (or hide from the tray) to collapse to the system tray—immediately releasing screen capture, transparent overlays, and the microphone.

---

<a id="approval"></a>

## 2. Inline 3-tier permissions, takeover & follow-up

Switch collaboration modes anytime directly on the Spotlight bar:

| Mode | Behavior |
| --- | --- |
| **Auto-run** (default) | Runs low-risk steps automatically while previewing targets with the blue virtual pointer on a click-through overlay, pausing only on sensitive actions. |
| **Confirm Each Step** | Pauses for explicit confirmation before every real click, drag, text entry, and key press. |
| **Guide Only** | Draws visual target highlights on the transparent overlay without moving your mouse or sending keystrokes. |

On Windows 10 version 2004 and later, the pending target marker can stay visible while Open Skydive checks the screen locally. If capture protection is unavailable, the marker may briefly disappear during each check.

**Hard safety floor across all modes.** Payments, deletions, publishing, system permission prompts, terminal commands, dangerous shortcuts, and sensitive/password fields always pause for your explicit approval—even in **Auto-run** or during workflow replay.

<a id="recovery"></a>

### Instant takeover & paused-bar follow-up

1. **Interrupt anytime** · Press <kbd>Esc</kbd> once (or move the mouse when pointer takeover is enabled) to stop the current run immediately and reclaim the cursor.
2. **Ask or redirect directly in the bar** · While paused, type a question (for example, `What did you just click?`) or a revised instruction (`Keep the title, switch to the evening slot instead`) straight into the Spotlight bar. The assistant re-observes the live screen before proposing the next step, and common app or website launches still execute locally right away.
3. **Interrupted typing on Windows** · For single-field text entry recovery on Windows after a takeover, see [Windows interrupted-typing verifier](windows-input-verifier.md).

---

<a id="tray"></a>

## 3. On-device speech, local shortcuts & saved `/` workflows

### Offline speech packs (zero cloud audio upload)

Microphone audio never leaves your device:

- **Bundled default (`134 MB`, Apache-2.0)** · Mandarin & English streaming Zipformer recognizer (`zh`, `en`), pre-installed in all native desktop packages.
- **Optional Qwen3-ASR 0.6B + VAD (`838 MB`, Apache-2.0)** · High-accuracy offline recognizer (`auto`, `zh`, `en`, `hi`, `pl`) with Silero VAD pre-roll buffering and pinyin hotwords.
- **Optional Multilingual Whisper Base + VAD (`198 MB`, MIT)** · VAD-segmented offline recognizer adding `pt`, `bn`, `hi`, `pl`, and `auto`.

Download optional packs on demand (with SHA-256 verification) under **⚙ Settings → Language & Voice**, or install archives offline via `tools/voice-install.mjs`, the bundled `install-voice` launcher, or `SKYDIVE_ASR_DIR` (see [Speech packs & offline boundaries](packaging.md#optional-speech-pack)). Set `SKYDIVE_SPEECH_WARMUP=0` at launch if you want to disable background recognizer preloading.

### Hotkeys, local aiming & `/` workflows

| Feature | How to use |
| --- | --- |
| **Show / Hide Spotlight bar** | <kbd>Ctrl</kbd>+<kbd>Space</kbd> on macOS & Linux · <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> on Windows (customizable in **⚙ Settings**). |
| **Global push-to-talk** | Hold <kbd>Cmd/Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> on macOS & Linux X11 · <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> on Windows to speak from any app without stealing focus; release to submit. |
| **Interrupt / Hide to tray** | <kbd>Esc</kbd> once stops the active action; <kbd>Esc</kbd> twice hides the bar and releases all capture. |
| **Offline control numbers (`1–48`)** | Type or say `show numbers` (requires local Accessibility reading) to number up to `48` visible interactive controls and click by number offline. |
| **Recursive `1–9` grid** | Type or say `show grid`, narrow down with digits `1`–`9` (for example `grid 537`), preview the blue pointer, and confirm `grid click` (or `hide grid` / <kbd>Esc</kbd> to close). |
| **1-click saved `/` workflows** | Click **Save as workflow** on the status capsule after finishing a task to capture parameterized `{{param}}` steps; type `/` in the Spotlight bar anytime to fill parameters, replay, or delete saved workflows. |
| **Startup & updates** | Toggle **Launch at login** and check or apply updates under **⚙ Settings → General**. |
| **Interface languages** | Switch instantly between **English**, **简体中文**, **Español**, and **Português (Brasil)** in **⚙ Settings**. |

<a id="demos"></a>

For sample voice command transcripts and practice decks/workbooks when testing from a source checkout, see [`examples/voice-commands.md`](examples/voice-commands.md).

---

## 4. Local MCP server, Linux sessions & troubleshooting

### Local Vision & OCR MCP Server (`stdio`)

In **v0.7.0**, run the standalone MCP server from a source checkout with **Node.js 22.12+**. Claude Code, Codex, Cursor and OpenCode can use local Tesseract OCR and optional Valen visual checks. The desktop app has no MCP bridge, `--skydive-mcp` launcher or auto-discovery switch, even when started from source.

**Standalone tools can capture the entire screen** regardless of the area selected in the desktop app. To share only a region, crop it first and pass the file as `image_path`. Run these commands from the repository root to check permissions and preview the client configuration.

```sh
node desktop/mcp.mjs --status
node desktop/mcp.mjs --print-config claude   # or: codex | cursor | opencode
```

The default `permissions.observe` value is `standalone-full-screen`. To block standalone capture, set `SKYDIVE_MCP_BRIDGE_ONLY=1` in the MCP server process and check for `blocked-bridge-unavailable` with `--status`. See the [MCP guide](mcp.md) and [agent setup skill](../skills/open-skydive/SKILL.md).

<a id="linux"></a>

### Linux desktop & packaging

- **X11 (recommended)** · Full pointer and keyboard control with `libX11` and `libXtst`. Install the `.deb` package on Debian/Ubuntu (`sudo apt install ./open-skydive_0.7.0_amd64.deb`) or extract the [portable `.tar.gz`](packaging.md#portable-linux).
- **Wayland** · Uses XDG Desktop Portal (`Python 3`, `PyGObject`, and GStreamer PipeWire plugin). Defaults to `ScreenCast` for **Guide Only** annotations (`SKYDIVE_WAYLAND_PORTAL=0` disables portal access without XWayland fallback). For pointer/scroll injection, choose **Confirm Each Step**, verify a global stop shortcut (such as `Ctrl+Alt+Shift+X`), and select the matching full monitor in the system portal dialog; keyboard typing, cursor return, and mouse-move takeover are unavailable on Wayland.
- **AppImage (from source)** · On Linux x64 with `appimagetool` on `PATH` (or `APPIMAGETOOL` set), run `npm run package:linux -- --appimage` from a source checkout after `npm ci && npx install-electron`.

<a id="source-capabilities"></a>

### Data flow & platform overview

| Mode / Capability | What stays on device | What leaves your device |
| --- | --- | --- |
| **Offline speech, local commands, `1–48` numbers & grid** | Microphone audio, transcripts, Accessibility hit-testing, and local Tesseract OCR | **Nothing** |
| **Local vision (`Ollama` / `LM Studio` on `127.0.0.1`)** | All screenshots, prompts, and actions when pointed at loopback | **Nothing** |
| **CLI account sign-in (`Codex` · `Claude Code` · `Antigravity` · `OpenCode`)** | Local credentials stay managed by each CLI; external CLI tools are disabled | Shared display/region screenshots and task context via your signed-in CLI session |
| **Cloud API & custom gateways** | OS-keychain encrypted key (when remembered) | Shared display/region screenshots, instructions, and recent step context to your chosen endpoint only |
| **Local `stdio` MCP (`desktop/mcp.mjs`)** | `skydive_observe` returns the image and optional local OCR to the client | `skydive_locate`, `skydive_decide` and `skydive_verify` send prompts and any input images to Valen by default. Set `VALEN_API_URL` to use a local service. |

| Platform | Desktop control | Offline speech (`134 MB` bundled) | Keyless CLI & 11 API/local providers | Packaging |
| --- | --- | --- | --- | --- |
| **macOS (Apple silicon)** | Full (Screen Recording + Accessibility) | Bundled + optional packs | Full | Signed & notarized `.dmg` / `.pkg` |
| **Windows (x64)** | Full on non-elevated windows | Bundled + optional packs | Full | Per-user `.exe` (unsigned; verify SHA-256) |
| **Linux (X11 x64)** | Full (`libX11` + `libXtst`) | Bundled + optional packs | Full | `.deb`, portable `.tar.gz`, source AppImage |
| **Linux (Wayland x64)** | Annotations + portal pointer/scroll (no typing) | Bundled + optional packs | Full | `.deb`, portable `.tar.gz` |
| **Browser UI preview** | Interactive UI preview only | Simulated UI | UI preview | Hosted demo & standalone `open-skydive.html` |

### Troubleshooting

- **Target window does not respond** · On macOS, re-check **Screen Recording** and **Accessibility** permissions (toggle off/on after a manual app replacement if needed). On Windows, ensure the target app is not running as Administrator. On Linux, check whether your session is X11 or [Wayland](#linux).
- **Local model rejected during Test connection** · Local Ollama and LM Studio models must support vision input and pass the synthetic blue-square probe; text-only models are rejected.
- **CLI works in Terminal on macOS, but the app cannot find it** · Quit Open Skydive (`⌘Q`), then launch it from the shell where your CLI works so GUI `PATH` is inherited:
  ```sh
  open -a "Open Skydive" --env "PATH=$PATH"
  ```
  (You can also pass `--env "SKYDIVE_CODEX_PATH=$(command -v codex)"` when Codex lives in a custom path.)
- **Clicks land near the wrong element on a dense screen** · Use **Tray → Select Workspace…** to crop around the working window while keeping nearby labels visible, or type `show numbers` to click exact Accessibility control numbers.
- **Optional speech pack download is slow** · Set `SKYDIVE_GITHUB_MIRRORS=auto` before launch or install a local `.tar.bz2` archive offline via `install-voice` / `tools/voice-install.mjs` ([details](packaging.md#optional-speech-pack)).
