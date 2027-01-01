---
title: Performance archive
description: Read the first native Product E2E and Smoke results, their testing limits and the separate paired desktop measurements.
---

# Performance archive

## Native product results

Skydive passed **7/12** on the [first Product E2E run](https://github.com/Valen-Team/Valen-Skydive/pull/604), including **4/6** in the Smoke subset. Both scores use the same first attempts. The scorer checked what changed in the target apps, including intermediate steps and saved files.

- **P01 and P10** completed only the first step. The editor opened a launcher file instead of a blank document. The workflow test entered text but found no save control in the desktop bar.
- **P05 and P11** stalled while rechecking targets. The requested field and checkbox stayed unchanged in P05. The second window never saved the redirected edit in P11.
- **P09** stopped at a partial English transcript. In a separate diagnostic, the operator waited longer to release push-to-talk and focused the bar before pressing Esc. Interruption and recovery then passed. The original failure still counts and its cause remains uncertain.

The [test at `eda2998`](https://github.com/Valen-Team/Valen-Skydive/blob/main/docs/performance.md#native-product-results) used Gemini Helium on Linux X11 with fresh profiles and synthetic data. Local speech recognition used a virtual microphone. Physical microphones, Wayland, macOS, Windows, installer upgrades and other models were outside this run. Keep these scores separate from the paired desktop results.

## What counted as success?

In the [paired desktop runs](https://github.com/Valen-Team/Valen-Skydive/pull/599), the undo task ended with the correct file. The editor never showed the required replacement text on its own. The independent scorer caught that missed step even though the vision agent and its verifier both reported success.

Read the [paired results](https://github.com/Valen-Team/Valen-Skydive/blob/main/docs/performance.md#paired-desktop-results) in three parts. The reference checks feasibility. The vision agent attempts 15 operational tasks and 15 protection cases. A protection case can pass when the system prevents a click. The fixed runs do not measure generalization.

## Which 30 tasks?

The [30 + 12 plan](testing.md) counts 42 scenarios. The [earlier 30 engineering checks](https://github.com/Valen-Team/Valen-Skydive/pull/166) remain in the archive outside that count. Their 10 controlled fixtures and 20 simulated protocols cannot establish autonomous completion on a live desktop.

## Choose a measurement

- [Time to a proposed action](benchmark.md) covers a single target in a static image.
- [Recorded trials](https://github.com/Valen-Team/valen-skydive/tree/main/docs/benchmarks) include failed attempts as well as successful runs.
- [Run and test](testing.md) covers the current source tree.
