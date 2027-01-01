---
title: Performance archive
description: Distinguish paired desktop results, planned product acceptance tests and historical engineering checks.
---

# Performance archive

## What counted as success?

In the [paired desktop runs](https://github.com/Valen-Team/Valen-Skydive/pull/599), the undo task ended with the correct file. The editor never showed the required replacement text on its own. The independent scorer caught that missed step even though the vision agent and its verifier both reported success.

Read the [recorded results](https://github.com/Valen-Team/Valen-Skydive/blob/main/docs/performance.md) in three parts. The reference checks feasibility. The vision agent attempts 15 operational tasks and 15 protection cases. A protection case can pass when the system prevents a click. Keep the [12 planned native product cases](https://github.com/Valen-Team/Valen-Skydive/issues/598) separate. The fixed runs do not measure generalization.

## Which 30 tasks?

The [30 + 12 plan](testing.md) counts 42 scenarios. The [earlier 30 engineering checks](https://github.com/Valen-Team/Valen-Skydive/pull/166) remain in the archive outside that count. Their 10 controlled fixtures and 20 simulated protocols cannot establish autonomous completion on a live desktop.

## Choose a measurement

- [Time to a proposed action](benchmark.md) covers a single target in a static image.
- [Recorded trials](https://github.com/Valen-Team/valen-skydive/tree/main/docs/benchmarks) include failed attempts as well as successful runs.
- [Run and test](testing.md) covers the current source tree.
