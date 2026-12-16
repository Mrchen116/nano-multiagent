# bugfix-993: iOS 原生聊天发件箱、滚动、提及/Slash、话题草稿与多端一致性专修 — 技术方案

> 对齐: incident.md v1

## Changelog

## 现状分析

### 涉及范围

全部改动落在 `src/IM/ios/NanoIM/Features/Chat/` 与 `src/IM/ios/Tests/`：
- `ChatStore.swift`：
  - 移除 `addUpload` / `removeUpload` / `retryUpload`（L2182-2196）中过时的 `guard pending[id] == nil` 限制；将 `startQuietPreupload`（L2114）、`addUpload`（L2183）与 `retryUpload`（L2211）中的 `conversations.contains(where: { $0.id == id })` 统一为 `inspectedConversation?.id == id || conversations.contains(where: { $0.id == id })`（对齐 `addDraftPhoto` L2081）。保持 `ConversationView.swift:637` 的 `.disabled(voice.busy || !uploads.isEmpty)` 与 `enqueueSend`（L2282-2283）契约不变——解除 `removeUpload`/`retryUpload` 的 `pending[id] == nil` 封锁后用户随时可移除或重试失败附件，不再锁死发送。
  - 移除 `persistAttempt`（L3169-3176）过时的内容比对主草稿清理块（`enqueueSend` 已在 0ms 同步路径执行主聊天 `setDraft(id, "")` 且仅对 `attempt.draft.threadRootMessageID == nil` 生效，避免异步写库误清刚重打的同文本草稿或从话题发送跨作用域清空主聊天草稿）。
  - 抽取 `clearReadOnlyDrafts(for conversationID: String)`：清空主聊天草稿（先调用 `setDraft(id, "")` 确保 `flushDrafts()` 不会因 `drafts[id] == nil` 跳过 SQLite 擦除导致冷启动复活，再清内存态图片、文件附件/上传队列与引用回复）及同会话所有话题草稿（同时清理单冒号 `threadDraftKey` `"\(id):..."` 与双冒号 `threadScopeKey` `"\(id)::..."` 键），并在 `applySnapshot`、`reconcileNetwork`、`applyConversationList`、`applySeed`、`inspectConversation` 及只读发送失败路径检测到 `can_write == false || dissolved_at != nil` 时调用。
  - `markConversationAllRead(_ id:)`：
    - `submitReadBoundary(_ id:messageID:request:)` 改为返回 `Bool`（或 `throws`），让 `markConversationAllRead` 捕获首个失败并记录 `failedReadAllID = id` 与 `listError`；`retryListError()` 新增分支优先重试 `failedReadAllID` 并清错（不破坏 `failedPreference` 独立重试契约）；
    - 每轮网络提交前重新调用 `readRequest()` 校验当前账号代际（不因无关列表快照撞 `staleWrite` 中途静默中止）；
    - 话题批量读取在 `TaskGroup` 中返回 `(rootID: String, replyID: String)?`，每次提交成功后同步清零已缓存 `timelines[id]` 中对应根消息的 `thread?.unread_count = 0`。
  - 新增运行期话题内存态存储（按双冒号 `scopeKey = "\(conversationID)::\(rootID)"` 索引）：
    - `threadDraftPhotos: [String: [DraftPhoto]]`（缩略图复用 `store.localMediaImages`，键 `"draft://\(photo.id.uuidString)"`，不依赖 View 局部 `@State`）
    - `threadUploadedFiles: [String: [ChatAttachment]]`
    - `threadUploadDrafts: [String: [AttachmentUpload]]`（独立追踪每条话题文件上传状态、错误与单独重试，不覆写话题主加载 `error`）
    - `threadReplies: [String: ChatReply]`
    - 统一在 `resetProjection()`（同时置 `openThreadRoot = nil`）、`clearConversationState(_:)` 与 `clearReadOnlyDrafts(for:)` 中按 `"\(id)::"` 与 `"\(id):"` 同步清理。
- `ChatText.swift`：
  - `wire(_:participants:)`：支持全角 `＠`（`[@＠]`），右边界收紧为 `(?![A-Za-z0-9_])`（严格对齐 Web `composer-mentions.ts:28-29, 39-47`——允许中文紧随 `@Coder帮我看看` 及标点 `"Ask @Plan."`、`"@Plan+1"`、`"@Plan-请看"`，同时防邮箱 `a@Plan` 与 ASCII 前缀碰撞 `@PlanTwo`）。
  - `parseLeadingMentions` 支持全角 `＠` 并返回 `(valid: Bool, leadingAgentID: String?, leadingAgentIDs: Set<String>)`；`Completion` 补充 `leadingAgentIDs: Set<String>`；对 `.command` 在光标后仅扫描 ASCII 命令标识符字符 `^[A-Za-z0-9_:-]*` 扩展 `range` 覆盖完整 `/` token（避免 `/ef|fort high` 留残片，同时绝不在 `/|帮我看看` 时误吞中文正文）。
  - `filterCommandChoices`：
    - 保留 `ChatText.command(_:agentID:)` 既有单测契约不变（`ChatTextTests.swift:6-13`）；
    - `leadingAgentIDs` 分类处理：
      - `count == 1`（唯一单 Agent，含 `@张小明 @Plan /eff`）：仅展示该 Agent 的命令与 Skill；
      - `count == 0` 或 `count >= 2`（如 `@张小明 /eff`、`@Plan @Plan Two /eff`）：展示全部活跃 Agent 命令与 Skill；
    - 群聊插入规则（与 Web 统一）：永远只替换 `/...` 区间绝不删前导 `@`；当 `isGroup && !completion.leadingAgentIDs.contains(group.agent_id)` 时，通过 `ChatText.mention(actor, participants: participants)`（同名歧义安全回退 `@agent_id`，无歧义使用可读 `@DisplayName`）构造前缀 `@<mention> /\(command.name)`；若 `group.agent_id` 已在 `completion.leadingAgentIDs` 中则直接插 `/\(command.name)`；
    - 当 `commandSets` 为空但会话存在未删除 Agent 参与者时（断网/目录未就绪），提供内建 `/stop`、`/new`、`/compact` 兜底；
    - 跨 Agent 按 `skill_key` 去重合并 `source`；
    - 纯真人私聊（无任何未删除 Agent 参与者）返回空列表，且 `ConversationView` / `ThreadView` 候选项为空时不渲染空白命令面板。
- `ConversationView.swift` & `ChatScrollCoordinator.swift`：
  - `optimisticRow` 挂载与 `timelineRow` 一致的 `ChatScrollGeometryMarker(adapter: scrollState.physicalGeometry, role: .row(opt.key))`、`.onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { _, frame in scrollState.rowChanged(opt.key, frame: frame) }` 与 `.onDisappear { scrollState.rowDisappeared(opt.key) }`，彻底修复 `atBottom` 永久 `false`。
  - `LatestMessagesButton` 点击时区分模式：仅在 `history != nil || location != nil` 时执行退出历史上下文 + `store.loadChat(conversationID)`；实时态（`history == nil && location == nil`）直接调用 `scrollState.latest()`，离线不触发网络错误；新增 `unseenCount`（在 `!scrollState.atBottom && history == nil` 时累计真正新到达的非本人确认尾部消息数，回到 `atBottom` 或切换会话清零），胶囊显示 `↓ N 条新消息`；右下角胶囊扩展宽度时同步动态调整左下角 `unreadThreadJumpPill` 的 `.padding(.trailing, ...)`（含 `unseenCount > 0` 预留足够宽度）防重叠。
  - 复用 `ConversationView` 既有 `highlightedRootID` + `flashRoot(_:)`，在搜索/引用/深链定位目标消息（`location` 收敛后）触发短暂高亮闪烁。
- `ChatListView.swift`：
  - `ChatRowActions` 新增 `allowPin: Bool = true`；`personalRow` 及搜索态 `conversationRow` 当 `chat.id == personalID` 时传 `allowPin: false`（contextMenu 与 leading swipeActions 均隐藏置顶/取消置顶）。
  - `rowPreview` 在 `!search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty` 时跳过 `[草稿]`，优先展示搜索命中摘要。
  - `filterRail` 复用 `@Environment(\.teamDiscoveryEnabled)`（对齐 Web `isSoloPersonalOnly` 与 canonical spec L646-648），`!teamDiscoveryEnabled` 时隐藏 `"people"`（「同事」）筛选芯片并在 `category == "people"` 时自动重置为 `"all"`。
- `ThreadView.swift`：
  - `draftPhotos`、`uploadedFiles`、`uploadDrafts`、`quote` 改为读写 `ChatStore` 的按 `threadScopeKey` 内存存储；照片缩略图复用 `store.localMediaImages.image(for: "draft://\(item.id.uuidString)") ?? UIImage(data: item.data)`（退出重进不转圈不丢失）。
  - 多文件上传逐条追加到 `store.threadUploadDrafts[threadScopeKey]`，单条失败不中断后续文件且支持单条独立移除/重试，不覆写话题主加载 `error`。
  - 只读会话进入话题时，仅排除 `liveConversation.is_observer == true || liveConversation.is_member == false`，对有读权的只读会话（如 `agent_private` / `agent_project_restricted` / 已解散群）正常调用 `markRead` 消掉历史话题未读。
- `VoiceDraft.swift` & `VoiceDraftViews.swift`：
  - 非自动消失错误横幅增加关闭按钮，并在开始输入或发送时自动清空错误。

### 既有约束

- 不修改 `packages/product-contracts`、`apps/im-server` 或 `src/IM/frontend`。
- 不修改 SQLite `drafts` 表 schema（运行期内存态保留话题附件/引用，文字草稿继续沿用既有 SQLite 持久层）。
- 全部改动须通过真实 iPhone 模拟器的 `./src/IM/ios/scripts/build.sh unit-test`。

### 可复用能力

- 复用 `ConversationView` 中已有的 `ChatScrollGeometryMarker`、`scrollState.rowChanged(_:frame:)`、`scrollState.rowDisappeared(_:)` 与 `highlightedRootID` + `flashRoot(_:)`。
- 复用 `ChatText.mention(_:participants:)` 实现安全去歧义的群聊 `@DisplayName` / `@agent_id` 插入。
- 复用 `store.localMediaImages` 缓存话题草稿照片缩略图。
- 复用 `@Environment(\.teamDiscoveryEnabled)` 控制单人模式隐藏「同事」筛选芯片。

### 相关历史

- `feat-988-multiplatform-chat-ux-polish`、`bugfix-990-im-sync-unread-correctness`（PR #778）与 `bugfix-992-web-mobile-chat-ux-fixes`。

## 架构总览

本 unit 严格限定在 `src/IM/ios/NanoIM/Features/Chat/` 与 `src/IM/ios/Tests/`（单 Milestone `M1-ios-chat-core-parity`），覆盖 `ChatStore`、`ChatText`、`ChatScrollCoordinator`、`ConversationView`、`ThreadView`、`ChatListView` 与 `VoiceDraft`。

## 关键决策

1. **解除 `addUpload`/`removeUpload`/`retryUpload` 的 `pending[id] == nil` 封锁，保持失败上传阻止普通发送契约**
   - 移除 3 处过时的 `guard pending[id] == nil`，并统一校验 `inspectedConversation?.id == id || conversations.contains(where: { $0.id == id })`（含 `startQuietPreupload`）。
   - 保留 `ConversationView.swift:637` 的 `.disabled(voice.busy || !uploads.isEmpty)` 与 `enqueueSend` 既有契约（满足 `ChatStateTests.swift:504-527`），用户可随时移除或重试失败上传，不再出现永久锁死。

2. **`optimisticRow` 接入完整几何标记与 `rowDisappeared`，实时态回底调用 `scrollState.latest()` 且累计 `unseenCount`**
   - `optimisticRow` 挂载 `ChatScrollGeometryMarker(..., role: .row(opt.key))`、`rowChanged(opt.key, frame:)` 与 `rowDisappeared(opt.key)`。
   - `LatestMessagesButton` 在 `history != nil || location != nil` 时重载实时聊天；实时态仅调 `scrollState.latest()`。`unseenCount` 在 `!scrollState.atBottom && history == nil` 时仅对新到达的非本人确认消息递增，回到 `atBottom` 或切会话归零；左下角 `unreadThreadJumpPill` 根据 `scrollState.showLatest` 与 `unseenCount > 0` 动态预留右侧避让边距。

3. **`ChatText.wire()` 使用 `(?![A-Za-z0-9_])` 右边界 + `[@＠]`，`filterCommandChoices` 用 `ChatText.mention` 安全可读名并保留前导 `@`**
   - `wire()` 正则：`(?<![A-Za-z0-9._%+-])[@＠](<names>)(?![A-Za-z0-9_])`（精确对齐 Web `composer-mentions.ts:28-29`）。
   - `Completion` 对 `.command` 向后仅扫描 `^[A-Za-z0-9_:-]*`；`filterCommandChoices` 依据 `leadingAgentIDs` 过滤与插入，前置目标复用 `ChatText.mention(actor, participants:)` 自动避开重名歧义，保留 `ChatText.command(_:agentID:)` 既有 API。

4. **只读态经 `setDraft(id, "")` 彻底清空草稿（防 SQLite 冷启复活），移除 `persistAttempt` 过时主草稿清理块**
   - `clearReadOnlyDrafts(for:)` 通过 `setDraft(id, "")` 触发 SQLite 擦除并同时清空内存图片、文件、引用及 `"\(id):"` / `"\(id)::"` 全部话题草稿。
   - 移除 `persistAttempt` L3169-3176 过时清理块（`enqueueSend` 已在 0ms 同步清主草稿，不跨话题作用域，不误清发送后新打的同文案草稿）。

5. **`markConversationAllRead` 独立失败重试闭环 + 每轮刷新 `readRequest()` + 同步清零缓存根消息话题未读**
   - `submitReadBoundary` 返回 `Bool`；`markConversationAllRead` 每轮重新 `readRequest()`，保留 `(rootID, replyID)` 在成功时更新 `timelines[id]` 根消息 `thread?.unread_count = 0`，失败时置 `failedReadAllID = id` 与 `listError` 并接入 `retryListError()`。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `platform-exempt` | 本 unit 为 iOS 原生 SwiftUI 客户端专修（不改后端或共享契约）；Web 侧对应项已在独立批次 B（`bugfix-992`）完成 |
| `Desktop (macOS)` | `platform-exempt` | 复用 WebView，对应修复在批次 B（`bugfix-992`） |
| `Desktop (Windows)` | `platform-exempt` | 同上 |
| `iOS` | `native-sync` | 全部 16 项修复落地于 `src/IM/ios/NanoIM/Features/Chat/`，由真 iPhone 模拟器全量 `./src/IM/ios/scripts/build.sh unit-test`（含新增 `ChatText`、`ChatStore`、滚动几何与 `ChatListView` 单测）验证 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不改动 `apps/node` |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Group 1 · iOS 代码正确性与契约审查 | 16 项 P1/P2/P3 iOS 修复是否在源码、单测与 delta-spec 闭环且无回归（特别核验 `ChatText` 正则/重名/多 `@`、`ChatStore` 上传/草稿/只读/已读重试、`optimisticRow` 物理滚动几何与 `ThreadView` 缩略图/独立上传） | `change-code-review`（Gate 4） | 阅读全部 Swift diff 与 delta-spec，核验真 iPhone 模拟器 `./src/IM/ios/scripts/build.sh unit-test`（覆盖 `ChatTextTests`、`ChatConversationPreferenceTests`、`ChatStateTests`、`ChatLocalFirstTests`、`ChatScrollCoordinatorTests` 与新增测试）及 `docs_check.py` / `check_platform_parity.py` 输出 |

**关键旅程录屏**: 不录 — iOS 原生修改聚焦状态机、`ChatText` 正则与补全、滚动坐标与列表规则，未新增独立导航页或视觉改版；按仓内 `docs/development/change-workflow.md`（普通聊天列表与输入修复不新增 XCUITest 旅程）由真实 iPhone 模拟器全量 `build.sh unit-test`（含 UIKit `ChatScrollCoordinatorTests` 物理滚动验证与 SwiftUI 状态断言）确定性覆盖。

## 契约层增量 (delta-spec)

- `im/ios-client`: [specs/im/ios-client.md](specs/im/ios-client.md) — 以 `MODIFIED Requirements` 修订既有 6 项 canonical 契约（阅读连续性、个人助手管理、话题阅读回复、分段口述草稿、0ms 乐观发送与不锁输入框、首次配置与单人模式过滤）。

## 风险与回退

- 仅修改 iOS 原生代码，零后端/Web 耦合，单 PR 可独立回滚；不改 SQLite schema，零本地库迁移风险。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务（纯 iOS 客户端逻辑与 SwiftUI 视图修复）。

**Review 驱动方式**:
1. 真模拟器全量单测：`DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer NANO_IOS_SIMULATOR_ID=<udid> NANO_IOS_BUILD_ROOT=/tmp/nano-ios-build-bugfix-993 ./src/IM/ios/scripts/build.sh unit-test`
2. 仓内门禁：`python3 scripts/docs_check.py`、`python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref HEAD`

**验收前置**: 本机 Xcode 与可用 iPhone 模拟器。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-ios-chat-core-parity` | iOS 原生聊天 16 项发件箱、滚动、提及/Slash、话题草稿与一致性修复 | 无 | - | `src/IM/ios/NanoIM/Features/Chat/`、`src/IM/ios/Tests/` | `[reviewer]` 16 项缺陷全部闭环且无回归，五端矩阵与 delta-spec 一致；`[worker]` 补齐覆盖单测，真模拟器 `./src/IM/ios/scripts/build.sh unit-test` 全量通过且仓内门禁全绿 |
