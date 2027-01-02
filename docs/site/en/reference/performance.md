---
title: Performance archive
description: Read the first native Product E2E and Smoke results, their testing limits and links to earlier desktop reports.
---

# Performance archive

## Native product results

Skydive passed **7/12** on the [first Product E2E run](https://github.com/Valen-Team/Valen-Skydive/pull/604), including **4/6** in the Smoke subset. Both scores use the same first attempts. The scorer checked what changed in the target apps, including intermediate steps and saved files.

- **P01 and P10** completed only the first step. The editor opened a launcher file instead of a blank document. The workflow test entered text but found no save control in the desktop bar.
- **P05 and P11** stalled while rechecking targets. The requested field and checkbox stayed unchanged in P05. The second window never saved the redirected edit in P11.
- **P09** stopped at a partial English transcript. In a separate diagnostic, the operator waited longer to release push-to-talk and focused the bar before pressing Esc. Interruption and recovery then passed. The original failure still counts and its cause remains uncertain.

The [test at `eda2998`](https://github.com/Valen-Team/Valen-Skydive/blob/main/docs/performance.md#native-product-results) used Gemini Helium on Linux X11 with fresh profiles and synthetic data. Local speech recognition used a virtual microphone. Physical microphones, Wayland, macOS, Windows, installer upgrades and other models were outside this run. Keep these scores separate from the paired desktop results.

## Earlier desktop checks

The [#599 report](https://github.com/Valen-Team/Valen-Skydive/pull/599) records the retired paired harness. Its results are excluded from Product E2E.

The [earlier 30 engineering checks](https://github.com/Valen-Team/Valen-Skydive/pull/166) remain in the archive. Their 10 controlled fixtures and 20 simulated protocols cannot establish autonomous completion on a live desktop.

## Choose a measurement

- [Time to a proposed action](benchmark.md) covers a single target in a static image.
- [Recorded trials](https://github.com/Valen-Team/valen-skydive/tree/main/docs/benchmarks) include failed attempts as well as successful runs.
- [Run and test](testing.md) covers the current source tree.
