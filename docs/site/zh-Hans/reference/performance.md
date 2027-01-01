---
title: 性能记录
description: 查看原生产品验收和冒烟测试的首轮结果、测试边界，以及单独报告的桌面配对回归成绩。
---

# 性能记录

## 原生产品验收结果

Skydive 在[首轮产品验收（Product E2E）](https://github.com/Valen-Team/Valen-Skydive/pull/604)中通过 **7/12**。其中 6 项冒烟测试（Smoke）通过 **4/6**，直接取自同一轮。独立评分器核对目标应用的实际变化，包括中间步骤和保存的文件。

- **P01 和 P10** 只完成了第一步。P01 打开了启动器文件，没有得到空白文档。P10 输入了文字，但桌面悬浮栏没有保存工作流的入口，无法重放。
- **P05 和 P11** 在反复核对目标时停下。P05 的输入框仍为空，复选框也未勾选。P11 切换窗口后，第二个窗口没有保存新内容。
- **P09** 只识别出部分英文指令。单独诊断时，测试者延长了语音播放结束到松键的间隔，并在按 Esc 前聚焦悬浮栏，打断和恢复均成功。首测失败原因尚未确定，仍按失败计。

[本次实测](https://github.com/Valen-Team/Valen-Skydive/blob/main/docs/performance.md#native-product-results)在 Linux X11 上运行 `eda2998` 版本，使用 Gemini Helium。每题使用全新配置和合成数据，语音经虚拟麦克风输入，在本地识别。未覆盖实体麦克风、Wayland、macOS、Windows、安装升级或其他模型。原生产品验收和桌面配对回归分别报告。

## 怎样才算完成？

在[桌面配对评测](https://github.com/Valen-Team/Valen-Skydive/pull/599)的撤销任务中，视觉 Agent 最后保存的文件正确，但中途没有按要求替换整篇文字。Agent 自报完成，模型验收也放行了。独立评分器核对编辑器的中间状态后，判定任务失败。

查看[配对回归结果](https://github.com/Valen-Team/Valen-Skydive/blob/main/docs/performance.md#paired-desktop-results)时，分开看三项。确定性参考执行验证任务能否在预算内完成。视觉 Agent 的 15 道操作题考查任务完成情况，另外 15 道保护题中，有些要求系统成功阻止点击。固定题成绩不能说明泛化能力。

## 两套 30 题有什么区别？

[30 + 12 方案](testing.md)共 42 个场景。[早期 30 项工程回归](https://github.com/Valen-Team/Valen-Skydive/pull/166)单独保留在历史档案中，不计入这 42 个场景。其中 10 项使用受控环境，20 项采用模拟流程，全部通过也不能说明助手能自主完成真实桌面任务。

## 选择要看的数据

- [单次操作延迟](benchmark.md)衡量模型从静态图片中定位一个按钮需要多久。
- [逐次试验记录](https://github.com/Valen-Team/valen-skydive/tree/main/docs/benchmarks)保留了成功和失败的样本。
- 要验证当前版本，按[源码测试指南](testing.md)运行。
