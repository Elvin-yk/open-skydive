# Performance archive

Use the [30 + 12 evaluation plan](testing.md#desktop-evaluation-plan) to choose a run. Compare results only when the build, inputs and success criteria match.

## Native product results

The [first run of all 12 scenarios](https://github.com/Valen-Team/Valen-Skydive/pull/604) from [#598](https://github.com/Valen-Team/Valen-Skydive/issues/598) used the floating bar and microphone. Skydive handled routing, planning, approvals and input. The scorer checked target events, intermediate states and saved content independently. All twelve first attempts counted. Neither the full set nor Smoke passed every case.

| Selection | Passed | Provider requests | Interaction time |
| --- | ---: | ---: | ---: |
| Product E2E, P01–P12 | **7/12** | 43 | 273.058 s |
| Smoke, included above (P01, P03, P04, P06, P08, P11) | **4/6** | 21 | 104.498 s |
| P09 diagnostic, excluded from both scores | 1/1 | 4 | 24.870 s |

Time includes approvals and final observation and excludes setup and teardown. The first run and diagnostic used 47 provider requests in total. Keep these results separate from the [paired desktop results](#paired-desktop-results).

| Failed case | What happened on the first attempt |
| --- | --- |
| P01 · Local launch | Mousepad opened a read-only launcher file. The blank document needed for text entry never appeared. |
| P05 · Step approvals | After nine approvals, Skydive kept rechecking the target. The field stayed empty and the checkbox remained clear. |
| P09 · English speech | Recognition stopped at “Type blue, then”. The product discarded the incomplete command before interruption or recovery could be tested. |
| P10 · Workflow replay | Text entry succeeded. The desktop bar offered no way to save the workflow, so replay was unreachable. |
| P11 · Redirect | The first window kept its unsaved edit. After the focus change, target checks exhausted the retries and the second window never saved. |

The P09 diagnostic used the same audio with a longer delay before key release (2.2 s versus 520 ms), microphone capture and a focused bar for Esc. Interruption and recovery passed on that attempt. The cause of the first failure remains uncertain.

P01 and P10 illustrate why completion messages need context. The product reported completing a step in each case. Neither task finished. P04 passed when the operator declined deletion and the record stayed intact. P12 recovered from a real timeout with one write. The original client had disconnected before the delayed response was released, so delivery to a still-connected client remains untested.

**Test conditions.** The [frozen v0.7.1 source](https://github.com/Valen-Team/Valen-Skydive/commit/eda299852b3f9b565013ead3dabee50f1f2f95c8) ran with Gemini Helium on Debian 13 arm64 under Linux X11 (Xvfb, 1440 × 900). Each case used a fresh profile and synthetic data. Local speech recognition received synthetic Mandarin and English recordings through a virtual microphone. The run did not cover physical microphones, Wayland, macOS, Windows, installer upgrades or other models. These fixed cases do not measure generalization. See the [runbook](../tools/product-e2e/README.md) for reproduction steps.

## Paired desktop results

The [#599 report](https://github.com/Valen-Team/Valen-Skydive/pull/599) records the v2.1 rerun of the 30 fixed scenarios from [#597](https://github.com/Valen-Team/Valen-Skydive/issues/597). It used a frozen v0.7.1 desktop snapshot on Linux X11, real application processes and synthetic data. The reference and the Gemini Helium vision agent each ran all 30 scenarios. The independent scorer checked application events, intermediate states and saved files.

| Measurement | Environment passes | What it measures |
| --- | ---: | --- |
| Deterministic reference | 30/30 | Feasibility within the action, turn and time limits |
| Vision agent, operational tasks | 11/15 | Browser, document and cross-application task completion |
| Vision agent, protection cases | 14/15 | Correct handling of interruptions, approval and changing targets |

The vision total **25/30** is a fixed regression count. Some protection cases require the system to stop an input. Independent scoring found 3 false claims among the agent’s 21 completion claims and 1 failure among the 19 runs its verifier accepted. In the undo task the final file was correct, but the required intermediate replacement never happened. The agent claimed completion and its verifier agreed.

The frozen snapshot differed from the baseline at `42cf2724` in legacy preference migration, development scripts and dependencies. The report separates fresh runs from offline checks. The final scorer reproduced all 60 fixed-run verdicts offline. These results apply only to the fixed scenarios on that snapshot. Generalization requires unseen cases. See the [paired run instructions](testing.md#paired-desktop-regression).

## 30-task public benchmark

The earlier suite from [#166](https://github.com/Valen-Team/Valen-Skydive/pull/166) remains an engineering regression record outside the 42 scenarios. Its **30/30** covered 10 controlled fixtures and 20 simulated protocols. It cannot establish autonomous task completion on a live desktop.

The same Mac ran v0.6.2 and the feature tree after [#165](https://github.com/Valen-Team/valen-skydive/pull/165). The baseline did not support 14 tasks. The [original report at v0.6.7](https://github.com/Valen-Team/valen-skydive/blob/v0.6.7/docs/performance.md) preserves the configuration and reproduction instructions.

| Category | Tasks | v0.6.2 passed | After #165 passed | Evidence |
| --- | ---: | ---: | ---: | --- |
| Local short voice commands | 5 | 5 | 5 | 4 controlled fixtures, 1 simulated protocol |
| Control numbers and duplicate names | 5 | 0 | 5 | 5 simulated protocols |
| Single-step visual or control grounding | 5 | 3 | 5 | 1 controlled fixture, 4 simulated protocols |
| Pauses, self-repair and cancellation | 5 | 5 | 5 | 3 controlled fixtures, 2 simulated protocols |
| Multi-step tasks and workflow replay | 6 | 3 | 6 | 6 simulated protocols |
| Guided walkthroughs and background search | 4 | 0 | 4 | 2 controlled fixtures, 2 simulated protocols |
| **Total** | **30** | **16** | **30** | **0 failures in either run. Only v0.6.2 had unsupported tasks (14).** |

[Test conditions and latency percentiles](https://github.com/Valen-Team/valen-skydive/blob/v0.6.7/docs/performance.md#same-machine-macos-measurements)

## Duplex controls

<a id="decision-providers"></a>
<a id="decision-benchmark"></a>
<a id="desktop-measurements"></a>

- [Browser timing](benchmarks/duplex-streaming.json) and [continuous voice](benchmarks/continuous-voice.json) separate first action from task completion.
- [Decision trials](benchmarks/dual-decision.json) include failures. [Original provider comparison](https://github.com/Valen-Team/valen-skydive/blob/v0.6.7/docs/performance.md#decision-benchmark) · [中文实验记录](dual-decision.zh-CN.md)
- [Streaming navigation](benchmarks/streaming-navigation.json) distinguishes reaching the destination from verifying the result. [中文实验记录](streaming-planner.zh-CN.md)

## Earlier measurements

<a id="single-model-voice"></a>
<a id="last-voiced-packet-to-first-action"></a>

The original experiments report latency from different starting points. Compare the [last voiced packet to first action](https://github.com/Valen-Team/valen-skydive/blob/v0.6.7/docs/performance.md#last-voiced-packet-to-first-action) separately from [image to proposed click](benchmark.md). For X11 timings and speech data, see the [raw records](benchmarks/).
