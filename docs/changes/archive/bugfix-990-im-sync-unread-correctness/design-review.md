# Design Review: bugfix-990-im-sync-unread-correctness

## Round 1

### Metadata

- **Reviewer**: Independent Gate 2 Design Reviewer (`subagent:c23a760a-c4a5-4ac8-a4d4-d58bc7023300`)
- **Target**: `docs/changes/bugfix-990-im-sync-unread-correctness/`（`incident.md` v1、`design.md`、`specs/im/conversations-messages.md`、`specs/im/web-chat-ux.md`、`specs/im/ios-client.md`、`milestones/M1-sync-unread-correctness/`）
- **Reviewed Baseline**: worktree `bugfix-990-im-sync-unread-correctness`（`f7aae9bb1`）
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立审查，覆盖全部现状断言、9 项修复决策、共享契约与 4 端代码组装入口、3 份 delta-spec、五端对齐矩阵、审查安排与里程碑骨架。
- **started_at**: `2026-12-16T15:50:16+09:00`
- **completed_at**: `2026-12-16T15:58:30+09:00`
- **duration**: `8m14s`

### Verdict

**Changes Requested** — `4 CRITICAL / 5 WARNING / 3 NOTE`

核心修复方向（`offset` 幂等合并、`cursor_ahead_of_event_store` 闭环、事务内统一丢弃投影、1v1 话题通知路由、`conversation.updated` 轻量改名事件）整体与现有架构契合，且 `docs_check.py` 与五端对齐矩阵格式校验通过；但逐项核对真实源码后发现 4 项会直接导致功能失效或数据错算的阻断级设计缺陷（`main_unread_count` 推导公式数学错误、Web `conversation-detail` 4 元组 key 失配与 `renameMutation` 漏同步、iOS `inspectedConversation` 阴影导致当前会话改名不刷新、跨组件用户旅程审查安排缺失 `product-journey-review`）以及 5 项边界与契约精确性问题，需修订后再复审。

### Coverage 与证据

- **现状与架构判断**：已逐一核对真实产品组装与运行入口：
  - 共享契约：`packages/product-contracts/src/im-chat-frames.ts`、`im-user-events.ts`、`chat.ts`、`native-http-validation.ts`、`scripts/generate-client-contracts.ts`、`scripts/contract-inventory/relay-wire.ts`。
  - IM 服务端：`apps/im-server/src/gateway.ts`、`message-records.ts`、`chat-streaming.ts`、`threads.ts`、`collaboration.ts`、`notification-projector.ts`、`messaging.ts`、`conversation-access.ts`、`conversation-name.ts`。
  - Web / Desktop 前端：`src/IM/frontend/src/app/App.tsx`、`features/chat/chat-types.ts`、`chat-stream-reducer.ts`、`chat-stream-reducer.test.ts`、`features/notifications/local-unread-feedback.ts`、`local-unread-feedback.test.tsx`、`features/chat/hooks/use-global-message-toast.ts`、`features/chat/use-membership-cache.ts`、`features/chat/desktop-history-session.ts`、`features/chat/desktop-history-view.tsx`、`features/chat/chat-workspace-page.tsx`、`features/chat/chat-api.ts`、`features/chat/chat-event-refresh.ts`、`features/chat/message-preview-cache.ts`、`realtime/user-stream/user-stream-runtime.ts`。
  - Desktop 原生宿主：`apps/desktop/src/notifications.rs`（实核 L256-290、L1550-1584：Rust 端已消费 `resync_required` 重置 `tracker.cursor` 并已处理 `conversation.updated` 的 `{ conversation_id, title }`，无需改 Rust 代码，`Desktop (macOS/Windows): shared` 判定成立）。
  - iOS 原生端：`src/IM/ios/NanoIM/Features/Chat/ChatStore.swift`、`ChatModels.swift`、`ConversationView.swift`、`ThreadView.swift`、`IMNativeValidator.swift`。
  - 仓内门禁与规范：`scripts/docs_check.py`（含未跟踪的 `bugfix-990` 目录实测通过，0 problems）、`scripts/check_platform_parity.py`、`scripts/ci_change_scope.py`（不命中 `JOURNEYS` 5 个受控入口）、`docs/specs/im/conversations-messages.md` / `web-chat-ux.md` / `ios-client.md`。
- **架构与复用核查**：
  - 抽取 `discardMessageProjectionInTx` 供 `MessageRecords.discard` 与 `collaboration.ts:cleanupRevokedConversationsInTx` 共用方向正确，消除了两处分叉。
  - `DesktopHistorySession`（`desktop-history-session.ts:207`）与 `useMembershipCache`（`use-membership-cache.ts:170`）均不响应 `conversation.updated`，符合轻量改名不挂起/清缓存的设计预期；但 Web 端 `conversation-detail` 更新落点与 `use-membership-cache.ts`（4 元组 key + 置顶重排）的边界需对齐。
  - `NativeHTTPValidation.js` 经 `scripts/generate-client-contracts.ts` 打包 `native-http-validation.ts`（依赖 `im-chat-frames.ts` 与 `im-user-events.ts`），同步机制准确；`userEventNames` 自动展开 `stateEvents` 键名，可自然通过 `relay-wire.ts` 校验。
  - 里程碑 `M1-sync-unread-correctness` 聚合为单一完整闭环范围合理，无并行冲突；但需随 `R1-C4` 补充隔离实栈旅程验收退出标准。

### 历史问题闭环

无（Round 1 首次审查）。

---

### Issues

#### CRITICAL

##### `R1-C1` · `patchConversationPreview` 的 `main_unread_count` 推导公式混淆「未读话题个数」与「话题未读回复总条数」

- **位置**：`design.md` §涉及范围（L25）、§关键决策 #5（L100）；`specs/im/web-chat-ux.md` Scenario 2（L21）；`incident.md` §修复方向（L73）
- **证据**：
  - `apps/im-server/src/threads.ts:138-148`（`unreadThreadBreakdown`）与权威规范 `docs/specs/im/conversations-messages.md:840` 定义：
    - `unread_count` = `main_unread_count + thread_unread_sum`（主时间线未读条数 + 所有未读话题的未读回复**条数之和**）；
    - `unread_thread_count` = `count(*)`（存在未读回复的**话题个数**，并非未读回复总条数）。
  - `design.md` L100 与 `specs/im/web-chat-ux.md` L21 采用 `Math.max(0, explicitUnread - (item.unread_thread_count ?? 0))`，用「总未读条数」减去「未读话题个数」。
  - 反例：会话存在 1 条未读主消息与 1 个含 5 条未读回复的话题（`unread_count = 6, main_unread_count = 1, unread_thread_count = 1`）。当该主消息触发 `permission.request` 或 `message.completed`（`hint.conversation_unread = 6`）时，方案公式算出 `6 - 1 = 5`，直接将 `main_unread_count` 从 `1` 污染为 `5`；若原本 `main_unread_count = 0` 而新来 1 条主消息（`explicitUnread = 6`），同样错算为 `5` 而非 `1`。
- **未修后果**：凡会话内任一未读话题包含超过 1 条未读回复，主时间线收到 `permission.request` / `message.completed` / 新消息时 `main_unread_count` 都会被严重虚高，破坏已有的主消息/话题未读拆分契约。
- **修订要求**：
  - `patchConversationPreview` 仅在非话题主时间线事件（`!threadRootId`）触发，事件本身不改变 `thread_unread_sum`。改用当前缓存推导既有话题未读回复总条数：
    `inferredThreadUnreadSum = (item.unread_thread_count ?? 0) === 0 ? 0 : Math.max(0, item.unread_count - item.main_unread_count)`，
    据此计算 `nextMainUnread = explicitUnread === 0 ? 0 : Math.max(0, explicitUnread - inferredThreadUnreadSum)`（`explicitUnread === undefined` 时沿用旧流回退分支）。
  - 同步修订 `specs/im/web-chat-ux.md` Scenario 2，移除错误公式，改为描述「保留既有话题未读回复总条数、不因同消息的 `permission.request` / `message.completed` 重复累加且不超过 `conversation_unread`」的契约不变量。

##### `R1-C2` · Web `conversation-detail` 活跃缓存键为 4 元组，方案按 3 元组更新会静默失配且遗漏 `renameMutation`

- **位置**：`design.md` §涉及范围（L25-26）、§关键决策 #6（L108-109）；`specs/im/web-chat-ux.md` Scenario 3（L26）
- **证据**：
  - `src/IM/frontend/src/features/chat/chat-workspace-page.tsx:555` 中活跃聊天页详情查询使用 **4 元组** key：`["chat", "conversation-detail", conversationId, selfUserId]`（`use-membership-cache.ts:116` 与 `chat-workspace-page.tsx:2371` 亦全部使用 4 元组）；3 元组 `["chat", "conversation-detail", toast?.conversationId]` 仅存在于 `use-global-message-toast.ts:620` 的 toast 兜底查询。
  - React Query 中 `queryClient.setQueryData(key, updater)` 执行**精确匹配**（不同于 `invalidateQueries` / `setQueriesData` 的前缀匹配）。若 `use-global-message-toast.ts` 按 `design.md` L108-109 对 3 元组 `["chat", "conversation-detail", cid]` 调用 `setQueryData`，将完全无法命中活跃聊天详情缓存。
  - 更严重的是，`chat-workspace-page.tsx:1867-1873` 的 `renameMutation.onSuccess` 仅失效 `["chat", "conversations"]` 与 `["work-conversation-names"]`，此前依赖服务端广播 `conversation.membership_changed` 才触发 `recheckActiveMembership` 刷新 `conversation-detail`。切换为 `conversation.updated` 后，若 `setQueryData` 失配（或 WS 短暂重连），连发起改名者自己的当前会话顶栏与 `GroupSettings` 标题都会停留在旧值。
- **未修后果**：Web / Desktop 在线浏览会话时收到 `conversation.updated`、`conversation.read`、`conversation.preference_updated` 或本人改名后，当前会话顶栏标题、置顶/静音状态与 `GroupSettings` 抽屉全部不更新，直接违背缺陷 #8、#9 的修复目标。
- **修订要求**：
  - 明确 `use-global-message-toast.ts` 对 `conversation.updated` / `conversation.read` / `conversation.preference_updated` 使用前缀匹配的 `queryClient.setQueriesData<Conversation>({ queryKey: ["chat", "conversation-detail", cid] }, ...)` 与 `patchPendingChatReads(queryClient, { queryKey: ["chat", "conversation-detail", cid] }, ...)`，确保同时命中 4 元组活跃详情与 3 元组 toast 兜底缓存。
  - 明确 `chat-workspace-page.tsx` 的 `renameMutation.onSuccess(updated)` 同步更新 `["chat", "conversation-detail", updated.id, selfUserId]`（或前缀 `setQueriesData`）。
  - 修订 `specs/im/web-chat-ux.md` Scenario 3，以用户可观测的「会话列表、当前会话详情与设置面板同步更新」或显式覆盖含查看者维度的详情缓存表述，避免将 3 元组内部 key 写死为契约。

##### `R1-C3` · iOS `ChatStore.swift` 消费 `conversation.updated` 遗漏 `inspectedConversation`，导致当前打开的会话标题不刷新

- **位置**：`design.md` §涉及范围（L28）、§关键决策 #6（L110）
- **证据**：
  - `src/IM/ios/NanoIM/Features/Chat/ConversationView.swift:155` 与 `ThreadView.swift:125` 优先读取 `store.inspectedConversation`：
    `store.inspectedConversation?.id == conversationID ? store.inspectedConversation : store.conversations.first { $0.id == conversationID }`。
  - 打开任意会话时 `ChatStore.swift:1907` 会写入 `inspectedConversation`。
  - `design.md` L110 仅设计更新 `conversations[index].title` 并调用 `persistConversation`；核对 `ChatStore.swift:1284-1305`，`persistConversation` 只同步 `conversations` 数组，**不会**更新 `inspectedConversation`。
  - 同时 `conversation.updated` 为无 `event_id` 状态事件，必须在 `ChatStore.swift:1753` 的 `guard let eventID = event.event_id` 之前处理。
- **未修后果**：iOS 用户正在查看某群聊或私聊时，他人改名后聊天详情头与话题页头仍显示旧标题（且不再触发 `verifyAccess` 刷新），直接破坏 `incident.md:113-116` 与 `specs/im/ios-client.md:13-15` 的核心验收场景。
- **修订要求**：
  - 在 `design.md` 中明确：`ChatStore.swift` 在 `consume(_:)` 的 L1753 `guard let eventID` 之前处理 `conversation.updated`；除在 `conversations` 命中时就地更新 `title` 并 `persistConversation` 外，若 `inspectedConversation?.id == chat` 必须同步就地更新 `inspectedConversation?.title = title`。

##### `R1-C4` · `本次审查安排` 漏选 `product-journey-review`，将跨组件用户旅程验收降级为纯单测与静态读码

- **位置**：`design.md` §本次审查安排（L149-156）、§Runbook for Reviewer（L172-182）、§Milestones（L186-188）
- **证据**：
  - `change-design-reviewer` 规范硬性要求：凡方案涉及跨组件用户旅程却漏选 `product-journey-review`，或把证据方法降级为纯静态读码、单测、受控桩的，必须作为 `CRITICAL` 阻断打回。
  - 本 unit 横跨 `product-contracts` → `im-server` → Web / Desktop → iOS 四层，直接改动多条跨组件用户可观察旅程：
    1. 在线查看会话期间对端改群名（`PATCH /conversations/:id` → 真实 WS 推送 `conversation.updated` → Web 顶栏与侧栏就地刷新，无权限复核遮罩/时间线重置）；
    2. 侧栏右键「标为已读」与置顶/静音联动当前会话详情 / `GroupSettings` 状态同步，以及跨端已读重连清除本地红点；
    3. 非外部 1v1 话题回复触发通知并点击直达 `?thread=` 面板。
  - `design.md` L151-154 仅安排了 `change-code-review` + 各类单测，且 `Runbook for Reviewer` 声明「无常驻服务」。本轮发现的 `R1-C2` 与 `R1-C3` 正是仅靠局部 mock 单测极易遗漏的跨组件组装缺陷。
- **未修后果**：Gate 4 阶段缺少真实 `im-server` + 真实浏览器驱动的端到端验收，跨组件事件载荷、query key 对齐与 UI 状态联动风险无法在合并前闭环。
- **修订要求**：
  - 在 `design.md` §本次审查安排 中新增 `product-journey-review` 编组，明确在隔离 worktree 实例上针对核心跨组件旅程（至少覆盖：在线改群名不中断阅读与标题就地同步、侧栏标已读/偏好同步详情面板、1v1 话题通知路由直达）通过真实浏览器与真实 `im-server` 验证。
  - 在 `Runbook for Reviewer` 中补充隔离栈启停命令（`./scripts/e2e-up.sh` / `./scripts/e2e-down.sh`）与验证入口，并在 `M1` 退出标准中对应体现。

---

#### WARNING

##### `R1-W1` · `conversation.updated` 广播对象仅发 `s.members(id)`，遗漏直聊观察者（`directAgentOwners`）

- **位置**：`design.md` §关键决策 #6（L107）；`specs/im/conversations-messages.md` Scenario 3（L26）
- **证据**：
  - `apps/im-server/src/gateway.ts:285-292` 与 `apps/im-server/src/conversation-access.ts:174-204` 提供共享广播目标 `'conversation-readers'`（内部调用 `conversationReaderIds`），统一投递给当前有权限的成员与直聊 Agent 拥有者观察者（`directAgentOwners`）。
  - `design.md` L107 指定 `ctx.gateway.broadcast(s.members(id).map(u => u.id), ...)`，将导致直聊改名时只读观察者（如拥有该 Agent/PA 的账号）收不到 `conversation.updated`，其侧栏与观察详情页标题滞后。
  - 另外，`specs/im/conversations-messages.md` L26 写「仅当 `visibility` 变化时继续广播 `conversation.membership_changed`」，易被误读为其他接口不再发送该事件。
- **未修后果**：拥有 Agent 的观察者在直聊改名后看不到实时标题更新；delta-spec 对 `conversation.membership_changed` 的适用范围表述过宽。
- **修订要求**：
  - `messaging.ts` 仅改标题分支改为 `ctx.gateway.broadcast('conversation-readers', { op: "event", event_type: "conversation.updated", conversation_id: id, data: { conversation_id: id, title: updated.title } })`。
  - 同步更新 `specs/im/conversations-messages.md` L26：接收者覆盖成员与直聊观察者，并限定「在 `PATCH /im/v1/conversations/:id` 中仅当提交 `visibility` 时继续广播 `conversation.membership_changed`」。

##### `R1-W2` · `message.delta` 的 `offset` 合并遗漏 `m.content.length < ev.offset` 分支，且契约改动范围漏列 `packages/product-contracts/src/chat.ts`

- **位置**：`design.md` §涉及范围（L11-14）、§关键决策 #1（L81）；`specs/im/conversations-messages.md` Scenario 2（L21）
- **证据**：
  - `design.md` L81 仅规定了 `m.content.length >= ev.offset + ev.delta_text.length`（跳过）、`m.content.length >= ev.offset`（截取尾部）及 `ev.offset === undefined`（直接追加），未定义 `typeof ev.offset === 'number' && m.content.length < ev.offset`（即本地正文短于事件 `offset`，存在中间缺口）时的行为。若实现默认落入跳过分支，则一旦缺失任意一段中间 delta，后续全部 delta 都会因 `m.content.length < ev.offset` 被永久丢弃，流式输出直接卡死直至 `message.completed`。
  - `packages/product-contracts/src/chat.ts:224` 定义 `ChatEvent` 的 `message.delta` 载荷为 `{delta: string; delta_text: string; idempotency_key?: string}`。`apps/im-server/src/chat-streaming.ts:72-74` 调用 `records.chatEvent` 受此类型约束，但 `design.md` 涉及范围漏列 `chat.ts`。
  - （同步提示：`src/IM/frontend/src/features/chat/chat-stream-reducer.test.ts:847-871` 既有测试用默认 `completed` 的 `timelineMessage` 夹具发送 `message.delta`，启用终态守卫后需将该测试夹具修正为 `delivery_status: "running"`。）
- **未修后果**：流式缺口场景可能卡死渲染；未改 `chat.ts` 将导致 `im-server` 类型编译失败。
- **修订要求**：
  - 在 `design.md` §关键决策 #1 明确 `m.content.length < ev.offset` 时降级追加 `ev.delta_text`（由 `message.completed` 最终权威收敛），避免流式永久停滞。
  - 在 `design.md` §涉及范围 的 `packages/product-contracts/src/` 下补列 `chat.ts`（为 `ChatEvent['message.delta']['data']` 增加 `offset?: number`）。

##### `R1-W3` · `discardMessageProjectionInTx` 缺少 `sender_user_id / externalPeer` 未读扣减守卫说明，且 `gateway.replay` 未明确 `cursor > top` 时保留 presence/contacts 补偿

- **位置**：`design.md` §关键决策 #2（L85）、#3（L88-90）
- **证据**：
  - 现网 `apps/im-server/src/message-records.ts:205` 用 `WHERE p.conversation_id=? AND (p.user_id!=? OR ?=1)` 排除非外部消息发送者本人（因为 `insert()` L594 从未给发送者加未读）。`design.md` L89-90 为修复发送者本人指向被删消息的 `last_read_message_id` 而改为遍历所有 `conversation_participants`，但未显式限定仅对 `affectsUnread = p.user_id !== row.sender_user_id || externalPeer === 1` 的成员重算/扣减 `unread_count`。若对 `p.user_id === row.sender_user_id && !externalPeer && p.last_read_message_id === null` 执行 `Math.max(p.unread_count - 1, 0)`，会误减发送者本人的合法未读数。
  - `apps/im-server/src/gateway.ts:470-518` 中，`gap_too_large` 与 `replay_window_expired` 发送 `resync_required` 后不提前 `return`，而是继续落到 L504-517 设置 `b.cursor = top; b.ready = true;` 并发送 `contacts.changed`、`node.status_changed`、`sendAgentStatuses({kind:'replay'})`。`design.md` L85 未明确 `cursor > top` 分支同样继续执行 L504-517；若写成早退 `return`，Web 复用该连接恢复后会漏掉建连时的节点/Agent 在线状态补偿。
- **未修后果**：丢弃消息时可能把发送者真实未读多减 1；游标超前自愈后 Web 端在线状态/联系人变更补偿可能缺失。
- **修订要求**：
  - 在 `design.md` §关键决策 #3 显式写明：`last_read_message_id === id` 的修复对全部 `conversation_participants` 生效，而 `unread_count` 扣减/重算仅对 `p.user_id !== row.sender_user_id || externalPeer === 1` 生效。
  - 在 `design.md` §关键决策 #2 显式写明：`cursor > top` 与 `gap_too_large` / `replay_window_expired` 同构，下发 `userResync.frame('cursor_ahead_of_event_store')` 后不早退，继续落到 `b.cursor = top; b.ready = true` 与后续 `contacts.changed` / presence 回放。

##### `R1-W4` · `onRecovery` 使用无版本 `string[]` 快照存在 `handleResync` 并发误清风险，`notification-projector.ts` 的 `!conv?.external_source` 在 `conv` 缺失时过宽

- **位置**：`design.md` §关键决策 #4（L95-96）、#7（L113）
- **证据**：
  - `src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts:259` 在 `handleResync` 触发 `onRecovery` 时 WS 保持打开。若 `c1` 在 `onRecovery` 前已在 `locallyUnreadConversationIds` 中，仅用 `string[]` 快照时，若 `invalidateQueries` 异步等待期间 `c1` 恰好又收到新消息并调用 `markLocalUnreadFeedback("c1")`，等待结束后的 `clearLocalUnreadFeedbackMany(staleIds)` 仍会误清这条新未读反馈。
  - `apps/im-server/src/notification-projector.ts:332, 376` 原判断为 `convType === 'group'`（`conv` 缺失时求值为 `false`）；改为 `!conv?.external_source` 后，若 `conv` 为 `undefined` 会求值为 `true`。
- **未修后果**：重同步窗口内同会话新消息的本地未读兜底可能被误清；缺失会话行时错误附加话题路由参数。
- **修订要求**：
  - `local-unread-feedback.ts` 改为按每会话写入代次（`Map<string, number>`）记录快照，`clearLocalUnreadFeedbackMany` 仅清理代次未递增的条目。
  - `notification-projector.ts` L332 与 L376 守卫收紧为 `Boolean(conv && !conv.external_source)`。

##### `R1-W5` · `specs/im/ios-client.md` 过度约束内部预览缓存实现，且 `关键旅程录屏` 声明需随 `product-journey-review` 重新对齐

- **位置**：`specs/im/ios-client.md` Scenario 1（L15）；`design.md` §本次审查安排（L155）
- **证据**：
  - `specs/im/ios-client.md` L15 将「不清空消息预览缓存」写入验收条款。若有同等满足用户目标的合理实现希望在 `conversation.updated` 时就地更新/温和刷新转发预览卡中缓存的 `conversation_title`（避免预览卡继续显示旧群名 60s），该条款会将其误判为回归。
  - 在落实 `R1-C4` 新增 `product-journey-review` 后，需按 `docs/development/journey-recording.md` 重新核对 `关键旅程录屏` 策略（例如在线改名消除权限复核遮罩闪烁、侧栏标已读清除幽灵红点是否录制短前后对照，或给出与新增 `product-journey-review` 自洽的明确豁免边界）。
- **未修后果**：delta-spec 锁死无关实现细节；录屏计划与实栈旅程审查脱节。
- **修订要求**：
  - 收窄 `specs/im/ios-client.md` L15 为用户可观测行为（「就地更新内存会话标题并写回本地持久化存储，不触发访问复核遮罩、不重置消息流与当前阅读位置」）。
  - 修订 `design.md` L155，使其与补充后的 `product-journey-review` 范围一致。

---

### Recommendations (NOTE)

- **`R1-R1`**：`use-global-message-toast.ts` 消费 `conversation.updated` 时可同步失效 `["work-conversation-names"]`（`src/IM/frontend/src/features/settings/agents/agent-work-panel.tsx:247`），使 Agent Work 视图在他端改名后也保持标题同步；同时检查 `use-global-message-toast.ts:500` 的旧流（无 `notification_hint`）分支是否一并把 `permission.request` 纳入列表刷新。
- **`R1-R2`**：`use-membership-cache.ts:110-119` 与 `use-global-message-toast.ts:299-322` 当前都订阅并处理 `conversation.preference_updated`（前者按 `is_pinned` 重排并更新 4 元组详情，后者未重排）。实施时建议明确两者分工（或让 `use-global-message-toast.ts` 不破坏置顶排序），避免双写漂移。
- **`R1-R3`**：`chat-workspace-page.tsx` 中的 `handleSidebarTogglePin`、`handleSidebarToggleMute` 与 `GroupSettings.onPreferenceChange`（L2128-2145、L2590）可直接复用 `updateConversation` 返回的 `updated` 对象调用 `setQueriesData` 更新 `conversation-detail`（参考 L2371 `MessagePane.onPreferenceChange`），减少一次多余的详情 GET 请求。


---

## Round 2

### Metadata

- **Reviewer**: Independent Gate 2 Design Reviewer (`subagent:c23a760a-c4a5-4ac8-a4d4-d58bc7023300`)
- **Target**: `docs/changes/bugfix-990-im-sync-unread-correctness/`（修订后 `incident.md`、`design.md`、`specs/im/conversations-messages.md`、`specs/im/web-chat-ux.md`、`specs/im/ios-client.md`）
- **Reviewed Baseline**: worktree `bugfix-990-im-sync-unread-correctness`（`f7aae9bb1`）
- **review_mode**: `delta`
- **mode_reason**: 针对 Round 1 提出的 `4 CRITICAL / 5 WARNING / 3 NOTE` 进行逐项闭环复审，并核查本轮修订引入的边界变化与波及范围（未变更部分沿用 Round 1 证据）。
- **started_at**: `2026-12-16T16:01:35+09:00`
- **completed_at**: `2026-12-16T16:03:00+09:00`
- **duration**: `1m25s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING / 1 NOTE`

Round 1 全部 `4 CRITICAL` 与 `5 WARNING`（以及 3 项可选建议）均已在 `design.md`、`incident.md` 与 3 份 delta-spec 中完整闭环，未引入新的设计缺陷或跨端契约冲突，可以进入实施阶段（Gate 3 / M1）。

### Coverage 与证据

- **本轮增量核对**：
  - `design.md`（L11-29、L36-39、L45、L81-132、L158-209）：逐行核验 `chat.ts` 契约增补、`offset` 四分支合并规则、`gateway.replay` 同构不早退、`discardMessageProjectionInTx` 全员修复水位线 + `affectsUnread` 守卫、`local-unread-feedback.ts` 代次 Map、`inferredThreadUnreadSum` 反推、`broadcast('conversation-readers', ...)`、Web 前缀 `setQueriesData` + `renameMutation` / Pin / Mute 直写详情缓存、iOS 前置处理 `conversation.updated` + `inspectedConversation?.title` 同步、`notification-projector.ts` `Boolean(conv && !conv.external_source)`、Group 2 `product-journey-review` 与 `1440×900` 关键旅程录屏、Runbook 与 M1 退出标准。
  - 3 份 delta-spec（`specs/im/conversations-messages.md`、`specs/im/web-chat-ux.md`、`specs/im/ios-client.md`）：逐条核对修订后的 Scenario 与目标 canonical spec 兼容性，无回归误判。
  - `scripts/e2e-up.sh`：核对隔离启停脚本参数与健康检查路径（`http://127.0.0.1:$IM_PORT/health`、输出文件 `.e2e-ports.env`）。
  - `scripts/docs_check.py`：包含本 unit 全部文件实测通过（0 problems）。
- **沿用未受影响项**：`retained_from: Round 1` — `apps/desktop/src/notifications.rs` 原生事件兼容、`NativeHTTPValidation.js` 生成与 `relay-wire.ts` 校验、五端对齐矩阵结构、`ci_change_scope.py` `JOURNEYS` 路由核查均未发生影响性变化，沿用 Round 1 实核证据。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核查证据 | 状态 |
|---|---|---|---|
| `R1-C1` | 改为以 `inferredThreadUnreadSum` 保留既有话题未读回复总条数反推 `main_unread_count`，并修订 delta-spec | `design.md` L113-116、`incident.md` L73、`specs/im/web-chat-ux.md` L18-21；公式与 `apps/im-server/src/threads.ts:138-148` 契约严格一致 | `closed` |
| `R1-C2` | Web 改用前缀匹配 `setQueriesData` + `patchPendingChatReads` 同步 4 元组活跃详情与 3 元组 toast 兜底，补齐 `renameMutation` 与 Pin/Mute 详情同步 | `design.md` L26-27、L124-127、`specs/im/web-chat-ux.md` L23-26；精确覆盖 `chat-workspace-page.tsx:555, 1867-1873` 与 `use-global-message-toast.ts:620` | `closed` |
| `R1-C3` | iOS `ChatStore.swift` 在 `guard let eventID` 前消费 `conversation.updated`，同步更新 `conversations[index].title`、`inspectedConversation?.title` 与本地持久化 | `design.md` L29、L128-129、L165、`specs/im/ios-client.md` L15；解决 `ConversationView.swift:155` 与 `ThreadView.swift:125` 的 `inspectedConversation` 阴影 | `closed` |
| `R1-C4` | 补充 Group 2 `product-journey-review`（隔离实栈 + 真实浏览器）、Runbook 启停回收与 M1 退出标准 | `design.md` L173、L192-203、L209；跨组件用户旅程具备实栈验证与录屏计划 | `closed` |
| `R1-W1` | `conversation.updated` 改用 `broadcast('conversation-readers', ...)` 并收窄 delta-spec 措辞 | `design.md` L23、L45、L123、`specs/im/conversations-messages.md` L26；覆盖成员与 `directAgentOwners` 观察者 | `closed` |
| `R1-W2` | 补齐 `packages/product-contracts/src/chat.ts`，明确 `m.content.length < ev.offset` 缺口降级追加及 `chat-stream-reducer.test.ts` 夹具同步 | `design.md` L13、L36、L84-91 | `closed` |
| `R1-W3` | 明确 `discardMessageProjectionInTx` 的 `affectsUnread` 守卫与 `gateway.replay` `cursor > top` 不早退 | `design.md` L17-18、L94-102 | `closed` |
| `R1-W4` | `local-unread-feedback.ts` 升级为代次 `Map<string, number>`；`notification-projector.ts` 收紧为 `Boolean(conv && !conv.external_source)` | `design.md` L22、L26、L105-109、L131-132 | `closed` |
| `R1-W5` | 收窄 `specs/im/ios-client.md` 为用户可观测行为并使 `关键旅程录屏` 与 Group 2 自洽 | `specs/im/ios-client.md` L15、`design.md` L175 | `closed` |

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations (NOTE)

- **`R2-R1`**：`design.md` L196（`Runbook for Reviewer`）提到 `./scripts/e2e-up.sh --im-only` 与 `.e2e-state.json`；实核 `scripts/e2e-up.sh:12-29, 478`，该脚本实际无 `--im-only` 参数，默认运行 `./scripts/e2e-up.sh`（或 `./scripts/e2e-up.sh --profile daily`）并输出端口映射 `.e2e-ports.env`（`--profile daily` 另输出 `.e2e-daily.json`）。因表中已自带 `./scripts/e2e-up.sh` 回退命令且健康检查 `http://127.0.0.1:<im_port>/health` 准确，不阻断实施；实施或归档时顺手更正文件名与参数即可。
