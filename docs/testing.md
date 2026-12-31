# Checking a build

[Run from source](site/en/reference/testing.md) with Node.js 22.12+ and the locked dependencies. Use a graphical session for browser and Electron checks.

| Check | Command | Coverage |
| --- | --- | --- |
| Unit and integration | `npm test` | Session state, model adapters, actions, input and speech |
| Browser | `npm run build:demo` then `npm run test:ui` | Standalone preview, languages, desktop and mobile layouts |
| Setup | `npm run test:setup` | Electron wizard, connection storage, permissions and upgrades with isolated profiles |
| Desktop | `npm run test:desktop` | Electron command bar and saved workflow replay |

For the browser check, install Chromium with `npx playwright-core install chromium` if Chrome is unavailable. The [CI workflow](../.github/workflows/ci.yml) lists platform dependencies. For installer checks see the [release workflow](../.github/workflows/installers.yml).

## Check the published guides

Use the actual installer with disposable data. Follow [Quick start](site/en/start/quickstart.md) and [快速上手](site/zh-Hans/start/quickstart.md). On a clean profile, verify that you can skip microphone access, connect a vision model, mark a target in Guide Only and interrupt with Esc. On an upgraded profile, check the connection, unlock path and selected mode before submitting a task. A browser preview cannot test OS permissions or native input.

## Isolated Linux input

For the native test, install Xvfb, xauth, xdotool, libXtst and a compositor. Use a dedicated empty display. Never run this against a person's desktop. It moves the actual pointer, writes into a test window and exercises the clipboard.

```sh
xvfb-run -a -s "-screen 0 1440x900x24" sh -c 'xcompmgr -n & SKYDIVE_PRIVATE_XVFB=$DISPLAY npm run test:x11'
```

Enabling `SKYDIVE_TEST_MODEL=1` for that test additionally sends the **entire virtual screen** or OCR labels from it to your configured provider. Use a private display containing only the test. It asks the model to mark Save note and verifies the annotation against the actual button. For optional screenshot output set `SKYDIVE_SCREENSHOTS` to an existing local directory outside the repository.

## Sharing a device report

A report from a real device helps most in the issue that already tracks that platform or language, such as [Windows 10 and 11](https://github.com/Valen-Team/valen-skydive/issues/144), [Bengali and Hindi](https://github.com/Valen-Team/valen-skydive/issues/145), [packaged Linux on X11](https://github.com/Valen-Team/valen-skydive/issues/195), [native Wayland](https://github.com/Valen-Team/valen-skydive/issues/196) or [live interruptions](https://github.com/Valen-Team/valen-skydive/issues/226). Copy the template below into a comment there and fill in what applies. A [Chinese template](device-report.zh-CN.md) is also available.

Write one report per test mode. A real device, simulated input and a mock transport measure different things, so keep their results in separate reports. Before posting, remove private screen content, names, API keys and microphone recordings. Describe what the screen showed in words instead.

```markdown
### Device report

- **OS and version:**
- **Device:** <!-- model, CPU, RAM -->
- **App version or commit:**
- **Build:** <!-- installed package or source checkout -->
- **Test mode:** <!-- real device, simulated input or mock transport -->

**Steps**

1.
2.
3.

**Expected behavior:**

**Actual behavior:**

**Checks skipped, and why:**

<details>
<summary>Optional details</summary>

- **Display scaling:** <!-- for example 150% on the main display -->
- **Display server:** <!-- X11, native Wayland or XWayland -->
- **Speech language and input mode:** <!-- for example Mandarin with push-to-talk, or typed commands -->

</details>
```

## Replaying Mandarin on Linux

On a disposable Ubuntu desktop, install the DEB built from this checkout with the bundled `zh-en` pack. Install Node 24, Xvfb, xauth, SoX and eSpeak NG. Run from the repository root. The test synthesizer stays outside the application.

```sh
set -eu
npm ci --ignore-scripts --no-fund --no-audit
work=$(mktemp -d)
model=kokoro-int8-multi-lang-v1_1
curl -fLsS "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/$model.tar.bz2" -o "$work/tts.tar.bz2"
echo "259c9c8bc906d6078e4e0570421885dabb68b539c2f970fcbb890a58eeaf3e9c  $work/tts.tar.bz2" | sha256sum -c -
tar -xjf "$work/tts.tar.bz2" -C "$work"
SKYDIVE_SPEECH_WARMUP=0 SKYDIVE_TEST_KOKORO="$work/$model" xvfb-run -a node tools/check-linux-speech.mjs
```

## DeepSeek screenshot and OCR comparison

Create a synthetic image with FFmpeg and drawtext. The command below makes billable requests with `DEEPSEEK_API_KEY`. It sends the JPEG directly to DeepSeek, then uses the same model with fresh local OCR text. It alternates the order between rounds. Add `--proxy` to measure the configured text gateway separately. Only that last option sends OCR text to the gateway. Each successful run checks one click proposal against the known rectangle without executing it.

```sh
mkdir -p out
ffmpeg -f lavfi -i "color=c=0xeff3f9:s=1000x600,drawbox=x=80:y=240:w=390:h=150:c=0x2156bf:t=fill,drawbox=x=530:y=240:w=390:h=150:c=0x2156bf:t=fill,drawtext=text='Morning slot':x=140:y=290:fontsize=42:fontcolor=white,drawtext=text='Evening slot':x=590:y=290:fontsize=42:fontcolor=white" -frames:v 1 -threads 1 -q:v 2 out/slots.jpg
node tools/benchmark-deepseek-input.mjs --env .env --image out/slots.jpg --rounds 4
```

## Previous releases

<a id="single-model-voice-replay"></a>
<a id="live-interruption-and-windows-typing-recovery"></a>
<a id="continuous-voice-on-a-private-x11-desktop"></a>
<a id="voice-control-of-a-separate-chromium-browser"></a>
<a id="streaming-navigation-disturbances-and-spoken-corrections"></a>

Use the [v0.6.7 test instructions](https://github.com/Valen-Team/valen-skydive/blob/v0.6.7/docs/testing.md) with the corresponding checkout for historical voice and browser replays.
