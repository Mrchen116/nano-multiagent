# bugfix-998 · iPhone 原生话题结构化缓存与首屏稳定渲染设计

> 对齐 [incident.md](incident.md)，基线 `6da7a9427`（`origin/develop`）。已吸收 Gate 2 Round 1 全部 6 项审查意见（R1-C1~C3、R1-W1~W3）与用户确认的不保留 `v11` 文本后向兼容决策。

## 现状分析

- `src/IM/ios/NanoIM/Storage/CachedThreadReply.swift` 仅定义 4 字段纯文本投影 `CachedThreadReply(id, senderName, text, createdAt)`，写入时用 `MarkdownContent.copy` 剥离全部格式并丢弃发送者身份、引用、附件元数据、OpenUI 与任务卡引用。
- `src/IM/ios/NanoIM/Storage/ChatRepository.swift` 的 `v11_thread_reply_text` 仅存该纯文本表；而主聊天 `messages` 表与 `task_card_cache` 表已具备完整的分区隔离、`NSFileProtectionCompleteUntilFirstUserAuthentication`、撤权级联删除、丢弃、执行清理修订栅栏与缓存容量控制。
- `src/IM/ios/NanoIM/Features/Chat/ThreadView.swift` 在 `window.root == nil` 时无条件渲染裸 `VStack` 纯文本、隐藏底部输入框，并在收到 `window.root` 时用 `.id(window.root != nil)` 销毁重建整棵 `LazyVStack`，造成剧烈闪屏与视口位移。
- `src/IM/ios/NanoIM/Features/Chat/ChatStore.swift` 不保存进程内近期话题快照，每次离开并重进同一话题都必须重新冷启动等待网络。

## 架构总览

将 iOS 话题缓存从“残缺离线纯文本投影”升级为**单一结构化展示缓存**（内存 LRU + GRDB `v13` 磁盘持久化共享同一净化模型 `CachedThreadWindow`），与在线分页共用同一条 `ChatMessageView` 渲染通道：

### 1. 净化展示模型（`CachedThreadReply.swift`）

- `CachedInteractiveCardSummary: Codable, Sendable, Equatable`：
  - 字段：`format: String`、`catalog_version: String`、`title: String?`、`read_only: Bool?`、`superseded_by: String?`。
  - **静态标题提取规则**：仅在写入缓存时以只读正则 `\b(?:Title|CardHeader|Heading)\(\s*"([^"\n\\]{1,120})"` 从 `MessageInteractive.source` 静态提取标题；若命中内容包含 `data:` 协议头则丢弃为 `nil`，长度上界 120 字符；提取失败为 `nil` 时界面回退本地化文案 `L("交互卡片", "Interactive card")`。**绝不持久化原始 `source` 或任何 `/interaction-state` 私密草稿状态。**
- `CachedThreadMessage: Codable, Sendable, Equatable, Identifiable`：
  - **准入过滤**：
    - 回复消息：`message.system_notice == nil` 且 `((sender_type == "agent" && delivery_status == "completed") || (sender_type == "user" && ["sent", "completed", "pending"].contains(delivery_status)))`（过滤 `running`/`failed` 回复，防止离线冻结实时计时器或瞬态失败重试按钮）。
    - 根消息：允许已确认可读的根消息，净化时**强制剥离 `root.thread`**（防止 `latest_preview` 残留后续被丢弃回复的片段），回复总数由 `thread_window_cache.reply_count` 独立维护。
  - **保留的展示字段**：`id`、`conversation_id`、`thread_root_message_id`、`created_at`、`delivery_status`、`client_idempotency_key`、`sender`（完整 `ActorRef` 身份、角色与头像版本）、`sender_user_id`、`sender_type`、`pa_agent_id`、`delegation`、保留原始 Markdown 的 `content`（仅剥离内联 `data:[^\s,]*,...` 媒体字节并设 64 KB UTF-8 上界）、`reply_to`（含引用发送者、去 `data:` 的正文摘要与附件元数据）、`attachments`（仅元数据，剔除 `data:` URL，零媒体字节）、`task_cards`（`[TaskCardRef]`，摘要复用既有 `task_card_cache`）、`interactive_summary: CachedInteractiveCardSummary?`。
  - **显式剔除字段（绝不入库也不入内存缓存）**：`tool_calls`、`thinking`、`background_returns`、`reply_process`、`process_summary`、`permission_requests`、`event_source_proposals`、`credential_requests`、`receipts`、`receipts_requested`、`token_usage`、`elapsed_ms`、`interaction_reply`、`agent_handling`、`kernel_message_id`、`thread`、原始 `interactive.source`、任何媒体二进制字节。
  - 提供 `toDisplayMessage() -> ChatMessage` 供 `ChatMessageView` 直接消费（其中 `interactive` 恒为 `nil`，交互卡片信息经 `cachedInteractiveSummary` 显式传入）。
- `CachedThreadWindow: Sendable, Equatable`：
  - 字段：`root: CachedThreadMessage?`、`replies: [CachedThreadMessage]`、`replyCount: Int?`。

### 2. GRDB `v13_thread_reply_cache` 存储层（`ChatRepository.swift`）

- 迁移 `v13_thread_reply_cache`（幂等 DDL，不保留 `v11` 旧表，用户已明确 iOS 未正式上线无需兼容旧纯文本缓存，其他表如 `messages`/`drafts`/`pending_sends`/`task_card_cache` 原封不动）：
  ```sql
  DROP TABLE IF EXISTS thread_reply_text;
  CREATE TABLE IF NOT EXISTS thread_window_cache(
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      root_id TEXT NOT NULL,
      root_payload_json TEXT,
      reply_count INTEGER,
      updated_seq INTEGER NOT NULL,
      PRIMARY KEY(conversation_id, root_id));
  CREATE TABLE IF NOT EXISTS thread_reply_cache(
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      root_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY(conversation_id, root_id, message_id),
      FOREIGN KEY(conversation_id, root_id) REFERENCES thread_window_cache(conversation_id, root_id) ON DELETE CASCADE);
  CREATE INDEX IF NOT EXISTS thread_reply_cache_order ON thread_reply_cache(conversation_id, root_id, position);
  ```
- `schema.version` 升级为 `'13'`。
- **单调序列与容量淘汰**：`updated_seq` 在事务内按 `SELECT COALESCE(MAX(updated_seq), 0) + 1 FROM thread_window_cache` 生成（避免快速连写时时间戳打平）；单窗仅保留 `replies.suffix(15)`；全局保留最近 64 个窗口，删除超出部分 `thread_window_cache` 行并通过复合外键 `ON DELETE CASCADE` 原子级联删除子回复，杜绝孤儿行。
- **保持主线入口离线可点**：`saveThreadWindow` 保留 `UPDATE messages SET payload_json=json_set(payload_json,'$.thread.reply_count',?) WHERE id=? AND conversation_id=?`，确保主时间线 `TopicEntryButton` 离线可进入。
- **全路径清理与写入栅栏**：
  - `saveThreadWindow` 校验 `validate(context)`、`cleanupRevision`、`!isRevoked`、活跃成员（`dissolved_at IS NULL AND coalesce(is_observer,0)=0 AND is_member`）以及 `!discarded.contains(rootID)`，逐条过滤 `discarded`。
  - `applyEvent("message.discarded")` 同时清理 `thread_window_cache`（匹配 `root_id`）与 `thread_reply_cache`（匹配 `root_id` 或 `message_id`）并推进 `snapshot_seq`。
  - `applyExecutionCleanup`、`upsertConversation`（非成员/观察者/已解散降级）、`clearThreadReplies`、`reset()`、`clearRows(_:)`、`revokeRows`（`conversations` 级联）与 `purge()` 全部清理两张表。

### 3. 进程内有界内存缓存与全路径失效（`ChatStore.swift`）

- 新增 `private var recentThreadWindows: [String: CachedThreadMemoryEntry]`（上限 16 个话题 LRU，键为 `threadScopeKey(conversationID, rootID)`），保存的也是**同一份净化后的 `CachedThreadWindow`** + `cleanupRevision: Int` + `accessGeneration: UUID`。
- **统一模型避免泄漏**：因内存与磁盘均使用 `CachedThreadWindow`，未获服务端确认前绝不会挂载触发 `/interaction-state` 的活 `InteractiveCardView`，也不会暴露 `permission_requests`/`credential_requests`/`tool_calls` 或 `next_before` 游标。
- **写入准入与游标保护**：
  - `readThreadPage` 仅在满足 `before == nil && (fromCursor == nil || page.replies.count >= 15)` 时更新内存与磁盘缓存（防止 `.retained(from: lower)` 增量页截断覆盖原有 15 条完整窗口；始终截取 `.suffix(15)`）。
  - 写入内存缓存前强制校验该会话为当前活跃成员、未解散且非观察者（与磁盘写入同口径）。
- **同步读取守卫 (`inMemoryThreadWindow`)**：因供 `ThreadView.init` 同步首绘，显式检查 `!cleanupBlocked && !connection.requiresSignOut && !checkingAccess.contains(cid) && !revokedChats.contains(cid) && !discarded.contains(rootID) && !unavailableThreadRoots.contains(rootID)`、会话活跃成员/非观察者/未解散资格、`cleanupRevision` 与 `threadAccessGeneration` 匹配，并实时过滤 `discarded` 内的回复 ID。
- **完整失效钩子**：在以下全部 `ChatStore` 变更路径立即清理对应或全部 `recentThreadWindows`：
  1. `clearConversationState(_:)`（覆盖 `applySnapshot` 缺席撤权与 `revokeConversation`）；
  2. `observeExecutionCleanup(_:revision:)`；
  3. `verifyAccess(_:)`（进入 `checkingAccess`）；
  4. `resetProjection()`（退出/切号/切服）；
  5. `bind(storage:)`（存储分区变更/降级）；
  6. `consume(_:)` 收到 `message.discarded`（若丢弃根则删整窗，若丢弃回复则原地剔除该条）；
  7. `readThreadPage` 捕获 `isThreadUnavailable`；
  8. `drainScope` 捕获 `isThreadUnavailable`（同时清理 `recentThreadWindows` 与异步调用 `repository.clearThreadReplies`）；
  9. `applySnapshot` / `reconcileNetwork` / `applyConversationList` / `persistConversation` 检测到会话变为非成员、观察者或已解散时。

### 4. 统一无闪烁视图层（`ThreadView.swift` + `ChatMessageView.swift`）

- **`ChatMessageView.swift` 扩展**：
  - 新增可选参数 `var cachedInteractiveSummary: CachedInteractiveCardSummary? = nil` 与 `var isOffline = false`。
  - `intelligentUI` 判定更新为：`message.interactive?.catalog_version == "nano-iui-1" || cachedInteractiveSummary?.catalog_version == "nano-iui-1"`，保证缓存态与在线态布局宽度与无气泡风格一致（不发生灰气泡→全宽无框跳变）。
  - 当 `message.interactive == nil && cachedInteractiveSummary != nil` 时，渲染冷静的非可执行 `CachedInteractiveCardPlaceholderView`（展示提取的标题如 `PA 怎么管理设置` 及状态文案：离线时“离线缓存预览 · 联网后可交互”，在线同步中“正在载入交互卡片…”），并在其下方**正常渲染 `message.attachments`**（图片缩略图栅格与文件列表）及 `task_cards`。
- **`ThreadView.swift` 生命周期与单一渲染通道**：
  - 保持 `cachedWindow: CachedThreadWindow?` 与 `window: ThreadReplyWindow` 严格分离（`window.root != nil` 仅代表服务端已确认的在线页，绝不污染 `ThreadReplyWindow` 游标与范围）。
  - 自定义 `init` 同步初始化：`_acceptedCleanup = State(initialValue: store.threadCleanupRevision(conversation.id))`、`_cachedWindow = State(initialValue: initialCached)`、`_cacheChecked = State(initialValue: initialCached != nil)`，消除首帧 `acceptedCleanup == nil` 造成的空白闪帧。
  - 删除原 `else` 分支里的裸文本 `VStack` 与 `.id(window.root != nil)` 整树重建键；单一按页有界 `VStack`（搭配 `InteractiveCardPresentations` 视口准入管理）始终通过 `row(message, showTimestamp: ..., cachedInteractiveSummary: ...)` 渲染，规避 iOS `LazyVStack` 动态高度回收循环，并通过 `onScrollGeometryChange(contentHeight, visibleHeight)` 与 `readEarlier()` 锚点保持尾随贴底及前翻读点稳定。
  - **展示源推导**：
    - `displayRoot`: `window.root ?? cachedWindow?.root?.toDisplayMessage() ?? store.timelines[conversation.id]?.first(where: { $0.message?.id == root.id })?.message ?? root`
    - `displayReplies`: `window.root != nil ? items : cachedDisplayReplies`（实时过滤 `discarded`）
    - `visibleMessages`: `[displayRoot] + displayReplies`（供 `\.avatarDirectory` 与 `.chatWorkContacts` 使用，首帧即就绪不闪头像）
    - `tailOptimistic`: 移除 `window.root != nil` 门禁，基于 `displayReplies` 过滤已确认消息，确保离线发送与冷启动恢复的失败/待发送乐观气泡始终可见；收到 `liveThreadConfirmationSeq` 且 `window.root == nil` 时同步合入 `cachedWindow` 展示列表防丢失。
  - **权限与动作诚实拆分**：
    - `canCompose`: `!unavailable && acceptedCleanup == cleanup && liveConversation.can_write != false && liveConversation.dissolved_at == nil && liveConversation.is_observer != true && liveConversation.is_member != false` —— 决定底部 `composer` 与乐观发送资格，首帧稳定显示不造成 108 pt 底栏跳动（如服务端后续确认话题已删除，既有 `unavailableThreadRoots` 与发件箱清理照常接管）。
    - `isConfirmedLive`: `confirmed && window.root != nil && !unavailable && acceptedCleanup == cleanup` —— 严格控制 `Follow` 顶栏按钮、`markRead` 上报、`Earlier replies` (`window.nextBefore`)、`targetReply` 跨页定位与 `ChatMessageView.readOnly`（未确认时 `readOnly = true`）。
  - **引用跳转 (`locate(_:)`)、错误横幅与回底按钮**：
    - `locate(_ id)` 若目标已在 `displayRoot`/`displayReplies` 中直接原位滚动高亮；若未在当前缓存中且 `!isConfirmedLive`，给出温和提示 `L("更早的原文需要联网后查看。", "Connect to load an earlier quoted reply.")` 而非误报“找不到这条原文”。
    - 当 `cachedWindow != nil && window.root == nil` 且处于离线/本地态（`isOfflineLike`）时，抑制顶部红色 `ErrorNotice` 横幅以免挤动视口；若处于在线态发生单次请求超时/失败，保留顶部 `ErrorNotice` 与 `Retry` 按钮以便恢复，并将未加载态的缓存卡片占位切回冷静预览文案。
    - `load()` 使用 cancellation-safe 的 `latestLoadToken` 追踪在途加载，避免在 `.localOnly` 初始握手期间提前闪出空缓存提示；若网络在加载中恢复（`isOfflineLike: true -> false`），通过 `pendingReconnectRefresh` 在失败路径自动补刷，不中断健康的在途请求。
    - 悬浮回底按钮与 `Tail` 监听统一使用 `tailOptimistic.last?.key ?? displayReplies.last?.id`。
  - **无可用缓存时的稳定加载态**：
    - 始终以正常 `ChatMessageView` 渲染 `displayRoot`，若回复数已知展示 `N replies` 分隔线，下方展示居中稳定加载态 `ProgressView(L("正在加载回复…", "Loading replies…"))`；仅当 `!loadingLatest && cacheChecked && (error != nil || isOfflineLike)` 时显示明确的离线空缓存文案 `L("这个话题还没有已缓存的回复。", "No replies have been saved on this device.")`。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | Web 浏览器端无原生 GRDB 话题离线缓存，话题始终使用 React Query 正常消息组件，不在本单范围 |
| Desktop (macOS) | platform-exempt | 桌面端已由 PR #777（`refactor-991-desktop-history`）单独维护独立 Rust/WebView 已读文字架构；用户已明确本单仅改 iPhone 原生、不动电脑端 |
| Desktop (Windows) | platform-exempt | 同 macOS Desktop，本单不触及桌面宿主或共享前端 |
| iOS | native-sync | 原生 SwiftUI `CachedThreadReply` / `ChatRepository` `v13` / `ChatStore` / `ThreadView` / `ChatMessageView` 源码改动 + 原生单测 + 隔离 iPhone 模拟器全旅程与前后截图对照 |
| Node (macOS / Windows / Linux) | platform-exempt | 节点运行时与 Gateway 不参与 iOS 本地话题缓存与渲染 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 代码与架构一致 | `v13` 迁移、字段净化、内存/磁盘隔离栅栏、撤权/丢弃/清理与单测是否完整闭环 | change-code-review（实施后 Gate 4） | 审查完整 diff、`specs/im/ios-client.md` 归并一致性、`NanoIMTests` 单测结果与 `docs-check` / `check_platform_parity` |
| 前端体验与产品旅程 | 首次进入（无缓存稳定加载）、再次进入（有缓存直接正常首绘与原位补齐）、离线重开（完整结构展示且卡片/动作诚实只读）是否消除裸文本闪现与视口大跳 | frontend-experience-review + product-journey-review（实施后 Gate 4） | 独立隔离 iPhone 17 Pro (iOS 26.4) 模拟器 + 隔离合成 IM 服务，留存修复前后对比截图、几何位移坐标与断网恢复实证 |

## 契约层增量 (delta-spec)

见 [specs/im/ios-client.md](specs/im/ios-client.md)（`MODIFIED Requirements: iPhone 优先读取话题文字并可离线重开`）。不涉及 `packages/product-contracts/`、随包内置 Skills 或离线评测底座。

## 风险与回退

- **风险 1**：旧 `v11` 数据库升级后在完全断网且从未在线打开过的情况下，旧纯文本缓存不再保留。缓解：用户已明确同意 iOS 未正式上线无需后向兼容，且升级不影响 `messages`/`drafts`/`pending_sends`/`task_card_cache` 等其他本地数据。
- **风险 2**：富消息（OpenUI/附件/任务卡）在缓存态误触发在线请求或呈现误导性报错。缓解：内存与磁盘统一使用净化后的 `CachedThreadWindow` 与非可执行 `CachedInteractiveCardSummary`，渲染冷静只读占位，`TaskEmbeddedCardsView` 复用 `task_card_cache` 且 `readOnly: true` 禁用操作按钮。
- **回退**：纯客户端本地改动，如回退可恢复上一版本并重新走在线拉取；不破坏服务端数据或跨端协议。

## Runbook for Reviewer

1. 单元测试：`NANO_IOS_SIMULATOR_ID=<隔离UDID> NANO_IOS_BUILD_ROOT=/tmp/nano-ios-bugfix998 ./src/IM/ios/scripts/build.sh unit-test`（覆盖 `ChatRepositoryTests`、`ChatLocalFirstTests`、`ThreadReplyWindowTests` 与新增 `v13` 迁移、净化、内存/磁盘失效与离线只读用例）。
2. 隔离模拟器实机体验：启动隔离合成 IM 服务（含 Markdown 正文 + `nano-iui-1` OpenUI + 2 份 Markdown 附件 + 实况任务卡 + 引用回复 + 多轮对话），在专用 iPhone 17 Pro 模拟器依次验证：
   - **首次进入（无缓存，受控延时）**：确认根消息以正常气泡渲染、下方为稳定加载态、无裸纯文本；
   - **再次进入（同会话内存缓存命中 + 冷启动磁盘 `v13` 缓存命中，受控延时）**：确认进入即呈现完整气泡/头像/左右对齐/Markdown/引用/附件/任务卡/只读 OpenUI 占位且底栏稳定，联网后原位更新无大跳；
   - **断网重开（关闭隔离 IM 后冷启动进入话题）**：确认完整结构化只读展示、无红色错误横幅、不伪造在线可交互态，恢复连接后原位校正。
3. 静态与文档检查：`python3 scripts/docs_check.py`、`python3 scripts/check_platform_parity.py`、`python3 scripts/check_change_unit_archived.py`。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-structured-thread-cache | iOS 结构化话题缓存与稳定首屏渲染 | 无 | A | `CachedThreadReply.swift`、`ChatRepository.swift`、`ChatStore.swift`、`ThreadView.swift`、`ChatMessageView.swift`、单测与隔离模拟器实证 | 全部新增与既有 iOS 单测绿；隔离模拟器实证初次加载、缓存首绘（内存与冷启动磁盘）、原位补齐与断网恢复截图及几何无跳动；通过独立 Gate 4 审查并归档 |
