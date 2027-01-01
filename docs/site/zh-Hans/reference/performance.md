---
title: 性能记录
description: 对比历史结果时，先核对软件版本、测试输入和任务完成标准。
---

# 性能记录

## 怎样才算完成？

早期的 30 项测试中，10 项在受控环境下运行，20 项使用模拟流程。例如，脚本可以验证助手是否发出了保存指令。要确认文件确实写入，还得在真实应用中检查结果。

[历史报告](https://github.com/Valen-Team/valen-skydive/blob/main/docs/performance.md)按测试类型列出结果，并附原始记录。

## 选择要看的数据

- [单次操作延迟](benchmark.md)衡量模型从静态图片中定位一个按钮需要多久。
- [逐次试验记录](https://github.com/Valen-Team/valen-skydive/tree/main/docs/benchmarks)保留了成功和失败的样本。
- 要验证当前版本，按[源码测试指南](testing.md)运行。
