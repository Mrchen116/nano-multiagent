# bugfix-998 设计审查

## Round 1

- reviewer: Gate 2 Design Reviewer（独立 `research` subagent `34e0177b-18ac-4eb0-a3c7-563162946aea`）
- target: `incident.md`, `design.md`, `specs/im/ios-client.md`（基于 `origin/develop` `6da7a9427`）
- review_mode: full
- Verdict: Issues Found（3 CRITICAL / 3 WARNING）

### Issues

- **R1-C1 · CRITICAL** — 内存缓存 `recentThreadWindows` 存原始 `ThreadPage` 会在 `!confirmed` 时直接挂载 `InteractiveCardView` 并发起 `/interaction-state`（离线报红错），并暴露 `permission_requests`/`credential_requests`/`tool_calls`；且 `ChatMessageView` 需明确 `intelligentUI` 兼容 `cachedInteractiveSummary` 并在其下方渲染附件。
- **R1-C2 · CRITICAL** — `recentThreadWindows` 缺少活跃成员/非观察者/未解散准入校验，漏掉 `clearConversationState`/`observeExecutionCleanup`/`verifyAccess`/`bind(storage:)`/`drainScope` 等真实 `ChatStore` 失效入口，且 `readThreadPage` 未排除 `fromCursor != nil` 的短增量页覆盖完整 15 条缓存。
- **R1-C3 · CRITICAL** — `ThreadView` 中 `tailOptimistic` 依赖 `window.root != nil` 导致缓存态乐观气泡消失，`acceptedCleanup` 初值为 `nil` 导致首帧空闪，`writable` 未拆分为 `canCompose` 与 `isConfirmedLive`，`visibleMessages` 与 `locate(_:)` 在缓存态不可用。
- **R1-W1 · WARNING** — `v13` 缺少显式复合主键、`thread_reply_cache` 到 `thread_window_cache` 的复合级联外键、单调 `updated_seq` 算法、保留 `messages.payload_json` 中 `reply_count` 回写及 `reset()`/`clearRows(_:)` 清理。
- **R1-W2 · WARNING** — 净化规则漏列既有 `delivery_status` 过滤、未剥离 `root.thread`（防 `latest_preview` 残留丢弃内容），未写清 `CachedInteractiveCardSummary.title` 的静态提取与回退规则。
- **R1-W3 · WARNING** — 冷启动离线时 `store.connection` 初态为 `.localOnly`/`.syncing` 会误弹顶部红错横幅；悬浮回底按钮未包含缓存回复尾 ID。

### Author Resolutions

- **R1-C1 · accepted** — 内存 LRU 与 SQLite `v13` 统一使用同一净化模型 `CachedThreadWindow`（含 `CachedInteractiveCardSummary`），`ChatMessageView` 统一扩展 `intelligentUI` 判定并在卡片占位下方渲染 `attachments`。
- **R1-C2 · accepted** — 补齐 `ChatStore` 全部 9 类失效钩子、同步读/写活跃成员资格检查及 `before == nil && (fromCursor == nil || page.replies.count >= 15)` 游标保护。
- **R1-C3 · accepted** — `ThreadView.init` 同步初始化 `acceptedCleanup` 与 `cachedWindow`；拆分 `canCompose` 与 `isConfirmedLive`；`tailOptimistic`、`visibleMessages`、`liveThreadConfirmations` 与 `locate(_:)` 全面适配缓存态。
- **R1-W1 · accepted** — 补齐 `v13` 完整 DDL（复合 PK + 复合 `ON DELETE CASCADE` FK）、`MAX(updated_seq)+1` 单调序、`messages.payload_json` `reply_count` 回写、`reset()`/`clearRows(_:)` 清理与迁移测试。
- **R1-W2 · accepted** — 明确回复 `delivery_status` 过滤、剥离 `root.thread` 及静态只读正则标题提取规则。
- **R1-W3 · accepted** — 缓存态抑制 `.localOnly`/`.unavailable`/`offline`/`URLError` 顶部红错横幅；悬浮回底与 `Tail` 改用 `displayReplies.last?.id`。

## Round 2

- reviewer: Gate 2 Design Reviewer（独立 `research` subagent `34e0177b-18ac-4eb0-a3c7-563162946aea`）
- target: `incident.md`, `design.md`（修订版）, `specs/im/ios-client.md`
- review_mode: full
- Verdict: Approved（0 CRITICAL / 0 WARNING）

### 历史问题闭环

- **R1-C1 · closed** — 内存 LRU 与 GRDB `v13` 统一采用净化后的 `CachedThreadWindow`（`interactive == nil`，非可执行 `CachedInteractiveCardSummary`），`ChatMessageView` 同步扩展 `intelligentUI` 判定并在占位卡下方渲染附件与任务卡。
- **R1-C2 · closed** — 补齐活跃成员/非观察者/未解散读写准入、全部 9 类 `ChatStore` 失效钩子与 `before == nil && (fromCursor == nil || page.replies.count >= 15)` 游标保护。
- **R1-C3 · closed** — `cachedWindow` 与 `window` 严格分离，`ThreadView.init` 同步初始化 `acceptedCleanup` / `cachedWindow` / `cacheChecked`，拆分 `canCompose` 与 `isConfirmedLive`，`tailOptimistic` / `liveThreadConfirmations` / `visibleMessages` / `locate(_:)` 全适配缓存态。
- **R1-W1 · closed** — 补齐 `v13` 完整幂等 DDL（复合 PK + 复合 `ON DELETE CASCADE` FK）、`MAX(updated_seq)+1` 单调序、`messages.payload_json` `reply_count` 回写及全路径清理。
- **R1-W2 · closed** — 明确回复 `delivery_status` 过滤、剥离 `root.thread` 及静态只读标题提取与本地化回退。
- **R1-W3 · closed** — 缓存态抑制离线/瞬时传输顶部红错横幅，悬浮回底按钮与 `Tail` 统一使用 `displayReplies.last?.id`。

### 非阻塞实施提示

1. `markRead` 与 `Follow` 保持叠加 `canCompose` 约束（在 `isConfirmedLive` 基础上），避免观察者与公开群访客误发已读或关注请求。
2. 无缓存首次进入且根消息本身含 `interactive != nil` 时，未确认前同样经净化展示或以 `readOnly: true` 呈现，保持首屏冷静。

### Verdict

Approved（0 CRITICAL / 0 WARNING）。
