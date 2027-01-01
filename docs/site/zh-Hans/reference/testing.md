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

## 验证改动

运行 `npm test` 检查基本功能。测试桌面操作时，按[测试指南](https://github.com/Valen-Team/valen-skydive/blob/main/docs/testing.md)隔离测试环境。当前版本支持的命令见 [package.json](https://github.com/Valen-Team/valen-skydive/blob/main/package.json)。

报告回归问题时，附上提交号，并注明使用的是全新配置还是从旧版升级的配置。
