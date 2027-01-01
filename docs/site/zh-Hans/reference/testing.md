---
title: 从源码运行与测试
description: 在有图形界面的电脑上启动 Skydive。只想试用桌面版，可以直接下载安装包。
---

# 从源码运行与测试

## 启动桌面版

准备 Node.js 22.12 或更高版本和 npm。安装时保留当前平台的可选依赖。

```sh
git clone https://github.com/Valen-Team/valen-skydive.git
cd valen-skydive
npm ci
npx install-electron
npm start
```

首次启动会打开[设置向导](../start/quickstart.md)。如果只想预览界面，运行 `npm run build:demo`，用浏览器打开 `out/open-skydive.html`。预览页无法控制桌面应用。

## 怎样选择桌面测试

**30 + 12** 方案把桌面执行与安全回归、原生产品验收分开报告。

**源码已支持[30 个配对场景](https://github.com/Valen-Team/Valen-Skydive/pull/599)。** 确定性参考脚本和冻结的视觉 Agent 从等价的干净环境开始，各跑一次，再由独立评分器核对实际变化。运行 `npm run qa:desktop` 前，请按 [Linux X11 测试指南](https://github.com/Valen-Team/Valen-Skydive/blob/main/docs/testing.md#paired-desktop-regression)准备一次性桌面和合成数据。另行启用视觉评测时，会将共享范围内的截图发送给模型提供方，可能产生费用。

**原生产品验收。** [首轮实测](https://github.com/Valen-Team/Valen-Skydive/pull/604)覆盖了 [#598](https://github.com/Valen-Team/Valen-Skydive/issues/598) 的全部 12 个场景。测试者从悬浮栏或麦克风输入请求，由 Skydive 完成路由、规划、审批和执行。独立评分器核对目标应用中的实际变化。

按 [Product E2E 运行指南](https://github.com/Valen-Team/Valen-Skydive/blob/main/tools/product-e2e/README.md)准备一次性 Linux X11 虚拟机和合成数据。实跑会将共享范围内的屏幕内容发给模型提供方，可能产生费用，需事先获得明确授权。已有记录可以[离线重新评分](https://github.com/Valen-Team/Valen-Skydive/blob/main/docs/testing.md#native-product-acceptance)。`qa:desktop` 只运行配对回归。

- **日常冒烟（Smoke）** 只跑 P01、P03、P04、P06、P08、P11。
- **产品验收（Product E2E）** 在产品行为变更后直接跑一遍 P01–P12。其中 6 项同时给出冒烟结果，无需重跑。
- **完整回归（Full Regression）** 用于重要版本发布前，共 **42 个场景，首轮 72 局**（30 × 2 + 12），各组分别报告。
- **隐藏评测（Hidden Evaluation）** 在 42 个场景之外，冻结 Agent 和评测协议后再抽取未见私有题。题目揭晓后即退役。

[场景选择和报告规则](https://github.com/Valen-Team/Valen-Skydive/blob/main/docs/testing.md#desktop-evaluation-plan) · [怎样解读结果](performance.md)

## 验证改动

运行 `npm test` 检查基本功能。测试桌面操作时，按[测试指南](https://github.com/Valen-Team/valen-skydive/blob/main/docs/testing.md)隔离测试环境。当前版本支持的命令见 [package.json](https://github.com/Valen-Team/valen-skydive/blob/main/package.json)。

报告回归问题时，附上提交号，并注明使用的是全新配置还是从旧版升级的配置。
