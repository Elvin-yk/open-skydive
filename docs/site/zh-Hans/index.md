---
title: "Open Skydive"
slug: /
description: "随时可接管的开源桌面 AI 助手，支持 macOS、Windows 与 Linux。悬浮胶囊与 Skywing 桌面伙伴、应用级隐私遮挡、本机文档处理、内置离线语音、蓝色虚拟指针与 Esc 瞬时接管。"
mdx:
  format: mdx
---

# Open Skydive 文档

动口或打字跨应用协作，支持 macOS、Windows 与 Linux。蓝色虚拟指针先瞄准再点击，关键操作在悬浮胶囊中由你把关，轻按 **Esc** 即可瞬间暂停、追问刚才做了什么、中途改口或人工接管。可以先免安装体验浏览器练习画布，或直接下载内置中英文离线语音的最新桌面版。

![Open Skydive：悬浮胶囊离线听写、蓝色虚拟指针预瞄保存草稿、人工确认卡片与 Skywing 桌面伙伴实时联动。](/img/open-skydive/upstream/hero-zh.gif)

*离线语音听写、蓝色指针预瞄、人工审批确认与 Skywing 实时陪伴 — [观看 64 秒真实桌面实录（中文字幕 MP4）](https://github.com/Valen-Team/open-skydive/raw/main/docs/media/quote-to-draft-zh.mp4)。*

## 为什么选择 Open Skydive？

- **下载即说，零环境门槛。** 三平台原生安装包内置 `134 MB` Apache-2.0 中英离线流式语音识别（并可选按需下载 Qwen3-ASR 0.6B / Whisper Base）。滚动、1–48 控件编号、指向并说话、快捷算术、直达网址与本地 OCR 全部零云端延迟运行——不用终端、无需 API Key 即可直接试用。
- **看得见、拦得住，底线清晰。** 点击前先由蓝色虚拟指针预瞄落点。遇到陌生软件可切换**只标注，不操作（只教我）**，只高亮不代点；协作模式提供**每次询问**、**智能审批**与仅本次生效的 **Turbo** 三档，付款、删除、发布、授权、终端命令、敏感输入框与多行文本在任意档位均强制人工确认，按 **Esc** 秒级中断。
- **可选 Valen-Decision 4B 双脑复核。** 日常可用**单脑**轻量执行；开启**双脑**后，**Valen-Decision 4B** 在无标记截图上独立校验语音意图、点击坐标、风险等级与画面结果，双脑意见不一致即自动拦截点击。
- **默认隐私，办公文档绝不改坏原件。** 全程零遥测。独立 MCP 服务不受桌面应用排除规则限制。可选本机 Excel / CSV / Word / PPT / PDF 工具运行在独立 Python 环境中，自动剥离 API 密钥、只读打开源文件、拦截带宏写入（`.xlsm` / `.pptm` / VBA），经预览确认后另存新副本。

| 场景 | 直接说或输入 |
| --- | --- |
| **跨应用比价填表** | 对比左边的 8 套工具包报价，选含运费 2800 元内且 2 个工作日内到货最便宜的一家，填进右侧采购单并存为草稿。 |
| **只教我，不代点** | 告诉我这个图表怎么导出成 SVG，只在屏幕上标出下一步，不要替我点击。 |
| **本机处理办公文档** | 在 `budget.xlsx` 里标出超预算的行并新增汇总表，先给我看修改预览，再另存为新副本。 |
| **提取日历草稿** | 读取这封邮件里的会议时间和时区，帮我生成一条日历草稿。 |
| **中途改口与叫停** | 等等，标题照旧，改选晚场，填好后先别发送。 |

## 悬浮胶囊与 Skywing 桌面伙伴

可将控制栏收窄为不挡窗口的悬浮胶囊，实时展示听写转写、步骤历史抽屉、内联审批卡与一键**停止**按钮；搭配可选的原创 **Skywing** 桌面伙伴，随任务状态实时联动、自动避让鼠标，并支持深色主题与点击穿透。

![悬浮胶囊各状态、浅色与深色主题及 Skywing 桌面伙伴七种实时状态动图展示](/img/open-skydive/upstream/capsule-skywing-zh.gif)

| 组件 | 亮点 |
| --- | --- |
| **悬浮胶囊** | 小 / 中 / 大三档尺寸、浅色与深色主题、实时回复气泡、步骤历史抽屉，以及一键收进托盘（立即停止麦克风、应用内截屏与实时语音）。 |
| **Skywing 桌面伙伴** | 原创 7 种实时动态状态、自动避让鼠标、静态模式、点击穿透切换与自定义本地皮肤导入。 |

<Cards>
<Card title="在线体验 Demo" href="pathname:///open-skydive/demo/" icon="zap">直接在浏览器打开交互画布，免下载、免账号、免 API Key 体验「夜航现场」海报和选座练习。</Card>
<Card title="快速上手与语音实录" href="/open-skydive/start/quickstart/" icon="rocket">从离线画布、免密钥桌面试用、悬浮胶囊、只教我模式、本机文档处理开始，复现桌面语音操作。</Card>
<Card title="模型、单双脑与隐私" href="/open-skydive/start/models-and-privacy/" icon="bot">连接本机或云端模型，配置应用级允许/仅观察/排除隐私规则与窗口遮挡，了解三档审批与数据流向。</Card>
<Card title="接入 Coding Agent（MCP）" href="/open-skydive/start/mcp/" icon="wrench">通过源码中的独立服务使用 OCR 和视觉核验。服务可能截取整个屏幕，只想分享局部时请传入裁剪好的图片。</Card>
<Card title="安装包与系统权限" href="/open-skydive/start/packaging/" icon="list-checks">下载校验内置 134 MB 中英离线语音包（另支持可选 838 MB Qwen3-ASR 0.6B 与 198 MB Whisper 包）的三平台安装包，支持一行命令、Homebrew、空闲自动更新与 Ubuntu DEB 升级。</Card>
<Card title="性能与全双工基准" href="/open-skydive/reference/performance/" icon="trophy">30 项公开基准套件、全双工流式语音、单双脑决策基准、打包版 Chrome 实测、X11 点击延迟与本地 OCR 复用耗时。</Card>
<Card title="测试与实录复现" href="/open-skydive/reference/testing/" icon="database">自动化测试套件、语音回放与独立 Chromium 浏览器及桌面工作流录像复现命令。</Card>
<Card title="分析证据与实现边界" href="/open-skydive/reference/observations/" icon="book-open">公开行为目标、REA 静态检查记录与 Open Skydive 的独立重实现边界。</Card>
</Cards>

## 最近发布

<RecentReleases product="Open Skydive" limit={3} />

## 下载

<OpenSkydiveDownloads />

终端一行命令安装（默认获取最新发行版并在安装前校验 SHA-256）：

```sh
# macOS（Apple 芯片）或 Linux（x64）
curl -fsSL https://raw.githubusercontent.com/Valen-Team/open-skydive/main/scripts/install.sh | sh

# macOS Homebrew 安装
brew tap valen-team/skydive https://github.com/Valen-Team/open-skydive
brew install --cask valen-team/skydive/open-skydive
```

```powershell
# Windows（64 位 PowerShell）
irm https://raw.githubusercontent.com/Valen-Team/open-skydive/main/scripts/install.ps1 | iex
```

### 代码签名策略（Code signing policy） {#code-signing-policy}

**Windows x64 的 EXE 尚未签名**（SignPath 证书审核中），打开前请核对 [SHA256SUMS.txt](https://github.com/Valen-Team/open-skydive/releases/latest/download/SHA256SUMS.txt)。

Windows 免费代码签名由 [SignPath.io](https://about.signpath.io/) 提供，证书由 [SignPath Foundation](https://signpath.org/) 签发（Free code signing provided by SignPath.io, certificate by SignPath Foundation）。发行安装包均由公开的 [GitHub Actions 流水线](https://github.com/Valen-Team/open-skydive/blob/main/.github/workflows/installers.yml) 从源码自动构建。

- **提交与代码审查（Committers and reviewers）：** [Valen Team 维护成员](https://github.com/orgs/Valen-Team/people)（[`Liuziyu77`](https://github.com/Liuziyu77)、[`SYuan03`](https://github.com/SYuan03)、[`yuhangzang`](https://github.com/yuhangzang)）
- **发版签名审批（Approvers）：** [`yuhangzang`](https://github.com/yuhangzang)
- **隐私策略（Privacy policy）：** Open Skydive 不含任何遥测采集，除非由用户明确触发或配置，不会向任何外部网络系统传输信息。各模式的数据流向与第三方模型服务说明见[隐私策略](/open-skydive/start/models-and-privacy/#privacy-policy)。

## 社区与链接

欢迎加入 [Valen Team Discord](https://discord.gg/TcVX8ks7bw)、查看[微信交流群页面](/community/)、体验 [Hugging Face Space](https://huggingface.co/spaces/Valen-Team/Open-Skydive?lang=zh)，或阅读 [Open Skydive 技术报告（PDF）](https://github.com/Valen-Team/open-skydive/blob/main/assets/Open-Skydive.pdf)。

Open Skydive 由 [Valen Team](https://github.com/Valen-Team) 基于 Apache 2.0 协议独立开源。源码仓库：[Valen-Team/open-skydive](https://github.com/Valen-Team/open-skydive)。
