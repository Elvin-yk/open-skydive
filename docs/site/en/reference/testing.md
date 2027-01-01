---
title: Run and test
description: Run the current source checkout on a graphical desktop. For installers, use the installation guide instead.
---

# Run and test

## Launch from source

Install Node.js 22.12+ and npm. Keep optional platform dependencies enabled.

```sh
git clone https://github.com/Valen-Team/valen-skydive.git
cd valen-skydive
npm ci
npx install-electron
npm start
```

A fresh profile opens the [setup wizard](../start/quickstart.md). For the browser preview alone, run `npm run build:demo` and open `out/open-skydive.html`. The preview cannot control desktop apps.

## Choosing a desktop test

The **30 + 12** plan separates desktop regression from native product acceptance.

**Available from source.** The [30 paired scenarios](https://github.com/Valen-Team/Valen-Skydive/pull/599) run once with a deterministic reference and once with a frozen vision agent. Both start from equivalent clean states. An independent scorer checks what changed. Follow the [Linux X11 setup](https://github.com/Valen-Team/Valen-Skydive/blob/main/docs/testing.md#paired-desktop-regression) before using `npm run qa:desktop`. Use a disposable desktop with synthetic data. The opt-in vision run sends permitted screenshots to a model provider and can incur charges.

**Native product acceptance.** The [first run](https://github.com/Valen-Team/Valen-Skydive/pull/604) covered all 12 scenarios in [#598](https://github.com/Valen-Team/Valen-Skydive/issues/598). Requests enter through the floating bar or microphone. Skydive handles routing, planning, approvals and execution. An independent scorer checks what happened in the target apps.

Follow the [Product E2E runbook](https://github.com/Valen-Team/Valen-Skydive/blob/main/tools/product-e2e/README.md) in a disposable Linux X11 guest with synthetic data. Live runs require explicit permission to send shared screen content to a model provider and may incur charges. You can [rescore saved runs offline](https://github.com/Valen-Team/Valen-Skydive/blob/main/docs/testing.md#native-product-acceptance). `qa:desktop` runs only the paired suite.

- **Smoke** covers P01, P03, P04, P06, P08 and P11 for daily checks.
- **Product E2E** covers P01–P12 once after product behavior changes. Reuse those six results for Smoke.
- **Full Regression** covers **42 scenarios in 72 initial runs** (30 × 2 + 12) before a major release. Report each suite separately.
- **Hidden Evaluation** sits outside the 42. Freeze the agent and protocol before selecting unseen private tasks. Retire them after review.

[Run selections and reporting rules](https://github.com/Valen-Team/Valen-Skydive/blob/main/docs/testing.md#desktop-evaluation-plan) · [How to read results](performance.md)

## What to test

Use the [test guide](https://github.com/Valen-Team/valen-skydive/blob/main/docs/testing.md) for commands, display isolation and device reports. Check the [package scripts](https://github.com/Valen-Team/valen-skydive/blob/main/package.json) in the checkout you're testing. For a regression, record the commit and whether you started with a fresh or upgraded profile.
