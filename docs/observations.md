# Evidence and implementation choices

The public [announcement](https://openai.com/index/meet-skydive/) and [interaction guide](https://learn.chatgpt.com/codex/features/skydive) describe the Mac experience on December 14, 2026. We used them to define observable behavior. [REA 7.1.0](https://github.com/morluto/rea/releases/tag/rea-agents-7.1.0) supplied static inventory, Apple bundle and Mach-O evidence. No OpenAI executable, artwork, private protocol, credentials or original source files are distributed here.

## What was inspected

The [official arm64 distribution](https://persistent.oaistatic.com/codex-app-prod/ChatGPT-darwin-arm64-26.1212.21740.zip) was checked against the Homebrew cask digest for 26.1212.21740. The outer ZIP SHA-256 was `ffde48e78773064dd022d03b3e2403a935cad306ffc6437ca4a39e9385e28103`. The inner app identified itself as Skydive 26.1213.1002518. Its arm64 executable SHA-256 was `c6dfa0abf5501b8c53484a120be7c5f487249180c50e381c9316dc7205dcf172`.

| Evidence | Observation | Scope |
| --- | --- | --- |
| REA inventory `ev_2bfbb87c730949b2acdb9450a45b97d047416f3711b447573589ac46cd0defda` | The nested application contains a native executable, Info.plist and LiveKitWebRTC.framework. | Regular files and directories were extracted for analysis. Symlinks and original executable permissions were not recreated. |
| REA Apple graph `ev_95313247444f162dca568edee2abbedb8618ec3c3e3c20b1fc14a1ad1faec26a` | A macOS application root with a nested framework and an executable candidate in Contents/MacOS. | Bundle organization only. |
| REA function starts `ev_cfcccb796610d07ff9013f4ddfa3cbb3a6b7f976601a2393e18967bc8c9181e1` | The executable declares 77,221 function starts. | A count from the Mach-O table says nothing about performance or call paths. |
| Separate local metadata inspection | ScreenCaptureKit and LiveKitWebRTC load paths appear at file offsets `0x1e58` and `0x11c0`. Names include PhysicalInputMonitor, DesktopDrawingOverlay and HeldInputRelease. | Names informed what to test. Runtime behavior was checked against the public guide. |

The host application's Electron archive reported seven integrity contradictions for unpacked companion files. REA retained those discrepancies for inspection. No behavior was inferred from them. The Linux environment lacked Apple's native analysis tools, and no authenticated Skydive session was observed.

## How to reproduce the inventory

Use a trusted working directory outside an unpacked copy of the application. Set `SKY` to the local Skydive.app under ChatGPT.app/Contents/Resources. With a compatible Node runtime and the REA CLI installed, run the following commands. Paths, permissions and extraction choices can affect evidence IDs.

```sh
rea inspect-artifact "$SKY" --detail summary --evidence_output "$PWD/inventory.json" --json
rea inspect-macho-function-starts "$SKY/Contents/MacOS/Skydive" --json
```

The Apple graph command takes a JSON object with an `inventory_evidence` array and the saved bundle via `--evidence-bundle`. Reference the `inventory_artifact` record in that bundle.

## Reimplemented behavior

The [original design notes](https://github.com/Valen-Team/valen-skydive/blob/v0.6.7/docs/observations.md#reimplemented-behavior) describe the implementation at that time. See the [user guide](site/en/start/models-and-privacy.md) for current behavior. The inspection did not establish the original model, internal network protocol, safety classifiers or exact timings.
