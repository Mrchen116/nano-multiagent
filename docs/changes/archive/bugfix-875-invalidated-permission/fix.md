# bugfix-875 · 停用 Agent 导致审批失效态触发 PA 断连循环及前后端契约对齐

## 原始报告

> 停用历史 Agent（`yy` / `default-agent`）后，`mac-mini` 节点陷入 30s 间隔 `close_code: 1011` 重连死循环，导致同节点 Personal Agent 持续离线，无法通过设置页修改策略或删除旧 Agent。

## 现象、根因与验收范围

| 场景 | 根因 | 完成条件 |
|---|---|---|
| 停用带未决审批的 Agent 后同节点 PA 断连死循环 | `apps/im-server/src/agent-lifecycle.ts` 与 `apps/im-server/src/collaboration.ts` 在停用/收紧协作范围时将未决审批更新为 `status: 'invalidated'` 并附带 `reason`，同时发出 `message.completed` 事件；但 `packages/product-contracts/src/im-chat-http.ts` 中 `fullPermission.status` 枚举漏掉 `'invalidated'` 且缺少 `reason`，导致 `pa.observations.read` 触发 `GatewayReplyError` 被 `gateway.ts` 以 WebSocket `1011` 持续断开。 | `im-chat-http.ts` 与生成的 iOS `NativeHTTPValidation.js` 接受 `status: 'invalidated'` 及可选 `reason`；即使历史 `pa_source_events` 指向带 `invalidated` 审批卡的消息，`pa.observations.read` 与 `GET /im/v1/conversations/:id/messages` 均通过契约校验，不触发 `1011`。 |
| 停用/收紧协作范围产生的系统清理中断吵醒 PA | `personal_observation_event` 触发器将带 `interruption_reason`（`agent_disabled` / `collaboration_scope_restricted`）的清理 `message.completed` 当作普通聊天完成写入 `pa_source_events`。 | 触发器跳过上述两类系统清理中断事件，不生成无意义的 PA 观测任务。 |
| Web / iOS 聊天页展示已失效审批卡片 | Web `PermissionCard` 与 `mergePermissionRequests`、iOS `ChatPermissionCard` 均只识别 `pending` / `submitted` / `resolved`，遇到 `invalidated` 时无法正确展示只读失效态；Web `message.completed` reducer 未同步更新 `permission_requests`。 | Web 与 iOS 均将 `invalidated` 渲染为不可点击的只读失效态，并按 `reason` 显示对应中英文说明；Web 收到带 `permission_requests` 的 `message.completed` 时实时切换卡片状态。 |

## 本次审查安排

独立代码与契约审查核对跨包契约变更、触发器过滤边界、Web/iOS 状态合并与失效态交互、以及生成物与五端一致性门禁。

## 修复

1. **共享契约与生成产物**：在 `packages/product-contracts/src/im-chat-http.ts` 为 `fullPermission` 补齐 `'invalidated'` 状态与可空 `reason` 字段（`text`，兼容历史审批提交写入的 `reason: null` 及失效原因字符串；`packages/product-contracts/src/chat.ts` 同步补齐 `ChatPermission.reason?: string | null`），并运行 `scripts/generate-client-contracts.ts` 同步更新 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
2. **PA 观测触发器**：在 `apps/im-server/src/schema.sql` 的 `personal_observation_event` 触发器中排除 `interruption_reason IN ('agent_disabled', 'collaboration_scope_restricted')` 的 `message.completed` 清理事件（`db.ts` 启动时自动重建触发器，无需额外迁移）。
3. **Web 端（含 Desktop WebView 共享）**：更新 `chat-types.ts`、`chat-stream-reducer.ts`（`message.completed` 同步 `permission_requests`，且 `permission.submitted` 忽略已处于 `resolved`/`invalidated` 终态的卡片回退）与 `chat-workspace-page.tsx`（`mergePermissionRequests` 终态权重含 `invalidated: 2`），在 `PermissionCard` 中新增只读失效态渲染、样式及中英文文案。
4. **iOS 原生端**：在 `ChatModels.swift` 增加 `ChatPermission.reason`，在 `ChatMessageView.swift` 的 `ChatPermissionCard` 中以中性只读样式呈现 `invalidated` 及对应原因文案，禁用交互按钮。

Platform-Parity-Exempt: Web 与 iOS 已在本 unit 同步实现；macOS/Windows Desktop 主窗口共享 Web 聊天渲染层无需独立改动；Node 端未变更协议字段。

## 验证

- 服务端契约与生命周期回归：`apps/im-server/tests/agent-lifecycle.test.ts`、`collaboration-scope.test.ts`、`personal-agent*.test.ts` 与 `packages/product-contracts/tests/` 全量通过；验证停用清理不写入 `pa_source_events`，且历史 `invalidated` 审批消息通过 `chatHttp.listMessages` 与 `Gateway.handle('pa.observations.read')` 完整校验。
- Web 前端：`permission-card.test.tsx`、`chat-stream-reducer.test.ts`、`chat-workspace.integration.test.tsx` 与 `tsc --noEmit` 通过。
- iOS 原生：`src/IM/ios/scripts/tests/native-http-projections.ts` 及 iOS 模拟器 `ChatStateTests/testInvalidatedPermissionRequestDecodesReasonAndPassesNativeHTTPValidation` 通过。
- 门禁：`pnpm build`、`pnpm typecheck`、`pnpm check:client-contracts`、`pnpm inventory:contracts`、`pnpm check:ios-runtime`、`./scripts/docs-check` 与 `scripts/check_platform_parity.py` 核验结果见 [review.md](review.md)。
