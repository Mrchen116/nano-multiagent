# bugfix-1007 桌面聊天收不到系统拖入的文件

## Relations

- Related: [feat-988](../archive/feat-988-multiplatform-chat-ux-polish/spec.md)

## 原始报告

> 我记得我们做了从文件夹拖拽到聊天发文件，为啥windows和mac最新版本都无法使用

> 修复一下

## 现象 / 复现

在 Windows 资源管理器或 macOS Finder 选一份本地文件，拖到 Crewden 可写会话的消息区或话题栏。用户报告两端无法使用。按 [Web 与桌面聊天契约](../../specs/im/web-chat-ux.md#requirement-web-im-全聊天区支持文件拖放)，应显示对应区域的提示，松开只加入目标输入框一次，用户确认后发送。只读区域仍不得上传或跳转。不扩展到整个目录。

## 根因

v2.10.0（04be80de6）与 develop（e8c929fe7）的主窗口在 apps/desktop/src/tray.rs 运行时创建，沿用了 Tauri 的原生拖放处理。锁定的 tauri-runtime-wry 2.12.5 收取原生事件后返回 true。wry 0.57.4 在 Windows 关闭 WebView2 外部投放并注册自己的接收器，在 macOS 消费事件后不再交给 WKWebView。聊天 AttachmentDropzone 只接收网页拖放事件，宿主未转交文件。Mac 实际启用的 2.10.0 前端包包含主区及话题的拖放逻辑。

feat-988（f6291f06d）把热区扩至全聊天区并保留独立话题目标，未改变原有窗口构建方式。其验收覆盖了 Chromium 的网页拖放，未覆盖原生窗口接收系统文件的步骤。未发现曾在两端宿主验证通过的证据。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 桌面文件入口 | 两个平台是否都把系统拖放交还网页，保持单次、分区、只读和导航约束 | change-code-review | 核对主窗口、锁定依赖、宿主回归、原生窗口实验和前端分区测试 |

**关键旅程录屏**：在可用的隔离 macOS 桌面窗口对照修前修后，记录实际覆盖与环境限制。
