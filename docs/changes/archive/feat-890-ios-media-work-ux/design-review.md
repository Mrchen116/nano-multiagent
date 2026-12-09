# Design Review — feat-890-ios-media-work-ux

## Round 1

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `3c8479e8-6782-49ab-a760-0acff06af4d8`)
- **target**: `docs/changes/feat-890-ios-media-work-ux/spec.md` (v1), `docs/changes/feat-890-ios-media-work-ux/design.md` (v1), `docs/changes/feat-890-ios-media-work-ux/milestones/M1/.gitkeep`
- **worktree**: `/Users/czj/Repos/nano-multiagent/.worktrees/feat-890-ios-media-work-ux`
- **review_mode**: `full`
- **mode_reason**: Gate 2 Round 1 首次全量审查，覆盖发图乐观队列、全屏可缩放图片浏览器、工作面板动态高度与文案/样式三处 iOS 原生设计，并加载 `frontend-experience-review` 设计模式核对原图与已确认原型。
- **started_at**: `2026-12-08T02:29:15+09:00`
- **completed_at**: `2026-12-08T02:35:42+09:00`
- **duration**: `6m 27s`

### Verdict

**Changes Requested** — `2 CRITICAL / 3 WARNING / 2 NOTE`

核心方向（发图走路线 A 接入乐观队列、看图走 `.fullScreenCover` + `UIScrollView`、工作面板动态高度 + 纯函数标题投影）整体正确且贴合用户原话与已确认设计原型；但在与当前代码库 `ChatStore.swift`、`ChatRepository.swift`、`ChatMessageView.swift`、`MediaViews.swift`、`InteractiveCardView.swift`、`AgentActivityView.swift`、`ChatWorkNavigation.swift` 逐项核对后，发现 **2 处会导致运行时丢气泡/布局跳变的 CRITICAL 设计缺口**与 **3 处会影响取消安全/撤销清理/动态 detent 切换与失败重试体验的 WARNING 缺口**，需先在 `design.md` 中收口后再进入 M1 实施。

### Coverage 与证据

- **现状断言与真实代码入口核实**：逐文件核对 `docs/specs/im/ios-client.md`、`ChatModels.swift`、`ChatStore.swift`、`ChatAPI.swift`、`ChatRepository.swift`、`ConversationView.swift`、`OptimisticSendRow.swift`、`ChatMessageView.swift`、`MediaViews.swift`、`InteractiveCardView.swift`、`MarkdownView.swift`、`ThreadView.swift`、`Transport.swift`、`AvatarIdentity.swift`、`AgentActivityView.swift`、`AgentWorkModels.swift`、`ChatWorkNavigation.swift` 及 `ChatStateTests.swift` / `OptimisticSendTests.swift`。
  - 核实通过：三处问题根因与现状代码一致（`ConversationView.swift:466-498` 固定 `maxHeight: 140` 贪婪 `ScrollView` + 常驻灰按钮 + `+` 变沙漏；`MediaViews.swift:64-104` 白底 `.sheet` + `NavigationStack` 不可缩放 `ImagePreview`；`AgentActivityView.swift:115-137` 仅在 `184` 与 `.medium` 二选一且 `idle` 分支在有进行中子项时回落为「助手当前空闲」）。
  - 核实发现实质偏差：见 `DR-1`–`DR-5`（`enqueueSend` 过早冻结 `requestBody`、`reloadPending` 清除未落库失败照片气泡、`ChatMessageView` 多图仍竖排与 `OptimisticBubbleView` 网格不一致导致收敛跳变、`ProtectedImageView` 未接入 `ChatStore` 缓存边界、`InteractiveCardView.swift:92` 仍以 `.sheet` 呈现 `ImagePreview`、`AgentActivityView.swift:111` 的 `detent != .large` 逻辑与动态高度冲突）。
- **关键决策与架构职责判断**：
  - 复用 `OptimisticMessage` 乐观发送链路、沿用 `uploadDrafts` 给普通文件、用 UIKit `UIScrollView` 做缩放、用 `onGeometryChange` + 纯函数投影重构工作面板，方向合理且依赖边界符合 `AGENTS.md`（纯 iOS 客户端内改动，不触碰服务端/Node/Web/Desktop）。
  - 架构职责修正点：`localMediaCache` 不应仅挂在 `ChatStore` 存原始 `Data`（`ProtectedImageView` / `AttachmentView` 在 `MarkdownView` / `InteractiveCardView` 中并无 `ChatStore` 引用），应仿照现有 `AvatarImageStore`（`AvatarIdentity.swift:164-261`）抽为账号作用域的内存 `UIImage` LRU 缓存并通过 `@Environment` 注入，同时按 `conversationID` 支持撤权精准清理；多图网格渲染应由 `ChatMessageView` 统一承接乐观态与确认态，避免双份排版发散。
- **前端体验设计判断（`frontend-experience-review` 设计模式）**：
  - 独立审阅了已获用户确认的三张路线 A 原型图（`design-01-before-vs-after.png`、`design-02-main-flow-storyboard.png`、`design-03-route-a-vs-route-b.png`）：iOS 原生场景遵循 [原型边界] 跳过 HTML 原型合理，既有三张对照板已充分表达发图四态，工作面板与全屏看图设计明确无需再补原型。
  - 对照 `design-02-main-flow-storyboard.png` 面板 ②→③，若不在 `ChatMessageView` 同步引入相同双列/多图网格，确认态会瞬间跳变为竖排大图，直接违背原型与 `spec.md`；对照 `spec.md` 场景 2，`ImagePreview` 缺原图加载失败后的明确提示与重试入口（`DR-5`）；对照 `spec.md` 场景 1 末尾，普通文件上传条去空白与条件展示「仅发送文字，保留附件」尚未落入接口说明（`DR-5`）。
- **五端对齐矩阵与 `docs_check.py` 规则核实**：
  - `design.md` `## 五端对齐矩阵` 完整覆盖 `Web`、`Desktop (macOS)`、`Desktop (Windows)`、`iOS`、`Node (macOS / Windows / Linux)` 5 行，处置词合法（`platform-exempt` / `native-sync`），理由充分。
- **本次审查安排与 Runbook 核实**：
  - 实施收口安排 `change-code-review` + `frontend-experience-review` 并使用隔离回环 `apps/im-server` + 独占新建 iPhone 17 Pro 模拟器复核三路径与 `design-01-before-vs-after.png` 长图放大读小字，证据方法充分，无生产写入或未授权步骤。
- **契约层增量（`delta-spec`）与 `M1` Milestone 核实**：
  - 锚定 canonical target `docs/specs/im/ios-client.md` 中 `Requirement: 原生媒体操作受会话授权约束` → `Scenario: 选择与分享`（L166-171）与 `Requirement: 原生 Work 可从当前活动、具体交付与派工关系进入` → `Scenario: 查看活动与追溯回复`（L331-340）准确，不与 `Scenario: 浏览聊天中的受保护图片`（L378-380）冲突；小幅补全建议见 `DR-7`。
  - 一次性部署迁移：无（确认不涉及数据表迁移或服务端变更）。

### 历史问题闭环

Round 1 首次审查，无历史问题。

### Issues

#### DR-1 (`CRITICAL`) — 未落库的照片乐观发送项与 `prepareMessage` / `reloadPending` / `recoverPending` / `SendAttemptStore` 生命周期冲突，会导致失败照片气泡被静默清除或发出空附件

- **位置**：`design.md`「接口与数据流 §1」（L86-92）；对照 `ChatStore.swift:475-476, 1300, 1852-1860, 2238-2249, 2371-2408`、`ChatAPI.swift:20-38`、`ChatModels.swift:327-338`、`ChatRepository.swift:1015-1016`。
- **证据**：
  1. `ChatStore.enqueueSend`（L1860）当前同步调用 `client.prepareMessage(rawDraft, ...)` 冻结 `draft.requestBody`，而 `ChatAPI.prepareMessage`（L28）仅在 `frozen.requestBody == nil` 时序列化，且 `PendingSend.attachments`（`ChatModels.swift:330`）是 `let` 常量。若按 `design.md` 在 `processOptimisticItem` 上传完照片后再合并 `draft.attachments` 并调用 `prepareMessage`，而未显式跳过 `enqueueSend` 对含未传照片项的 `prepareMessage`，上传好的图片 URL 将被丢弃、发往服务端的 JSON `attachments` 为空。
  2. `design.md` 将 `persistAttempt` 推迟至所有照片上传完成之后（符合 `ChatRepository.upsertPendingRow` L1016 `guard let body = attempt.draft.requestBody` 约束）。但当照片上传失败（弱网/5xx/429/413/415）时，该条 `OptimisticMessage` 的状态变为 `.failedRetryable` 或 `.failedNonRetryable`（`state.isInFlight == false`），且数据库中尚无对应 `pending_sends` 行。此后任意一次 `loadChat`（`ChatStore.swift:1300` → `recoverPending` → `reloadPending`）或前后台重连（`correctForegroundContent` → `recoverPending`）都会执行 `ChatStore.swift:475-476`：
     ```swift
     let inFlightKeys = Set(optimisticMessages.filter { $0.state.isInFlight }.map(\.key))
     optimisticMessages.removeAll { !inFlightKeys.contains($0.key) }
     ```
     **直接把失败的照片气泡从 `optimisticMessages` 中静默删空**。
  3. 即使保留该气泡，`ChatStore.recoverPending`（L2375-2408）仍会对未 POST 过（`hasPosted == false`、`requestBody == nil`）的照片失败项发起无意义的 `lookupMessageAttempt` 并覆写 `errorMessage`；在降级存储（`repository == nil`）下，`markOptimisticFailed(..., persist: true)`（L2238-2249）还会把 `requestBody == nil` 的残缺 `SendAttempt` 写入 `SendAttemptStore`。
- **未修后果**：弱网发图失败后，只要聊天触发刷新或重连，失败气泡和一键重试入口就会凭空消失；正常带图发送若未延迟冻结 `requestBody` 会丢失图片附件；降级存储可能写入非法 attempt。
- **修订要求**：在 `design.md` 中明确两阶段持久化状态机边界：
  1. `PendingSend.attachments` 改为可变（或在合并上传结果后重建同 `key`/`createdAt`/`reply` 的 `PendingSend`），含未上传 `pendingPhotos` 时 `enqueueSend` 不预先调用 `prepareMessage`（保持 `draft.requestBody == nil`）。
  2. 照片上传阶段（`requestBody == nil`）失败时调用 `markOptimisticFailed(..., persist: false)`，不向 SQLite / `SendAttemptStore` 写未冻结记录。
  3. `reloadPending()` 除保留 `state.isInFlight` 外，显式保留未落库的本地照片失败项（`!pendingPhotos.isEmpty && draft.requestBody == nil`）；`recoverPending()` 跳过 `!hasPosted && draft.requestBody == nil` 的项，不对其执行 `lookupMessageAttempt`。

#### DR-2 (`CRITICAL`) — 多图乐观气泡与已确认气泡排版不一致会导致收敛跳变，且 `ProtectedImageView` 与 `ChatStore.localMediaCache` 缺少依赖注入与按会话撤权清理设计

- **位置**：`design.md`「接口与数据流 §1–§2」（L88, L95-97）；对照 `ChatMessageView.swift:129-131`、`OptimisticSendRow.swift:75-90`、`MediaViews.swift:4-74, 106-140`、`MarkdownView.swift:144-145`、`InteractiveCardView.swift:58`、`AvatarIdentity.swift:164-261`、`spec.md:64` 及已确认原型 `design-02-main-flow-storyboard.png`。
- **证据**：
  1. `design.md` L95 要求 `OptimisticBubbleView` 将本地照片渲染为「圆角图片网格/单图」（与已确认原型 `design-02-main-flow-storyboard.png` 面板 ②③ 的双图并排一致），但当前已确认消息 `ChatMessageView.swift:129-131` 使用垂直 `ForEach(message.attachments)`，每张图经 `AttachmentView → ProtectedImageView` 竖直堆叠且单张高达 `maxHeight: 320`。`design.md` L96 仅移除了 `AttachmentView` 的文件名行，并未将多图网格布局统一到 `ChatMessageView`。同时 `OptimisticBubbleView` 当前通过复用 `ChatMessageView` 渲染文字/引用/气泡内边距，若另写一套排版逻辑极易出现宽高偏差。
  2. `design.md` L88 将 `localMediaCache: [String: Data]` 放在 `ChatStore`，L97 要求 `ProtectedImageView` 同步首帧读取 `localMediaCache[source]`。但 `ProtectedImageView` 与 `AttachmentView`（也被 `MarkdownView` 和 `InteractiveCardView` 直接调用）仅持有 `client: IMClient` 而无 `ChatStore` 引用；且 `ImageRow`（`MediaViews.swift:21, 45, 51-63`）在 `.task(id: visible)` 异步加载前默认渲染 `ProgressView().frame(minHeight: 70)`，若不改为同步命中已解码 `UIImage`，收敛首帧仍会闪出 70pt 占位转圈；此外 `localMediaCache: [String: Data]` 按 URL 扁平存储，未记录所属 `conversationID`，无法在 `revokeConversation(id)` 时精准驱逐该会话缓存（违背 `docs/specs/im/ios-client.md:147, 175`）。
- **未修后果**：发送 2 张及以上图片时，上传完成收敛瞬间气泡会从双列网格骤然撑开成两张竖排大图并伴随转圈闪烁，直接违反 `spec.md:64` 与已确认原型；撤销单个会话权限时无法精准清除内存图缓存。
- **修订要求**：
  1. 在 `ChatMessageView` 内抽出一套共享的照片媒体渲染组件（单图受限宽高、多图统一网格），同时承接乐观消息的 `pendingPhotos`（由 `OptimisticBubbleView` 透传，附带上传遮罩/取消/重试浮层）与已确认消息的栅格图片附件组（非图片附件仍在下方保持文件行），确保乐观态与确认态像素级同构零跳变。
  2. 仿照现有 `AvatarImageStore`（`AvatarIdentity.swift:164-261`）定义账号级 `@MainActor` 内存缓存（存已解码 `UIImage` + 归属 `conversationID`，LRU 上限 24），由 `ChatStore` 持有并随 `resetProjection()` 全清、`clearConversationState(id)` / `revokeConversation(id)` 按会话驱逐，通过 SwiftUI `@Environment`（或显式可选参数）提供给 `ProtectedImageView`；`ImageRow.body` 同步优先读取已解码缓存图（零首帧转圈），且命中本地全分辨率图时点击直接进 `ImagePreview` 无需重复回源。

#### DR-3 (`WARNING`) — `cancelOptimistic` 取消边界与 `draftPhotos` 在冲突检测、重编辑、撤权与预上传失败路径存在多处遗漏

- **位置**：`design.md`「接口与数据流 §1」（L86-92）；对照 `ChatStore.swift:533-540, 627-653, 1017, 1752, 1832-1835, 1947-1978, 1994-2013, 2096-2103, 2677-2703`。
- **证据**：
  1. **POST 后不可误删与 FIFO 队列不中断**：`design.md` L92 笼统允许 `cancelOptimistic` 取消「仍在上传中」的乐观气泡。若图片已传完进入 `persistAttempt` / `hasPosted == true`（`POST /messages` 在途），删除气泡与 attempt 会破坏 `docs/specs/im/ios-client.md` 的「不确定发送持久恢复」契约（服务端可能已落库而客户端丢弃幂等映射）。此外，若用户连续发了两条消息（消息 A 传图中、消息 B 排队），取消 A 若误取消了整个 `scopeTasks[scope]` 会导致 B 停滞；且静默预上传（`addDraftPhoto`）与气泡内上传/重试（`processOptimisticItem`）必须共享同一按 `photoID`（并记录 `conversationID`）索引的任务表，才能可靠取消在途 HTTP 上传而不中断同 scope 后续队列。
  2. **静默预上传失败与迟到回包防护**：选图后处于弱网/离线时，预上传失败必须静默吞掉错误（不弹顶部红条、不删缩略图、保持发送按钮可用，留待点发送时在气泡内重传并呈现失败态）；若用户在预上传完成前点击 `×` 移除缩略图、登出或会话被撤权，迟到回调不得写回 `draftPhotos` 或内存缓存（`403/404` 沿用撤权）；且 `addDraftPhoto` 不得沿用 `addUpload`（L1752）的 `guard pending[id] == nil`，否则会话存在在途/失败气泡时会无法继续选图。
  3. **五处既有 `ChatStore` 边界未纳入 `draftPhotos`**：
     - `hasMainDraftConflict(_ id:)`（L1832）未检查 `draftPhotos[id]`，点击失败气泡「重新编辑」会绕过覆盖确认；
     - `hasComposeConflict` / `adoptCompose`（L533-540）未检查/清理 `draftPhotos` 及其 `preuploadTasks`；
     - `consumeOptimisticForReedit` / `applyReeditToMainComposer`（L1960-1978）未定义 `413/415` 失败（`.failedNonRetryable`）重编辑时如何回填未失败的照片（剔除 `failedPhotoIDs`）并清理旧 `draftPhotos`；
     - `reconcileNetwork`（L1017）未并入 `draftPhotos.keys`（及 `optimisticMessages.map(\.conversationID)`），降级存储撤权扫描可能漏检仅含待发照片的会话；
     - `clearConversationState(id)`（L2677）与 `resetProjection()`（L627）须取消匹配任务并清空 `draftPhotos`。
- **未修后果**：在途 POST 被误取消产生幽灵消息或同会话排队消息卡死；弱网选图即报错打断输入；重编辑覆盖或丢失用户选好的照片；撤权/退出后后台预上传继续写状态。
- **修订要求**：在 `design.md` 明确补齐上述取消前置条件（仅 `!hasPosted` 的上传阶段或 `state.isFailed` 允许取消，上传完进入 POST 即隐藏 `×`）、统一 per-photo 任务表、静默预上传失败/撤权规则，以及上述 5 处 `ChatStore` 边界联动。

#### DR-4 (`WARNING`) — 工作面板动态 `.height(...)` detent 与 `NavigationStack` 二级页 `.large` 锁定及 SwiftUI selection 标识更新存在竞态

- **位置**：`design.md`「接口与数据流 §4」（L106-107）、「风险与回退 §风险 2」（L135）；对照 `AgentActivityView.swift:24-122`、`ChatWorkNavigation.swift:39-60`。
- **证据**：
  1. `AgentActivityView.swift:111` 现有逻辑为 `if detent != .large { detent = next }`，`design.md` L135 沿用了「仅在主摘要页且当前不在 `.large` 时同步动态高度」。但当进行中任务较多时，主摘要页自身会切到 `.large`（或用户手动拉高到 `.large`）；此时若用户收起 `DisclosureGroup` 或任务数减少为 1，用 `detent != .large` 判别会**永久阻止面板收紧回贴合高度**。反过来，推入二级页（`AgentWorkView` / `AgentConfigView` / `AgentDelegationView`）后，`AgentActivityView` 的 15 秒 `.workRefresh`（L112）仍可能刷新内容高度，必须靠显式 `isSummaryVisible` / 二级页状态（而非 `detent != .large`）区分当前是否在主摘要页。
  2. `ChatWorkNavigation.swift:56` 将静态数组 `[compactDetent, .medium, .large]` 传给 `.presentationDetents(..., selection: $activityDetent)`。在 SwiftUI 中 `PresentationDetent.height(a) != PresentationDetent.height(b)`：当内容高度变化导致集合里的 `.height(sheetHeight)` 更新时，若未与 `activityDetent` 同步原子更新（或保留了与贴合高度接近的冗余 `.medium` 停靠点），会触发 selection 失配并跳向 `.large` 或出现多余拖拽停靠位。此外，若误测外层 `ScrollView` 而非内层 `VStack` 高度、或未对测量值做 `ceil` 取整与 `.scrollBounceBehavior(.basedOnSize)`，容易形成子像素布局循环。
- **未修后果**：多条任务收起分组后底部再次出现大片空白，或推入/返回二级页时面板高度回弹抖动。
- **修订要求**：在 `design.md` 明确：(a) 用独立的 `isSummaryVisible`（或 `NavigationPath` 深度）隔离主摘要页与二级页，解除「主摘要页已达 `.large` 时无法收紧」的死锁；(b) `ChatWorkDestinations` 仅保留 `[fittedDetent, .large]`（溢出或无障碍大字号时 `[.large]`），通过单一更新入口在主摘要页可见时同步更新 `sheetHeight` 与 `activityDetent`；(c) 明确测量 `ScrollView` 内层 `VStack` 高度 + `ceil` 取整 + `.scrollBounceBehavior(.basedOnSize)` + 底部安全留白计算方式。

#### DR-5 (`WARNING`) — `ImagePreview` 遗漏 `spec.md` 要求的失败提示与重试入口、`InteractiveCardView` 仍用 `.sheet` 承载、以及普通文件上传条规格未落入接口说明

- **位置**：`design.md`「现状分析」（L9-19）、「接口与数据流 §3」（L99-102）、「Milestones」（L158）；对照 `spec.md:72-74, 85-88`、`InteractiveCardView.swift:92-94`、`ConversationView.swift:465-498`、`MediaViews.swift:40-72`。
- **证据**：
  1. `spec.md:85-88`（Scenario: 原图加载中、加载失败与关闭返回原消息）明确要求「失败时给出明确提示与重试入口」，但 `design.md` L99-102 未设计 `ImagePreview` 内原图拉取失败的展示与重试动作（含无缩略图失败和已有缩略图时原图升级失败两种情况）。
  2. `InteractiveCardView.swift:92-94` 仍通过 `.sheet` 呈现 `ImagePreview(image: image)`，未纳入 `design.md` 涉及文件范围。`ImagePreview` 改为深色全屏无导航栏浏览器后，继续放在 `.sheet` 内会出现半屏卡片式弹窗与自定义顶栏/下拉手势冲突。
  3. `ZoomableImageScrollView` 若使用外层 SwiftUI `DragGesture` 做 `1.0x` 下滑关闭会抢占放大态的 `UIScrollView` 拖动手势；需明确在 UIKit 侧通过 `UIPanGestureRecognizer`（仅在 `zoomScale <= minimumZoomScale + 0.01` 且向下滑动时生效）实现，且对超长图动态计算上限倍率（如 `max(6.0, widthFillScale * 2.5)`）并在缩略图替换为同宽高比原图时保持当前缩放与偏移。同时明确分享按钮不提前落盘受保护字节（点击时才调用内存 `UIActivityViewController` 或按需临时文件并在关闭/完成后立即清理），严格守住 `docs/specs/im/ios-client.md:147, 171`。
  4. `spec.md:72-74`（Scenario: 非图片普通文件上传保持可用且无异常空白）在 `design.md` 仅于「关键决策 §1」（L67）一笔带过，未写入接口说明与 M1 退出标准：需明确将 `ConversationView.swift:466-494` 的贪婪 `ScrollView { ... }.frame(maxHeight: 140)` 改为 `ViewThatFits(in: .vertical)`（与 `ChatMessageView.swift:464-479` 一致），且仅在 `!uploading && !voice.busy && !trimmedDraft.isEmpty && uploads.contains(where: { $0.error != nil })` 时展示「仅发送文字，保留附件」按钮，并确保 `enqueueSend(cid, textOnly: true)` 同时保留 `draftPhotos[cid]`。
- **未修后果**：实现时可能漏掉全屏看图失败重试、破坏交互卡片内点图预览体验、放大长图时拖动与下滑关闭手势打架，或普通文件上传条仍保留 140pt 空白。
- **修订要求**：补充上述四点至 `design.md` 的涉及范围（增加 `InteractiveCardView.swift`）、接口与数据流及 M1 退出标准。

### Recommendations

#### DR-6 (`NOTE`) — `AttachmentView` 区分 iOS 可渲染栅格图与不可解码 `image/*`（如 SVG）

- **位置**：`design.md` L96；对照 `MediaViews.swift:116`、`Transport.swift:21-24`。
- **说明**：`design.md` 对所有 `content_type.hasPrefix("image/")` 隐藏了回形针文件行。对于 `image/svg+xml` 这类 `UIImage(data:)` 无法解码的 `image/*` 附件，建议以 `ChatMediaRoute.isRaster`（加 `image/heic` / `image/heif`）决定纯图展示，或在解码失败时保留下载/QuickLook 兜底入口，避免 SVG 附件彻底打不开。

#### DR-7 (`NOTE`) — `delta-spec` 保留条款、输入区次级细节与 M1 验收清单补全

- **位置**：`design.md` L128-130, L158；对照 `docs/specs/im/ios-client.md:169-171`、`ConversationView.swift:134, 428`。
- **说明**：
  1. 更新 `docs/specs/im/ios-client.md` 的 `Scenario: 选择与分享` 时，建议在 `delta-spec` 中明确保留原有「普通文件选择、取消不发送、保存或分享只因用户操作发生、原有图文顺序保持」条款，避免归档覆盖时语义收缩。
  2. M1 `[reviewer]` 退出标准建议补入「非图片普通文件上传无异常空白且正常上传/空草稿不现灰按钮」及「原图加载失败提示与重试」，使 M1 与 `spec.md` 全部 Scenario 1:1 对齐。
  3. 实施 `ConversationView` 时注意 `ConversationStarters.canStart`（L134）也检查 `draftPhotos.isEmpty`，以及多选 `PhotosPicker` 按 `max(1, 9 - existingCount)` 动态计算剩余可选张数并在满额时友好提示。

### Author Resolutions

- **DR-1**: `accepted` — 在 `design.md`「关键决策 §1」与「接口与数据流 §1」完整补齐两阶段乐观发送与持久化边界：`PendingSend.attachments` 改为可变，含未上传 `pendingPhotos` 时 `enqueueSend` 延迟 `prepareMessage` 保持 `requestBody == nil`；Phase 1 失败显式 `persist: false`；`reloadPending()` 保留 `!pendingPhotos.isEmpty && draft.requestBody == nil` 项，`recoverPending()` 跳过 `!hasPosted && draft.requestBody == nil` 项。
- **DR-2**: `accepted` — 在 `design.md`「关键决策 §2」与「接口与数据流 §1–§2」明确于 `ChatMessageView` 抽出共享 `ChatPhotoGrid` 同时承接乐观态与确认态栅格图片（消除双图网格→竖排跳变）；新增账号级 `@MainActor` `LocalMediaImageStore`（LRU 24，记录 `conversationID`），通过 `@Environment` 注入 `ProtectedImageView` 首帧同步命中并在撤权/退出时精准驱逐。
- **DR-3**: `accepted` — 在 `design.md`「接口与数据流 §1」补齐 `cancelOptimistic` 仅在 `!hasPosted` 或 `state.isFailed` 生效且不中断同 scope FIFO 队列、统一 `photoUploadTasks`（按 `photoID` 去重且记 `conversationID`）、静默预上传弱网失败静默与迟到回包防护、`addDraftPhoto` 不受 `pending[id] == nil` 限制，以及 `hasMainDraftConflict` / `hasComposeConflict` / `adoptCompose` / `consumeOptimisticForReedit` / `applyReeditToMainComposer` / `reconcileNetwork` / `clearConversationState` / `resetProjection` 全部边界联动。
- **DR-4**: `accepted` — 在 `design.md`「关键决策 §4」与「接口与数据流 §4」改用独立 `isSummaryVisible` 隔离主摘要页与二级页，移除冗余 `.medium` 停靠位并原子同步 `[.height(fittedSheetHeight), .large]` 与 `activityDetent`，明确仅测 `ScrollView` 内层 `VStack` + `ceil` 取整 + `.scrollBounceBehavior(.basedOnSize)`。
- **DR-5**: `accepted` — 在 `design.md`「现状分析」「关键决策 §3」「接口与数据流 §2–§3」「Milestones」补齐 `ImagePreview` 失败提示与重试、`InteractiveCardView` 同步改为 `.fullScreenCover`、UIKit `UIPanGestureRecognizer` 门控 `1x` 下滑关闭、超长图动态上限倍率、同宽高比原图替换保缩放、按需分享不提前落盘，以及普通文件上传条改用 `ViewThatFits(in: .vertical)` 与条件展示「仅发送文字，保留附件」（`textOnly` 保留 `draftPhotos`）。
- **DR-6**: `accepted` — 在 `design.md`「接口与数据流 §2」明确按 `ChatMediaRoute.isRaster`（含 `image/heic`/`image/heif`）归入纯图网格，不可解码 `image/*`（如 SVG）保留文件行与 QuickLook 兜底。
- **DR-7**: `accepted` — 在 `design.md`「接口与数据流 §2」「契约层增量 (delta-spec)」「Milestones」补全 `delta-spec` 保留条款、M1 `[reviewer]` 与 `spec.md` 全量 Scenario 对齐、`ConversationStarters.canStart` 及 `PhotosPicker` 剩余可选张数上限。


## Round 2

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `3c8479e8-6782-49ab-a760-0acff06af4d8`, same reviewer as Round 1)
- **target**: `docs/changes/feat-890-ios-media-work-ux/design.md` (revised after Round 1)
- **worktree**: `/Users/czj/Repos/nano-multiagent/.worktrees/feat-890-ios-media-work-ux`
- **review_mode**: `delta`
- **mode_reason**: Round 1 已执行 `full` 审查；本轮仅针对 `DR-1`–`DR-7` 在 `design.md` 中的有界修订及其波及范围做复审与闭环核实，未修改 `spec.md`、五端对齐范围或 milestone 结构。
- **started_at**: `2026-12-08T02:39:26+09:00`
- **completed_at**: `2026-12-08T02:40:01+09:00`
- **duration**: `35s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING / 0 NOTE`

Round 1 提出的 `DR-1`–`DR-7` 已全部在 `design.md` 中实质闭环，且修订未引入新的架构冲突、持久化漏洞或契约回归；方案已就绪，可进入 M1 实施。

### Coverage 与证据

- **本轮覆盖（delta 范围）**：逐行核验 `design.md` L13-163、L179-191、L204-213 中针对 `DR-1`–`DR-7` 的新增与修订内容，复核两阶段乐观发送与 `SendAttemptStore`/`reloadPending`/`recoverPending` 一致性、`ChatPhotoGrid` + `LocalMediaImageStore` 共享与撤权设计、`cancelOptimistic` 与 `draftPhotos` 五处边界联动、工作面板 `isSummaryVisible` + 原子 detent 同步、`ImagePreview` 失败重试/手势/隐私、`InteractiveCardView` 迁移、普通文件非贪婪条及 `delta-spec` / `M1` 退出标准更新。
- **未受影响项**：
  - `retained_from: Round 1` — `spec.md` 原文与用户约束、已确认三张路线 A 视觉原型对照结论、`## 五端对齐矩阵`（5 行平台与处置词保持不变）、`## 一次性部署迁移`（无）、`## Runbook for Reviewer` 隔离环境边界与前置条件（均未受本轮局部设计收敛影响，且 Round 1 证据持续有效）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据（`design.md`） | 状态 |
|---|---|---|---|
| `DR-1` (`CRITICAL`) | `accepted` | L102 `PendingSend.attachments` 改为可变；L114 含未传 `pendingPhotos` 时 `enqueueSend` 延迟 `prepareMessage` 保持 `requestBody == nil`；L116 Phase 1 失败 `persist: false`；L119 `reloadPending()` 显式保留 `!pendingPhotos.isEmpty && draft.requestBody == nil` 项；L120 `recoverPending()` 跳过 `!hasPosted && draft.requestBody == nil` 项。 | **closed** |
| `DR-2` (`CRITICAL`) | `accepted` | L137-141 在 `ChatMessageView` 抽出共享 `ChatPhotoGrid`（单图 `maxHeight: 280`、多图统一双列网格 `132pt`）同时承接乐观 `pendingPhotos` 与确认态栅格图片附件；L104 & L142 抽出账号级 `@MainActor @Observable` `LocalMediaImageStore`（LRU 24，按 `conversationID` 可驱逐），经 `@Environment(\.localMediaImageStore)` 注入 `ProtectedImageView` 首帧同步命中。 | **closed** |
| `DR-3` (`WARNING`) | `accepted` | L106-109 统一 `photoUploadTasks`（含 `conversationID`）、`addDraftPhoto` 不受 `pending[id] == nil` 限制、静默预上传弱网静默与撤权/移除迟到回包防护；L117, L122, L139 `cancelOptimistic` 仅在 `!hasPosted` 或 `state.isFailed` 生效且不取消 `scopeTasks[scope]`、进入 Phase 2 隐藏 `×`；L123-125 补齐 `hasMainDraftConflict` / `hasComposeConflict` / `adoptCompose` / `consumeOptimisticForReedit` / `applyReeditToMainComposer`（剔除 `failedPhotoIDs` 保留有效照片）/ `reconcileNetwork` / `clearConversationState` / `resetProjection` 全部边界。 | **closed** |
| `DR-4` (`WARNING`) | `accepted` | L90, L158-162 改用独立 `isSummaryVisible` 隔离主摘要页与二级页，消除多条任务切 `.large` 后收起死锁；单一入口原子同步 `[.height(fittedSheetHeight), .large]`（溢出/无障碍大字号时 `[.large]`）与 `activityDetent`，移除冗余 `.medium`；仅测 `ScrollView` 内层 `VStack` + `ceil` 取整 + `.scrollBounceBehavior(.basedOnSize)`。 | **closed** |
| `DR-5` (`WARNING`) | `accepted` | L17, L32, L146 纳入 `InteractiveCardView.swift` 并统一 `.fullScreenCover`；L149-152 补齐 `ImagePreview` 无/有占位图两种失败提示与重试按钮、UIKit `UIPanGestureRecognizer` 门控 `1x` 下滑关闭、动态 `max(6.0, widthFillScale * 2.5)` 上限、同宽高比原图替换保缩放、按需分享不提前落盘；L112, L134-135 普通文件条改 `ViewThatFits(in: .vertical)` 且仅失败有字时展示「仅发送文字，保留附件」（`textOnly` 保留 `draftPhotos`）。 | **closed** |
| `DR-6` (`NOTE`) | `accepted` | L141 明确按 `ChatMediaRoute.isRaster` + `image/heic`/`image/heif` 归入纯图网格，不可解码 `image/*`（如 SVG）与普通文件保留 `AttachmentView` 文件行与 QuickLook 兜底。 | **closed** |
| `DR-7` (`NOTE`) | `accepted` | L184-185 `delta-spec` 显式保留原有普通文件/取消/按需分享/图文顺序条款与 Work 既有状态规则；L213 M1 `[reviewer]` 与 `spec.md` 全部 Scenario 1:1 对齐；L123, L130 补齐 `ConversationStarters.canStart` 与 `PhotosPicker` 剩余可选名额。 | **closed** |

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

无。
