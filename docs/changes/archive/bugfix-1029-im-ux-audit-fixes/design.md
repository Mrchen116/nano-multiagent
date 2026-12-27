# bugfix-1029: Nano IM 体验排查 27+4 项缺陷修复 — 技术方案

> 对齐: incident.md v1

## Changelog

- 2026-12-20 (M1): 将本机直连长轮次步骤续拉辅助函数 `stitchLocalLongTurnItems` 抽入 `apps/node/src/local-work-projection.ts` 并由 `apps/node/src/main.ts` 的 `work.snapshot` 与 `work.turns` 调用，使 `apps/node/tests/local-work-direct.test.ts` 直接调用生产实现验证 `> 40` 步拼齐与 `> 4 KiB` 输出骨架化。
- 2026-12-20 (M1): 真实浏览器 E2E 联调捕获 `@radix-ui/react-dialog`（`@radix-ui/react-dismissable-layer` + `Presence`）在 React 19.2.4 生产构建下的无限 ref 重挂载崩溃（`Minified React error #185`），将本单涉及的 `ForwardMessageModal`、`ReeditConflictDialog` 与 `SidebarAgentWorkView` 停止确认弹窗收敛为原生 `createPortal` 无障碍弹窗（保留全部 `role="dialog"`、`aria-modal="true"`、`Escape` 与遮罩关闭语义）。
- 2026-12-20 (M1): 为满足 `test_test_naming_and_size_contract.py` 新增测试文件 `<= 400` 行软上限，按职责将前端新增回归测试拆分为 `ux-probe-send.test.tsx`、`ux-probe-selection.test.tsx`、`ux-probe.test.tsx`、`ux-probe-work.test.tsx`、`ux-probe-file.test.tsx` 与 `ux-probe-desktop.test.tsx`。

## 现状分析

### 涉及范围

- **IM 服务端 (`apps/im-server/src/`)**：
  - `lexical-search.ts`、`message-search.ts`、`message-records.ts`、`messaging.ts`：负责 SQLite `messages_fts` 索引构建（`MESSAGE_FTS_TOKENIZER_VERSION` 驱动启动自动重建）与全文/字面回退检索及命中片段生成。当前存在三处缺口：① `messageSearchSource` 与 `message-search.ts` 仅覆盖 `content` 与 `sticker_json`，未纳入 `attachment_annotation_json`；② `message-records.ts:612` 在 `UPDATE messages SET attachment_annotation_json=?`（L616-620）**之前**就调用了 `syncMessageFts`，导致运行期新发批注写入时 `attachment_annotation_json` 尚为 `NULL`；③ 人类搜索端点 `messaging.ts:1849-1863` 构造 `snippet` 时未回退结构化批注文本。
  - `messaging.ts`（`replyReference`）、`message-previews.ts`（`POST /im/v1/messages/previews`）、`read-history.ts`（`readHistoryItems`）：当消息为顶层 `content === ""` 的原子批量批注（`attachment_annotations[]`）时，分别产出空 `reply_to.content`、空 `content_excerpt` 以及 `message: null`。
- **本机节点直连 Work 快照与分页适配 (`apps/node/src/main.ts`)**：
  - `work.snapshot`（L2250）与 `work.turns`（L2307）直调 `inbox.workStore.query`（单轮内联默认上限 `40` 条，超出时返回本地坐标系 `next_items_cursor`），而桌面只读桥 `desktop-local-wire` 仅开放 `turns` / `item` 两个动作，导致桌面 `local_direct` 模式下单轮超过 40 步的长轮次无法在前端续拉尾部步骤与最终回复（`#20` 本机直连侧）。
- **Web / Desktop 共享聊天发送、草稿、转发、话题与选区模块 (`src/IM/frontend/src/features/chat/`)**：
  - `optimistic-send-store.ts`：`enqueueOptimisticSend` 同步清空输入框并入内存队列，但 `prepareSendAttempt` 仅在 `processItem` 出队执行时调用；同时未区分保存用户原始 `draftSnapshot.replyTo`（避免与发送时从 `artifactQuote` 临时合成的 `effectiveReplyTo` 混淆）与 `draftSnapshot.artifactQuote`。
  - `components/composer-draft-store.ts`：冷启动 `hydrateStoreFromStorage` 漏恢复 `entry.artifactQuote`；跨标签页 `syncStoreFromExternalStorage` 无条件保留 `existing.uploads` 中 `status === "ready"` 但已不在最新 `pending` 内的附件卡片。
  - `components/optimistic-send-bubble.tsx`（`useOptimisticReedit`）与 `chat-workspace-page.tsx`（个人助手填入草稿）：冲突判断均漏检查 `artifactQuote`，且 `applyReedit` 未写回原快照的 `artifactQuote`。
  - `components/forward-message-modal.tsx`：`selectedConversation` 在 `writableTargets` 因搜索过滤不含 `selectedId` 时仍回退到全量 `conversations.find(...)`，导致目标不可见却仍可提交（`#03`）；同时 `sourcePreviewText`（L86-108）对空 `content` 的批量批注返回空串（`#15`）。
  - `components/thread-column.tsx`、`components/message-pane.tsx`：`ThreadColumn.replyToThreadMessage`（L907-925）点击回复纯批量批注消息时本地引用条 `content` 为空（`#15`）；`ThreadColumn` 悬停工具栏（`hasCopyableBody` L186、`handleCopy` L199）与宿主 `MessagePane` 统一右键/长按 `<ContextMenu>`（`message-pane.tsx:2347, 2355-2361`）均要求 `bodyElement !== null`，导致无正文纯批量批注无法复制；同时 `MessagePane.requestCopyPlainText`（`message-pane.tsx:764-780`）对传入文本执行 `.trim()` 后再写入剪贴板，会在真实产品组装链路中抹掉划词复制的前导代码缩进（`#16`）。
  - `components/message-selection-utils.ts`、`components/message-selection-shortcut.tsx`：`resolveSingleMessageSelection` 在区分「复制」与「引用」前提前执行了 `.trim()` 与 `slice(0, 1200)` UTF-16 裸切（`#16`）。
- **Web / Desktop 共享文件面板、批注与右侧 Agent Work 侧栏 (`src/IM/frontend/src/features/chat/artifacts/`、`components/identity-card-popover.tsx`)**：
  - `artifact-types.ts`、`artifact-context.tsx`：`openArtifact` 在已有同 key 标签时，`needsMetaBackfill` 仅判断原标签缺 `messageId`，未处理 `existingMessageId !== incomingMessageId`，且切换宿主消息时 `incomingRootId ?? existingRootId` 误残留旧消息 A 的 `threadRootMessageId`（`#04`）；`local_file` 分支未比较 `File` 实例引用（`#05`）；`AgentWorkArtifactSource` 尚未携带子执行可选标题与引擎字段（`#27`）。
  - `attachment-annotations.ts`、`attachment-annotations-panel.tsx`、`artifact-content-view.tsx`：草稿持久化硬编码 `MAX_STORED_ATTACHMENTS = 50` 静默淘汰旧文件草稿、`MAX_DRAFTS_PER_ATTACHMENT = 50` 静默丢弃超限项（`#08`），缺少单条 `4000` 字前置校验与超限项定位（`#13`），未监听跨标签页 `window` `storage` 事件且发送后无条件按 `id` 删除（`#06`），`QuotaExceededError` 后读取仍优先取 `localStorage` 旧值（`#11`），悬浮卡 `comment` 未按锚点隔离（`#12`），PDF 跨栏跳转在页节点挂载前提前清除 `pendingJump`（`#17`），受保护视频流 `900s` 令牌过期后无续期重试（`#18`），且 `ArtifactContentView` 内容拉取依赖整个 `tab.source` 引用。
  - `sidebar-agent-work-stream.ts`、`sidebar-agent-work-view.tsx`、`components/identity-card-popover.tsx`：停止确认与待确认复查未冻结目标会话/轮次（`#02/#19`），IM 侧单轮步骤未循环消费 `next_cursor`（`#20`），合并时间线首页误过滤非主会话维护轮次且水合写回错桶（`#21`），快照与步骤并发请求缺少 `revision` 单调保护与过期补拉（`#22/#23`），本机直连断线回退未重置旧游标且 `loadEarlier` 漏依赖 `view`（`#24`），实时流缓冲未按会话分桶（`#25`），返回主执行未剥离 `work_session`（`#26`），`catalog=separate` 直达子执行未补取会话目录且引擎名误回退到主执行（`#27`）。
- **原生 iOS 客户端 (`src/IM/ios/NanoIM/`)**：
  - `Features/Chat/ChatStore.swift`：全部 4 个入队入口（`enqueueSend`、`enqueueStickerSend`、`enqueueThreadSend`、`enqueueThreadStickerSend`）均延后到 `processOptimisticItem` 出队才调用 `persistAttempt`，且 `enqueueThreadSend` 未在入队时预启动待传照片上传落盘（`#01-iOS`）。
  - `Features/Chat/MessageReferences.swift`：`ForwardMessageSheet` 同样绕过过滤后的 `writableConversations` 从全量会话取 `selectedConversation` 且搜索隐藏时不清空 `selectedID`（`#03` iOS 同构漏洞），同时 `sourceExcerpt` 对批量批注返回空串（`#15`）。
  - `Storage/CachedThreadReply.swift`、`Features/Chat/ThreadView.swift`、`Features/Chat/ChatModels.swift`：离线话题快照 `CachedThreadMessage` 未持久化 `sticker`、`reply_to.sticker` 与批量批注 `attachment_annotations: [ChatAttachmentAnnotationBatchItem]?`（注：iOS 单条批注评论直接存于非空 `content`，无独立 `ChatAttachmentAnnotation` 字段，`V2`）；话题菜单「复制正文」对批量批注消息复制空串（`V3`）；`ChatMessage.availableReply` 对批量批注生成空 `content`（`#15`），`availableReply(quotedText:)` 漏传 `sticker` 且与 `UI/MarkdownView.swift`、`CachedThreadReply.swift` 一样按扩展字素 `prefix(1200)` 截断导致含 emoji 时 UTF-16 超 `1200` 触发 422（`V4`）。

### 既有约束

- 严守 `AGENTS.md`、`SPEC.md` 与 `docs/specs/im/desktop-client.md` 边界：Desktop `local_direct` 本机直连模式全程不向中心 IM 发起 Work 数据拉取，并保持 `desktop-local-wire` 原有 `turns` / `item` 最小只读白名单不变；`src/IM/frontend` 不从 `@nano/product-contracts` 根入口做 Node 绑定值导入。
- 零数据库 DDL 迁移、零公共 HTTP / RPC 破坏性契约变更：`packages/product-contracts/` 现有 schema、批注上限（`50` 条 / `4,000` 字）及 `reply_quoted_text` 上限（`1,200` UTF-16 代码单元）保持不变。
- 不触及模型可见工具定义、Prompt 或 `packages/personal-assistant/assets/skills/` 随包内置 Skills，亦不触及 `assemblePersonalAssistantRuntime` 评测宿主钩子。
- 严格遵循 `scripts/check_desktop_acceptance.py` 与 `docs/development/frontend-experience.md#桌面原生验收表`：凡 `src/IM/frontend/src/` 非测试 diff 命中桌面系统交互模式（本次预计命中 `artifact-content-view.tsx` 的 `视频播放` 与 `message-pane.tsx` 的 `剪贴板`），须在 Gate 4 `review.md` 与 PR 描述中提供 `macOS WKWebView` 与 `Windows WebView2` 两端桌面原生验收记录（原生实测或明确缺口原因，严禁用 Chromium/Playwright 冒充原生实测）。

### 可复用能力

- **`apps/im-server/src/lexical-search.ts` 的 `MESSAGE_FTS_TOKENIZER_VERSION` 与 `syncMessageFts`（改）**：版本号升至 `'v2'` 自动重建存量 `messages_fts`，同时在 `message-records.ts` 写完 `attachment_annotation_json` 后调用 `syncMessageFts` 覆盖运行期新消息。
- **`apps/node/src/main.ts` 本机 `inbox.workStore.query({ action: 'items' })`（用）**：在 `local_direct` 专用的 `work.snapshot` 与 `work.turns` 内部按本地坐标系与 1 MiB 预算直接续拉拼齐长轮次步骤，零网络往返、零坐标系偏移。
- **`src/IM/frontend/src/features/chat/components/send-attempt-store.ts`（用）**：复用既有 `prepareSendAttempt` / `hydrateOptimisticSends`，将落盘前移至 `enqueueOptimisticSend` 并保存用户原始 `replyTo` 与 `artifactQuote`。
- **`packages/product-contracts/src/im-work-http.ts` 中的 `workReads.items` 与 `workReads.view`（用）**：供 IM 通路循环续拉单轮步骤及 `catalog=separate` 子执行按需补取目录元数据。
- **`apps/im-server/src/media.ts` 的 `videoStreamUrl` 签发接口（用）**：供右侧文件面板在短时流令牌过期或首次加载报错时换取新 `media_token` 并恢复播放进度。

### 相关历史

- `feat-1011-quote-and-attachment-annotations` 引入局部摘录引用、七类附件锚点批注与原子批量批注消息；`bugfix-1028-annotation-delivery`（`c073e9e5e`）修复了 `Work.query` 空正文过滤与面板提交幂等互斥。
- `refactor-1025-edge-first-work-storage-and-relay` 与 `feat-1022-sidebar-agent-work-live-stream` 引入了 `NodeWorkStore` 40 条内联步骤上限、IM `20` 条预览分页、`timeline=combined` + `catalog=separate` 与桌面本机直连双传输通道。

## 架构总览

全单在单一里程碑 `M1` 内统一交付 IM Server、Node 本机直连快照、Web/Desktop 共享前端与原生 iOS 四层修复及回归测试，无并行写文件冲突或跨里程碑逆向依赖：

```mermaid
flowchart LR
  subgraph Server["IM Server & Local Node"]
    S1["annotation-text.ts"] --> S2["message-records (post-annotation syncMessageFts) + lexical-search (v2) + message-search + messaging snippet"]
    S1 --> S3["messaging.replyReference + message-previews + read-history"]
    N1["apps/node main.ts (local_direct snapshot/turns full-turn item stitching)"]
  end
  subgraph Web["Web & Shared Desktop Frontend"]
    W1["optimistic-send-store + composer-draft-store + optimistic-send-bubble + chat-workspace-page"]
    W2["forward-message-modal + thread-column + message-pane + message-selection"]
    W3["artifact-types/context/content-view + attachment-annotations/panel"]
    W4["sidebar-agent-work-stream/view + identity-card-popover"]
  end
  subgraph iOS["Native iOS (NanoIM)"]
    I1["ChatStore (4 enqueue entrypoints immediate freeze/persist)"]
    I2["CachedThreadReply + ThreadView + ChatModels + MessageReferences + MarkdownView"]
  end
```

## 关键决策

### 1. 服务端统一提取结构化批注可读文本，修正新消息 `syncMessageFts` 时序并升 `MESSAGE_FTS_TOKENIZER_VERSION = 'v2'`

**结论**：
1. 在 `apps/im-server/src/annotation-text.ts` 提供统一纯函数：`extractAnnotationSearchText` 提取单条或批量批注的文件名、锚点 `quote` 与全部 `comment`；`summarizeBatchAnnotations` 为空 `content` 的批量批注生成紧凑可读摘要（如 `re: <文件名> (<N>): <首条评论>`，多文件标出其余文件数）。
2. 在 `apps/im-server/src/message-records.ts` 创建消息事务中，将非交互卡片消息的 `syncMessageFts(this.db, id)` 移至 `attachment_annotation_json` 更新完成**之后**执行，同时将 `lexical-search.ts` 的 `MESSAGE_FTS_TOKENIZER_VERSION` 升至 `'v2'`，使历史存量与运行期新发批量批注均实时入索引；`message-search.ts` 字面检索与 `messaging.ts:1849-1863` 人类搜索 `snippet` 同步接入批注检索源文本。
3. 服务端 `messaging.ts`（`replyReference`）、`message-previews.ts`、`read-history.ts` 以及双端本地预览（Web `ForwardMessageModal.sourcePreviewText`、`ThreadColumn.replyToThreadMessage`；iOS `ForwardMessageSheet.sourceExcerpt`、`ChatMessage.availableReply`）在 `content` 为空且 `attachment_annotations` 非空时统一回退至可读批量批注摘要。
- **理由**：同时闭环运行期写入、历史重建、服务端预览/回读与客户端本地弹窗/回复横幅预览，且不污染消息原始空 `content` 字段。
- **拒绝备选**：创建消息时把摘要硬写入 `messages.content` 列。拒绝原因：会导致各端把批量批注同时渲染出结构化卡片与重复正文文本。
- **风险**：大库首次启动重建 `messages_fts` 在单事务内完成，万级消息耗时数十毫秒，风险可控。

### 2. Web 与 iOS 乐观发送均在入队瞬间落盘尝试记录，重编辑精确还原原始 `replyTo` 与 `artifactQuote`

**结论**：
1. Web `enqueueOptimisticSend` 在创建 `queued` 条目时立即启动并缓存该 `item.key` 的唯一 `persistPromise`（`processItem` 出队时 `await` 同一 promise 防并发写竞态）；同时在 `OptimisticSendItem` 与持久化尝试快照中分别保存用户原始 `draftSnapshot.replyTo`（而非发送入口为同会话文件引用临时合成的 `effectiveReplyTo`）与 `draftSnapshot.artifactQuote`，重编辑（`consumeOptimisticForReedit` / `useOptimisticReedit`）与 PA 填入草稿均将 `artifactQuote` 纳入冲突检测，确认重编辑后精确还原原始 `draftSnapshot` 而不产生双重引用横幅（若错误码为 `reply_target_not_found` 则按既有规则剥离失效 `replyTo`）。
2. iOS `ChatStore` 覆盖全部 4 个入队入口（`enqueueSend`、`enqueueStickerSend`、`enqueueThreadSend`、`enqueueThreadStickerSend`）：无未传本地照片时在入队瞬间并行冻结 `prepareMessage` 并调用 `persistAttempt`；含未传本地照片（包括 `enqueueThreadSend` 入队时立即触发 `ensurePhotoUploadTask`）时在照片上传完成瞬间立即冻结并落盘，绝不阻塞于队首挂起请求。
- **理由**：彻底消除入队后刷新/强退丢消息窗口，同时遵循现行契约“重载恢复在消息流底部只读核对一次、不自动重发”。
- **拒绝备选**：刷新恢复后自动重发排队项。拒绝原因：违反长青契约防重复提交原则。
- **风险**：本地存储写失败时与现行行为一致标记为 `failed_retryable`（`storage_unavailable`）。

### 3. 待发批注采用“跨页实时同步与核对提示 + 内容匹配清理 + 内存写败优先 + 前置容量/字数拦截 + 按锚点临时输入隔离”

**结论**：
1. **容量与字数（`#08`、`#13`）**：移除 `attachment-annotations.ts` 中 `MAX_STORED_ATTACHMENTS = 50` 跨文件静默淘汰及单文件静默截断；单文件待发已满 `50` 条或单条评论超过 `4,000` UTF-16 代码单元时，`AttachmentAnnotationsPanel` 在清空输入框前原地拦截、展示字数与明确错误提示，整批提交前若有超长项则指明具体超限条目。
2. **配额回退（`#11`）**：`localStorage.setItem` 抛出配额异常时将该 `bucketKey` 标为内存脏态并返回持久化告警；脏态解除前读取优先返回 `inMemoryDraftFallback` 最新版本，面板展示本地存储空间不足提示。
3. **跨页并发保护（`#06`）**：`ArtifactContentView` 监听 `window` `storage` 事件实时刷新本附件 `queuedDrafts`（若待发批注面板当前已展开且检测到他页内容变更，置入一次性“其他标签页已更新待发批注，请核对后再发送”提示并阻止旧快照盲发）；发送成功回调仅移除存储中 `(id, content)` 与已发送项一致的草稿。
4. **按锚点暂存未提交浮层输入（`#12`）与宿主切换优化（`#04`、`#05`）**：浮层未提交文本按 `anchorKey` 存于组件内存 `Map`，切行不串行、按 `Esc` 收起不丢字、提交后清除；`artifact-context.tsx` 在 `incomingMessageId !== existingMessageId` 时更新 `messageId` 且不沿用旧消息的 `existingRootId`，`local_file` 校验 `File` 引用替换，同时 `ArtifactContentView` 内容加载仅依赖实际数据源标识（`href` / `file` / 内联文本）以避免同附件 URL 切换宿主消息时重复下载大文件。
- **理由**：零数据静默丢失且交互丝滑无多余弹窗或闪烁。
- **拒绝备选**：每次 `Esc` 弹窗确认放弃。拒绝原因：高频代码阅读点行时打断感过重。
- **风险**：未点「加入待发」的浮层临时输入仅存活于当前打开组件内存，符合浮层临时编辑预期。

### 4. 右侧 Agent Work 侧栏锁定停止快照，并在本机节点与 IM 双通路各自原生闭环长轮次水合

**结论**：
1. **停止目标锁定（`#02`、`#19`）**：打开停止确认框时冻结 `{ operationId, mode, stopTarget, sessionId, turnId }`；确认时若原目标轮次已结束或已切换为新轮次，立即关闭弹窗并显示「本轮已结束」而不向新轮次发取消请求；返回 `pending` 后「查询结果」严格复用该冻结目标查询，收到 `409` 收敛为 `stale` 终态。
2. **双通路各自原生闭环长轮次水合（`#20`）**：
   - **IM 通路**：`sidebar-agent-work-stream.ts` 的 `hydrateDeferredTurnsIm` 循环携带 `after_seq: next_cursor` 调用 `workReads.items`（上限 50 页并绑定 `AbortSignal`）直至 `next_cursor === null`，按 `item_id` 幂等合并保序；
   - **Desktop `local_direct` 通路**：在 `apps/node/src/main.ts` 的 `work.snapshot` 与 `work.turns` 内部，对 `next_items_cursor !== null` 的轮次直接在节点本地循环调用 `inbox.workStore.query({ action: 'items', after_seq, view_mode: 'preview' })`（共享同一本地坐标系、对 `> 4 KiB` 工具输出自动骨架化延迟加载并受 1 MiB 响应预算保护）拼齐完整轮次步骤后再经 `LocalNodeBridge` 返回前端，全程零 IM 中心请求、无需放宽 Rust 宿主 `desktop-local-wire` 只读白名单。
3. **合并时间线、单调版本、回退游标与子执行元数据（`#21`–`#27`）**：
   - `timeline=combined` 首页保留全部混合会话轮次（含 `dreaming`），水合结果遍历 `turnsBySession` 所有包含该 `(session_id, turn_id)` 的桶写回（`#21`）；
   - 快照拉取做请求序号与 `revision` 单调保护（`#22`），步骤水合记录起始 `revision`、在 `finally` 释放锁并在摘要推进后自动补拉最新步骤（`#23`）；
   - `local_direct` 断线/报错回退 `im` 时清空本机游标并补齐 `loadEarlier` 对 `view?.timeline` 与 `view?.main_session_id` 的依赖（`#24`）；
   - 实时流改为 `liveStreamsBySession` 按会话独立累计（`#25`）；
   - `fullWorkHref` 在主执行视图剥离 `work_session` 参数（`#26`）；
   - 扩展 `artifact-types.ts` 的 `AgentWorkArtifactSource` 支持从 `IdentityCardPopover` 透传子执行标题与运行引擎，并在 `catalog=separate` 直达子执行且缺目录元数据时按需补取一次含目录摘要；子执行视图下 `runtimeLabel` 绝不回退为主执行 `main_runtime`（`#27`）。
- **理由**：彻底遵守 `desktop-client.md` 本机直连零 IM 流量契约与本地序号坐标系一致性。

### 5. 双端转发过滤清选与选区复制 / `reply_quoted_text` UTF-16 字素边界统一

**结论**：
- Web `ForwardMessageModal` 与 iOS `ForwardMessageSheet`（`MessageReferences.swift`）统一仅允许从当前过滤可见列表确定有效选中会话，当搜索过滤结果不再包含 `selectedId` / `selectedID` 时自动清空选择并禁用发送按钮（`#03` 双端对齐）。
- Web `resolveSingleMessageSelection` 分离 `rawText`（保留缩进与全文供浮层「复制」使用）与 `quoteText`（供浮层「引用」使用），且宿主 `MessagePane.requestCopyPlainText` 仅检查 `text.length > 0`（对纯空白选区检查 `text.trim().length > 0`）后向 `navigator.clipboard.writeText` 原样写入未 `.trim()` 的 `text`，同时让 `MessagePane` 统一 `<ContextMenu>` 与 `ThreadColumn` 悬停工具栏共享纯批量批注可读文本复制回退；Web `normalizeSelectedQuoteText` 与 iOS 统一辅助函数（供 `MarkdownView.swift`、`ChatModels.swift` `availableReply(quotedText:)` 含 `sticker` 保留、以及 `CachedThreadReply.swift` `sanitizeReply` 共用）均在 UTF-16 代码单元累计 `<= 1,200` 内按完整扩展字素簇边界安全截断（`#16`、`V4`）。
- **理由**：双端行为完全对称，彻底消除盲发、复制截断碎表情与 iOS 引用 422。

## 接口与数据流

- **服务端批量批注检索与摘要 (`apps/im-server/src/annotation-text.ts`)**：
  - `extractAnnotationSearchText(annotationJson)` -> 供 `lexical-search.ts`（FTS5 `v2`）、`message-search.ts`（字面回退）与 `messaging.ts`（搜索 `snippet` 回退）使用；`message-records.ts` 在 `attachment_annotation_json` 落库后调用 `syncMessageFts`。
  - `summarizeBatchAnnotations(annotations)` -> 供 `messaging.ts`（`replyReference`）、`message-previews.ts`、`read-history.ts` 使用；Web 与 iOS 客户端内提供同口径轻量格式化函数供转发源消息预览、本地回复横幅与话题批量批注复制（`ThreadColumn` 悬停栏、`MessagePane` 统一右键/长按 `<ContextMenu>` 及 iOS `ThreadView`）调用。
- **文件面板 PDF 延迟定位与视频续期 (`artifact-content-view.tsx`)**：
  - `pendingJump` 为 `pdf-page` 时，待目标 `[data-pdf-page]` 节点实际挂载并完成滚动高亮后再 `clearPendingJump()`（切换 `tab.key` 时自动取消）；
  - 视频状态记录 `expiresAtMs`，在播放/跳转发现令牌过期或首次触发媒体 `onError` 时自动重调 `mediaHttp.videoStreamUrl` 换取新流地址并在 `onLoadedMetadata` 恢复原 `currentTime`（同一错误最多自动重试 1 次）。
- **iOS 离线话题缓存 (`CachedThreadReply.swift`)**：
  - `CachedThreadMessage` 新增可选 Codable 字段 `sticker: MessageSticker?` 与 `attachment_annotations: [ChatAttachmentAnnotationBatchItem]?`（旧缓存缺省解码为 `nil`），`sanitizeReply` 保留 `reply.sticker`，`toDisplayMessage()` 完整还原至 `ChatMessage`。

## 五端对齐矩阵

| 平台 | 处置方式 | 变更内容与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 修改 `src/IM/frontend/src/features/chat/` 下乐观发送队列、草稿持久化与多标签同步、转发弹窗过滤清选与源预览、话题批量批注回复条与复制、选区复制/引用、文件面板宿主与本地文件绑定、批注跨页/配额/超限/按锚点暂存、PDF 首次页码跳转、视频流过期续期及右侧 Agent Work 侧栏状态与分页修复；由前端全套相关 Vitest + 26 个翻转回归用例 + 生产构建 + 隔离真实栈浏览器验证与录屏覆盖 |
| `Desktop (macOS)` | `shared` | 主窗口 WebView 共享 `src/IM/frontend`（含桌面本机 Work 直连断线回退游标重置 `#24` 与多会话流式分桶 `#25`），桌面 Rust 宿主代码无变更；涉及 `artifact-content-view.tsx` 与 `message-pane.tsx` 命中的桌面系统交互（`视频播放`、`剪贴板`）按 `check_desktop_acceptance.py` 在 `review.md` 记录 `macOS WKWebView` 原生实测或明确缺口依据 |
| `Desktop (Windows)` | `shared` | 主窗口 WebView 共享 `src/IM/frontend`，Windows 原生宿主与命名管道协议无变更；在 `review.md`《桌面原生验收表》如实记录 `Windows WebView2` 验收状态（无 Windows 交互环境时显式记录 `缺口` 与具体原因），通过 `check_desktop_acceptance.py` 核验 |
| `iOS` | `native-sync` | 修改 `src/IM/ios/NanoIM/Features/Chat/{ChatStore,ChatModels,MessageReferences,ThreadView}.swift`、`Storage/CachedThreadReply.swift`、`UI/MarkdownView.swift` 及 `src/IM/ios/Tests/` 单测：4 个入队入口即时冻结持久化、转发 Sheet 搜索隐藏自动清选与批量批注预览、话题离线缓存保留贴纸与批量批注、话题复制批量批注可读文本、局部引用按 UTF-16 `<= 1200` 完整字素截断并保留 `sticker`；由 iOS 模拟器 `xcodebuild test` 覆盖 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 修改 `apps/node/src/main.ts`（`work.snapshot` 与 `work.turns`）及 `apps/node/tests/` 对应单测：在 `local_direct` 本机直连读取中对 `next_items_cursor !== null` 的长轮次按本地坐标系与 1 MiB 预算直接拼齐后续步骤，确保不经 IM 中心即可完整展示长轮次最终答复 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| `G1-full-review` | 1. 27 项已复现问题与 `V1`–`V4`（含 `#01-iOS` 及 iOS 转发同步）是否全部按需求与设计闭环且无回归？<br>2. 转发搜索清选防盲发、待发批注超限拦截/按锚点草稿隔离、划词复制与工作记录停止确认等界面交互是否清晰顺畅，且桌面原生系统交互验收表是否符合规范？<br>3. 三份 delta-spec 与实现、长青契约是否严格对齐？ | `change-code-review` + `frontend-experience-review` + `product-journey-review`（Gate 4 独立综合审查） | 1. `apps/im-server`、`apps/node` 与 `src/IM/frontend` Vitest 套件 + 复现包 28 个翻转回归用例、`pnpm build && pnpm typecheck`、前端构建、契约 pytest 与 iOS 模拟器 `xcodebuild test` 原始输出。<br>2. 保活的隔离真实 IM + Web 前端现场（在独立审查完成观察收口前严禁停服或删目录），供独立审查者实测关键用户旅程并核验关键旅程录屏。<br>3. 对照 `python3 scripts/check_desktop_acceptance.py --base-ref origin/develop` 检查受影响桌面操作（预计命中 `视频播放`、`剪贴板`）在 `review.md` 的《桌面原生验收表》（`macOS WKWebView` 与 `Windows WebView2` 两端实测证据或明确缺口说明）。 |

**关键旅程录屏**: 在最终受审版本的隔离真实 IM + Web 前端现场（桌面视口 `1440×900`）录制关键用户旅程 MP4（覆盖转发搜索自动清选防误发、文件面板批注按行独立草稿与超限保护、批量批注发送后立即搜索命中及引用/转发可读摘要预览），保存至 `~/.cache/nano-evidence/journeys/bugfix-1029-im-ux-audit-fixes/` 并附 `README.md` 章节说明与关键帧总览。

## 契约层增量 (delta-spec)

- `IM 服务端消息检索、引用与预览`: `docs/changes/bugfix-1029-im-ux-audit-fixes/specs/im/conversations-messages.md`（明确批量批注 `attachment_annotations[]` 纳入实时/重建全文检索与字面检索及命中片段、`reply_to` 引用摘要、消息链接预览摘录与历史回读投影，且 `reply_quoted_text` 上限为 1,200 UTF-16 代码单元）
- `Web / Desktop 聊天交互、文件批注与视频续期`: `docs/changes/bugfix-1029-im-ux-audit-fixes/specs/im/web-chat-ux.md`（明确排队入队即落盘、`artifactQuote` 持久化与冲突保护、转发搜索过滤清选及批量批注预览/复制、划词复制全文保真与引用完整字符边界、批注按锚点草稿/跨页同步核对/配额优先/容量字数前置拦截及文件面板视频流过期自动续期）
- `iOS 原生客户端乐观发送、转发清选、话题缓存与局部引用`: `docs/changes/bugfix-1029-im-ux-audit-fixes/specs/im/ios-client.md`（明确 4 个入队入口即时落盘、转发 Sheet 搜索过滤清选与批量批注预览、话题离线缓存保留贴纸与批量批注、话题复制格式化批量批注，以及局部引用按 `<= 1200` UTF-16 单元完整字素边界截断）
- `Agent Work 与 Desktop 客户端`: `no spec delta`（`#02`、`#19`、`#20`–`#27` 均为恢复 `docs/specs/im/agent-work.md`、`web-chat-ux.md` 与 `desktop-client.md` 已明确声明的停止目标约束、按页完整水合、本机直连零 IM 流量、合并时间线维护展示、主/子执行链接及回退游标保证）

## 风险与回退

- **风险 1：入队异步持久化与快速首条出队并发写同一尝试键**。缓解：在 `optimistic-send-store.ts` 为每个 `item.key` 缓存唯一的 `persistPromise`，`enqueueOptimisticSend` 立即启动它，`processItem` 在发起网络请求前 `await` 同一个 `persistPromise`。
- **风险 2：超长轮次在 IM 或本机节点续拉过多数据**。缓解：IM 侧循环续拉设 50 页安全上限并绑定 `AbortSignal`；本机 `apps/node` 侧续拉严格遵守既有 1 MiB 单次响应预算上限。
- **回退方案**：本单无数据库 DDL 迁移，FTS 版本 `'v2'` 仅重写虚拟表 `messages_fts`；如需回滚，直接 revert 本 PR 提交即可安全回退。

## 一次性部署迁移

无（`MESSAGE_FTS_TOKENIZER_VERSION` 升至 `'v2'` 后，IM 服务进程打开 SQLite 时通过既有的 `ensureMessageFtsIndex` 自动幂等重建存量全文索引，运行期新消息由 `message-records.ts` 实时写入索引，无需人工运维步骤或 `deployment-prompt.md`）。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离验收栈（IM Server + 构建后 Web 前端） | `./scripts/e2e-down.sh`（或终止审查隔离目录记录的独立 IM 进程 PID） | 在本 worktree 构建 `pnpm build && npm --prefix src/IM/frontend run build` 后，使用独立临时数据目录与空闲端口启动隔离 `apps/im-server`（设置 `IM_FRONTEND_DIST_DIR=$PWD/src/IM/frontend/dist`）或 `./scripts/e2e-up.sh` | `curl -fsS "$IM_URL/healthz"` 返回 `200` |

**Review 驱动方式**:
1. 独立审查者核查冻结提交 diff、`apps/im-server` / `apps/node` / `src/IM/frontend` Vitest（含全部 28 个翻转后的 `ux-probe*` 回归测试）及 iOS 模拟器 `xcodebuild test` 输出；
2. 直接访问保活的隔离真实 IM + Web 前端现场操作验证关键旅程并核验关键旅程录屏；
3. 运行 `python3 scripts/check_desktop_acceptance.py --base-ref origin/develop`、`python3 scripts/check_platform_parity.py --base-ref origin/develop` 与 `./scripts/docs-check`，核实受影响桌面系统交互（`视频播放`、`剪贴板`）在 `review.md` 的《桌面原生验收表》（若在 macOS 原生 `Crewden` WKWebView 实测则附同提交原生观察证据，未在原生壳或 Windows WebView2 实测的端如实填 `缺口` 与具体原因，绝不以浏览器证据替代）。

**验收前置**: 本机 Node/pnpm/vitest、Playwright Chromium、`ffmpeg` 及 Xcode iOS Simulator（均已在本机就绪，无需外部付费凭据；本机无 Windows WebView2 交互会话，按规范在桌面原生验收表登记 `Windows WebView2` `缺口`）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | 全栈修复 Nano IM 27+4 项发送、转发、文件批注、检索摘要、工作记录与 iOS 对齐缺陷 | 无 | `G1` | `apps/im-server/src/{annotation-text,lexical-search,message-records,message-search,messaging,message-previews,read-history}.ts`、`apps/im-server/tests/`；`apps/node/src/{main,local-work-projection}.ts`、`apps/node/tests/`；`src/IM/frontend/src/features/chat/{optimistic-send-store.ts,chat-workspace-page.tsx}`、`src/IM/frontend/src/features/chat/components/{composer-draft-store.ts,optimistic-send-bubble.tsx,forward-message-modal.tsx,message-pane.tsx,thread-column.tsx,identity-card-popover.tsx,message-selection-utils.ts,message-selection-shortcut.tsx}`、`src/IM/frontend/src/features/chat/artifacts/{artifact-types.ts,artifact-context.tsx,artifact-content-view.tsx,attachment-annotations.ts,attachment-annotations-panel.tsx,sidebar-agent-work-stream.ts,sidebar-agent-work-view.tsx}` 及对应前端测试；`src/IM/ios/NanoIM/Features/Chat/{ChatStore,ChatModels,MessageReferences,ThreadView}.swift`、`src/IM/ios/NanoIM/Storage/CachedThreadReply.swift`、`src/IM/ios/NanoIM/UI/MarkdownView.swift`、`src/IM/ios/Tests/` | **[reviewer]** 1. Web/Desktop 与 iOS 连发排队消息在首条挂起期间刷新/重启不丢失；多标签清空草稿不残留失效就绪附件卡；刷新、重编辑与 PA 填入草稿均完整保留并保护 `artifactQuote`（无双重引用横幅）；Web 与 iOS 转发窗口搜索隐藏已选目标时自动清除选择并禁用发送；桌面划词浮层「复制」保留缩进、全文与完整 emoji，Web 与 iOS 局部「引用」均在 `<= 1200` UTF-16 单元内按完整字素截断且提交不报 422。<br>2. 同附件跨消息切换准确绑定最新宿主消息与话题根且不重拉同一文件字节，同名同元数据本地文件重开读取最新字节；待发批注跨页同步并提示核对、仅清理内容匹配项、单文件 50 条与单条 4,000 字前置拦截不丢输入、取消跨 50 文件静默淘汰、配额写满内存优先并提示、浮层未提交文字按锚点独立暂存不串行；首次跳 PDF 页码精准定位，文件面板视频流令牌过期自动续期保进度。<br>3. 批量批注（运行期新发与存量重索引）支持全文/字面搜索并返回可读 `snippet`，引用回复（含双端本地引用横幅）、双端转发窗口源预览、消息链接预览与历史回读均呈现可读摘要；iOS 离线话题缓存完整呈现贴纸（含引用贴纸）与批量批注，双端话题均支持复制纯批量批注可读文本。<br>4. 右侧 Work 停止确认与待确认复查严格锁定原轮次；长轮次在 IM 与桌面 `local_direct`（全程本机节点拼齐、零 IM 请求）下均完整展示最终答复；合并时间线保留维护轮次详情；慢响应不倒退状态且摘要推进后自动补拉最新步骤；桌面直连回退翻页切换为 IM 数字游标不报 400；多会话实时流独立累计；返回主执行与独立目录子执行链接、标题与引擎显示准确。<br>**[worker]** 1. 将复现包 6 个测试文件共 28 个反向诊断用例全部翻转为正向回归测试并全绿通过，同时通过 `apps/im-server`、`apps/node`（含 `local_direct` >40 步长轮次单测）与 `src/IM/frontend` 既有测试套件。<br>2. 补充并通过 iOS 模拟器 `xcodebuild test`（覆盖 4 个入队入口持久化、转发搜索清选与批量批注预览、`CachedThreadMessage` 贴纸/批量批注离线还原、话题批量批注复制及 `ChatModels`/`MarkdownView`/`CachedThreadReply` UTF-16 `<= 1200` 字素截断）。<br>3. 通过 `pnpm build && pnpm typecheck`、`npm --prefix src/IM/frontend run build`、`./scripts/docs-check`、契约 pytest，在隔离真实栈完成端到端实测并录制交付关键旅程 MP4，并在 Gate 4 `review.md` 完成符合 `check_desktop_acceptance.py` 与 `check_platform_parity.py` 要求的验收记录。 |
