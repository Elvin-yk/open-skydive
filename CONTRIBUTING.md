# Contributing to Open Skydive

[简体中文](#简体中文)

A short reproduction, a translation fix or a test for a platform you use can all help. Please follow our [code of conduct](CODE_OF_CONDUCT.md).

## Where to start

- **Possible security or privacy vulnerability?** [Report it privately](SECURITY.md). This includes an action taken without approval or content captured outside the shared area.
- **Bug or accessibility barrier?** [Search existing issues](https://github.com/Valen-Team/open-skydive/issues) and [open a report](https://github.com/Valen-Team/open-skydive/issues/new/choose) if needed. Tell us whether you used the practice canvas or the real desktop, what you tried and what happened. A short example with fictional data is enough.
- **Feature idea or unverified concern?** [Propose a change](https://github.com/Valen-Team/open-skydive/issues/new?template=feature_request.yml). Describe the task, the obstacle and how to check the result. If you only suspect a problem from reading code, link the relevant lines and ask for help reproducing it.
- **New platform, standalone client or major architectural change?** Open Skydive focuses on desktop apps. Describe the scope and design in the issue. Discuss changes to permissions, storage or desktop control before implementation.

You can write in English or Chinese. Remove keys, tokens, personal details and private window contents before posting logs or screenshots.

## Issue first

This process applies to new PRs, including fixes, features, platform support, performance improvements, refactors, tests and documentation. PRs already open when the policy takes effect follow the previous process.

1. **Find or open an issue.** Add evidence to an existing report when possible. For bugs, include the version, environment, minimal steps, expected and actual results, impact and a redacted example of the failure.
2. **Wait for a maintainer.** Reports and proposals start at `needs triage`. For `needs reproduction`, add a minimal example. A `confirmed` bug still needs agreement on the fix. For `duplicate` or `wontfix`, follow the linked issue or the maintainer's decision.
3. **Claim the work.** Once a maintainer approves the scope and adds `ready for PR`, comment with the part you want to take and wait for assignment. Reuse an existing `good first issue`. After two days without a PR or an update from the assignee, the work is open to others again.
4. **Open one focused PR.** Link the approved issue with `Closes #123` for a complete fix or `Refs #123` for an agreed part of a larger issue. Keep at most **two PRs awaiting review** at a time unless a maintainer agrees to more.

GitHub Actions checks open PRs when CI is requested and on a 15-minute schedule. Each PR description must link to an open issue in this repository marked `ready for PR` and assigned to the PR author. If none qualifies, the bot explains why and closes the PR. After approval, update the description and reopen the same PR.

Dependabot updates are exempt. For a typo, broken link or internal maintainer task, explain the exception and ask a maintainer to add `issue-exempt` to the PR before reopening it.

AI tools are welcome. You are responsible for every line you submit. Understand the whole change, reproduce bugs yourself and explain how you verified the result. Leave out speculative safeguards, unnecessary abstractions and unrelated refactors.

## Sending a change

1. Fork the repository and create a branch from the latest `main`. Look for [related pull requests](https://github.com/Valen-Team/open-skydive/pulls) to avoid duplicating work.
2. Follow the [source setup](README.md#build) with Node.js 22.12+ and npm. Use the practice canvas or a disposable document for examples.
3. Keep the change focused. For a bug fix, add a regression case when practical. For example, “Meet tomorrow at 15:15 for 30 minutes” in Shanghai should produce a 15:15–15:45 event.
4. Run the checks that exercise your change. For a grid change, try `node --test tests/grid.test.mjs`. For a UI change, see [browser and desktop checks](docs/testing.md). For documentation, check the links and rendered text.
5. Open a pull request against `main`. Explain what changed, how you checked it and which platforms or devices you couldn't test. Mention any change to what the app reads, saves, sends or does before approval.

## 简体中文

复现问题、改进翻译、补充自己常用平台的测试，都是有价值的贡献。参与前请阅读[行为准则](CODE_OF_CONDUCT.md#简体中文)。

### 从哪里开始

- **可能涉及安全或隐私漏洞**，例如未经批准执行操作、截取共享区域外的内容，请[私下报告](SECURITY.md)。
- **遇到故障或无障碍使用困难**，请先[查找已有 Issue](https://github.com/Valen-Team/open-skydive/issues)。如果还没有人报告，可以[新建 Issue](https://github.com/Valen-Team/open-skydive/issues/new/choose)，说明使用的是练习画布还是真实桌面、操作步骤和实际结果。用虚构数据举一个简短的例子即可。
- **想提新功能或讨论待验证的问题**，请[提出改动建议](https://github.com/Valen-Team/open-skydive/issues/new?template=feature_request.yml)，说明任务、遇到的困难和验收方式。如果只从代码推测存在问题，请附上相关代码链接，邀请大家协助复现。
- **想支持新平台、开发独立客户端或大幅调整架构**，请在 Issue 中说明改动范围和设计方案。Open Skydive 目前聚焦桌面应用。涉及权限、存储或桌面控制的改动，请在实现前讨论设计。

中英文都可以。公开日志或截图前，请移除密钥、令牌、个人信息和其他窗口的私密内容。

### 先提 Issue

本流程适用于新提交的 PR，包括故障修复、新功能、平台适配、性能优化、重构、测试和文档。规则生效前已提交的 PR 沿用原流程。

1. **查找或新建 Issue。** 已有相同报告时请直接补充证据。报告故障时，请提供版本、环境、最小复现步骤、预期与实际结果、影响范围和脱敏后的出错示例。
2. **等待维护者确认。** 新报告和建议先标为 `needs triage`。看到 `needs reproduction` 请补充最小复现示例。`confirmed` 仅表示故障已确认，修复范围仍需讨论。遇到 `duplicate` 或 `wontfix`，请查看关联的 Issue 或维护者的说明。
3. **认领任务。** 维护者同意改动范围并标记 `ready for PR` 后，请留言说明想负责的部分，等维护者分配给你。已有 `good first issue` 时直接在原帖认领。认领后两天未提交 PR 也未更新进展，其他人可以重新认领。
4. **一个 PR 只解决一个问题。** 在 PR 中关联获批的 Issue。完整解决问题时写 `Closes #123`，只完成约定的部分时写 `Refs #123`。除非维护者另行同意，每人同时最多有两个待审 PR。

GitHub Actions 会在 CI 触发时检查所有开放的 PR，并每 15 分钟定时复查。PR 正文必须关联本仓库里仍开放、带有 `ready for PR` 标签且已分配给 PR 作者的 Issue。未通过检查时，机器人会留言说明原因并关闭 PR。获得批准后，请更新正文并重新打开原 PR。

Dependabot 更新自动豁免。修正错别字、修复失效链接或处理维护团队内部事务时，请说明原因，等维护者给 PR 加上 `issue-exempt` 标签后再重开。

欢迎使用 AI 工具。你需要理解并对提交的每一行代码负责，亲自复现故障并说明如何验证结果。请避免基于猜测的防御性改动、不必要的抽象和无关重构。

### 提交改动

1. Fork 仓库，从最新的 `main` 创建分支。先看一下[相关 PR](https://github.com/Valen-Team/open-skydive/pulls)，避免重复开发。
2. 准备 Node.js 22.12 或更新版本及 npm，按[源码运行说明](README.zh-CN.md#build)启动项目。示例请使用练习画布或临时文档。
3. 每个 PR 聚焦一个问题。修复故障时尽量补充回归用例。例如，在上海时区输入“明天下午3点15分开会30分钟”，预期日程应为 15:15–15:45。
4. 按改动选择检查。网格相关改动可运行 `node --test tests/grid.test.mjs`。界面改动可参考[浏览器和桌面测试](docs/testing.md)。文档改动请检查链接和渲染效果。
5. 向 `main` 提交 PR，写明改动、验证结果和未覆盖的平台或设备。如果改动影响读取、保存、发送的数据或批准前的行为，请说明具体差异。
