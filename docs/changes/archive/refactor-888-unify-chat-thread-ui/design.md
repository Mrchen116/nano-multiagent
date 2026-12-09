# refactor-888: 统一 Web 主会话与话题（Thread）消息渲染、乐观发送与输入器复用架构 — 技术方案

> 对齐: [motivation.md](motivation.md) v1

## Changelog

## 现状分析

### 涉及范围
- **Web / Desktop 共享前端（`src/IM/frontend/src/features/chat/`）**：
  - `components/message-pane.tsx`（3103 行）：主聊天时间线、`MessageBubble`、右键/长按操作菜单（`ContextMenu` + `MessageActionList`）、复制通知条（`copyNotice`）、主输入器与乐观发送行。
  - `components/thread-column.tsx`（578 行）：右侧话题栏（分页加载、关注开关、定位高亮），当前独立维护了消息壳（`bubble`）、乐观发送行（`optimisticBubble` + `applyReedit` / `handleReedit`）与完整输入器 `<form className="chat-pane-composer">`，且附件仅走 `uploads`、未同步 `pending` 与 `onlyText` 降级。
  - `components/optimistic-send-bubble.tsx`（234 行）：提供 `OptimisticStatusSlot`、`OptimisticFailedContextMenu`、`ReeditConflictDialog`、`optimisticItemToMessage`，但失败长按、右键菜单锚点、重编冲突检测与气泡壳仍在 `message-pane.tsx` 与 `thread-column.tsx` 各自复制约 90–100 行。
  - `components/slash-picker.tsx`（186 行）与 `components/mention-picker.tsx`（96 行）：当前通过 `window.addEventListener("keydown", ...)` 全局监听按键，未校验事件目标归属的输入框（且 `MentionPicker` 缺少 `isComposing`、`Escape` 与外部点击关闭）；桌面端主输入框与话题输入框同时挂载时会产生跨框按键劫持。
  - 拟新增的共享组件：
    - `components/chat-composer.tsx`（统一受控输入器）
    - `components/message-actions.tsx`（抽离共享 `MessageActionList`、右键/长按/键盘菜单触发 hook 与悬停工具条）
    - `components/message-status-meta.tsx`（统一运行态/失败态/排队/等待提示、`timelineTimeDividers` 与 `buildReplacedInteractiveIds`）
  - 对应样式与单测：`src/IM/frontend/src/styles/global.css`、`message-pane*.test.tsx`、`thread-column.test.tsx`、`chat-workspace.integration.test.tsx` 及新增精简回归测试（单文件 <= 400 行）。
- **原生 iOS（`src/IM/ios/NanoIM/Features/Chat/`）**：
  - `ChatText.swift`、`ChatListView.swift`、`ThreadView.swift`、`ConversationView.swift`（`TopicEntryButton` 当前未持有会话 `participants`，需从 `ConversationView.swift:720` 传入 `conversation?.participants ?? []`）及 `src/IM/ios/Tests/ChatTextTests.swift`。

### 既有约束
- **架构红线**：前端仅依赖 `@nano/product-contracts`；不新增后端 HTTP / WebSocket 协议或数据库改动；不破坏既有单测、CSS 类名、`data-testid` 与 ARIA 契约（如 `Cancel reply`、`Send`、`composer-reply`、`optimistic-failed-*`、`chat-time-divider`）。
- **单测规模约束**：`docs/development/testing.md §7` 要求本分支新增测试文件不超过 400 行。
- **既有交互契约**：
  - 桌面端 `MessagePane` 与 `ThreadColumn` 同屏挂载两个输入框；输入法组字（`isComposing`）与双输入框按键隔离必须严格按焦点归属生效。
  - `MessagePane` 顶层监听 `Escape` 关闭右侧 `ThreadColumn`（`message-pane.tsx:1309-1314`），仅在事件来自当前有 picker 打开的那个输入框时阻止关闭话题，不得因另一侧未聚焦输入框的残留 picker 造成死锁。
  - `docs/specs/im/web-chat-ux.md:528` 规定明确选择「仅发送文字」时，未发送/失败附件卡片继续保留在草稿区不丢失。
  - 桌面端双栏同时渲染话题根消息 `data.root` 时，话题侧相关 `data-testid` 必须带 `"thread-"` 前缀，避免与主时间线碰撞。
  - 桌面端右侧单栏与 `ConversationTasksPanel` 的互斥规则（`feat-887`）保持不变。

### 可复用能力
- **直接复用**：
  - `MessageContents`、`SystemNoticeBody`、`ContextMenu`、`AttachmentDropzone`、`ComposerAttachmentCard`、`AttachmentChip`、`ComposerAttachmentButton`、`useComposerHeight`、`handleNativeComposerEnter`。
  - `timelineDividerMessageIds`（`@nano/product-contracts/client-parity`）、`formatHM`（`message-time.ts`）与 `buildMirrorNodes`（既有仅高亮 `@mention` 的镜像实现，保持原语义不变）。
  - `editComposerDraft(store, key, patch, membershipId)`（`composer-draft-store.ts:230` 已支持第 4 参数 `membershipId`）、`useComposerDraft`、`optimistic-send-store.ts`。
- **扩展改造**：
  - `slash-picker.tsx` & `mention-picker.tsx`：新增可选 `ownerInputRef?: RefObject<HTMLElement | null>` 归属校验；`MentionPicker` 补齐 `isComposing` 守卫、`Escape` 与外部点击关闭。
  - `optimistic-send-bubble.tsx`：向上收口 `OptimisticMessageRow` 与 `useOptimisticReedit`（并补齐长按 `onTouchCancel`、10px 移动容差与卸载 `clearTimeout`）。
  - `ActiveMessageAction`（`message-pane.tsx`）：扩展携带 `message`、`source: "timeline" | "thread"` 与 `onReply`，按 `source` 分流生命周期清理。
  - `ChatText.swift`（iOS）：新增 `plainPreview(_:participants:)`，复用现有 `display(_:participants:)` 并解包任务/网页 Markdown 链接与残缺标签。

### 相关历史
- `feat-887-conversation-tasks-panel`：确立了桌面端单右栏与话题栏互斥，并抽离 `SystemNoticeBody` 与 Web `plainPreviewText`；本 unit 承接该工作，消除主会话与 Thread 在消息状态、操作菜单、乐观发送行、附件状态机与输入器上的分叉。
- `feat-874` / `feat-484` / `feat-430`：分别引入了 0ms 乐观发送与失败重编、消息复制/右键菜单、斜杠命令与 Skill 选择器；这些能力落地时主要接在 `MessagePane`，部分未同步进 `ThreadColumn`，本 unit 通过统一共享组件彻底根治后续漂移。

## 架构总览

```mermaid
flowchart TB
  MP["MessagePane (主时间线)"]
  TC["ThreadColumn (薄壳: 分页/关注/定位/头栏)"]

  subgraph Shared["共享聊天 UI 能力层"]
    CC["ChatComposer\n(@mention高亮镜像 / ownerInputRef隔离的Picker /\npending+uploads / 仅发文字 / visible高度联动)"]
    MA["message-actions\n(MessageActionList / 悬停工具条 / 右键+500ms长按+键盘钩子 /\n按testIdPrefix隔离data.root)"]
    MSM["message-status-meta\n(MessageDeliveryStatus / timelineTimeDividers /\nbuildReplacedInteractiveIds)"]
    OMR["OptimisticMessageRow & useOptimisticReedit\n(状态槽 / 450ms长按与右键 / 重编回填pending)"]
    MC["MessageContents + SystemNoticeBody\n(完整透传 availableMessageIds / replacedIds / onCopyCode)"]
    ACT["单面板 ContextMenu + CopyNotice\n(按 source 分流服务主时间线 & 话题)"]
  end

  MP --> CC
  MP --> MA
  MP --> MSM
  MP --> OMR
  MP --> MC
  MP --> ACT

  TC --> CC
  TC --> MA
  TC --> MSM
  TC --> OMR
  TC --> MC
  TC -. "onMenuRequest / onCopyRequest" .-> ACT
```

- **Before**：`MessagePane` 与 `ThreadColumn` 各自维护一套输入器表单、一套附件状态机、一套乐观气泡+失败重编逻辑和一套消息外层壳；`ThreadColumn` 缺运行态、缺复制与右键菜单、缺 `SlashPicker` / 高亮镜像 / `pending` 与仅发文字、漏传 `availableMessageIds` / `replacedIds` / `onCopyCode`、无跨天分隔与只读提示；iOS 聊天列表与话题入口预览未解包任务 Markdown 链接与 `<mention>`。
- **After**：上述能力全部收敛为唯一数据源；`MessagePane` 与 `ThreadColumn` 均消费同一套共享组件，`ThreadColumn` 仅保留话题分页、Follow、定位与单右栏头栏；iOS 同步通过 `ChatText.plainPreview` 对齐预览解包。

## 关键决策

### 决策 1：受控 `ChatComposer` + `ownerInputRef` 双框键盘隔离 + `ThreadColumn` 附件状态机完全收敛
- **结论**：
  1. 新建 `components/chat-composer.tsx`，以完全受控 props 承载输入、既有 `@mention` 高亮镜像层（`buildMirrorNodes`，不高亮 `/skill`）、`MentionPicker`（严格 `isGroup` 门控）、`SlashPicker`、`AttachmentDropzone`、`pending` + `uploads` 芯片、失败后「仅发送文字」、引用回复条、`useComposerHeight(..., visible)` 与键盘发送。
  2. `SlashPicker` 与 `MentionPicker` 增加可选 `ownerInputRef?: RefObject<HTMLElement | null>`：其 `window` `keydown` 监听仅当 `!ownerInputRef || e.target === ownerInputRef.current || document.activeElement === ownerInputRef.current` 时消费按键（同时 `MentionPicker` 补齐 `e.isComposing` 守卫、`Escape` 关闭与外部点击关闭），彻底杜绝主聊天框与话题框同时挂载时的按键劫持。
  3. `MessagePane` 顶层 `Escape` 监听仅当事件来自当前有 picker 展开的那个输入框（`event.target === mainInputRef.current && mainPickerOpen` 或 `event.target === threadInputRef.current && threadPickerOpen`）或 `event.defaultPrevented || event.nativeEvent.isComposing` 时阻止 `closeThread()`，避免另一侧未聚焦残留 picker 造成死锁。
  4. `ThreadColumn` 的草稿与上传状态机完全向 `MessagePane` 收敛：统一通过 `editComposerDraft(store, draftKey, patch, conversation.id)` 写入；上传 ready 同步投影到 `pending`；5 附件上限计入去重后的 `pending + uploads`；`send(onlyText = false)` 从 `pending` 取已就绪附件，提交后仅清除草稿/引用与本次已提交项，保留失败 `uploads` 卡片（满足 `web-chat-ux.md:528`）。
- **理由**：彻底根治双框按键竞争、话题重编附件丢失、纯附件按钮灰置与「仅发送文字」误清失败附件四类隐蔽缺陷。

### 决策 2：抽离共享 `message-actions` 与 `message-status-meta`，单面板 `ContextMenu` 按 `source` 分流并隔离 `data.root`
- **结论**：
  1. 新建 `components/message-actions.tsx` 导出 `MessageActionList` 与 `useMessageActionTriggers`（封装 `resolveContextMenuModality`、`shouldKeepNativeContextMenu`、500ms 触屏长按 10px 容差、键盘 `ContextMenu` / `Shift+F10` 及 `testIdPrefix`）。
  2. `ActiveMessageAction` 扩展携带 `message: Message`、`source: "timeline" | "thread"` 与 `onReply?: (message: Message) => void`：
     - `MessagePane` 原有自动清理 `useEffect`（`message-pane.tsx:560-565`）改为仅对 `source === "timeline"` 按主列表 `messages` 校验存在性；对 `source === "thread"` 在 `openThreadId` 变化/关闭或话题消息列表中移除时关闭，彻底避免话题菜单打开即被误关。
     - `source === "thread"` 时，统一向 `MessageActionList` 强制传 `onOpenThread={undefined}` 且禁用 Fork（`allowFork={false}` / `onFork={undefined}`），防止 `data.root`（无 `thread_root_message_id`）和私聊话题消息露出非法动作。
     - 话题侧组件统一传 `testIdPrefix="thread-"`，防止桌面双栏同时展示 `data.root` 时 `message-actions-*` / `message-reply-*` / `message-copy-*` / `message-elapsed-*` 产生重复 `data-testid`。
  3. 新建 `components/message-status-meta.tsx` 导出 `MessageDeliveryStatus`（保留主气泡 `update_wait` 独立段落位置与失败态 `(!isUser || !message.receipts?.length)` 条件）、`timelineTimeDividers(items: TimelineItem[], locale: string, timeZone?: string)`（并在 `message-pane.tsx` 重新导出以保兼容）与 `buildReplacedInteractiveIds(messages)`。`ThreadColumn` 的跨天分隔仅对 `data.items` 计算（不给置顶 `data.root` 加分隔线），而 `availableMessageIds` 与 `replacedIds` 覆盖 `[data.root, ...data.items]`。
- **理由**：保住主时间线和话题各自的阅读密度与 DOM 契约，零复制引入全部运行态、复制/菜单与完整 `MessageContents` 上下文。

### 决策 3：在 `optimistic-send-bubble.tsx` 收口 `OptimisticMessageRow` 与 `useOptimisticReedit`
- **结论**：抽离 `OptimisticMessageRow`（`variant: "timeline" | "thread"`，内置 `OptimisticStatusSlot`、450ms 长按含 `onTouchCancel` + 10px 容差 + 卸载 `clearTimeout`、右键 `OptimisticFailedContextMenu`）与 `useOptimisticReedit`（统一草稿冲突检测、`ReeditConflictDialog` 与回填 `pending: payload.attachments, uploads: []`）。`MessagePane` 继续通过 `onRetry` 注入 `!useDirectOutbox` 时的 `customSend` 适配，`ThreadColumn` 走 direct outbox。
- **理由**：消除两处 ~95 行重复代码与假 `new File` 包装 hack，同时修复长按悬空定时器隐患。

### 决策 4：只读话题按加载就绪态复用主会话提示；iOS `ChatText.plainPreview` 透传全量 `participants`
- **结论**：
  1. `MessagePane` 向 `ThreadColumn` 传入 `readOnlyNotice`（即观察者提示或 `lifecycleNotice`）；`ThreadColumn` 仅在 `!canWrite && Boolean(data) && !denied` 时渲染，避免首次加载或 `denied` 不可访问态叠加冲突提示。
  2. iOS `ChatText.swift` 新增 `plainPreview(_ text: String, participants: [ActorRef]) -> String`；`ThreadView.swift` 的 `TopicEntryButton` 新增 `participants: [ActorRef] = []` 并由 `ConversationView.swift:720` 传入 `conversation?.participants ?? []`；`ChatListView.preview(_:)` 与 `TopicEntryButton` 均在清理后变空串时安全回退（`TopicEntryButton` 回退展示 `NanoTimestamp`，`ChatListView` 返回 `nil`）。

## 接口与数据流

### 共享组件接口摘要

1. **`ChatComposerProps`（`components/chat-composer.tsx`）**
   - 基础：`isGroup: boolean`、`isMobile: boolean`、`visible: boolean`（驱动 `useComposerHeight`）、`disabled?: boolean`、`placeholder: string`、`title?: string`、`inputAriaLabel?: string`、`cancelReplyLabel: string`（主聊天传 `Cancel reply` / `取消回复` 保既有单测兼容）、`sendAriaLabel?: string`（默认 `"Send"`）、`replyTestId?: string`、`inputRef: RefObject<HTMLTextAreaElement | null>`
   - 受控草稿：`draft: string`、`draftMentions: DraftMention[]`、`replyTo?: ReplyReference`、`pending: Attachment[]`、`uploads: ComposerUpload[]`、`retryClock: number`、`slashDismissed: boolean`
   - 候选：`mentionCandidates: MentionCandidate[]`、`slashSkills?: SlashSkillCandidate[]`、`slashCommands?: SlashCommandCandidate[]`
   - 回调：`renderReplyPreview(reply)`、`onDraftPatch(patch)`、`onAddFiles(files)`、`onRemovePending(url)`、`onRemoveUpload(item)`、`onRetryUpload(item)`、`onSubmit(onlyText?: boolean)`、`onPickerOpenChange?(open: boolean)`

2. **`SlashPickerProps` / `MentionPickerProps`**
   - 均新增可选 `ownerInputRef?: RefObject<HTMLElement | null>`，仅在事件目标/焦点属于宿主输入框时消费键盘导航与选择事件。

3. **`MessageDeliveryStatus` & `timelineTimeDividers`（`components/message-status-meta.tsx`）**
   - `MessageDeliveryStatus`: `{ message, isUser, isAgent, testIdPrefix?, compact? }`；另导出 `MessageUpdateWaitNotice`（供主气泡保持在 `.chat-bubble-status` 之外的既有 DOM 位置，并在话题气泡中统一展示）。
   - `timelineTimeDividers(items: TimelineItem[], locale: string, timeZone?: string): Map<string, string>`（原 `message-pane.tsx` 重新导出）。
   - `buildReplacedInteractiveIds(messages: readonly Message[]): Set<string>`。

4. **`MessageActionList` & `useMessageActionTriggers`（`components/message-actions.tsx`）**
   - `MessageActionList` 新增可选 `allowFork?: boolean`（默认 `true`，话题场景传 `false`）与 `testIdPrefix?: string`（默认 `""`，话题传 `"thread-"`）。
   - `useMessageActionTriggers({ messageId, bodyRef, hasActions, onMenuRequest })` 封装右键/500ms 长按/键盘菜单事件并返回绑定 props。

5. **`ThreadColumn` 新增可选 props（既有调用与单测 100% 兼容）**
   - `slashSkills?: SlashSkillCandidate[]`、`slashCommands?: SlashCommandCandidate[]`、`readOnlyNotice?: ReactNode`、`workHrefFor?(message: Message): string | undefined`、`onCopyRequest?(payload)`、`onMenuRequest?(payload)`、`onPickerOpenChange?(open: boolean)`、`threadInputRef?: RefObject<HTMLTextAreaElement | null>`；
   - `renderBody` 第 5 可选参数 `context?: { bodyRef?: Ref<HTMLDivElement>; onCopyCode?: (el: HTMLElement) => void; availableMessageIds: ReadonlySet<string>; replacedIds: ReadonlySet<string> }`。

### 主流程（双框并存按键隔离 & 话题右键菜单分流）

```mermaid
sequenceDiagram
  participant User as 用户
  participant TC as ThreadColumn + ChatComposer
  participant SP as SlashPicker/MentionPicker
  participant MP as MessagePane (单面板浮层)

  User->>TC: 在话题输入框输入 "/" 或 "@"
  TC->>SP: 挂载 picker(ownerInputRef = threadInputRef)
  TC-->>MP: onPickerOpenChange(true)
  User->>TC: 按 Arrow / Enter / Esc
  SP->>SP: 校验 target === ownerInputRef.current（主框 picker 不响应）
  Note over MP: Esc 目标为 threadInputRef 且 threadPickerOpen=true → 不关闭 ThreadColumn
  SP-->>TC: 选择候选或关闭浮层

  User->>TC: 右键/长按/悬停话题消息（含 data.root）
  TC->>MP: onMenuRequest({ message, source: "thread", onReply })
  MP-->>User: 渲染单面板 ContextMenu（allowFork=false, onOpenThread=undefined）
  Note over MP: 仅在 openThreadId 变更/关闭时清理 source="thread" 菜单
```

## 五端对齐矩阵

| 端 | 处置方式 | 理由 / 说明 |
|---|---|---|
| Web | native-sync | 本次主实施面：抽离共享 `ChatComposer`、`message-actions`、`message-status-meta`、`OptimisticMessageRow` 并补齐话题栏体验与双框按键隔离。 |
| Desktop (macOS) | shared | 与 Web 共用 `src/IM/frontend`，自动继承全部主会话与话题栏共享组件改动。 |
| Desktop (Windows) | shared | 与 Web 共用 `src/IM/frontend`，自动继承全部主会话与话题栏共享组件改动。 |
| iOS | native-sync | 原生 `ThreadView` 已复用 `ChatMessageView` / `OptimisticBubbleView`；本次同步新增 `ChatText.plainPreview` 并在 `ChatListView`、`ThreadView`（`TopicEntryButton`）及 `ConversationView` 补齐预览解包与参与者透传。 |
| Node (macOS / Windows / Linux) | platform-exempt | 纯前端聊天 UI 组件重构与 iOS 纯文本预览展示函数，不涉及 Node 执行运行时、Gateway 或 IM Server 协议。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **组 1：代码一致性与多端回归审查** | 主会话既有行为是否 0 回归；双框 `SlashPicker`/`MentionPicker` 按键隔离、`ThreadColumn` 附件 `pending + uploads + onlyText`、单面板 `ContextMenu` 按 `source` 分流与 `data.root` testid 隔离、iOS `ChatText.plainPreview` + `ConversationView` 传参是否闭环，且新增单测均 <= 400 行 | `change-code-review`（M1 完成后） | worktree `origin/develop..HEAD` diff + 前端全量聊天单测与 `chat-workspace.integration.test.tsx` + `npm run build` + iOS `ChatTextTests` + `test_test_naming_and_size_contract.py` + `docs_check.py` |
| **组 2：Web 真实入口前端体验走查** | 话题栏工具条/右键菜单是否遮挡 byline 或代码块复制钮；`@mention` 高亮镜像层是否像素对齐；`SlashPicker` 在话题内弹出与 `Esc` 防误关是否顺手；跨天分隔、运行态/失败态与只读提示在桌面双栏（1440px）与窄屏（390px）下是否清晰可读 | `frontend-experience-review`（M1 完成后，与组 1 并行或复用同一隔离 E2E 现场） | 启动隔离 E2E（`./scripts/e2e-up.sh --profile default`），通过 Playwright 实测并截图检查桌面双栏与 390px 窄屏的话题渲染与交互，核验后 `./scripts/e2e-down.sh` 回收 |

## 契约层增量 (delta-spec)

- **Web Chat UX**（`docs/specs/im/web-chat-ux.md`）：有增量，见 [specs/im/web-chat-ux.md](specs/im/web-chat-ux.md)（在既有 `Requirement: Web 能把话题与主时间线引用分开` 下完整保留 7 条既有 Scenario 并追加 1 条复用能力对齐 Scenario）。
- **iOS Client**（`docs/specs/im/ios-client.md`）：有增量，见 [specs/im/ios-client.md](specs/im/ios-client.md)（新增 1 条 `Requirement: 原生聊天列表与话题预览清理任务链接与提及原始标签`；归并到 current spec 时同步将 `docs/specs/im/spec.md:26` 的 `iOS Client` Requirement 计数由 `28` 更新为 `29`）。
- **Conversations and Messages / Task Graphs / Desktop / Node / Gateway**：`no spec delta`（无后端协议、存储、任务语义或节点行为变更）。

## 风险与回退

- **风险 1：`MessagePane` 与 `ThreadColumn` 既有 100+ 前端测试对 DOM 结构、ARIA label、`data-testid` 高度敏感**
  - **缓解**：保留全部既有类名、ARIA role/name（`Cancel reply` / `Send`）、`data-testid`（含话题侧 `"thread-"` 前缀隔离 `data.root`）与 `ThreadColumn` 可选新 props 兼容；每次抽离立即跑全量聊天单测与 `chat-workspace.integration.test.tsx`。
- **风险 2：桌面端主输入框与话题输入框同时存在时的键盘/浮层抢占**
  - **缓解**：`SlashPicker` / `MentionPicker` 校验 `ownerInputRef`，`MessagePane` 顶层 `Escape` 按事件目标精准放行，并写双框并存单元测试专门覆盖。
- **风险 3：`ThreadColumn` 附件 `pending + uploads + onlyText` 迁移遗漏**
  - **缓解**：统一通过 `editComposerDraft` 与 `pending` 投影，并补充「话题重编带附件」「话题纯附件发送」「话题附件失败后仅发送文字保留失败卡片」单测。
- **回退**：纯 Web 前端与 iOS 展示函数改动，无持久化格式或服务端接口变更，可直接 revert。

## 实施里程碑

| ID | 依赖 | 并行组 | 文件范围 | `[reviewer]` 退出标准（用户可观察） | `[worker]` 退出标准（实现与验证证据） |
|---|---|---|---|---|---|
| **M1** | 无 | — | `src/IM/frontend/src/features/chat/components/{chat-composer.tsx,message-actions.tsx,message-status-meta.tsx,optimistic-send-bubble.tsx,slash-picker.tsx,mention-picker.tsx,message-pane.tsx,thread-column.tsx}`、`src/IM/frontend/src/styles/global.css` 及对应测试；`src/IM/ios/NanoIM/Features/Chat/{ChatText.swift,ChatListView.swift,ThreadView.swift,ConversationView.swift}` 与 `src/IM/ios/Tests/ChatTextTests.swift` | 1. 主聊天消息、运行态、复制/菜单、乐观发送与输入器（含 `@` 高亮镜像、`/`、附件降级）与重构前完全一致；2. 话题栏补齐运行态秒表/耗时/失败提示、复制消息/代码块/右键菜单/工作轨迹（不向 `data.root` 或私聊话题泄漏开话题/Fork）、跨天日期分隔、只读提示、`SlashPicker` 与 `@mention` 高亮镜像及附件失败「仅发文字」，且双输入框并存互不劫持按键、Esc 优先关浮层不误关话题；3. 原生 iOS 会话列表与话题入口预览不再显示原始 `[标题](/tasks/...)` 或 `<mention>`（残尾清理为空时安全回退） | 1. 抽离并接入共享 `ChatComposer`、`message-actions`、`message-status-meta`、`OptimisticMessageRow` / `useOptimisticReedit`、`SlashPicker`/`MentionPicker` `ownerInputRef` 隔离与 `ThreadColumn` `pending+uploads+onlyText` 状态机；2. 既有 `src/IM/frontend/src/features/chat/` 全部单测与 `chat-workspace.integration.test.tsx` 全绿，新增回归测试单文件 <= 400 行并覆盖双框键盘隔离、话题菜单/运行态/复制/`SlashPicker`/Esc 防误关/附件重编与仅发文字；3. `npm run build` 通过；4. 隔离 E2E 实机完成桌面（1440px）与窄屏（390px）体验走查并回收进程；5. iOS `ChatText.plainPreview` + `ConversationView` 传参 + `xcodebuild ... -only-testing:NanoIMTests/ChatTextTests test` 全绿；6. `NANO_TEST_BASE_REF=origin/develop pytest tests/contract/test_test_naming_and_size_contract.py` 与 `python3 scripts/docs_check.py` 全绿 |

## Runbook for Reviewer

- **必验外部资源 / 凭据**：无（全部使用本仓隔离测试栈与本地单测，无需外部账号或 API key）。
1. **复跑前端聊天全量单测与构建**：
   ```bash
   cd src/IM/frontend && npx vitest run src/features/chat/ && npm run build
   ```
2. **复跑原生 iOS `ChatTextTests`**：
   ```bash
   DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcodebuild \
     -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIM \
     -destination "platform=iOS Simulator,name=iPhone 17 Pro" \
     -only-testing:NanoIMTests/ChatTextTests test
   ```
3. **Web 真实入口隔离体验走查（桌面 1440×900 & 窄屏 390×844）**：
   ```bash
   ./scripts/e2e-up.sh --profile default
   # 使用输出地址与测试账号（nano / nano1234）在群聊打开话题栏，检查工具条、右键菜单、
   # @mention 高亮镜像、SlashPicker + Esc 防误关、跨天/运行态与 390px 窄屏体验
   ./scripts/e2e-down.sh
   ```
4. **核验新增测试体积与文档/五端矩阵完整性**：
   ```bash
   NANO_TEST_BASE_REF=origin/develop pytest tests/contract/test_test_naming_and_size_contract.py -q
   python3 scripts/docs_check.py
   ```
