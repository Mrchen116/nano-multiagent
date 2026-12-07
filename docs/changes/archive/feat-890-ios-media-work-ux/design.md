# feat-890: iOS 发图、看图与工作面板商业级体验改进 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

改动全部收敛在 iOS 原生客户端 `src/IM/ios/NanoIM/` 及对应单测 `src/IM/ios/Tests/`：

- `src/IM/ios/NanoIM/Features/Chat/ChatModels.swift`：定义消息、待发草稿、上传项与乐观发送项模型（`AttachmentUpload`、`OptimisticMessage`、`PendingSend`、`DraftPhoto`）。
- `src/IM/ios/NanoIM/Features/Chat/ChatStore.swift`：持有聊天草稿、待发图片/附件、账号级本地图片内存缓存（`LocalMediaImageStore`）、上传队列及 0ms 乐观发送状态机（`enqueueSend`、`processOptimisticItem`、`retryOptimistic`、`cancelOptimistic`、`deleteOptimistic`、`reloadPending`、`recoverPending`、`reconcileNetwork`、`clearConversationState`、`resetProjection`）。
- `src/IM/ios/NanoIM/Features/Chat/ConversationView.swift`：主聊天页面输入区（`composer`、`PhotosPicker` 多选、紧凑图片条、普通文件非贪婪上传条、`ConversationStarters` 条件与发送入口）。
- `src/IM/ios/NanoIM/Features/Chat/OptimisticSendRow.swift` 与 `ChatMessageView.swift`：共享的单图/多图网格渲染组件，同时承接乐观气泡（含上传中遮罩/取消与失败重试图层）与已确认消息气泡，确保收敛零跳变。
- `src/IM/ios/NanoIM/UI/MediaViews.swift` 与 `src/IM/ios/NanoIM/Features/Chat/InteractiveCardView.swift`：`ProtectedImageView`、`ImagePreview`（`.fullScreenCover` + 原生 `UIScrollView` 缩放浏览器）、`AttachmentView`（区分可渲染栅格图与普通/不可解码文件）、以及交互卡片内点图入口同步迁为 `.fullScreenCover`。
- `src/IM/ios/NanoIM/Features/Agents/AgentActivityView.swift` 与 `src/IM/ios/NanoIM/Features/Chat/ChatWorkNavigation.swift`：聊天内弹出的助手工作面板视图与动态 sheet detents 管理。
- `src/IM/ios/Tests/`：补充发图两阶段乐观队列/重连保留/取消与撤权、图片缩放几何辅助、工作面板标题与动态高度计算的单元测试。

### 既有约束

- 遵循 `AGENTS.md` 与 `docs/specs/im/ios-client.md`：不改后端 API 契约、不新增内核接口、不破坏 `SendAttemptStore` / `ChatRepository` 的持久化幂等发送边界（仅 `requestBody != nil` 的已冻结 attempt 落盘，POST 在途不误删）与权限撤销清理边界。
- 媒体安全边界：受保护图片仍经 `IMClient` 受保护路径拉取；退出、切号或会话访问被撤销时立即取消在途请求与预上传、按会话精准驱逐本地内存图片缓存；分享/保存仅在用户显式点击时触发，不提前落盘受保护字节。
- 既有单测 `ChatStateTests` 覆盖普通文件 `addUpload` / `retryUpload` / `textOnly` 语义，本方案需保持兼容不破坏。

### 可复用能力

- **0ms 乐观发送框架（`ChatStore.optimisticMessages` + `OptimisticBubbleView` + `OptimisticStatusIndicator`）**：**沿用并扩展**。当前已实现 0ms 清空输入区、FIFO 串行发信、`client_idempotency_key` 零闪烁收敛、左侧红 `!` 一键重试与长按取消/重编辑；扩展为“两阶段乐观队列（照片上传阶段未落盘 → 合并附件并冻结 `requestBody` 后落盘 POST）”可天然承接气泡内上传中/成功/失败三态。
- **`AvatarImageStore` 账号级内存缓存模式（`AvatarIdentity.swift`）**：**参照复用**。抽出 `LocalMediaImageStore`（`@MainActor` 内存 `UIImage` LRU，上限 24 张，记录归属 `conversationID`），通过 SwiftUI `@Environment(\.localMediaImageStore)` 注入 `ProtectedImageView`，在首帧 `body` 同步命中已解码 `UIImage`，支持按会话撤权驱逐与退出全清。
- **`ViewThatFits(in: .vertical)` 紧凑滚动模式（`ChatMessageView.swift`）**：**复用**。用于替代普通文件 `uploadDrafts` 的固定 140pt 贪婪 `ScrollView`。
- **`ImagePreview`**：**改造升级**。替换现有白底 `NavigationStack` 表单实现，在所有图片预览入口（`ProtectedImageView`、`InteractiveCardView`、输入区草稿缩略图）统一以 `.fullScreenCover` 呈现原生 `UIScrollView` 缩放浏览器。
- **`AgentActivityView` + `ChatWorkNavigation`**：**局部改造**。复用现有 `/work/activity` 轮询与二级导航，改造动态高度测量、主摘要页可见性隔离、标题文案投影函数与任务行外观。

### 相关历史

- `docs/changes/archive/feat-578-ios-app/`：首版原生 iOS 客户端媒体与 Work 能力基线。
- 近期 `develop` 上的 `OptimisticSendTests`（GRDB v12 `pending_sends` 队列）建立了主聊与话题的 0ms 乐观发送模型；本 unit 将图片发送接入同一模型。

## 架构总览

```text
[ConversationView 输入区]
  ├─ PhotosPicker(多选剩余名额 1..9) / 粘贴图片 ──► store.draftPhotos[cid] (68x68 紧凑缩略图条)
  │     ├─ 后台静默预上传（统一 per-photo Task 表，弱网失败静默，不阻断输入/发送）
  │     ├─ 轻点缩略图 ──► .fullScreenCover ImagePreview (本地 UIImage 全屏双指缩放预览)
  │     ├─ 轻点 × ──► 取消对应 photo Task 并移除
  │     └─ 轻点发送 ↑ ──► store.enqueueSend(cid) 0ms 清空输入区，转入 OptimisticMessage(requestBody=nil)
  ├─ 普通文件 (Files) ──► store.uploadDrafts[cid] (ViewThatFits 紧凑条，仅失败且有字时现「仅发文字」)
  │
[ChatStore 两阶段乐观发送管道]
  └─ OptimisticMessage(pendingPhotos, draft.requestBody == nil)
        ├─ Phase 1 (未落盘): 复用/等待 per-photo Task 或发起 client.upload()
        │     ├─ 气泡内共享照片网格叠进度环 + 环心 × (仅 !hasPosted 允许取消，不中断同 scope 队列)
        │     ├─ 失败: persist=false；reloadPending 显式保留；recoverPending 跳过 lookup；保留已传完项
        │     └─ 全部完成: 解码 UIImage 写入 LocalMediaImageStore(url, conversationID) → 合并 draft.attachments
        └─ Phase 2 (已冻结落盘): prepareMessage → persistAttempt → POST /messages (隐藏 ×) → 零跳变收敛
              └─ ChatMessageView 共享单图/多图网格 + ProtectedImageView 首帧同步命中 LocalMediaImageStore

[MediaViews 全屏看图]
  └─ ProtectedImageView / InteractiveCardView / 草稿缩略图 ──(.fullScreenCover)──► ImagePreview
        └─ 黑底全屏 + UIKit UIScrollView(1x..max(6x, widthFill*2.5) 缩放/双击/拖动 + UIPan 1x 下滑关闭)
           + 浮层关闭/按需分享 + 原图升级保缩放 + 失败提示与重试

[AgentActivityView 工作面板]
  └─ 测 ScrollView 内层 VStack 高度(ceil + .scrollBounceBehavior(.basedOnSize))
     + 独立 isSummaryVisible 隔离二级页(.large) ──► 原子同步 [fittedDetent, .large] & selection
        ├─ AgentActivityPresentation.headline() 消除空闲/进行中矛盾
        └─ sessionLabel 卡片行 + 运行指示 + chevron.right
```

## 关键决策

1. **图片草稿走独立 `draftPhotos` 紧凑条并接入两阶段 `OptimisticMessage` 气泡上传，普通文件沿用 `uploadDrafts` 并改非贪婪布局**
   - **理由**：商业 IM 中照片是视觉媒体，不应进入文件上传表单；将照片接入 `OptimisticMessage` 的两阶段队列（Phase 1 传图未落盘 → Phase 2 合并附件冻结 `requestBody` 后落盘 POST），既能实现 0ms 清空输入区、气泡内区分上传中/取消/成功/失败、复用红 `!` 重试与 `client_idempotency_key` 零闪烁收敛，又完全守住 `SendAttemptStore` 仅持久化冻结 attempt 的约束与 `ChatStateTests` 普通文件契约。
   - **拒绝备选**：继续把图片塞在 `uploadDrafts` 仅压缩高度。该做法仍需在输入区等待上传完成、无法做到点击即发与气泡内进度，且上传完成前后仍会发生组件形态跳变。
   - **风险**：App 在 Phase 1 照片尚未传完就被强杀时，内存中的 `pendingPhotos` 无法重启续传。缓解：选图即后台静默预上传缩短在途窗口；传完进入 Phase 2 后即走既有 `persistAttempt` 持久化。

2. **在 `ChatMessageView` 抽出共享单图/多图网格渲染组件，并用账号级 `@MainActor` `LocalMediaImageStore`（按 `conversationID` 可驱逐）实现零闪烁收敛**
   - **理由**：乐观气泡与已确认气泡必须共享同一套单图/多图网格排版，否则发送 2 张及以上图片收敛瞬间会从并排网格跳变为竖排大图；同时 `ProtectedImageView` 被 `ChatMessageView`、`MarkdownView`、`InteractiveCardView` 共用且不持有 `ChatStore`，通过 `@Environment` 注入账号级内存已解码 `UIImage` LRU 缓存，既能首帧同步出图零转圈，又能在 `revokeConversation(id)` / 登出时精准清理。
   - **拒绝备选**：在 `OptimisticBubbleView` 另写一套网格、在 `ChatStore` 扁平存 `[String: Data]`。会导致收敛跳变、首帧异步解码闪转圈及撤权无法按会话驱逐。
   - **风险**：高分辨率图片驻留内存过多。缓解：LRU 上限 24 张、收到内存警告或切换账号/撤权时清空。

3. **看图改用 `.fullScreenCover` + UIKit `UIScrollView` 原生缩放与 UIKit `UIPanGestureRecognizer` 1x 下滑关闭**
   - **理由**：`UIScrollView` 提供系统相册级双指缩放、定点双击放大/还原与放大后惯性拖动；将 `1.0x` 下滑关闭放在 UIKit `UIPanGestureRecognizer`（仅在 `zoomScale <= minimumZoomScale + 0.01` 且向下滑动时触发）可彻底避免 SwiftUI `DragGesture` 抢占放大态拖动手势；超长图采用动态上限倍率 `max(6.0, widthFillScale * 2.5)` 确保设计长图小字可读。
   - **拒绝备选**：保留 `.sheet` 仅加 SwiftUI 手势。白底卡片表单吃掉有效屏面积，且 SwiftUI 组合缩放/拖动手势易漂移冲突。
   - **风险**：原图替换缩略图时若重置 `zoomScale` 会打断用户阅读。缓解：若原图与占位缩略图宽高比一致，原地替换 `UIImageView.image` 并保留当前 `zoomScale` 与 `contentOffset`。

4. **工作面板用内层 `VStack` 测量高度 + 独立 `isSummaryVisible` 隔离二级页，原子更新 `[fittedDetent, .large]` 与 selection**
   - **理由**：单独用 `detent != .large` 会把「主摘要页多条任务溢出到 `.large`」与「推入二级页锁定 `.large`」混为一谈，导致多条任务收起分组后无法缩回；使用独立主摘要页可见性状态隔离，并在单一更新入口中同步更新动态 `fittedDetent` 与 `activityDetent`（移除多余 `.medium` 停靠位），可彻底消除空白、收起死锁与 selection 失配抖动。
   - **拒绝备选**：硬编码第三个固定高度或沿用 `[compact, .medium, .large]` + `detent != .large`。无法适配动态字体、中英文折行与展开/收起切换。
   - **风险**：异步刷新时轻微子像素循环。缓解：只测 `ScrollView` 内层 `VStack` 并 `ceil` 取整 + `.scrollBounceBehavior(.basedOnSize)`。

## 接口与数据流

不改动任何服务端 HTTP/WS 接口，全部为 iOS 客户端内部数据流调整：

### 1. 本地图片草稿、静默预上传与两阶段乐观发送（`ChatModels.swift` / `ChatStore.swift`）

- **数据模型**：
  - `DraftPhoto: Identifiable, Sendable, Equatable`：`{ id: UUID, data: Data, fileName: String, contentType: String, uploaded: ChatAttachment? }`。
  - `PendingSend.attachments` 改为 `var attachments: [ChatAttachment]`（合并上传结果后保留原 `key` / `createdAt` / `reply` 再执行 `client.prepareMessage`）。
  - `OptimisticMessage` 新增：`var pendingPhotos: [DraftPhoto] = []`、`var uploadingPhotoIDs: Set<UUID> = []`、`var failedPhotoIDs: Set<UUID> = []`。
  - 新增 `LocalMediaImageStore`（`@MainActor @Observable`，仿 `AvatarImageStore`）：以 `sourceURL` 索引 `{ image: UIImage, conversationID: String }`，LRU 上限 24；支持 `image(for:) -> UIImage?` 同步读取、`store(_:for:conversationID:)`、`remove(conversationID:)` 与 `clear()`；由 `ChatStore` 持有并通过 `.environment(\.localMediaImageStore, store.localMediaImages)` 注入聊天与消息树。
- **统一 per-photo 上传任务表与静默预上传**：
  - `ChatStore` 维护 `photoUploadTasks: [UUID: (conversationID: String, task: Task<ChatAttachment, Error>)]`（静默预上传与气泡内上传/重试共用，按 `photoID` 去重复用）。
  - `addDraftPhoto(_ id: String, data: Data, fileName: String, contentType: String)`：仅校验 `!checkingAccess.contains(id) && !revokedChats.contains(id) && conversations.contains(where: { $0.id == id })`（**不受 `pending[id] == nil` 限制**，确保会话存在在途/失败气泡时仍可继续选图）；将 `DraftPhoto` 追加到 `draftPhotos[id]` 并启动静默预上传。
  - 静默预上传语义：成功后仅当会话未撤权、账号未重置且该 `photoID` 仍在 `draftPhotos[id]` 时写回 `uploaded` 并缓存解码 `UIImage` 到 `LocalMediaImageStore`；若失败且为 `403/404` 沿用 `revokeConversation`，其余弱网/5xx/429/413/415 错**静默吞掉**（不写 `errors[id]`、不删缩略图、不阻断发送，留待用户点发送时在气泡内执行上传并呈现对应失败态）。
  - `removeDraftPhoto(_ id: String, photoID: UUID)`：取消并移除 `photoUploadTasks[photoID]`，同步从 `draftPhotos[id]` 删除。
- **两阶段乐观发送与持久恢复边界**：
  - `enqueueSend(_ id: String, textOnly: Bool = false)`：
    - `textOnly == true` 时保留 `attachments[id]` 与 `draftPhotos[id]`，仅发纯文本。
    - `textOnly == false` 时，要求普通文件 `uploadDrafts[id]` 无在途/失败项，且 `draft`、`attachments[id]`、`draftPhotos[id]` 至少一项非空；取走 `draftPhotos[id]` 作为 `pendingPhotos`。
    - 若 `pendingPhotos` 中存在 `uploaded == nil` 的项，**不预先调用 `client.prepareMessage`**（保持 `draft.requestBody == nil`，Phase 1）；若全部照片已预上传完毕或无照片，直接合并 `attachments` 并调用 `prepareMessage`（直接进入 Phase 2）。0ms 清空 `drafts[id]`、`replies[id]`、`attachments[id]`、`draftPhotos[id]` 并启动 `startDrainScope`。
  - `processOptimisticItem(key:token:)`：
    - **Phase 1（`!pendingPhotos.isEmpty && draft.requestBody == nil`）**：逐张为未传项复用或新建 `photoUploadTasks[photo.id]` 执行 `client.upload(...)`，同步更新 `uploadingPhotoIDs`；每张成功后写回该项 `uploaded` 并缓存解码 `UIImage` 到 `LocalMediaImageStore(url, conversationID)`。若某张失败：保留已上传成功的照片结果（重试仅续传失败项），记录 `failedPhotoIDs`；`403/404` 走 `revokeConversation`；`413/415` 调 `markOptimisticFailed(..., kind: .failedNonRetryable, persist: false)`，其余网络/`5xx`/`429` 调 `markOptimisticFailed(..., kind: .failedRetryable, persist: false)`——**Phase 1 绝不向 SQLite / `SendAttemptStore` 写 `requestBody == nil` 的记录**。若该气泡在上传期间被用户取消（已不在 `optimisticMessages` 或任务被取消），直接返回，让 `startDrainScope` 的 `while` 循环无缝继续处理同 scope 下一条排队消息。
    - **Phase 2（照片全部上传完成）**：合并已上传 `ChatAttachment` 到 `draft.attachments`（保持原顺序），执行 `client.prepareMessage` 冻结 `requestBody`，写入 `persistAttempt`，置 `hasPosted = true` 并调用 `client.sendMessage`（此时 UI 隐藏气泡图片 `×` 取消按钮，守住幂等发信与不确定恢复契约）。
  - **`reloadPending()` 与 `recoverPending()` 防丢气泡边界**：
    - `reloadPending()`：重建内存队列时，除保留 `state.isInFlight` 外，显式保留未落库的本地照片失败项（`!$0.pendingPhotos.isEmpty && $0.draft.requestBody == nil`），避免 `loadChat` 或前后台重连将失败照片气泡静默清空。
    - `recoverPending()`：跳过 `!item.hasPosted && item.draft.requestBody == nil` 的项，不对其调用 `lookupMessageAttempt` 或覆写错误文案。
  - **取消与全量边界联动**：
    - `cancelOptimistic(_ key: String)`：仅当 `!item.hasPosted`（Phase 1 上传阶段）或 `item.state.isFailed` 时生效；逐个取消 `item.pendingPhotos` 在 `photoUploadTasks` 中的任务（**不取消 `scopeTasks[scope]`**，保证同会话后续排队消息继续发送），移除该气泡、释放 DM barrier，并仅对已落盘（`draft.requestBody != nil`）项清理持久化 attempt。
    - `hasMainDraftConflict(_ id:)`、`hasComposeConflict(_ target:text:)`、`adoptCompose(_ target:text:)`、`ConversationStarters.canStart` 全部纳入 `draftPhotos[id]`（`adoptCompose` 同步取消旧 `draftPhotos` 的预上传任务并清空）。
    - `consumeOptimisticForReedit(_ key:)` / `applyReeditToMainComposer(_ key:)`：针对 Phase 1 `.failedNonRetryable`（`413/415`），回填正文、引用以及未失败的照片（`pendingPhotos.filter { !failedPhotoIDs.contains($0.id) }`，剔除超限/不支持格式的照片）到 `draftPhotos[cid]` 并清理旧草稿预上传任务。
    - `reconcileNetwork` 将 `draftPhotos.keys` 与 `optimisticMessages.map(\.conversationID)` 并入待校验会话集合；`clearConversationState(id)` 与 `revokeConversation(id)` 取消匹配 `conversationID` 的所有 `photoUploadTasks`、清空 `draftPhotos[id]` 并调用 `localMediaImages.remove(conversationID: id)`；`resetProjection()` 取消全部 `photoUploadTasks`、清空 `draftPhotos` 与 `localMediaImages.clear()`。

### 2. 输入区紧凑媒体条、普通文件上传条与共享气泡网格（`ConversationView.swift` / `OptimisticSendRow.swift` / `ChatMessageView.swift` / `MediaViews.swift`）

- **输入区图片条（`ConversationView.swift`）**：
  - `PhotosPicker` 升级为多选 `[PhotosPickerItem]`，`maxSelectionCount: max(1, 9 - currentPhotoCount)`（已达 9 张时禁用相册入口并给出轻提示）；粘贴图片（`pastedImage`）同走 `addDraftPhoto`。
  - 当 `!draftPhotos.isEmpty` 时，在输入框正上方（`spacing: 8`）展示横向紧凑 `ScrollView(.horizontal, showsIndicators: false)`：`68×68pt` 圆角缩略图（`cornerRadius: 12`），右上角深色半透明圆形 `×` 按钮（视觉 `22×22pt`、透明扩展至 `44×44pt` 触控热区，随时移除）；轻点缩略图以 `.fullScreenCover` 打开全屏 `ImagePreview(image: uiImage)`；无文件名、无 `Send text only` 按钮、`+` 始终保持 `plus.circle` 且不因照片上传禁用。
  - `hasSendable` 包含 `!draftPhotos.isEmpty`；发送按钮在仅含 `draftPhotos` 且无普通文件上传阻塞时立即可点。
- **普通文件上传条（`ConversationView.swift`）**：
  - 非图片文件（`.fileImporter`）沿用 `uploadDrafts`，将原 `ScrollView { ... }.frame(maxHeight: 140)` 替换为 `ViewThatFits(in: .vertical)`（内含紧凑 `VStack` 与上限 `140pt` 的 `ScrollView`），1 条文件只占 1 条高度、彻底消除中间空白。
  - 「仅发送文字，保留附件」按钮改为条件展示：仅当 `!uploading && !voice.busy && !trimmedDraft.isEmpty && uploads.contains(where: { $0.error != nil })` 时出现，彻底消除正常上传中与空草稿时的常驻灰置按钮。
- **共享单图/多图网格与零跳变收敛（`ChatMessageView.swift` / `OptimisticSendRow.swift` / `MediaViews.swift`）**：
  - 在 `ChatMessageView` 内提供共享照片媒体组渲染（`ChatPhotoGrid`）：1 张图按受限最大宽高（`maxHeight: 280`）圆角展示，2+ 张图按统一双列圆角网格（`spacing: 4`, 单元格固定一致高度 `132pt`）展示。
  - `OptimisticBubbleView` 复用 `ChatMessageView`，透传 `optimisticPhotos`（含每张图的本地 `UIImage`、是否正在上传 `!hasPosted && uploadingPhotoIDs.contains(id)`、是否失败 `failedPhotoIDs.contains(id)` 及取消/重试回调）：
    - 上传中且 `!hasPosted`：图片叠半透明遮罩 + 居中进度环 + 可点环心 `×` 取消发送；进入 Phase 2（`hasPosted == true`）隐藏 `×`，由左侧既有 `OptimisticStatusIndicator` 承接发送中状态。
    - 失败：左侧显示既有红 `!`（一键重试或重编辑），失败图片叠轻量重试图层，长按气泡保留「重新发送 / 重新编辑 / 取消发送」。
  - 已确认消息在 `ChatMessageView` 中将可渲染栅格图片附件（`ChatMediaRoute.isRaster` 或 `image/heic` / `image/heif`）归入同一 `ChatPhotoGrid` 渲染，不再在图片下拼接 `📎 photo-xxxx.jpg` 文件名行；不可解码 `image/*`（如 `image/svg+xml`）及普通非图片附件仍在下方沿用 `AttachmentView` 文件行与 QuickLook 预览。
  - `ProtectedImageView` / `ImageRow` 从 `@Environment(\.localMediaImageStore)` 同步首帧读取已解码 `UIImage`（命中则首帧直接显示图片、不闪 `ProgressView`，点击直接以该全分辨率图打开 `ImagePreview`）。

### 3. 全屏沉浸式可缩放图片浏览器（`MediaViews.swift` / `InteractiveCardView.swift`）

- 所有点图入口（`ProtectedImageView`、`InteractiveCardView`、输入区草稿缩略图）统一使用 `.fullScreenCover` 打开 `ImagePreview`。
- `ImagePreview`：
  - 黑底全屏（`Color.black.ignoresSafeArea()`），无白底 `NavigationStack` 与大标题。
  - 核心视图 `ZoomableImageScrollView: UIViewRepresentable`：封装 `UIScrollView` + `UIImageView`，`minimumZoomScale = 1.0`，`maximumZoomScale = ImageZoomGeometry.maxZoomScale(imageSize:viewportSize:)`（至少 `6.0`，对超宽/超长图按 `max(6.0, widthFillScale * 2.5)` 动态放大以确保小字可读）。
  - 手势设计：双指捏合缩放 + 放大后惯性拖动；双击手势在 `1.0x` 时以点击点为中心平滑放大（`ImageZoomGeometry.doubleTapZoomRect`），已放大时平滑复原 `1.0x`；单击手势（`require(toFail: doubleTap)`）切换浮层显隐；UIKit 侧 `UIPanGestureRecognizer` 仅在 `zoomScale <= minimumZoomScale + 0.01` 且向下滑动时生效（不与放大后拖动冲突），下拉位移或速度达阈值关闭浏览器。
  - 渐进原图与错误重试：点开受保护缩略图时同时传入 `placeholder: image` 与 `fetchOriginal`，先即刻展示占位缩略图并叠加角落轻提示加载原图；原图回来后若宽高比一致则原地替换 `UIImageView.image` 并保留当前 `zoomScale` / `contentOffset`。拉取失败时：若无占位图则在黑底居中展示明确错误与「重试 / Retry」按钮；若有占位图则在底部展示非遮挡失败提示条 +「重试 / Retry」按钮。
  - 浮层顶栏：左上角半透明圆形关闭 `×`（`44×44pt` 热区），右上角分享按钮（仅当图片已就绪时可用；点击时才在系统分享表呈现，不提前向磁盘落盘受保护字节，临时文件若需创建则在分享完成/关闭后立即删除）。

### 4. 工作面板动态高度、文案与任务行（`AgentActivityView.swift` / `ChatWorkNavigation.swift`）

- 纯函数模块 `AgentActivityPresentation`：
  - `headline(for page: AgentActivityPage) -> String`：在线且 `main_execution == "idle"` 且 `page.confirmedChildren` 时，`waiting_permission_count > 0` 返回「有协作等待授权 / Delegated work awaits permission」，`running_count > 0` 返回「后台有工作在进行 / Working in the background」，均为 `0` 返回「现在有空，可以聊聊 / Free for a chat」；未确认子项时保留「助手当前空闲 / The assistant is idle」。其余状态保持原语义不变。
  - `fittedSheetHeight(contentHeight: CGFloat, maxCompactHeight: CGFloat) -> CGFloat`：以 `ceil(contentHeight)` 钳制在 `[compactHeight, maxCompactHeight]`；当无障碍大字号或 `ceil(contentHeight) > maxCompactHeight` 时返回需切 `.large` 标记。
- 动态 detent 与二级页隔离：
  - `AgentActivityView` 仅测量 `ScrollView` 内层 `VStack` 的内容高度（`onGeometryChange` + `ceil` 取整），并对 `ScrollView` 施加 `.scrollBounceBehavior(.basedOnSize)`。
  - `ChatWorkDestinations` 持有独立 `@State private var isSummaryVisible = true`（`AgentActivityView` 主页 `.onAppear` 置 `true`、推入任意二级页前/二级页 `.onAppear` 置 `false` 且将 `activityDetent = .large`）。
  - 仅在 `isSummaryVisible == true` 时，通过单一更新函数原子更新 `fittedSheetHeight` 与 `activityDetent`：未溢出且非无障碍大字号时，detent 集合为 `[.height(fittedSheetHeight), .large]` 且选中 `.height(fittedSheetHeight)`；溢出或无障碍大字号时集合为 `[.large]` 且选中 `.large`。多条任务收起分组后因 `isSummaryVisible == true` 可正确缩回贴合高度，且推入二级页期间后台 15s 刷新不会抢改 `.large`。
- 进行中任务行 `sessionLabel`：使用 `NanoTheme.canvas` 圆角卡片（`cornerRadius: 12`、`padding(.horizontal, 12)`、`padding(.vertical, 10)`），左侧展示运行中迷你进度指示或待授权状态点，右侧展示 `chevron.right`（`NanoTheme.muted`）。

## 五端对齐矩阵

| 平台 | 处置方式 | 范围与验证投影 |
|---|---|---|
| `Web` | `platform-exempt` | 用户明确限定本轮仅改 iOS 原生三处入口（发图、看图、工作面板），Web 聊天与看图交互不在本次范围且无共享契约变更。 |
| `Desktop (macOS)` | `platform-exempt` | 桌面端复用 WebView 界面，用户明确限定本轮仅改 iOS，不涉及桌面端变更。 |
| `Desktop (Windows)` | `platform-exempt` | 同上，用户明确限定本轮仅改 iOS，不涉及 Windows 桌面端变更。 |
| `iOS` | `native-sync` | 核心改动端：实施发图、全屏缩放看图、工作面板三处体验改造，并在隔离 iOS 模拟器实测验证全部主路径与边界态。 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 无 Node/Gateway/运行时协议或后台任务规则改动。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 代码与体验综合审查（单独立 reviewer） | 1. 三处 iOS 实现是否完全覆盖 `spec.md` 与 `design.md`、无回归既有发信/持久化/撤权边界及单测？<br>2. 实测 iOS 模拟器画面中，发图无空白/无表单感、气泡三态清晰且多图收敛零跳变、设计长图可放大读清小字、工作面板无底部大片空白且文案自洽与任务行可辨认？<br>3. `delta-spec` 与最终实现是否一致？ | `change-code-review` + `frontend-experience-review`（实施收口阶段） | 冻结 commit diff + iOS 单元测试结果 + 隔离 iPhone 17 Pro 模拟器实走三路径截图证据（发图四态 + 普通文件上传条、长图缩放前后与失败重试、工作面板 0/1 展开/1 收起/多条与二级页进出）。 |

## 契约层增量 (delta-spec)

- `docs/specs/im/ios-client.md`：
  - **更新 `Requirement: 原生媒体操作受会话授权约束` → `Scenario: 选择与分享`**：保留原有普通文件选择、取消不发送、保存或分享仅因用户操作发生及原有图文顺序保持条款；同时明确 iPhone 选图/粘贴图片后停留在聊天输入区紧凑缩略图条并支持多选、全屏预览与随时移除，点发送后以乐观气泡呈现在途上传、中途取消、零跳变完成收敛与失败原地重试，普通文件上传条紧凑贴合无多余空白；点击聊天图片打开深色沉浸式全屏可缩放图片浏览器，支持双指捏合、双击放大/还原与放大后拖动查看细节，原图失败可重试，关闭回到原消息。
  - **更新 `Requirement: 原生 Work 可从当前活动、具体交付与派工关系进入` → `Scenario: 查看活动与追溯回复`**：保留原有身份与状态优先、离线/同步中/未知如实表达与工作记录规则；同时明确头像近况工作面板高度贴合实际内容（无底部大片空白且多条目可增高滚动），主会话空闲但已确认存在进行中/待授权后台协作时顶部状态直观表达后台工作进展而非与下方条目矛盾，进行中任务行提供明确可点击入口提示。

## 风险与回退

- **风险 1**：乐观气泡在 Phase 1 照片尚未传完时若进程强杀，未落盘的本地图片需重新选择发送。**缓解**：选图即后台静默预上传尽量在点击发送前完成传输；传完进入 Phase 2 立刻走既有持久化通道。
- **风险 2**：动态 `.presentationDetents` 与二级页推入/返回交替时的切换稳定性。**缓解**：通过 `isSummaryVisible` 严格隔离主摘要页与二级页，单一入口原子同步 detent 集合与 selection，并在隔离模拟器实测二级页进出与多条收起。
- **回退方案**：改动全部位于独立 `unit/feat-890-ios-media-work-ux` 分支的 iOS 视图与本地状态层，不涉及数据库迁移或服务端契约，整分支可直接回退。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻产品服务（仅测试期按需启动隔离本地 IM fixture） | 终止测试脚本启动的隔离进程并校验端口释放 | 隔离运行 `apps/im-server` 回环端口实例 + 独占新建 iOS 模拟器安装 `NanoIM.app` | `curl -fsS http://127.0.0.1:<port>/openapi.json` + 模拟器实测截屏 |

**Review 驱动方式**：
1. 窄测试与编译：在独占模拟器上运行 `NanoIMTests` 单元测试，核对发图两阶段乐观上传/重连保留/取消/撤权、图片缩放几何与工作面板文案/高度测试全绿。
2. 原生 iOS 实测：在独占临时 iPhone 17 Pro（iOS 26.4）模拟器对隔离本地 IM 执行三路径真实操作与截屏（发图四态含双图零跳变收敛 + 普通文件条、使用本轮设计长图 [design-01-before-vs-after.png](file:///Users/czj/.gemini/antigravity-cli/brain/1ab59c6a-6ac5-4f12-b6a6-ac65926ba657/scratch/design-01-before-vs-after.png) 实测点开全屏与放大拖动看清小字及失败重试、工作面板 1 项展开/收起/0 项/多条与二级页切换）。

**验收前置**：本机已具备完整 Xcode 26.4.1 与 iOS 26.4 模拟器运行时；不需要生产账号或线上环境；验证后删除本轮新建模拟器与临时目录，不触碰用户原有模拟器。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | iOS 发图、全屏缩放看图与工作面板体验改造 | 无 | - | `src/IM/ios/NanoIM/Features/Chat/`、`src/IM/ios/NanoIM/UI/MediaViews.swift`、`src/IM/ios/NanoIM/Features/Agents/AgentActivityView.swift`、`src/IM/ios/Tests/` | **[reviewer]** 1) 发图：选 1–2 张图留在聊天页紧贴输入栏无空白、无随机文件名与灰置「只发文字」按钮、`+` 保持可用，点图预览/点 `×` 移除，点发送乐观上屏在气泡内区分上传中/取消/完成零跳变（含多图网格一致）/失败一键重试；普通文件上传紧凑无异常空白且正常上传/空草稿不现灰按钮；2) 看图：点开设计长图进入深色全屏浏览器，支持双指/双击放大并拖动清晰读出小字，原图失败有明确提示与重试，关闭回到原消息；3) 工作面板：1 项展开/收起均贴合内容无底部大片空白、多条可增高滚动且收起可缩回、二级页切换不回弹、顶部状态不与进行中任务矛盾、任务行具清晰可点击外观。<br>**[worker]** 1) `xcodebuild build` 与相关 `NanoIMTests`（含新增单测）通过；2) 隔离 iOS 模拟器实操走通三条路径并保存可复核前后截图；3) `scripts/docs_check.py` 与 `scripts/check_platform_parity.py` 通过。 |
