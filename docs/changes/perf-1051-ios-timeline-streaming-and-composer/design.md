# perf-1051: iOS 会话时间线恢复、流式刷新与输入区重绘优化 — 技术方案

> 对齐: [motivation.md](motivation.md) e9418df7e

## Changelog

## 现状分析

### 涉及范围

- `src/IM/ios/NanoIM/Features/Chat/ChatStore.swift`：持有会话列表、消息时间线、草稿与 WebSocket 用户事件消费状态机（`loadChat`、`applyNetworkPage` / `applyPage`、`consume`、`persistEvent`、`scheduleRefresh`、`stop` / `clear`）。
- `src/IM/ios/NanoIM/Storage/ChatRepository.swift`：基于 GRDB 的单账号 SQLite 本地优先存储（`applyPage` 消息窗口落盘与 `timeline.earlier_incomplete.<id>` 边界标记、`applyEvent` 游标及撤回墓碑写库）。
- `src/IM/ios/NanoIM/Features/Chat/ConversationView.swift`：主聊天界面，包含时间线滚动区、底部输入区（草稿、附件、`@`/`/` 候选、语音）及 3 秒前台访客/只读校准任务。
- `src/IM/ios/Tests/ChatStateTests.swift`：覆盖重连分页、流式过程帧刷新、执行清理读点恢复与公开群访客/已解散群撤权收敛的单测套件。

### 既有约束

- 遵循 [docs/specs/im/ios-client.md](../../../specs/im/ios-client.md) 既有保证：未指定消息锚点从列表打开或重开会话时直接展示最新消息尾部，不以读取全部历史为前提；显式阅读位置恢复、离线缓存首绘、草稿/待发消息不丢失以及 403/404 撤权即时清空缓存语义不得退化。
- 不修改 `packages/product-contracts`、`apps/im-server` 或其他客户端，不引入 SQLite schema 迁移，保持文件修改严格收敛于上述 4 个 iOS 文件。

### 可复用能力

- **复用** `ChatStore.scheduleRefresh()` 既有 250 ms 合批循环：统一驱动 `dirtyChats`、`needsList` 与合并后的流式游标落盘，不新增长驻后台定时器。
- **复用** `ChatRepository` 既有 `timeline.earlier_incomplete.<id>` 与 `ChatTimelinePage.olderNeedsNetwork` 机制：替换不连续尾窗时写入不完整标记，直接复用现有「更早的消息」与离线提示逻辑。
- **复用** SwiftUI `@Observable` 的 `View.body` 属性级依赖追踪：通过独立子视图结构体隔离草稿与选区读取，无需额外引入 Combine 或手动节流队列。

### 相关历史

- `55defc670` 在尚无本地 SQLite 分区的早期实现中，将内存中全部 `timelines[id]` 作为重连回退桥接目标，在引入持久缓存（最多 200 条）与长离线缺口后演变为无界串行请求瀑布。
- `feat-714` 建立 `ChatRepository` 分区缓存、`writeContext()` 资格校验与 `olderNeedsNetwork` 边界语义。
- `perf-957` 完成话题刷新与回执合批，保留了 `ChatStore.consume` 对普通主线流式帧的全量列表刷新与逐帧游标写盘待收口点。

## 架构总览

本方案在 `ChatStore`、`ChatRepository` 与 `ConversationView` 三个边界消除冗余网络请求、SQLite 写放大与 SwiftUI 跨区失效，不改变服务端接口或本地数据库表结构：

```mermaid
flowchart LR
    WS["UserStream WS Events"] --> Consume["ChatStore.consume"]
    Consume -->|"list-affecting events"| NeedsList["needsList = true"]
    Consume -->|"pure streaming deltas"| CoalesceCursor["pendingPersistedCursor + dirtyChats"]
    NeedsList --> Refresh["250ms scheduleRefresh"]
    CoalesceCursor --> Refresh
    Refresh -->|"1 SQLite write / 250ms"| RepoCursor["ChatRepository.advanceCursor"]
    Refresh --> LoadChat["ChatStore.loadChat"]
    LoadChat -->|"anchor != nil (<= 5 pages)"| BoundedBridge["Bounded Anchor Bridge"]
    LoadChat -->|"anchor == nil & gap"| ReplaceTail["Replace Tail Window + olderNeedsNetwork"]
    ReplaceTail --> RepoPage["ChatRepository.applyPage(replaceWindow: true)"]
    ConvView["ConversationView (Timeline Only)"] --> ComposerChild["ConversationComposerSection (Drafts & Selection)"]
```

- **修改前**：无锚点缺口触发 `O(Gap / 60)` 次串行分页；每帧流式 delta 触发列表刷新 + 1 次 SQLite 写事务；每次按键触发 `ConversationView.body` 全量求值；已解散群每 3 秒重复拉取 60 条消息。
- **修改后**：无锚点缺口固定 1 次请求直出最新页并重置游标；显式锚点最多桥接 5 页；纯流式 delta 零列表请求、250 ms 合批写游标；草稿键入仅重绘 `ConversationComposerSection`；已解散群跳过 `loadChat` 并对非成员保留 `inspectConversation`。

## 关键决策

1. **仅对显式 `pendingReadingPositions[id]` 执行最多 5 页有界桥接；无锚点且存在缺口时直接替换会话消息窗口**
   - **理由**：当最新页与既有 `timelines[id]` 无重叠 ID 且 `page.next_before_message_id != nil` 时，若不做桥接却直接 merge，会在内存与 SQLite（`retentionLimit = 200`）中拼出中间缺失消息的断洞，且旧 `before[id]` 会永久跳过缺口消息。通过 `replaceWindow = true` 原子清理该会话旧 `messages` 与 `conversation_boundaries` 行、置 `timeline.earlier_incomplete.<id> = '1'` 与 `trimmed_at = NULL`，并将 `before[id]` 更新为 `page.next_before_message_id`，既保证 1 次请求即时上屏最新连续尾部，又保证「更早的消息」可无缝逐页回溯；同时保留 `drafts`、`pending_sends`、`read_state`、`discarded_messages` 与 `thread_window_cache`。当存在显式 `pendingReadingPositions[id]` 时最多额外桥接 5 页（`maxReadingPositionBridgePages = 5`），超限时清空 `pendingReadingPositions[id]` 并同样以已拉取的连续多页窗口安全替换旧窗口。
   - **拒绝备选**：不清理旧缓存直接 merge（造成静默消息断洞与游标错位）；对无锚点会话保留多页桥接（仍拖慢首屏上屏时间）。
   - **风险**：当 `page` 与缓存有重叠 ID 或 `next_before_message_id == nil`（全量不足一页）时不得误判为缺口，须仅在 `!existingIDs.isEmpty && !page.items.isEmpty && !hasOverlap && page.next_before_message_id != nil` 时启用 `replaceWindow`。

2. **按事件语义门控 `needsList`，并将纯流式增量的 `sync_cursor` 落盘合并至 250 ms 刷新周期**
   - **理由**：对齐 Web `chat-workspace-page.tsx:1762-1786`。定义纯流式过程事件集 `nonListStreamingEventTypes = ["message.delta", "thinking.segment", "reply_process.updated", "reply_process.upserted", "tool_call.upserted", "tool_call.completed"]`：当事件属于该集合、无 `notification_hint` 且会话列表已完成首载（非 `.loadingFirst` 冷态）时，不置 `needsList = true`，仅标记 `dirtyChats` 并更新 `pendingPersistedCursor = max(pendingPersistedCursor ?? 0, eventID)`。非流式事件（含 `message.created`、`message.sent`、`message.completed`、`message.reconciled`、`message.discarded`、`relay.completed`、`permission.*` 及未知事件）仍置 `needsList = true` 并立即持久化事件（同时清除已被更大 `event_id` 覆盖的 `pendingPersistedCursor`）。`scheduleRefresh()` 在每轮 250 ms 唤醒以及 `stop()` / `clear()` 前冲刷 `pendingPersistedCursor`。
   - **拒绝备选**：纯流式事件完全不持久化游标（若收到流式帧后无终态帧即退出，重连会重复回放已处理的流式事件）。
   - **风险**：冷态单测直接设置 `selectedID` 而未先调用 `loadConversations()` 时，`scheduleRefresh()` 依赖会话存在于 `conversations` 或 `inspectedConversation` 才触发 `loadChat`；因此当 `listPhase == .loadingFirst && conversations.isEmpty && inspectedConversation == nil` 时保留首轮 `needsList = true` 自举。

3. **抽离 `ConversationComposerSection` 与 `ConversationEmptyStartersSection` 子视图，隔离草稿与光标选区状态**
   - **理由**：将底部输入栏（引用回复头、草稿图片条、已上传附件条、文件上传进度条、`@`/`/` 候选面板、语音录制栏、`ComposerTextView`、相册/文件/表情弹层）及 `.onChange(of: draft.wrappedValue)` 迁入独立 `ConversationComposerSection: View`，并将高频变化的 `@State selection`、`composing`、`dismissedCompletion`、`voice`、`pickedPhotos`、`previewDraftImage`、`pickingPhoto`、`showEmojiPicker`、`importing` 下沉至该子视图内部。主视图仅保留布尔焦点态 `@State composerEditing`（仅在获得/失去焦点时翻转一次，供 `ChatMessageView` 交互卡片失焦联动）以及单向命令令牌 `ComposerExternalCommand`（承接气泡长按快捷 `@提及`、引用回复聚焦、失败气泡重编辑及 `store.composeRequest`）。空会话态下的 `ConversationStarters` 亦通过独立 `ConversationEmptyStartersSection` 读取草稿是否为空，确保 `ConversationView.body` 对草稿相关字典零订阅。
   - **拒绝备选**：在父视图对 `store.setDraft` 做异步防抖（易引发 `UITextView` 组合输入光标跳变与返回切页时的草稿竞态）。

4. **在 3 秒前台循环中解耦访客权限复核与消息时间线刷新**
   - **理由**：通过纯函数 `ConversationView.visitorPollingActions(for:)` 明确判定：`inspectAccess = (conversation?.is_member == false)`，`reloadTimeline = (conversation?.is_member == false && conversation?.dissolved_at == nil)`。活跃公开群访客继续每 3 秒执行权限复核与时间线刷新；已解散公开群访客仅执行 `inspectConversation` 检测撤权而不重拉不可变消息；已解散群原成员无需 3 秒轮询（删除事件由 WS `conversation.deleted` 推送）。

## 接口与数据流

1. **`ChatStore` 与 `ChatRepository` 分页及游标接口**：
   - `ChatStore.maxReadingPositionBridgePages = 5`：限制 `pendingReadingPositions[id]` 非空时的向后桥接循环次数。
   - `ChatRepository.applyPage(_ id: String, items: [TimelineItem], hasEarlierMessages: Bool? = nil, executionCleanupRevision: Int = 0, replaceWindow: Bool = false, write context: ChatWriteContext) throws -> ChatTimelinePage`：当 `replaceWindow == true` 时，在同一写事务内先删除该会话既有 `messages` 与 `conversation_boundaries` 记录、置 `trimmed_at = NULL` 与 `timeline.earlier_incomplete.<id> = '1'`，再写入新页并更新会话投影。
   - `ChatStore.shouldRefreshConversationList(for event: UserEvent, hasLoadedList: Bool) -> Bool`：统一裁决事件是否需要触发 `loadConversations()`。
   - `ChatRepository.advanceCursor(_ eventID: Int, write context: ChatWriteContext) throws`：单调更新 `sync_cursor.max_event_id = MAX(max_event_id, ?)`，供 `ChatStore.flushPendingCursor()` 在 250 ms 刷新节拍及停止/清理前调用。
2. **`ConversationView` 输入区与访客轮询接口**：
   - `ComposerExternalCommand`（`Equatable`，含递增 `UUID`）：封装 `.appendMention(ActorRef)`、`.focusQuote`、`.focusEnd`、`.focusOffset(Int)` 四类来自主视图的低频显式动作，由 `ConversationComposerSection` 通过 `.onChange(of: externalCommand)` 消费并更新内部 `selection` 与 `focusRequest`。
   - `ConversationView.visitorPollingActions(for conversation: Conversation?) -> (inspectAccess: Bool, reloadTimeline: Bool)`：供前台 3 秒循环调用并直接暴露给 `ChatStateTests` 断言。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | Web 已在 `chat-workspace-page.tsx:1762-1786` 按事件类型门控列表刷新，Web 端渲染记忆化与轮询节流由独立单元负责；无共享协议变更 |
| Desktop (macOS) | platform-exempt | 桌面端复用 Web 前端且不涉及 Tauri Rust 宿主或桥接协议改动 |
| Desktop (Windows) | platform-exempt | 桌面端复用 Web 前端且不涉及 Tauri Rust 宿主或桥接协议改动 |
| iOS | native-sync | 专用 iOS 模拟器执行 `./src/IM/ios/scripts/build.sh test`（含 `ChatStateTests` 离线缺口请求计数、流式事件列表/游标写库计数、已解散群轮询与撤权回归及完整 `NanoIMTests` / `NanoIMUITests`） |
| Node (macOS / Windows / Linux) | platform-exempt | 纯 iOS 客户端内部时间线缓存、事件消费与 SwiftUI 视图拆分，不涉及节点执行或 RPC |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1 | 1. 无锚点大离线缺口是否收敛为 1 次 `messages` 请求且不产生中间消息断洞，显式读点桥接是否受 5 页上限约束且可继续向更早翻页；2. 纯流式增量帧是否零 `loadConversations()` 请求、游标 SQLite 写库是否在 250 ms 窗口内合并，且终态/撤回/清理不丢不退；3. `ConversationView.body` 是否完全解除草稿与光标选区订阅，且快捷 `@`、引用、重编辑与输入补全行为不变；4. 已解散群是否跳过 3 秒 `loadChat` 且公开群访客撤权检测保持有效 | change-code-review + performance-review，实施后同组 | 独立审查者审阅 `origin/develop...HEAD` 冻结 diff，复核并在专用模拟器运行 `./src/IM/ios/scripts/build.sh test` 及 `ChatStateTests` 前后请求计数/写库次数断言，核对 `docs/specs/im/ios-client.md` 契约不变性，结论记入 `review.md` |

**关键旅程录屏**: 不录：依据是本次变更仅优化客户端内部消息页桥接条件、事件刷新合批、SQLite 游标落盘频次与 SwiftUI 子视图重绘边界，无任何界面布局、视觉样式或操作流程变化。

## 契约层增量 (delta-spec)

- IM: no spec delta（现行 `docs/specs/im/ios-client.md` 中「原生聊天阅读连续性 — 从 Chats 打开与重新打开」「显式定位与详情返回」「本地聊天内容先于网络呈现并可离线阅读」「本地聊天数据按服务与账号分区，并随访问变化清理」及「聊天输入和身份延续 Web 体验」已完整约束首屏尾部直出、读点恢复、流式与未读一致性、撤权清理及输入体验；本次实现消除偏离契约的无界串行补拉与重复刷新，无新增或修改的用户侧契约条款）。

## 风险与回退

- **主要风险**：
  1. 替换不连续消息窗口后若未同步更新 `before[id]` 或 SQLite `timeline.earlier_incomplete.<id>`，会导致向上翻页游标停留在旧窗口起点或误判已到会话开头；通过 `ChatStateTests` 覆盖替换后连续调用 `loadChat(id, older: true)` 与重开本地缓存验证。
  2. 输入区抽离后气泡长按 `@提及`、引用聚焦与失败重编辑的光标位置同步；通过 `ComposerExternalCommand` 单向令牌与现有输入辅助测试核实。
- **回退方案**：无协议或持久化表结构变更，出现任何退化可直接 `git revert` 本单元提交恢复原行为。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务（测试自带临时 `contract-server.ts` 按次启停） | `xcrun simctl shutdown "$NANO_IOS_SIMULATOR_ID"` | `NANO_IOS_SIMULATOR_ID=<UDID> NANO_IOS_BUILD_ROOT=/tmp/nano-ios-build-audit-clients ./src/IM/ios/scripts/build.sh test` | 命令退出码为 `0` 且 `NanoIMTests` / `NanoIMUITests` 全绿 |

**Review 驱动方式**: 在本单元 worktree 中检查 `git diff origin/develop...HEAD` 仅触及限定文件集，运行 `./scripts/docs-check`、`python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/perf-1051-ios-timeline-streaming-and-composer`，并在专用 iOS 模拟器执行 `./src/IM/ios/scripts/build.sh test`（或定向重跑 `ChatStateTests`）核实离线缺口请求数、流式事件列表请求数与 SQLite 游标写事务次数。审查全部收口后关闭并删除临时模拟器与 `/tmp/nano-ios-build-audit-clients`。

**验收前置**: 本机 Xcode（`/Applications/Xcode.app/Contents/Developer`）、iOS Simulator Runtime（`iPhone 17 Pro` / `iOS 26.4`）、Node `v24.22.1` 与 `pnpm 11.7.0`（均已在本机就绪）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-ios-timeline-streaming-and-composer | iOS 时间线有界恢复、流式合批与输入区重绘隔离 | 无 | G1 | `ChatStore.swift`、`ChatRepository.swift`、`ConversationView.swift`、`ChatStateTests.swift` | [reviewer] 核对 `motivation.md` 全部不变性场景：无锚点大缺口单次请求呈现最新连续尾部且可继续翻阅更早消息、显式读点有界恢复、流式回复期间列表预览/未读/撤回与游标准确、输入补全与快捷引用/提及无退化、公开群访客与已解散群撤权清理准确。[worker] 无锚点 >60 条离线缺口 `loadChat` 请求数从多页串行降至 1 次，显式锚点桥接上限 5 页；20+ 帧连续纯流式事件触发 `loadConversations` 为 0 次且同一 250 ms 窗口内 `sync_cursor` 写库合并为 ≤ 1 次；`ConversationView.body` 零草稿/光标状态直接读取；已解散群 3 秒循环 `loadChat` 为 0 次且 `testPublicVisitorAndDissolvedHistorySurviveSidebarRefreshUntilAccessIsRevoked` 保持通过；`./src/IM/ios/scripts/build.sh test`、`./scripts/docs-check` 与平台对齐门禁全绿。 |
