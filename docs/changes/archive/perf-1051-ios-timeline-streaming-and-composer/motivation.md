# perf-1051: iOS 会话时间线恢复、流式刷新与输入区重绘优化 — 变更动机

## 原始诉求

> 排查并消除客户端明显性能瓶颈：流式增量触发的全会话或全应用重复刷新、长时间线上的 `O(N^2)` 处理、重复请求瀑布或轮询，以及 iOS 主线程卡顿与列表/视图重复重算。

## 澄清记录

- **作用端范围**：本单元聚焦原生 iOS 客户端（`src/IM/ios/NanoIM/Features/Chat/ChatStore.swift`、`src/IM/ios/NanoIM/Storage/ChatRepository.swift`、`src/IM/ios/NanoIM/Features/Chat/ConversationView.swift` 及 `src/IM/ios/Tests/ChatStateTests.swift`）；Web 端流式渲染与轮询节流由独立单元负责，不跨端修改 Web/Desktop/IM 服务端代码与协议。
- **用户体验与权限边界**：保持本地优先首绘、阅读位置锚点恢复、权限即时撤销、回执推进、草稿持久化与输入法候选体验不变；不得通过延长会话权限失效窗口或丢弃显式阅读位置恢复来换取性能。

## 现状痛点

基于 `origin/develop`（`04a90a67da432541866cde2e14cd3817442bce2d`）的机制与调用路径审计：

1. **无锚点大离线缺口触发串行历史页瀑布（`IOS-1`）**：
   `ChatStore.loadChat(_:older:)`（`ChatStore.swift:1927-1943`）在 `pendingReadingPositions[id] == nil`（常规打开或重连刷新，无显式阅读位置恢复请求）时，将已缓存 `timelines[id]` 的全部消息 ID 作为桥接目标。当最新 60 条消息与旧本地缓存之间间隔 `G` 条消息（如离线期间活跃群新增 600 条消息）时，主流程在渲染首帧最新消息前串行发起 `ceil(G / 60)` 次 `GET /im/v1/conversations/:id/messages?before=...`（600 条缺口即连续 11 次串行请求）并逐页执行 `TimelineMerge.merge` 数组拷贝，阻塞最新尾部上屏；同时即使存在显式 `pendingReadingPositions[id]`，向后桥接循环也无页数上限。
2. **流式过程增量逐帧触发全量会话列表请求与 SQLite 写事务（`IOS-2`）**：
   `ChatStore.consume(_:)`（`ChatStore.swift:2301-2386`）对所有携带 `event_id` 的流式中间帧（`message.delta`、`thinking.segment`、`reply_process.updated`、`reply_process.upserted`、`tool_call.upserted`、`tool_call.completed`）无条件设置 `needsList = true` 并逐帧执行 `await persistEvent(event)`。在已加载会话列表的情况下：
   - 一次 80 帧 Agent 流式回复会每 250 ms 触发一次无关的 `GET /im/v1/conversations` 全量列表拉取与 SQLite `refreshConversations` 写库（而 Web `chat-workspace-page.tsx:1762-1786` 仅对 `message.sent` / `message.created` / `message.reconciled` / `relay.completed` 等影响列表摘要与排序的事件刷新列表）；
   - `ChatRepository.applyEvent`（`ChatRepository.swift:800-847`）对上述纯流式帧仅更新 `sync_cursor.max_event_id`，却在每帧各自执行一次 `writeContext()` 读取加一次独立 SQLite 写事务（80 帧即 80 次写事务）。
3. **输入框逐字键入与光标变化使整页会话时间线重算（`IOS-3`）**：
   `ConversationView`（`ConversationView.swift:120-124, 236-270, 304, 455, 488-618`）将 `composer` 作为主视图计算属性内联，在根视图直接挂载 `.onChange(of: draft.wrappedValue)`，并在主视图持有每次按键/选区移动都会变化的 `@State selection`、`composing`、`dismissedCompletion`。用户在 `@Observable ChatStore` 的 `store.drafts[conversationID]` 中每键入 1 个字符或移动 1 次光标，都会使 `ConversationView.body` 失效，连带重跑 `items` 过滤、`ChatTimelinePresentation.timestampMessageIDs(in:)`、`optimisticTail` 与 `timelineScrollView` 视图树求值。
4. **已解散只读群每 3 秒重复拉取消息时间线并写库（`IOS-5`）**：
   `ConversationView.swift:414-421` 的 3 秒前台循环在 `conversation?.is_member == false || conversation?.dissolved_at != nil` 时同时调用 `inspectConversation` 与 `loadChat`。已解散群（`dissolved_at != nil`）历史消息永久冻结不可写入，用户停留阅读 1 分钟会发起 20 次无意义的 `GET /im/v1/conversations/:id/messages` 及 20 次 SQLite `applyPage` 写事务。

## 目标状态

1. **有界桥接与大缺口直接呈现最新尾部（`IOS-1`）**：
   - 当 `pendingReadingPositions[id] == nil` 且 `older == false` 时，`loadChat` 仅发起 **1 次** `GET /im/v1/conversations/:id/messages`；若返回的最新页与已有缓存存在未桥接缺口（无重叠 ID 且 `next_before_message_id != nil`），直接以该最新连续页替换内存与 SQLite 当前会话缓存窗口，将 `before[id]` 更新为 `page.next_before_message_id` 并标记 `olderNeedsNetwork = true`，保证时间线内部无静默断洞且用户点击「更早的消息」可按游标连续向上翻页。
   - 当存在显式 `pendingReadingPositions[id]`（如 `execution_cleanup_revision` 推进后的读点恢复）时，仅围绕该锚点执行最多 **5 页**额外桥接请求（总计最多 6 次 `GET /messages`）；5 页内命中则恢复读点，超出上限则安全停止桥接并退回已拉取的最新连续窗口。
2. **流式增量跳过列表全量刷新并合并游标落盘（`IOS-2`）**：
   - 会话列表已完成首轮加载后，无 `notification_hint` 的纯流式过程事件（`message.delta`、`thinking.segment`、`reply_process.updated`、`reply_process.upserted`、`tool_call.upserted`、`tool_call.completed`）不再置 `needsList = true`，流式期间由该类事件触发的 `GET /im/v1/conversations` 次数降至 **0 次**；`message.created`、`message.sent`、`message.completed`、`message.reconciled`、`message.discarded`、`relay.completed` 及其他非纯流式/未知事件仍保持原有列表刷新。
   - 纯流式过程事件的 `sync_cursor.max_event_id` 持久化合并至 250 ms 刷新周期（以及紧邻的非流式事件、`stop()` / `clear()` 冲刷点），同一 250 ms 窗口内连续 `K` 帧流式增量的游标写库事务从 `K` 次降至 **1 次**；`message.discarded` 与 `conversation.execution_cleanup` 仍立即同步落盘。
3. **输入区草稿状态与时间线视图重绘解耦（`IOS-3`）**：
   - 将底部输入区（含引用栏、草稿图条、附件条、上传进度条、`@`/`/` 候选面板、语音输入及 `ComposerTextView`）与空会话推荐词区的草稿读取抽离为独立子视图结构体，`selection`、`composing`、`dismissedCompletion` 等输入态下沉至输入子视图；`ConversationView.body` 零直接读取 `store.drafts`、`draftTaskLinks`、`draftEmojis`、`draftPhotos`、`uploadDrafts`、`attachments`、`replies`，键入草稿不再触发 `ConversationView.body` 重求值。
4. **已解散群停止 3 秒消息页轮询并保留访客撤权检测（`IOS-5`）**：
   - `dissolved_at != nil` 时 3 秒前台循环不再调用 `loadChat(conversationID)`（消息页轮询降至 **0 次**）；
   - `is_member == false`（公开群非成员访客，含访问已解散公开群的访客）时继续在循环中调用 `inspectConversation(conversationID)`，确保可见性收紧或访问撤销（403/404）后仍按既有语义清理会话与缓存。

## 用户侧验收标准（不变性）

### Requirement: 原生时间线首屏尾部呈现、按需翻页与显式读点恢复一致

#### Scenario: 无锚点打开存在大离线缺口的会话
- **WHEN** 用户从聊天列表打开或重连刷新一个本机已有旧缓存、且离线期间新增超过一页（> 60 条）消息的会话（未设置显式阅读恢复锚点）
- **THEN** 客户端通过单次最新消息页请求立即呈现最新连续消息尾部，不在时间线中间拼接出缺失中间消息的断洞，并展示「更早的消息」入口以支持按最新页游标连续向上翻阅历史。

#### Scenario: 执行清理后恢复显式阅读位置
- **WHEN** 用户正在阅读某条较早消息（已记录 `readingPositions`）时会话 `execution_cleanup_revision` 推进且该锚点位于最近 5 页桥接范围内
- **THEN** 客户端自动有界补拉至该锚点并恢复阅读位置；若锚点超出 5 页上限，客户端在达到上限后停止补拉并呈现最新连续消息窗口而不无限阻塞。

### Requirement: 流式回复实时更新且会话列表、未读、撤回与游标持久准确

#### Scenario: 流式输出与终态收敛
- **WHEN** 当前打开或后台会话连续收到流式思考/工具/正文增量帧，随后收到 `message.created`、`message.completed`、`message.reconciled` 或 `message.discarded`
- **THEN** 当前打开会话的消息过程与正文仍按 250 ms 节拍实时刷新，消息创建、完成、撤回与话题更新后会话列表的排序、预览、未读计数及前台轻提示与优化前一致，`sync_cursor.max_event_id` 单调推进不回退。

### Requirement: 聊天输入、提及/命令补全与只读/访客权限保持不变

#### Scenario: 草稿输入、外部填充与附件发送
- **WHEN** 用户在聊天输入区输入文字、使用中文组合输入法、触发 `@` 成员或 `/` 命令候选、长按消息快捷 `@`、引用回复、失败气泡重编辑、粘贴/选择照片文件或使用语音输入
- **THEN** 草稿持久保存、焦点与光标定位、候选插入、行内表情与任务链接行为与优化前一致，不丢失草稿或焦点。

#### Scenario: 公开群访客与已解散群只读历史及撤权收敛
- **WHEN** 非成员访客浏览活跃公开群或已解散公开群历史，或已解散群成员浏览历史，随后服务端撤销该会话访问权限
- **THEN** 活跃公开群访客继续刷新消息与权限；已解散群不再每 3 秒重拉消息列表；非成员访客在权限被撤销后仍能在下一次权限复核时清除会话内容并展示不可访问提示。

## 影响范围与回滚

- **影响范围**：仅 iOS 原生客户端 `ChatStore.swift`、`ChatRepository.swift`、`ConversationView.swift` 及单测 `ChatStateTests.swift`。无 HTTP/WS 协议变更，无 SQLite schema 变更，无存量数据迁移。
- **回滚策略**：若出现时间线分页游标错位、会话列表预览漏刷或输入焦点退化，可直接整体回退本单元提交，既有本地 SQLite 分区数据无需清理即可兼容运行。
