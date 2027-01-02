# feat-1217: 支持删除聊天 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

- **共享契约与代码生成**：
  - `packages/product-contracts/src/im-http-routes.ts`、`packages/product-contracts/src/im-chat-http.ts`：定义 IM 聊天 HTTP 路由与 `Conversation` / `reconciledHistory` / `chatHttp` Zod schema。
  - `packages/product-contracts/src/im-user-events.ts`：定义 `/im/ws/user` 规范化事件及校验器（当前 `stateEvents` 含 `conversation.updated`、`conversation.preference_updated`、`conversation.read`、`conversation.membership_changed`、`conversation.execution_cleanup`，不含 `conversation.deleted`——后者仅存在于客户端遗留兼容分支）。
  - `scripts/generate-client-contracts.ts`：生成 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
- **IM 中心服务（`apps/im-server`）**：
  - `apps/im-server/src/schema.sql`、`apps/im-server/src/db.ts`：SQLite 表结构定义与自动建表。
  - `apps/im-server/src/messaging.ts`：`conversations()`、`createConversation()`、`deleteDirectConversation()`、`dissolveConversation()`、`/im/v1/sync`、`/im/v1/conversations/:conversation_id`（`GET/PATCH/DELETE`）、`/im/v1/conversations/:conversation_id/read-history/reconcile` 与消息发送/提交后发布路径。
  - `apps/im-server/src/message-records.ts`、`apps/im-server/src/threads.ts`、`apps/im-server/src/chat-streaming.ts`、`apps/im-server/src/conversation-actions.ts`：主消息落库、`running -> completed/failed` 终态结算、话题投递（`recordThreadDelivery`）、外部影子终态调和（`externalTerminal`）与临时气泡丢弃（`discardMessageProjectionInTx`）。
  - `apps/im-server/src/gateway-user-events.ts`、`apps/im-server/src/notification-projector.ts`：用户实时流目标会话可读性过滤（当前漏判 `conversation_historical_readers`）与通知提示/未读角标投影（需屏蔽隐藏态会话的角标透出）。
  - `apps/im-server/src/work.ts`、`apps/im-server/src/personal-agent.ts`：Agent/PA 工具读取会话列表（`s.conversations()` / `sourceConversations()`）与 PA 观察触发器。
- **Web / Desktop 共享前端（`src/IM/frontend`）**：
  - `src/IM/frontend/src/features/chat/chat-api.ts`、`chat-types.ts`：聊天 HTTP 封装与类型。
  - `src/IM/frontend/src/features/chat/components/sidebar-context-menu.tsx`、`conversation-sidebar.tsx`、`direct-conversation-menu.tsx`、`message-pane-header.tsx`、`message-pane.tsx`：侧栏会话行右键菜单、私聊顶栏 `···` 菜单（实际在 `message-pane-header.tsx` 装配）与轻量反馈提示。
  - `src/IM/frontend/src/features/chat/desktop-history-session.ts`、`use-chat-sidebar.ts`：Desktop 离线已读历史目录与侧栏 `savedOnlyChats`（当前未消费 `conversation.hidden` 或 `is_hidden`，会立即把刚隐藏的已读会话弹回侧栏顶部）。
  - `src/IM/frontend/src/features/chat/use-membership-cache.ts`、`use-chat-stream.ts`、`use-chat-list.ts`、`use-chat-visit.ts`、`use-chat-drafts.tsx`、`chat-workspace-page.tsx`、`hooks/use-global-message-toast.ts`、`chat-list-cache.ts`、`components/composer-draft-store.ts`：实时事件处理、列表缓存、草稿清理、当前选中会话与右侧抽屉退出、重开隐藏会话时解锁输入框及列表重现刷新。
  - `src/IM/frontend/src/i18n/{zh,en}.json`、`src/IM/frontend/src/styles/global.css`：中英文文案与危险菜单项样式。
- **Desktop 原生宿主（`apps/desktop`）**：
  - `apps/desktop/src/notifications.rs`、`apps/desktop/src/notifications/unread.rs`：后台用户事件流驱动的系统未读角标（macOS Dock / Windows 任务栏）与系统通知中心横幅撤回（`DismissFilter::ConversationAll`）。
- **原生 iOS 客户端（`src/IM/ios`）**：
  - `src/IM/ios/NanoIM/Features/Chat/{ChatAPI,ChatModels,ChatListView,ChatInfoView,ChatStore,ChatEventProcessor,ChatConversationSync,ChatComposerDrafts,ChatTimelineReader,ChatThreadReading}.swift`、`Storage/ChatRepository.swift`：iOS 列表左滑/长按、私聊详情、实时事件消费、草稿清理、隐藏会话内存只读旁路与本地 SQLite 缓存外键防御。

### 既有约束

- **分层与依赖边界**（`AGENTS.md` / `SPEC.md`）：IM 与 Desktop / Web / iOS 仅通过 `@nano/product-contracts` 共享协议，不引入跨包私有依赖；Node/PA/DSH/cli-runtime 不受纯 IM 列表展示偏好影响。
- **不破坏成员与观察关系**：
  - `conversation_participants` 行删除会触发 `personal_membership_revoked` 触发器、改变 `project` 档位助手的同群判定、改写未命名群动态群名（`captureDynamicGroupTitles`）并改变 `message_receipts` 分母；
  - 只读观察会话（`Agent ↔ Agent`、`他人 ↔ 本人 PA`）与 `conversation_historical_readers` 在 `conversation_participants` 中并无当前查看者的行。
- **已读回执与未读红点严格解耦**（`docs/specs/im/conversations-messages.md`）：手动标为已读或移出列表仅清除读者本人未读，绝不推进 `message_receipts` 中未实际露面消息的已读状态。
- **Agent / PA 上下文与隐私排除零耦合**（`spec.md`、`docs/specs/im/personal-agent.md`）：主人将聊天移出 UI 列表不得影响 PA 的 `excluded_json`、旁观事件触发器（`personal_observation_event`）或 Agent/PA 工具查询历史（`work.ts` / `personal-agent.ts`）。
- **既有契约与测试夹具注意**：
  - `apps/im-server/tests/task-context-revocations.test.ts:110` 与 `apps/im-server/tests/im-search-batch-and-thumbnail-cache.test.ts:202` 均调用了历史 `DELETE /im/v1/conversations/:id` 测试直聊级联逻辑——前者是单主人 `u1 + agent:a1` 直聊，后者复用 `personalFixture()` 中的双真人直聊 `peer`（`u1 + u2`）测试缩略图清理；收紧双真人硬删护栏时须同步将后者测试夹具改为单主人独占非 PA 直聊，同时补充拒绝双真人、他人名下普通/全局 Agent 共享直聊与 `active`/`pending` PA 主私聊硬删的专门用例。
  - `apps/im-server/src/conversation-access.ts:32-44` 中 `directAgentOwners` 仅对 `agent-agent` 与 `user-PA` 返回 owner，对「用户 A ↔ 用户 B 名下普通/全局 Agent X」返回 `[]`；因此历史 `DELETE` 直聊护栏必须显式核对 `agent_profiles.owner_id !== caller.owner_id`。

### 可复用能力

- **IM 私有用户实时广播**（`ctx.gateway.broadcast([p.id], ...)`，如 `conversation.preference_updated`、`conversation.read`）：复用同路径在事务提交后广播仅面向当前用户多设备的 `conversation.hidden` 与面向实际被唤醒用户的 `conversation.unhidden`，避免误触发全员 `conversation.membership_changed`。
- **IM 话题未读清理与主时间线水位线推进**（`messaging.ts` `markConversationRead`、`threads.ts` `listUnread`/`adjustUnread`）：复用同类事务内未读清零与重算逻辑，同时严格跳过 `message_receipts` 更新。
- **Web 既有草稿清理与成员恢复工具**（`composer-draft-store.ts:624, 697`）：直接复用已有 `clearComposerConversationDraft(store, conversationId)`（同时清理主草稿与 `thread/<encodedCid>/...` 话题草稿且不写入 `revokedConversations`）与 `restoreComposerMembership(store, [id])`（重开可写隐藏会话时解锁输入），不再重复实现同类函数。
- **Desktop 离线已读历史忘记机制与通知撤回**（`desktop-history-session.ts` `invalidate({ action: "forget", conversation_id })`、`apps/desktop/src/notifications/dismiss.rs` `DismissFilter::ConversationAll`、`unread.rs` `UnreadCenter`）：直接复用 `forget` 清除隐藏会话的侧栏 `savedOnlyChats` 占位，直接复用 `DismissFilter::ConversationAll` 撤回 macOS/Windows 横幅，仅在 `UnreadCenter` 新增 `remove_conversation`。
- **iOS 既有草稿清理与列表/同步骨架**：直接复用 `ChatComposerDrafts.clearReadOnlyDrafts(for:)`（清理内存态主草稿、话题草稿与待发附件）与 `ChatRepository` 既有事务清理机制，无需引入不存在的 `thread_drafts` 表。

### 相关历史

- `feat-1216`（进行中）：支持永久删除个人助手（PA）与运行中 Agent，删除后原 PA/Agent 私聊取消置顶并保留为只读历史；本 unit 为这类只读历史会话提供统一的一键「移出列表」清理出口。
- `feat-1182` / `feat-1183` / `feat-1205`：建立了逐话题未读拆分、Desktop 离线缓存与系统通知撤回、`conversation.updated` / `conversation.preference_updated` 轻量同步机制，本设计完全沿用其一致事件与缓存模型。

## 架构总览

本设计在 IM 中心新增一张用户级列表隐藏状态表 `conversation_user_hidden`，以独立端点 `POST /im/v1/conversations/:conversation_id/hide` 承载全站统一的一键「移出列表」语义（无阻塞确认弹窗），并通过两类私有实时事件（`conversation.hidden` / `conversation.unhidden`）驱动 Web、Desktop（WebView + 离线已读历史目录 + Rust 通知守护）与原生 iOS 一致收敛；同时在既有 `DELETE /im/v1/conversations/:conversation_id` 上收紧单方硬删护栏。

```mermaid
flowchart LR
  subgraph Clients["多端客户端"]
    Web["Web / Desktop WebView<br/>侧栏右键 · 私聊菜单 · 一键移出<br/>DesktopHistorySession (forget)"]
    DesktopHost["Desktop Rust Host<br/>通知撤回 · Dock/任务栏角标"]
    IOS["iOS SwiftUI<br/>左滑/长按 · 私聊详情 · 一键移出<br/>SQLite 列表剔除 · 内存只读"]
  end

  subgraph IM["IM 中心 (apps/im-server)"]
    HideAPI["POST /conversations/:id/hide<br/>(幂等 204 · 拦 active/pending PA)"]
    DeleteGuard["DELETE /conversations/:id<br/>(群主解散 · 禁删共享/他人Agent/PA直聊)"]
    HideTable[("conversation_user_hidden<br/>(conversation_id, user_id, hidden_at)")]
    ListSync["GET /conversations · /sync<br/>(仅真人 joined 视图过滤)"]
    NotifyProj["notification-projector.ts<br/>(隐藏态压制未读角标与提醒)"]
    UnhideHook["可见消息 / 关注话题 / 重开私聊<br/>事务内解除隐藏 · 提交后广播"]
    AgentReads["work.ts / personal-agent.ts /<br/>messages/search / GET :id<br/>(不受隐藏过滤 · 保持只读回看)"]
  end

  Web --> HideAPI
  IOS --> HideAPI
  HideAPI --> HideTable
  HideAPI -. "conversation.hidden (本人多端含历史读者)" .-> Web
  HideAPI -. "conversation.hidden" .-> DesktopHost
  HideAPI -. "conversation.hidden" .-> IOS
  ListSync --> HideTable
  NotifyProj --> HideTable
  UnhideHook --> HideTable
  UnhideHook -. "conversation.unhidden (提交后 · 仅被唤醒用户)" .-> Web
  UnhideHook -. "conversation.unhidden" .-> DesktopHost
  UnhideHook -. "conversation.unhidden" .-> IOS
  DeleteGuard -. "只读历史/群解散沿用" .-> HideTable
```

- **Before**：客户端无列表/私聊移出入口；后端 `DELETE /im/v1/conversations/:id` 对所有直聊执行全员物理级联删除，无 PA 与共享直聊保护。
- **After**：所有受支持会话统一经 `/hide` 一键写入 `conversation_user_hidden`（无阻塞确认框），保留 `conversation_participants`、消息历史、任务、Work 与 PA 旁观不变；多端（含 Desktop 离线已读历史目录与 Rust 通知守护、iOS SQLite 列表）经 `conversation.hidden` / `conversation.unhidden` 实时收敛，旧 `DELETE` 接口严格拒绝销毁活跃/创建中 PA 与他人可见的共享直聊。

## 关键决策

### 决策 1：以独立表 `conversation_user_hidden` 存储个人列表隐藏态，不修改 `conversation_participants`

- **结论**：**新增独立表 `conversation_user_hidden(conversation_id TEXT NOT NULL, user_id TEXT NOT NULL, hidden_at TEXT NOT NULL, PRIMARY KEY(conversation_id, user_id))`（双外键 `ON DELETE CASCADE`），不删除也不改动 `conversation_participants` 的成员身份。**
- **理由**：
  1. 一套表结构同时覆盖**普通成员、群成员、AI 协作只读观察者（`directAgentOwners`）和 `conversation_historical_readers`**；
  2. 完全避开删除 `conversation_participants` 带来的 5 类副作用（`personal_membership_revoked` 误触发、`project` 助手私密群同群资格破坏、未命名群动态群名改写、`message_receipts` 分母漂移、PA 旁观链路中断）；
  3. 表结构为纯增量 `CREATE TABLE IF NOT EXISTS`，零存量数据迁移成本。
- **拒绝备选**：在 `conversation_participants` 上加 `hidden_at` 列（无法覆盖无成员行的观察者与历史读者）；或直接删除成员行（破坏群成员与权限语义）。
- **风险与缓解**：建 `(user_id, conversation_id)` 二级索引，列表 `NOT EXISTS` 过滤为 O(1) 索引探查。

### 决策 2：新增独立语义端点 `POST /im/v1/conversations/:conversation_id/hide`，同时彻底收紧历史 `DELETE` 直聊护栏

- **结论**：**全站一键「移出列表」统一调用新端点 `POST /im/v1/conversations/:conversation_id/hide`（幂等 `204`）；历史 `DELETE /im/v1/conversations/:conversation_id` 对群聊维持「仅群主解散」，对直聊严格拒绝任何 `active`/`pending` PA 主私聊及任何非调用者独占的共享直聊（含双真人、他人名下普通/全局 Agent、其他真人历史读者或观察者）。**
- **理由**：
  1. 群聊创建者同时需要「暂移出我的列表」与「解散群聊」，独立 `/hide` 端点语义零冲突；
  2. `/hide` 与历史 `DELETE` 一并保护 `personal_agent_bindings.status IN ('active', 'pending')`（返回 `403 personal_assistant_chat_protected`），避免创建中或运行中 PA 主私聊悬空；
  3. 历史 `DELETE` 直聊除核对其他真人成员、历史读者、`directAgentOwners` 外，显式核对 `agent_profiles.owner_id !== caller.owner_id`（返回 `403 direct_conversation_delete_forbidden`），补齐「同事 A ↔ 同事 B 名下普通/全局 Agent X」的保护盲区。
- **拒绝备选**：复用 `PATCH /conversations/:id`（`PATCH` 限制为成员写权，观察者与历史读者不可调，且隐藏带清未读/取消置顶/广播专属事件等命令语义）。

### 决策 3：精准唤醒（Unhide）仅在事务提交后广播，并严格处理运行中隐藏未读结算与隐藏态角标压制

- **结论**：**服务端以纯事务内函数 `unhideConversationReadersInTx` 执行解除隐藏并返回 `unhiddenUserIds`，统一在事务提交后与消息广播同节奏发送 `conversation.unhidden`；`hideConversation` 仅将 `last_read_message_id` 推进至最新非 `running` 消息，并在 `records.complete()` 结算终态时为刚被唤醒的读者补算未读；`notification-projector.ts` 对仍处于隐藏态的读者压制 `conversation_unread` 与提醒资格。**
- **理由**：
  1. 避免事务回滚误发 `conversation.unhidden`，确保与 `publishCommitted` / `publishMessages` 严格原子一致；
  2. 彻底解决“助手回复中移出 → 回复完成重现但未读归零”的漏洞（`last_read_message_id` 停在 `running` 消息之前，终态结算时主时间线按 `listUnread` 重算、话题将 `thread_deliveries.unread` 恢复为 `1` 并 `adjustUnread(+1)`）；
  3. 彻底解决隐藏会话在 `turn_start` 或 `message.receipts_changed` 时通过 `notification_hint.conversation_unread` 误点亮 macOS Dock / Windows 任务栏角标的问题；
  4. 同步在 `gateway-user-events.ts` 的 `targetConversation` 可读性判断中补齐 `conversation_historical_readers`，保证历史读者跨设备也能收到 `conversation.hidden`。
- **拒绝备选**：在事务内直接广播（回滚污染客户端）；或由客户端收到任意 `message.created`（含 `running`）盲目刷新列表（产生幽灵请求与误闪现）。

### 决策 4：Desktop 与 iOS 本地离线缓存遵循「隐藏即移出列表缓存，只读查看不回流侧栏」且不误锁重开输入框

- **结论**：
  1. **Desktop `DesktopHistorySession` / `savedOnlyChats`**：`reconcileReadHistory` 返回可选 `is_hidden?: boolean`；收到 `conversation.hidden`、发起 `/hide` 成功、或 `reconcile`/`save` 看到 `is_hidden: true` 时调用 `desktopHistory.invalidate({ action: "forget", conversation_id })`，确保已读隐藏会话绝不借 `savedOnlyChats` 弹回侧栏顶部或离线闪回。
  2. **Web `composer-draft-store.ts`**：隐藏仅调用既有 `clearComposerConversationDraft(store, id)`（不写入 `revokedConversations`）；重开可写隐藏会话（`GET /conversations/:id` 返回 `can_write !== false && !dissolved_at`）时调用 `restoreComposerMembership(store, [id])` 解锁可能因跨端离线同步写入的 `revokedConversations`，保证重新打开隐藏会话能直接打字发消息。
  3. **iOS `ChatRepository.swift` 与内存只读旁路**：保持 SQLite `conversations` 表为纯“列表可见会话”集合（无需新增 SQLite 列迁移）。隐藏会话直接删除本地 `conversations` 行（级联清理本地消息与 `drafts`，**不写** `revoked_conversations` 墓碑）并调用 `ChatComposerDrafts.clearReadOnlyDrafts(for: id)`；通过搜索/任务/Work 重新打开隐藏会话（`GET /conversations/:id` 返回 `is_hidden == true`）时仅存于内存 `inbox.inspectedConversation`、调用 `access.allow(id)` 并清理旧墓碑（如有），**不写回 SQLite `conversations` 表**。同时由于 `ChatRepository` 开启了 `foreignKeysEnabled = true`（`messages`、`conversation_boundaries`、`drafts`、`read_state`、`thread_window_cache` 均外键引用 `conversations(id)`），在 `ChatTimelineReader.applyPage`（复用既有纯内存 `history.merge` 分支）、`ChatComposerDrafts.flushDrafts` 与 `ChatThreadReading.saveThreadWindow` 为隐藏内存态会话跳过 SQLite 持久化，并在 `ChatRepository` 的全部外键子表写入点（`applyPage`、`setDraft`、`removePending(restoreDraft: true)`、`markReadBoundary`、`saveThreadWindow`）增加 `conversations` 存在性防御守卫（不存在时不写子表、不抛外键错误、不降级本地存储；`pending_sends` 无 `conversations` 外键，发消息自然入队并在服务端唤醒同步后落库）。
- **拒绝备选**：在 iOS SQLite `conversations` 表保留 `is_hidden = 1` 行并绕过 `applySnapshot` 差集（会导致离线期间真正被移出私密群的隐藏会话本地消息无法随 `applySnapshot` 自动撤销，且与 `confirmConversation` 状态机形成复杂耦合）。

### 决策 5：交互采用无弹窗一键「移出列表」，单 Milestone（M1）全栈原子交付并附 Web 交互原型

- **结论**：**全站动作统一命名为「移出列表 / Remove from list」，点击即刻执行移出（无二次确认弹窗、无分会话类型长段说明），仅给出轻量非阻塞反馈「已移出列表 / Removed from list」与失败提示；`Messaging.conversations(userId, scope, options)` 仅在 `scope === 'joined'` 且未传 `includeHidden: true` 时过滤 `conversation_user_hidden`（`work.ts`、`personal-agent.ts` 固定传 `includeHidden: true`）；本 unit 采用单 `M1` 交付，并提供 `prototype.html` 对齐关键交互体验。**
- **理由**：移出列表是无损可逆操作，省去确认弹窗大幅降低连续整理列表的摩擦，同时「移出列表」的命名天然与群详情底部的「退出群聊 / 解散群聊」区隔；iOS 仍保持 `.swipeActions(..., allowsFullSwipe: false)` 防止误滑即删，需显式点击红色按钮才触发。

## 接口与数据流

### 1. 数据模型增量

在 `apps/im-server/src/schema.sql` 新增：

```sql
CREATE TABLE IF NOT EXISTS conversation_user_hidden (
    conversation_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    hidden_at TEXT NOT NULL,
    PRIMARY KEY (conversation_id, user_id),
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS conversation_user_hidden_by_user
    ON conversation_user_hidden(user_id, conversation_id);
```

iOS 本地 SQLite `ChatRepository.swift` **无需表结构迁移**：
- 新增 `hideConversation(_ id: String, write context: ChatWriteContext)`：在事务内执行 `DELETE FROM conversations WHERE id=?`（级联清理缓存消息与 `drafts`，不写 `revoked_conversations`）与 `DELETE FROM drafts WHERE conversation_id=?`；
- 新增 `clearRevocationTombstone(_ id: String, write context: ChatWriteContext)`：供 `confirmConversation` 在服务端返回 `200` 且 `is_hidden == true` 时清理此前离线同步可能留下的 `revoked_conversations` 墓碑，不将隐藏会话写入 `conversations` 表；
- 为全部外键引用 `conversations(id)` 的写入点补齐 `conversations` 存在性防御守卫（避免内存只读隐藏会话或发言后 `conversation.unhidden` 同步前触发 `SQLITE_CONSTRAINT_FOREIGNKEY` 与存储降级）：
  - `applyPage`：若 `conversations` 中无该 `id` 行，跳过写入 `messages` / `conversation_boundaries` 并直接返回过滤后的内存 `ChatTimelinePage`；
  - `setDraft` 与 `markReadBoundary`：若 `conversations` 中无该 `id` 行，静默跳过写表不抛错；
  - `removePending(..., restoreDraft: true)`：`INSERT OR IGNORE INTO drafts` 追加 `AND EXISTS (SELECT 1 FROM conversations WHERE id=pending_sends.conversation_id)`；
  - `saveThreadWindow`：维持既有的 `conversations` 查询前置守卫（无行即直接返回）。

### 2. HTTP 与实时事件契约增量（`@nano/product-contracts`）

1. **路由注册（`im-http-routes.ts`）**：
   - `'/im/v1/conversations/:conversation_id/hide': route({ POST: 'json' })`。
2. **Chat HTTP 契约（`im-chat-http.ts`）**：
   - `conversation` schema 新增可选字段：`is_hidden: bool.optional()`（`GET /im/v1/conversations/:id` 在当前查看者已隐藏该会话时返回 `true`，其余返回 `false`）。
   - `reconciledHistory` schema 新增可选字段：`is_hidden: bool.optional()`（供 Desktop `DesktopHistorySession` 识别隐藏会话并执行 `forget`）。
   - `chatHttp.hideConversation`：
     - `POST /im/v1/conversations/:conversation_id/hide`，请求体 `empty`（`{}`），响应 `none`（`emptySuccess: true`，HTTP `204 No Content`，重复调用幂等）。
     - 错误响应：
       - `401`：未登录或非有效凭据；
       - `403` `{ code: "human_viewer_required" }`：Gateway/Agent 凭据调用；
       - `403` `{ code: "personal_assistant_chat_protected", message: "..." }`：目标命中 `personal_agent_bindings` 且 `status IN ('active', 'pending')`；
       - `404`：会话不存在或调用者无读取资格（含非历史读者访问已解散群）。
3. **历史 `DELETE /im/v1/conversations/:conversation_id` 护栏语义**：
   - 群聊：维持原行为（仅群主可软解散，非群主 `403`）。
   - 直聊：
     - 若命中 `personal_agent_bindings` 且 `status IN ('active', 'pending')` → `403 { code: "personal_assistant_chat_protected", message: "..." }`；
     - 若满足以下任一条件 → `403 { code: "direct_conversation_delete_forbidden", message: "..." }`：
       1. 存在除调用者外的其他真人成员（`conversation_participants` 中非 `agent:` 且 `user_id != caller.id`）；
       2. 存在非调用者名下的 Agent 成员（`agent_profiles.owner_id != caller.owner_id`）；
       3. 存在除调用者外的其他历史读者（`conversation_historical_readers.user_id != caller.id`）；
       4. 存在除调用者外的其他直聊观察者（`directAgentOwners(db, c)` 中存在 `uid != caller.id`）；
     - 其余单主人独占非 PA 直聊维持既有级联删除行为。
4. **用户实时流事件（`im-user-events.ts` `stateEvents`）**：
   - `'conversation.hidden': conversation`（`{ conversation_id: string }`）— 仅广播给操作者本人 `[p.id]`（含 `conversation_historical_readers` 放行）。
   - `'conversation.unhidden': conversation`（`{ conversation_id: string }`）— 仅在事务提交后广播给本次实际从隐藏态被唤醒的用户集合 `unhiddenUserIds`。
5. **iOS 契约同步**：运行 `pnpm exec tsx scripts/generate-client-contracts.ts`，同步更新 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。

### 3. 核心数据流时序

```mermaid
sequenceDiagram
  actor UserA as 用户 A (桌面端)
  participant WebA as 桌面端 WebView
  participant DeskA as Desktop Rust 守护
  participant IOSA as 用户 A (iOS)
  participant IM as IM Server
  actor UserB as 用户 B / 助手

  Note over UserA,IM: 1) 一键移出列表与多端实时收敛（无确认弹窗）
  UserA->>WebA: 右键/菜单点击「移出列表」
  WebA->>IM: POST /im/v1/conversations/:id/hide {}
  IM->>IM: 校验真人身份 & 读权 & 非 active/pending PA<br/>事务：写入 conversation_user_hidden；<br/>若为成员则 is_pinned=0、清未读、仅推进<br/>last_read_message_id 至最新非 running 消息<br/>(不动 message_receipts 与成员行)
  IM-->>WebA: 204 No Content
  IM-->>WebA: WS conversation.hidden (提交后 · 含历史读者放行)
  IM-->>DeskA: WS conversation.hidden
  IM-->>IOSA: WS conversation.hidden
  WebA->>WebA: 移出侧栏、desktopHistory.forget、<br/>clearComposerConversationDraft、轻提示「已移出列表」；<br/>正打开时关右侧抽屉并退回 /chat
  DeskA->>DeskA: remove_conversation 更新角标 +<br/>DismissFilter::ConversationAll 撤回横幅
  IOSA->>IOSA: 移出 inbox.conversations、clearReadOnlyDrafts、<br/>SQLite DELETE conversations(无墓碑)；选中时退回

  Note over UserA,UserB: 2) 只读回看 vs 新可见消息自然重现
  UserA->>WebA: 通过搜索/任务/Work 点开该会话(只读)
  WebA->>IM: GET /im/v1/conversations/:id
  IM-->>WebA: 200 Conversation (is_hidden: true)
  WebA->>WebA: 渲染历史与附件，不插回侧栏、不写 savedOnlyChats；<br/>can_write 时 restoreComposerMembership 解锁输入

  UserB->>IM: 发送新可见消息 (或 running 助手完成回复)
  IM->>IM: 事务内 unhideConversationReadersInTx +<br/>(running 终态补算未读) -> 提交事务
  IM-->>WebA: WS message.created/completed + conversation.unhidden
  IM-->>DeskA: WS conversation.unhidden -> 同步会话缓存
  IM-->>IOSA: WS conversation.unhidden -> scheduleRefresh()
  WebA->>IM: GET /im/v1/conversations (重现到侧栏)
```

### 4. 后端唤醒、未读补算与事务后广播规格

| 写入路径 | 触发条件 | 唤醒目标用户集合与未读处理 | 广播时机 | 不唤醒场景 |
|---|---|---|---|---|
| `MessageRecords.insert()`（主时间线） | `status !== 'running'` 且 `type !== 'system'` 且 `!provider_facts?.context_only` | 删除 `conversation_participants` + `directAgentOwners(db, conv)` 的隐藏记录 | `publish !== false` 立即广播；`publish === false` 随 `publishMessages` / `publishCommitted` 提交后广播 | `turn_start` (`status='running'`)、外部 `context_only`、`system` 维护通知 |
| `MessageRecords.insert()`（站内私聊话题） | `status !== 'running'` 且 `type !== 'system'` 且 `!external_source` | 删除 `conversation_participants` + `directAgentOwners(db, conv)` 的隐藏记录 | 同上（事务提交后） | `running` 占位、`thread_unfollowed` 等系统行 |
| `MessageRecords.insert()`（站内群话题） | `status !== 'running'` 且 `type !== 'system'` 且 `!external_source`（在 `recordThreadDelivery` 之后） | `[sender_user_id, ...本次写入 thread_deliveries 的 user_id]`（即 `following=1` 关注者 + 发送者） | 同上（事务提交后） | 未关注该群话题的成员、`running` 占位 |
| `ChatStreaming` `message_completed`（`records.complete`） | `running` 气泡结算为 `completed` 或 `failed` | 按主时间线 / 话题受众解除隐藏；对 `unhiddenUserIds` 中非发送者成员：**主时间线按 `listUnread` 重算 `unread_count`（`last_read_message_id` 在隐藏时已停在 `running` 之前）**，**话题将 `thread_deliveries.unread` 复置为 `1` 并 `adjustUnread(+1)`** | 事务提交后紧随 `publishCommitted(frame)` 广播 `conversation.unhidden` | `message_discarded`（`NO_REPLY` / 空占位丢弃）绝不进入此路径 |
| `conversation-actions.ts` `externalTerminal` | 外部影子会话 `message.reconciled`（`completed` / `failed`） | 解除全部 `conversation_participants` 的隐藏记录（若此前 `running` 期间被隐藏同样按上述补算未读） | 事务提交后广播 `conversation.unhidden` | 无 |
| `Messaging.createConversation()` | 命中 `direct_key` 复用已有直聊 | 仅解除本次发起者 `[p.id]` 的隐藏记录 | 写库后立即广播 `conversation.unhidden` 至 `[p.id]` | 不唤醒尚未收到新消息的对端 |
| `notification-projector.ts` | 生成 `notification_hint` | 批量预取 `conversation_user_hidden`；对仍隐藏的 `(cid, uid)` 强制 `eligible: false` 且不返回非零 `conversation_unread`（返回 `undefined`） | — | 阻止 `turn_start` 与 `message.receipts_changed` 误点亮 Desktop 角标 |

### 5. 多端交互、门控矩阵与本地状态规格

#### 5.1 Web / Desktop WebView（`src/IM/frontend`）

- **侧栏快捷菜单（`SidebarRowContextMenu` + `conversation-sidebar.tsx`）**：
  - 触发方式：桌面 Web / Desktop 沿用行右键（`onContextMenu`）；触屏 / 移动 Web（`390×844` 等）支持单指长按会话行约 500ms（期间无滑动、与消息长按菜单一致的手势规则）打开同一 `SidebarRowContextMenu`，**不在列表行内额外堆叠常驻 `⋯` 按钮**以保持列表紧凑整洁（私聊同时保留顶栏 `···` 入口，原生 iOS 则走原生 trailing 左滑与长按菜单）。
  - 展示条件：非活跃 PA 主私聊（`conversation.id !== personalConversationId`）、未处于蒸馏多选模式、且 `!conversation.is_hidden`；**允许 `is_observer` 与只读历史会话**展示「移出列表」（观察会话继续屏蔽置顶/静音/标已读）。
  - 交互：**点击直接发起 `hideConversation(id)`，不弹出确认弹窗**；提交期间对同一 `conversationId` 去重防连点；成功时由非阻塞轻量 Toast 提示「已移出列表」，失败时保留会话并弹出错误 Toast「移出失败，请稍后重试」。
  - 离线态：当 `!isOnlineAuth` 时「移出列表」保持可见但 `disabled` 并附简短「离线」副标签，不伪造本地已移除。
  - 视觉位置：菜单底部独立分隔线之后，红色危险项（`chat-sidebar-context-menu-item--danger`）。
- **私聊顶部菜单（`message-pane-header.tsx` + `DirectConversationMenu` + `chat-workspace-page.tsx`）**：
  - 修改 `message-pane-header.tsx` 渲染门控：对 `conversation.type === "direct"`，只要以下任一动作可用（含禁用态移除入口）即渲染 `<DirectConversationMenu>`：
    - `onRename`：成员、可写（`can_write !== false && !dissolved_at`）且在线；
    - `onPreferenceChange`：仅当 `!conversation.is_observer && conversation.is_member !== false && isOnlineAuth` 时传入（修复观察会话误传 `PATCH` 404），且新增 `allowPin={!conversation.is_hidden}`——打开已隐藏会话时隐藏「置顶」开关，避免置顶不在列表中的会话；
    - `onOpenConfig`：沿用既有条件；
    - `onHide` / `hideDisabled`：当 `conversation.id !== personalConversationId && !conversation.is_hidden` 时展示（含 `is_observer` 只读观察私聊与只读历史私聊；`!isOnlineAuth` 时 `hideDisabled = true` 并附「离线」副标签）；点击直接执行移出、无确认弹窗。
  - 群聊详情（`GroupSettings`）维持既有「退出群聊 / 解散群聊」，不混入「移出列表」。
- **收敛与状态解锁**：
  - 收到 `conversation.hidden` 或 `/hide` 成功时：
    1. 从 `["chat", "conversations"]` 移除 `id`，并调 `removeConversationFromCache(userId, id)`、`clearLocalUnreadFeedback(id)`；
    2. 调用既有 `clearComposerConversationDraft(composerStoreFor(userId), id)` 清理主草稿与话题草稿（**不调** `forgetComposerConversation`）；
    3. 调用 `desktopHistory?.invalidate({ action: "forget", conversation_id: id })` 清除 Desktop 侧栏 `savedOnlyChats` 占位；
    4. 更新 `["chat", "conversation-detail", id, userId]` 缓存为 `is_hidden: true, is_pinned: false, unread_count: 0, main_unread_count: 0, unread_thread_count: 0`；
    5. 若当前停留在 `/chat/:id`，关闭打开中的右侧面板/抽屉（`GroupSettings`、`ConversationTasks`、话题栏）并 `navigate("/chat", { replace: true })`。
  - **防止输入框误锁**：在 `use-chat-stream.ts` / `use-chat-visit.ts` 当 `GET /im/v1/conversations/:id` 返回有效详情且 `can_write !== false && !dissolved_at` 时，调用 `restoreComposerMembership(composerStoreFor(userId), [id])`，确保重新打开隐藏会话仍可正常打字发消息。
  - **实时重现**：在 `use-membership-cache.ts` 与 `use-global-message-toast.ts` 监听 `conversation.unhidden`，立即调用 `scheduleChatList(queryClient, true)`；`message.created` 仅在 `delivery_status !== "running"`（且群话题命中 `thread_notify_user_ids`）时才作未知会话刷新兜底，避免隐藏会话 `turn_start` 产生无意义轮询。

#### 5.2 Desktop Rust 通知与角标守护（`apps/desktop`）

- `UnreadCenter::remove_conversation(&self, cid: &str, ui: &dyn DesktopUiBridge)`：从 `self.conversations` 移除 `cid`、重算未静音非观察未读总数并调用 `ui.update_unread_badge(total)`。
- `notifications.rs` 事件分支：
  - `"conversation.hidden"`：在 `with_notification_session` 内调用 `center.remove_conversation(cid, ui.as_ref())`，随后调用 `dismiss_notifications(host_state, active, DismissFilter::ConversationAll { scope: scope.clone(), conversation_id: cid.to_string() })` 撤回 macOS / Windows 对应会话残留横幅；
  - `"conversation.unhidden"`：调用 `sync_conversations_and_cursor_with_receipts(...)` 同步会话缓存与角标。

#### 5.3 原生 iOS 客户端（`src/IM/ios`）

- **列表入口（`ChatListView.swift`）**：
  - 将 `ChatRowActions` 改为按动作细粒度控制：`allowPin`、`allowMute`、`allowMarkRead`、`allowRemove`（非活跃 PA 主私聊且 `!is_hidden` 且当前在线）；在全部调用点（固定 PA 行 `allowRemove: false`、普通与「AI 协作」列表行 `allowRemove: chat.id != personalConversationID`、搜索结果行 `allowRemove: chat.id != personalConversationID && chat.is_hidden != true`）显式传入。
  - 观察会话行仍保持不展示置顶/静音/标已读，仅开放「移出列表」。
  - `.contextMenu` 底部放 `Divider()` + `Button(role: .destructive)`「移出列表 / Remove from list」— **点击直接执行移出，不弹确认框**。
  - `.swipeActions(edge: .trailing, allowsFullSwipe: false)` 中**首位声明**红色 `removeButton`（标签「移出 / Remove」，在 SwiftUI trailing swipe 中排最右侧，关闭全滑防误滑，点击按钮直接执行移出、不弹确认框），其后依次为 `muteButton` 与（有未读时）`markReadButton`。
- **私聊详情入口（`ChatInfoView.swift`）**：
  - 传入 `personalConversationID: String?`（与 `ChatListView` 同源同步值）；活跃 PA 防闪烁门控：当 `personalConversationID == chat.id`，或 `personalConversationID == nil` 且 `chat` 含未删除 `role == "personal"` 参与者且 `!chat.is_observer`（绑定尚在加载）时，隐藏移除入口，避免闪烁误显。
  - 其余非群聊且 `chat.is_hidden != true` 的私聊底部展示独立红色按钮「移出列表 / Remove from list」（离线时禁用；点击直接移出并返回列表，不弹确认框；失败时在页内显示错误提示并保留会话）。打开已隐藏会话详情时隐藏置顶开关。群聊详情维持既有「退出群聊 / 解散群聊」。
- **同步、内存只读旁路与缓存（`ChatAPI.swift`、`ChatStore.swift`、`ChatEventProcessor.swift`、`ChatConversationSync.swift`、`ChatTimelineReader.swift`、`ChatComposerDrafts.swift`、`ChatThreadReading.swift`、`ChatRepository.swift`）**：
  - `ChatAPI.hideConversation(id)` 调 `POST /im/v1/conversations/:id/hide`；
  - `/hide` 成功或收到 `conversation.hidden`：移出 `inbox.conversations`、调 `composer.clearReadOnlyDrafts(for: id)`、调 `repository.hideConversation(id, write: context)`（从 SQLite `conversations` 与 `drafts` 删除且不写墓碑）、若 `selectedID == id` 则置 `selectedID = nil` 退回列表；
  - 收到 `conversation.unhidden`：置 `journal.needsList = true; scheduleRefresh()`；
  - `confirmConversation(id)` 读到 `loaded.is_hidden == true` 时：仅写入内存 `inbox.inspectedConversation`、调用 `access.allow(id)` 并清理旧墓碑（`clearRevocationTombstone`），**不调用** `persistConversation` 落库；
  - 定义隐藏内存态判定 `isHiddenMemoryOnly(id)`（不在 `inbox.conversations` 且 `inbox.inspectedConversation?.id == id && inbox.inspectedConversation?.is_hidden == true`）：
    - `ChatTimelineReader.applyPage` 命中时直接走既有纯内存 `history.merge` 分支（跳过 `repository.applyPage`）；
    - `ChatComposerDrafts.flushDrafts` 命中时保留内存草稿、清除 `dirtyDraftIDs` 并跳过 `repository.setDraft`（绝不触发 `reportStorageFailure` 降级）；
    - `ChatThreadReading.saveThreadWindow` 命中时跳过 `repository.saveThreadWindow` 仅写入内存 LRU；
    - 叠加 §1 中 `ChatRepository` 五处外键写入守卫，确保重开隐藏会话加载历史、点开话题、输入草稿及发送消息（`conversation.unhidden` 同步前竞态窗口）均零外键报错。

#### 5.4 跨端精简文案表

| 位置 | 中文 | English |
|---|---|---|
| 菜单项 / 详情按钮 | 移出列表 | Remove from list |
| iOS 左滑短标签 | 移出 | Remove |
| 离线禁用副标签 | 离线 | Offline |
| 移出成功轻提示（Web/Desktop） | 已移出列表 | Removed from list |
| 移出失败轻提示 | 移出失败，请稍后重试 | Failed to remove. Try again. |

## 前端原型

- **要通过原型判断的设计决定**：
  1. 无确认弹窗的一键「移出列表」交互节奏（侧栏右键菜单与私聊顶栏 `···` 菜单点击即刻收起、自动退回空态 + 轻量底部 Toast）是否干脆自然；
  2. 群聊在侧栏右键的「移出列表」与群设置抽屉底部的「退出群聊 / 解散群聊」命名与位置区隔是否一目了然；
  3. 权限边界是否干净：活跃 PA 固定行不展示「移出列表」、「AI 协作」只读观察行仅展示「移出列表」、通过搜索只读回看隐藏会话时不插回侧栏且顶栏隐藏置顶与重复移除、离线态置灰标注与失败保留原会话。
- **原型入口**：[prototype.html](prototype.html)（自包含单文件 HTML，浏览器直接打开即可交互体验；iOS 原生手势按规范跳过 HTML 原型，直接由 SwiftUI 实施并在模拟器验收）。
- **用户目标与体验方案**：沿用 Crewden 既有三栏布局与右键/顶栏下拉菜单，不新增独立页面或弹窗层级；通过清晰的动作命名「移出列表」表达无损可逆语义，将操作步骤压至单次点击。
- **用户需要判断的问题**：一键移出（无弹窗）+ 底部轻量 Toast 的节奏、入口位置与权限边界是否符合日常清理聊天列表的直觉。
- **呈现方式与覆盖范围**：现有聊天工作台背景 + 完整可交互的侧栏右键菜单、私聊顶栏 `···` 菜单、群设置抽屉对照、5 个场景快捷入口与离线/失败/新消息重现/搜索回看/手机视口/中英文切换模拟控制。
- **交互边界**：左侧导航栏图标、新建按钮、群详情内的退群/解散按钮与消息发送均为静态背景或本地模拟，仅用于提供真实操作上下文；顶部深色栏与橙色控件为评审演示层。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| Web/Desktop 聊天侧栏行右键菜单 | `src/IM/frontend/src/features/chat/components/sidebar-context-menu.tsx`（含置顶/静音/标为已读/提炼技能） | 沿用高频右键操作习惯与轻浮层样式；改善无列表清理入口的缺口，并避免重型确认弹窗打断连续清理 | 在菜单底部以细分隔线追加红色一键「移出列表」项；观察会话放行此单项；活跃 PA 固定行不展示；离线置灰并标「离线」 |
| Web/Desktop 私聊顶栏 `···` 菜单 | `src/IM/frontend/src/features/chat/components/message-pane-header.tsx` 与 `direct-conversation-menu.tsx`（含重命名/置顶/静音/助手设置） | 沿用私聊内治理入口位置；改善只读历史与观察私聊打不开菜单清理的问题 | 放宽 `message-pane-header.tsx` 渲染条件覆盖观察与只读私聊，菜单底部追加分隔线 + 一键「移出列表」；已隐藏会话隐藏置顶与移除项 |
| Web/Desktop 群聊设置抽屉 | `src/IM/frontend/src/features/chat/components/group-settings.tsx`（底部「退出群聊 / 解散群聊」） | 保留群聊破坏性成员操作的既有位置与二次确认保护，不与无损列表整理混为一谈 | 群聊设置保持不变；侧栏右键提供一键「移出列表」，当前打开群聊被移出时同步关闭抽屉并退出至空态 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| 侧栏右键菜单底部「移出列表」一键触发（无弹窗 + 轻 Toast + 未读同步扣减） | `must-match` | `SidebarRowContextMenu` | `1440×900` 正常态、私聊/群聊/只读历史私聊 | M1 `[reviewer]` #1, #2；`[worker]` #4 |
| 群聊侧栏右键「移出列表」与群详情底部「退出群聊 / 解散群聊」分离 | `must-match` | `SidebarRowContextMenu` + `GroupSettings` | `1440×900` 群聊（含抽屉打开态移出自动关闭） | M1 `[reviewer]` #1, #2 |
| 「AI 协作」只读观察行右键仅显示「移出列表」，活跃 PA 固定行不显示「移出列表」 | `must-match` | `SidebarRowContextMenu` + `PersonalAgentEntry` | `1440×900` AI 协作分类与全部列表 | M1 `[reviewer]` #1 |
| 私聊顶栏 `···` 菜单（含只读/观察私聊）与只读回看隐藏会话不插回列表、不显置顶/重复移除 | `must-match` | `message-pane-header.tsx` + `DirectConversationMenu` | `1440×900` 与 `390×844` 正常/已隐藏/离线态 | M1 `[reviewer]` #1, #3；`[worker]` #4 |
| 离线态「移出列表」置灰带离线标记、失败保留会话并轻 Toast 提示 | `must-match` | `SidebarRowContextMenu` + `DirectConversationMenu` | `1440×900` 离线态与提交失败态 | M1 `[reviewer]` #1, #4 |
| 移动端/窄屏单栏列表与返回导航 | `may-adapt` | Web 移动端（单指长按约 500ms 打开同一 `SidebarRowContextMenu`，不新增行内 `⋯` 按钮；私聊另可从顶栏 `···` 移出）与 iOS `ChatListView`（原生 trailing 左滑防全滑误触 + 长按） | `390×844` 与 iOS 模拟器 | M1 `[reviewer]` #1（Web 窄屏 & iOS 编组 3） |

### 原型走查

- **实际渲染与走查范围**：使用 Playwright Chromium 在 `1440×900` 桌面视口与 `390×844` 手机视口实际渲染并交互操作了全部 5 个场景（私聊一键移出、群聊移出与群设置抽屉对照、AI 协作只读观察、活跃 PA 保护、搜索只读回看隐藏会话），同时验证了「标出本次新增」开关开/关均无布局偏移。
- **代表性截图定位**：保存在 `~/.cache/nano-evidence/prototypes/feat-1217-chat-deletion/`（`01-dm-context-menu.png`、`02-after-one-click-remove.png`、`03-group-vs-drawer-clean.png`、`04-network-observer-menu.png`、`05-reopen-hidden-chat.png`、`06-mobile-viewport.png`）。
- **体验判断与修正**：
  - 首轮走查修正了原型高度（收紧为 `580px` 完整落入首屏）、Toast 垂直位置（`bottom: 72px` 不遮挡输入框）、场景切换误关菜单以及多余顶栏胶囊；
  - 复查后进一步移除原型中不应存在的行内 `⋯` 按钮（改为与真实 `conversation-sidebar.tsx` 一致的右键 + 触屏长按触发）、修复 `closeMenus()` 不重建 `#chat-pane`（实测场景 5 点击输入框获焦并发送消息成功使林婉清回到侧栏）、切场景/重置同步清理旧 Toast，并在离线态一并禁用置顶/静音/标为已读后全量重新截取 6 张截图并逐张视觉核验通过。
- **未验证项**：无（Web 原型视觉与交互均已实渲核验；iOS 原生手势在 M1 模拟器实测验证）。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 新增侧栏右键与私聊顶部（`message-pane-header.tsx` / `DirectConversationMenu`）一键「移出列表」入口（无确认弹窗）、轻量 Toast 反馈、`conversation.hidden` / `conversation.unhidden` 实时收敛、复用 `clearComposerConversationDraft` 与 `restoreComposerMembership` 解锁重开输入及 IndexedDB 缓存清理；由前端 Vitest 回归套件、原型对齐对照与 Playwright 真实浏览器端到端旅程验证。 |
| `Desktop (macOS)` | `native-sync` | 复用 Web 前端一键移出交互并补齐 `DesktopHistorySession` / `savedOnlyChats` 对 `conversation.hidden` 与 `is_hidden` 的 `forget` 收敛，在 `apps/desktop/src/notifications.rs` 与 `unread.rs` 接管 `conversation.hidden` / `conversation.unhidden` 实现 macOS Dock 角标清零与通知中心横幅撤回；由 Rust 单测/集成测与 macOS 隔离桌面真机验收（覆盖《桌面原生验收表》「右键」「通知」）验证。 |
| `Desktop (Windows)` | `native-sync` | 复用同一 Web 前端（含 `DesktopHistorySession`）与 `apps/desktop/src/notifications.rs` / `unread.rs` 的任务栏未读角标同步及 Windows 通知分组撤回逻辑（`DismissFilter::ConversationAll` 已有 Windows 路径）；编译与 Rust 测试由 CI Windows job 验证，如本机无 Windows 交互会话则在《桌面原生验收表》诚实登记缺口。 |
| `iOS` | `native-sync` | 同步生成 `GeneratedContracts.swift` / `NativeHTTPValidation.js`，并在 SwiftUI `ChatListView`（trailing 左滑防全滑误触 + 长按一键移出）、`ChatInfoView`（含活跃 PA 防闪烁门控）、`ChatAPI`、`ChatStore`、`ChatEventProcessor`、`ChatConversationSync`、`ChatTimelineReader`、`ChatComposerDrafts`、`ChatThreadReading` 与 `ChatRepository`（隐藏剔除、只读内存旁路与全外键子表防御守卫）落地完整交互与同步；由 iOS 构建、单元测试（`ChatRepositoryTests` / `ChatStateTests` / `ChatConversationPreferenceTests`）及隔离 iOS 模拟器原生手势与导航实测验证。 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 「移出列表」为纯 IM 个人列表可见性偏好，明确不中断运行中 Agent、不清空单线程/Global 记忆、不改动外部渠道绑定与 PA 旁观策略；Node / Gateway / DSH / cli-runtime 及随包内置 Skills 无任何代码或协议变更。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：代码契约、后端安全边界与多端静态一致性审查 | 1) `conversation_user_hidden` 查询、未读清零（不改 `message_receipts`）、运行中隐藏终态补算未读、唤醒触发点（排除 `running`/`NO_REPLY`/未关注群话题）、`notification-projector.ts` 隐藏态角标压制、`gateway-user-events.ts` 历史读者广播、`work.ts`/`personal-agent.ts` `includeHidden` 隔离及历史 `DELETE` 全量共享直聊与 `active`/`pending` PA 防护是否严密无漏？<br>2) `product-contracts`、iOS 生成契约、Web `DesktopHistorySession` / `composer-draft-store` / `message-pane-header.tsx`、Desktop Rust `notifications.rs`/`unread.rs` 与 iOS `ChatRepository` / `ChatInfoView` / `ChatListView` 是否正确闭合？<br>3) delta-spec 归并、`docs/specs/im/spec.md` 计数更新、五端矩阵与测试覆盖是否齐备？ | `change-code-review`（Stage 4） | 审阅完整 `git diff` 与后端/契约/Rust/前端/iOS 测试结果（`apps/im-server`、`packages/product-contracts`、`apps/desktop` `cargo test`、`src/IM/frontend` Vitest、iOS build + XCTest），核对 `scripts/docs_check.py`、`scripts/check_platform_parity.py`、`scripts/check_desktop_acceptance.py`。 |
| 编组 2：Web 与 macOS Desktop 真实端到端旅程与体验验收 | 1) 在真实双账号 + Agent 隔离环境中，私聊、只读历史私聊、群聊、AI 协作观察会话的一键「移出列表」体验（无弹窗、轻 Toast、活跃 PA 保护、离线禁用与失败保留）是否兑现原型 `must-match` 契约且流畅自然？<br>2) 移出后不删对方记录、不伪造已读回执、Desktop `savedOnlyChats` 不回弹、多标签/多端实时收敛、只读回看不插回列表且重开后可直接打字发送、可见新消息/已关注群话题/联系人重开自然重现、未关注话题与静默轮次不误唤醒且不误亮角标？<br>3) macOS Desktop 真机右键菜单、Dock 未读角标同步与系统通知撤回是否生效？ | `product-journey-review` + `frontend-experience-review`（Stage 4 共享同一隔离现场合并执行） | 在隔离 `--profile daily` 现场运行真实 Web 双账号浏览器会话 + 隔离 macOS `crewden-desktop` 窗口，按《桌面原生验收表》（右键、通知）实际操作并留存 Web 录屏、原型对照截图与 Desktop 关键帧截图；Windows 原生交互如无宿主机在验收表诚实记录缺口。 |
| 编组 3：iOS 模拟器原生手势、导航与离线缓存实测 | 在真实 iOS 模拟器中，列表 trailing 左滑（最右且防全滑误触）与长按一键「移出列表」、私聊详情移除（及活跃 PA 无闪烁/无入口）、移出当前会话自动退回列表、搜索只读回看且不插回列表、重启冷启动不闪回以及新消息重现是否正常成立？ | `product-journey-review` + `frontend-experience-review`（Stage 4 复用同一隔离 IM 现场） | 使用独立 `NANO_IOS_SIMULATOR_ID` 与 `NANO_IOS_BUILD_ROOT` 构建并运行 iOS App 连接同一隔离 IM，实测左滑/长按/详情一键移出、自动退回与冷启动防闪回并留存模拟器关键截图（或同步录屏）；同时复核 XCTest 套件结果。 |

**关键旅程录屏**: 需要录制 1 段约 30–45 秒的 Web 关键旅程录屏（1440×900 桌面视口，覆盖：侧栏右键一键移出普通私聊与群聊的无弹窗流畅收起与轻提示 → 通过搜索只读回看历史且不插回侧栏、输入框可正常编辑发送 → 对方发来新消息自动重现且原历史完整 → 验证活跃 PA 入口无移出项），原件与 `README.md` 保存至 `~/.cache/nano-evidence/journeys/feat-1217-chat-deletion/`。不需前后对照（此前无该入口）。

## 契约层增量 (delta-spec)

- **IM 会话与消息契约**（`docs/specs/im/conversations-messages.md`，同步更新 `docs/specs/im/spec.md` `Conversations and Messages` 计数 `57 -> 58`、`Covers` 与 `> 对齐: feat-1217`）：
  - **ADDED** `### Requirement: 真人用户可将非活跃 PA 主私聊的会话从个人列表移除并按可见动态自动重现`：
    - 真人用户通过 `POST /im/v1/conversations/:conversation_id/hide` 将本人有读权的私聊（含只读历史/分支/外部影子）、群聊及「AI 协作」只读观察会话移出本人列表（幂等 `204`），不改变成员关系、历史消息、附件、任务、Work 溯源、Agent 记忆或 PA 旁观/排除策略；
    - 移出同时取消本人置顶并清零本人主未读与话题未读（`last_read_message_id` 仅推进至最新非 `running` 消息），不推进 `message_receipts` 已读回执，并向本人多设备（含历史读者）广播 `conversation.hidden`；
    - 拒绝移除活跃或创建中 PA 固定主私聊（`403 personal_assistant_chat_protected`）与非真人调用（`403`）；
    - `GET /im/v1/conversations`（真人 `joined`）与 `/im/v1/sync` 排除已隐藏会话；`GET /im/v1/conversations/:id`（返回 `is_hidden: true`）、`POST /im/v1/conversations/:id/read-history/reconcile`（返回 `is_hidden: true`）、消息搜索、消息预览、任务与 Agent/PA 查询继续保持原访问资格且只读打开不解除隐藏；
    - 仅在新的可见普通消息到达、运行中回复结算为终态（并补算刚被唤醒读者的未读）、外部影子终态调和、群内已关注话题新回复、从联系人重开同一私聊或在隐藏会话中发送新消息时在事务内解除隐藏并在提交后广播 `conversation.unhidden`；`running` 空占位、`message_discarded`（`NO_REPLY`）与未关注群话题回复不误唤醒，且隐藏态期间压制通知提醒与未读角标透出；
    - 历史 `DELETE /im/v1/conversations/:conversation_id` 拒绝单方销毁 `active`/`pending` PA 固定主私聊（`403 personal_assistant_chat_protected`）及存在其他真人成员、非调用者名下 Agent、其他历史读者或观察者的共享直聊（`403 direct_conversation_delete_forbidden`）。
  - **MODIFIED** `### Requirement: 外部成员与私有助手的历史一对一私聊保持只读且可逆恢复`：明确只读私聊移出个人列表走 `POST /im/v1/conversations/:id/hide`，不破坏对端历史。
- **Web Chat UX 契约**（`docs/specs/im/web-chat-ux.md`，同步 `docs/specs/im/spec.md` `Web Chat UX` 计数 `71 -> 72`）：
  - **ADDED** `### Requirement: Web 聊天列表与私聊菜单支持一键移出列表并保持多端与缓存收敛`：侧栏快捷菜单（桌面右键、触屏单指长按约 500ms，不新增行内常驻按钮）与私聊顶部菜单对非活跃 PA 且未隐藏会话（含只读观察与只读历史私聊）提供一键「移出列表」（不弹确认弹窗，提供非阻塞轻提示，离线禁用）；触发或收到 `conversation.hidden` 后收起列表项、关闭该会话打开中的右侧抽屉并在当前打开时退出至 `/chat`、清空主草稿与话题草稿及本地列表缓存；只读回看不插回列表且已隐藏会话不展示置顶与重复移出入口，重开可写隐藏会话允许正常输入发送；收到 `conversation.unhidden` 自动重现。
- **Desktop 客户端契约**（`docs/specs/im/desktop-client.md`，同步 `docs/specs/im/spec.md` `Desktop Client` 计数保持 `31`）：
  - **MODIFIED** `### Requirement: Desktop 主窗口保持既有 IM 业务权限、原生通知直达与按服务及账号隔离`：增补收到 `conversation.hidden` 时从桌面未读汇总移除该会话、刷新 macOS Dock / Windows 任务栏角标并撤回对应会话的全部残留系统原生通知横幅；隐藏期间不因 `running` 占位或回执事件误亮角标；收到 `conversation.unhidden` 时同步刷新会话缓存。
  - **MODIFIED** `### Requirement: Desktop 可跨启动优先只读打开最近阅读过的主消息与话题文字`：明确将已移出列表会话从本机已读历史侧栏目录遗忘（`forget`），只读打开已隐藏会话不将其重新写入离线侧栏目录，避免刚移出或重启后回弹闪回。
- **iOS 客户端契约**（`docs/specs/im/ios-client.md`，同步 `docs/specs/im/spec.md` `iOS Client` 计数 `51 -> 52`）：
  - **ADDED** `### Requirement: 原生聊天列表与私聊详情支持一键移出列表并保证离线不闪回`：列表 trailing 左滑（红色「移出」位于最右且关闭全滑防误触）/长按与私聊详情页为非活跃 PA 主私聊提供一键「移出列表」（不弹确认弹窗，活跃 PA 防闪烁隐藏，群聊详情保留退出/解散）；触发或收到 `conversation.hidden` 后立即从列表移除、清理草稿与本地列表缓存（不写撤销墓碑），当前停留在会话时退回列表；只读回看隐藏会话不写回离线列表且不触发失权撤销，收到 `conversation.unhidden` 后同步重现。
  - **MODIFIED** `### Requirement: 原生客户端遵循 owner 只读观察权限`：补充说明观察会话条目允许发起个人级「移出列表」，该操作不修改成员或会话状态，仍不提供置顶、静音或改名等会话写操作。

## 风险与回退

- **风险 1：Agent/PA 历史查询被列表隐藏误过滤，破坏“不影响 PA 旁观与访问范围”不变量。**
  - 缓解：`Messaging.conversations` 显式提供 `includeHidden` 参数，并在 `work.ts` 与 `personal-agent.ts` 固定传入 `includeHidden: true`；专门增加后端回归测试覆盖隐藏后 PA 旁观与双身份历史查询不受影响。
- **风险 2：`turn_start` 空占位、未关注群话题或运行中终态未读漏算造成“幽灵重现 / 漏未读 / 误亮角标”。**
  - 缓解：统一收口到事务内 `unhideConversationReadersInTx` + 提交后广播、`hideConversation` 仅推进非 `running` 水位线、`complete()` 终态为唤醒读者补算未读、`notification-projector.ts` 对隐藏态压制角标与提醒；后端与 Desktop Rust 单测逐项覆盖。
- **风险 3：Desktop `savedOnlyChats`、Web `revokedConversations` 或 iOS `applySnapshot` / SQLite 外键与隐藏态冲突。**
  - 缓解：Desktop `DesktopHistorySession` 对 `conversation.hidden` 与 `reconcileReadHistory.is_hidden` 执行 `forget`；Web 复用 `clearComposerConversationDraft` 并在 `GET /conversations/:id` 确认可写时调用 `restoreComposerMembership`；iOS 不把隐藏会话持久化进 `conversations` 列表表，配合内存只读旁路与 `ChatRepository` 全 5 处外键存在性守卫彻底消除误撤销、外键降级与离线闪回。
- **风险 4：收紧历史 `DELETE /im/v1/conversations/:id` 护栏影响既有内部单测。**
  - 缓解：保留单主人独占非 PA 直聊的既有删除语义，并同步更新 `apps/im-server/tests/im-search-batch-and-thumbnail-cache.test.ts` 的测试夹具。
- **回退方案**：纯增量表与新接口设计，无破坏性表结构变更；必要时可直接 revert 整个 PR，不影响既有会话数据与任何历史记录。

## 一次性部署迁移

无。`conversation_user_hidden` 在 `apps/im-server/src/schema.sql` 通过 `CREATE TABLE IF NOT EXISTS` 自动创建，iOS 本地库无表结构变更，无需停机或一次性数据迁移脚本。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E IM + Node（Web、Desktop 与 iOS 共享验收现场） | `./scripts/e2e-down.sh`（所有依赖现场的审查者收口后再执行） | `pnpm --filter "@nano/im-server..." -r --if-present build && ./scripts/e2e-up.sh --profile daily` | 检查 `.e2e-daily.json` 内 `im_url` 的 `GET /health` 返回 200 |
| 隔离 Crewden Desktop（macOS 真机通知/角标/右键/离线目录验收） | 关闭该隔离桌面进程（`Cmd+Q` 或 `kill` 该隔离 PID） | `cargo build --manifest-path apps/desktop/Cargo.toml --bin crewden-desktop` 后以 `--isolated-root <tmp-dir>` 启动连接隔离 IM | 主窗口连接隔离 IM 并登录，验证列表加载、右键菜单与实时连接正常 |
| 隔离 iOS 模拟器（原生左滑/长按/详情一键移出/导航/冷启动防闪回） | `xcrun simctl terminate "$NANO_IOS_SIMULATOR_ID" <bundle-id>` | 指定独占 `NANO_IOS_SIMULATOR_ID` 与 `NANO_IOS_BUILD_ROOT`，执行 `./src/IM/ios/scripts/build.sh` 构建并安装启动，指向同一隔离 IM 地址 | iOS App 登录隔离账号并加载会话列表 |

**Review 驱动方式**：
1. 自动化检查：`pnpm --filter @nano/product-contracts test`、`pnpm --filter @nano/im-server test`、`cargo test --manifest-path apps/desktop/Cargo.toml`、`pnpm --dir src/IM/frontend test`、`pnpm --dir src/IM/frontend build`、iOS 编译与 XCTest（`./src/IM/ios/scripts/build.sh test`）、以及 `python3 scripts/docs_check.py`、`python3 scripts/check_platform_parity.py --base-ref origin/develop`、`python3 scripts/check_desktop_acceptance.py --base-ref origin/develop`。
2. 真实产品旅程与体验验收：
   - **Web + macOS Desktop**：在 `--profile daily` 隔离现场打开双账号 Web 会话（A 与 B）及隔离 macOS Desktop 主窗口，实测私聊/只读私聊/群聊/AI 协作观察会话的一键「移出列表」（无弹窗、轻 Toast）、活跃 PA 无移出入口、不伪造已读回执、Desktop `savedOnlyChats` 不回弹、跨标签/跨端实时收敛、Desktop Dock 角标清零与系统通知撤回、搜索只读回看不插回列表且重开后可直接输入发送、可见新消息与联系人重开自然重现、未关注群话题与静默轮次不误唤醒、离线禁用与失败保留，并对照 `prototype.html` 同步录制 1 段约 30–45s Web 关键旅程录屏。
   - **iOS 模拟器**：在隔离模拟器实测列表 trailing 左滑（关闭全滑防误触）与长按一键移出、私聊详情页移出与活跃 PA 无闪烁/无入口、移出当前会话自动退回列表、搜索只读回看且不插回列表、终止重启冷启动不闪回以及对端发消息重现。

**验收前置**：无外部第三方凭据依赖；macOS Desktop 与 iOS 模拟器验收使用当前 macOS 开发机图形会话与已安装的 Xcode 模拟器；Windows 交互验证若无可用 Windows 宿主机则在《桌面原生验收表》中如实记录缺口。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 全栈一键移出列表契约、服务端、Web/Desktop 与 iOS 一致实现 | 无 | G1 | `packages/product-contracts/src/{im-http-routes,im-chat-http,im-user-events}.ts`, `scripts/generate-client-contracts.ts`, `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`, `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`, `apps/im-server/src/{schema.sql,messaging.ts,message-records.ts,threads.ts,chat-streaming.ts,conversation-actions.ts,gateway-user-events.ts,notification-projector.ts,work.ts,personal-agent.ts}`, `apps/im-server/tests/**`, `src/IM/frontend/src/features/chat/{chat-api,chat-types,use-membership-cache,use-chat-stream,use-chat-list,use-chat-visit,use-chat-sidebar,desktop-history-session,chat-workspace-page}.ts(x)`, `src/IM/frontend/src/features/chat/components/{sidebar-context-menu,conversation-sidebar,direct-conversation-menu,message-pane-header,message-pane,composer-draft-store}.ts(x)`, `src/IM/frontend/src/features/chat/hooks/use-global-message-toast.ts`, `src/IM/frontend/src/i18n/{zh,en}.json`, `src/IM/frontend/src/styles/global.css`, `apps/desktop/src/notifications.rs`, `apps/desktop/src/notifications/{unread.rs,unread_tests.rs,dismiss_stream_tests.rs}`, `src/IM/ios/NanoIM/Features/Chat/{ChatAPI,ChatModels,ChatListView,ChatInfoView,ChatStore,ChatEventProcessor,ChatConversationSync,ChatComposerDrafts,ChatTimelineReader,ChatThreadReading}.swift`, `src/IM/ios/NanoIM/Storage/ChatRepository.swift`, `src/IM/ios/Tests/**`, `docs/specs/im/{conversations-messages,web-chat-ux,desktop-client,ios-client,spec}.md` | `[reviewer]` 在隔离真实环境中验证并独立评价视觉组织与交互（兑现 `prototype.html` 全部 `must-match` 契约）：1) Web/Desktop 侧栏右键与私聊顶栏菜单、iOS 模拟器列表左滑（最右且防全滑误触）/长按与私聊详情对私聊/只读历史私聊/分支与外部影子会话/群聊/AI 协作观察会话均提供一键「移出列表」（无阻塞确认弹窗，Web/Desktop 轻 Toast 反馈，离线置灰不可提交、失败保留并提示，活跃 PA 主私聊无入口且无闪烁、绕过被拒）；2) 移出后仅从本人列表消失、Desktop `savedOnlyChats` 不回弹、取消置顶、清零本人未读且不伪造已读回执、清空主草稿与话题草稿、关闭右侧抽屉并在当前打开时退回空态/列表，群聊设置仍独立保留退出/解散，对方与助手记忆及 PA 旁观范围完全不受影响；3) 搜索/任务/Work 只读回看历史时不插回列表（顶栏不显置顶与重复移出）且可写隐藏会话重开后能直接输入发消息，可见新消息/运行中回复完成（含未读恢复）/已关注群话题/联系人重开/主动发言自然重现，静音会话重现仍静音，未关注群话题与静默轮次不误唤醒且不误亮角标；4) 同账号多设备（含历史读者）实时收敛、离线与冷启动不从本地缓存闪回，macOS Desktop 同步清零 Dock 角标并撤回系统通知横幅（按《桌面原生验收表》完成「右键」「通知」记录，并交付 1 段 Web 关键旅程录屏与 iOS 模拟器实测证据）。<br>`[worker]` 1) 契约与代码生成同步（`product-contracts` 测试与 `generate-client-contracts.ts` 输出干净）；2) `apps/im-server` 新增完整单测/集成测覆盖 `/hide` 幂等、`active`/`pending` PA 拒绝、双真人与他人名下普通/全局 Agent 共享直聊及历史读者/观察者历史 `DELETE` 防护、历史读者接收 `conversation.hidden`、未读清零不改 `message_receipts`、运行中隐藏后 `complete()` 补算未读与 `notification-projector` 隐藏态角标压制、提交后广播 `conversation.unhidden`、各类唤醒与不误唤醒边界、`work.ts` 与 PA 旁观隔离，更新 `im-search-batch-and-thumbnail-cache.test.ts` 夹具且全套 `im-server` 测试全绿；3) `apps/desktop` `cargo test` 新增覆盖 `conversation.hidden`（移除角标 + `DismissFilter::ConversationAll`）与 `conversation.unhidden` 同步；4) `src/IM/frontend` Vitest 新增覆盖右键与 `message-pane-header.tsx` 菜单门控（观察会话、只读历史、已隐藏去置顶/去重移、活跃 PA 排除、离线禁用、一键无弹窗触发与失败反馈）、`DesktopHistorySession` `forget` 收敛、`clearComposerConversationDraft` 与重开 `restoreComposerMembership` 解锁、`conversation.hidden`/`unhidden` 收敛与抽屉关闭及 `build` 通过，并留存与 `prototype.html` 对照的实际截图证据；5) `src/IM/ios` 编译与 XCTest 覆盖 `ChatRepository.hideConversation`、`clearRevocationTombstone` 与全外键子表守卫（`applyPage`/`setDraft`/`removePending(restoreDraft:)`/`markReadBoundary`/`saveThreadWindow` 在缺失 `conversations` 行时不抛 FK 错误且不降级存储）、重开隐藏会话加载历史/打开话题/输入草稿并发消息回归、`ChatEventProcessor`、`ChatListView` / `ChatInfoView` 一键移出门控，并完成隔离 iOS 模拟器实测；6) 归并 `docs/specs/im/{conversations-messages,web-chat-ux,desktop-client,ios-client,spec}.md`（含计数更新），运行 `docs_check.py`、`check_platform_parity.py`、`check_desktop_acceptance.py` 全过。 |
