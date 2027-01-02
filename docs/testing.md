# Checking a build

[Run from source](site/en/reference/testing.md) with Node.js 22.12+ and the locked dependencies. Use a graphical session for browser and Electron checks.

| Check | Command | Coverage |
| --- | --- | --- |
| Unit and integration | `npm test` | Session state, model adapters, actions, input and speech |
| Browser | `npm run build:demo` then `npm run test:ui` | Standalone preview, languages, desktop and mobile layouts |
| Setup | `npm run test:setup` | Electron wizard, connection storage, permissions and upgrades with isolated profiles |
| Desktop | `npm run test:desktop` | Electron command bar and saved workflow replay |

For the browser check, install Chromium with `npx playwright-core install chromium` if Chrome is unavailable. The [CI workflow](../.github/workflows/ci.yml) lists platform dependencies. For installer checks see the [release workflow](../.github/workflows/installers.yml).

## Desktop evaluation plan

[Product E2E](../tools/product-e2e/README.md) is the only desktop agent evaluation entry point. It covers **12 native product acceptance scenarios** ([#598](https://github.com/Valen-Team/Valen-Skydive/issues/598), implemented and run in [#604](https://github.com/Valen-Team/Valen-Skydive/pull/604)). Enter requests through the floating bar or microphone. Skydive handles routing, planning, approvals and execution. The evaluator sets up each case and checks the result independently. It must never inject a plan or type into the target for the agent. See the [Product E2E instructions](#native-product-acceptance) and [first-run results](performance.md#native-product-results).

| When | Run | Selection |
| --- | --- | --- |
| Daily development | Smoke | P01, P03, P04, P06, P08, P11 from the 12 product scenarios |
| Product behavior changes | Product E2E | Run P01–P12 once. Report Smoke from those same runs. |
| Separate generalization study | Hidden Evaluation | Freeze the agent and protocol before drawing fresh private cases. Keep cases and answers private and retire them after review. |

Report a clean Smoke run only at 6/6 and a clean Product E2E run only at 12/12. These reporting criteria add no CI gate or minimum model score. Keep first attempts and label reruns. Count cases with missing prerequisites, invalid setups or insufficient evidence in the requested total and mark them explicitly. A partial run stays incomplete.

The [retired paired harness](https://github.com/Valen-Team/Valen-Skydive/pull/599) and [earlier engineering checks](performance.md#30-task-public-benchmark) have separate historical results. Neither contributes to Product E2E scores.

## Native product acceptance

Follow the [Product E2E runbook](../tools/product-e2e/README.md) in a disposable Linux X11 guest with synthetic data and a fresh profile per case. Use `selection=smoke` or `selection=all` in the runbook. The live run sends requests and shared screen content to a model provider and requires explicit permission for possible charges. Keep recordings, screenshots and traces private.

To check the scorer without calling a model, run `node --test tests/product-e2e.test.mjs`. To rescore retained first attempts, replace `RESULTS` with the directory containing `first-P01` through `first-P12` and run `node tools/product-e2e/report.mjs RESULTS first all`. The report includes the Smoke subset.

## Check the published guides

Use the actual installer with disposable data. Follow [Quick start](site/en/start/quickstart.md) and [快速上手](site/zh-Hans/start/quickstart.md). On a clean profile, verify that you can skip microphone access, connect a vision model, mark a target in Guide Only and interrupt with Esc. On an upgraded profile, check the connection, unlock path and selected mode before submitting a task. A browser preview cannot test OS permissions or native input.

## Isolated Linux input

For the native test, install Xvfb, xauth, xdotool, libXtst and a compositor. Use a dedicated empty display. Never run this against a person's desktop. It moves the actual pointer, writes into a test window and exercises the clipboard.

```sh
xvfb-run -a -s "-screen 0 1440x900x24" sh -c 'xcompmgr -n & SKYDIVE_PRIVATE_XVFB=$DISPLAY npm run test:x11'
```

The test uses the real Spotlight bar and a loopback fixture. Set `SKYDIVE_TEST_OCR=1` with English Tesseract installed to check cropped OCR, moved targets and a visible Guide annotation without a click. Use Product E2E P06 for live Guide evaluation. For optional screenshot output set `SKYDIVE_SCREENSHOTS` to an existing local directory outside the repository.

## Sharing a device report

Even one step or a failed test helps. [Search existing issues](https://github.com/Valen-Team/valen-skydive/issues) and reply to a matching report. If you find none, [share quick feedback](https://github.com/Valen-Team/valen-skydive/issues/new?template=feedback.yml). For details, use the template below or the [Chinese version](device-report.zh-CN.md).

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

On a disposable Linux desktop, install the default `zh-en` voice pack, Node 24, Xvfb, xauth, xdotool, Openbox, SoX and eSpeak NG. By default the test uses Electron from this checkout. For an installed DEB with bundled speech, set `SKYDIVE_TEST_EXECUTABLE` to its executable. Run from the repository root. The test synthesizer stays outside the application.

```sh
set -eu
npm ci --no-fund --no-audit
work=$(mktemp -d)
model=kokoro-int8-multi-lang-v1_1
curl -fLsS "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/$model.tar.bz2" -o "$work/tts.tar.bz2"
echo "6ea79a9e7384721688b715d0fd4075a057559ca98e82b17760ead993918c777c  $work/tts.tar.bz2" | sha256sum -c -
tar -xjf "$work/tts.tar.bz2" -C "$work"
SKYDIVE_TEST_KOKORO="$work/$model" xvfb-run -a sh -c 'openbox --sm-disable & SKYDIVE_PRIVATE_XVFB=$DISPLAY node tools/check-linux-speech.mjs'
```

## DeepSeek screenshot and OCR comparison

Create a synthetic image with FFmpeg and drawtext. The command below makes billable requests with `DEEPSEEK_API_KEY`. It sends the JPEG directly to DeepSeek, then uses the same model with fresh local OCR text. It alternates the order between rounds. Add `--proxy` to measure the configured text gateway separately. Only that last option sends OCR text to the gateway. Each successful run checks one click proposal against the known rectangle without executing it.

```sh
mkdir -p out
ffmpeg -f lavfi -i "color=c=0xeff3f9:s=1000x600,drawbox=x=80:y=240:w=390:h=150:c=0x2156bf:t=fill,drawbox=x=530:y=240:w=390:h=150:c=0x2156bf:t=fill,drawtext=text='Morning slot':x=140:y=290:fontsize=42:fontcolor=white,drawtext=text='Evening slot':x=590:y=290:fontsize=42:fontcolor=white" -frames:v 1 -threads 1 -q:v 2 out/slots.jpg
node scripts/benchmark-deepseek-input.mjs --env .env --image out/slots.jpg --rounds 4
```

## Previous releases

<a id="single-model-voice-replay"></a>
<a id="live-interruption-and-windows-typing-recovery"></a>
<a id="continuous-voice-on-a-private-x11-desktop"></a>
<a id="voice-control-of-a-separate-chromium-browser"></a>
<a id="streaming-navigation-disturbances-and-spoken-corrections"></a>

Use the [v0.6.7 test instructions](https://github.com/Valen-Team/valen-skydive/blob/v0.6.7/docs/testing.md) with the corresponding checkout for historical voice and browser replays.
