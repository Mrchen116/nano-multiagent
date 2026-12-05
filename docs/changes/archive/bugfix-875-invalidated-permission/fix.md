# bugfix-875 · 停用 Agent 导致审批失效态触发 PA 断连循环及前后端契约对齐

## 原始报告

> 线上清理旧 Agent 时停用 `yy` / `default-agent` 后，`mac-mini` 节点陷入 30s 间隔 `close_code: 1011` 重连死循环，同节点 Personal Agent 持续离线，无法修改策略或继续操作。
>
> 用户原话：
> - 「这个bug你觉得正确的用户体验应该是咋样」
> - 「帮我修吧」
> - 「按快修流程啊，缺啥补啥」

## 现象、根因与验收范围

| 场景 | 根因 | 完成条件 |
|---|---|---|
| 停用带未决审批的 Agent 后同节点 PA 断连死循环 | `apps/im-server/src/agent-lifecycle.ts` 与 `apps/im-server/src/collaboration.ts` 在停用/收紧协作范围时将未决审批更新为 `status: 'invalidated'` 并附带 `reason`，同时发出 `message.completed` 事件；但 `packages/product-contracts/src/im-chat-http.ts` 中 `fullPermission.status` 枚举漏掉 `'invalidated'` 且缺少可空 `reason`（普通审批提交也会写入 `reason: null`），导致 `pa.observations.read` 触发 `GatewayReplyError` 被 `gateway.ts` 以 WebSocket `1011` 持续断开。 | `im-chat-http.ts` 与生成的 iOS `NativeHTTPValidation.js` 接受 `status: 'invalidated'` 及可空 `reason`；即使历史 `pa_source_events` 指向带 `invalidated` 或 `reason: null` 审批卡的消息，`pa.observations.read` 与 `GET /im/v1/conversations/:id/messages` 均通过契约校验，不触发 `1011`。 |
| 停用/收紧协作范围产生的系统清理中断吵醒 PA | `personal_observation_event` 触发器将带 `interruption_reason`（`agent_disabled` / `collaboration_scope_restricted`）的清理 `message.completed` 当作普通聊天完成写入 `pa_source_events`。 | 触发器跳过上述两类系统清理中断事件，不生成无意义的 PA 观测任务。 |
| Web / iOS 聊天页展示已失效审批卡片 | Web `PermissionCard` 与 `mergePermissionRequests`、iOS `ChatPermissionCard` 均只识别 `pending` / `submitted` / `resolved`，遇到 `invalidated` 时无法正确展示只读失效态；Web `message.completed` reducer 未同步更新 `permission_requests`。 | Web 与 iOS 均将 `invalidated` 渲染为不可点击的只读失效态，保留原操作摘要并按 `reason` 显示中英文原因；Web 收到带 `permission_requests` 的 `message.completed` 时无需刷新即可实时切换卡片状态。 |

## 契约增量说明

`no spec delta`：本次修复恢复 `agent-lifecycle.ts` / `collaboration.ts` 已落盘 `invalidated` 审批状态与共享协议、触发器和客户端展示的一致性，未引入新的长期产品能力边界，不修改 `docs/specs/` 既有规范条款。

## 本次审查安排

按 `change-fast-close` 组合以下验证与审查：
1. 独立代码与契约审查（核对跨包契约、SQLite 触发器三值逻辑、Web/iOS 状态合并与生成物一致性）。
2. 真实跨进程产品旅程验证（隔离 `daily` 栈实测 IM + Node + PA 真实 WebSocket 停用链路及历史 `pa_source_events` 回放）。
3. 真实 Web 前端体验自检（真实 Chromium 桌面与移动宽度截图核对视觉层次、对比度、摘要可读性与 WebSocket 无刷新实时切换；iOS 端走编译、原生契约投影与模拟器 `XCTest`）。

## 修复

1. **共享契约与生成产物**：在 `packages/product-contracts/src/im-chat-http.ts` 为 `fullPermission` 补齐 `'invalidated'` 状态与可空 `reason` 字段（`text` / `string.nullish()`，兼容历史审批提交写入的 `reason: null` 及失效原因字符串；`packages/product-contracts/src/chat.ts` 同步补齐 `ChatPermission.reason?: string | null`），并运行 `scripts/generate-client-contracts.ts` 同步更新 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
2. **PA 观测触发器**：在 `apps/im-server/src/schema.sql` 的 `personal_observation_event` 触发器中排除 `interruption_reason IN ('agent_disabled', 'collaboration_scope_restricted')` 的 `message.completed` 清理事件（使用 `COALESCE` 避免 SQLite 三值逻辑误过滤正常 `message.completed`；`db.ts` 启动时自动重建触发器，无需额外迁移）。
3. **Web 端（含 Desktop WebView 共享）**：
   - 更新 `chat-types.ts`、`chat-stream-reducer.ts`（`message.completed` 同步 `permission_requests`，且 `permission.submitted` 忽略已处于 `resolved`/`invalidated` 终态的回退）与 `chat-workspace-page.tsx`（`mergePermissionRequests` 终态权重含 `invalidated: 2`）。
   - 在 `permission-card.tsx` 中新增只读 `invalidated` 分支（无操作按钮/输入框，`tool_input.description` 缺失时回退展示 `request.question`），并在 `global.css` 中使用符合 Crewden 浅色阅读面的白底虚线只读样式（位于 `.chat-permission-desc` 之后，清除深色卡片黑底与琥珀色左边框，并支持窄屏换行）。
4. **iOS 原生端与停用提示文案对齐**：在 `ChatModels.swift` 增加 `ChatPermission.reason`，在 `ChatMessageView.swift` 的 `ChatPermissionCard` 中以中性只读样式呈现 `invalidated` 及对应原因文案并隐藏交互按钮；按用户界面确认反馈，同步将 Web `agent-lifecycle.tsx` 与 iOS `AgentLifecycleView.swift` 聊天底部停用提示条文案从重复的“不处理新消息”调整为明确说明原因的「`{name} · 已停用` / `新消息会保留，但该 Agent 不会处理。`」。

Platform-Parity-Exempt: Web 与 iOS 已在本 unit 同步实现；macOS/Windows Desktop 主窗口共享 Web 聊天渲染层无需独立改动；Node 端未变更协议字段。

## 验证

完整审查结论、真实隔离栈运行证据、视觉自检修正记录、限制项与资源回收核验见 [review.md](review.md)。
