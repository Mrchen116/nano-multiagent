# bugfix-1236 Desktop 后台自动更新未保存表单与附件保护

## 背景与问题（R3-08 + R3-19）

Crewden Desktop 在窗口最小化到托盘后允许后台自动应用已就绪的热更新包（`apps/desktop/src/updater/apply.rs:maybe_auto_apply_when_hidden`），前提是宿主记录的 `has_unsaved_form` 为 `false`。经过端到端审计发现两类根因漏洞会导致后台静默重载 WebView 并丢失用户正在编辑的数据或本地待传文件：

1. **R3-08（未注册易失性本地附件与多处设置/任务表单）**：
   - `composer-draft-store.ts` 仅将已上传完成的 `pending` 附件持久化到 `sessionStorage`，而本地 `File` 队列 `uploads`（状态为 `queued` / `uploading` / `failed`）完全驻留内存，且未接入 `useDesktopUnsavedForm`。隐藏窗口到托盘后静默重载会直接丢弃正在上传或等待重试的文件。
   - 多处可编辑设置弹窗/卡片未注册 `useDesktopUnsavedForm`：
     - `DesktopNetworkProxyEditor`（已计算 `isDirty` 与 `saving`，但未注册）；
     - `NodeRuntimeSettingsSection`（节点执行引擎与安全审核模型设置）；
     - `CustomAcpWorkerModal`（本地自定义 ACP 引擎新增/编辑弹窗）；
     - `ChannelDialog`（`AgentChannelsPanel` 渠道配置与微信扫码验证码流程）；
     - `TaskEditor`（任务新建/编辑弹窗）；
     - `AccountSecurityCard`（内联绑定邮箱与修改密码表单，不含 OAuth 链接流程）。
2. **R3-19（`/desktop/v1/attention` 失败永不重试且缺少单飞串行保护）**：
   - `useDesktopAttentionReporter` 仅在 `useEffect` 触发一次 `reportDesktopAttention(...)`。若该 POST 瞬时失败，`.catch()` 仅清空 `lastReportedSignature = null` 而未安排任何重试定时器或状态变更；用户在同路由继续编辑期间宿主会永远停留在 `has_unsaved_form = false`。
   - 缺少单飞（single-flight）串行控制：快速 `false -> true` 切换时，较慢的旧 `false` 请求若晚于新 `true` 请求到达宿主，会把宿主状态覆写回 `false`。

## 产品决策（D2）

- **D2（已采纳）**：主聊天与所有话题草稿中，凡存在任一处于 `queued`、`uploading` 或 `failed` 状态的本地文件上传条目，均视作易失性未保存内容，必须上报 `has_unsaved_form = true` 阻断后台静默重载（与 `composerBlocksCooperationStart` 语义一致），保护待重试附件；待全部上传进入 `ready`、被移除或清理后立即恢复 `false`，且不影响下次冷启动更新。

## 验收标准

1. 任意会话主输入框或话题输入框存在 `queued` / `uploading` / `failed` 本地附件时，Desktop 上报 `has_unsaved_form = true`；即使切离聊天路由进入设置页仍保持 `true`；上传完成（`ready`）或清除后恢复 `false`。
2. `DesktopNetworkProxyEditor`、`NodeRuntimeSettingsSection`、`CustomAcpWorkerModal`、`ChannelDialog`、`TaskEditor`、`AccountSecurityCard`（邮箱/密码内联表单）在存在未保存编辑或提交中时均上报 `has_unsaved_form = true`，保存/还原/关闭后恢复 `false`；不向草稿存储写入任何代理密码或敏感凭据。
3. `useDesktopAttentionReporter` 作为期望态 vs 已确认态单飞协调器运行：
   - 任意时刻至多一个常规 `/desktop/v1/attention` POST 在途，消除乱序旧 `false` 覆盖新 `true`；
   - 请求失败后保持 `confirmedSignature` 不变，并按有界指数退避（`300ms` → `600ms` → `1200ms` → `2400ms` → 上限 `5000ms`）自动重试直至收敛；
   - 监听 `visibilitychange`、`focus`、`online` 与 `desktopWindowEvents.context`，存在未确认差异时立即取消退避并同步；当页面切入 `hidden` 或 `pagehide` 且期望 `has_unsaved_form = true` 尚未确认时，发送尽力而为的 `keepalive: true` POST。
4. 保持 `/desktop/v1/attention` HTTP 契约向后兼容，不修改 Rust 宿主或共享合约定义。
