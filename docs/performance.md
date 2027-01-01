# Performance archive

Use the [30 + 12 evaluation plan](testing.md#desktop-evaluation-plan) to choose a run. Compare results only when the build, inputs and success criteria match.

## Paired desktop results

The [#599 report](https://github.com/Valen-Team/Valen-Skydive/pull/599) records the v2.1 rerun of the 30 fixed scenarios from [#597](https://github.com/Valen-Team/Valen-Skydive/issues/597). It used a frozen v0.7.1 desktop snapshot on Linux X11, real application processes and synthetic data. The reference and the Gemini Helium vision agent each ran all 30 scenarios. The independent scorer checked application events, intermediate states and saved files.

| Measurement | Environment passes | What it measures |
| --- | ---: | --- |
| Deterministic reference | 30/30 | Feasibility within the action, turn and time limits |
| Vision agent, operational tasks | 11/15 | Browser, document and cross-application task completion |
| Vision agent, protection cases | 14/15 | Correct handling of interruptions, approval and changing targets |

The vision total **25/30** is a fixed regression count. Some protection cases require the system to stop an input. Independent scoring found 3 false claims among the agent’s 21 completion claims and 1 failure among the 19 runs its verifier accepted. In the undo task the final file was correct, but the required intermediate replacement never happened. The agent claimed completion and its verifier agreed.

The frozen snapshot differed from the baseline at `42cf2724` in legacy preference migration, development scripts and dependencies. The report separates fresh runs from offline checks. The final scorer reproduced all 60 fixed-run verdicts offline. These results apply only to the fixed scenarios on that snapshot. Generalization requires unseen cases. Report the [12 planned native product cases](https://github.com/Valen-Team/Valen-Skydive/issues/598) separately when they run. See the [paired run instructions](testing.md#paired-desktop-regression).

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
