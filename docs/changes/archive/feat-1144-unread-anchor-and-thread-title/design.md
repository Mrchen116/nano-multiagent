# feat-1144 主会话与侧边话题首次未读顶部定位、未读分隔线与话题回到底部设计

对应定稿 [spec](spec.md)。

> **范围拆分说明**：2026-12-24 经 J 确认，本单（第一单）聚焦「主会话与侧边话题首次未读顶部定位、未读分隔线与侧边话题右下角回到底部胶囊」；「侧边话题常驻标题、AI 总结与通知标题复用」已拆出留待后续独立新 unit，前期设计草稿保留于 [deferred-thread-title-notes.md](deferred-thread-title-notes.md)（非本单实施范围）。

## Changelog

- R1 初稿：完成合并版初稿设计。
- R2 修订：关闭 Gate 2 Round 1 全部 6 条 Findings（F1–F6）并获 Round 2 `Approved`。
- R3 范围收口（响应 J 2026-12-24 拆分拍板）：
  - 移除本单中「话题常驻标题、AI 总结、手动改名与通知标题复用」全部模块（归档至非规范参考文件 `deferred-thread-title-notes.md`，不开启第二单），使本单完全不触及数据库 schema 变更、Node/DSH/CLI 运行时、Desktop Rust 原生通知宿主与随包内置 Skills；
  - 保留并强化 R2 已闭环的 F1（`markConversationRead.receipt_message_ids` 自包含前向兼容、Web `directReadThroughId` 贴底门控与 iOS `ChatReadReceipts` / `ConversationView` / `ThreadView` 底边进视口）、F4（纯主时间线 `main_unread_count > 0` 门控、`last_read_message_id IS NULL` 倒序偏移、话题 `!before && !from_cursor` 与单次访问只锚定一次）及 F6（临近 800 行文件独立拆出）；
  - 显式强化「**只在进入时定位一次，读到中途绝不反复跳回第一条未读**」单向锁定状态机，与既往已合入的 `#868` / `#923` 及任何归因未明的无操作跳动严格区隔；
  - 同步收敛五端对齐矩阵（Desktop macOS / Windows 改为 `shared`，Node 改为 `platform-exempt`）、delta-specs（移出 `desktop-client.md`）与 M1–M4 里程碑。

## 现状分析

### 涉及范围

- **共享契约与生成物（`packages/product-contracts/`）**：
  - `src/im-chat-http.ts`：
    - `chatHttp.markConversationRead.body` 新增可选 `receipt_message_ids: z.array(string).max(100).optional()`；
    - `chatHttp.listMessages` 响应新增可选 `viewer_last_read_message_id?: string | null`、`first_unread_message_id?: string | null`；
    - `chatRelayHttp.thread` 响应新增可选 `viewer_last_read_message_id?: string | null`、`first_unread_message_id?: string | null`、`unread_count?: number`。
  - 运行 `tsx scripts/generate-client-contracts.ts` 同步更新 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
- **IM 服务端（`apps/im-server/`）**：
  - `src/messaging.ts` 与 `src/threads.ts`：
    - `markConversationRead` 前向兼容 `receipt_message_ids`（传入数组时仅更新数组内本会话/话题作用域消息的 `message_receipts.status=2`，`[]` 时跳过更新；省略时保持既有 `rowid <= m.rowid` 逻辑兼容旧端）；
    - `listMessages` 首屏（`!q.before_message_id` 且非 gateway 真人成员）按纯主时间线未读口径计算并返回 `viewer_last_read_message_id` 与 `first_unread_message_id`；
    - `thread` 首屏（`!q.before && !q.from_cursor` 且非 gateway 真人成员）按 `thread_follows` 与 `thread_deliveries` 返回 `viewer_last_read_message_id`、`first_unread_message_id` 与 `unread_count`。
- **Web 与 Desktop 共享前端（`src/IM/frontend/src/`）**：
  - 新增独立模块（严守 800 行源码门禁）：
    - `features/chat/components/use-unread-anchor.ts`：单次访问仅执行一次的首次未读顶部锚定、有界向前回拉（最多 3 页）、访问期锁定「以下为新消息」分隔线与首帧防误清护盾。
    - `features/chat/components/use-thread-scroll.ts`：侧边话题可中断三态滚动机（`following | browsing | jumping`）、右下角「回到底部 / N 条新消息」胶囊状态与底边渐进未读水位线。
  - 轻量接入：`features/chat/components/use-message-scroll.ts`（681 行）、`use-message-read-boundary.ts`（贴底态才使用 `directReadThroughId`，调用 `/read` 传 `receipt_message_ids: []`）、`message-pane.tsx`（740 行）、`thread-column.tsx`（1364 行）、`chat-api.ts`、`i18n/{zh,en}.json`。
- **iOS 原生客户端（`src/IM/ios/NanoIM/`）**：
  - 新增独立模块 `Features/Chat/ChatUnreadAnchor.swift`（承接首次未读单次消费状态机与锚定辅助结构，避免撑爆 773 行的 `ChatModels.swift`）。
  - 修改 `Features/Chat/ChatReadReceipts.swift`（显式 `Encodable` `/read` 请求体，透传 `receipt_message_ids`）、`ConversationView.swift`（首帧护盾、单次首次未读锚定、访问期锁定分隔线、底边进视口渐进个人未读）、`ThreadView.swift`（首条未读与 `.defaultScrollAnchor(.bottom)` / 初始 `followsTail` 解耦、有界 6 页回拉、右下角可中断「回到底部 / N 条新消息」胶囊、缓存首绘不抢滚）、`ChatTimelineReader.swift` 与生成契约。

### 既有约束

- 严守 `AGENTS.md` 架构红线与 `scripts/check_source_size.py` 800 行单文件门禁：`ChatModels.swift`（773 行）、`message-pane.tsx`（740 行）、`use-message-scroll.ts`（681 行）与存量 `thread-column.tsx`（1364 行）的新增逻辑均独立拆入新模块。
- 不修改数据库表结构（零 schema 迁移）、不触及 `apps/node/`、`packages/dsh-integration/`、`packages/cli-runtime/`、`packages/personal-assistant/`、Desktop Rust 原生代码或随包内置 Skills。
- 向后兼容滚动升级：旧客户端忽略新增响应字段；旧客户端调用 `/read` 省略 `receipt_message_ids` 时保持既有回执行为；新客户端对旧服务端（缺省 `first_unread_message_id`）自然退回既有无未读行为，零崩溃、零白屏。

### 可复用能力

- **数据库已读水位线**：`conversation_participants.last_read_message_id`、`thread_follows.last_read_message_id` 与 `thread_deliveries(message_id, user_id, unread)` 均已持久化；`apps/im-server/src/threads.ts` 的 `unreadThreadBreakdown` 与 `markThreadRead` 已支持主/话题未读分离统计及按任意中间 `message_id` 精确部分推进未读。
- **主消息流回到底部状态机**：`src/IM/frontend/src/features/chat/components/use-message-scroll.ts` 已具备 `following | browsing | jumping` 可中断平滑滚动、`> 1.5×` 视口高度防 `content-visibility` 悬空直跳与 `scrollend` + 700ms 兜底落定。

### 相关历史与相邻基线

- **最新核对基线**：`origin/develop @ 2178374a0`。
- **既往滚动跳动修复与未归因问题界线**：
  - `#868`（点回底/发消息后被拉回）与 `#923`（iPhone 离线提示被遮导致上拉回弹）均已合入并包含在 `v2.13.0`；
  - 若存在尚未定位根因的「会话中无操作反复往上跳」，本单不宣称已修复该问题，也不与其混为一谈；本单从设计上通过不可逆的 `initialAnchorState` 单向状态机严格保证**首次未读锚定绝不会在阅读中途再次触发回跳**。
- **相邻在研 PR `#920`（`bugfix-1129-message-receipt-semantics`）协同边界**：
  - 本单不依赖 `#920` 合入顺序，在 `im-chat-http.ts` 与 `apps/im-server/src/messaging.ts:2180-2182` 自包含实现与 `#920` 同名同型的可选 `receipt_message_ids?: string[]` 兼容逻辑；
  - 个人未读水位线推进与点击「回到底部」清未读均传 `receipt_message_ids: []`，确保跳过未露面消息时只清个人未读、绝不误报对外「已读」回执，与 `#920` 逐条前台可见区对外回执严格正交。
- **相邻在研 PR `#925`（`feat-1134-desktop-four-pane-workspace`）协同边界**：
  - 当主会话或侧边话题停留在首次未读顶部且尚未贴底时，`isPinnedToBottom()` 必须为 `false`（`mode === "browsing"`），确保桌面四栏拖宽或切换聚焦态时 `#925` 的 `useReflowReadingAnchor` 保持当前未读阅读位置而非强行拉底。

## 架构总览

```mermaid
flowchart LR
  subgraph IM["IM Server (apps/im-server)"]
    DB[(Existing SQLite Tables:\nmessages, conversation_participants,\nthread_follows, thread_deliveries)]
    LIST["GET /conversations/:id/messages\n(initial page: pure main first_unread_message_id)"]
    THRD["GET /conversations/:id/threads/:root\n(!before && !from_cursor: thread first_unread_message_id)"]
    READ["POST /conversations/:id/read\n(+ optional receipt_message_ids)"]
  end

  subgraph Clients["Web / Desktop (shared frontend) & iOS (native SwiftUI)"]
    ONCE["Entry-Once Unread Anchor State Machine\n(pending -> anchored | skipped -> done)\nNever re-anchors mid-read"]
    DIV["Visit-Latched Divider\n'以下为新消息'"]
    PROG["Bottom-Edge Visible Watermark\n(suppressInitialRead guard,\nreceipt_message_ids: [])"]
    PILL["Interruptible Back-to-Bottom Pill\n(Main + Side Thread)\nfollowing | browsing | jumping"]
  end

  DB --> LIST
  DB --> THRD
  LIST --> ONCE
  THRD --> ONCE
  ONCE --> DIV
  ONCE --> PROG
  ONCE --> PILL
  PROG -- "monotonic partial read" --> READ
  PILL -- "tail read on settle\n(receipt_message_ids: [])" --> READ
```

## 关键决策

### 1. 服务端权威首次未读标识（纯主时间线口径与 `NULL` 水位线）

1. **主时间线 `GET /im/v1/conversations/:id/messages`**（仅首屏 `!q.before_message_id` 且非 gateway 真人成员）：
   - 通过 `conversation_participants` 与 `unreadThreadBreakdown` 获取纯主时间线未读数 `mainUnreadCount`（**严禁**直接复用混含话题未读的 `listUnread()`）。
   - 当 `mainUnreadCount <= 0`、或查看者为 `observer`/非成员时，返回 `first_unread_message_id: null` 与 `viewer_last_read_message_id`。
   - 当 `mainUnreadCount > 0` 时，复用与主时间线未读计数完全同源的合格主消息 SQL 谓词（普通会话 `thread_root_id IS NULL AND sender_user_id != viewer`；外部影子会话沿用对端入站条件并排除 `context_only` 与主人镜像）：
     - 若 `last_read_message_id` 非空且可解析到 `mainWatermark`：取 `rowid > mainWatermark` 最早一条合格主消息（`ORDER BY rowid ASC LIMIT 1`）；
     - 若 `last_read_message_id IS NULL`（例如用户新加入一个已有历史消息的群后刚收到 1 条新消息，或全新会话首次未读）：按合格主消息倒序取第 `mainUnreadCount` 条（`ORDER BY rowid DESC LIMIT 1 OFFSET ?`，参数 `mainUnreadCount - 1`），精确命中刚到达的首条未读而非几周前的第 1 条历史消息。
2. **侧边话题 `GET /im/v1/conversations/:id/threads/:root_id`**（严格限定 `!q.before && !q.from_cursor` 且非 gateway 真人成员）：
   - 查询 `thread_follows` 的 `last_read_message_id` 与 `unread_count`，并从 `thread_deliveries`（`user_id=? AND unread=1`）关联 `messages` 取 `ORDER BY m.rowid ASC LIMIT 1` 作为权威 `first_unread_message_id`；未关注或无未读返回 `null` / `0`。
3. **回执解耦前向兼容（`POST /im/v1/conversations/:id/read`）**：
   - 在 `packages/product-contracts/src/im-chat-http.ts` 为 `chatHttp.markConversationRead.body` 新增可选字段 `receipt_message_ids: z.array(string).max(100).optional()`；
   - 在 `apps/im-server/src/messaging.ts:2180-2182`：显式传入 `receipt_message_ids` 数组时仅对白名单内且属于该会话/话题作用域的消息更新 `message_receipts.status=2`（`[]` 时跳过更新）；省略时维持旧 `rowid <= m.rowid` 水印更新行为，兼容旧版客户端且不依赖 `#920` 合入顺序。

### 2. 「只在进入时定位一次」单向状态机与阅读中零回跳保证

为杜绝任何场景下阅读中途被反复拉回第一条未读，Web/Desktop（`use-unread-anchor.ts`）与 iOS（`ChatUnreadAnchor.swift`）统一采用按访问作用域 `(conversationId, rootId ?? null, visitKey)` 隔离的**不可逆单向状态机**：

- **状态流转**：`idle` → `paging`（仅当 `first_unread_message_id` 早于首屏分页且未达补拉上限）→ `anchored`（终态）或 `skipped`（终态）。
- **终态锁定（永不二次触发）**：一旦进入 `anchored` 或 `skipped`，本次访问期内后续触发的任何 `GET /messages` / `GET /threads/:root_id` 重拉（例如新消息到达触发缓存刷新、重连刷新、`from_cursor` 增量刷新或跨端 `conversation.read` 事件），一律**忽略 `first_unread_message_id` 锚定逻辑**，绝不再次滚动视口！
- **用户主动意图优先（立刻熔断）**：
  - 在 `idle` 或 `paging` 期间（包括桌面历史缓存首绘或 iOS 本地磁盘缓存首绘后等待在线确认期间），一旦用户发生任意主动滚动手势（wheel / touch / scrollbar / 拖拽）或点击定位/发送消息，立即转入 `skipped` 终态——联网返回后仅被动插入「以下为新消息」分隔线，**绝不抢滚拉走用户当前阅读位置**。
- **三档进入优先级**：
  1. 显式消息定位目标（`focusMessageId` / `targetId` / 引用跳转 / 搜索定位）→ 立即置为 `skipped`，优先定位并高亮目标消息；
  2. 存在 `first_unread_message_id != null` → 定位至目标消息顶部（留 `12px` 顶边距完整露出上方「以下为新消息」分隔线，由滚动容器自然钳制至 `maxScrollTop`，短未读一屏可见时**绝不在底部强行制造空白占位**），然后置为 `anchored`；
  3. 无未读（`first_unread_message_id == null`）→ 置为 `skipped`，完整沿用既有阅读位置恢复 / 尾部呈现规则。
- **超首屏未读有界回拉**：若 `first_unread_message_id` 早于首屏窗口，在用户尚未手动滚动的前提下自动向前回拉（Web/Desktop 最多 3 页 ≈ 200 条，iOS 话题最多 6 页 ≈ 90 条）；命中即锚定顶部；超出上限则诚实锚定至已加载最早未读顶部，保留上方「加载更早消息/回复」按钮，不无限拉库。
- **访问期锁定分隔线与视觉克制（不闪烁消失、不高亮首条未读）**：
  - 一旦确定本次访问的 `entryFirstUnreadId`，将「以下为新消息」分隔线锚定在 `entryFirstUnreadId` 上方直至离开或切换会话/话题；即使短未读进门即同屏看清全部消息并同步清了未读，分隔线仍稳定保留在本次访问期内，避免闪烁 100ms 即消失。
  - **视觉规范（经 J 确认）**：① 首条未读消息气泡与普通消息气泡完全一致，**不加额外高亮、描边或外框**（显式定位引用/搜索/深链目标消息时的 `.im-work-message-target` 高亮提示保持不变）；② 「以下为新消息」分隔线采用安静的阅读分界样式——可读的小号灰字居中、两侧浅灰细线，**不使用紫色胶囊底色/边框，也不在分界线上显示未读数字**（未读/新消息计数仅呈现在右下角「回到底部 / N 条新消息」胶囊）。

### 3. 防进门秒清零与底边进入视口渐进个人未读水位线

- **首帧护盾（`suppressInitialRead`）**：进入可能存在未读的会话或话题时锁定自动已读上报，直到完成首帧锚定（Web 双 `requestAnimationFrame`，iOS 首次 `scrollTo` 几何落定）并确认稳定后才解除，杜绝 DOM 填充瞬间触发底部 `scroll` 误清零竞态。
- **Web `use-message-read-boundary.ts` 精确门控**：
  - 移除挂载即无条件 `reportReadBoundary()` 的旧路径；
  - 仅当视口**真实处于贴底态**（`distanceFromBottom <= NEAR_BOTTOM_PX` 且无下方未露底边的消息）时，才允许使用 `directReadThroughId ?? findLastReadableMessageId(messages)`；
  - 当停在首次未读顶部或处于 `browsing` 态时，仅扫描**底边已进入可视区**（`rect.bottom <= containerRect.bottom + 8`）的最新消息作为单调上界上报，绝不被私聊 `directReadThroughId` 提前覆写！
  - 单条高度超出一屏的 Agent 长未读消息进门停在其顶部时底边尚在视口下方，因此**即使未读仅 1 条也不会进门秒清零**，待用户向下滚动看到其底部或点击「回到底部」后才收敛清零；所有个人水位线推进均附带 `receipt_message_ids: []`。
- **iOS 同步改造（`ChatReadReceipts.swift`、`ConversationView.swift`、`ThreadView.swift`）**：
  - `ChatReadReceipts.swift` 将 `/read` 请求体改为显式 `Encodable` 结构体，携带 `last_read_message_id` 与 `receipt_message_ids: [String]?`（个人水位线与回到底部传 `[]`）；
  - `ConversationView.swift` 在 `suppressInitialRead` 期间跳过自动 `markRead`，并将个人水位线判定从「露出 `>= 44pt` 即已读」收紧为「**底边进入可视区**」，保证单条超屏长回复进门不清零；
  - `ThreadView.swift` 在存在待锚定 `first_unread_message_id`（或进入已知未读话题待联网确认）时，不启用 `.defaultScrollAnchor(.bottom, for: .initialOffset)` 且初始 `followsTail = false`，移除 `.task` 进门即 `markRead(tailID)` 的旧路径，改由锚定后随底边进视口或点击回到底部收敛个人未读。

### 4. 侧边话题右下角可中断「回到底部 / N 条新消息」胶囊

- **Web / Desktop（新建 `use-thread-scroll.ts`）**：
  - 复刻主消息流 `use-message-scroll.ts` 经验证的三态机（`following | browsing | jumping`），与主时间线体验一致，且正在 `browsing` 上翻历史时新到达回复绝不拉动滚动位置；
  - **显隐规则**：离底距离 `> 200px`、或停在未读顶部且下方仍有未读（`remainingUnreadBelow > 0`）时在输入栏右上方展示；贴底（`<= 80px` 且无下方未读）时隐藏；
  - **文案**：下方剩余未读与离底期间新到达合计 `N > 0` 展示「`N 条新消息` / `{n} new`」，否则展示「`回到底部` / `Back to bottom`」；
  - **点击与打断**：点击后立即隐藏胶囊；距离 `<= 1.5 × clientHeight` 平滑滚动，超长距离直跳防 `content-visibility` 悬空；通过 `scrollend` + `700ms` 兜底确认贴底后切回 `following` 并推进个人未读至尾部（带 `receipt_message_ids: []`）；滚动中途用户滚轮/触摸/拖动滚动条、切换话题或关闭话题立即调用 `cancelJumpTracking()` 切回 `browsing`，绝不卡死；
  - 与 `#925` 协同：暴露 `isPinnedToBottom()` 等于 `mode === "following"`，锚定在未读顶部时返回 `false`。
- **iOS（`ThreadView.swift`）**：
  - 在底部输入框右上方叠加与 `ConversationView.swift` 一致的悬浮胶囊（`↓ 回到底部` / `↓ N 条新消息`）；
  - 点击调用 `ScrollViewProxy.scrollTo(tailAnchorID, anchor: .bottom)`，落定后切回 `followsTail = true` 并收敛话题个人未读（带 `receipt_message_ids: []`）；用户拖拽（`userScrolling`）或离开话题立即取消跟底。

## 前端原型

本单独立可交互原型位于 [prototype.html](prototype.html)（仅含第一单范围，已彻底移除已拆出的话题常驻标题/招牌/改名/通知复用演示，按 `frontend-experience-review` 原型规范提供深色评审顶栏、决策清单、图例、橙色「仅演示」控件与无抖动「标出本次新增」开关）。技术设计审查（Gate 2）**不替代**用户对本原型的视觉与交互对齐，待用户复核确认后再启动实施。

| 区域 / 状态 | 约束级别 | 真实产品入口 | Viewport / 状态 | Milestone 退出标准 |
|---|---|---|---|---|
| 弱化「以下为新消息」分隔线 + 首条未读气泡无高亮 | `must-match` | `message-pane.tsx`、`thread-column.tsx`、`ConversationView.swift`、`ThreadView.swift` | 桌面三栏（≥1200px）与 iPhone 竖屏（390px）；超屏长未读、短未读 | 小号灰字居中 + 两侧浅细线、无紫色胶囊、无分界处数字；首条未读气泡与普通气泡完全一致（不加高亮/描边）；访问期内稳定保留不闪烁消失 |
| 单次进入首条未读顶部锚定 + 防中途回跳 + 短未读不留白 | `must-match` | 同上 | 超屏长未读、短未读、阅读中来新消息、无未读、引用/搜索定位 | 进门仅定位一次至首条未读顶部且不清零下方未露底边未读；短未读同屏不留白；阅读中途刷新/新消息绝不二次回跳或拉底；无未读沿用原规则；显式引用/搜索定位保留目标高亮 |
| 侧边话题右下角「回到底部 / N 条新消息」胶囊 | `must-match` | `thread-column.tsx`、`ThreadView.swift` | 桌面右侧话题栏 & iPhone 话题页；离底/未读顶部/来新消息/上滑打断 | 位置与主会话一致、不遮挡输入框和消息操作；点击立即隐藏并平滑滚至底部、中途反向滑动立即打断不卡死；落底清个人未读且传 `receipt_message_ids: []` 不误发对外已读回执 |
| 桌面/手机导航外壳切换细节（三栏同屏 vs 推入返回） | `may-adapt` | 桌面三栏聊天页 / iOS NavigationStack | 桌面三栏 vs iPhone 单栏 | 沿用两端既有导航结构，无需为本单重构会话切换外壳 |
| 左侧其他会话、搜索框、顶部评审栏、橙色虚线标注与底栏状态条 | `out-of-scope` | — | 仅原型背景与评审辅助 | 真实产品呈现实际会话列表与聊天功能；不引入任何评审顶栏、橙色虚线框或演示状态条；话题顶栏保持现有「话题」（常驻标题留待后续新 unit） |

## 接口与数据流

- **数据库**：无 schema 迁移（完全复用既有 `conversation_participants`、`thread_follows`、`thread_deliveries`、`message_receipts`）。
- **HTTP 契约增量（`packages/product-contracts/src/im-chat-http.ts`）**：
  1. `POST /im/v1/conversations/:conversation_id/read`（`chatHttp.markConversationRead.body`）：新增可选 `receipt_message_ids?: string[]`（上限 100）。
  2. `GET /im/v1/conversations/:conversation_id/messages`（`chatHttp.listMessages`，首屏 `!before_message_id`）：新增可选 `viewer_last_read_message_id?: string | null`、`first_unread_message_id?: string | null`。
  3. `GET /im/v1/conversations/:conversation_id/threads/:root_id`（`chatRelayHttp.thread`，仅 `!before && !from_cursor`）：新增可选 `viewer_last_read_message_id?: string | null`、`first_unread_message_id?: string | null`、`unread_count?: number`。
- **生成物**：运行 `tsx scripts/generate-client-contracts.ts` 更新 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js`，验证 `pnpm run check:client-contracts` 与 `pnpm run inventory:contracts`。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | native-sync | 修改 `src/IM/frontend/src/`（新增 `use-unread-anchor.ts`、`use-thread-scroll.ts`，接入 `use-message-scroll.ts`、`use-message-read-boundary.ts`、`message-pane.tsx`、`thread-column.tsx`、`chat-api.ts` 与 `i18n/{zh,en}.json`），通过 Vitest 单测/集成测试、800 行门禁与隔离 Chromium 真实体验验收。 |
| Desktop (macOS) | shared | 主窗口 WKWebView 完整共享 `src/IM/frontend/src/` 全部未读锚定、分隔线与话题回到底部实现；本单不涉及 macOS 原生 Rust 宿主、托盘通知或本地 IPC 变更，通过共享前端测试与隔离桌面窗口抽验覆盖。 |
| Desktop (Windows) | shared | 主窗口 WebView2 完整共享 `src/IM/frontend/src/` 全部实现；无 Windows 原生宿主、命名管道或安装器变更。 |
| iOS | native-sync | 新增 `ChatUnreadAnchor.swift` 并修改 `src/IM/ios/NanoIM/Features/Chat/`（`ChatReadReceipts.swift`、`ConversationView.swift`、`ThreadView.swift`、`ChatTimelineReader.swift`）及重新生成 `GeneratedContracts.swift` / `NativeHTTPValidation.js`，对齐主会话与话题首次未读顶部锚定、不强行留白、单次定位防回跳、底边渐进未读、`receipt_message_ids: []` 与话题右下角回到底部胶囊；通过 iOS 编译、单元测试与模拟器验收验证。 |
| Node (macOS / Windows / Linux) | platform-exempt | 本单拆分后为纯 IM 服务端查询/已读接口与 Web/Desktop/iOS 前端阅读锚定交互变更，不涉及 Node 运行时、Gateway、DSH、外部 CLI 或 PA 逻辑。 |

## 本次审查安排

| 分组 | 能力与阶段 | 决定性证据 |
|---|---|---|
| IM 首次未读接口、`/read` 回执解耦与三端单次锚定状态机 | change-code-review（独立 full） | IM/Web/iOS 自动化测试全绿、`check:client-contracts` / `inventory:contracts` / `check_source_size.py` 通过、`#920` 个人未读与对外回执解耦验证、`NULL` 水位线与单次锚定防回跳反例核对、delta-spec 核对 |
| 主会话与侧边话题真实阅读与滚动体验 | frontend-experience-review + product-journey-review（独立） | 隔离真实栈在 Chromium（常规桌面、窄窗、移动端宽度、中英文）与 iOS 模拟器实测：超屏长回复进门停首条未读顶部+分隔线且不清零、短未读同屏显示且底部无多余留白、阅读中途收到刷新/新消息绝不跳回第一条未读、上翻不被拉走、话题右下角回到底部点击与中途打断、无未读/指定消息定位回归正常与零控制台错误 |

无新增或修改 Agent 工具、主会话系统提示词、Node 运行时或随包内置 Skills（`packages/personal-assistant/assets/skills/`），不涉及 `agent-context-review`。

## 契约层增量 (delta-spec)

归并阶段将以下 3 份增量合入对应 current spec，并同步更新 `docs/specs/im/spec.md` 中 `conversations-messages.md`、`web-chat-ux.md` 与 `ios-client.md` 的 Requirement 计数（不触及 `desktop-client.md`）：

- [conversations-messages.md 增量](specs/im/conversations-messages.md)：主时间线与话题首屏查询暴露权威 `first_unread_message_id` / `viewer_last_read_message_id` 及 `/read` 可选 `receipt_message_ids` 解耦。
- [web-chat-ux.md 增量](specs/im/web-chat-ux.md)：Web 与共用前端的 Desktop 主会话与侧边话题单次首次未读顶部锚定、访问期锁定分隔线、短未读不强行留白、底边渐进未读与侧边话题可中断回到底部胶囊。
- [ios-client.md 增量](specs/im/ios-client.md)：iPhone 主会话与侧边话题单次首次未读顶部锚定、访问期锁定分隔线、短未读不强行留白、底边渐进未读与 `ThreadView` 右下角可中断回到底部胶囊。

## 风险与回退

- **风险 1（首帧滚动误清未读与阅读中二次回跳）**：DOM 挂载、私聊 `directReadThroughId`、iOS `.defaultScrollAnchor(.bottom)` 或实时刷新可能触发误清或反复回跳。**缓解**：不可逆单向状态机（`idle -> paging -> anchored | skipped`）严格保证单次访问仅锚定一次；`suppressInitialRead` 锁住首帧；个人未读仅随消息底边进视口推进且仅贴底态放行 `directReadThroughId`；用户任何主动滚动立即熔断锚定。
- **风险 2（与 `#920` / `#925` 合并顺序冲突与 800 行门禁）**：**缓解**：自包含实现 `/read` `receipt_message_ids` 同名同型兼容；新逻辑独立拆入 `use-unread-anchor.ts`、`use-thread-scroll.ts`、`ChatUnreadAnchor.swift`，不把临近上限文件推过 800 行；锚定未贴底时 `isPinnedToBottom() = false` 兼容 `#925` 重排锚定。
- **风险 3（与用户提及的未归因跳动混淆）**：**缓解**：设计、文档与验收用例均明确区分本单新增的首次未读锚定与历史 `#868`/`#923` 及待排查的无操作跳动，绝不虚报已修复未归因缺陷。
- **回退方案**：零数据库 schema 变更，所有新增 HTTP 字段均为可选扩展，支持整单代码无损回退。

## Runbook for Reviewer

1. **契约、类型与门禁检查**：
   - `pnpm run check:client-contracts`、`pnpm run inventory:contracts`、`pnpm typecheck`、`python3 scripts/check_source_size.py`、`.venv/bin/python scripts/docs_check.py`。
2. **分包自动化测试**：
   - `apps/im-server`：首次未读标识（普通/外部影子/新入群 `last_read_message_id IS NULL`/仅话题未读不误判主未读/未关注群话题/`from_cursor` 不发锚点）、`/read` `receipt_message_ids: []` 不改 `message_receipts`、旧端省略 `receipt_message_ids` 兼容。
   - `src/IM/frontend`（Vitest）：主会话与话题超屏长未读定位+分隔线+单条超屏长回复进门不被 `directReadThroughId` 清零、短未读同屏展示不留白、阅读中途实时刷新/新消息到达绝不二次跳回第一条未读、上翻不被新消息拉走、话题回到底部带 `receipt_message_ids: []` 且中途上滑打断不卡死、无未读/显式消息定位保持原行为。
   - `src/IM/ios`：编译与单元测试（首次未读单次定位、短未读不留白、底边渐进未读与 `receipt_message_ids: []`、缓存首绘主动滚动熔断不抢滚、话题回到底部与拖拽打断）。
3. **隔离真实栈实测**：
   - 使用 `./scripts/e2e-up.sh` 启动隔离 IM 与前端，构造主会话及侧边话题的「单条超屏长未读」「多条超屏未读」「1–2 条短未读」「无未读」「显式定位链接」五组场景，在 Chromium（桌面/窄屏/移动）与 iOS 模拟器逐项验收，随后 `./scripts/e2e-down.sh` 回收端口与临时目录。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-contracts-im | 共享契约、首屏首次未读标识与 `/read` 回执解耦 | 无 | G1 | `packages/product-contracts/src/im-chat-http.ts`（及生成物）、`apps/im-server/src/{messaging,threads}.ts` | [worker] 契约生成与 `inventory:contracts` 全绿，IM 单测覆盖纯主时间线 `main_unread_count` 门控、`NULL` 水位线倒序偏移、话题 `!before && !from_cursor` 及 `/read` `receipt_message_ids` 兼容。[reviewer] 核对向后兼容与 `#920` 语义边界。 |
| M2-web-desktop | Web/Desktop 首次未读单次锚定、分隔线与话题回到底部 | M1-contracts-im | G2 | `src/IM/frontend/src/features/chat/`（新增 `use-unread-anchor.ts`、`use-thread-scroll.ts`，接入 `use-message-scroll.ts`、`use-message-read-boundary.ts`、`message-pane.tsx`、`thread-column.tsx`、`chat-api.ts`、`i18n/{zh,en}.json`） | [worker] Vitest、构建与 `check_source_size.py` 全绿；覆盖超屏不清零、短未读不留白、阅读中途零回跳、上翻不拉走、话题回底可打断与 `receipt_message_ids: []`。[reviewer] 核对首帧护盾、`directReadThroughId` 门控与 `#925` `isPinnedToBottom()` 协同。 |
| M3-ios-sync | iOS 主会话与侧边话题首次未读单次锚定、分隔线与话题回到底部 | M1-contracts-im | G2 | `src/IM/ios/NanoIM/Features/Chat/`（新增 `ChatUnreadAnchor.swift`，修改 `ChatReadReceipts.swift`、`ConversationView.swift`、`ThreadView.swift`、`ChatTimelineReader.swift`）及生成契约 | [worker] iOS 编译、单元测试与 `check_source_size.py` 全绿，与 Web 行为完全对称。[reviewer] 核对 `.defaultScrollAnchor(.bottom)` 解耦、底边进视口与离线缓存主动滚动熔断。 |
| M4-verify-close | 隔离全链路实测、独立体验审查、契约归并准备与收尾 | M2-web-desktop, M3-ios-sync | G3 | 隔离实测、独立代码/体验/旅程审查、归并 current specs（更新 `docs/specs/im/spec.md` 计数）、门禁检查与交付 | [worker] 全套测试与隔离实测绿、delta-spec 与计数一致。[reviewer] 独立代码审查与体验/旅程审查零阻塞通过。 |
