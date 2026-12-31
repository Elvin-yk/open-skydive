# 设备测试报告模板

[English](testing.md#sharing-a-device-report) · [第一次使用 Valen Skydive](getting-started.zh-CN.md)

只测一个步骤，或者测试失败，也值得提交报告。请尽量回复到已在跟踪该平台或语言的 issue，例如 [Windows 10 和 11](https://github.com/Valen-Team/valen-skydive/issues/144)、[孟加拉语和印地语](https://github.com/Valen-Team/valen-skydive/issues/145)、[X11 上的 Linux 安装包](https://github.com/Valen-Team/valen-skydive/issues/195)、[原生 Wayland](https://github.com/Valen-Team/valen-skydive/issues/196) 或[实时会话打断](https://github.com/Valen-Team/valen-skydive/issues/226)。把下面的模板复制到评论里，填写适用的项目。

## 先分清测试模式

每份报告只写一种测试模式。三种模式验证的内容不同，请分开记录结果。

| 测试模式 | 含义 | 能说明什么 |
| --- | --- | --- |
| 真实设备 | 真人对着真实麦克风说话，应用连接真实服务或使用本机语音包 | 这台设备上的实际体验 |
| 模拟输入 | 用合成语音、录音回放或脚本代替真人说话和操作 | 识别和流程能否重复通过，不代表真实麦克风的效果 |
| 模拟服务 | 用本机模拟接口代替语音或模型服务商，不发送真实请求 | 应用如何处理预设的响应，不代表线上服务的表现 |

## 提交前先检查

请删除以下内容，并用文字描述屏幕上的情况：

- API 密钥、账号和其他凭据
- 麦克风录音和其他私人音频
- 私人屏幕内容、截图和姓名

## 模板

```markdown
### 设备测试报告

- **操作系统和版本：**
- **设备：** <!-- 型号、CPU、内存 -->
- **应用版本或提交：**
- **构建方式：** <!-- 安装包或源码 -->
- **测试模式：** <!-- 真实设备、模拟输入或模拟服务 -->

**操作步骤**

1.
2.
3.

**预期结果：**

**实际结果：**

**跳过的检查和原因：**

<details>
<summary>可选信息</summary>

- **显示缩放：** <!-- 例如主显示器 150% -->
- **显示服务器：** <!-- X11、原生 Wayland 或 XWayland -->
- **语音语言和输入方式：** <!-- 例如普通话加按住说话，或键入指令 -->

</details>
```
