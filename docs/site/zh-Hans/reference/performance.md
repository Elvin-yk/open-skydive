---
title: 性能记录
description: 区分桌面配对回归、原生产品验收计划和早期工程测试，了解每组结果能说明什么。
---

# 性能记录

## 怎样才算完成？

在[桌面配对评测](https://github.com/Valen-Team/Valen-Skydive/pull/599)的撤销任务中，视觉 Agent 最后保存的文件正确，但中途没有按要求替换整篇文字。Agent 自报完成，模型验收也放行了。独立评分器核对编辑器的中间状态后，判定任务失败。

查看[实跑结果](https://github.com/Valen-Team/Valen-Skydive/blob/main/docs/performance.md)时，分开看三项。确定性参考执行验证任务能否在预算内完成。视觉 Agent 的 15 道操作题考查任务完成情况，另外 15 道保护题中，有些要求系统成功阻止点击。固定题成绩不能说明泛化能力，[计划中的 12 个原生产品验收场景](https://github.com/Valen-Team/Valen-Skydive/issues/598)另行报告。

## 两套 30 题有什么区别？

[30 + 12 方案](testing.md)共 42 个场景。[早期 30 项工程回归](https://github.com/Valen-Team/Valen-Skydive/pull/166)单独保留在历史档案中，不计入这 42 个场景。其中 10 项使用受控环境，20 项采用模拟流程，全部通过也不能说明助手能自主完成真实桌面任务。

## 选择要看的数据

- [单次操作延迟](benchmark.md)衡量模型从静态图片中定位一个按钮需要多久。
- [逐次试验记录](https://github.com/Valen-Team/valen-skydive/tree/main/docs/benchmarks)保留了成功和失败的样本。
- 要验证当前版本，按[源码测试指南](testing.md)运行。
