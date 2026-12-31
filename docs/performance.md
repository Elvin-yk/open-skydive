# Performance archive

These measurements predate the 0.7 desktop redesign. The [original report at v0.6.7](https://github.com/Valen-Team/valen-skydive/blob/v0.6.7/docs/performance.md) preserves trial tables, configurations, failures and reproduction instructions. Use the matching checkout to repeat an experiment.

## 30-task public benchmark

The same Mac ran v0.6.2 and the feature tree after [#165](https://github.com/Valen-Team/valen-skydive/pull/165). The baseline did not support 14 tasks. The suite used 10 controlled fixtures and 20 simulated protocols. Neither count measures end-to-end success on a live desktop.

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
