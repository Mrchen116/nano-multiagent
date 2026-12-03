# feat-849: 聊天内话题未读标识与快速定位 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **IM 后端（`apps/im-server/src/`）**：
  - `threads.ts`：当前负责群话题投递受众（`recordThreadDelivery`）、未读计算（`listUnread`）、话题已读推进（`markThreadRead`）、撤回扣减（`discardThreadUnread`）与 Agent 关注查询（`listAgentFollowedThreads`）。目前所有未读逻辑仅对 `conversations.type = 'group'` 生效，私聊话题共用主时间线水位。
  - `message-records.ts`：负责消息插入（`insert`）、完成（`complete`）、撤回（`discard`）、事件持久化（`event`）、公共投影（`projectMessage` / `threadSummary`）与面向查看者的视图补齐（`senderView`）。目前 `threadSummary()` 无查看者参数，不返回单话题 `unread_count`；`insert()` / `discard()` 仅对群话题走 `thread_follows` / `thread_deliveries`；`event()`（L87-88）仅对 `permission.*` 补查 `thread_root_id`，导致 `publishAgent` 的 `message.completed`（`messaging.ts` L772）缺少 `thread_root_message_id`。
  - `messaging.ts`：负责会话序列化（`conversation()`）、读取确认（`POST /im/v1/conversations/:id/read`）、消息分页（`GET /im/v1/conversations/:id/messages`）、偏好更新广播（`conversation.preference_updated`）与话题关注（`POST /im/v1/conversations/:id/threads/:root_id/follow`）。目前会话对象只返回聚合的 `unread_count`；`POST /read`（L1479）仅在 `grouped` 时对 `message_receipts` 过滤 `thread_root_id IS ?`；`GET /messages` 下发的 `direct_read_through_message_id` 会跨过私聊话题回复一并清零；取消关注群话题时未同步清理残留未读并广播 `conversation.read`。
  - `db.ts`：负责 SQLite 启动时幂等 `schema_migrations`，当前已承载 13 条增量迁移记录。
- **跨端共享契约与向量（`packages/product-contracts/`、`src/IM/shared/`）**：
  - `packages/product-contracts/src/chat.ts`：承载服务端与跨端共享的 `ChatMessage`（含 `thread` 摘要类型）与会话/消息结构定义。
  - `packages/product-contracts/src/client-parity.ts`：承载跨 Web/Desktop/iOS 共享的未读汇总与时间线展示纯函数。
  - `src/IM/shared/`：存放 Web 与 iOS 共用的 JSON 回归测试向量（如 `unread-badge-test-cases.json`）。
- **Web / Desktop 前端（`src/IM/frontend/src/features/chat/`、`src/IM/frontend/src/features/notifications/`）**：
  - `chat-types.ts`、`chat-api.ts`、`chat-workspace-page.tsx`、`hooks/use-global-message-toast.ts`、`notifications/local-unread-feedback.ts`：会话列表、消息加载、乐观未读修补与实时 WS 同步（`conversation.read`、`conversation.preference_updated`、`message.created` / `completed` / `reconciled` / `discarded`）。
  - `components/conversation-sidebar.tsx` 与 `components/personal-agent-entry.tsx`：会话列表渲染入口。注意 `chat-workspace-page.tsx`（L1592-1608）会将主人 PA 1:1 私聊过滤出常规侧栏列表，交由 `PersonalAgentEntry` 独立置顶渲染；且两处组件目前均只显示单一 `unread_count`，也均未渲染 `is_muted` 静音图标或低打扰样式。
  - `components/message-pane.tsx`：`ThreadEntry` 仅显示总回复数，无新回复未读标；Web `MessagePane` 现状无「回到底部」控件，也没有屏幕外未读话题跳转胶囊。
  - `src/IM/frontend/src/i18n/`：中英文文案。
- **iOS 原生端（`src/IM/ios/NanoIM/Features/Chat/`、`src/IM/ios/NanoIM/Storage/`、`src/IM/ios/Tests/`）**：
  - `Storage/ChatRepository.swift`：GRDB SQLite 本地持久层（当前 `v1`–`v9` 迁移）。`applySnapshot`、`applyConversation`、`applyConversationList` 均先写库再调用 `loadConversations` 回读构造 `Conversation` 覆盖内存，当前仅持久化 `unread_count`，尚未存储 `main_unread_count` 与 `unread_thread_count`。
  - `Features/Chat/ChatModels.swift`、`ChatAPI.swift`、`ChatStore.swift`：模型解码、历史分页加载、实时事件同步与未读状态；当前 `ChatStore.consume` 处理 `conversation.read` 仅更新 `unread_count` 并刷列表，未即时更新新分段字段与已打开会话的根消息/跳转状态。
  - `Features/Chat/ChatListView.swift`：置顶 PA 卡片与普通会话行未读展示。
  - `Features/Chat/ThreadView.swift`（`TopicEntryButton`）、`ConversationView.swift`：主时间线根消息话题入口、顶部 `location` 进度胶囊、底部 `.bottomTrailing` `LatestMessagesButton` 与滚动定位。
  - `Tests/`：`NanoIM.xcodeproj` 已对 `Tests` 目录采用 `PBXFileSystemSynchronizedRootGroup`，现有 3 份共享测试向量均以符号链接指向 `../../shared/*.json`（无需改 `project.pbxproj`）。

### 既有约束

- **架构与包边界（`AGENTS.md` / `SPEC.md`）**：IM 与前端只依赖 `@nano/product-contracts`，不反向依赖 `apps/node` 或 DSH；`apps/im-server` 不改动 Gateway/Agent 执行循环或中继协议。
- **五端对齐门禁（`docs/development/change-workflow.md` / `scripts/check_platform_parity.py`）**：触及 `packages/product-contracts/src/`、`src/IM/shared/`、`apps/im-server/src/` 或 `src/IM/frontend/src/` 时，所有受影响客户端须在《五端对齐矩阵》明确处置方式并同步交付或说明豁免。
- **既有未读汇总不变量**：全局未静音未读总数（`computeUnreadBadgeTotal`）继续以 `conversation.unread_count` 为口径且排除静音会话；外部渠道镜像会话不支持话题（`threadRootOrFail` 保持 422 拒绝）；Agent 群话题关注与中继唤醒规则不变。
- **Agent Context 零影响约束**：本 unit 为纯人类聊天界面未读展示与定位体验，不得向 Agent 的 `work.query(action: 'thread_list')`、中继提示词或上下文注入私聊话题噪声。

### 可复用能力

- **复用并扩展 `thread_follows` + `thread_deliveries` 表**：现有表结构已具备按 `(conversation_id, root_message_id, user_id)` 精确维护 `unread_count` / `last_read_message_id` 及按 `(message_id, user_id)` 维护部分已读与撤回回滚的全部列，无需新增表。
- **复用 `MessageRecords.senderView(message, viewerId)`**：所有面向查看者的消息接口均已汇总经过 `senderView`，适合在其中按查看者叠加 `message.thread.unread_count`，不污染跨用户共享的 `projectMessage()` 与 Agent `work.ts` 读路径。
- **复用 Web / iOS 既有历史向前翻页定位链路**：Web 已有 `loadOlderMessages()` + `.im-work-message-target` 闪烁定位（`chat-workspace-page.tsx`），iOS 已有 `loadEarlier()` + `ScrollViewReader`（`ConversationView.swift` / `ChatStore.swift`），直接复用并施加有界页数上限，避免引入双游标中段窗口复杂度。
- **复用 `packages/product-contracts/src/client-parity.ts` 与 `src/IM/shared/` 符号链接向量模式**：参考 `unread-badge-test-cases.json` 实现 Web TS 与 iOS Swift 同一套未读分段和跳转目标选择算法；在 `src/IM/ios/Tests/` 建符号链接 `thread-unread-parity-cases.json -> ../../shared/thread-unread-parity-cases.json`。
- **参考 `raft-source` 的频道内跳转策略（`ThreadUnreadJumpPill.tsx`、`threadUnreadByParent.ts`、`channelUnreadIndicator.ts`）**：沿用“侧栏按未读话题个数拆分、跳转胶囊展示会话总未读话题数并优先下方最近 / 否则上方最早、点击滚到根消息并闪烁不强开面板、手动收起直到未读话题数变化”的成熟交互语义，不照搬 Raft 的全局 Activity 或专有 store。

### 相关历史

- `docs/changes/archive/refactor-800-multi-platform-parity`：确立了五端对齐矩阵、`client-parity.ts` 共享函数与 `src/IM/shared/` 跨端测试向量机制，以及 `conversation.read` 多端实时同步规范。
- `docs/changes/archive/bugfix-846-work-thread-source`（最新合入 `origin/develop`）：完善了线程消息定位与原消息高亮体验，本 unit 不改动 Work 源定位逻辑，仅复用现有高亮样式 `.im-work-message-target`。
- 独立线程进行中的 Web Thread 两个 Bug（连开多话题关闭历史栈、Thread 内 Agent 头像 Work 弹窗）修改 `chat-workspace-page.tsx` 的 `onOpenThread`/`onCloseLocatedThread` 与 `thread-column.tsx` 头像渲染，与本 unit 新增的未读分段、`ThreadEntry` 徽标及 `ThreadUnreadJumpPill` 职责正交。

## 架构总览

改动沿单一权威数据源向下投影：`apps/im-server` 统一以 `thread_follows` + `thread_deliveries` 作为群聊与私聊的逐话题未读事实来源，通过现有 REST/WS 接口增量暴露分段未读与未读话题有序列表；`@nano/product-contracts` 沉淀类型与跨端纯函数；Web/Desktop（常规侧栏 + 置顶 PA 入口共享未读分段组件）与 iOS 原生端（含 `ChatRepository` SQLite `v10` 持久化）消费同一契约并同步呈现。

```mermaid
flowchart LR
  subgraph IM["apps/im-server"]
    DB[("SQLite<br/>conversation_participants<br/>thread_follows / thread_deliveries")]
    TH["threads.ts<br/>统一群聊+私聊逐话题未读"]
    MR["message-records.ts<br/>senderView 注入 thread.unread_count<br/>event() 补齐 thread_root_message_id"]
    API["messaging.ts<br/>Conversation 分段未读 + unread_threads<br/>conversation.read & preference_updated"]
    DB <--> TH
    DB --> MR
    TH --> API
    MR --> API
  end

  subgraph Shared["packages/product-contracts + src/IM/shared"]
    PC["chat.ts + client-parity.ts<br/>分段展示 & 跳转目标选择纯函数"]
    VEC["thread-unread-parity-cases.json<br/>跨端共享向量"]
    PC --- VEC
  end

  subgraph Web["Web & Desktop (shared)"]
    WS["ConversationSidebar & PersonalAgentEntry<br/>共用 ConversationUnreadBadge（含静音低打扰）"]
    WT["MessagePane / ThreadEntry<br/>N 条回复 · M 条新回复"]
    WJ["ThreadUnreadJumpPill<br/>视口监测 + 跨页定位高亮"]
  end

  subgraph iOS["iOS (native-sync)"]
    IR["ChatRepository (GRDB v10)<br/>持久化 main_unread_count / unread_thread_count"]
    IL["ChatListView（含 PA 置顶卡）<br/>主未读 · 话题 N"]
    IT["TopicEntryButton<br/>N 条回复 · M 条新回复"]
    IJ["ConversationView 跳转胶囊<br/>可见性监测 + 跨页定位高亮"]
    IR --> IL
  end

  API -->|REST + WS| Web
  API -->|REST + WS| iOS
  PC --> Web
  VEC -.->|Tests 符号链接同构校验| iOS
```

## 关键决策

### 1. 群聊与私聊统一由 `thread_follows` + `thread_deliveries` 承担逐话题未读，补齐回执隔离、事件根标识与存量平滑迁移

- **结论**：
  - 将 `recordThreadDelivery`、`discardThreadUnread`、`markThreadRead` 与 `listUnread` 从“仅 `group`”扩展为“全部非外部渠道会话（`group` + `direct`）”；私聊内任意话题回复自动确保双方参与者均处于 `following=1` 且拒绝取消关注（HTTP 422）。
  - `POST /im/v1/conversations/:id/read` 对所有非外部会话（`group` 与 `direct`）统一按 `topic = m.thread_root_id ?? null` 分流，且 `UPDATE message_receipts SET status=2` **统一**带 `AND thread_root_id IS ?`，避免读私聊主时间线误推进未打开私聊话题的已读回执（反之亦然）。
  - `GET /im/v1/conversations/:id/messages` 的 `direct_read_through_message_id` 限定为 `thread_root_id IS NULL`，不再越界覆盖私聊话题。
  - `MessageRecords.event()`（`message-records.ts` L87-88）对所有携带 `messageId` 的消息事件，在 `data` 未显式携带 `thread_root_message_id` 时统一回查 `this.find(messageId)?.thread_root_id`，确保 `publishAgent` 的 `message.completed`（`messaging.ts` L772）等事件始终带 `thread_root_message_id`，不会触发 Web 侧栏主预览误覆盖。
  - 在 `db.ts` 通过既有 `schema_migrations` 增加幂等 `direct-thread-unread-v1` 迁移：仅扫描 `c.type='direct' AND c.external_source IS NULL` 的会话，排除 `m.sender_type='system'` 及 `coalesce(json_extract(m.system_notice_json,'$.kind'),'')='thread_unfollowed'` 行，为既有私聊话题补齐参与者 `thread_follows(following=1)`，并对 `m.rowid > coalesce(last_read_rowid, 0)` 且非本人发送（或外部对端入站）的回复回填 `thread_deliveries(unread=1)` 与 `thread_follows.unread_count`，再按 `listUnread()` 校准 `conversation_participants.unread_count`。
- **理由**：后端已为群聊建好逐消息投递与逐话题未读表，复用同一模型可保证私聊与群聊在部分已读、逐人回执、撤回回滚与多端并发阅读下语义完全一致；启动内幂等迁移与 `db.ts` 现有 13 条迁移一致，无需停机手工部署提示词。
- **拒绝备选**：在私聊另造基于 `last_read_message_id` 的临时过滤推导——无法支持多私聊话题独立已读清零。
- **风险与约束**：`listAgentFollowedThreads()`（服务 Agent `work.query(action: 'thread_list')`）必须显式加入 `JOIN conversations c ON c.id=f.conversation_id WHERE ... AND c.type='group'`，避免私聊自动写入的 `thread_follows` 行进入 Agent 关注列表，确保对模型上下文零影响。

### 2. 会话列表拆分展示「主时间线未读数」与「未读话题个数」，Web 常规列表与置顶 PA 入口共用组件并补齐静音低打扰态

- **结论**：
  - Conversation 响应保留 `unread_count`（`= main_unread_count + sum(thread_follows.unread_count)`），新增 `main_unread_count` 与 `unread_thread_count`；其中 `conversation()` 从 `thread_follows` 聚合 `unread_thread_count = COUNT(*) WHERE unread_count > 0` 与 `thread_unread_sum = COALESCE(SUM(unread_count), 0)`，并由 `main_unread_count = Math.max(0, (prefs.unread_count ?? 0) - thread_unread_sum)` 推导，兼容 `last_read_message_id IS NULL` 的历史入群成员。
  - `conversation.read` 与 `conversation.preference_updated` 两个 WS 事件均携带 `unread_count`、`main_unread_count`、`unread_thread_count`（`conversation.read` 在读话题或取关话题时额外携带 `thread_root_message_id` 与 `thread_unread_count`）。
  - Web/Desktop 抽取共享的 `ConversationUnreadBadge` 组件，同时服务 `ConversationSidebar`（普通行与蒸馏模式行）与置顶 PA 入口 `PersonalAgentEntry`；两处同步补齐 `is_muted` 静音图标与低饱和灰阶静音徽标样式，与 iOS `ChatListView`（普通行与 PA 置顶卡）保持完全一致。
- **理由**：保留 `unread_count` 确保 `computeUnreadBadgeTotal`、托盘/App 角标及既有客户端零破坏兼容；将 `PersonalAgentEntry` 与 `ConversationSidebar` 统一到同一徽标组件，避免 PA 1:1 私聊与静音会话漏掉拆分展示。
- **拒绝备选**：把 `unread_count` 改为只算主时间线未读——会破坏现有未读总计和提醒规格。

### 3. 群话题取消关注时同步清零该话题残留未读并广播 `conversation.read`

- **结论**：`POST /im/v1/conversations/:id/threads/:root_id/follow` 对 `direct` 会话拒绝 `following: false`（HTTP 422）；对 `group` 会话收到 `following: false` 时，在事务内将该用户在该话题未读的 `thread_deliveries` 置已读，扣减 `thread_follows.unread_count` 与 `conversation_participants.unread_count`，并向当前用户广播 `conversation.read`（含最新 `unread_count`、`main_unread_count`、`unread_thread_count`、`thread_root_message_id`、`thread_unread_count: 0`）。
- **理由**：彻底消除取消关注后侧栏与跳转胶囊残留幽灵未读数的边界缺陷。

### 4. 跨历史分页定位采用“有序未读清单 + 有界 `before_message_id` 向前翻页”，不引入中段双游标窗口

- **结论**：服务端在 `GET /im/v1/conversations/:id/messages`（首页，未传 `before_message_id`）及轻量端点 `GET /im/v1/conversations/:id/unread-threads` 返回按主时间线先后顺序（`root.rowid ASC`）排列的 `unread_threads` 清单；客户端判定目标未读根消息不在已加载时间线时，复用现有向前分页链路（Web `loadOlderMessages` / iOS `loadEarlier`）有界补拉（单次上限 20 页，约 1000 条主消息）。拉到即滚动居中并短暂闪烁高亮（不强行展开话题面板）；网络失败给出明确重试按钮；超过 20 页上限仍未命中时展示「该话题位置较早」与直达「打开话题」兜底操作（不卡死、不静默失败）。
- **理由**：主时间线保持单连续区段直达最新尾页，彻底规避双游标中段窗口与尾流拼接空洞风险。
- **拒绝备选**：新增 `around_message_id` + `after_message_id` 双游标中段窗口。

### 5. 跨端共享未读分段与跳转目标选择纯函数，iOS 同步补齐 SQLite `v10` 持久层与 `conversation.read` 即时同步

- **结论**：
  - 在 `packages/product-contracts/src/client-parity.ts` 新增 `computeConversationUnreadSegments` 与 `selectUnreadThreadJumpTarget`，并配套 `src/IM/shared/thread-unread-parity-cases.json`（iOS 通过 `src/IM/ios/Tests/thread-unread-parity-cases.json -> ../../shared/thread-unread-parity-cases.json` 符号链接共享同一向量）。
  - Web 端同步修正 `use-global-message-toast.ts`（`patchConversationPreview`）与 `local-unread-feedback.ts`，避免非 `/chat` 页收到新消息时的乐观修补制造 `main_unread_count=0, unread_thread_count=0` 但 `unread_count>0` 的中间撕裂态。
  - iOS 端同步在 `Storage/ChatRepository.swift` 增加 GRDB `v10` 迁移（为 `conversations` 表新增 `main_unread_count INTEGER` 与 `unread_thread_count INTEGER` 列）并更新 `upsertConversation` / `loadConversations`，同时在 `ChatStore.consume` 处理 `conversation.read` 时同步写回新字段、更新已打开会话 `timelines[chat]` 的根消息 `thread.unread_count` 与 `unreadThreads[chat]`，防止回读洗空或跨端阅读后视图陈旧。

## 接口与数据流

### 数据结构与 REST / WS 增量契约

1. **会话对象增量字段**（`GET /im/v1/conversations`、`GET /im/v1/conversations/:id`、`POST /im/v1/conversations/:id/read` 返回体）：
   ```ts
   interface Conversation {
     unread_count: number;          // 既有：main_unread_count + sum(thread_follows.unread_count)
     main_unread_count: number;     // feat-849 新增：仅主时间线未读数（>= 0）
     unread_thread_count: number;   // feat-849 新增：存在未读回复的话题个数（>= 0）
   }
   ```
2. **主时间线消息话题摘要增量字段**（`packages/product-contracts/src/chat.ts` 与 Web/iOS 模型，经 `senderView` 按查看者填充）：
   ```ts
   interface MessageThreadSummary {
     reply_count: number;
     unread_count?: number;         // 当前查看者在该话题中的未读回复条数（未关注或已读为 0）
     recent_replies?: { id: string; sender_user_id: string; display_name: string; preview: string }[];
     latest_preview?: string;
     latest_at?: string;
     participants?: { id: string; display_name: string }[];
   }
   ```
3. **会话未读话题有序清单**：
   - `GET /im/v1/conversations/:id/messages`（未传 `before_message_id` 时）额外返回 `unread_threads: UnreadThreadSummary[]`；同时提供 `GET /im/v1/conversations/:id/unread-threads` 返回 `{ unread_threads: UnreadThreadSummary[] }`：
   ```ts
   interface UnreadThreadSummary {
     root_message_id: string;
     unread_count: number;          // 该话题当前未读回复条数（> 0）
     root_created_at: string;       // 根消息创建时间（ISO 8601）
     latest_reply_at: string;       // 最新回复创建时间（ISO 8601）
   }
   // 严格按主时间线根消息先后顺序（root.rowid ASC）排序
   ```
4. **`conversation.read` 与 `conversation.preference_updated` WS 事件增量字段**：
   ```ts
   // conversation.read
   {
     conversation_id: string;
     unread_count: number;
     main_unread_count: number;
     unread_thread_count: number;
     is_muted: boolean;
     is_pinned: boolean;
     last_read_message_id?: string | null;
     thread_root_message_id?: string | null; // 读取话题或取消关注群话题时携带
     thread_unread_count?: number;           // 该话题最新剩余未读条数（>= 0）
   }
   // conversation.preference_updated 同步携带 unread_count / main_unread_count / unread_thread_count
   ```
5. **`GET /im/v1/conversations/:id/messages` 的 `direct_read_through_message_id`**：
   - 查询条件改为 `AND m.thread_root_id IS NULL`，不再指向话题回复 ID。

### 跨端纯函数精确契约（`packages/product-contracts/src/client-parity.ts`）

1. **`computeConversationUnreadSegments(input)`**：
   - 输入：`{ unread_count?: number | null; main_unread_count?: number | null; unread_thread_count?: number | null; local_unseen?: boolean | null }`
   - 输出：`{ main: number; threads: number }`
   - 规则：
     - 规范化 `total = computeConversationRowUnread(input)`；
     - 若 `main_unread_count` 与 `unread_thread_count` 均未提供（`null` / `undefined`）：兼容老服务端，返回 `{ main: total, threads: 0 }`；
     - 否则 `threads = clampInt(unread_thread_count)`，`main = clampInt(main_unread_count)`；
     - **撕裂保护兜底**：若 `threads === 0 && main === 0 && total > 0`（如乐观更新或过渡态尚未回填分段），回退为 `{ main: total, threads: 0 }`，确保列表行绝不出现有未读却渲染空白。
   - **Web 乐观同步配套**：`use-global-message-toast.ts` 的 `patchConversationPreview` 在非 `/chat` 页收到新主消息（无 `thread_root_message_id`）更新 `unread_count` 时，同步按 `main_unread_count + 1` 修补；收到带 `thread_root_message_id` 的实时消息时不覆盖 `last_message_preview`，并触发 `["chat", "conversations"]` 轻量刷新以获取权威 `unread_thread_count`；`local-unread-feedback.ts` 若在 `unread_count === 0` 触发 `local_unseen` 兜底，同样依赖上述撕裂保护兜底。

2. **`selectUnreadThreadJumpTarget(input)`**：
   - 输入：`{ unreadThreads: readonly { root_message_id: string }[]; loadedRootIds: readonly string[]; visibleRootIds: ReadonlySet<string> }`（`unreadThreads` 按主时间线从早到晚有序，`loadedRootIds` 按当前已加载主时间线从早到晚有序）
   - 输出：`{ direction: 'above' | 'below'; targetRootId: string; totalUnreadThreads: number } | null`
   - 规则：
     - `totalUnreadThreads = unreadThreads.length`（**胶囊数字 `N` 唯一口径为当前会话总未读话题数**，与 `spec.md`「标明当前会话未读话题数」及 Raft 一致；随话题被逐条读完递减）。
     - 若 `totalUnreadThreads === 0`，返回 `null`。
     - 计算当前已加载列表中的可见索引范围 `[firstVisibleIdx, lastVisibleIdx]`（由 `loadedRootIds` 中命中 `visibleRootIds` 的条目求得；若尚无可见索引则视口视为位于列表尾部，所有已加载项按 `above` 处理）。
     - 遍历 `unreadThreads`，跳过在 `visibleRootIds` 中的条目：
       - 若 `root_message_id` 在 `loadedRootIds` 中（索引 `idx`）：`idx > lastVisibleIdx` 归入 `below`，`idx < firstVisibleIdx` 归入 `above`；
       - 若 `root_message_id` **不在** `loadedRootIds` 中（因主时间线单连续直达最新尾页，不存在「更新页」）：统一归入 `above`（更早未加载历史或短暂竞态下的安全兜底，触发向上补拉/刷新）。
     - 优先级：若 `below.length > 0` 返回 `{ direction: 'below', targetRootId: below[0], totalUnreadThreads }`；否则若 `above.length > 0` 返回 `{ direction: 'above', targetRootId: above[0], totalUnreadThreads }`；否则（全部未读话题均已在当前视口可见）返回 `null`。

### 前端视觉、浮层避让与异常态决断

- **侧栏常规行与置顶 PA 入口（Web/Desktop + iOS）**：
  - 仅主未读：`3`（超过 99 显示 `99+`）；仅话题未读：`话题 1` / `1 thread`（复数 `2 threads`）；双段并存：`3 · 话题 1` / `3 · 1 thread`。
  - 390px 窄屏挤压防护：徽标容器 `flex-shrink: 0` 贴右侧，标题与预览文本强制 `min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap`，双段徽标总宽紧凑不折行、不撑高行高。
  - 静音态：标题旁显示静音图标（Web `BellOff` 12–13px / iOS `bell.slash.fill`），徽标切换为低饱和灰阶样式（`chat-sidebar-row-unread--muted` / iOS 中性浅灰胶囊），保留计数但不参与全局未静音总数。
- **主时间线根消息话题入口（Web `ThreadEntry` + iOS `TopicEntryButton`）**：
  - 保留原有 `recent_replies` / 参与者头像簇预览结构不变；底部/主操作行在 `unread_count > 0` 时切换高亮态（左侧 6px 强调色圆点 + 强调色文字/浅底边框），文案格式为中文 `{reply_count} 条回复 · {unread_count} 条新回复`、英文 `{reply_count} replies · {unread_count} new`（单数 `1 reply`）；`unread_count === 0` 或未关注保持既有普通样式。
- **未读话题跳转胶囊布局与既有浮层避让**：
  - **Web**：`MessagePane` 现状无「回到底部」按钮；顶部 `.im-work-chat-navigation` 位于消息滚动区外部正常文档流，不与消息区重叠。消息区滚动视口内用相对定位容器承载胶囊：`direction === 'above'` 居中浮于消息区顶部（`top: 10px`）；`direction === 'below'` 居中浮于消息区底部输入框上方（`bottom: 12px`），`z-index` 低于弹窗/Popover（如 `AgentActivityPopover`、`PersonPopover`、右键菜单）。
  - **iOS**：顶部 `direction == .above` 胶囊在 `location != nil`（正在定位原文）时自动让位/隐藏，并置于 `copied` 轻提示下方不重叠；底部 `direction == .below` 胶囊置底居中或居左避让 `.bottomTrailing` 的 `LatestMessagesButton`，两者间距明确不叠压。
- **跳转胶囊交互与三种异常/边界态**：
  - **正常态**：`↑ {N} 条未读话题` / `↓ {N} 条未读话题`（英文 `↑ {N} unread thread(s)`）+ 同胶囊右侧独立 `✕` 关闭按钮（点 `✕` 按 `(conversationId, totalUnreadThreads)` 记录隐藏，直到会话切换或 `totalUnreadThreads` 变化恢复）。
  - **跨页补拉加载态**：防重入禁用重复点击，图标切换加载旋转态，文案 `正在加载未读话题…` / `Loading unread thread…`。
  - **补拉网络失败态**：保留在胶囊原位切换错误提示 `历史加载失败` + 可点击 `重试` / `Retry` 按钮与 `✕` 关闭按钮。
  - **超过 20 页上限兜底态**：展示 `该话题位置较早` / `Older unread thread` + 直达 `打开话题` / `Open thread` 按钮（直接打开该 `targetRootId` 的 `ThreadColumn` / `ThreadView`）与 `✕` 关闭按钮。

### 核心交互时序图

```mermaid
sequenceDiagram
  participant Peer as 发送方 (人/Agent)
  participant IM as apps/im-server
  participant Client as Web / Desktop / iOS

  Peer->>IM: POST /messages (thread_root_message_id=R)
  IM->>IM: recordThreadDelivery(群按关注 / 私聊全参与者)<br/>写 thread_deliveries + 递增 thread_follows & conversation_participants
  IM-->>Client: WS message.created / completed (均带 thread_root_message_id=R)

  Client->>IM: 刷新会话列表 / GET /unread-threads (及当前页根消息摘要)
  IM-->>Client: main_unread_count, unread_thread_count, unread_threads[], thread.unread_count

  Note over Client: 侧栏（含 PA 置顶入口）显示「话题 1」<br/>根消息 R 不在视口 → 顶部浮出「↑ 1 条未读话题」

  Client->>Client: 用户点击跳转胶囊
  alt R 已在当前加载历史中
    Client->>Client: 滚动定位到 R + 短暂闪烁高亮 (不强开话题面板)
  else R 在更早历史页
    Client->>IM: 有界循环 GET /messages?before_message_id=... (上限20页)
    IM-->>Client: 补齐包含 R 的历史页
    Client->>Client: 滚动定位到 R + 短暂闪烁高亮
  end

  Client->>IM: 用户点开 R 的话题并看到最新回复 → POST /read (last_read_message_id=最新回复)
  IM->>IM: markThreadRead() 扣减未读并隔离更新话题回执
  IM-->>Client: WS conversation.read (main_unread_count, unread_thread_count, thread_root_message_id=R, thread_unread_count=0)
  Note over Client: iOS 同步写入 ChatRepository v10；多端侧栏、根消息新回复标与跳转胶囊即时清零
```

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 验证投影 |
|---|---|---|---|
| Web | shared | `src/IM/frontend` 新增共用 `ConversationUnreadBadge`（覆盖 `ConversationSidebar` 与置顶 `PersonalAgentEntry` 及静音态）、`ThreadEntry` 新回复标、`ThreadUnreadJumpPill`、乐观未读同步与中英文文案 | Vitest 单测/集成测试 + 隔离 `--profile daily` 真实栈桌面（1280px）与移动（390px）浏览器实测与截图 |
| Desktop (macOS) | shared | 主窗口 WebView 直接复用 `src/IM/frontend` 构建产物，无 Rust 原生宿主或 IPC 协议变更 | 共享 Web 构建与类型检查验证（`pnpm build`、`pnpm typecheck`），桌面宿主行为无变更 |
| Desktop (Windows) | shared | 同 macOS，主窗口 WebView 复用 `src/IM/frontend` 静态产物，无 Windows 专有宿主逻辑变更 | 同 Web 共享验证与 `check_platform_parity.py` 核验 |
| iOS | native-sync | `src/IM/ios` SwiftUI 原生端同步更新 `ChatRepository`（GRDB `v10` 持久化两列）、`ChatModels`、`ChatStore`（`conversation.read` 与话题实时同步）、`ChatListView`（含 PA 置顶卡）、`TopicEntryButton`、`ConversationView` 跳转胶囊与共享 JSON 向量符号链接 | `xcodebuild build-for-testing`、Swift 单元测试（含 `ChatRepository` v10 往返、`ConventionsParityTests` 共享向量与 `ChatStore` 状态测试）；本机无真机/模拟器画面走查，按已知验证边界记录 |
| Node (macOS / Windows / Linux) | platform-exempt | `apps/node` 仅负责执行子进程、Gateway 通道与本地 CLI，不渲染聊天未读界面也不消费 `main_unread_count` / `unread_thread_count` / `unread_threads` | `apps/im-server` 中继与 `listAgentFollowedThreads` 回归测试确认对 Node/Agent 行为零影响 |

## 本次审查安排

本 unit 涉及 IM 后端未读状态模型、跨端共享契约、iOS 本地 SQLite 持久层与 Web/iOS 双端 UI 交互，且无 Agent Context 变化，按共享运行现场划分为 2 个独立审查编组（避免重复起栈）：

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1：后端、契约、持久层、迁移与代码审查 | 群聊/私聊逐话题未读、逐人回执隔离、`publishAgent` 事件根标识、取消关注清未读、撤回回滚、存量 `direct-thread-unread-v1` 幂等迁移、`listAgentFollowedThreads` 隔离、REST/WS 增量契约、Web 乐观未读对齐、iOS `ChatRepository` v10 持久化与 SwiftUI 视图逻辑及 3 份 delta-spec 全部准确闭合 | `change-code-review`（实施完成后） | 阅读完整 diff、核对 3 份 delta-spec 与 `apps/im-server` / `packages/product-contracts` / `src/IM/frontend` / `src/IM/ios` 测试结果、`docs-check`、`check_platform_parity.py` 及 `xcodebuild` 编译与 Swift 单元测试输出 |
| G2：Web 界面体验与端到端旅程验收 | Web 桌面（1280px）与窄屏移动（390px）上常规侧栏与置顶 PA 入口的分段未读（含静音低打扰与双段并存不截断）、根消息高亮徽标、屏幕外跳转胶囊（含跨页补拉、闪烁高亮、浮层避让、手动收起、滚入隐藏与失败/超限兜底）、私聊/群聊独立清零及中英文切换均直观易用 | `frontend-experience-review` + `product-journey-review`（共享同一隔离 `--profile daily` 运行栈，实施完成后） | 在隔离 worktree `--profile daily` 真实栈通过浏览器实测并留存桌面与移动截图；iOS 端在 G1 覆盖代码、SQLite 持久层、共享向量与编译单测（不伪称完成模拟器视觉走查，将 iOS 画面留作显式边界） |

## 契约层增量 (delta-spec)

- `docs/specs/im/conversations-messages.md` -> [specs/im/conversations-messages.md](specs/im/conversations-messages.md)：修改 `群话题按关注计未读，私聊话题仍算普通新消息` 的私聊逐话题未读语义与取消关注清未读规则，新增 `会话与话题摘要暴露逐话题未读与定位元数据`。
- `docs/specs/im/web-chat-ux.md` -> [specs/im/web-chat-ux.md](specs/im/web-chat-ux.md)：新增 `Web IM 区分展示话题未读并提供聊天内快速定位`（明确覆盖常规会话列表行与置顶 PA 入口及静音低打扰态）。
- `docs/specs/im/ios-client.md` -> [specs/im/ios-client.md](specs/im/ios-client.md)：修改 `iPhone 能阅读和回复话题`，补充会话列表（含置顶 PA 卡片）话题未读区分、根消息新回复标与屏幕外未读话题跳转定位。

## 风险与回退

- **存量私聊未读校准偏差风险**：`direct-thread-unread-v1` 仅覆盖非外部 `direct` 会话、排除系统行与 `thread_unfollowed` 提示，严格按参与者既有 `last_read_message_id` 对应 `rowid` 判断旧回复是否仍未读，避免历史已读私聊话题被复活。通过模拟旧库快照的幂等单元测试验证。
- **iOS 本地 SQLite 回读覆盖风险**：`ChatRepository` 的每次网络同步都会经 `loadConversations` 回读覆盖内存；通过新增 `v10` 迁移列及专门的 `ChatRepository` 持久化往返单测守护。
- **跨分页补拉循环卡死或请求风暴风险**：客户端设定单次跳转硬上限（20 页）与切会话取消（abort），失败可重试，超上限提供直达打开话题兜底。
- **实时高频回复导致列表抖动风险**：当前会话收到话题回复事件时对 `unread-threads` 与会话列表刷新做 React Query / debounce 去重，避免连续流式输出触发重复拉取。
- **回退方案**：新增响应字段与 SQLite 列均为向后兼容增量，不删除原有 `unread_count`；如需回退直接 revert 本 PR 即可。

## 一次性部署迁移

无。存量私聊话题未读回填通过 `apps/im-server/src/db.ts` 启动内幂等 `schema_migrations`（`direct-thread-unread-v1`）自动完成，iOS 本地缓存通过 `ChatRepository` 启动内 GRDB `v10` 迁移自动完成，无需独立停机脚本或人工部署提示词。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 Worktree IM + Daily 团队栈 | `./scripts/e2e-down.sh --wt /Users/czj/Repos/nano-multiagent/.worktrees/feat-849-thread-unread-navigation` | `./scripts/e2e-up.sh --profile daily --wt /Users/czj/Repos/nano-multiagent/.worktrees/feat-849-thread-unread-navigation` | `curl -fsS http://127.0.0.1:<IM_PORT>/health` 返回 200 且 `.e2e-daily.json` 生成就绪 |

**增量数据准备（G2 复用 `daily` 模板内的真实 PA、主人私聊与团队群）**：
1. 在团队群与 PA 私聊中各构造 1 条早期根消息并挂未读话题回复，随后发送 >50 条主时间线消息将其顶出首屏/首分页（验证跨分页补拉与顶部跳转胶囊）；
2. 在群内再构造 1 条未关注话题与 1 条静音群聊未读话题（验证未关注不计未读与静音低打扰样式）；
3. 分别在桌面（1280px）与移动（390px）视口下验证中英文切换、PA 置顶入口与侧栏分段未读、跳转定位高亮、手动收起、读主时间线不误清话题未读及打开话题清零。

**Review 驱动方式**: G1 审查全量 diff、单测、`docs-check`、`check_platform_parity.py` 与 iOS `xcodebuild` 测试日志；G2 启动上述隔离 `--profile daily` 栈进行 Web 桌面/移动浏览器真实体验与旅程验收并保存截图，完成后执行 `./scripts/e2e-down.sh` 回收端口与临时目录。

**验收前置**: Node.js / pnpm（用于 `apps/im-server`、`packages/product-contracts`、`src/IM/frontend` 测试与构建）；macOS Xcode CLI（用于 `src/IM/ios` `xcodebuild` 编译与 Swift 单元测试，通过 `xcodebuild -version` 检查可用性）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 群聊与私聊逐话题未读模型、跨端契约、Web/Desktop 与 iOS 轻量定位实现 | 无 | — | `apps/im-server/src/`（`threads.ts`, `message-records.ts`, `messaging.ts`, `db.ts` 及测试）；`packages/product-contracts/src/`（`chat.ts`, `client-parity.ts` 及测试）；`src/IM/shared/thread-unread-parity-cases.json`；`src/IM/frontend/src/features/`（`chat/` 含 `conversation-sidebar.tsx`, `personal-agent-entry.tsx`, `message-pane.tsx`, 新建 `conversation-unread-badge.tsx` 与 `thread-unread-jump-pill.tsx`, `chat-workspace-page.tsx`, `hooks/use-global-message-toast.ts`, `notifications/local-unread-feedback.ts`, CSS, i18n 及测试）；`src/IM/ios/NanoIM/Storage/ChatRepository.swift`、`src/IM/ios/NanoIM/Features/Chat/` 与 `src/IM/ios/Tests/`（含共享向量符号链接） | **`[reviewer]`** 1) Web 桌面（1280px）与移动（390px）真实 `--profile daily` 栈上，常规侧栏行与置顶 PA 入口在仅主未读、仅话题未读、双段并存（窄屏不截断溢出）、静音低打扰与全已读下展示准确且不破坏全局未静音汇总；2) 主时间线根消息话题入口在有未读时高亮并显示新回复数，已读或群未关注保持普通样式，新回复到达、读完与取消关注即时更新；3) 屏幕外未读话题浮出对应方向跳转胶囊（不与既有顶部定位条/弹窗冲突），点击可跨页补拉并滚动高亮根消息（不强开面板），支持多话题顺次定位、进入视口自动隐藏、手动收起（未读话题数变更恢复）与失败重试/超限打开兜底；4) 私聊读主时间线不误清私聊话题未读，打开该话题读完后清零，中英文文案完整；5) iOS 端由 G1 代码审查与编译/单测确认模型、SQLite `v10` 持久化、`ChatListView`（含 PA 置顶卡）、`TopicEntryButton`、`ConversationView` 跳转胶囊与 `conversation.read` 实时同步逻辑与 Web 对齐（模拟器真机画面如实列为未实测边界）。<br>**`[worker]`** 1) `apps/im-server` 新增单测覆盖群聊/私聊逐话题未读、逐人回执按 `thread_root_id` 隔离、`publishAgent` `message.completed` 带根标识、取消关注清未读与广播、撤回回滚、`direct-thread-unread-v1` 存量库（含排除系统/外部会话）幂等回填、`listAgentFollowedThreads` 仅含群话题与 `unread-threads` 排序；2) `packages/product-contracts` 与 `src/IM/ios/Tests/ConventionsParityTests.swift` 共跑 `thread-unread-parity-cases.json` 全绿；3) Web `vitest`（含 `PersonalAgentEntry`、静音态、乐观未读与跳转胶囊）、前端 `pnpm build` / `pnpm typecheck`、iOS `xcodebuild build-for-testing` 及 Swift 单测（含 `ChatRepository` v10 往返与 `ChatStore` `conversation.read` 实时更新）、`./scripts/docs-check`、`python3 scripts/check_platform_parity.py` 全部通过；4) 保存 Web 桌面（1280px）与移动（390px）真实栈关键状态截图证据。 |
