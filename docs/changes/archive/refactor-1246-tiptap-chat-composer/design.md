# refactor-1246: 聊天输入栏迁移至文档模型富文本内核（Tiptap / ProseMirror） — 技术方案

> 对齐: motivation.md v1

## Changelog

## 现状分析

### 涉及范围

- **Web / Desktop 共享前端（`src/IM/frontend/src/features/chat/`）**：
  - `components/chat-composer.tsx`（1374 行）：主聊天框与群话题框共享的受控输入组件，当前由透明 `<textarea>` + 绝对定位 Mirror `<div>` + 手写 `beforeinput`/方向键/`getClientRects()` 命中测试构成。
  - `components/composer-mentions.ts`（416 行）、`components/composer-task-links.ts`（457 行）、`emoji/composer-emoji.ts`（434 行）：负责 `@提及`、任务标签与内联表情的 UTF-16 span 追踪、冲突 `prefixCap` diff（`reconcileDraft*`）、原子退格与占位符（`\u2003\u2060`、全角空格）编解码。
  - `components/mention-parser.ts`（173 行）：对外提供 `reconstructWireContent`、`parseMentions`、`plainPreviewText`、`trimDraftWithEntities`，连接草稿快照与发送协议。
  - `components/composer-draft-store.ts`（724 行）、`components/use-main-composer.ts`、`components/thread-column.tsx`、`components/message-pane-composer.tsx`、`components/message-pane.tsx`、`components/use-message-actions.tsx`、`optimistic-send-store.ts`、`components/mention-picker.tsx`、`components/slash-picker.tsx`、`components/slash-candidates.ts`、`components/composer-controls.tsx`、`emoji/emoji-art.tsx`、`styles/global.css`：草稿持久化、跨标签同步、桌面热更新恢复、发送/失败重编辑、焦点控制、表情 SVG Data URI 渲染及候选浮层。
  - `features/tasks/conversation-tasks-panel.tsx`、`features/tasks/task-graphs-page.tsx`：外部任务入口通过 `appendTaskLinkToDraft` 写入草稿并聚焦输入框（其中 `conversation-tasks-panel.tsx:207` 当前硬编码 `document.querySelector(".chat-pane-composer textarea")`）。
  - `src/IM/frontend/package.json` 与 `src/IM/frontend/package-lock.json`：前端不在根 `pnpm-workspace.yaml` 内，CI 使用 `npm --prefix src/IM/frontend ci`；当前基于 React `19.1.1`、Vite `7.3.8`、Vitest `4.1.11`、Playwright `1.60.0`，尚无富文本编辑器依赖。
- **iOS 原生端（`src/IM/ios/NanoIM/Features/Chat/`）**：
  - `ComposerTaskLink.swift`（`reconcile` L249–L295）、`DefaultEmojiCatalog.swift`（`reconcile` L522–L565）、`ConversationView.swift`（`textViewDidChange` L2269–L2286）及 `src/IM/ios/Tests/ComposerTaskLinkTests.swift`、`src/IM/ios/Tests/DefaultEmojiTests.swift`：保留原生 `UITextView` 富文本输入框，但存在与 Web 同源的 `prefixCap = min(cursor, nextLen) - max(0, delta)` 过度截断隐患。
- **不在改动范围**：`apps/im-server/`、`apps/desktop/`（Rust 宿主无需改动，直接加载同份前端包）、`apps/node/`、`packages/personal-assistant/`、`packages/product-contracts/`、根 `pnpm-lock.yaml`。

### 既有约束

- **跨包依赖红线**（[AGENTS.md](../../../AGENTS.md)）：`src/IM/frontend` 仅依赖 `@nano/product-contracts` 与自身前端依赖，不引入后端/DSH 依赖；线上消息 wire 协议（`<mention type="user" target_id="..."/>`、`[escapedTitle](url)`、`[微笑]`/`:smile:`）必须 100% 向后兼容。
- **草稿持久化与多端共享契约**（[web-chat-ux.md](../../specs/im/web-chat-ux.md)）：`ComposerSnapshot` 在 `localStorage` 与桌面更新热重载中已落盘，升级后旧格式草稿必须无损恢复；主聊天与群话题共享同一套输入组件与交互契约；所有视觉外观保持既有设计（不引入视觉改版，因此不需要新建 HTML 原型）。
- **桌面原生验收约束**（[frontend-experience.md](../../development/frontend-experience.md)）：因触及前端输入栏剪贴板、文件粘贴、拖放协作与快捷键，需按桌面原生验收表在 macOS WKWebView 实测并明确记录 Windows WebView2 覆盖或客观环境缺口，且通过 `scripts/check_desktop_acceptance.py`。
- **React 19 兼容性**：前端运行 React `19.1.1`，编辑器包须原生声明 React 19 peerDependency。

### 可复用能力

- **复用**：
  - `MentionPicker`、`SlashPicker`、`EmojiPicker`、`InlineEmojiIcon`（并从 `emoji-art.tsx` 导出 `inlineEmojiDataUri(id)` 复用 `src/IM/shared/default-emoji-svgs.json` 的 `data:image/svg+xml;utf8,...` 缓存）、`parseInlineEmojiSegments`、`ComposerAttachmentButton`、`ComposerAttachmentCard`、`AttachmentChip`、`AttachmentDropzone`、`pasteComposerFiles`、`filterMentionCandidates`、`filterSlashCandidates`、`parseMentions`、`reconstructWireContent`、`formatTaskLinkMarkdown`、`findInlineEmojiById`：全部复用。
  - `composer-draft-store.ts` 的作用域隔离、跨标签合并、`localStorage` / Desktop 持久化与清理钩子：全部复用。
- **改造替换**：
  - `ChatComposer` 内部编辑层由 `<textarea>` + Mirror 叠层替换为 Tiptap / ProseMirror 实例；
  - `inputRef` 由裸 `HTMLTextAreaElement` 升级为统一 `ChatComposerHandle` 接口，闭合所有外部焦点、`focusEnd`、`contains` 归属判断与任务栏回聊聚焦；
  - `composer-mentions.ts` / `composer-task-links.ts` / `composer-emoji.ts` 中面向 `<textarea>` 的 `reconcileDraft*`、`tryAtomic*`、`shift*` 与 Mirror 渲染函数全部移除，仅保留纯格式化、过滤、wire 协议编解码与外部草稿追加（`appendTaskLinkToDraft`）等纯工具。
- **不采用**：
  - Tiptap 商业 Pro 扩展（如 `@tiptap-pro/extension-emoji`）：全部使用 MIT 开源核心包与自定义节点，不引入收费依赖；
  - `ReactNodeViewRenderer`（React Portal 渲染内联原子节点）：为避免 WKWebView 下 Portal 异步挂载引发光标跳变与 IME 中断，3 个内联原子节点统一采用同步原生 DOM `renderHTML` / 轻量 DOM `NodeView`。

### 相关历史

- `bugfix-987`（`e438fdcb9`）：为修复在 `@Al` 前插入 `@` 误吞旧提及，在 `reconcileDraftMentions` 引入 `prefixCap = nextCursor - delta`，成为本次 macOS 拼音 IME 丢 `@禅` 绑定的直接源头。
- `feat-996`（`0ce9bdb6d`、`bf0b08d8b`）：在纯文本中引入 `\u2003\u2060` 占位符与 `getClientRects()` 点击命中，并将同款 `prefixCap` 复制到 Web `composer-task-links.ts` 与 iOS `ComposerTaskLink.swift`。
- `feat-1009`（`409e6114c`、`001aab3e7`）：在纯文本中引入全角空格占位符并复制第 3/5 份 `prefixCap` 至 Web `composer-emoji.ts` 与 iOS `DefaultEmojiCatalog.swift`。
- `bugfix-992`、`bugfix-1037`、`bugfix-1196`：围绕 IME 组合态键码 `229`、候选面板焦点隔离与 Windows `CRLF` 粘贴做了多轮外围补丁。

## 架构总览

将 Web / Desktop 输入栏从「纯文本 `<textarea>` + 透明叠层 Mirror + 外部偏移 diff」重构为「单一 Tiptap / ProseMirror 文档树（`paragraph+` 模型）」：

```mermaid
flowchart LR
  subgraph Before["改造前（纯文本 + 外部 diff 猜意图）"]
    TA["textarea (color: transparent)"] -->|"onChange + selectionStart"| Diff["3 套 reconcileDraft* + prefixCap"]
    Diff --> SnapOld["ComposerSnapshot (draft + 3 组 UTF-16 spans)"]
    SnapOld --> Mirror["Mirror div (绝对定位叠层 + 不可见占位符)"]
  end

  subgraph After["改造后（Tiptap / ProseMirror 单一文档源）"]
    PM["Tiptap / ProseMirror EditorView\n(Document(paragraph+) + Text +\nMentionNode / TaskLinkNode / InlineEmojiNode)"]
    PM -->|"onUpdate (AST 遍历精确导出)"| Bridge["Snapshot ↔ Doc 双向转换器\n(docDigest 防自回写)"]
    Bridge <-->|"仅外部变更才 hydrate\n(切会话 / 快速@ / 任务带入 / 重编辑)"| SnapNew["ComposerSnapshot\n(完全兼容旧格式持久化)"]
    PM -->|"view.composing=false 查询光标前文"| Pickers["复用 MentionPicker / SlashPicker / EmojiPicker"]
    Pickers -->|"单事务替换插入原子节点 + 尾随空格"| PM
    SnapNew -->|"commit"| Wire["reconstructWireContent\n(wire 协议 100% 不变)"]
  end
```

该图说明重构如何消除外部偏移 diff：编辑态的唯一事实源变为 ProseMirror AST，IME 组合输入仅作用于独立 `TextNode`，物理上无法触碰或丢弃前导 `MentionNode`、`TaskLinkNode`、`InlineEmojiNode`；`ComposerSnapshot` 退化为纯外部交换/持久化格式，由 AST 精确导出而不反向靠 diff 猜测。

## 关键决策

### 1. **选用 Tiptap v3（`3.35.3`）极简 MIT 核心包并采用规范 `paragraph+` 文档模型，为未来富文本/Markdown 留好 Schema 扩展口**
- **理由**：用户明确未来可能演进到所见即所得富文本与 Markdown 实时排版（加粗、标题、列表、引用块、代码块）。Tiptap v3 原生声明 React 19 peerDependency（`^17 || ^18 || ^19`），本期仅安装极简 MIT 组合（`@tiptap/core`、`@tiptap/pm`、`@tiptap/react`、`@tiptap/extension-document`、`@tiptap/extension-paragraph`、`@tiptap/extension-text`、`@tiptap/extensions` 中的 `Placeholder` 与 `UndoRedo`），**本期不启用 `HardBreak`、`StarterKit` 或任何商业 Pro 扩展**，直接确立唯一规范换行模型 **`doc -> paragraph+`**（后续演进富文本块级节点只需升级为 `block+` 并追加标准 Mark/Block 扩展）：
  - **换行双向无损规则**：`ComposerSnapshot.draft` 按 `"\n"` 拆分为等数量 `paragraph` 节点（空行对应空 `paragraph`，确保 `appendTaskLinkToDraft` 的 `"\n\n"` 与多行空白精确往返）；`serializeDocToSnapshot(doc)` 用 `"\n"` 拼接各 `paragraph` 文本。
  - **空态与占位符**：空文档为单个空 `paragraph`（`doc.childCount === 1 && doc.firstChild.childCount === 0`），`Placeholder` 仅在整篇为空时显示；CSS 设 `.chat-composer-editor p { margin: 0; }` 使段落换行视觉与旧 `<textarea>` 单行高度完全一致。
  - **触发器作用域与既有契约对齐**：`extractSlashTrigger(state)` 仅在**第 1 段**（`$from.index(0) === 0`）生效，匹配「仅整篇草稿开头或前导 `@提及 ` 后触发 `/`、不在第 2 行行首误触发」的既有契约；`extractMentionTrigger(state)` 扫描当前段落内 `$from.parentOffset` 之前的连续文本（遇到前导原子节点停止），允许任意换行行首触发 `@` / `＠`。
- **拒绝备选**：
  - *继续修补 `<textarea>` + `prefixCap`*：结构性脆弱且无法支持未来富文本。
  - *`HardBreak` 单段落模型*：与未来块级富文本（标题、列表、引用块、代码块）冲突，且会产生段落与硬换行双轨歧义。
  - *Lexical / 裸 ProseMirror*：Lexical 在未来复杂 Markdown 块级生态上偏 DIY；裸 ProseMirror 的 React 胶水样板维护成本高于 Tiptap v3。

### 2. **三种内联实体统一建模为同步原生 DOM `inline + atom` 节点，禁用 React Portal NodeView**
- **理由**：`MentionNode`、`TaskLinkNode`、`InlineEmojiNode` 均定义为 `group: 'inline'`, `inline: true`, `atom: true`, `selectable: true`：
  - `MentionNode`：同步 DOM `<span class="chat-composer-mention-node" data-crewden-mention="..." contenteditable="false">@显示名</span>`，直接复用既有蓝色高亮样式。
  - `TaskLinkNode`：同步 DOM `<span class="chat-composer-task-link" data-crewden-task-link="..." contenteditable="false">`（内含轻量静态 SVG 任务图标 + 弱化前缀 + 高对比度标题，零 `\u2003\u2060` 占位符），点击通过 ProseMirror `handleClickOn` / `handleDOMEvents.click` 直接读取节点 `url` 并触发路由跳转（零 `getClientRects()` 命中计算）。
  - `InlineEmojiNode`：同步 DOM `<span class="chat-composer-emoji-node" data-crewden-emoji-id="..." data-crewden-emoji-token="..." contenteditable="false"><img class="chat-inline-emoji-img" src="data:image/svg+xml;utf8,..." alt="[微笑]" draggable="false" /></span>`，复用从 `src/IM/frontend/src/features/chat/emoji/emoji-art.tsx` 导出的 `inlineEmojiDataUri(id)`（底层源自 `src/IM/shared/default-emoji-svgs.json` 缓存，零全角空格占位符）。
  - 所有原子节点由 ProseMirror 原生处理一次退格/前向删除与左右方向键越过，彻底删除 `tryAtomicMentionBackspace`、`tryAtomicTaskLinkDeletion`、`tryAtomicEmojiBackspace` 与 `beforeinput` 劫持；CSS 确保 `InlineEmojiNode`（`1.15em` 对齐基线）与 `TaskLinkNode` 嵌入单行时不造成行高跳动。
- **拒绝备选**：`ReactNodeViewRenderer`（Portal 异步渲染在 WKWebView 易引起光标定位滞后与选区抖动）。

### 3. **明确 WebKit / WKWebView 中文 IME、键位优先级（vs `window` Picker）、粘贴清洗与文件拖放协作契约**
- **理由**：
  1. **防自回写（Doc Digest Echo Guard）**：`lastEmittedDocDigestRef` **仅由文档序列化四元组 `(draft, draftMentions, draftTaskLinks, draftEmojis)` 计算**，并在 `draftScopeKey` 变化时重置；`uploads`、`pending`、`replyTo`、`artifactQuote`、`slashDismissed` 等非文档字段更新绝不触发 `setContent`，避免任何外围状态刷新打断 IME 组合或选区。
  2. **组合期禁扰（`view.composing` 守卫）**：当 `view.composing || event.isComposing || event.keyCode === 229` 时，`handleKeyDown` 直接返回 `false` 放行浏览器/IME 原生处理，不执行自动替换、候选选中或提交。
  3. **纯文本隔离尾随空格**：从 `MentionPicker` 或外部快速 `@` 插入 `MentionNode` 时，若节点后尚无空格，则在同事务追加独立普通文本 `" "` 并将光标落于空格之后，确保后续中文拼音组合始终在纯 `TextNode` 内进行，不紧贴 `contenteditable="false"` 边界。
  4. **键位优先级契约（ProseMirror 目标阶段 `handleKeyDown` vs `window` 冒泡阶段 Picker）**：
     - 核实 `MentionPicker`（`mention-picker.tsx:82`）仅在 `Escape` 检查 `!e.defaultPrevented`，而 `MentionPicker` 与 `SlashPicker` 在 `ArrowUp`/`ArrowDown`/`Enter`/`Tab` 均不依赖 `!e.defaultPrevented`。
     - 因此 `editorProps.handleKeyDown(view, event)` 按固定顺序裁决：
       1. **IME 守卫**：`view.composing || event.isComposing || event.keyCode === 229` → `return false`；
       2. **`Escape` 守卫（候选浮层打开时）**：当 `mentionVisible || slashMatch !== null` 且按下 `Escape` → `return false`（**不**调用 `preventDefault()` 也不 `stopPropagation()`），让事件冒泡至 `MentionPicker`/`SlashPicker` 关闭浮层，同时 `message-pane.tsx` 通过 `contains(event.target)` 放行而不误关话题栏/聚焦模式；
       3. **可选项导航与确认（`hasSelectableMention || hasSelectableSlash`）**：
          - `ArrowUp` / `ArrowDown`（无修饰键）→ `return true`（阻止 ProseMirror 默认光标移动，不 `stopPropagation()`，让 `window` Picker 推进高亮）；
          - 桌面纯 `Enter`（`!isMobile && !shiftKey && !metaKey && !ctrlKey && !altKey`）或纯 `Tab`（`!shiftKey && !metaKey && !ctrlKey && !altKey`）→ `return true`（阻止 ProseMirror 默认 `splitBlock` / 焦点移出，让 `window` Picker 确认选中）；
          - `Shift+Tab` 不被拦截，不误选候选；
       4. **`Enter` 提交与换行（沿用原 `handleNativeComposerEnter` 全部边界）**：
          - 若 `event.repeat` → `event.preventDefault(); return true;`（长按防重发）；
          - 若 `isMobile` 或 `event.shiftKey` → 执行 `editor.commands.splitBlock()` 并 `return true`（换行）；
          - 桌面纯 `Enter`（含候选为空态 `mentionVisible && !hasSelectableMention` 或 `slashMatch && !hasSelectableSlash`）→ `event.preventDefault(); onSubmit(false); return true;`（直接提交不卡死）。
  5. **粘贴清洗与表情水合（`editorProps.handlePaste`）**：
     - 第一优先：若 `clipboardData.files.length > 0` 或存在 `item.kind === "file"`，交由 `pasteComposerFiles(event, onAddFiles)` 并 `return true`；
     - 第二优先：若 `text/html` 包含 Crewden 内部标记（`data-crewden-mention` / `data-crewden-task-link` / `data-crewden-emoji-id`），仅按白名单解析 `<p>`、`<br>`、纯文本与三类 Crewden 原子节点（丢弃其他所有样式与标签），实现输入框内部复制粘贴无损保留绑定；
     - 默认兜底（纯文本与一切外部富 HTML，如网页/聊天消息/外部文档复制）：读取 `text/plain`（彻底剥离外部 HTML 脏格式），将 `\r\n?` 统一规范化为 `\n`，对文本调用既有 `parseInlineEmojiSegments`（自动跳过行内代码 `` `...` `` 与围栏代码块 ```` ```...``` ````）水合内置表情代号为 `InlineEmojiNode`，构造干净的 `paragraph` / `text` / `InlineEmojiNode` 片段并在单事务插入，返回 `true`。
     - 剪贴板复制通过 `clipboardTextSerializer` 将 `MentionNode` 输出为 `@显示名`、`TaskLinkNode` 输出为规范标题（不混入「任务 · 」装饰）、`InlineEmojiNode` 输出为标准表情代号（`[微笑]`），同时保留 `data-crewden-*` HTML 属性。
  6. **文件拖放协作（`editorProps.handleDrop` vs `AttachmentDropzone`）**：
     - 核实 `AttachmentDropzone` 在外层容器监听 React 冒泡 `onDrop`。
     - `editorProps.handleDrop(view, event, _slice, moved)` 在 `!moved` 且 `event.dataTransfer` 携带文件（`files.length > 0` 或 `types` 含 `"Files"`）时调用 `event.preventDefault()` 并 `return true`（**绝不** `stopPropagation()`），阻止 ProseMirror 将文件 URL/文件名插入编辑区，同时让原生 `drop` 事件继续冒泡给 `AttachmentDropzone` 唯一上传一次。

### 4. **保留 `ComposerSnapshot` 为外部持久化与跨模块交换契约，通过纯函数实现 `Doc ↔ Snapshot` 无损双向转换**
- **理由**：`composer-draft-store.ts`（含多标签同步、侧栏 `[草稿]` 预览与 Desktop 热更新持久化）、`optimistic-send-store.ts`（发送失败重编辑）、`conversation-tasks-panel.tsx`、`task-graphs-page.tsx`、`use-main-composer.ts`、`thread-column.tsx` 均消费 `ComposerSnapshot` 且旧版草稿已落盘在用户本机。保留 `ComposerSnapshot` 结构并新增纯函数模块 `composer-doc.ts`（`serializeDocToSnapshot`、`hydrateSnapshotToDoc`），既让编辑器内部完全脱离偏移 diff，又实现零草稿格式迁移与最小外部改动面；同时顺手将 `use-main-composer.ts` 的 `composerBlocksCooperationStart` 对齐 `hasDraftTextOrEmoji`（避免仅含内联表情占位符草稿漏判）。
- **细节约束**：仅在导出给 `ComposerSnapshot` 时生成与既有 `reconstructWireContent` / `serializeDraftEmojisToText` 100% 一致的确定性 `draft` 与 spans，**编辑器 DOM 本身永不出现任何不可见占位符**。收到外部变更（切会话、`draftSeed`、`insertMention`、`appendTaskLinkToDraft`、失败重编辑、清空、跨标签同步）时，`hydrateSnapshotToDoc` 无损还原旧版与新版草稿为 ProseMirror 节点。

### 5. **以统一 `ChatComposerHandle` 闭合全部外部 Ref / DOM 归属与任务栏回聊聚焦点**
- **理由**：彻底消除所有外部调用方对 `<textarea>`、`===` / `!==` 节点比对、`.value.length`、`setSelectionRange` 与 `.chat-pane-composer textarea` DOM 查询的依赖：
  ```ts
  export interface ChatComposerHandle {
    focus(options?: FocusOptions): void;
    focusEnd(options?: FocusOptions): void;
    contains(node: EventTarget | Node | null): boolean;
    readonly domElement: HTMLElement | null;
  }
  ```
- **全量外部接线闭合清单**：
  1. `message-pane.tsx:354`：`event.target === composerRef.current` / `threadInputRef.current` 改为 `composerRef.current?.contains(event.target)` / `threadInputRef.current?.contains(event.target)`，确保主聊天或话题候选面板打开时按 `Escape` 绝不穿透关闭话题栏或退出聚焦模式；
  2. `MentionPicker`（`mention-picker.tsx:76-86`）与 `SlashPicker`（`slash-picker.tsx:113-118`）：`ownerInputRef` 类型升级为 `RefObject<ChatComposerHandle | HTMLElement | null>`，引入共享辅助 `ownerContainsNode(owner, node)`，同时替换 `ownedBySelf` 与 `ownedByOtherInput` 中的全部 `===` / `!==` 检查，确保 `.ProseMirror` 内部 `<p>` / `<span>` 子节点按键始终正确归属对应输入框；
  3. `use-main-composer.ts`（`insertMention`、`draftSeed`、失败重编辑）与 `thread-column.tsx`（焦点恢复、失败重编辑）：将 `focus({ preventScroll: true })`、`input.value.length` 与 `setSelectionRange(end, end)` 统一替换为 `ref.current?.focus({ preventScroll: true })` 与 `ref.current?.focusEnd({ preventScroll: true })`；
  4. `conversation-tasks-panel.tsx:207`：移除 `document.querySelector(".chat-pane-composer textarea")`，改为在 `ChatComposer` 挂载时按 `draftScopeKey` 向轻量内存注册表 `composer-focus-registry.ts` 登记 `ChatComposerHandle`（卸载自动反注册），同会话点击「去聊天讨论 / 回聊天讨论」时直接调用 `focusComposerScopeEnd(draftKey)`，既不跨越组件树层层透传 prop，也不依赖具体 DOM 标签名。

### 6. **iOS 原生端精准修复 `prefixCap` 过截断（同时覆盖插入与删除分支），保留既有 `UITextView` 与 `NSAttributedString` 架构**
- **理由**：iOS 原生端已在 `ConversationView.swift` 通过 `textView.markedTextRange != nil` 跳过组合中间态，但 `ComposerTaskLink.swift` 与 `DefaultEmojiCatalog.swift` 的 `reconcile` 在组合上屏或非折叠选区时传入 `selectedRange.location`（起点）且无条件应用 `prefixCap = min(cursor, nextLen) - max(0, delta)`。
- **数学严密修复方案**：
  1. `ConversationView.swift:2274,2280` 传入选区终点 `NSMaxRange(textView.selectedRange)`（替代 `location`）；
  2. 在 `ComposerTaskLink.reconcile` 与 `ComposerInlineEmoji.reconcile` 中，先计算自然公共前缀 `rawCommonPrefix`（扫描至 `minLen`），若提供了 `nextCursor`，计算 `candidateCap = min(minLen, max(0, min(cursor, nextLen) - max(0, delta)))`；**仅当 `candidateCap < rawCommonPrefix` 且满足对应方向的尾部一致性校验时才采用 `candidateCap`**，否则保留 `rawCommonPrefix`：
     - **插入/增长（`delta >= 0`）**：校验 `prev[candidateCap .. prevLen] == next[candidateCap + delta .. nextLen]`（完整保留 `reconcileLeadingMatchingCharAndRemoveTrailingAppended` Repro A：在以 `"让"` 开头的链接前插入 `"让我看一下 "`，尾段全等 → 链接平滑后移）；
     - **删除/缩短（`delta < 0`）**：校验 `candidateCap - delta <= prevLen` 且 `prev[candidateCap - delta .. prevLen] == next[candidateCap .. nextLen]`（完整保留 `reconcileLeadingMatchingCharAndRemoveTrailingAppended` Repro B：删除 `"让" + title` 开头重复的 `"让"`，`delta = -1, cursor = 0`，`prev[1..1+L] == next[0..L]` 成立 → 链接平滑前移至 `0..L`）；
     - **滞后/组合起点光标且尾部已变更**（如后方拼音分词增长 `delta = +2` 或选字缩短 `delta = -2` 但 `cursor` 停在组合起点）：尾部一致性校验为假，自动保留 `rawCommonPrefix`，数学上绝不误吞前导任务标签或内联表情。

## 接口与数据流

### 新增/调整模块清单

| 模块路径 | 职责 |
|---|---|
| `src/IM/frontend/src/features/chat/components/composer-extensions.ts` | 定义 Tiptap 节点扩展 `MentionNode`、`TaskLinkNode`、`InlineEmojiNode` 与键盘/粘贴/拖放处理；导出 `createChatComposerExtensions()`（预留未来富文本 Mark/Block 挂载位） |
| `src/IM/frontend/src/features/chat/components/composer-doc.ts` | 纯函数双向转换与命令：`hydrateSnapshotToDoc(snapshot)`、`serializeDocToSnapshot(doc)`、`computeComposerDocDigest(snapshot)`、`extractMentionTrigger(state)`、`extractSlashTrigger(state)`、`insertMentionCommand`、`insertSlashCommand`、`insertInlineEmojiCommand`、`hydratePastedTextToContent` |
| `src/IM/frontend/src/features/chat/components/composer-focus-registry.ts` | 轻量按 `draftScopeKey` 登记/反登记 `ChatComposerHandle` 的注册表，供 `conversation-tasks-panel.tsx` 同会话回聊调用 `focusComposerScopeEnd(scopeKey)`，替换硬编码 `.chat-pane-composer textarea` |
| `src/IM/frontend/src/features/chat/components/chat-composer.tsx` | 使用 `useEditor` + `<EditorContent>` 替代 `<textarea>` + Mirror 叠层；通过 `useImperativeHandle` / ref 暴露 `ChatComposerHandle`；映射无障碍属性（`role="textbox"`、`aria-multiline="true"`、`aria-label`、`title`、`enterkeyhint`、`aria-disabled`）与 `editor.setEditable(!disabled)`；保留所有业务 Props、附件区、回复/引用条与 3 个既有 Picker |
| `src/IM/frontend/src/features/chat/emoji/emoji-art.tsx` | 导出 `inlineEmojiDataUri(id)` 供 `InlineEmojiNode` 与 `InlineEmojiIcon` 共享 `default-emoji-svgs.json` 的 SVG Data URI 缓存 |
| `src/IM/frontend/src/features/chat/components/mention-picker.tsx`、`slash-picker.tsx`、`message-pane.tsx`、`use-main-composer.ts`、`thread-column.tsx`、`use-message-actions.tsx`、`features/tasks/conversation-tasks-panel.tsx` | 统一迁移至 `ChatComposerHandle`（`focus`、`focusEnd`、`contains`）与 `focusComposerScopeEnd`，消除所有 `HTMLTextAreaElement` / `===` / `setSelectionRange` / `.value.length` 耦合 |
| `src/IM/frontend/src/features/chat/components/composer-mentions.ts`、`composer-task-links.ts`、`emoji/composer-emoji.ts` | 删除仅服务 `<textarea>` 的 `reconcileDraft*`、`tryAtomic*`、`shift*` 与 Mirror 辅助，保留外部复用的过滤、wire 格式化、`appendTaskLinkToDraft`、`trimDraftWithEntities` 等纯工具 |
| `src/IM/ios/NanoIM/Features/Chat/ComposerTaskLink.swift`、`DefaultEmojiCatalog.swift`、`ConversationView.swift` | 传入 `NSMaxRange(textView.selectedRange)` 并在 `reconcile` 中实现双向（`delta >= 0` / `delta < 0`）尾部一致性守卫 |

### 核心主流程时序（`@禅` + macOS 拼音 IME + 发送）

```mermaid
sequenceDiagram
  participant User as 用户 (macOS WKWebView)
  participant Picker as MentionPicker
  participant PM as Tiptap / ProseMirror
  participant Bridge as composer-doc Bridge
  participant Store as composer-draft-store
  participant IM as IM Server / Node

  User->>PM: 输入 "@"
  PM->>Bridge: extractMentionTrigger(state) (composing=false)
  Bridge-->>Picker: query=""，打开候选面板
  User->>Picker: 选择「禅」
  Picker->>PM: insertMentionCommand(tr: 替换 "@" 为 [MentionNode(禅), Text(" ")])
  PM->>Bridge: onUpdate → serializeDocToSnapshot(doc) (记录 docDigest)
  Bridge->>Store: onDraftPatch({ draft: "@禅 ", draftMentions: [{0..2}] })
  Store-->>PM: props 回传同 docDigest → 跳过 setContent

  User->>PM: 拼音输入 "a" → "a'g" → "a'g'j" → "定位下" (IME composing)
  Note over PM: 组合仅在独立 TextNode(" ") 后发生<br/>MentionNode(禅) 为独立 atom 节点，绝不修改
  PM->>Bridge: onUpdate → serializeDocToSnapshot(doc)
  Bridge->>Store: draftMentions 始终精确保留 [{start:0, end:2, target_id}]

  User->>PM: 按 Enter（composing=false）
  PM->>Store: onSubmit() → trimDraftWithEntities → reconstructWireContent
  Store->>IM: 发送 '<mention type="user" target_id="..."/> 定位下'
  IM-->>User: 蓝色提及芯片渲染 + 目标助手即时唤醒 (attention=1)
```

### CSS、无障碍与自动增高布局约束

- `.chat-composer-editor`（承载 `.ProseMirror`）直接承担单层可见排版与编辑：
  - `editorProps.attributes` 映射 `role="textbox"`、`aria-multiline="true"`、`aria-label`、`title`、`enterkeyhint={isMobile ? "enter" : undefined}`、`aria-disabled={disabled ? "true" : undefined}`，并随 `disabled` 同步 `editor.setEditable(!disabled)`。
  - 样式设置 `min-height: calc(1.5em + 1rem + 4px)`、`max-height: calc(1.5em * 5 + 1rem)`（移动端 `max-height: calc(1.5em * 4 + 1.125rem)`）、`overflow-y: auto`；`.chat-composer-editor p { margin: 0; }`；彻底删除 `useComposerHeight` 的 `<textarea>` scrollHeight 测量与 `.chat-composer-highlight-mirror` / `.chat-composer-highlight-input`（含 `global.css:7980` 处镜像层选择器，同时保留 `[contenteditable="true"]` 移动端 `16px` 防自动缩放规则）。
  - 占位文本通过 `@tiptap/extensions/placeholder`（`.is-editor-empty:first-child::before`）在空文档时显示；`InlineEmojiNode` 与 `TaskLinkNode` 设 `vertical-align: -0.18em` / `line-height` 约束以防单行高度跳动。

## 五端对齐矩阵

| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 改动直接落在 `src/IM/frontend/src/`，全量替换 Web 主聊天与话题输入栏为 Tiptap / ProseMirror，通过 Vitest 单测/集成测与 Playwright 端到端旅程验收（M1） |
| `Desktop (macOS)` | `shared` | macOS Desktop 主窗 WKWebView 直接复用同一 `src/IM/frontend` 构建产物，不改 Rust 宿主；在真实 macOS WKWebView 实测中文拼音 IME（`@禅` 后输入带撇号组合词）、文件粘贴、拖放、剪贴板与快捷键并落桌面原生验收表（M1） |
| `Desktop (Windows)` | `shared` | Windows Desktop 主窗 WebView2 复用同一 `src/IM/frontend` 构建产物，不改 Rust 宿主；在自动化测试覆盖 `CRLF` 粘贴与 Windows 快捷键（`Ctrl+Z`/`Ctrl+Y`/`Enter`/`Shift+Enter`），桌面原生验收表按本机环境如实记录实测或 Windows 交互会话缺口（M1） |
| `iOS` | `native-sync` | 保留原生 SwiftUI / `UITextView` 编辑器，同步加固 `ComposerTaskLink.swift`、`DefaultEmojiCatalog.swift`、`ConversationView.swift` 的选区终点与双向 `prefixCap` 守卫，并通过 Swift 单元测试回归验证（M2） |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 本次重构仅涉及客户端输入层与本地草稿同步，不改动消息 wire 协议、`apps/node` 逻辑或 Gateway/PA 路由 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 组 1：代码契约、前端交互与真实平台验收 | 1. Tiptap `paragraph+` Schema、纯 DOM 原子节点、`ChatComposerHandle` 外部闭合、键位优先级、粘贴清洗/拖放协作、`Snapshot↔Doc` 转换与 iOS 双向 `reconcile` 守卫是否正确无遗漏？<br>2. 旧 `<textarea>` + Mirror + 3 套 `reconcileDraft*` 是否彻底清退且旧草稿兼容？<br>3. delta-spec 归并是否与实现一致？<br>4. 真实 Web 与 macOS Desktop WKWebView 下中文拼音 IME（`@禅` 后连续组合输入不掉蓝）、任务标签点击与整删、内联表情复制粘贴、`/` 面板、草稿恢复与桌面原生操作（**桌面操作范围：`文件粘贴`、`剪贴板`、`快捷键`、`拖放`**）是否真实通过？ | `change-code-review` + `frontend-experience-review` + `product-journey-review`（最终冻结提交，单编组共享 worktree、前端构建与隔离运行现场） | 1. 复核最终 diff、Vitest 全量聊天输入测试、Playwright Chromium 回归、Swift 单元测试（`ComposerTaskLinkTests`、`DefaultEmojiTests`）、前端 `npm run build`、`scripts/docs_check.py`、`scripts/check_platform_parity.py --base-ref origin/develop`、`scripts/check_desktop_acceptance.py --base-ref origin/develop`；<br>2. 在同一隔离运行栈（`./scripts/e2e-up.sh --profile daily --wt <abs-path>`）下对真实 Web 与 macOS Desktop WKWebView 执行交互核验与截图/录屏证据核对，并在 `review.md` 逐项填写桌面原生验收表（含 `文件粘贴`、`剪贴板`、`快捷键`、`拖放` 的 macOS WKWebView 实测与 Windows WebView2 缺口/实测记录）。 |

**关键旅程录屏**: 需要录制（用户可见交互缺陷修复）。在最终受审版本下保存至 `~/.cache/nano-evidence/journeys/refactor-1246-tiptap-chat-composer/`：
- macOS Desktop WKWebView 原生窗口录屏（1280×800 桌面视口，真实系统中文拼音输入法）：群聊选择 `@禅` → 拼音组合输入（含分词撇号 `a'g'j` / `ding'wei`，`@禅` 全程保持蓝字不褪色）→ 发送并确认消息流呈真实提及样式与助手响应；
- 同场或补充 Web/Desktop 录屏覆盖：行内任务标签点击跳回任务保草稿与一次退格整删、内联表情插入与复制粘贴、`/slash` 保留前导 `@`、切换会话/刷新恢复草稿及 390×844 窄屏移动端换行发送。录屏由实施者自查后随最终回复交棒，不写入 PR。

## 契约层增量 (delta-spec)

- `im`：[docs/specs/im/web-chat-ux.md](../../specs/im/web-chat-ux.md) ← [specs/im/web-chat-ux.md](specs/im/web-chat-ux.md)（`MODIFIED` 两条既有 Requirement：在「群聊输入框按光标位置触发、精准追踪并如实高亮 @提及」补充中文 IME 组合输入保持绑定不褪色的可观察保证；在「Web 能把话题与主时间线引用分开」去除过时的「`@mention` 高亮镜像层」实现措辞，改为共享内联实体编辑与高亮能力；其余既有 Scenario 完整保留）。
- `ios-client`：`no spec delta`（iOS 仅加固既有任务标签与内联表情编辑不变性，未改变既有对外契约条款）。

## 风险与回退

- **风险 1：WKWebView / Safari 紧贴 `contenteditable="false"` 输入拼音出现选区异常**
  - 缓解：插入 `MentionNode` / `TaskLinkNode` 后默认保证后方存在普通文本空格，且 3 个原子节点采用同步原生 DOM 渲染（无 React Portal 异步重排）；交付前在真实 macOS WKWebView 实测拼音输入。
- **风险 2：既有前端测试大量通过 `fireEvent.change(textarea)` 驱动输入框**
  - 缓解：在 M1 中提供清晰的测试交互辅助函数，将依赖 `<textarea>` 实现细节的测试迁移到真实 `contenteditable` / Tiptap 交互，同时保留并增强所有业务断言（含新增 IME 组合输入与外部 HTML 粘贴清洗回归测试）。
- **风险 3：老版本 `localStorage` / Desktop 持久化草稿结构兼容**
  - 缓解：`ComposerSnapshot` 结构保持兼容，`hydrateSnapshotToDoc` 覆盖旧格式（含无 `start`/`end` 遗留 mention、含占位符 task link 与 emoji）并配有专项回放单测。
- **回滚方案**：变更完全隔离在前端输入栏与 iOS 本地草稿 reconcile 函数，不改服务端协议或数据库结构；若上线后遇到特定平台输入法阻断问题，可直接回退本 PR 恢复旧输入栏，无数据兼容性副作用。

## 一次性部署迁移

无。

## Runbook for Reviewer

本 unit 仅修改 Web/Desktop 前端源码（`src/IM/frontend/`）与 iOS Swift 源码（`src/IM/ios/`），**无新增或改动的后端常驻服务**。验证真实 Web / macOS Desktop 交互时按标准隔离栈启停本地 IM + Gateway（`daily` 阵容含 `@禅` 预置群聊）与前端静态构建：

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离本地 IM + Gateway（`daily` 阵容，含 `@禅`） | `./scripts/e2e-down.sh` | `npm --prefix src/IM/frontend run build && ./scripts/e2e-up.sh --profile daily --wt "$PWD"` | `set -a && source .e2e-ports.env && set +a && curl -fsS "http://127.0.0.1:${IM_PORT}/health"` |

**macOS Desktop WKWebView 隔离实测与文件收件回归**：
1. 打包或构建当前分支匹配的本地桌面程序（例如 `npm --prefix src/IM/frontend run build && pnpm --filter "@nano/im-server..." -r --if-present build` 后构建本地 macOS Desktop 二进制或使用 `scripts/package-macos-desktop.py` 产出候选 `Crewden.app/Contents/MacOS/crewden-desktop`），指向上述隔离 `http://127.0.0.1:${IM_PORT}` 启动并实测系统中文拼音 IME（`@禅` + `a'g'j`/`定位下`）、剪贴板复制粘贴与快捷键；
2. 针对 `文件粘贴` 与 `拖放` 收件回归，运行交互式双人文件验收并核验原件哈希：
   ```sh
   node apps/desktop/tests/file-journey.mjs "$DESKTOP_BIN" "$PDF_SAMPLE" "$DOCX_SAMPLE"
   python3 scripts/verify_desktop_file.py "$SOURCE" "$RECEIVED"
   ```

**Review 驱动方式**：
1. 自动化层：在 worktree 内运行 `npm --prefix src/IM/frontend test && npm --prefix src/IM/frontend run build`、相关 Playwright 回归，在 `src/IM/ios` 运行 `ComposerTaskLinkTests` 与 `DefaultEmojiTests`，在仓根运行 `python3 scripts/docs_check.py`、`python3 scripts/check_platform_parity.py --base-ref origin/develop`、`python3 scripts/check_desktop_acceptance.py --base-ref origin/develop`。
2. 真实交互层：在隔离 `--profile daily` 栈及 macOS Desktop WKWebView 验证 `@禅` + 中文拼音组合输入、`TaskLink`、`InlineEmoji`、`/` 命令、草稿持久化与桌面原生操作范围（`文件粘贴`、`剪贴板`、`快捷键`、`拖放`）；复用实施者提供的未失效构建产物、录屏与截图证据并独立核实。

**验收前置**：无外部账号、收费凭据或第三方服务依赖；macOS 宿主具备系统中文拼音输入法、本地 Rust/Desktop 构建链与隔离 `--profile daily` 栈即可完成实测；Windows WebView2 若无可用交互 Windows 宿主，按桌面原生验收表如实登记为 `缺口` 并以自动化 Chromium / `CRLF` / Windows 快捷键测试补充覆盖。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | Web / Desktop 聊天输入栏全量迁移至 Tiptap (ProseMirror) | 无 | `web-composer` | `src/IM/frontend/package.json`、`src/IM/frontend/package-lock.json`、`src/IM/frontend/src/features/chat/`、`src/IM/frontend/src/features/tasks/`、`src/IM/frontend/src/styles/global.css` 及对应前端单测/集成测/E2E 测试 | **[reviewer]** 1. 真实 Web 与 macOS Desktop WKWebView 群聊中选择 `@禅` 后用中文拼音输入法连续输入多音节分词词句，`@禅` 全程保持蓝色高亮不褪色，发出后消息流呈真实提及样式且触发目标助手；<br>2. 既有 `@提及`（任意光标位置、前导补 `@`、整块退格、多提及重排、手打/邮箱不高亮）、行内任务标签（展示、点击跳任务保草稿、一次退格整体删除、IME 共存、发送与复制不混装饰）、内联表情（图标对齐、整删、复制粘贴与代号还原，含跳过代码段）、`/` 与 `@Agent /` 面板（键盘/IME/`Esc` 不误关话题栏边界）、多行自动增高与滚动、草稿隔离/刷新/热更新恢复、0ms 发送与失败重编辑、跨行 `CRLF`/外部富 HTML 清洗粘贴与文件粘贴拖放均与变更前一致；<br>3. 桌面原生验收表（`文件粘贴`、`剪贴板`、`快捷键`、`拖放`）逐项落盘（macOS WKWebView 实测，Windows WebView2 实测或如实记缺口），并交付关键旅程录屏。<br>**[worker]** 1. 安装 Tiptap v3 极简 MIT 依赖（仅更新 `src/IM/frontend/package-lock.json`）并移除透明 `<textarea>` + Mirror 叠层、3 套 `reconcileDraft*` / `prefixCap` 与硬编码 `.chat-pane-composer textarea`；<br>2. 实现 `paragraph+` 模型、`MentionNode`/`TaskLinkNode`/`InlineEmojiNode` 同步 DOM 扩展（复用 `inlineEmojiDataUri`）、`ChatComposerHandle`、`composer-focus-registry.ts`、`composer-doc.ts` 双向无损转换与旧草稿回放兼容；<br>3. 补齐 IME 组合态防丢绑定、键位优先级、外部 HTML 清洗、文件拖放去重、`CRLF` 粘贴与草稿往返单测/集成测；`npm --prefix src/IM/frontend test && npm --prefix src/IM/frontend run build` 与相关 Playwright 用例全绿；<br>4. 真实 macOS WKWebView 验收记录与关键旅程录屏（保存至 `~/.cache/nano-evidence/journeys/refactor-1246-tiptap-chat-composer/`）就绪。 |
| `M2` | iOS 原生输入栏同源 `prefixCap` 偏移守卫加固 | 无 | `ios-reconcile` | `src/IM/ios/NanoIM/Features/Chat/ComposerTaskLink.swift`、`DefaultEmojiCatalog.swift`、`ConversationView.swift` 及 `src/IM/ios/Tests/ComposerTaskLinkTests.swift`、`src/IM/ios/Tests/DefaultEmojiTests.swift` | **[reviewer]** 核实 iOS 原生输入框在任务标签与内联表情后发生组合输入上屏或非折叠/偏小选区更新时不再误丢前导实体，同时保留前导重复字符插入（Repro A）与删除（Repro B）的既有行为。<br>**[worker]** 1. `ConversationView.swift` 传入 `NSMaxRange(textView.selectedRange)`，并在 `ComposerTaskLink.reconcile` 与 `ComposerInlineEmoji.reconcile` 加入覆盖插入（`delta >= 0`）与删除（`delta < 0`）双向的尾部一致性守卫；<br>2. 在 `ComposerTaskLinkTests.swift` 与 `DefaultEmojiTests.swift` 新增覆盖滞后/起点光标 + 多字符增删的 Swift 单元测试，既有 `reconcileLeadingMatchingCharAndRemoveTrailingAppended`（含 Repro A / B）等用例全绿；<br>3. 运行 Swift 测试/编译检查通过并留存命令与结果证据。 |
