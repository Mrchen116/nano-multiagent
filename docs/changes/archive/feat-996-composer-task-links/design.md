# feat-996: 聊天输入框内嵌可点击且支持整体退格删除的任务链接 — 技术方案

> 对齐: spec.md v1

## Changelog

- **v2（响应 Gate 2 Round 1 评审 `C1`~`C6`、`W1`~`W5`、`R1`~`R3`）**：
  - **iOS 单遍 Wire 与延迟照片上传闭合（`C1`）**：将 `ChatAPI.swift` 与 `ChatModels.swift` 纳入设计及 M2；`PendingSend` 保留 display-mention + Markdown-task-link 形式供 `OptimisticBubbleView` 与 `applyReedit` 使用，同时新增可选 `wireContent: String?`，由 `enqueueSend` / `enqueueThreadSend` 在清草稿前单遍计算 `ComposerTaskLink.wireContent(...)` 并写入 `PendingSend`；`IMClient.prepareMessage` 优先采用 `draft.wireContent ?? ChatText.wire(draft.content, participants: participants)`，避免二次跑 `ChatText.wire` 破坏标题内 `@` 或在 Phase 1 照片上传完成后丢失 `draftTaskLinks`。
  - **iOS `flushDrafts` 脏检查与 `setDraft` 调用点闭合（`C2`、`W3`）**：`ChatStore` 新增 `serializedDraftForStorage(id)`，`queuedDrafts` 与 `flushDrafts` 均以序列化串比对（解决 `dirtyDraftIDs` 不清理与失败不重试）；明确 `setDraft`/`setThreadDraft` 在 `taskLinks == nil` 时按 `oldText -> newText` 协调、`adoptCompose`/`enqueueSend` 显式清空、`selectCompletion` 与 `quickMentionAction` 同步平移、`VoiceDraft` 尾追加保留前序链接；修正失权清理符号为 `resetProjection()` 与 `clearConversationState(_:)` / `revokeConversation(_:reason:)`。
  - **iOS 结构体命名、失效话题回退与 `onReference` 全链路闭合（`C3`、`W1`、`W2`）**：统一命名为 `TaskReferencePayload(title:url:)`；将 `NanoIMApp.swift`、`TasksView.swift`、`ConversationTasksView.swift`、`ChatInfoView.swift`、`TaskEmbeddedCardsView.swift` 纳入 M2；升级 `PendingThreadTarget` 持有结构化 `fallbackTaskReference: TaskReferencePayload?`，更新 `NanoIMApp.handleInAppURL` 透传该字段，`resolvePendingThreadRoot` 同步清理 `threadDraftTaskLinks[key]` 并用 `ComposerTaskLink.append` 写入主聊天；保留旧三参 `prepareTaskReference(conversationID:text:threadRootID:)` 原始文本语义以 100% 兼容 `ChatStateTests.swift:586-637`；`ThreadView` 消除双 `.onChange` 竞态改用原子同步；明确 iOS 本地磁盘持久化仅覆盖主聊天草稿（话题草稿维持既有内存态）；`decodeStoredDraft` 采用显式字符扫描器处理 `\\`/`\[`/`\]` 转义并严格校验 `InAppIMRoute.parse(...)` 为 `.task(...)`。
  - **iOS `ComposerTextView` 中文 IME 与富文本更新闭合（`C4`）**：`Coordinator` 维护 `(lastSettledText, lastSettledLinks)` 仅在 `markedTextRange == nil` 时更新，`shouldChangeTextIn` 仅拦截无组合态原子删除，`textViewDidChange` 在 `markedTextRange == nil` 时对 `(lastSettledText -> textView.text)` 跑 `reconcile`；`updateUIView` 比对 `(lastRenderedText, lastRenderedLinks)` 并保存/恢复 `selectedRange`；严禁附加 `NSAttributedString.Key.link`，仅用 `.foregroundColor` + 正文字体（与已发送消息链接视觉一致）。
  - **双端 `@mention` / `/` Slash 触发防误弹（`C5`）**：Web `matchMentionTrigger` / `matchSlashTrigger` 与 iOS `ChatText.completion` 均新增 `taskLinks` 参数，当 `cursor > span.start && cursor <= span.end` 或 `[match.start, match.end)` 与任一任务链接重叠时返回 `null`/`nil`。
  - **Web 路径、React 19 原生事件、路由安全与细节闭环（`C6`、`W4`、`W5`、`R1`~`R3`）**：修正 `optimistic-send-store.ts` 路径并补齐 `prepareSendAttempt`/`hydrateOptimisticSends`；`tryAtomicMentionBackspace` 同步平移 `draftTaskLinks` 且软键盘展开后对展开结果跑 `reconcileDraftMentions`；改用 `useEffect` 绑定原生 `beforeinput`（避免 React 19 JSX `onBeforeInput` 不触发 `deleteContentBackward`）；`onOpenTaskLink` 在 `ChatComposer` 外部由 `useInRouterContext()` 保护的包装或 `chat-workspace-page.tsx` 注入，不破坏无 Router 的 `MessagePane` 单测；补齐 `discussInChat` `setSelectionRange`、`buildMirrorNodes` 不受 `isGroup` 限制、`.chat-composer-highlight-mirror` 显式 `line-height: 1.5`、`onScroll` 清悬停、`event.detail <= 1`、`ArrowLeft/Right` 修饰键门控、`draftTaskLinks` 全量 reset/dirty 检查及精准尾/头纯删约束。

## 现状分析

### 涉及范围

- **Web / Desktop 共享前端（`src/IM/frontend/src/`）**：
  - 任务入口写入点：
    - `features/tasks/task-graphs-page.tsx`（`discuss`）：当前把 `[任务: 标题](/tasks/...)` 原始 Markdown 字符串拼接到 `draft` 并附带末尾 `\n`。
    - `features/tasks/conversation-tasks-panel.tsx`（`discussInChat`）：同上，向主聊天或关联话题 `draft` 写入原始 Markdown 字符串与末尾 `\n`，且仅调用 `focus()` 未将 DOM 光标置到末尾。
  - 草稿与输入框核心链路：
    - `features/chat/components/composer-draft-store.ts`：`ComposerSnapshot` 当前仅持有 `draft`、`draftMentions`、`replyTo`、`pending`、`uploads`、`slashDismissed`，需扩展可选 `draftTaskLinks?: DraftTaskLink[]` 并在 `cloneComposerSnapshot`、`hydrateStoreFromStorage`、`persistStoreToStorage`（含 `hasContent`）、`editComposerDraft`（含 `changed` 判重）全链路维护。
    - `features/chat/components/composer-task-links.ts`（新增）：仿照 `composer-mentions.ts` 的纯函数偏移引擎，负责任务链接区间解析、追加、编辑协调（含移动端软键盘纯删尾/头原子展开）、原子退格/前向删除、区间平移、头尾空白裁剪平移与 Markdown 格式化。
    - `features/chat/components/composer-mentions.ts` & `slash-candidates.ts`：`matchMentionTrigger` 与 `matchSlashTrigger` 增加 `taskLinks` 守卫；`tryAtomicMentionBackspace` / `applyMentionSelection` 配合同步平移 `draftTaskLinks`。
    - `features/chat/components/mention-parser.ts`：`reconstructWireContent(draftText, mentions, taskLinks = [])` 单遍合并提及与任务链接，避免标题内 `@` 被误解析。
    - `features/chat/components/chat-composer.tsx` & `styles/global.css`：在既有 `<textarea>` + `.chat-composer-highlight-mirror` 架构上扩展 `.chat-composer-task-link` 渲染（不受 `isGroup` 限制，单聊/PA/群聊均生效；`.chat-composer-highlight-mirror` 显式对齐 `line-height: 1.5`）、基于 `getClientRects()` 的悬停指针与单击跳转（`event.detail <= 1`、`onScroll`/`onMouseLeave` 清悬停）、原生 `el.addEventListener("beforeinput", ...)` + `onKeyDown` + `handleChange` 三层原子删、非修饰 `ArrowLeft`/`ArrowRight` 越过保护，以及 `@提及`/Slash 偏移联动。
    - `features/chat/chat-workspace-page.tsx`、`features/chat/components/message-pane.tsx`、`features/chat/components/thread-column.tsx`、`features/chat/optimistic-send-store.ts`、`features/chat/components/optimistic-send-bubble.tsx`：路由安全地注入 `onOpenTaskLink`（兼容无 `MemoryRouter` 的 `MessagePane` 单测），打通主聊天/话题发送、`insertMention` 平移、`draftSeed` 重置、`prepareSendAttempt` / `hydrateOptimisticSends` 持久化及失败消息「重新编辑」恢复 `draftTaskLinks`。
- **原生 iOS 客户端（`src/IM/ios/NanoIM/`）**：
  - 任务入口与中间透传链路：
    - `Features/Tasks/TaskGraphView.swift`（`TaskNodeView`「回聊天讨论并引用」）、`TasksView.swift`、`ConversationTasksView.swift`、`Features/Chat/ChatInfoView.swift`、`Features/Chat/TaskEmbeddedCardsView.swift`、`App/NanoIMApp.swift`：统一经 `TaskReferencePayload(title:url:)` 传入 `ChatStore.prepareTaskReference`，并确保 `NanoIMApp.handleInAppURL` 在重建 `PendingThreadTarget` 时透传 `fallbackTaskReference`。
  - 草稿、发送与输入框核心链路：
    - `Features/Chat/ComposerTaskLink.swift`（新增）：纯值类型 `DraftTaskLink`（UTF-16 偏移）、`TaskReferencePayload` 及纯函数引擎（区间解析、追加、编辑协调、原子删、插入平移、与 `ChatText.wire` 协同的单遍 wire 序列化、字符扫描器 `decodeStoredDraft` 与 `NSAttributedString` 构造）。
    - `Features/Chat/ChatText.swift`：`ChatText.completion` 新增可选 `taskLinks: [DraftTaskLink] = []` 参数，阻止标题内 `@`/`/` 误弹候选面板。
    - `Features/Chat/ChatModels.swift` & `Features/Chat/ChatAPI.swift`：`PendingSend` 新增可选 `wireContent: String?`（Codable 向后兼容），`IMClient.prepareMessage` 优先使用 `draft.wireContent ?? ChatText.wire(draft.content, participants: participants)`，避免二次跑 `ChatText.wire` 破坏标题内 `@` 或在延迟照片上传后丢失 `draftTaskLinks`。
    - `Features/Chat/ChatStore.swift`：新增 `draftTaskLinks` 与 `threadDraftTaskLinks`；`serializedDraftForStorage(id)` 统一驱动 `queuedDrafts` 与 `flushDrafts` 的脏标记清理及错误重试；`seed.drafts` 与 `applyReeditToMainComposer` 通过 `decodeStoredDraft` 还原主聊天任务链接；`resolvePendingThreadRoot` 失效话题回退时同步迁移 `DraftTaskLink`；`resetProjection()` 与 `clearConversationState(_:)` 彻底清理；保留旧三参 `prepareTaskReference(conversationID:text:threadRootID:)` 原始文本语义以兼容既有 `ChatStateTests`。
    - `Features/Chat/ConversationView.swift` & `Features/Chat/ThreadView.swift`：`ComposerTextView`（`PasteTextView: UITextView`）维护 `(lastSettledText, lastSettledLinks)` 与 `(lastRenderedText, lastRenderedLinks)`，安全处理中文 IME `markedTextRange`、仅以 `.foregroundColor` 渲染强调色链接（不加 `NSAttributedString.Key.link`）、`selectionRects(for:)` 精准单击门控、`shouldChangeTextIn` 原子删、`textViewDidChangeSelection` 光标保护与 `typingAttributes` 复位、VoiceOver 自定义动作；`ThreadView` 消除双 `.onChange` 竞态改用原子同步并在 `send()`/`applyReedit()` 完整透传任务链接。

### 既有约束

- **架构红线（`AGENTS.md` / `SPEC.md`）**：纯客户端（Web/Desktop 共享前端 + 原生 iOS）变更，不修改 `packages/product-contracts`、IM 服务端、Node/PA 或 DSH 运行时；不改变发送后的消息协议与外部通道降级语义。
- **不改通用富文本与不破既有输入契约**：
  - Web 保留原生 `<textarea>`（兼容所有 `getByRole("textbox")` 测试、中文 IME、粘贴图片/文件、`useComposerHeight`、自动换行与滚动对齐），绝不替换为 `contenteditable`。
  - 保留「复制引用」剪贴板按钮输出标准 Markdown（供手工粘贴）。
  - 保留发送后 `TaskGraphLink` 与 iOS `MarkdownContent` 既有渲染、站内跳转与权限校验，不改动旧「动态任务卡与历史文本」提案相关的已发送消息行为。
  - 严格保留登出、切号、失权（Web `forgetComposerConversation` / `forgetComposerUser`、iOS `resetProjection()` / `clearConversationState(_:)`）对草稿与任务链接的完整清理。
  - 保持 iOS 既有持久化范围边界：主聊天草稿经 `ChatRepository` 持久化跨重启恢复，话题草稿沿用既有内存态（不新增 SQLite 表或迁移）。

### 可复用能力

- **Web `composer-mentions.ts` + `.chat-composer-highlight-mirror`（`bugfix-987`）**：成熟的 UTF-16 区间追踪、`reconcileDraftMentions`、`tryAtomicMentionBackspace` 和零字宽偏移镜像高亮层。
- **Web `resolveInAppImRoute`（`features/navigation/in-app-im-link.ts`）**：统一解析当前 IM（含 Desktop `desktopImOrigin`）任务路由 `appPath`，保证点击输入框任务标题与点击已发送消息链接的导航行为和权限边界一致。
- **iOS `ComposerTextView`（`PasteTextView: UITextView`）与 `InAppIMRoute.parse`**：原生输入框已是 `UITextView`，可直接叠加 `NSAttributedString`、受控 `UITapGestureRecognizer` 与 `openURL` 环境动作，复用 `NanoIMApp.handleInAppURL` 打开 `TaskGraphView` 弹层。

## 架构总览

```mermaid
flowchart LR
  subgraph Web["Web / Desktop (共享 src/IM/frontend)"]
    WT["TaskGraphsPage / ConversationTasksPanel\nappendTaskLinkToDraft()"]
    WS["composer-draft-store\ndraft + draftMentions + draftTaskLinks\n(localStorage / sessionStorage)"]
    WC["ChatComposer\n<textarea> + mirror(.chat-composer-task-link)\ngetClientRects点击 + 原生beforeinput/原子退格"]
    WW["reconstructWireContent()\n单遍合并 <mention/> + [title](url)"]
    WT --> WS --> WC --> WW
  end

  subgraph IOS["原生 iOS (src/IM/ios/NanoIM)"]
    IT["TaskNodeView -> TaskReferencePayload(title, url)\n经 onReference / NanoIMApp 透传"]
    IS["ChatStore\ndrafts/threadDrafts + draftTaskLinks\n(serializedDraftForStorage 落盘, 启动解码)"]
    IC["ComposerTextView (UITextView)\nsettled状态防IME失配 + selectionRects点击\nshouldChangeTextIn原子删 + 光标保护"]
    IW["PendingSend(content, wireContent)\n单遍合并 <mention/> + [title](url)"]
    IT --> IS --> IC --> IW
  end
```

## 关键决策

1. **采用「纯可见标题 + UTF-16 区间元数据（`DraftTaskLink`）」模型，绝不引入 `contenteditable` 或独立引用栏**
   - **Web / Desktop**：`ComposerSnapshot` 新增可选字段 `draftTaskLinks?: DraftTaskLink[]`（每项 `{ label, url, start, end }`，缺省 `[]`）。从任务页带入时，`draft` 仅写入干净任务标题（`node.title.trim()`，空则兜底 `t("tasks.taskReference")`），无 `[任务: ...]` 前缀、无 URL、无末尾多余 `\n`，使光标默认落在 `span.end`——用户进入聊天按一次退格即可整条删除，直接打字则在标题后自然续写普通正文。`conversation-tasks-panel.tsx` 在同会话聚焦后调用 `el.focus()` 并显式 `el.setSelectionRange(nextDraft.length, nextDraft.length)`。若已有草稿，沿用 `\n\n` 段落分隔后追加标题并保留已有 `draftMentions` 与 `draftTaskLinks`。
   - **iOS**：`ChatStore` 新增 `draftTaskLinks: [String: [DraftTaskLink]]` 与 `threadDraftTaskLinks: [String: [DraftTaskLink]]`。统一定义 `TaskReferencePayload(title: String, url: URL)`，并扩展全部 `onReference` 回调链（`TaskGraphView`、`TasksView`、`ConversationTasksView`、`ChatInfoView`、`TaskEmbeddedCardsView`、`NanoIMApp`）透传可选 `TaskReferencePayload?`（纯跳回聊天传 `nil`）。`PendingThreadTarget` 新增 `fallbackTaskReference: TaskReferencePayload?`，`NanoIMApp.handleInAppURL` 重建 target 时同步保留；`resolvePendingThreadRoot` 在失效话题回退时同步移除 `threadDrafts[key]` 与 `threadDraftTaskLinks[key]` 中的对应项，并以 `ComposerTaskLink.append` 结构化追加到主聊天草稿。保留旧三参 `prepareTaskReference(conversationID:text:threadRootID:)` 原始文本语义以完全兼容 `ChatStateTests.swift:586-637`。
   - **列表 `[草稿]` 预览零改造收益**：因两端的可见 `draft` 本身就是干净标题文本，Web `useComposerDraftPreviews` 与 iOS `ChatListView.draftSummary` 自动展示 `[草稿] <任务标题> ...`，彻底消除原始 Markdown 泄漏。

2. **Web / Desktop 点击识别基于镜像层 `getClientRects()` 命中检测，兼顾路由安全与像素对齐**
   - `buildMirrorNodes(text, mentions, isGroup, taskLinks = [], hoveredTaskLinkIndex = null)` 将 `draftTaskLinks`（单聊/PA/群聊均生效，不受 `isGroup` 限制）与 `draftMentions`（仅 `isGroup` 时生效）合并按 `start` 升序渲染。任务链接渲染为 `<span className="chat-composer-task-link" data-task-link-index={i} data-task-link-url={span.url}>...</span>`。
   - CSS 显式在 `.chat-composer-highlight-mirror` 上设定 `line-height: 1.5` 与 `<textarea>` 完全一致；`.chat-composer-task-link` 仅设置颜色（`oklch(0.50 0.18 255)`，悬停 `oklch(0.42 0.18 255)`）与下划线（`text-decoration: underline; text-underline-offset: 2px`），**严禁任何水平 `padding`/`margin`/`border`/`font-weight`**，保证多行换行与滚动时镜像与 `<textarea>` 100% 像素对齐。
   - `onMouseMove` 遍历 `[data-task-link-index]` 的 `getClientRects()`（裁剪到 `mirrorRef.getBoundingClientRect()` 可视区内），命中时设置悬停态与 `cursor: pointer`；`onMouseLeave` 与 `onScroll` 立即清除悬停态。
   - `onPointerDown` 记录起点；普通左键单击（`event.button === 0`、`event.detail <= 1`、无修饰键、拖拽位移 `<= 4px`、选区折叠）命中任务链接 rect 时，执行 `el.blur()` 并调用 `onOpenTaskLink(span.url)`。
   - **路由安全**：`MessagePane` / `ThreadColumn` 不在顶层无条件调用 `useNavigate()`（避免破坏无 `MemoryRouter` 的既有单测）；优先使用外层 `chat-workspace-page.tsx` 传入的 `onOpenTaskLink`，缺省时通过 `useInRouterContext()` 守卫子钩子安全回退到 React Router `navigate(route.appPath)`（基于 `resolveInAppImRoute(url, window.location.href, getDesktopImOrigin())`）。

3. **iOS `ComposerTextView`（`UITextView`）的点击门控、中文 IME 保护与样式隔离**
   - **严禁 `NSAttributedString.Key.link`**：链接区间仅施加 `.foregroundColor: UIColor(named: "Accent") ?? .tintColor`（与已发送气泡内 `MarkdownView` 链接的强调色一致，不引入 UIKit `linkTextAttributes` 或长按菜单/拖拽冲突）。
   - **受控单击识别**：`PasteTextView` 挂载 `UITapGestureRecognizer`，其 `UIGestureRecognizerDelegate.gestureRecognizer(_:shouldReceive:)` 通过 `UITextRange` + `selectionRects(for:)`（微扩 2pt 并裁剪到可视 `bounds`）检测触点是否命中任一任务链接：未命中返回 `false`（100% 交还原生编辑与光标定位），命中返回 `true`（`cancelsTouchesInView = true`），回调执行 `resignFirstResponder()` + `onOpenTaskLink(link.url)` → SwiftUI `openURL(url)` → `NanoIMApp.handleInAppURL`。同时挂载 `accessibilityCustomActions` 供 VoiceOver 用户直接打开任务。
   - **中文 IME 与属性更新安全**：`Coordinator` 持有 `(lastSettledText, lastSettledLinks)` 与 `(lastRenderedText, lastRenderedLinks)`：
     - `markedTextRange != nil` 期间绝不覆写 `attributedText`，也不更新 `lastSettled*`；
     - `shouldChangeTextIn` 仅在 `markedTextRange == nil && replacementText.isEmpty` 且命中任一任务链接时拦截执行整条原子删除并更新 `attributedText`/`selectedRange`/绑定；
     - 其余编辑（含中文拼音确认、自动纠错、撤销重做、滑行输入）统一在 `textViewDidChange` 且 `markedTextRange == nil` 时，基于 `ComposerTaskLink.reconcile(previousText: lastSettledText, nextText: textView.text, links: lastSettledLinks)` 计算新链接区间，随即更新 `lastSettled*` 与高亮属性并保存/恢复 `selectedRange`；
     - `updateUIView` 在 `markedTextRange == nil` 且 `(lastRenderedText != text || lastRenderedLinks != taskLinks)` 时重建 `attributedText` 并保存/恢复 `selectedRange`，显式复位 `typingAttributes` 为正文 `body` + `UIColor(named: "Ink")`。

4. **双端一致的原子退格、前向删除、光标越过与 `@`/`/` 触发防误弹**
   - **Web / Desktop**：
     - 原子删三层闭环：
       1. `onKeyDown`：非修饰、非组合态（`!isComposing && keyCode !== 229`）下，折叠光标位于 `span.end` 按 `Backspace` 或位于 `span.start` 按 `Delete` 时整条删除任务链接并平移后续 `draftTaskLinks` 与 `draftMentions`；同时 `tryAtomicMentionBackspace` 删掉 `@提及` 时亦同步调用 `shiftTaskLinksForEdit` 平移后续 `draftTaskLinks`。
       2. 原生 `beforeinput`：在 `useEffect` 中对 `inputRef.current` 绑定原生 `addEventListener("beforeinput", ...)`（绕过 React 19 JSX `onBeforeInput` 不触发 `deleteContentBackward` 的限制），拦截 `deleteContentBackward` / `deleteContentForward` 执行同样的原子删除。
       3. `handleChange` 精准兜底：仅当发生纯删除（`delta < 0 && prefixLen + suffixLen === nextText.length`）且删除区间 `[prefixLen, prevEditEnd)` 是某任务链接 `[span.start, span.end]` 的真子集并贴合其头或尾时，自动展开删除该任务链接剩余部分（绝不过度吞噬多词选区外的普通文字），随后将展开后的 `(adjustedDraft, adjustedCursor)` 再交给 `reconcileDraftMentions` 保证提及偏移一致。
     - 光标保护：仅在 `!e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.nativeEvent.isComposing` 且选区折叠时，`ArrowLeft` 在 `span.end` 跳至 `span.start`、`ArrowRight` 在 `span.start` 跳至 `span.end`。
     - 触发防误弹：`matchMentionTrigger` 与 `matchSlashTrigger` 均接收 `taskLinks`，凡 `cursor > span.start && cursor <= span.end` 或 `[match.start, match.end)` 与任一任务链接重叠时直接返回 `null`。
   - **iOS**：
     - `ChatText.completion(_:selection:mentions:participants:taskLinks:)` 在 `selection.location > span.start && selection.location <= span.end` 或候选触发区间与任一任务链接重叠时直接返回 `nil`。
     - `textViewDidChangeSelection` 在 `markedTextRange == nil && selectedRange.length == 0` 且光标落入 `link.start < loc < link.end` 时吸附至最近边界，并复位 `typingAttributes`。
     - `ConversationView.selectCompletion` / `quickMentionAction` 与 `ThreadView.selectCompletion` / `quickMentionAction` 在改写草稿时同步平移 `taskLinks`；`ThreadView` 消除独立双 `.onChange` 竞态，以直接绑定 `store` 或原子读写同步 `(draft, taskLinks)`。

5. **单遍 Wire 序列化、持久化与失败重编辑无损往返**
   - **Web / Desktop**：
     - `trimDraftWithEntities(draft, mentions, taskLinks)` 同步裁剪并平移两类区间；`reconstructWireContent(draft, mentions, taskLinks)` 合并排序单遍输出 `<mention .../>` 与 `[escapedLabel](url)`（转义 `\`、`[`、`]`），确保任务标题中的 `@` 绝不误转。
     - `composer-draft-store.ts`（`cloneComposerSnapshot`、`hydrateStoreFromStorage`、`persistStoreToStorage`、`editComposerDraft`）、`optimistic-send-store.ts`（`OptimisticSendItem`、`EnqueueOptimisticSendInput`、`prepareSendAttempt`、`ReeditDraftPayload`、`hydrateOptimisticSends`）、`optimistic-send-bubble.tsx`（`useOptimisticReedit`）、`message-pane.tsx`（`draftSeed`/`commit`/`insertMention`）及 `thread-column.tsx`（`send`）全链路传递并在发送/替换/清理时显式归零 `draftTaskLinks: []`。
   - **iOS**：
     - `ComposerTaskLink.wireContent(text, links: links, participants: participants)` 在单遍中将任务链接区间输出为 `[escapedLabel](url)`，仅对任务链接之外的普通正文分段调用 `ChatText.wire(segment, participants: participants)`，彻底消除标题内 `@` 误转。
     - `PendingSend` 保存 `content`（display 文本 + Markdown 任务链接，供 `OptimisticBubbleView` 渲染可点击标题与 `applyReedit` 解码还原）与可选 `wireContent: String?`（单遍 wire 文本，在 `enqueueSend`/`enqueueThreadSend` 清空 `draftTaskLinks` 前立即计算并冻结，哪怕 `needsPhotoUpload == true` 延迟到 Phase 2 调用 `prepareMessage` 也不会丢失）。`IMClient.prepareMessage` 编码 `draft.wireContent ?? ChatText.wire(draft.content, participants: participants)`。
     - `ChatStore` 新增 `serializedDraftForStorage(_ id: String) -> String`；`setDraft` 将序列化串入队 `queuedDrafts`，`flushDrafts` 用 `self.serializedDraftForStorage(id) == body` 判定清理 `dirtyDraftIDs` 与失败重试。`seed.drafts` 水合与 `applyReeditToMainComposer` / `ThreadView.applyReedit` 使用字符扫描器 `ComposerTaskLink.decodeStoredDraft(_:origin:)`（正确反转义 `\\`/`\[`/`\]`，并严格校验 `InAppIMRoute.parse(url, origin: origin)` 命中 `case .task(...)`，外部链接与非任务站内链接保持纯文本）。

6. **不制作独立 HTML 原型，无 Agent Context 与一次性部署迁移影响**
   - 理由：交互完全融入既有聊天输入框并复用发出后任务链接的既有视觉语言，无新增面板或独立页面；不涉及模型可见 Prompt、工具 Schema 或随包 Skill 变更；无数据迁移。

## 接口与数据流

### Web / Desktop 关键接口变更
- `src/IM/frontend/src/features/chat/components/composer-task-links.ts`（新增）：
  - `DraftTaskLink`、`resolveTaskLinkSpans`、`appendTaskLinkToDraft`、`reconcileDraftTaskLinks`、`tryAtomicTaskLinkDeletion`、`shiftTaskLinksForEdit`、`trimDraftWithEntities`、`formatTaskLinkMarkdown`、`isOffsetBlockedByTaskLinks`。
- `src/IM/frontend/src/features/chat/components/composer-draft-store.ts`：
  - `ComposerSnapshot` 新增 `draftTaskLinks?: DraftTaskLink[]`（`EMPTY_COMPOSER_SNAPSHOT` 默认 `[]`）。
- `src/IM/frontend/src/features/chat/components/composer-mentions.ts` & `slash-candidates.ts` & `mention-parser.ts`：
  - `matchMentionTrigger` / `matchSlashTrigger` 新增可选 `taskLinks?: readonly DraftTaskLink[]`；`reconstructWireContent(draftText, mentions, taskLinks = [])`。
- `src/IM/frontend/src/features/chat/components/chat-composer.tsx`：
  - `ChatComposerProps` 新增 `draftTaskLinks?: DraftTaskLink[]`、`onOpenTaskLink?(url: string): void`；`buildMirrorNodes(text, mentions, isGroup, taskLinks = [], hoveredTaskLinkIndex = null)`；原生 `beforeinput` 监听器。
- `src/IM/frontend/src/features/chat/optimistic-send-store.ts` & `components/optimistic-send-bubble.tsx` & `components/message-pane.tsx` & `components/thread-column.tsx` & `chat-workspace-page.tsx`：
  - 全链路透传与重置 `draftTaskLinks`，路由安全注入 `onOpenTaskLink`。
- `src/IM/frontend/src/features/tasks/task-graphs-page.tsx` & `conversation-tasks-panel.tsx`：
  - `discuss` / `discussInChat` 改用 `appendTaskLinkToDraft` 并在同会话聚焦时 `setSelectionRange(nextDraft.length, nextDraft.length)`。

### iOS 关键接口变更
- `src/IM/ios/NanoIM/Features/Chat/ComposerTaskLink.swift`（新增）：
  - `DraftTaskLink`、`TaskReferencePayload`、`ComposerTaskLink`（`resolve`、`append`、`reconcile`、`tryAtomicDelete`、`shift`、`wireContent`、`markdownStorageText`、`decodeStoredDraft`、`attributedString`）。
- `src/IM/ios/NanoIM/Features/Chat/ChatText.swift`：
  - `completion(_:selection:mentions:participants:taskLinks:)`。
- `src/IM/ios/NanoIM/Features/Chat/ChatModels.swift` & `ChatAPI.swift`：
  - `PendingSend.wireContent: String?`；`prepareMessage` 优先使用 `draft.wireContent`。
- `src/IM/ios/NanoIM/Features/Chat/ChatStore.swift`：
  - `draftTaskLinks`、`threadDraftTaskLinks`、`PendingThreadTarget.fallbackTaskReference`、`serializedDraftForStorage(_:)`、`setDraft(_:_:taskLinks:)`、`setThreadDraft(conversationID:rootMessageID:text:taskLinks:)`、`prepareTaskReference(conversationID:taskReference:threadRootID:)`（并保留旧三参 raw-text 重载兼容 `ChatStateTests`）。
- `src/IM/ios/NanoIM/Features/Chat/ConversationView.swift`、`ThreadView.swift`、`TaskEmbeddedCardsView.swift`、`ChatInfoView.swift`、`Features/Tasks/TaskGraphView.swift`、`TasksView.swift`、`ConversationTasksView.swift`、`App/NanoIMApp.swift`：
  - 全链路透传 `TaskReferencePayload?` 与 `ComposerTextView` 富文本点击/退格/IME 协调。

## 五端对齐矩阵

| 平台 | 处置方式 | 影响与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 改造 `src/IM/frontend/src/` 任务回聊写入（`task-graphs-page.tsx`、`conversation-tasks-panel.tsx`）、草稿模型与序列化（`composer-task-links.ts`、`composer-draft-store.ts`、`composer-mentions.ts`、`slash-candidates.ts`、`mention-parser.ts`、`optimistic-send-store.ts`、`optimistic-send-bubble.tsx`）及主聊天/话题共用 `ChatComposer`；通过全量 Vitest、生产构建及隔离 `--profile daily` 活栈 Chromium（桌面 `1440×900` + 移动 `390×844`）端到端实测与录屏验证 |
| `Desktop (macOS)` | `shared` | 桌面主窗口 WebView 复用 `src/IM/frontend` 构建产物与 `resolveInAppImRoute`（尊重 `desktopImOrigin`），不修改 Tauri 原生宿主代码；由 Web 单元/集成测试、构建与桌面视口真实浏览器实测覆盖 |
| `Desktop (Windows)` | `shared` | 同上，复用 `src/IM/frontend` 构建产物，不修改 Windows 原生宿主代码；由 Web 测试、构建与桌面视口实测覆盖 |
| `iOS` | `native-sync` | 改造 `src/IM/ios/NanoIM/Features/Chat/`、`Features/Tasks/` 与 `App/NanoIMApp.swift`（新增 `ComposerTaskLink.swift`，升级 `ChatText`、`ChatModels`、`ChatAPI`、`ChatStore`、`ConversationView`、`ThreadView`、`TaskGraphView` 及中间 `onReference` 透传）；通过 `./src/IM/ios/scripts/build.sh unit-test`（覆盖 `ComposerTaskLinkTests`、`ChatStateTests`、`ChatTextTests` 回归）及独立 iOS 模拟器原生交互实测验证 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不改动 `apps/node/`、节点 RPC、执行运行时或后端协议 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 组 1 · 双端代码与契约审查 | Web/Desktop 与 iOS 改动是否完整兑现 `spec.md` 与 `design.md`、无回归破坏（含既有 `@提及` / `/` 命令偏移与防误弹、React 19 原生 `beforeinput`、无 Router 单测兼容、iOS `PendingSend.wireContent` 延迟照片上传、中文 IME 组合、失效话题回退、`flushDrafts` 脏标记与重试、草稿清理及三份 delta-spec 对齐） | `change-code-review`（Gate 4） | 审查最终 diff、`npm --prefix src/IM/frontend test`、`npm --prefix src/IM/frontend run build`、`./src/IM/ios/scripts/build.sh unit-test`、`./scripts/docs-check`、`check_platform_parity.py` 及三份 delta-spec 校对 |
| 组 2 · Web 真实浏览器体验与旅程审查 | 在隔离 `--profile daily` 活栈的真实 Chromium（桌面 `1440×900` + 移动 `390×844`）中：从全局任务与本会话任务栏带入主聊天/话题后输入框视觉是否与发出后链接一致（无原始 Markdown、无多余引用栏/×、无字符错位）、点击标题能否跳转任务并保留草稿、紧随按一次退格能否整条删除而不伤邻接文字、发送后气泡是否正常渲染可点击、刷新后是否恢复 | `frontend-experience-review` + `product-journey-review`（Gate 4，合并同组共享隔离 worktree 活栈） | 共享运行中的 worktree 隔离 IM（`./scripts/e2e-up.sh --profile daily`）与真实 Chromium 实测、截屏肉眼核验与关键旅程录屏复核 |

**关键旅程录屏与 iOS 实测**：
- Web：在最终受审版本使用隔离 `--profile daily` 现场，以 Playwright 录制 1 条桌面（`1440×900`）关键旅程短录屏并截取桌面/移动关键帧，保存到 `~/.cache/nano-evidence/journeys/feat-996-composer-task-links/`（不写入 PR），覆盖「任务详情带入聊天 → 输入框显示可点击标题 → 点击标题回看任务并返回保留草稿 → 混排普通文字与一次退格整体删除 → 再次带入并发送后正常渲染链接」。
- iOS：除全量 `build.sh unit-test` 外，使用独立模拟器和隔离 IM 跑实测 UI/手势验证（`NANO_IOS_SIMULATOR_ID` + 独占 `NANO_IOS_BUILD_ROOT`），核实原生输入框呈现、点击打开与一次退格整条删除。

## 契约层增量 (delta-spec)

- **IM Web Chat UX**：`docs/specs/im/web-chat-ux.md` — 增量见 `docs/changes/feat-996-composer-task-links/specs/im/web-chat-ux.md`（`MODIFIED` `Web IM 未发送输入按会话隔离`；`ADDED` `Web IM 聊天输入框支持可点击与整体退格删除的任务链接`）。
- **IM iOS Client**：`docs/specs/im/ios-client.md` — 增量见 `docs/changes/feat-996-composer-task-links/specs/im/ios-client.md`（`MODIFIED` `iOS 独立客户端保持 IM 业务与权限契约` 中 `输入与辅助访问` 及 `聊天输入和身份延续 Web 体验`；`MODIFIED` `本地聊天内容先于网络呈现并可离线阅读` 中 `[草稿]` 摘要与主聊天重启恢复）。
- **IM Task Graphs**：`docs/specs/im/task-graphs.md` — 增量见 `docs/changes/feat-996-composer-task-links/specs/im/task-graphs.md`（`MODIFIED` `群任务视图记录本群创建及编辑的节点` 中「回聊天讨论并引用」与关联 Thread 回退条款）。
- **Desktop Client / Node / Conversations & Messages**：`no spec delta`（Desktop 经 WebView 共享 Web 前端，服务端与 Node 协议不变）。

## 风险与回退

- **风险 1（Web 镜像层与 `<textarea>` 字体/换行微差导致点击命中偏移）**：显式统一 `.chat-composer-highlight-mirror` `line-height: 1.5`，约束 `.chat-composer-task-link` 无水平宽度变化，沿用 `scrollbar-gutter: stable` + `scrollTop` 同步，`getClientRects()` 逐行检测并裁剪可视区，经真实 Chromium 多行折行与滚动实测验证。
- **风险 2（React 19 JSX `onBeforeInput` 漏事件与移动端软键盘绕过 `keydown`）**：采用原生 `addEventListener("beforeinput")` + `onKeyDown` + `handleChange` 精准纯删展开三层闭环，展开后同步重跑 `reconcileDraftMentions`。
- **风险 3（iOS 中文 IME 组合期偏移失配与 `typingAttributes` 污染）**：通过 `Coordinator` 的 `(lastSettledText, lastSettledLinks)` 仅在 `markedTextRange == nil` 时协调并重绘，严禁 `NSAttributedString.Key.link`，每次更新保存/恢复 `selectedRange` 并复位 `typingAttributes`。
- **风险 4（iOS 延迟照片上传或二次 `ChatText.wire` 破坏标题内 `@`）**：通过 `PendingSend.wireContent` 在清空草稿前单遍冻结 wire 正文，`IMClient.prepareMessage` 优先复用该字段。
- **回退方案**：纯客户端增量，无后端协议或 SQLite schema 变更；异常时可直接回退本 PR。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离本地 IM + Web 前端（worktree） | `./scripts/e2e-down.sh` | `npm --prefix src/IM/frontend run build && ./scripts/e2e-up.sh --profile daily` | `source .e2e-ports.env && curl -fsS "$IM_URL/health"` |

**Review 驱动方式**:
1. 窄验证与构建：
   - Web：`npm --prefix src/IM/frontend test`、`npm --prefix src/IM/frontend run build`
   - iOS：`NANO_IOS_SKIP_WEB_BUILD=1 ./src/IM/ios/scripts/build.sh unit-test`（配合独立 `NANO_IOS_SIMULATOR_ID` 与 `NANO_IOS_BUILD_ROOT`）
   - 治理：`./scripts/docs-check`、`python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref HEAD`
2. 真实浏览器验收：登录隔离 IM（`.e2e-ports.env` 中的 `IM_URL`，`nano` / `nano1234`），在「日常协作」群或 PA 私聊中创建至少 1 个测试任务（含普通中文标题及较长标题），分别在桌面 `1440×900` 与移动 `390×844` 视口验证：
   - 从全局任务页与右侧「本会话任务」点「去聊天讨论」带入主聊天与话题输入框，核实仅显示蓝色可点击标题（无原始 Markdown、无新增引用栏/×）。
   - 单击标题跳转至任务详情并返回聊天，核实草稿与链接保留；点击空白处仅聚焦输入。
   - 在标题前后输入普通文字，光标置于标题紧后方按一次 Backspace，核实整条删除且邻接文字完好；再带入并发送，核实发出气泡正常渲染为可点击任务链接且侧栏草稿摘要干净；刷新页面验证未发送任务链接仍可点击与整体删除。
3. iOS 原生模拟器实测：在同一隔离 IM 上使用独立模拟器运行原生 UI/手势验证，核实输入框呈现、点击打开、一次退格整体删除与发送。

**验收前置**: 无仓库外外部账号或收费凭据依赖；iOS 编译与模拟器测试依赖本机 Xcode 工具链（已就绪）。

## Milestones

### M1: Web / Desktop 共享实现与测试
- `composer-task-links.ts`：UTF-16 区间模型与纯函数引擎（含宽度对齐的图标占位槽 `TASK_LINK_ICON_PLACEHOLDER`、标准标题 `title` 与展示 token `label` 分离、`trimDraftWithEntities` 边界保护）、单趟序列化（仅输出 `[title](url)` 不写入视觉装饰）。
- `composer-draft-store.ts` / `optimistic-send-store.ts` / `chat-composer.tsx` / `task-graph-link.tsx` / `message-pane.tsx` / `thread-column.tsx` / `task-graphs-page.tsx` / `conversation-tasks-panel.tsx` / `styles/global.css` / `i18n/{zh,en}.json`：输入框与已发送消息（真人与 Agent）统一轻量行内任务标签（`ListChecks` 图标 + 弱化 `任务 · ` / `Task · ` + 高对比标题），普通链接保持原样，整条复制通过 `data-clipboard-exclude` 排除装饰。

### M2: 原生 iOS 实现与测试
- `ComposerTaskLink.swift` / `ConversationView.swift` / `ThreadView.swift` / `ChatListView.swift` / `MarkdownView.swift` / `ChatStore.swift` / `ChatAPI.swift` / `ChatModels.swift` / `ChatText.swift` 与全部任务引用入口：输入框（`NSTextAttachment("checklist")` + 弱化 `任务 · ` + 强调色标题 + `CAShapeLayer` 圆角淡底标签，1:1 UTF-16 偏移）与已发送消息（含任务标签的段落使用 `TaskTagMarkdownTextView` 统一圆角标签与整块点击并保留文本选择与 AST 纯文本复制）完全对齐。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | Web / Desktop 输入框任务链接（任务入口、区间引擎、点击跳转、原子退格、持久化与重编辑） | 无 | A | `src/IM/frontend/src/features/chat/components/composer-task-links.ts`、`composer-draft-store.ts`、`composer-mentions.ts`、`slash-candidates.ts`、`mention-parser.ts`、`chat-composer.tsx`、`message-pane.tsx`、`thread-column.tsx`、`optimistic-send-bubble.tsx`、`features/chat/optimistic-send-store.ts`、`chat-workspace-page.tsx`、`features/tasks/task-graphs-page.tsx`、`conversation-tasks-panel.tsx`、`styles/global.css` 及对应单测/集成测试（含同步更新 `task-panorama.test.tsx`、`task-thread-affinity.test.tsx`、`conversation-tasks-panel.test.tsx`） | **[reviewer]** 1. 从全局任务页与本会话任务栏带入主聊天/话题时，输入框显示发出后同款蓝色可点击标题（无原始 Markdown、无引用栏/×），已有草稿/提及/附件保留且光标落在 `span.end`。 2. 单击标题（`detail <= 1`）可跳往任务并保留草稿；点击空白/普通文字正常放光标；无 `MemoryRouter` 的既有 `MessagePane` 单测不回归。 3. 紧随标题按一次退格（含原生 `beforeinput` 与软键盘精准纯删兜底）整条删除不伤邻接文字；`@提及` 原子退格同步平移任务链接；标题内 `@`/`/` 不误弹候选；左右箭头修饰键门控、刷新持久化、侧栏 `[草稿]`、发送单遍序列化（标题内 `@` 不误转）与失败重编辑/`prepareSendAttempt` 全部闭环。 **[worker]** Web 定向及全量 Vitest、`npm --prefix src/IM/frontend run build` 全绿。 |
| M2 | 原生 iOS 输入框任务链接（任务入口、`ComposerTaskLink`、`ChatStore`/`ChatAPI`、`ComposerTextView` 点击/退格/IME 与实测验证） | 无 | A | `src/IM/ios/NanoIM/Features/Chat/ComposerTaskLink.swift`、`ChatText.swift`、`ChatModels.swift`、`ChatAPI.swift`、`ChatStore.swift`、`ConversationView.swift`、`ThreadView.swift`、`TaskEmbeddedCardsView.swift`、`ChatInfoView.swift`、`Features/Tasks/TaskGraphView.swift`、`TasksView.swift`、`ConversationTasksView.swift`、`App/NanoIMApp.swift` 及对应 `Tests/` / `UITests/` | **[reviewer]** 1. 原生全部任务详情入口经 `TaskReferencePayload` 向主聊天或关联话题（含 `NanoIMApp` 透传与 `resolvePendingThreadRoot` 失效话题回退）写入强调色可点击任务标题，且旧三参 `prepareTaskReference` 兼容 `ChatStateTests`。 2. `ComposerTextView`（无 `NSAttributedString.Key.link`）通过 `selectionRects(for:)` 单击打开任务并保留草稿；紧随按一次退格整条删除不伤邻接文字；中文 IME 经 `(lastSettledText, lastSettledLinks)` 稳定不丢链接；标题内 `@`/`/` 不误弹 `ChatText.completion`；`typingAttributes` 保持普通正文色；`ThreadView` 消除双 `.onChange` 竞态。 3. `PendingSend.wireContent` 保证延迟照片上传与单遍序列化均不误转标题内 `@`；`flushDrafts` 经 `serializedDraftForStorage` 正确维护 `dirtyDraftIDs`/重试，主聊天草稿重启与失败重编辑经字符扫描器无损还原，列表 `[草稿]` 干净展示，`resetProjection()`/`clearConversationState(_:)` 彻底清理。 **[worker]** iOS `build.sh unit-test` 全绿 + 独立模拟器实测证据 + Web 隔离活栈实测与关键旅程录屏 + `docs-check` / `check_platform_parity.py` 全绿。 |
