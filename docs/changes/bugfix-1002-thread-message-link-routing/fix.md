# bugfix-1002 话题消息站内链接补全 `thread` 参数与上下文 404 防白屏修复

## Relations

- Related: bugfix-846-work-thread-source
- Related: bugfix-911-in-app-im-links
- Related: feat-979-message-link-and-forward

## 原始报告

- 用户于 2026-12-17 反馈截图：Agent「禅」在聊天中回复了两条指向原话题内交付和录屏的站内链接（`#783`、`#785`），点击后进入对应聊天页，但顶部弹出「聊天已打开，但原消息已不可定位　回到最新消息」，且整个消息区域渲染成一片空白，未能进入目标话题。
- 用户进一步确认排查范围并指示系统性修复：「要修，系统性的修」，同时确认须一并核查多端一致性（含 iOS）。

## 现象 / 复现

1. **Agent 工具生成的 `source.url` 缺少 `thread` 参数**：
   - 在 `origin/develop`（`c25fbf06e`）上，当 Agent 通过 `read_messages` / `search_messages` 读取或检索到话题内回复（`m.thread_root_message_id` 非空）时，后端返回 `source.url` 为 `.../chat/<cid>?message_id=<reply_id>`，未携带 `thread=<root_id>`；而同仓 `message-previews.ts`、`message-references.ts` 和 iOS `MessageReferences.swift` 统一输出 `?thread=<root_id>&message_id=<reply_id>`。
   - 在未含 PR #774（`needsSourceLookup`）的客户端版本上，点击该链接直接跳过话题反查去请求主线 `/context`，触发 404；在最新 `origin/develop` 上，虽然 `needsSourceLookup` 可靠兜底，但每次打开 Agent 发出的话题消息链接仍被迫多发一次单消息查询与一次路由重定向。
2. **上下文 `/messages/:id/context` 404 或暂态失败时聊天消息区白屏**：
   - 当 `/messages/:id/context` 返回 404（例如单消息查询返回主线消息后目标被删除/不可定位，或消息在当前访问中被丢弃）或暂态 503 失败且尚无上下文页数据时，`displayedTimeline` 渲染为空数组 `[]`，整片聊天区变成空白，直接违背提示文案「聊天已打开，但原消息已不可定位」，且界面仍残留冗余的「回到最新消息」按钮并阻断主时间线上翻历史与已读水位追踪。
3. **`sourceLookup` 在主消息列表读失败时永久停留在「正在定位原消息…」且缺少清理版本同步**：
   - 当主消息列表请求失败（`messagesQuery.isError` 且无可见消息）导致 `hasMoreHistory === null` 时，`sourceLookup` 处于 `enabled: false`，TanStack Query v5 中禁用查询的 `isPending` 恒为 `true`，使 `sourceNotice` 持续显示「正在定位原消息…」并遮蔽「无法读取此聊天」。

## 根因

1. `apps/im-server/src/work.ts` 的 `projectItem` 已读取 `m.thread_root_message_id` 生成 `messageTarget`，但构造 `source.url` 时仅拼接 `?message_id=${encodeURIComponent(m.id)}`，未按话题回复形态拼接 `thread=${encodeURIComponent(m.thread_root_message_id)}&message_id=${encodeURIComponent(m.id)}`。
2. `src/IM/frontend/src/features/chat/chat-workspace-page.tsx` 将「是否启用 `/context` 查询」与「是否已具备可显示的上下文时间线窗口」合二为一写成单个 `showContext`：一旦 `/context` 返回 404 / 503 或尚未返回首屏数据，`contextTimeline` 为 `[]`，`displayedTimeline = showContext ? contextTimeline : visibleTimeline` 仍覆盖主时间线导致整页空白，并错误展示上下文导航控件。
3. `chat-workspace-page.tsx` 的 `sourceLookup` 文案判定未区分「查询已启用处于 pending」与「查询因前置主列表出错/离线被禁用处于 pending」，且 `queryFn` 未同步 `observeExecutionCleanup` 与撤权失效。

## 多端说明

Platform-Parity-Exempt: 后端 `apps/im-server/src/work.ts` 的 `source.url` 补全 `thread=` 同时惠及 Web、Desktop（macOS / Windows）与 iOS 全端；前端修复位于 Web 与 Desktop（macOS WKWebView / Windows WebView2）共享的 `src/IM/frontend/src/features/chat/chat-workspace-page.tsx`。已逐行核对原生 iOS 客户端（`origin/develop` `c25fbf06e` 的 `src/IM/ios/NanoIM/App/InAppIMLink.swift`、`src/IM/ios/NanoIM/App/NanoIMApp.swift`、`src/IM/ios/NanoIM/Features/Chat/ChatStore.swift` 第 1514–1532 行）：iOS 端同时支持 `?thread=<root>&message_id=<reply>` 直接开话题定位与仅带 `?message_id=<reply>` 自动反查 `thread_root_message_id`，且上下文 404 时不会清空主时间线；Node 运行时与共享协议未变，故 iOS 与 Node 无需改动。

## 本次审查安排

- 独立 `evidence-driven-code-review` / `change-code-review`（只读独立 subagent）：核对 `origin/develop...HEAD` 完整 diff、后端 `source.url` 主线/话题/特殊字符编码一致性、前端 `contextEnabled` vs `hasContextWindow` 状态机边界（404 落回主线、503 重试、翻页后 503 保留已加载窗口、离线/主列表失败不再永久 loading、清理版本号同步）、回归测试覆盖与多端豁免事实。

## 修复

1. **`apps/im-server/src/work.ts`**：在 `projectItem` 构造 `source.url` 时，若 `m.thread_root_message_id` 非空，按全仓规范格式输出 `?thread=${encodeURIComponent(m.thread_root_message_id)}&message_id=${encodeURIComponent(m.id)}`；主线消息（含话题根消息自身）保持 `?message_id=${encodeURIComponent(m.id)}`。
2. **`src/IM/frontend/src/features/chat/chat-workspace-page.tsx`**：
   - 将原 `showContext` 拆分为 `contextEnabled`（控制 `useInfiniteQuery` 启用与错误/加载提示）与 `hasContextWindow`（仅当 `contextEnabled && !contextMissing && Boolean(context.data) && !contextForbidden` 且清理版本一致时为真）；
   - 显式区分 `contextForbidden`（仅 `status === 403`）、`contextMissing`（`contextDiscarded` 或首屏 `404` 且无 `context.data`）与 `contextPageMissing`（已加载首屏后翻页游标 `404`）：首屏 404/503 无数据时回退显示主时间线并避免白屏，已加载窗口后翻页游标 404 时保留当前窗口与「回到最新消息」而不误报「无法读取此聊天」，仅 `403` 走访问拒绝提示；`/context` pending 文案同样受 `isOnlineAuth` 约束；
   - 显式抽出 `sourceLookupEnabled` 与 `sourceMissing`，在 `sourceLookup.queryFn` 中同步 `observeExecutionCleanup` 与撤权失效，同时在 `sourceMissing` 与 `contextMissing` 两种 404 回退下统一恢复 `canTrackLiveReading`；主历史首屏读取失败（`messagesQuery.isError && hasMoreHistory === null`）时直接提示「无法读取此聊天」，不再因禁用查询 `isPending === true` 永久卡在「正在定位原消息…」。
3. **回归测试**：
   - `apps/im-server/tests/threads.test.ts`：覆盖 `read`（主线根消息、话题 `thread_root`、话题回复）、单消息 `read(message_id=...)` 与 `search` 命中话题回复的 `source.url` 精确断言；
   - `src/IM/frontend/src/features/chat/chat-source-navigation.test.tsx`：覆盖 `sourceLookup` 404 与 `/context` 404 不白屏、无冗余「回到最新消息」且恢复 `POST /read` 已读水位、`/context` 暂态 503 不白屏且重试恢复、已加载窗口后翻页游标 404 保留窗口与「回到最新消息」而不误报读权限失败、规范 `?thread=&message_id=` 直达话题无需额外单消息查询，以及主消息列表 500 失败时不卡在「正在定位原消息…」。

## 验证

- **修前确定性红测**：
  - `apps/im-server/tests/threads.test.ts` 失败：`threadRead.messages[0].source.url` 返回 `http://im.test/chat/chat?message_id=...` 而非 `http://im.test/chat/chat?thread=...&message_id=...`。
  - `src/IM/frontend/src/features/chat/chat-source-navigation.test.tsx` 2 项新增测试失败：`/context` 404 时 `Message latest` 消失（白屏）；主历史失败时未展示 `Unable to read this chat`。
- **修后验证**：
  - 后端编译与定向单测：`pnpm --filter @nano/im-server build` 通过；`vitest run apps/im-server/tests/threads.test.ts apps/im-server/tests/personal-sources.test.ts apps/im-server/tests/message-previews.test.ts apps/im-server/tests/thread-unread-navigation.test.ts` 4 个文件 40/40 通过。
  - 前端类型检查、构建与定向单测：`npm --prefix src/IM/frontend run build`（`tsc -b && vite build`）通过；`vitest run` 覆盖 `chat-source-navigation.test.tsx`、`in-app-im-link.test.ts`、`in-app-im-link-integration.test.tsx`、`thread-column.test.tsx`（41/41 通过）及 `chat-workspace.integration.test.tsx`、`message-references.test.tsx`（129/129 通过）。
  - 回滚方式：直接 revert 本 PR 提交即可恢复旧行为，无数据库/配置迁移，无外部状态变更。
  - 范围与边界：未执行生产部署或真机安装；iOS 端经源码逐行核实已具备完整双格式支持与 404 防白屏，未改动 iOS 源码。
