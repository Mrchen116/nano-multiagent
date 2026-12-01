# bugfix-843: 移除桌面客户端重复的新消息弹窗

## Relations

- Related: [bugfix-809 桌面通知隐私与系统投递](../bugfix-809-desktop-notification-privacy/fix.md)、[refactor-800 五端契约与通知收敛](../refactor-800-multi-platform-parity/motivation.md)。

## 原始报告

> 另外一个独立的问题，现在在Mac Desktop里，明明已经接入了Mac的通知系统了，为什么现在有新消息来，我在Desktop的左上角仍然会有一个应用内的一个弹出消息，就很怪。我觉得应该去掉这个。

> 你顺便看一下Windows上是不是也有这个问题。如果有的话，也要顺带修上。

未附截图。已确认范围：移除有独立系统通知路径的桌面客户端中的全部全局应用内通知浮层（`InAppToast`，包含普通消息、提及、Agent 回复以及 `chat_permission` / `work_permission` 等审批提示），保留原生系统通知、未读标记、会话预览和其他应用内操作反馈；不改 Web、其他平台，不发布或安装客户端。

## 现象 / 复现

在 macOS Desktop 打开不同聊天或设置等页面时，符合提醒资格的新消息或待决工具权限审批会在窗口左上角另显示带预览和跳转入口的 4 秒自动消失浮层，和系统通知是两个界面。当前源码中 Windows Desktop 使用同一装配路径和无平台判断的应用内通知浮层，且该平台也有自己的系统通知出口，符合顺带修正的条件；这是代码核实，不是 Windows 真机观察。

- macOS / Windows Desktop 收到另一会话符合提醒资格的普通消息、提及、Agent 回复或待决工具权限审批时，主窗口不再另弹左上角 `InAppToast`；原有系统通知按系统设置呈现，未读列表、预览及系统角标继续更新，通知点击跳转保持原状。
- 实际运行时审批均落在聊天内（单会话审批与外部 Worker 主人私聊审批卡），可直接复用聊天未读、预览与原生系统通知，无需在桌面端保留半截审批浮层。用户关闭系统通知时，窗口不再用这一额外浮层绕过选择，仍可通过未读及消息列表获知。Web 浮层及其他应用内操作反馈保持原有行为。

## 根因

`origin/develop` 基线 `0dd485d4f`：Desktop 主窗口与 Web 共用 `App.tsx` 和 `useGlobalMessageToast`。前端从 `/im/ws/user` 消费消息事件以更新未读和预览，也在同一路径上生成各端共用的左上角 `InAppToast`；`refactor-800` 的 `43d69477b` 在此接入统一通知 hint，没有将这个消息浮层和浏览器系统通知一起划分宿主边界。`notification-api.ts` 的 Desktop 判断只封装浏览器 Notification API，并不约束 React 浮层。

两端宿主另启动 Rust 通知 daemon，独立消费同一流并投影未读，依据会话聚焦、静音、提及及回放规则提交各自系统通知：macOS `NSUserNotificationCenter.deliverNotification`，Windows `ToastNotificationManager` 使用 Crewden AUMID 的 `ToastNotifier.Show`。`bugfix-809` 移除的是原生宿主额外自绘窗，不是当前复用的 React 组件；既有契约不新增绕过系统选择的替代投递，Windows 系统提交失败直接结束该次提醒，React 新消息浮层也不读取权限或系统投递结果。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 消息与审批浮层 | 两个宿主完全停止应用内通知浮层（含新消息与审批）；原生系统通知、未读预览、Web 和其他操作反馈不变 | 独立代码审查 | 核对真实桌面启动上下文与宿主投递出口；以合成用户事件验证 Mac、Windows、Web 的 DOM 以及聊天列表未读与预览；不连接真实账号，不模拟系统 UI 已验证。 |

## 修复

- 在两个平台的共享前端中，用真实 Desktop 宿主注入的启动上下文区分运行端。在 `useGlobalMessageToast` 的三条 `setToast` 路径（`work_permission`、canonical `notification_hint`、`notification_hint` 缺失的兼容分支）中均对 Desktop 停止弹出 `InAppToast`；聊天未读与列表预览、宿主原生通知实现和 Web 逻辑不变。无迁移。
- [Desktop 契约增量](specs/im/desktop-client.md)。
- Platform-Parity-Exempt: macOS / Windows Desktop 共用同一 WebView bundle、均使用宿主原生通知；仅在真实 Desktop 上下文抑制全局应用内通知浮层，非 Desktop 的 Web 与原生 iOS 提醒均不改，也无需变更宿主／Node。
- 版本边界：变更位于 Desktop `app` 归档中的 WebView 静态资源，不改原生宿主协议；只有当前客户端切换到包含该修复的桌面发行资源后才生效。单独更新网页或 IM 服务端不能替换已安装客户端正在加载的资源。

## 验证

- `message-toast-source.test.tsx` 注入合成用户流事件，走真实 React hook 与浮层组件。覆盖普通消息、提及、Agent 回复、无 hint 消息、带/无 hint 聊天审批和 `work_permission`：在 macOS / Windows Desktop 下均不弹出左上角 `InAppToast` 且聊天列表未读与预览正常更新，在 Web 对照下全部保持显示。通知、浮层与相关 conformance 套件通过，TypeScript 类型检查、Vite 构建、docs-check 与契约检查通过。
- 系统送达和角标路径以同版本代码核对为依据，当前变更未修改宿主。不在运行中的用户 App 发送消息；本轮未观察 macOS / Windows 系统通知中心的真实呈现，特别是 Windows 未做真机验证。
