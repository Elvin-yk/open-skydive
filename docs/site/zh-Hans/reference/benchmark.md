---
title: 单次操作延迟
description: 用同一张图片上的「Save note」按钮，对比先用 OCR 识别文字和直接传图两种方式。
---

# 单次操作延迟

## 从哪一刻开始计时？

每轮都用同一张[测试图片](https://github.com/Valen-Team/valen-skydive/blob/main/tests/note.jpg)，图片载入内存后开始计时。一种方式先用 OCR 提取文字和位置，另一种直接发送图片。

模型给出的第一个操作是点击，且坐标落在按钮内，才算命中。计时到此结束，全程不移动鼠标。

## 怎么读结果？

**先看命中次数，再比延迟中位数。** 中位数只统计命中的轮次，超时不会计入。查看[逐轮耗时、超时记录和复现步骤](https://github.com/Valen-Team/valen-skydive/blob/main/docs/benchmark.md)，复现时会产生 API 调用费用。

完整任务的测试结果见[性能记录](performance.md)。
