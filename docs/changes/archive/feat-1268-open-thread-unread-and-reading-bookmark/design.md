# feat-1268: 打开侧边话题未读收敛与统一阅读书签分隔线 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **Web / Desktop 共享前端（`src/IM/frontend/src/features/chat/`）**：
  - `components/use-thread-scroll.ts`：侧边话题滚动状态机（`following | browsing | jumping`）、未读锚定与已读边界接线。当前 `handleScroll` 在 `following` 态下缺失主聊 `use-message-scroll.ts` 的高度/视口变化守卫与 `lastClientHeight`，内容撑高或输入框变高时会误退 `browsing` 导致后续不自动上报已读；`ResizeObserver` 跟底写回后也未同步触发 `scheduleScrollReadBoundary()`；同时缺少显式关闭时的底部已读补清入口与发送后清旧书签联动。
  - `components/use-message-scroll.ts`：主时间线滚动控制器，需接入上翻/失焦实时新消息触发阅读书签分隔线，以及本人发送后清除旧书签。
  - `components/use-unread-anchor.ts`：主会话与侧边话题共享的首次未读单次定位与分隔线状态机及 `useIncomingUnseenTracker`。当前仅支持进入时单次被动锁定 `firstUnreadMessageId` 且无 `entryUnreadConsumed` 单调位，导致侧边话题每次 refetch 带回临时 `first_unread_message_id` 时在底部实时对话中误插分隔线，也无法在本人发送后真正清除进门未读分隔线或在停留期间上翻/失焦收到新消息时夹单根书签。
  - `components/use-message-read-boundary.ts`：个人已读水位线单调上报。当前 `id === lastReadRef.current` 与 `isRegressingWatermark` 无条件拦截同 ID（群聊流式完成时 `recordThreadDelivery` 对同 `message_id` 补写 `unread=1` 无法重报），且缺少供显式关闭底部侧栏使用的 `ignoreFocus` 补清参数。
  - `components/thread-column.tsx`：侧边话题栏主组件。当前直接把实时 refetch 的 `data.first_unread_message_id` 传给 `useThreadScroll`（未像主聊那样只锁一次首屏初始值），且顶栏关闭/返回与外部 `Escape` 路径未在关闭前触发底部已读补清。
  - `components/message-pane.tsx`、`components/message-bubble.tsx`、`components/thread-unread-jump-pill.tsx`：左主聊天根消息话题入口（`ThreadEntry`）与屏幕外未读话题跳转胶囊。当前两者均不感知 `openThreadId`，打开话题期间仍展示 `· X 条新回复` 与 `1 条未读话题` 胶囊；`MessagePane` 的 `Escape` 处理器直接调用 `closeThread()` 未触发子组件 `ThreadColumn` 的关闭补清。
  - `chat-workspace-page.tsx`、`use-chat-stream.ts`、`use-chat-history.ts`、`hooks/use-global-message-toast.ts`：会话级与全局实时流刷新及左侧会话列表（含常规会话行与置顶 `PersonalAgentEntry`）展示。当前 `conversation.read` 仅在 `cid === conversationIdRef.current` 时 patch 正在 `fetching` 的 `messagesQuery`，未修补已落袋缓存或非当前会话缓存；`useChatStream` 与全局 `useGlobalMessageToast` 两条订阅路径对当前打开的话题均立刻触发 `scheduleChatList(queryClient, true)` 造成会话行瞬闪 `话题 1`；侧栏会话行与置顶 PA 行未按活跃会话权威 `unreadThreads` 扣除当前正打开话题。
- **iOS 原生客户端（`src/IM/ios/NanoIM/Features/Chat/`）**：
  - `ChatUnreadAnchor.swift`：共享状态机 `ChatUnreadAnchorState`，新增 per-visit `entryUnreadConsumed` 单调位、`recordLiveUnreadBookmark(_:)` 与 `clearBookmark()`。
  - `ThreadReplyWindow.swift`：在每次 `applyLive` 同步维护 `latestUnreadCount` 与单调递增的 `unreadRefreshEpoch`（仅当 `page.unread_count ?? 0 > 0` 时递增），与已冻结的 `initialUnreadCount` 分离。
  - `ThreadView.swift`、`ConversationView.swift`：在非贴底（`!followsTail` / `!scrollState.atBottom`）或应用非激活（`phase != .active`）期间收到他人新消息时记录阅读书签；本人所有发送路径（含 `ConversationComposerSection` 普通/纯文本/贴纸发送回传与 `ThreadView` 文本/贴纸发送）均清除旧书签；`ThreadView.threadWatermarkTrigger` 补齐同尾消息 `latestUnreadCount > 0` 时的单次令牌重报（对齐 `ConversationView.swift:1106`）。

### 既有约束

- 遵循 `AGENTS.md` 跨包边界：前端仅使用现有 `@nano/product-contracts` 导出与既有 `/im/v1/conversations/:id/read`（携带 `receipt_message_ids: []`），不新增后端接口或变更数据库 schema。
- 严格保留 `#920`（个人未读与对外逐条可见已读回执解耦）、`#942`（WebKit/WKWebView ResizeObserver 浏览锚点稳定防跳段）、`#947`（进入存在历史未读时仅锚定一次、超屏长未读不进门全清、短未读不强行留白、上翻不被新消息拉走）与 `feat-849`（切换会话返回时保留热缓存秒开与未读话题跳转胶囊）。
- 不改动「群设置盖住话题时清未读」与「图片遮挡下发已读回执」相关既有实现。
- 修补已落袋 `messagesQuery` 缓存时必须保护两个不变量：① 不向已水合的当前会话触发冗余全量 `reset`（防覆盖尚未重拉的实时 WS 主消息）；② 不破坏离开后返回同一会话时的热缓存首次水合，也不通过抬高 `dataUpdatedAt` 污染 `visitUnreadBaselineRef`。

### 可复用能力

- **复用并扩展 `useUnreadAnchor` / `useIncomingUnseenTracker`（`use-unread-anchor.ts`）**：统一承载主聊与话题的书签分隔线生命周期（`entryUnreadConsumed`、`recordLiveBookmark`、`clearBookmark`），不另造第二套分隔线状态机。
- **复用 `use-message-scroll.ts` 的 `following` 高度增长守卫模式**：平移至 `use-thread-scroll.ts`，并在 `ResizeObserver` 同步覆盖 `scrollHeight` 与 `clientHeight` 变化，保持双时间线滚动状态机对称。
- **复用 `ConversationView.swift` 的同尾消息重报模式**：用于 Web `useMessageReadBoundary` 与 iOS `ThreadView`（配 `ThreadReplyWindow.unreadRefreshEpoch`），安全解决群聊流式完成同 ID 新增未读问题。
- **复用 `isViewingConversation` 与 `openThreadId`**：统一贯通 `useChatStream`、`useGlobalMessageToast`、`MessagePane`（`ThreadEntry` / `ThreadUnreadJumpPill`）与 `ChatWorkspacePage`（常规会话行与置顶 `PersonalAgentEntry`）。

### 相关历史

- `feat-1144`（PR `#947`）：建立主会话与侧边话题首次未读单次顶部定位、安静分隔线与话题回到底部胶囊。本单直接承接其状态机并修补侧边话题跟底漂移、左侧重复未读引导及实时书签语义缺口。
- `bugfix-1153`（PR `#942`）：建立主聊与话题 `ResizeObserver` 浏览锚点防跳段机制。本单在补齐 `use-thread-scroll.ts` 跟底保护时严格保持 `browsing` 分支补偿逻辑不变。
- `feat-849` / `bugfix-442`：建立逐话题未读（`unread_threads`、`thread.unread_count`）与跨设备 `conversation.read` 同步；本单在不破坏 `feat-849` 热缓存重入契约的前提下修补已落袋缓存残留。

## 架构总览

本变更为纯客户端状态与交互闭环改进，不引入新的服务端协议或存储表；核心将原先分散在双流订阅者、主聊、侧栏、会话列表与滚动器里的未读/书签判断收敛为同一套清晰职责边界：

```mermaid
flowchart TD
    WS["UserStream WS 事件 (message.* / conversation.read)"] --> Stream["useChatStream (openThreadIdRef)"]
    WS --> Toast["useGlobalMessageToast (isViewingConversation)"]
    Stream -->|"openThread 去抖 / 其他立刷"| List["ConversationSidebar + PersonalAgentEntry (统一侧栏投影)"]
    Toast -->|"viewingConversation+thread 去抖"| List
    Stream -->|"保留 updatedAt 修补全会话 messages 缓存"| History["useChatHistory (已水合跳过 reset, 重入照常水合)"]
    History --> Workspace["ChatWorkspacePage (pendingReadThreadIds 按 rootId 追踪)"]
    Workspace --> List
    Workspace --> MainPane["MessagePane (openThreadId + flushThreadReadOnCloseRef)"]
    MainPane -->|"rootId === openThreadId: 仅摘要"| Entry["ThreadEntry (隐藏未读点/新回复标)"]
    MainPane -->|"过滤 openThreadId 与 pendingReadThreadIds"| Pill["ThreadUnreadJumpPill (仅引导其他未读话题)"]
    MainPane --> ThreadCol["ThreadColumn (锁首屏 initialFirstUnread + 注册关闭补清)"]
    ThreadCol --> ThreadScroll["useThreadScroll (following 高度/视口保护 + 关闭补清)"]
    ThreadScroll --> Anchor["useUnreadAnchor (entryUnreadConsumed + 实时书签 + 发送翻篇)"]
    ThreadScroll --> Boundary["useMessageReadBoundary (unreadRetryToken 重报 + ignoreFocus 关闭补清)"]
    Boundary -->|"onReadThreadMessage(rootId, msgId)"| Workspace
    Workspace -->|"POST /read (receipt_message_ids: [])"| Server["IM Server (markThreadRead)"]
    Server -->|"WS conversation.read"| Stream
```

**Before → After 关键变化**：
- **Before**：`useChatStream` 与 `useGlobalMessageToast` 双路对当前打开话题立即刷列表；`ThreadEntry` / `ThreadUnreadJumpPill` / 侧栏行（含 PA 置顶行）无视 `openThreadId`；`useThreadScroll` 内容或视口变化会误退 `browsing` 导致不发 `POST /read`；群聊流式完成同 ID 新增未读被 `lastReadRef` 拦截；`ThreadColumn` 把每次 refetch 的 `first_unread_message_id` 喂给分隔线导致底部实时聊误插线；主聊与话题在上翻/失焦新来消息时不落阅读书签且本人发送无法清除旧进门分隔线。
- **After**：双流订阅对正打开话题统一去抖，侧栏常规行与 PA 置顶行在渲染层以过滤 `openThreadId` 与在途关闭已读后的 `unreadThreads` 无竞态投影；`MessagePane` 与 `ThreadColumn` 通过统一关闭补清 ref 覆盖 `×`/`←`/`Escape` 路径，且 `ChatWorkspacePage` 按 `rootId` 追踪所有在途话题 `POST /read` 防止快速关闭闪现；`conversation.read` 跨会话安全修补已落袋缓存且不破坏热缓存重入与 `visitUnreadBaselineRef`；Web/Desktop 与 iOS 统一采用带 `entryUnreadConsumed` 单调位的阅读书签状态机。

## 关键决策

### 1. **左侧未读抑制采用「双流去抖 + 权威 `unreadThreads` 统一视图投影 + 在途已读保护」，不篡改服务端真实未读**
- **理由**：按用户确认的方案 A，用户停在旧消息未滑到底即关闭话题 A（或切往话题 B）时，必须立即恢复话题 A 的真实未读并交回主聊提醒。具体分三层闭合：
  1. **双订阅者统一去抖**：`useChatStream`（通过 `openThreadIdRef`）与全局 `useGlobalMessageToast`（通过既有 `isViewingConversation(pathname, search, cid, threadRootId)` 覆盖全部 4 处 `scheduleChatList` 调用）在收到当前正打开话题的事件时，均改为 `scheduleChatList(queryClient, false)`（250ms 去抖），避免列表刷新抢在 `POST /read` 完成前拉回瞬时未读。
  2. **无竞态的侧栏统一投影（覆盖常规会话行与置顶 `PersonalAgentEntry`）**：在 `ChatWorkspacePage` 提供纯投影函数，仅对当前活跃会话且 `historyReady` 且存在 `openThreadId` 或 `pendingReadThreadIds.size > 0` 时生效：以 `visibleUnreadThreads = unreadThreads.filter(t => t.root_message_id !== openThreadId && !pendingReadThreadIds.has(t.root_message_id))` 驱动显示态 `unread_thread_count = visibleUnreadThreads.length`（并按 `main_unread_count` + `visibleUnreadThreads` 的 `unread_count` 之和计算展示 `unread_count`，保持 `main_unread_count` 不变），同时作用于 `ordinaryConversations` 与传给 `PersonalAgentEntry` 的会话对象。这样即使 `GET /conversations` 早于 120ms `listUnreadThreads` 返回也不会为 `openThreadId` 闪现 `话题 1`，且同会话另一未读话题 B 绝不被盲减误隐藏。
  3. **主聊入口、胶囊与在途 `POST /read` 保护**：`MessagePane` 对 `ThreadEntry` 传 `suppressUnread={openThreadId === m.id}`，对 `ThreadUnreadJumpPill` 过滤掉 `openThreadId` 与 `pendingReadThreadIds`；`ChatWorkspacePage` 通过 `onReadThreadMessage(rootId, messageId)` 按 `rootId` 追踪**所有**在途话题 `POST /read`（含自动上报与关闭补清），请求成功由 `conversation.read` / 缓存修补收敛，失败立即释放恢复真实未读。
- **拒绝备选**：打开话题即篡改服务端或删除本地 `unreadThreads`（无法在未滑到底关闭时无损恢复）；仅在 `useChatStream` 单边去抖（会被 `useGlobalMessageToast` 的 `immediate=true` 击穿）。
- **风险**：当用户打开话题 A 期间另一话题 B 刚来新回复、且 `GET /conversations` 比 `threadRefresh`（120ms）早到时，会话行显示话题 B 的 `话题 1` 最多延后约 120ms 随 `unreadThreads` 到达一并亮出；属于可接受的微延迟，换取了零误闪与零误消。

### 2. **`useThreadScroll` 补齐与 `useMessageScroll` 对称的 `following` 高度/视口变化守卫**
- **理由**：`use-thread-scroll.ts:428-467` 缺失 `following` 态高度增长判定与 `lastClientHeight` 是「明明在底部却莫名掉进 browsing 不再自动已读」的直接根因。补齐：
  - 在 `scrollStateRef` 记录 `lastClientHeight`；
  - `handleScroll` 中：当 `pendingProgrammaticScroll` 命中但 `geometryMatches === false` 且 `state.mode === "following"` 时，以及常规 `scroll` 分支中 `state.mode === "following"` 且 `distanceFromBottom > NEAR_BOTTOM_PX` 且 `prevScrollHeight > 0 && (node.scrollHeight !== prevScrollHeight || node.clientHeight < prevClientHeight)` 时，均调用 `writeThreadScrollTop(node, node.scrollHeight)`、`syncScrollUI(0)`、`scheduleScrollReadBoundary()` 并**保持 `following`**；
  - `ResizeObserver` 的 `following` 分支同时检测 `scroller.scrollHeight !== state.lastScrollHeight || scroller.clientHeight !== state.lastClientHeight`（覆盖多行输入或待发附件栏压缩视口高度场景），重贴底后调用 `scheduleScrollReadBoundary()`；
  - 完整保留 `listenForMessageBrowsing` 主动上滑打断与 `#942` `browsing` 分支锚点补偿不变。
- **拒绝备选**：放宽 `NEAR_BOTTOM_PX` 阈值（无法应对超 200px 流式长回复或代码块展开）。

### 3. **显式关闭侧栏时的底部已读补清仅豁免 `hasFocus()`，并通过父子 ref 统一覆盖所有关闭入口**
- **理由**：解决分屏失焦看完右侧后直接点 `×` / 按 `Escape` 关侧栏漏清未读，同时严格守住方案 A（上翻停在旧消息、最新回复未露底边时绝不误清）。
  - `useMessageReadBoundary` 提供 `reportReadBoundary(options?: { ignoreFocus?: boolean })`；
  - `ThreadColumn` 向父组件 `MessagePane` 注册 `flushReadOnClose` 回调 ref（当 `!slot3Superseded` 且非初始锚定抑制态时，调用 `reportReadBoundary({ ignoreFocus: true })`，候选消息仍严格按 `isFollowing() && isAtBottom()` 或 `findBottomEdgeVisibleMessageId` 计算，不越界清零视口下方未读）；
  - `MessagePane` 将 `ThreadColumn` 顶栏关闭/返回按钮、`MessagePane` 的 `Escape` 键处理以及 `use-chat-panels.tsx` 切换任务栏导致的关闭统一收口为先触发 `flushReadOnClose` 再关闭（其中 `ChatWorkspacePage` 通过回调 ref 让 `toggleConversationTasks` 关闭话题前也走同一补清）；
  - 若此时已有同消息的自动 `POST /read` 在途，因决策 1 的 `pendingReadThreadIds` 已按 `rootId` 追踪该在途请求，关闭后同样不会闪现未读跳转胶囊。
- **拒绝备选**：放开平时失焦自动上报已读（违背“离开电脑不误清”原则）。

### 4. **`conversation.read` 跨会话安全修补已落袋 `messagesQuery` 缓存，同时保护热缓存重入与 `visitUnreadBaselineRef`**
- **理由**：解决原方案仅 patch `fetching` 查询导致的缓存残留，同时避免破坏 `feat-849` 热缓存秒开与首拉新鲜度判断：
  1. 在 `use-chat-stream.ts` 处理 `conversation.read`（含 `thread_root_message_id`）时，不再把缓存修补限制在 `cid === conversationIdRef.current`，而是对**任意会话 `cid`** 均通过 `patchPendingChatReads` + 遍历已落袋 `queryClient.getQueryCache().findAll({ queryKey: ["chat", "messages", cid] })` 修补其 `unread_threads` 与对应根消息的 `thread.unread_count`；仅当 `cid === conversationIdRef.current` 时额外派发当前活跃 `streamState`、`setUnreadThreads` 与 `threadRefresh.read`。
  2. 写回已落袋缓存时显式传入 `{ updatedAt: query.state.dataUpdatedAt }`（保留原拉取时间戳不抬高 `dataUpdatedAt`），并将新生成的缓存快照加入共享 `WeakSet<ListMessagesResult>`（`UNREAD_METADATA_PATCHED_PAGES`）。
  3. 在 `use-chat-history.ts` 中：
     - `reset` 副作用仅在**当前会话已完成水合**（`streamState.conversation_id === conversationId && hasMoreHistory !== null`）且 `UNREAD_METADATA_PATCHED_PAGES.has(messagesQuery.data)` 时跳过 `dispatch({ type: "reset", ... })`（仅按需同步 `unreadThreads`）；切走会话再切回时 `hasMoreHistory === null`，**必须照常走 `reset`**，保证热缓存立即秒开渲染且不带旧未读；
     - `initialUnreadAnchor` 锁存副作用在 `UNREAD_METADATA_PATCHED_PAGES.has(messagesQuery.data)` 时直接跳过，结合保留 `updatedAt`，绝不误判陈旧热缓存为“post-entry 新鲜首拉”。
- **拒绝备选**：收到 `conversation.read` 时 `invalidateQueries(["chat", "messages", cid])`（每次读话题重拉整页主消息，开销大且易抖动）；无条件跳过 `WeakSet` 快照的 `reset`（会破坏切回会话时的热缓存秒开）。

### 5. **主会话与侧边话题跨端统一带单调消费位的「阅读书签」状态机（Web / Desktop / iOS）**
- **理由**：将「以下为新消息」分隔线抽象为单一概念——真实阅读断点书签，并彻底杜绝进门未读被 `clearBookmark()` 清除后在下次渲染/评估时复活：
  1. **单调消费位（`entryUnreadConsumed`）**：
     - **Web (`use-unread-anchor.ts`)**：新增按 `scopeKey` 重置的 `entryUnreadConsumedRef`。仅当 `!entryUnreadConsumedRef.current` 时才允许从 `firstUnreadMessageId` 同步首绘或被动锁存分隔线；一旦消费锁存或调用 `clearBookmark()`，立即置 `entryUnreadConsumedRef.current = true`，此后永不再从 `firstUnreadMessageId` 回退或复活旧书签。同时 `ThreadColumn` 仿照 `useChatHistory` 与 iOS `ThreadReplyWindow`，按 `conversation.id + rootId` 仅在首次在线水合时锁存一次 `initialFirstUnreadMessageId`。
     - **iOS (`ChatUnreadAnchor.swift`)**：新增按 `reset(...)` 重置的 `private(set) var entryUnreadConsumed: Bool = false`。仅当 `!entryUnreadConsumed && entryFirstUnreadID == nil` 时在 `evaluate(...)` 中消费 `firstUnreadMessageID` 并置 `entryUnreadConsumed = true`（若 `serverHydrated && firstUnreadMessageID == nil` 同样置 `entryUnreadConsumed = true`）。调用 `clearBookmark()` 时同时置 `entryUnreadConsumed = true` 与 `entryFirstUnreadID = nil`，确保即便 `phase == .anchored`，后续 `evaluate` 绝不会把旧 `firstUnreadMessageID` 写回。
  2. **实时断点夹单根书签**：
     - **Web**：`useIncomingUnseenTracker` 回调扩展为 `(incomingCount, firstIncomingId)`；在 `useMessageScroll` 与 `useThreadScroll` 中，当收到新到达的非本人/非系统消息且当前处于 `mode !== "following"` **或** `!isForegroundAndFocused()` 时，调用 `unreadAnchor.recordLiveBookmark(firstIncomingId)`（仅当前无书签时落线，绝不叠线、不抢滚）；若聚焦且 `mode === "following"`，绝不落线。
     - **iOS**：`ConversationView` 在新到达他人/助手消息且 `!scrollState.atBottom || phase != .active` 时（与决定胶囊显示的 `scrollState.showLatest` 解耦）调用 `unreadAnchor.recordLiveUnreadBookmark(firstAdded.id)`；`ThreadView` 在 `!followsTail || phase != .active` 时调用 `unreadAnchor.recordLiveUnreadBookmark(firstAdded.id)`。
  3. **本人发送全路径翻篇**：
     - **Web**：主聊发送（`useMessageScroll` `forceSendFollow` 与普通/贴纸发送）与话题发送（`ThreadColumn` `send` / `sendSticker` / `appendReply` 触发 `forceFollowTail`）均调用 `unreadAnchor.clearBookmark()`。
     - **iOS**：`ConversationComposerSection` 新增 `onDidEnqueueSend: () -> Void` 回调接入普通发送、纯文本降级发送与贴纸发送，由 `ConversationView` 调用 `unreadAnchor.clearBookmark()`；`ThreadView` 在 `send()` 与 `enqueueThreadStickerSend` 均调用 `unreadAnchor.clearBookmark()`。
- **拒绝备选**：仅靠置空 `latchedDividerId` 而不加 `entryUnreadConsumed`（进门未读会在下一次渲染或 `evaluate` 时立即复活）。

### 6. **同 `message_id` 群聊流式完成新增未读的安全令牌重报（Web + iOS 对齐）**
- **理由**：
  - **Web (`use-message-read-boundary.ts` + `thread-column.tsx`)**：`ThreadColumn` 仅在 `data.unread_count > 0` 时生成稳定令牌 `unreadRetryToken = "${latest.dataUpdatedAt}:${data.unread_count}"`（否则为 `null`）传给 `useThreadScroll` → `useMessageReadBoundary`。在 `useMessageReadBoundary` 内维护 `lastRetriedTokenRef`：当 `id === lastReadRef.current` 且 `unreadRetryToken !== null && unreadRetryToken !== lastRetriedTokenRef.current` 时，放行等值检查（同时绕过 `isRegressingWatermark` 的 `prevId === nextId` 短路），立即记录 `lastRetriedTokenRef.current = unreadRetryToken` 并允许重发一次 `POST /read`；将 `unreadRetryToken` 加入触发 `useEffect` 依赖数组。单令牌最多重试一次，永不死循环。
  - **iOS (`ThreadReplyWindow.swift` + `ThreadView.swift`)**：`ThreadReplyWindow` 在每次 `applyLive` 同步更新 `latestUnreadCount`（`page.unread_count ?? 0`），当 `latestUnreadCount > 0` 时递增单调 `unreadRefreshEpoch`；`ThreadView.threadWatermarkTrigger` 在 `candidate == lastWatermarkMessageID && followsTail && window.latestUnreadCount > 0 && lastRetriedUnreadEpoch != window.unreadRefreshEpoch` 时允许重报一次，并在派发前锁存 `lastRetriedUnreadEpoch = window.unreadRefreshEpoch`。

## 接口与数据流

本单**不改变任何 HTTP/WS 协议 schema 或服务端表结构**，模块接口调整清单如下：

1. **`use-unread-anchor.ts`**：
   - `useUnreadAnchor` 新增 `recordLiveBookmark(firstIncomingId: string): void` 与 `clearBookmark(): void`，内部增加 per-visit `entryUnreadConsumedRef`。
   - `useIncomingUnseenTracker` 的 `onIncoming` 回调签名扩展为 `(count: number, firstIncomingId: string | null) => void`。
2. **`use-message-read-boundary.ts`**：
   - `reportReadBoundary(options?: { ignoreFocus?: boolean }): void`。
   - 入参新增 `unreadRetryToken?: string | null`，纳入 `useEffect` 依赖并在同 ID 新令牌时放行 `id === lastReadRef.current` 与 `isRegressingWatermark` 等值检查。
3. **`thread-column.tsx` / `use-thread-scroll.ts` / `message-pane.tsx` / `message-bubble.tsx` / `thread-unread-jump-pill.tsx`**：
   - `ThreadColumn` 新增 `registerFlushReadOnClose?(fn: (() => void) | null): void`、`onRead?(id: string): void | Promise<boolean | void>`（由 `MessagePane` 绑定当前 `openThreadId` 后转为 `onReadThreadMessage(openThreadId, id)`）；内部锁存首屏 `initialFirstUnreadMessageId` 并计算 `unreadRetryToken`。
   - `MessagePane` 新增 `onReadThreadMessage?(rootId: string, messageId: string): void | Promise<boolean | void>`、`pendingReadThreadIds?: ReadonlySet<string>`、`registerFlushThreadReadOnClose?(fn: (() => void) | null): void`；向 `ThreadEntry` 传 `suppressUnread={openThreadId === m.id}`；向 `ThreadUnreadJumpPill` 传过滤掉 `openThreadId` 与 `pendingReadThreadIds` 后的 `unreadThreads`；统一 `requestCloseThread()` 覆盖 `ThreadColumn` 关闭按钮与 `MessagePane` `Escape` 键。
4. **`chat-workspace-page.tsx` / `use-chat-stream.ts` / `use-chat-history.ts` / `hooks/use-global-message-toast.ts`**：
   - `ChatWorkspacePage` 持有 `openThreadId`（单一权威来源：`threadLocator` 与 `MessagePane` 回调同步）与 `openThreadIdRef`、`pendingReadThreadIds` 与 `flushThreadReadOnCloseRef`（在 `toggleConversationTasks` 关闭话题前也调用）；将统一侧栏投影同时应用于 `ordinaryConversations` 与 `PersonalAgentEntry`。
   - `useChatStream` 接收 `openThreadIdRef: RefObject<string | null>`，对 `threadRoot === openThreadIdRef.current` 使用 `scheduleChatList(queryClient, false)`；对任意会话 `conversation.read` 使用保留 `updatedAt` + `WeakSet` 标记修补已落袋 `messagesQuery` 缓存。
   - `useGlobalMessageToast` 在 `viewingConversation && threadRootId` 时全部改为 `scheduleChatList(queryClient, false)`。
5. **iOS (`ChatUnreadAnchor.swift` / `ThreadReplyWindow.swift` / `ThreadView.swift` / `ConversationView.swift`)**：
   - `ChatUnreadAnchorState` 新增 `entryUnreadConsumed`、`recordLiveUnreadBookmark(_:)`、`clearBookmark()`。
   - `ThreadReplyWindow` 新增 `latestUnreadCount`、`unreadRefreshEpoch`。
   - `ConversationComposerSection` 新增 `onDidEnqueueSend: () -> Void` 回调接入普通/纯文本/贴纸发送。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | `src/IM/frontend/src/features/chat/` 承担核心前端源码实现；通过 Vitest 单元/集成测试、`pnpm run build` 及隔离真栈（`e2e-up.sh`）Playwright 实测与关键旅程录屏验证 |
| `Desktop (macOS)` | `shared` | 桌面端主窗口直接加载共享 `src/IM/frontend` 产物，无原生宿主桥接变更；随 Web 前端验证同步覆盖 |
| `Desktop (Windows)` | `shared` | 桌面端主窗口直接加载共享 `src/IM/frontend` 产物，无 Windows 专属宿主变更；随 Web 前端验证同步覆盖 |
| `iOS` | `native-sync` | 同步 `ChatUnreadAnchor.swift`、`ThreadReplyWindow.swift`、`ThreadView.swift`、`ConversationView.swift` 的统一阅读书签分隔线（含 `entryUnreadConsumed`、上翻/非激活落线、全路径发送翻篇）与话题同尾消息新未读重报（iPhone 为单栏推入话题，无双栏同屏主聊重复提示问题）；通过 Xcode `ChatUnreadAnchorTests` 等原生单测验证 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 纯客户端聊天阅读状态机与界面投影变更，不涉及 Node 运行时、Gateway 中继或 CLI 协议 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1（代码正确性 + 契约校对 + 前端与多端体验审查） | 1. Web/Desktop 侧边话题打开期间左主聊静默摘要、关后不再引导、方案 A 停旧消息保留未读、底部增高/视口缩窄防误退 `browsing`、显式关闭（`×`/`Escape`/切任务栏）补清底部已读且在途无闪现、群聊同 ID 新未读重报、跨会话已落袋缓存修补不破坏热缓存秒开与 `visitUnreadBaselineRef` 是否全部闭环；2. Web/Desktop 与 iOS 统一「阅读书签」分隔线（含 `entryUnreadConsumed` 防复活）是否满足聚焦贴底不插线、上翻/失焦单根书签、全路径发送翻篇；3. `web-chat-ux.md` 与 `ios-client.md` delta-spec 是否与最终实现严格一致 | `change-code-review` + `frontend-experience-review`（M1 实施冻结后单次联合独立审查） | 审查最终 diff、前端 Vitest 回归套件（含集成测试）、`pnpm run build`、iOS Xcode `ChatUnreadAnchorTests` 原生单测、以及在隔离运行栈（`e2e-up.sh`）上通过无头 Playwright 实测真实分屏交互的截屏与关键旅程录屏 |

**关键旅程录屏**: 需要录制。在 M1 最终受审版本的隔离真栈（`e2e-up.sh`）同一无头 Playwright 现场，以桌面宽屏视口（`1440×900`）录制 1 条紧凑的 Web 关键交互旅程（覆盖：① 打开侧边话题停在底部收到实时增高新回复——左侧主聊仅更新摘要、会话行不瞬闪 `话题 1`、右侧不误插分隔线；② 关闭侧栏并滚动主聊天使根消息离屏——无未读话题跳转胶囊弹出；③ 再次打开话题并上翻看旧消息，收到新回复——不抢滚、右侧夹单根「以下为新消息」与 `↓ 1 条新消息`、左侧保持安静，未滑到底直接关侧栏后滚动主聊恢复方案 A 引导；④ 滑到底并本人发送回复——旧书签分隔线自然清除），保存至 `~/.cache/nano-evidence/journeys/feat-1268-open-thread-unread-and-reading-bookmark/`，自看一遍确认无误后在最终交付回复中附路径与章节说明（不写入 PR 正文，不替代独立审查观察）。

## 契约层增量 (delta-spec)

- `im/web-chat-ux`: [specs/im/web-chat-ux.md](specs/im/web-chat-ux.md)（MODIFIED：`Web IM 区分展示话题未读并提供聊天内快速定位` 与 `Web 与共用前端的桌面端在主会话与侧边话题统一首次未读单次定位、未读分隔线并补齐话题回到底部`）
- `im/ios-client`: [specs/im/ios-client.md](specs/im/ios-client.md)（MODIFIED：`iPhone 主会话与侧边话题同步首次未读单次定位、未读分隔线与话题回到底部胶囊`）
- `im/conversations-messages`: `no spec delta`（后端未读存储、`first_unread_message_id` 计算与 `/read` `receipt_message_ids: []` 解耦语义均无变化）

## 风险与回退

- **风险 1**：关闭底部侧栏时的在途 `pendingReadThreadIds` 抑制若在网络失败时未释放，可能隐藏真实未读。**缓解**：严格绑定 `onReadThreadMessage(rootId, messageId)` Promise 的 `finally` 生命周期，请求失败立释并恢复真实未读展示。
- **风险 2**：`use-thread-scroll.ts` 补齐 `following` 高度/视口变化守卫时，需确保不会干扰用户主动上滑手势（`wheel` / `touch` / `scrollbar` / `ArrowUp`）立即打断为 `browsing`。**缓解**：`listenForMessageBrowsing` 仍同步将 `mode` 切至 `browsing`，守卫仅在 `mode === "following"` 时生效。
- **风险 3**：`conversation.read` 修补已落袋 `messagesQuery` 缓存时误跳过热缓存重入水合或污染 `visitUnreadBaselineRef`。**缓解**：写入缓存显式保留原 `dataUpdatedAt`，`use-chat-history.ts` 仅在当前会话已水合（`streamState.conversation_id === conversationId && hasMoreHistory !== null`）时跳过 `reset`，且 `initialUnreadAnchor` 副作用忽略 `WeakSet` 标记快照。
- **回退方案**：纯客户端前端与 iOS 视图状态变更，无数据迁移与协议破坏，直接 revert PR 即可零副作用回退。

## 一次性部署迁移

无。

## Runbook for Reviewer

本单仅改动 Web/Desktop 共享前端（`src/IM/frontend`）与 iOS 原生 Swift 视图/状态机（`src/IM/ios`），不修改后端常驻服务代码；如需在隔离真实 IM 栈中通过无头浏览器走查 Web 交互与核验录屏，按本仓标准隔离脚本启停（绝不触碰本机生产配置与正在使用的 Mac 前台窗口）：

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM Server + Frontend，仅按需走查 Web 交互时使用） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh` | 读取 `.e2e-runtime/` 输出的隔离 URL 并检查 `/healthz` 返回 `200` |

**Review 驱动方式**:
- Web/Desktop 前端：`cd src/IM/frontend && pnpm test -- --run src/features/chat/components/thread-unread-anchor.test.tsx src/features/chat/components/unread-anchor.test.tsx src/features/chat/components/thread-unread-navigation.test.tsx src/features/chat/chat-workspace.integration.test.tsx` + 新增专项回归测试 + `pnpm run build`；结合隔离无头 Playwright 实测与关键旅程录屏核验。
- iOS：`NANO_IOS_SIMULATOR_ID=<udid> NANO_IOS_BUILD_ROOT=/tmp/nano-ios-build-feat1268 ./src/IM/ios/scripts/build.sh unit-test`（覆盖 `NanoIMTests/ChatUnreadAnchorTests` 及相关聊天测试）。
- 文档与五端契约：`./scripts/docs-check` 与 `python3 scripts/check_platform_parity.py`（环境具备 PyYAML 的 Python 解释器）。

**验收前置**: 无额外外部凭据或外部账号前置；仅需本机 Node/pnpm、Playwright 无头浏览器及 Xcode iOS Simulator 工具链。

## Milestones

单 Milestone 交付：所有改动围绕同一套「打开话题未读收敛 + 统一阅读书签」状态机展开，Web/Desktop 与 iOS 改动紧耦合且共享同一验收口径，无需人为拆分。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 打开侧边话题未读收敛与跨端统一阅读书签分隔线 | 无 | A | `src/IM/frontend/src/features/chat/`（`use-thread-scroll.ts`、`use-message-scroll.ts`、`use-unread-anchor.ts`、`use-message-read-boundary.ts`、`thread-column.tsx`、`message-pane.tsx`、`message-bubble.tsx`、`thread-unread-jump-pill.tsx`、`chat-workspace-page.tsx`、`use-chat-stream.ts`、`use-chat-history.ts`、`use-chat-panels.tsx`、`hooks/use-global-message-toast.ts` 及配套测试）、`src/IM/ios/NanoIM/Features/Chat/`（`ChatUnreadAnchor.swift`、`ThreadReplyWindow.swift`、`ThreadView.swift`、`ConversationView.swift`）及 `src/IM/ios/Tests/ChatUnreadAnchorTests.swift` | `[reviewer]` 1. 右侧话题打开且在底部实时收到新回复（含内容增高、视口缩窄、群聊流式完成补 `@`）时，左主聊仅安静更新回复数与摘要、不标未读/不弹胶囊、常规会话行与置顶 PA 行均不瞬闪 `话题 1`，关闭侧栏滚主聊后不再引导；2. 侧栏上翻看旧消息收到新回复时，打开期间左主聊与会话行不重复催促，未滑到底即关闭或切其他话题按方案 A 保留未读并交回主聊提醒；3. 同会话其他未读话题 B 的提醒、侧栏计数与跳转不受影响；4. 分屏失焦看完底部新回复直接点 `×` / 按 `Escape` / 切任务栏关闭侧栏可补清底部可见已读且无瞬闪，停在旧消息时不误清；5. Web/Desktop 与 iOS 主会话及侧边话题均满足聚焦贴底实时聊不误插分隔线、上翻或失焦/非激活新消息夹单根书签且不抢滚、本人全路径发送新消息后旧书签（含进门未读分隔线）彻底翻篇不复活。<br>`[worker]` 1. 复现红测覆盖高度/视口变化防误退 `browsing`、双流去抖与常规/PA 侧栏投影（含话题 B 共存）、方案 A 关闭恢复未读、失焦关闭（`×`/`Escape`）补清与在途 `POST /read` 无闪现、群聊同 ID 新未读重报、跨会话已落袋缓存修补且不破坏热缓存秒开与 `visitUnreadBaselineRef`、以及 Web/iOS 主聊与话题统一阅读书签（含 `entryUnreadConsumed` 防复活与全路径发送翻篇）；2. Web 前端相关 Vitest 与 `pnpm run build` 全绿；3. iOS `ChatUnreadAnchorTests` 通过且无编译错误；4. 在隔离栈（`e2e-up.sh`）完成无头 Playwright 真实分屏交互验证并产出关键旅程录屏，回收临时隔离栈，`scripts/docs_check.py` 与 `scripts/check_platform_parity.py` 通过。 |
