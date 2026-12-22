# bugfix-1074 私聊等待状态不依赖 reply_to，收到后续回复或轮次结束/失败即清除

## Relations

- Related: feat-938-agent-dm-status, feat-1006-agent-wait-projection

## 原始报告与确认决策

- 用户确认规则（Q1 + 多端根因对齐）：在 1:1 私聊（同一会话主时间线）中，底部的「消息已接收，等待处理…」等等待状态**不得依赖 `reply_to`**。只要 Agent 在该私聊中发出任意后续回复，或该轮执行完成/失败，等待状态必须干净清除；且需在 **IM Server + Web（含共享前端的 Desktop）+ iOS** 三端同步修复根因，不能只修单端。

## 现象 / 复现

1. 真人在内部 1:1 私聊给 Global Agent（含 DSH 与外部 CLI 运行时如 Codex / Claude Code / Antigravity）发消息后，底部提示「消息已接收，等待处理…」。
2. 若 Agent 通过 `agent.message`（如外部 CLI 或不带 `reply_to` 的 DSH 回复）在私聊主时间线发出后续回复，或回复的 `reply_to` 指向更早消息，底部等待状态仍残留为「消息已接收，等待处理…」或「正在思考…」。
3. 若外部 CLI 轮次未上报 DSH 专属的 `inbox_read_committed` 事件并在之后结束或失败，IM 服务端未建立 `direct_message_turns` 关联，`agent_handling` 持续停留在 `accepted`。

## 根因

1. **IM Server (`apps/im-server/src/message-records.ts`, `apps/im-server/src/work-records.ts`)**：
   - `direct_message_turns` 仅在收到 `inbox_read_committed` 时写入，外部 CLI 仅上报携带 `trigger.kind === 'human'` 与 `trigger.source.messageId` 的 `turn_started` 时无法关联轮次，轮次结束/失败后无法清除 `agent_handling`。
   - `work-records.ts` 处理 `message_sent` 时按 `message_id = COALESCE(reply.quoted, message_id)` 更新 `replied = 1`，当回复引用更早消息或无 `message_sent` 事件时不会结算当前等待消息。
   - `message-records.ts` 的 `senderView()` 仅检查 `relay_tasks`、`direct_message_turns.replied` 与 `turn_status`，未检查同私聊主时间线中是否已有该 Agent 的后续回复或 `agent_processing_failed` 系统失败提示；且 `insert()` / `complete()` 持久化已完成的 Agent 私聊回复时未同步将此前待回复的 `direct_message_turns` 置为 `replied = 1`。
2. **Web / Desktop (`src/IM/frontend/src/features/personal-agent/personal-agent-collaboration.tsx`)**：
   - `directAgentStatus()` 仅通过收集 `message.sender_type === 'agent' && message.reply_to` 的 `quoted` 集合判断消息是否已回复，未携带匹配 `reply_to` 的后续 Agent 回复或 `agent_processing_failed` 系统提示不会清除等待状态。
3. **iOS (`src/IM/ios/NanoIM/Features/Chat/ConversationView.swift`, `src/IM/ios/NanoIM/Features/Chat/ChatModels.swift`)**：
   - `ConversationView.handlingLabel()` 存在与 Web 完全相同的 `reply.reply_to?.message_id == message.id` 限制，未匹配 `reply_to` 的后续 Agent 回复或失败提示不会清除等待状态。

## 多端说明

Platform-Parity-Exempt: 本次修复已同步覆盖 IM Server（`apps/im-server/src/message-records.ts`、`apps/im-server/src/work-records.ts`）、Web（`src/IM/frontend/src/features/personal-agent/personal-agent-collaboration.tsx`）与原生 iOS（`src/IM/ios/NanoIM/Features/Chat/ChatModels.swift`、`src/IM/ios/NanoIM/Features/Chat/ConversationView.swift`）；Desktop（macOS WKWebView / Windows WebView2）直接复用 `src/IM/frontend/` 共享前端实现，无 `apps/desktop/` 原生侧状态逻辑；Node 运行时无改动。

## 修复

1. **IM Server**：
   - `apps/im-server/src/message-records.ts`：
     - 新增 `markDirectMessagesReplied()`，在内部 1:1 私聊主时间线插入或完成 `delivery_status = 'completed'` 的 Agent 回复时，将同一会话中 `rowid` 早于该回复的未回复 `direct_message_turns` 统一标记为 `replied = 1`（不依赖 `reply_to`，且不提前关闭之后新发的用户消息；未完成的流式草稿在 `discard` 时不污染 `replied`）。
     - `senderView()` 投影 `agent_handling` 时增加 `NOT EXISTS` 约束：同一私聊主时间线中只要在当前用户消息之后已存在该 Agent 的任意非丢弃回复或该 Agent 的 `agent_processing_failed` 系统提示，即不再返回 `agent_handling`。
   - `apps/im-server/src/work-records.ts`：
     - `linkDirectMessageTurn()` 同时支持 `inbox_read_committed` 与外部 CLI 的 `turn_started`/`turn_start`（`trigger.kind === 'human'` 且存在 `trigger.source.messageId`），并在已存在后续已完成 Agent 回复时直接以 `replied = 1` 入库，避免乱序同步复活旧等待态。
     - `message_sent` 结算 `direct_message_turns` 时去掉 `reply_to` 限制，按同一 `(session_id, turn_id)` 与会话中 `m.rowid < reply.rowid` 结算所有前置私聊消息。
2. **Web / Desktop**：
   - `src/IM/frontend/src/features/personal-agent/personal-agent-collaboration.tsx`：`directAgentStatus()` 倒序扫描主时间线消息时，遇到任意 `sender_type === 'agent'` 或 `system_notice.kind === 'agent_processing_failed'` 即返回 `undefined`，不再依赖 `reply_to`；同时保留话题回复（`thread_root_message_id`）跳过与新发用户消息正常显示等待态的行为。
3. **iOS**：
   - `src/IM/ios/NanoIM/Features/Chat/ChatModels.swift` 与 `src/IM/ios/NanoIM/Features/Chat/ConversationView.swift`：抽取纯逻辑 `DirectAgentHandlingState` 与 `ChatTimelinePresentation.directAgentHandling(...)`，与 Web 保持逐条对称，由 `ConversationView.handlingLabel()` 调用。

## 本次审查安排

- 独立 `change-code-review`（只读 `research` subagent）：审查 `origin/develop...HEAD` 完整 diff、IM Server / Web / iOS 三端对称性、边界条件（新发消息、话题回复、失败提示、流式草稿丢弃、`usage-facts` 指标归因）以及新增回归测试覆盖。

## 验证

- IM Server：`pnpm --filter @nano/im-server build` 通过；`pnpm exec vitest run apps/im-server/tests/e2e/relay-recovery.test.ts`（9/9 通过，含不带 `reply_to` 回复、引用旧消息回复、话题回复不误清、失败回执清除、外部 CLI `turn_started` + 失败 `turn_end` 清除回归用例）；`pnpm exec vitest run apps/im-server/tests/work-ring-buffer.test.ts apps/im-server/tests/work-progress.test.ts apps/im-server/tests/agent-status-unification.test.ts apps/im-server/tests/usage-http.test.ts apps/im-server/tests/work-edge-relay.test.ts`（5 个文件 33/33 通过）。
- Web / Desktop 共享前端：`cd src/IM/frontend && npx tsc -b && npx vitest run src/features/personal-agent/personal-agent.test.tsx src/features/chat/chat-workspace.integration.test.tsx`（2 个文件 111/111 通过）。
- iOS：`xcodebuild -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIM -destination "platform=iOS Simulator,id=1CE31893-672F-495A-B2B5-3ACF39A7A257" -only-testing:NanoIMTests/TimelineTests test`（4/4 通过，含 `testDirectAgentHandlingClearsOnAnySubsequentAgentReplyOrFailureNotice`）。
