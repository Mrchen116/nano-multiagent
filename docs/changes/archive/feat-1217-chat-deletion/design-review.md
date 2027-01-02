# Design Review — feat-1217: 支持删除聊天

## Round 1

### Metadata

- **reviewer**: independent-design-reviewer (Gate 2 subagent `e845e899-e00d-42ba-8a49-7c9f93e75464`)
- **review_mode**: `full`
- **mode_reason**: 首次 Gate 2 独立文档审查，全量核对现状断言、设计决定、用户约束、跨端数据流、delta-spec、审查安排与 milestone。
- **started_at**: `2026-12-28T16:17:48+09:00`
- **completed_at**: `2026-12-28T16:23:05+09:00`
- **duration**: `5m17s`

### Verdict

**Issues Found** — `5 CRITICAL / 3 WARNING`

### Coverage 与证据

- **现状断言与产品组装入口核查**：
  - 共享契约：`packages/product-contracts/src/{im-http-routes,im-chat-http,im-user-events,im-chat-frames,native-http-validation}.ts` 与 `scripts/generate-client-contracts.ts` 已实查；确认 `im-user-events.ts` 无 `conversation.deleted`（见 `R1-W3`），确认 `chatHttp` + `chatRoute` + `native-http-validation.ts` 支持 `POST` + `204` 空响应契约。
  - IM 服务端：`apps/im-server/src/{schema.sql,db.ts,chat-http.ts,messaging.ts,message-records.ts,threads.ts,chat-streaming.ts,conversation-actions.ts,conversation-access.ts,gateway.ts,gateway-user-events.ts,notification-projector.ts,work.ts,personal-agent.ts,agent-deletion.ts}` 及既有回归测试 `apps/im-server/tests/{task-context-revocations,im-search-batch-and-thumbnail-cache}.test.ts` 已核对；发现广播权限漏判 `conversation_historical_readers`、运行中隐藏重现丢未读、`notification-projector.ts` 未对隐藏会话压制角标、事务提交前广播隐患（`R1-C4`）以及历史 `DELETE` 直聊护栏漏掉他人名下普通 Agent 私聊与 `pending` PA 绑定（`R1-C5`）。
  - Web / Desktop 共享前端：`src/IM/frontend/src/features/chat/{chat-api,use-membership-cache,use-chat-stream,use-chat-list,use-chat-sidebar,chat-list-cache,chat-workspace-page,desktop-history-session}.ts(x)`、`components/{sidebar-context-menu,direct-conversation-menu,message-pane-header,conversation-sidebar,personal-agent-entry,composer-draft-store}.ts(x)`、`hooks/use-global-message-toast.ts` 已核对；发现 `DesktopHistorySession` / `savedOnlyChats` 会立刻把已隐藏会话弹回侧栏（`R1-C1`）、`use-membership-cache.ts`/`use-chat-stream.ts` 调 `forgetComposerConversation` 锁死重新打开的隐藏会话输入框（`R1-C3`）、`message-pane-header.tsx` 遗漏及观察/离线门控问题（`R1-W1`）。
  - Desktop Rust 通知守护：`apps/desktop/src/notifications.rs`、`apps/desktop/src/notifications/{unread.rs,dismiss.rs}` 已核对；确认 `DismissFilter::ConversationAll` 已覆盖 macOS 与 Windows（`windows_direct_remove_group`），但 `apply_hint_conversation_unread` 与 `receipt_badge_update` 在服务端未屏蔽隐藏会话 `conversation_unread` 时会误点亮角标（`R1-C4`）。
  - iOS 原生客户端：`src/IM/ios/NanoIM/Features/Chat/{ChatListView,ChatInfoView,ChatEventProcessor,ChatConversationSync,ChatComposerDrafts}.swift` 与 `src/IM/ios/NanoIM/Storage/ChatRepository.swift` 已核对；发现 `ChatRepository.applySnapshot` 会将不在 `/sync` 中的 `is_hidden = 1` 行判为失权撤销并触发 `access.deny`（`R1-C2`），`ChatRepository.swift` 无 `thread_drafts` 表且应复用 `ChatComposerDrafts.clearReadOnlyDrafts(for:)`，以及 `ChatInfoView` 异步 PA 状态闪烁风险（`R1-W1`）。
- **关键决策与架构/复用判断**：
  - 决策 1（独立表 `conversation_user_hidden` 不删 `conversation_participants`）、决策 2（独立端点 `POST /hide` + 收紧历史 `DELETE`）、决策 4（`includeHidden` 隔离 `work.ts`/`personal-agent.ts` 与搜索/PA 旁观）与决策 5（单 M1 全栈交付）方向正确，符合 `AGENTS.md` / `SPEC.md` 边界且无跨包私有依赖；无需新增 Agent/Node/PA 运行时改动，也不影响随包内置 Skills（已检索 `packages/personal-assistant/assets/skills/` 确认无相关过时指引）。
  - 复用缺口：`composer-draft-store.ts:624` 已有 `clearComposerConversationDraft(store, conversationId)`（且话题草稿前缀为 `thread/<encodedCid>/`），iOS `ChatComposerDrafts.swift:252` 已有 `clearReadOnlyDrafts(for:)`，不应重复造轮子或使用错误表名/键格式（见 `R1-C2`、`R1-C3`）。
- **原型边界、审查安排、录屏与一次性部署迁移**：
  - **原型边界**：本次界面改动均落于既有右键/顶部/左滑菜单与既有风格确认弹窗，不引入新页面或新布局，跳过 HTML 原型符合 `frontend-experience-review` 原型边界。
  - **审查安排与录屏**：已正确纳入 `change-code-review`、`product-journey-review`、`frontend-experience-review`，无模型工具/Skill/Context 变化故无需 `agent-context-review`；桌面原生验收正确命中「右键」「通知」（与 `scripts/check_desktop_acceptance.py` 一致）；1 段 30–45s Web 关键旅程录屏与可见旅程相称；**但 iOS 新增原生左滑手势、确认弹窗与删除退出导航未在审查安排与 Runbook 中落实模拟器实测，且与 M1 `[reviewer]` 退出标准矛盾（`R1-W2`）**。
  - **一次性部署迁移**：无（纯增量 `CREATE TABLE IF NOT EXISTS` 与幂等 SQLite 列迁移，无停机或生产数据回填）。
- **delta-spec 与 Milestone 核查**：
  - 已核对 `docs/specs/im/spec.md` 与 4 份 area 文档的实际 Requirement 计数（`conversations-messages.md`: 57、`web-chat-ux.md`: 71、`desktop-client.md`: 31、`ios-client.md`: 51）及既有 MODIFIED 目标标题，均精确匹配；`conversations-messages.md`、`desktop-client.md`、`ios-client.md` 存在与 `R1-C1` / 观察会话只读约束的补充对齐点（`R1-W3`）。
  - 单 Milestone `M1` 范围完整、无并行冲突，但需补入 `message-pane-header.tsx`、`desktop-history-session.ts`、`gateway-user-events.ts`、`notification-projector.ts` 及对应退出标准修订。

### 历史问题闭环

无（Round 1 首审）。

### Issues

#### `R1-C1` [CRITICAL] Desktop 离线已读历史侧栏（`DesktopHistorySession` / `savedOnlyChats`）未处理隐藏态，导致 Desktop 端刚删除的会话立即回弹并离线闪回

- **位置**：`design.md` §现状分析、§接口与数据流 §5.1–§5.2、§Milestones（M1）
- **证据**：
  - `src/IM/frontend/src/features/chat/use-chat-sidebar.ts:77-79` 将 `desktopHistory?.visible(c.conversation_id) && !localConversations.some(row => row.id === c.conversation_id)` 计算为 `savedOnlyChats`；
  - `src/IM/frontend/src/features/chat/components/conversation-sidebar.tsx:635-638` 在 `filter === "all"` 时把 `savedChats` 直接渲染于侧栏顶部；
  - `src/IM/frontend/src/features/chat/desktop-history-session.ts:231-242` 的 `event()` 仅处理 `message.discarded`、`conversation.deleted`、`conversation.execution_cleanup`、`conversation.membership_changed`，不处理 `conversation.hidden`；且 `reconcile()` 调用的 `POST /im/v1/conversations/:id/read-history/reconcile` 对已隐藏但仍有读权的会话继续返回 `200`。
- **未修后果**：在 macOS / Windows Crewden Desktop 中，只要用户点开读过某会话，点击「删除聊天」将其从 `localConversations` 移除后，该会话在同一帧立即进入 `savedOnlyChats` 重新出现在侧栏顶部（且无右键菜单），重启或离线冷启动后仍持续闪回，直接违背 `spec.md` 场景 1 与场景 4。
- **修订要求**：明确 `DesktopHistorySession` 与 `savedOnlyChats` 对 `conversation.hidden` 及 `/hide` 成功的处置（例如触发 `desktopHistory.invalidate({ action: "forget", conversation_id: id })` 清除该会话在本地已读目录中的侧栏占位，且只读打开已隐藏会话时避免再次写入 `savedOnlyChats`），并将 `desktop-history-session.ts`（及必要时的 `reconcileReadHistory` / `use-chat-sidebar.ts`）纳入改动范围与测试。

#### `R1-C2` [CRITICAL] iOS `ChatRepository.applySnapshot` 将不在 `/im/v1/sync` 中的 `is_hidden = 1` 行判为失权撤销，破坏只读回看与离线收敛

- **位置**：`design.md` §接口与数据流 §1、§5.3、§风险与回退（风险 3）
- **证据**：
  - `src/IM/ios/NanoIM/Storage/ChatRepository.swift:648-678`：`applySnapshot` 从 `SELECT id FROM conversations` 减去 `sync.items`（已排除隐藏会话），对所有差集 ID 调用 `revokeRowsAndSources(id, reason: .snapshotAbsent)`，级联删除消息与草稿并写入 `revoked_conversations` 墓碑；随后 `src/IM/ios/NanoIM/Features/Chat/ChatConversationSync.swift:163-166` 调用 `session.clearConversationState(id)` 与 `access.deny(id)`。
  - `design.md` §1/§5.3 提出在 `conversations` 表加 `is_hidden` 列、`hideConversation` 保留该行置 `is_hidden = 1`、只读 `confirmConversation` 将隐藏会话以 `is_hidden = 1` 落库，但未调整 `applySnapshot` 的撤权差集计算。
  - 同时 `design.md` §1 要求 `hideConversation` 清理 `thread_drafts` 表，而 `ChatRepository.swift` 并无 `thread_drafts` 表（iOS 话题草稿存于内存态 `ChatComposerDrafts`，且 `src/IM/ios/NanoIM/Features/Chat/ChatComposerDrafts.swift:252` 已有 `clearReadOnlyDrafts(for:)` 可复用）。
- **未修后果**：任意一次 `/im/v1/sync`（冷启动联网、重连、或用户通过搜索/任务/Work 只读打开隐藏会话期间触发同步）都会把 `is_hidden = 1` 的会话误判为 `.snapshotAbsent` 撤销，写入 `revoked_conversations`、执行 `access.deny(id)` 踢出正在只读查看历史的用户，并在 `confirmConversation`（删墓碑写 `is_hidden = 1`）与下一次 `applySnapshot`（再次撤销）之间循环冲突。
- **修订要求**：明确 `ChatRepository.applySnapshot` 对 `is_hidden = 1` 行的保留策略（不把已隐藏行纳入 `.snapshotAbsent` 撤权差集，同时保证真正失去访问权限时仍可通过 `conversation.membership_changed` / `confirmConversation` 403/404 撤权）；清理草稿改为复用 `ChatComposerDrafts.clearReadOnlyDrafts(for:)` 与 `DELETE FROM drafts WHERE conversation_id=?`，移除不存在的 `thread_drafts` 表描述。

#### `R1-C3` [CRITICAL] Web `use-membership-cache.ts` / `use-chat-stream.ts` 对列表消失会话调用 `forgetComposerConversation`，会永久锁死重开已隐藏会话的输入框

- **位置**：`design.md` §现状分析、§接口与数据流 §5.1
- **证据**：
  - `src/IM/frontend/src/features/chat/use-membership-cache.ts:43-50` 与 `src/IM/frontend/src/features/chat/use-chat-stream.ts:98-103` 在 `listConversations()` 刷新后，对所有从列表消失的会话均调用 `forgetComposerConversation(composerStoreFor(userId), chat.id)`。
  - `src/IM/frontend/src/features/chat/components/composer-draft-store.ts:681-683` 将该 `conversationId` 写入 `revokedConversations`，而 `writeComposerSnapshot`（第 487–488 行）会静默丢弃 `revokedConversations` 内会话的所有输入写入，直到该会话重新出现在 `listConversations()` 中经 `restoreComposerMembership` 解锁。
  - 此外 `design.md` §5.1 要求新增 `clearConversationDrafts(conversationId)` 清理 `${conversationId}:thread:*`，但 `composer-draft-store.ts:624` 已存在 `clearComposerConversationDraft(store, conversationId)`（清主草稿与话题草稿且不写入 `revokedConversations`），且真实话题草稿键格式为 `thread/${encodeURIComponent(conversationId)}/${encodeURIComponent(rootId)}`（第 721 行），并非 `${conversationId}:thread:*`。
- **未修后果**：在多标签页或发生列表刷新后，隐藏会话被误写入 `revokedConversations`。随后用户按 `spec.md` 场景 3 通过搜索/任务/Work 重新打开该隐藏会话并准备发新消息时，由于只读打开不重插侧栏列表，`revokedConversations` 不会解除，输入框所有按键被静默吞掉，无法发消息自然唤醒会话。
- **修订要求**：
  1. 隐藏操作复用现有 `clearComposerConversationDraft(store, id)`，不再新增重复函数或错误键格式；
  2. 明确解除 `revokedConversations` 误锁机制（例如在 `use-chat-visit` / `use-chat-stream` 当 `GET /conversations/:id` 确认 `can_write !== false` 时调用 `restoreComposerMembership(store, [id])`，或仅对明确撤权/解散会话标记 `revokedConversations` 而不把列表缺失等同于撤权）。

#### `R1-C4` [CRITICAL] 实时广播、运行中隐藏未读结算与隐藏态通知角标存在四处服务端/Desktop 闭合漏洞

- **位置**：`design.md` §架构总览、§决策 3、§接口与数据流 §2–§4、§5.2
- **证据**：
  1. **历史读者多端收不到 `conversation.hidden`**：`apps/im-server/src/gateway-user-events.ts:207-218` 在 `targetConversation` 过滤时仅校验 `targetParticipantIds`、`targetObserverOwnerIds`（`directAgentOwners`）和 `public group`，**遗漏了 `conversation_historical_readers`**。若历史读者隐藏其可访问的历史会话，发出的 `conversation.hidden` 会被 `gateway-user-events.ts` 静默丢弃，另一设备不会收敛。
  2. **运行中会话隐藏后，回复完成重现时未读归零**：`apps/im-server/src/message-records.ts:696-709, 728` 在 `turn_start`（`status = 'running'`）插入时就已为参与者递增 `unread_count` / 写入 `thread_deliveries(unread = 1)`；而 `records.complete()`（第 154–179 行）在结算终态时**不会**重新递增主未读，且 `recordThreadDelivery` 用 `INSERT OR IGNORE` 不会将已被清为 `unread = 0` 的话题投递恢复为未读。若用户按 `spec.md` 场景 1.7 在助手回复中点击「删除聊天」清空了未读，随后该回复完成并唤醒会话，用户侧 `unread_count` 为 `0`（若 `last_read_message_id` 还推进到了该 `running` 消息甚至会被当作已读）。
  3. **隐藏会话的静默 `running` 轮次或回执事件会误点亮 Desktop 系统未读角标**：`apps/im-server/src/notification-projector.ts:255-268, 360-369, 482` 在生成 `notification_hint` 时未检查 `conversation_user_hidden`，对 `turn_start`（`unread_count` 已被加 1）或 `message.receipts_changed` 仍返回 `conversation_unread > 0`；而 `apps/desktop/src/notifications.rs:567-573, 647-656` 无论 `hint.eligible` 真假都会把 `hint.conversation_unread` 经 `upsert_conversation` 写回 `NotificationCenterState` 并更新 Dock/任务栏角标。
  4. **事务提交前广播隐患**：`message-records.ts:insert()` 在 `send`、`sendInteraction`、`publishAgent`、`personal-actions`、`worker-permission-cards` 等路径中均在 `transaction(..., publish: false)` 内调用；`design.md` 未说明 `unhideConversationReadersInTx` 产出的 `unhiddenUserIds` 如何统一推迟到事务提交后才广播 `conversation.unhidden`。
- **未修后果**：历史读者跨端不同步；运行中隐藏后回复完成不显示未读；隐藏会话的 `turn_start` / `NO_REPLY` / 回执事件在 macOS Dock 与 Windows 任务栏反复误亮角标；事务回滚时可能误发 `conversation.unhidden`。
- **修订要求**：
  1. 在 `gateway-user-events.ts` 的 `targetConversation` 校验中补齐 `conversation_historical_readers`（或统一走 `conversationRowAccess`）；
  2. 明确 `hideConversation` 对 `last_read_message_id`（仅推进至最新非 `running` 消息）及 `records.complete()` 终态结算对刚被唤醒/隐藏期间完成消息的未读补记规则（含主时间线与话题）；
  3. 在 `notification-projector.ts` 对仍处于 `conversation_user_hidden` 的读者将 `conversation_unread` 压制为 `0` 且 `eligible: false`（并在同一终态写入前先完成 `unhideConversationReadersInTx`）；
  4. 明确 `conversation.unhidden` 与 `publishCommitted` / `publishMessages` 同节奏在事务提交后广播。

#### `R1-C5` [CRITICAL] 历史 `DELETE /im/v1/conversations/:id` 护栏漏掉「他人名下普通/全局 Agent 共享私聊」与 `pending` PA 绑定

- **位置**：`design.md` §决策 2、§接口与数据流 §2.2–§2.3
- **证据**：
  - `design.md` §2.3 对历史 `DELETE` 直聊仅检查 `personal_agent_bindings(status='active')` 以及「除调用者外存在其他真人参与方、`conversation_historical_readers` 或 `directAgentOwners`」。
  - 核查 `apps/im-server/src/conversation-access.ts:32-44`：`directAgentOwners` 仅对 `agent-agent` 与 `user-PA` 返回 owner，对「用户 A ↔ 用户 B 名下的普通/全局 Agent X」返回 `[]`；同时该会话无其他真人参与者也无历史读者。
  - 另外 `schema.sql:467` 中新建 PA 绑定初始为 `status = 'pending'`（而 `feat-1216` 删除 PA 时会删除整行），仅校验 `status = 'active'` 会放行对 `pending` PA 主私聊的物理删除，留下悬空 `personal_agent_bindings.conversation_id`。
- **未修后果**：非助手主人可通过历史 `DELETE` 接口单方物理销毁与同事名下普通/全局助手的共享私聊及附件，直接违背 `spec.md` 场景 4.3（禁止单方物理销毁「他人仍可访问的共享私聊」）；创建中的 PA 主私聊也可能被误删。
- **修订要求**：历史 `DELETE` 直聊护栏收紧为：① 命中 `personal_agent_bindings` 未删绑定行（覆盖 `active` 与 `pending`）即返回 `403 personal_assistant_chat_protected`（`/hide` 同理建议一并保护 `pending`）；② 除调用者本人及其名下 Agent 外，只要存在任何其他真人参与方、非调用者名下的 Agent（`agent_profiles.owner_id !== caller.owner_id`）、其他真人历史读者或观察者，一律返回 `403 direct_conversation_delete_forbidden`。

#### `R1-W1` [WARNING] Web 私聊顶部菜单实际装配落点（`message-pane-header.tsx`）遗漏且存在观察/离线/已隐藏门控冲突，iOS 详情页活跃 PA 防闪烁与左滑声明顺序未收口

- **位置**：`design.md` §现状分析、§接口与数据流 §5.1、§5.3、§Milestones（M1）
- **证据**：
  - Web `DirectConversationMenu` 实际在 `src/IM/frontend/src/features/chat/components/message-pane-header.tsx:122-125` 渲染（`design.md` 仅列 `message-pane.tsx`，遗漏 `message-pane-header.tsx`），当前条件为 `conversation.type === "direct" && !conversation.is_observer && ((can_write !== false && Boolean(onRename)) || (can_write === false && Boolean(onPreferenceChange)))`：
    1. `!conversation.is_observer` 直接阻止了只读观察私聊渲染菜单；
    2. 离线时 `chat-workspace-page.tsx:669, 738` 传入的 `onRename` 与 `onPreferenceChange` 均为 `undefined`，菜单整体不渲染，与 `design.md`「离线时禁用并展示轻量提示」矛盾；
    3. 若放开 `is_observer` 进入菜单，`chat-workspace-page.tsx:669` 当前未排除 `is_observer` / `is_member === false` 传入 `onPreferenceChange`，会误展示置顶/静音复选框并触发 `PATCH` 404；
    4. 未明确打开已隐藏会话（`is_hidden: true`）详情时，菜单/详情页「置顶」开关是否隐藏或禁用（否则用户可置顶一条不在列表中的隐藏会话，造成状态矛盾）。
  - iOS `src/IM/ios/NanoIM/Features/Chat/ChatInfoView.swift:20, 93` 中 `personal` 为异步加载 `@State`，加载完成前或接口失败时 `personal?.conversation_id == chat.id` 为 `false`，若仅凭此门控会在活跃 PA 详情页闪烁展示「删除聊天」；且 `ChatListView.swift:167`（固定 PA 行）与 `422`（搜索结果行）均复用 `ChatRowActions`，需一并传入 `allowRemove`，同时 SwiftUI `.swipeActions(edge: .trailing)` 首项位于最右侧，应明确删除动作声明顺序。
- **未修后果**：实施阶段易漏改 `message-pane-header.tsx`、在只读观察私聊暴露无效置顶/静音项、离线缺少预期禁用态，或在 iOS 活跃 PA 详情页闪现删除入口。
- **修订要求**：补充 `message-pane-header.tsx` 改动落点与完整门控矩阵（含观察会话、已隐藏会话、离线态及置顶开关边界）；明确 iOS `ChatInfoView` 防闪烁判断依据（如结合传入的 `personalConversationID`、绑定加载状态及 `role == "personal"` 主人判定）与 `ChatListView` 全部行入口的 `allowRemove` 及 trailing swipe 声明顺序。

#### `R1-W2` [WARNING] iOS 原生手势与导航验收在审查安排、Runbook 与 M1 `[reviewer]` 退出标准间口径不一致

- **位置**：`design.md` §五端对齐矩阵、§本次审查安排、§Runbook for Reviewer、§Milestones（M1）
- **证据**：
  - 本 unit 在 iOS 新增原生 `.swipeActions` 左滑手势、`.contextMenu`、`.alert/.confirmationDialog` 与删除当前会话自动退回列表的原生导航；按 `docs/development/frontend-experience.md#验证平台与深度`：「iOS 布局、导航、手势、键盘、无障碍、权限或系统集成 → 在 iOS 真实客户端实测受影响流程」。
  - `design.md` M1 `[reviewer]` 退出标准明确写出在隔离真实环境中验证「iOS 列表左滑/长按与私聊详情…」，但「本次审查安排」编组 2 与「Runbook for Reviewer」只覆盖 Web + macOS Desktop，iOS 仅列单测且在五端矩阵弱化为「必要时辅以模拟器实测」。
- **未修后果**：阶段 4 审查者缺乏明确的 iOS 模拟器验收指引与范围口径，易导致手势/导航漏验或收口时与 M1 退出标准冲突返工。
- **修订要求**：对齐「五端对齐矩阵」「本次审查安排」「Runbook for Reviewer」与 M1 `[reviewer]` 退出标准——明确在隔离 iOS 模拟器中实测受影响的左滑/长按/详情删除、确认弹窗、自动退回与冷启动防闪回流程，并给出隔离 `NANO_IOS_SIMULATOR_ID` / `NANO_IOS_BUILD_ROOT` 启动与验证步骤。

#### `R1-W3` [WARNING] 现状描述与 `delta-spec` 存在两处局部偏差（`conversation.deleted` 误记、Desktop 离线缓存与 iOS 观察会话条款未显式闭合）

- **位置**：`design.md` §现状分析、§契约层增量 (delta-spec)
- **证据**：
  - `design.md` 第 15 行称 `packages/product-contracts/src/im-user-events.ts` 当前包含 `conversation.deleted`，经查 `im-user-events.ts`（1–270 行）并不存在该事件（仅客户端遗留兼容分支有该字面量）。
  - 结合 `R1-C1`，`docs/specs/im/desktop-client.md` 中 `### Requirement: Desktop 可跨启动优先只读打开最近阅读过的主消息与话题文字` 需要明确已移出列表会话不得通过本地已读历史缓存回流侧栏；`docs/specs/im/ios-client.md:258` 中 `### Requirement: 原生客户端遵循 owner 只读观察权限` 规定观察会话条目不提供置顶/静音等会话写操作，需在 delta-spec 中明确「移出列表属于个人列表视图偏好，不违背只读观察权限」以免回归验收歧义。
- **未修后果**：delta-spec 归并后可能与既有桌面已读缓存和 iOS 观察权限条款产生字面冲突。
- **修订要求**：更正 `im-user-events.ts` 现状描述，并在 `desktop-client.md` / `ios-client.md` 的 delta-spec 中补清上述两处边界说明。

### Recommendations

- **`R1-R1`**：`design.md` §5.1 提到 Web 在 `message.created` / `message.completed` / `message.reconciled` 中对本地列表不存在的 `conversation_id` 触发列表刷新兜底——建议在 `message.created` 分支仅对 `delivery_status !== 'running'`（且非未关注群话题）触发兜底，或完全以服务端权威 `conversation.unhidden` 驱动列表重现，避免隐藏会话每次 `turn_start` 都产生无意义的 `GET /im/v1/conversations` 轮询请求。
- **`R1-R2`**：建议在 `design.md`（或共享文案表）中固定私聊、群聊、AI 协作观察会话及运行中追加提示的四段中英文精确文案，并确认 Web/Desktop 在当前打开会话收到 `conversation.hidden` 退出 `/chat` 时同步关闭已打开的 `GroupSettings` / `ConversationTasks` / 话题抽屉，避免残留空抽屉。

### Author Resolutions

- **`R1-C1`**：`accepted` — 已核实 `use-chat-sidebar.ts:77-79` 与 `desktop-history-session.ts:231-242` 确实会将已读隐藏会话弹回 `savedOnlyChats`。已在 `design.md` §现状分析、§决策 4、§接口与数据流 §2/§5.1、§契约层增量（`desktop-client.md`）与 M1 范围/退出标准中补入 `reconcileReadHistory` 返回 `is_hidden?: boolean`，以及 `DesktopHistorySession` 对 `conversation.hidden`、`/hide` 成功与 `is_hidden: true` 执行 `forget` 的完整收敛方案。
- **`R1-C2`**：`accepted` — 已核实 `ChatRepository.swift:648-678` 会将不在 `/sync` 中的 `conversations` 行撤销为 `.snapshotAbsent` 且无 `thread_drafts` 表。已重构 `design.md` §决策 4、§接口与数据流 §1/§5.3 与 M1 退出标准：iOS 保持 `conversations` 表为纯可见列表（零表结构迁移），隐藏时删除本地行（不写 `revoked_conversations`）并复用 `ChatComposerDrafts.clearReadOnlyDrafts(for:)`，只读打开 `is_hidden == true` 会话时仅存于内存并清理旧墓碑而不落库，彻底消除与 `applySnapshot` 的冲突和离线闪回。
- **`R1-C3`**：`accepted` — 已核实 `composer-draft-store.ts:624, 681-683` 与 `use-membership-cache.ts:43-50`。已在 `design.md` §可复用能力、§决策 4 与 §接口与数据流 §5.1 改为直接复用既有 `clearComposerConversationDraft(store, id)`，并补充在 `GET /conversations/:id` 确认可写时调用 `restoreComposerMembership(store, [id])` 解锁输入框。
- **`R1-C4`**：`accepted` — 已核实全部 4 处漏洞（`gateway-user-events.ts:207-218`、`message-records.ts:696-709`、`notification-projector.ts:255-268` 与事务内 `publish: false` 路径）。已在 `design.md` §决策 3、§接口与数据流 §3–§4 与 M1 范围/退出标准中逐项闭合：① `gateway-user-events.ts` 补齐 `conversation_historical_readers`；② `hideConversation` 仅推进非 `running` 水位线，`records.complete()` 为刚唤醒读者补算主时间线与话题未读；③ `notification-projector.ts` 对仍隐藏读者压制提醒与非零 `conversation_unread`；④ `unhideConversationReadersInTx` 统一推迟至事务提交后广播 `conversation.unhidden`。
- **`R1-C5`**：`accepted` — 已核实 `conversation-access.ts:32-44` 与 `schema.sql:467`。已在 `design.md` §决策 2 与 §接口与数据流 §2.2–§2.3 将 `/hide` 与历史 `DELETE` 的 PA 保护扩展至 `status IN ('active', 'pending')`，并将历史 `DELETE` 直聊护栏补齐 `agent_profiles.owner_id != caller.owner_id`。
- **`R1-W1`**：`accepted` — 已核实 `message-pane-header.tsx:122-125`、`chat-workspace-page.tsx:669` 与 `ChatInfoView.swift:20, 93`、`ChatListView.swift:167, 422`。已在 `design.md` §现状分析、§接口与数据流 §5.1/§5.3 与 M1 范围补齐 `message-pane-header.tsx` 完整门控矩阵（含观察会话、离线禁用、已隐藏隐藏置顶开关）、iOS `ChatInfoView` 同步 `personalConversationID` 防闪烁门控与 `ChatListView` 全调用点 `allowRemove` 及 trailing swipe 首位声明顺序。
- **`R1-W2`**：`accepted` — 已在 `design.md` §五端对齐矩阵、§本次审查安排（新增编组 3：iOS 模拟器实测）、§Runbook for Reviewer 与 M1 退出标准统一对齐隔离 iOS 模拟器验证口径与命令。
- **`R1-W3`**：`accepted` — 已修正 `design.md` §现状分析对 `im-user-events.ts` 的描述，并在 §契约层增量中补齐 `desktop-client.md` 离线已读目录遗忘条款与 `ios-client.md` 只读观察会话允许移出列表的对齐条款。
- **`R1-R1`**：`accepted` — 已在 `design.md` §接口与数据流 §5.1 明确 Web 仅在 `delivery_status !== "running"`（且群话题命中 `thread_notify_user_ids`）时才作未知会话刷新兜底。
- **`R1-R2`**：`accepted` — 已在 `design.md` §接口与数据流 §5.1 与 §5.4 固定四类确认文案中英文对照表，并明确退出活跃隐藏会话时同步关闭右侧 `GroupSettings` / `ConversationTasks` / 话题抽屉。

## Round 2

### Metadata

- **reviewer**: independent-design-reviewer (Gate 2 subagent `e845e899-e00d-42ba-8a49-7c9f93e75464`)
- **review_mode**: `delta`
- **mode_reason**: 针对 Round 1 全部 `5 CRITICAL / 3 WARNING` 逐项验证闭环，并对本轮新引入的设计变化（iOS 改用无表迁移的 `DELETE FROM conversations` + 内存只读打开、`reconciledHistory.is_hidden`、`notification-projector.ts` 角标压制、运行中隐藏终态未读重算及 iOS 模拟器编组 3）执行独立代码核查；其余未改动项引用 Round 1 证据（`retained_from: Round 1`）。
- **started_at**: `2026-12-28T16:27:36+09:00`
- **completed_at**: `2026-12-28T16:29:04+09:00`
- **duration**: `1m28s`

### Verdict

**Issues Found** — `1 CRITICAL / 0 WARNING`

### Coverage 与证据

- **本轮新增变化核查**：
  - `DesktopHistorySession` 与 `reconciledHistory.is_hidden`：已核对 `packages/product-contracts/src/im-chat-http.ts:62`、`src/IM/frontend/src/features/chat/desktop-history-session.ts:187-242` 与 `use-chat-sidebar.ts:77-79`，`is_hidden: true` 与 `conversation.hidden` 均触发 `forget`，闭合。
  - `notification-projector.ts` 与 Desktop Rust `unread.rs`/`notifications.rs`：已核对 `packages/product-contracts/src/im-chat-frames.ts:227`（`conversation_unread` 为可选）及 `apps/desktop/src/notifications/unread.rs:62, 254`（`None` 时不 `upsert_conversation`），闭合。
  - 运行中隐藏水位线与终态未读重算：已核对 `apps/im-server/src/threads.ts:127`（`listUnread`）与 `message-records.ts:154-179, 696-709`，`last_read_message_id` 仅推进至最新非 `running` 消息配合终态补算主未读/话题未读，闭合。
  - iOS 无表迁移重构（删除 `conversations` 行 + `confirmConversation` 对 `is_hidden == true` 仅保留内存不落库）：已核对 `src/IM/ios/NanoIM/Storage/ChatRepository.swift:125, 219, 331-360, 897-905`、`src/IM/ios/NanoIM/Features/Chat/ChatTimelineReader.swift:354-373`、`ChatComposerDrafts.swift:229-243` 与 `ChatThreadReading.swift:133`——**发现 1 项新引入的 SQLite 外键阻断缺陷（`R2-C1`）**。
- **未改动项（`retained_from: Round 1`）**：数据库增量表结构、`/hide` 路由与幂等 204 契约、Agent/PA `includeHidden` 隔离、随包内置 Skills 无变更、原型边界与 30–45s Web 录屏计划与 Round 1 核查一致。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md` §决策 4、§2/§5.1、§契约层增量与 M1 已补齐 `reconciledHistory.is_hidden` 与 `DesktopHistorySession` 对 `conversation.hidden` / `is_hidden: true` 执行 `forget`；经核 `desktop-history-session.ts:187-242` 路径闭合。 | `closed` |
| `R1-C2` | `accepted` | `design.md` 已移除与 `applySnapshot` 冲突的 `is_hidden = 1` 持久化与不存在的 `thread_drafts` 表，改为复用 `clearReadOnlyDrafts(for:)` 与内存态 `inspectedConversation`；原 `applySnapshot` 撤销循环问题已消除（新重构引入的 SQLite FK 问题单列为 `R2-C1`）。 | `closed` |
| `R1-C3` | `accepted` | `design.md` §可复用能力、§决策 4、§5.1 已改为复用 `clearComposerConversationDraft(store, id)` 并在 `GET /conversations/:id` 确认可写时调用 `restoreComposerMembership(store, [id])`；经核 `composer-draft-store.ts:624, 697` 闭合。 | `closed` |
| `R1-C4` | `accepted` | `design.md` §决策 3、§3–§4 与 M1 已逐项闭合 `gateway-user-events.ts` 历史读者放行、非 `running` 水位线与 `complete()` 补算未读、`notification-projector.ts` 压制隐藏态未读及事务提交后广播 `conversation.unhidden`。 | `closed` |
| `R1-C5` | `accepted` | `design.md` §决策 2 与 §2.2–§2.3 已覆盖 `personal_agent_bindings.status IN ('active', 'pending')` 及 `agent_profiles.owner_id != caller.owner_id` 全部 4 类共享直聊防护。 | `closed` |
| `R1-W1` | `accepted` | `design.md` §现状分析、§5.1/§5.3 与 M1 已补齐 `message-pane-header.tsx` 完整门控矩阵（含观察会话、离线禁用、已隐藏隐藏置顶）、iOS `ChatInfoView` 同步 `personalConversationID` 防闪烁门控及 `ChatListView` 全调用点与 trailing swipe 声明顺序。 | `closed` |
| `R1-W2` | `accepted` | `design.md` §五端对齐矩阵、§本次审查安排（新增编组 3）、§Runbook for Reviewer 与 M1 退出标准已完整对齐隔离 iOS 模拟器原生手势/导航实测方案。 | `closed` |
| `R1-W3` | `accepted` | `design.md` §现状分析已修正 `im-user-events.ts` 描述；§契约层增量已补齐 `desktop-client.md` 离线已读历史遗忘条款与 `ios-client.md` 只读观察会话允许移出列表条款，且标题与既有 spec 精确匹配。 | `closed` |

### Issues

#### `R2-C1` [CRITICAL] iOS 隐藏会话采用“不写 `conversations` 表、仅内存查看”后，会触发 SQLite 外键约束失败，导致只读回看加载失败且打字保存草稿直接降级整库

- **位置**：`design.md` §决策 4（第 3 点）、§接口与数据流 §1、§5.3、§Milestones（M1 范围）
- **证据**：
  - `src/IM/ios/NanoIM/Storage/ChatRepository.swift:125` 强制启用了 `configuration.foreignKeysEnabled = true`；
  - `ChatRepository.swift` 中以下子表均带有 `REFERENCES conversations(id) ON DELETE CASCADE` 强外键：`messages`（第 331 行）、`conversation_boundaries`（第 349 行）、`drafts`（第 356 行）、`read_state`（第 360 行）、`thread_window_cache` / `thread_reply_cache`（第 219–226 行）。
  - 在 Round 2 新设计下，`confirmConversation(id)` 读到 `loaded.is_hidden == true` 时不向 SQLite `conversations` 表插入行；但打开该会话后的常规读/写路径并未绕过 SQLite：
    1. `openConversation(id)` → `loadChat(id)` → `ChatTimelineReader.swift:357-366` 在 `request.repository != nil` 时无条件调用 `repository.applyPage(id, items: page.items, ...)` → `INSERT INTO messages` 触发 `SQLITE_CONSTRAINT_FOREIGNKEY`，被 `ChatTimelineReader.swift:318` 捕获为 `recordReadFailure(.timeline(id), ...)`，历史消息无法渲染；
    2. 用户在重开的隐藏会话中输入消息准备发言时，`ChatComposerDrafts.swift:229-243` 的 `flushDrafts` 调用 `repository.setDraft(id, ...)` → `INSERT OR REPLACE INTO drafts` 触发 `SQLITE_CONSTRAINT_FOREIGNKEY`，并执行 `storageController.reportStorageFailure(failure)`，**直接把整个 iOS 本地缓存分区降级为 `.degraded`**；
    3. 点开该隐藏会话内的某条话题时，`ChatThreadReading.swift:133` 调用 `repository.saveThreadWindow(...)` → `INSERT INTO thread_window_cache` 同样触发 `SQLITE_CONSTRAINT_FOREIGNKEY`；
    4. 在重开的隐藏会话发送消息落库成功但 `conversation.unhidden` 尚未刷回列表前，`ChatTimelineReader.swift:396, 417` 调用 `applyPage` 同样命中 `SQLITE_CONSTRAINT_FOREIGNKEY`。
- **未修后果**：在 iOS 客户端通过搜索、任务或 Work 重新打开已移出列表的会话时，无法加载历史消息，点击话题失败，且一旦在输入框键入字符即触发本地数据库外键错误导致整个离线缓存分区进入降级报错状态，直接破坏 `spec.md` 场景 3。
- **修订要求**：明确 iOS 隐藏会话内存只读模式与 `ChatRepository` 外键边界的闭合机制（二选一并在 `design.md` 与 M1 范围写清）：
  - **推荐做法（内存旁路 + Repository 防御）**：在 `ChatTimelineReader.applyPage`（复用第 369–372 行既有纯内存 `history.merge(...)` 分支）、`ChatComposerDrafts.flushDrafts` 与 `ChatThreadReading.saveThreadWindow` 中，当目标会话为隐藏内存态（不在 `inbox.conversations` 且 `inbox.inspectedConversation?.id == id && is_hidden == true`）时跳过 SQLite 持久化、仅更新内存态；同时在 `ChatRepository` 的 `applyPage` / `setDraft` / `saveThreadWindow` 内增加保护（若 `conversations` 中无该 `id` 行则不写外键子表而返回内存结果或静默跳过），并把 `ChatTimelineReader.swift`、`ChatComposerDrafts.swift`、`ChatThreadReading.swift` 补入 M1 范围及 `ChatRepositoryTests` / `ChatStateTests` 回归用例（覆盖“重开隐藏会话加载历史、打开话题、输入草稿并发消息均不触发 FK 错误且不降级存储”）。

### Recommendations

无。除 `R2-C1` 外，本轮修订质量很高，Round 1 其余全部 `CRITICAL / WARNING` 均已严密闭环。

### Author Resolutions

- **`R2-C1`**：`accepted` — 已核实 `ChatRepository.swift:125, 568, 788, 901, 951, 968, 1300`（全部 5 类外键子表写入点：`applyPage`、`setDraft`、`removePending(restoreDraft: true)`、`markReadBoundary`、`saveThreadWindow`，且 `pending_sends` 无 `conversations` 外键）以及 `ChatTimelineReader.swift:357-372`、`ChatComposerDrafts.swift:229-243`、`ChatThreadReading.swift:133`。已在 `design.md` §现状分析、§决策 4（第 3 点）、§接口与数据流 §1/§5.3、§五端对齐矩阵与 M1 范围及退出标准补齐“隐藏内存态旁路（`ChatTimelineReader` / `ChatComposerDrafts` / `ChatThreadReading`）+ `ChatRepository` 全 5 处外键子表存在性防御守卫 + 对应 XCTest 回归用例”。

## Round 3

### Metadata

- **reviewer**: independent-design-reviewer (Gate 2 subagent `e845e899-e00d-42ba-8a49-7c9f93e75464`)
- **review_mode**: `closure`
- **mode_reason**: 本轮仅针对 Round 2 唯一剩余问题 `R2-C1` 进行有界修订，无需求、核心边界或跨端共享协议变化；本轮逐一核实 `ChatRepository.swift` 全部 5 处 `conversations(id)` 外键子表写入点与内存只读旁路闭环，其余未受影响项引用先前证据（`retained_from: Round 1, Round 2`）。
- **started_at**: `2026-12-28T16:31:23+09:00`
- **completed_at**: `2026-12-28T16:31:38+09:00`
- **duration**: `15s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`

### Coverage 与证据

- **`R2-C1` 闭环核查**：
  - 已核对 `src/IM/ios/NanoIM/Storage/ChatRepository.swift` 中全部 5 处外键引用 `conversations(id)` 的写入点：`saveThreadWindow`（第 529–585 行，已具备 `FROM conversations WHERE id=?` 前置守卫）、`applyPage`（第 760 行）、`setDraft`（第 896 行）、`removePending(..., restoreDraft: true)`（第 946–955 行）与 `markReadBoundary`（第 966–971 行），并确认 `pending_sends`（第 364–373 行）无 `conversations(id)` 外键。
  - `design.md` §现状分析、§决策 4（第 3 点）、§接口与数据流 §1/§5.3、§五端对齐矩阵及 M1 范围与 `[worker]` 退出标准已同时落定：
    1. 内存只读旁路 `isHiddenMemoryOnly(id)` 覆盖 `ChatTimelineReader.applyPage`（复用既有内存 `history.merge` 分支）、`ChatComposerDrafts.flushDrafts`（跳过 `setDraft` 不触发 `reportStorageFailure`）与 `ChatThreadReading.saveThreadWindow`；
    2. `ChatRepository` 全 5 处外键子表写入点补齐 `conversations` 存在性防御守卫；
    3. 新增 `ChatTimelineReader.swift`、`ChatComposerDrafts.swift`、`ChatThreadReading.swift` 至 M1 范围，并要求 XCTest 覆盖全部 5 处守卫及重开隐藏会话加载历史/打开话题/输入草稿并发消息回归。
- **未受影响项（`retained_from: Round 1, Round 2`）**：后端表结构、`/hide` 与历史 `DELETE` 护栏、实时广播与运行中未读结算、`notification-projector.ts` 隐藏态角标压制、Web/Desktop 菜单门控与 `DesktopHistorySession` 遗忘逻辑、五端对齐矩阵、审查安排（含编组 3 iOS 模拟器实测）、录屏计划及全部 delta-spec 目标均已于 Round 1/2 核实闭合。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R2-C1` | `accepted` | `design.md` §现状分析、§决策 4（第 3 点）、§1/§5.3、§五端对齐矩阵与 M1 范围/退出标准已完整落定 `isHiddenMemoryOnly(id)` 内存旁路与 `ChatRepository` 全部 5 处外键子表（`applyPage`、`setDraft`、`removePending(restoreDraft:)`、`markReadBoundary`、`saveThreadWindow`）存在性防御守卫，且经核 `ChatRepository.swift:529-585, 760, 896, 946-971` 无遗漏外键写入点。 | `closed` |

### Issues

无。

### Recommendations

无。


## Round 4

- **Reviewer**: independent Gate 2 design-reviewer (`subagent: e845e899-e00d-42ba-8a49-7c9f93e75464`, same reviewer as Rounds 1–3)
- **Target**: `docs/changes/feat-1217-chat-deletion/{spec.md,design.md,prototype.html,milestones/M1/.gitkeep}`
- **review_mode**: `full`
- **mode_reason**: 用户反馈（Q4/A4）触发需求变更（从确认弹窗改为无弹窗一键「移出列表」）、新增独立交互原型 `prototype.html`、`design.md` 新增 `## 前端原型`（含 `must-match` 契约与 Playwright 走查）并更新 §决策 5 / §3 / §5.1 / §5.3 / §5.4 / delta-spec / Runbook / M1 退出标准；未受本次交互精简影响的后端存储、安全护栏、Desktop Rust 与 iOS SQLite 外键防御沿用前序已核证据（`retained_from: Round 1–3`）。
- **started_at**: `2026-12-28T16:42:21+09:00`
- **completed_at**: `2026-12-28T16:46:26+09:00`
- **duration**: `4m 05s` (`245s`)

### Verdict

**Issues Found** — `0 CRITICAL` / `2 WARNING`

### Coverage 与证据

- **需求与跨文档一致性（`spec.md` ↔ `design.md` ↔ delta-specs ↔ M1）**：
  - 已核对 `spec.md` Q4/A4 原话记录、4 个场景、3 条 Requirement 与非目标，以及 `design.md` 全文（含 §决策 5、§3、§5.1、§5.3、§5.4、delta-specs、Runbook、M1）：均已统一收口为无阻塞确认弹窗的一键「移出列表 / Remove from list」（Web/Desktop 轻 Toast，iOS trailing swipe `allowsFullSwipe: false` 防误滑），未残留旧的确认弹窗条款或过时文案。
  - 已核对 `docs/specs/im/{conversations-messages,web-chat-ux,desktop-client,ios-client,spec}.md` 锚点与计数变更（`57 -> 58`、`71 -> 72`、`31`、`51 -> 52`）及 `M1` 录屏与三编组审查安排（`change-code-review` + `product-journey-review` + `frontend-experience-review` + 30–45s Web 关键旅程录屏）：均与本次影响相称。
- **架构与既有代码复用判断（`retained_from: Round 1–3` + Round 4 增量核实）**：
  - 后端独立表 `conversation_user_hidden`、`POST /hide`、`DELETE` 共享直聊与 `active`/`pending` PA 护栏、事务后 `conversation.unhidden` 广播、运行中隐藏未读结算、`notification-projector.ts` 隐藏态角标压制、`gateway-user-events.ts` 历史读者放行、`work.ts`/`personal-agent.ts` `includeHidden: true`、Desktop `DesktopHistorySession.forget` 与 Rust `UnreadCenter::remove_conversation` + `DismissFilter::ConversationAll`、Web `clearComposerConversationDraft`/`restoreComposerMembership`、iOS `ChatRepository` 五处 FK 守卫与内存只读旁路：均保持 Round 3 `Approved` 后的完整闭合状态，未被 Round 4 削弱。
  - Round 4 增量核实了 `src/IM/frontend/src/features/chat/components/{conversation-sidebar.tsx,sidebar-context-menu.tsx,direct-conversation-menu.tsx,message-pane-header.tsx,in-app-toast.tsx}` 与 `chat-workspace-page.tsx`：Web 侧轻量非阻塞 Toast 可沿用现有 `chat-workspace-page.tsx` 的 `role="status"` / `aria-live="polite"` 轻提示模式；但核对真实 `conversation-sidebar.tsx:688-715` 发现其并无行内 `⋯` 按钮，由此定位 `R4-W1`。
- **原型独立实操与走查证据核验（`prototype.html` + `~/.cache/nano-evidence/prototypes/feat-1217-chat-deletion/`）**：
  - 逐张视觉检查了作者保存的 6 张截图（`01-dm-context-menu.png` 至 `06-mobile-viewport.png`），并核对文件修改时间；同时使用 Playwright Chromium 在 `1440×900` 与 `390×844` 视口下对当前 `prototype.html` 独立执行了全流程实操（开启/关闭「标出本次新增」无布局偏移 `frameSame: true, menuSame: true`、场景 1–5 切换、一键移出、未读扣减、群抽屉关闭、离线/失败切换、模拟新消息重现、搜索回看发消息、EN 切换、手机视口、重置）。
  - 发现 2 项需修正的原型与设计对齐问题（`R4-W1`、`R4-W2`），其余体验决定（无弹窗一键移出节奏、群移出与群详情退群/解散分离、AI 协作只读观察仅显「移出列表」、活跃 PA 无移出项、离线禁用与失败保留、标注开关零位移、中英切换）均验证成立。

### 历史问题闭环

无新增历史未闭环问题（Rounds 1–2 全部问题已于 Round 3 `closed`，本轮抽检无回退）。

### Issues

- **`R4-W1` [WARNING]：`prototype.html` 在产品区内虚增了未纳入设计的侧栏行 `⋯` 按钮（`.conv-row-more`），与真实 `conversation-sidebar.tsx` 及 `design.md` §5.1 脱节，且 Web 移动端群聊/观察会话的移出方式未定稿**
  - **位置**：`docs/changes/feat-1217-chat-deletion/prototype.html`（L173-L183、L804）、`docs/changes/feat-1217-chat-deletion/design.md`（§5.1、§前端原型、§原型走查），对照真实产品 `src/IM/frontend/src/features/chat/components/conversation-sidebar.tsx`（L688-L715）。
  - **证据**：
    1. 真实 `conversation-sidebar.tsx` 会话行仅通过桌面 `onContextMenu` 触发 `SidebarRowContextMenu`，不存在桌面悬浮或移动端常驻的行内 `⋯` 按钮；`design.md` §5.1 与 delta-spec（`web-chat-ux.md`）也仅定义了侧栏右键菜单与私聊顶栏 `DirectConversationMenu`，未规划为 `ConversationSidebar` 新增 `⋯` 按钮或触屏长按手势。
    2. 然而 `prototype.html` 在产品区内为每条会话行（含活跃 PA 固定行）渲染了 `<button class="conv-row-more">⋯</button>`（桌面 hover 显示、`390×844` 移动端常驻，Playwright 实测 `mobileMoreCount: 5, mobilePaMoreVisible: true`，见 `02-after-one-click-remove.png`、`06-mobile-viewport.png`），且 `design.md` §原型走查将“修复侧栏行悬浮 `⋯` 按钮不重叠”当作产品布局修正记录。
    3. 按 `prototype-and-runbook.md`：“不要为了串演示自行增加产品功能或入口”。同时这也暴露出真实缺口：在 Web 移动端（`390×844` 触屏，无鼠标右键）下，若产品不增加行内 `⋯` 或长按手势，用户对**群聊**（群详情刻意不含「移出列表」）和**「AI 协作」只读观察会话**在手机浏览器中将缺少明确的侧栏移出入口。
  - **未修后果**：实施者面临原型与 `design.md` §5.1 直接矛盾——照原型做会擅自修改全站侧栏行控件并改变既有视觉密度；不照原型做则原型 `06-mobile-viewport.png` 与真实产品脱节，且 Web 移动端群聊移出路径悬空。
  - **修订建议（二选一明确收口）**：
    - 若保持既有 `ConversationSidebar` 不增行内 `⋯` 按钮：从 `prototype.html` 产品区移除 `.conv-row-more`（桌面直接演示右键），并在 `design.md` §5.1 与 §前端原型中明确 Web 移动端触屏侧栏移出方式（例如为移动端列表行补充触屏长按复用 `SidebarRowContextMenu`，或明确 `may-adapt` 范围中 Web 移动端仅私聊顶栏可达、移动端完整列表手势由原生 iOS 承接）。
    - 若确实决定在真实 `ConversationSidebar` 新增悬浮/移动 `⋯` 按钮：将其显式写入 `design.md` §5.1、`web-chat-ux.md` delta-spec、`must-match` 与 `M1` 范围，并收口活跃 PA 行的展示门控。

- **`R4-W2` [WARNING]：`prototype.html` 场景 5「重开隐藏会话后发消息自动回列表」交互损坏、切场景残留旧 Toast，且 `design.md` 引用的 6 张原型走查截图均早于最新 `prototype.html` 改稿（仍显示修复前的遮挡与缺菜单画面）**
  - **位置**：`docs/changes/feat-1217-chat-deletion/prototype.html`（L898-L914、L933-L977、L1066-L1070）、`docs/changes/feat-1217-chat-deletion/design.md`（§原型走查）、证据目录 `~/.cache/nano-evidence/prototypes/feat-1217-chat-deletion/`。
  - **证据**：
    1. **场景 5 交互断裂（Playwright 独立实操复现）**：切到 `5. 回看与新消息重现` 时 `applyScene("reopen")` 置 `state.headerMenuOpen = true`。当用户点击输入框或点击「发送」提交表单时，全局 `window.addEventListener("click")` 调用 `closeMenus()` → `renderChatPane()` 整块重建 `#chat-pane` DOM，导致点击输入框后焦点丢失（`activeElementId: ""`）、点击「发送」按钮在 `submit` 派发前即销毁表单——消息未发出且林婉清**未重新回到左侧列表**（实测 `aliceBackAfterSend: 0`，消息列表仍只有初始 2 条），直接违反原型顶栏声明的判断目标（“输入发消息即自然回到列表”）与 `prototype-and-runbook.md` 第 4 条「交互完整」。
    2. **场景切换遗留旧 Toast**：在场景 1 移出林婉清后切至场景 2，`applyScene()` 未清理 `state.toast` 与 `toastTimer`，导致 `已移出列表` 泄漏至场景 2（实测 `SCENE1_TO_2_TOAST_LEAK: "已移出列表"`）。
    3. **留档走查截图全部过期**：`prototype.html` 最新修改时间为 `2026-12-28 16:41:18`，而 `~/.cache/nano-evidence/prototypes/feat-1217-chat-deletion/` 下全部 6 张截图的修改时间为 `16:38:35 – 16:39:19`（早于改稿 2 分钟）。逐张查看原图证实：`03-group-vs-drawer-clean.png` 与 `05-reopen-hidden-chat.png` 中底部 Toast 仍直接压盖输入框（与 `must-match`“不遮挡输入框”及 §原型走查声称已改 `bottom: 72px` 矛盾）；`04-network-observer-menu.png` 并未展开右键菜单且底部只读提示栏被裁切；`06-mobile-viewport.png` 底部裁切残留着场景 5 泄漏的旧 Toast。
  - **未修后果**：评审者与用户按原型说明实测场景 5 时核心闭环走不通，且归档截图与 `design.md` 文字断言自相矛盾、不能作为有效的视觉复查证据。
  - **修订建议**：修复 `prototype.html` 中 `closeMenus()`（仅切换菜单 `hidden` 状态或局部更新菜单，避免点击输入框/发送按钮时重建 `#chat-pane` DOM）与 `applyScene()`/`btn-reset` 清空 `toast`；在同轮一并修正 `R4-W1` 后，使用 Playwright 重新渲染并更新 `~/.cache/nano-evidence/prototypes/feat-1217-chat-deletion/` 下的代表性截图并确认画面与 `design.md` 走查记录一致。

### Recommendations

- **`R4-R1`**：`prototype.html` 切换「离线」时当前仅置灰了「移出列表」，同菜单的「置顶 / 静音 / 标为已读」仍可点击并修改本地状态；如需更贴近真实离线菜单行为，可在离线态同步禁用其余写操作菜单项或在说明中注明仅「移出列表」接入了离线模拟。

### Author Resolutions

- **`R4-W1`**：`accepted` — 已从 `prototype.html` 彻底移除行内 `.conv-row-more`（`⋯`）按钮（回归验证 `rowMoreCount === 0`），保持与真实 `conversation-sidebar.tsx` 一致的列表行布局；同时在 `design.md` §5.1、§前端原型（`may-adapt` 行）与 `web-chat-ux.md` delta-spec 中明确 Web 侧栏统一采用「桌面右键 + 触屏/移动 Web 单指长按约 500ms（期间无滑动）」打开同一 `SidebarRowContextMenu`（不增行内常驻按钮，私聊另保留顶栏 `···`），并在 `prototype.html` 同步实现触屏长按支持。
- **`R4-W2`**：`accepted` — 已在 `prototype.html` 修复：① `closeMenus()` 改为直接切换 `#sidebar-ctx-menu` / `#header-ctx-menu` 的 `hidden` 状态、不再重建 `#chat-pane` DOM（Playwright 实测场景 5 点击 `#composer-input` 保持 `activeElementId === "composer-input"`、提交消息后 `aliceBackAfterSend === 1`）；② 新增 `clearToast()` 并在 `applyScene()` 与重置按钮中调用（实测场景 2 与移动端均无 Toast 泄漏）；③ 在最终改稿之后全量重新截取 `~/.cache/nano-evidence/prototypes/feat-1217-chat-deletion/01..06*.png` 并逐张视觉核验（确认无 Toast 遮挡输入框、`04-network-observer-menu.png` 完整呈现观察菜单与底部只读栏、`06-mobile-viewport.png` 无 `⋯` 按钮与残留 Toast），并同步更新 `design.md` §原型走查。
- **`R4-R1`**：`accepted` — 已在 `prototype.html` 离线态同步禁用侧栏右键菜单的「置顶 / 静音 / 标为已读」，与真实离线行为保持一致。


## Round 5

- **Reviewer**: independent Gate 2 design-reviewer (`subagent: e845e899-e00d-42ba-8a49-7c9f93e75464`, same reviewer as Rounds 1–4)
- **Target**: `docs/changes/feat-1217-chat-deletion/{spec.md,design.md,prototype.html,milestones/M1/.gitkeep}` & `~/.cache/nano-evidence/prototypes/feat-1217-chat-deletion/01..06*.png`
- **review_mode**: `closure`
- **mode_reason**: 针对 Round 4 的两项 WARNING（`R4-W1`、`R4-W2`）及一项 Recommendation（`R4-R1`）定向修订了 `prototype.html`、刷新了 6 张原型走查截图，并同步收口 `design.md` §5.1 / §前端原型 / `web-chat-ux.md` delta-spec；其余需求、后端契约、Desktop Rust、iOS SQLite 外键防御与 M1 退出标准未变动（`retained_from: Round 1–4`）。
- **started_at**: `2026-12-28T16:49:19+09:00`
- **completed_at**: `2026-12-28T16:49:35+09:00`
- **duration**: `16s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING`

### Coverage 与证据

- 核对 `design.md` §5.1、§前端原型（`may-adapt` 行与 §原型走查）及 `web-chat-ux.md` delta-spec：已明确 Web 侧栏菜单采用「桌面右键 + 触屏/移动 Web 单指长按约 500ms（期间无滑动）」，不新增行内常驻 `⋯` 按钮，与真实 `conversation-sidebar.tsx` 布局一致且闭合了移动 Web 群聊/观察会话移出路径。
- 独立使用 Playwright Chromium 对最新 `prototype.html`（mtime `16:47:40`）执行全量回归验证：
  - `.conv-row-more` 彻底清除（`rg` 零命中，桌面与 `390×844` 移动模式均为 `0`），移动端触屏长按 500ms 正常在视口内打开 `SidebarRowContextMenu`（`mobileLongPressMenuVis: true, mobileLongPressInViewport: true`）；
  - 标注开关零布局偏移（`frameShiftFree: true`）；
  - 场景 5 点击输入框后 `#header-ctx-menu` 关闭且焦点保持在 `#composer-input`（`focusedId: "composer-input"`），常规填表发送与直接点提交均正常追加消息并使林婉清回到侧栏（`aliceBack: 1`, `aliceBackDirectSubmit: 1`, `toastAfterSend: "消息已发送，会话已回到列表"`），且 Toast 位于输入框上方无遮挡（`toastAboveComposerS5: true`）；
  - 场景切换与重置均清空旧 Toast（`toastInScene2: ""`, `toastAfterReset: ""`）；
  - 离线态侧栏菜单全部 4 项（置顶/静音/标为已读/移出列表）同步置灰禁用。
- 核对 `~/.cache/nano-evidence/prototypes/feat-1217-chat-deletion/01..06*.png` 文件时间戳（`16:47:57 – 16:47:59`，严格晚于 `prototype.html` `16:47:40`）并逐张打开原图视觉核验：全部 6 张图均准确反映最新无遮挡、无行内 `⋯`、无 Toast 泄漏、观察菜单与只读底栏完整可见的最终状态。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R4-W1` | `accepted` | `prototype.html` 已彻底移除 `.conv-row-more`（`moreBtns: 0`、`mobileMoreCount: 0`）并实现触屏长按打开菜单（`mobileLongPressMenuVis: true`）；`design.md` §5.1、§前端原型与 `web-chat-ux.md` delta-spec 已一致定稿为「桌面右键 + 触屏单指长按约 500ms，不新增行内常驻按钮」；`02`/`06` 刷新截图核验无行内 `⋯` 按钮。 | `closed` |
| `R4-W2` | `accepted` | `prototype.html` 修复 `closeMenus()` 后 Playwright 实测场景 5 焦点保持、发消息正常回流侧栏（`aliceBack: 1`, `aliceBackDirectSubmit: 1`），切场景与重置清空旧 Toast（`toastInScene2: ""`, `toastAfterReset: ""`）；全部 6 张截图时间戳 `16:47:57–16:47:59` 晚于 `prototype.html`（`16:47:40`），逐张视觉核验确认 `03`/`05` 无 Toast 遮挡输入框、`04` 完整展开观察菜单与底部只读栏、`06` 无残留 Toast。 | `closed` |
| `R4-R1` | `accepted` | Playwright 实测离线态侧栏菜单「取消置顶 / 静音 / 标为已读 / 移出列表」全部为 `disabled: true`。 | `closed` |

### Issues

无。

### Recommendations

无。
