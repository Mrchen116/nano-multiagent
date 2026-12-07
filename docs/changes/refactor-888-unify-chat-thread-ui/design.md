# refactor-888: 统一 Web 主会话与话题（Thread）消息渲染、乐观发送与输入器复用架构 — 技术方案

> 对齐: [motivation.md](motivation.md) v1

## Changelog

## 现状分析

### 涉及范围
- **Web / Desktop 共享前端（`src/IM/frontend/src/features/chat/`）**：
  - `components/message-pane.tsx`（3103 行）：主聊天时间线、消息气泡（`MessageBubble`）、右键/长按操作菜单（`ContextMenu` + `MessageActionList`）、复制通知条（`copyNotice`）、主输入器与乐观发送行。
  - `components/thread-column.tsx`（578 行）：右侧话题栏（分页加载、关注开关、定位高亮），但自行拷贝/重写了消息壳（`bubble`）、乐观发送行（`optimisticBubble` + `applyReedit` / `handleReedit`）与完整输入器 `<form className="chat-pane-composer">`。
  - `components/optimistic-send-bubble.tsx`（234 行）：当前提供 `OptimisticStatusSlot`、`OptimisticFailedContextMenu`、`ReeditConflictDialog`、`optimisticItemToMessage`，但失败长按 450ms、右键菜单锚点、冲突检测与气泡壳仍在 `message-pane.tsx` 与 `thread-column.tsx` 中各自重复约 90–100 行。
  - 拟新增的共享组件：
    - `components/chat-composer.tsx`（统一受控输入器）
    - `components/message-status-meta.tsx`（统一运行态/失败态/排队/等待提示与时间分隔辅助）
  - 对应样式与单测：`src/IM/frontend/src/styles/global.css`、`message-pane*.test.tsx`、`thread-column.test.tsx`、`chat-workspace.integration.test.tsx`。
- **原生 iOS（`src/IM/ios/NanoIM/Features/Chat/`）**：
  - `ChatText.swift`、`ChatListView.swift`、`ThreadView.swift` 及 `src/IM/ios/Tests/ChatTextTests.swift`（仅补充纯文本预览解包，iOS 主聊天与话题已共享 `ChatMessageView` 与 `OptimisticBubbleView`）。

### 既有约束
- **架构红线**：前端仅依赖 `@nano/product-contracts`；不新增后端 HTTP / WebSocket 协议或数据库改动；不破坏既有单测和 `data-testid` / ARIA 契约。
- **单测规模约束**：`docs/development/testing.md §7` 要求本分支新增测试文件不超过 400 行。
- **既有交互契约**：
  - `MessagePane` 顶层监听 `Escape` 关闭右侧 `ThreadColumn`（`message-pane.tsx:1309-1314`），在主输入框或话题输入框打开 `SlashPicker` / `MentionPicker` 或处于 IME 组字态时，按 `Escape` 必须仅关闭浮层而不能误关整个话题栏。
  - `ThreadColumn` 保留话题独有的根消息置顶、回复数分隔线、关注开关（Follow）、更早回复分页、话题内引用定位与草稿独立 key（`threadDraftKey(conversation.id, rootId)`）。
  - 桌面端右侧单栏与 `ConversationTasksPanel` 的互斥规则（`feat-887`）保持不变。

### 可复用能力
- **直接复用**：
  - `MessageContents`（正文 Markdown、附件、交互卡片、工具栏、活任务卡）、`SystemNoticeBody`（`feat-887` 刚抽离）、`MessageActionList`、`ContextMenu`、`SlashPicker`、`MentionPicker`、`AttachmentDropzone`、`ComposerAttachmentCard`、`AttachmentChip`、`ComposerAttachmentButton`、`useComposerHeight`、`handleNativeComposerEnter`。
  - `timelineDividerMessageIds`（`@nano/product-contracts/client-parity`）与 `formatHM`（`message-time.ts`）：主时间线已在用的日期/时间分隔计算，直接复用于话题回复列表。
  - `composerStoreFor` / `useComposerDraft` / `writeComposerSnapshot` / `optimistic-send-store.ts`：草稿与乐观发送底层 store 已经统一，只需把 UI 壳层与 Reedit 状态机收口。
- **扩展改造**：
  - `optimistic-send-bubble.tsx`：向上收口 `OptimisticMessageRow` 与 `useOptimisticReedit`，消除两处重复实现。
  - `ActiveMessageAction`（`message-pane.tsx`）：扩展携带 `message`、来源标识与 `onReply` 回调，使单一面板级 `ContextMenu` 与 `copyNotice` 同时服务主时间线和话题消息。
  - `ChatText.swift`（iOS）：新增 `plainPreview(_:participants:)`，复用现有 `display(_:participants:)` 并叠加任务/网页 Markdown 链接解包与截断残尾清理。

### 相关历史
- `feat-887-conversation-tasks-panel`：确立了桌面端单右栏与话题栏互斥，并抽离了 `SystemNoticeBody` 与 `plainPreviewText` 修复话题系统消息与预览渲染；本 unit 承接该工作，系统性消除主会话与 Thread 在消息状态、操作菜单、乐观发送行与输入器上的分叉。
- `feat-874` / `feat-484` / `feat-430`：分别引入了 0ms 乐观发送与失败重编、消息复制/右键菜单、斜杠命令与 Skill 选择器；这些能力落地时主要接在 `MessagePane`，部分未同步进 `ThreadColumn`，本 unit 通过统一共享组件彻底根治后续漂移。

## 架构总览

```mermaid
flowchart TB
  MP["MessagePane (主时间线)"]
  TC["ThreadColumn (薄壳: 分页/关注/定位/头栏)"]

  subgraph Shared["共享聊天 UI 能力层"]
    CC["ChatComposer\n(高亮镜像 / @mention / SlashPicker /\npending+uploads / 仅发文字 / IME)"]
    MSM["MessageDeliveryStatus & buildTimeDividers\n(running 秒表 / 耗时 / 失败 / 等待 / 跨天分隔)"]
    OMR["OptimisticMessageRow & useOptimisticReedit\n(状态槽 / 450ms长按与右键 / 重编冲突确认)"]
    MC["MessageContents + SystemNoticeBody\n(完整透传 availableMessageIds / replacedIds / onCopyCode)"]
    ACT["单面板 ContextMenu + CopyNotice\n(服务主时间线 & 话题消息)"]
  end

  MP --> CC
  MP --> MSM
  MP --> OMR
  MP --> MC
  MP --> ACT

  TC --> CC
  TC --> MSM
  TC --> OMR
  TC --> MC
  TC -. "onMenuRequest / onCopyRequest" .-> ACT
```

- **Before**：`MessagePane` 与 `ThreadColumn` 各自维护一套输入器表单、一套乐观气泡+失败重编逻辑和一套消息外层壳；`ThreadColumn` 缺运行态、缺复制与右键菜单、缺 `SlashPicker` / 高亮镜像 / `pending` 与仅发文字、漏传 `availableMessageIds` / `replacedIds` / `onCopyCode`、无跨天分隔与只读原因提示。
- **After**：上述 4 块能力全部收敛为唯一数据源；`MessagePane` 与 `ThreadColumn` 均消费同一套共享组件，`ThreadColumn` 仅保留话题分页、Follow、定位与单右栏头栏；iOS 同步在 `ChatText.plainPreview` 对齐预览解包。

## 关键决策

### 决策 1：抽离受控 `ChatComposer` 供主会话与话题共用，保留草稿隔离与防误关话题
- **结论**：新建 `components/chat-composer.tsx`，以完全受控 props 承载输入、高亮镜像层、`@mention`（严格受 `isGroup` 控制）、`/` `SlashPicker`、附件拖拽/粘贴、`pending` + `uploads` 展示、附件失败「仅发送文字」、引用回复条与键盘发送。
- **理由**：两处草稿存储（`conversation.id` vs `threadDraftKey(conversation.id, rootId)`）与提交目标（主聊天 vs `threadRootMessageId`）不同，但所有交互与视觉增强逻辑完全相同；受控设计保证草稿隔离零改动，且未来任何输入增强自动双端生效。
- **防误关保护**：`ChatComposer` 通过 `onPickerOpenChange` 向外暴露当前是否有 `MentionPicker` / `SlashPicker` 展开，同时 `MessagePane` 顶层 `Escape` 监听增加检查：若 `event.defaultPrevented`、`event.nativeEvent.isComposing` 或主/话题任一 picker 处于打开态，则不关闭 `ThreadColumn`。
- **拒绝备选**：在 `ThreadColumn` 内手工复制 `SlashPicker` 与高亮镜像代码——会继续扩大重复维护面。

### 决策 2：复用意图一致的单面板 `ContextMenu` / `CopyNotice` 与 `MessageDeliveryStatus`，保留话题紧凑行布局
- **结论**：不强行把话题消息改成左右气泡对齐（保持话题既有的左侧紧凑 `chat-thread-message` 视觉密度），而是抽离共享的 `MessageDeliveryStatus`（运行中 1s 计时、完成耗时、失败提示、排队与更新等待）、共享跨天时间分隔（复用 `timelineDividerMessageIds`）、共享 `buildMessageContentsProps`（补齐 `availableMessageIds` / `replacedIds` / `onCopyCode`），并把 `MessagePane` 的 `ActiveMessageAction` 升级为携带 `message`、`source` 与 `onReply`，让话题消息通过回调直接接入同一套悬停工具条（`MessageActionList`）、右键/长按 `ContextMenu` 和 `copyNotice`。
- **理由**：既 100% 保持主时间线和话题各自已被验证的阅读排版，又让话题获得完整的运行态反馈、复制消息/代码块、工作轨迹跳转与一致交互卡片行为；避免在 `ThreadColumn` 内再挂第二套 `ContextMenu` 和 `copyNotice` 引发 z-index 或焦点冲突。
- **话题内操作边界**：话题消息菜单与工具条开放「回复（引用至话题输入框）」「复制」「查看工作轨迹」，不展示「在话题中回复」和「分支对话（Fork）」（这两项仅属于主时间线根消息）。

### 决策 3：在 `optimistic-send-bubble.tsx` 内收口 `OptimisticMessageRow` 与 `useOptimisticReedit`
- **结论**：把乐观气泡的失败长按 450ms、右键菜单、`OptimisticStatusSlot`、`OptimisticFailedContextMenu`、`ReeditConflictDialog` 以及冲突检测/回填逻辑统一抽入 `optimistic-send-bubble.tsx`，以 `variant: "timeline" | "thread"` 区分外层容器类名，且重编统一回填到 `pending: payload.attachments, uploads: []`（因 `ChatComposer` 在两处均渲染 `pending` 附件）。
- **理由**：消除 ~100 行逐行拷贝代码，同时修复原先话题重编构造假 `new File([], ...)` 包装已上传附件的 hack。

### 决策 4：只读话题显式复用主会话只读提示，iOS 在 `ChatText.plainPreview` 对齐预览解包
- **结论**：Web 侧向 `ThreadColumn` 透传 `readOnlyNotice`（当 `!canWrite` 时展示与主会话一致的观察者/生命周期只读提示）；iOS 侧在 `ChatText.swift` 新增 `plainPreview(_:participants:)` 并在 `ChatListView.swift` 与 `ThreadView.swift` 的 `TopicEntryButton` 统一调用。
- **理由**：不新增任何后端字段或协议，补齐跨端最后两处体验小口子。

## 接口与数据流

### 共享组件核心接口

1. **`ChatComposerProps`（`components/chat-composer.tsx`）**
   - 上下文：`isGroup: boolean`、`isMobile: boolean`、`disabled?: boolean`、`placeholder: string`、`title?: string`、`inputAriaLabel?: string`、`replyTestId?: string`、`inputRef: RefObject<HTMLTextAreaElement | null>`
   - 受控草稿：`draft: string`、`draftMentions: DraftMention[]`、`replyTo?: ReplyReference`、`pending: Attachment[]`、`uploads: ComposerUpload[]`、`retryClock: number`、`slashDismissed: boolean`
   - 候选项：`mentionCandidates: MentionCandidate[]`、`slashSkills?: SlashSkillCandidate[]`、`slashCommands?: SlashCommandCandidate[]`
   - 回调：`renderReplyPreview(reply)`、`onDraftPatch(patch)`、`onAddFiles(files)`、`onRemovePending(url)`、`onRemoveUpload(item)`、`onRetryUpload(item)`、`onSubmit(onlyText?: boolean)`、`onPickerOpenChange?(open: boolean)`

2. **`MessageDeliveryStatus`（`components/message-status-meta.tsx`）**
   - `message: Message`、`isUser: boolean`、`isAgent: boolean`、`compact?: boolean`（话题行使用紧凑横排，主气泡保留原位置与样式类名）
   - 同文件导出 `buildTimeDividers(messages: readonly Message[], locale: string): Map<string, string>`（内部调用 `@nano/product-contracts/client-parity` 的 `timelineDividerMessageIds`）与 `buildReplacedInteractiveIds(messages: readonly Message[]): Set<string>`。

3. **`OptimisticMessageRow` + `useOptimisticReedit`（`components/optimistic-send-bubble.tsx`）**
   - `variant: "timeline" | "thread"`、`item: OptimisticSendItem`、`projected: Message`、`avatar: ReactNode`、`quote?: ReactNode`、`body: ReactNode`、`onRetry`、`onReedit`、`onCancelSend`。
   - `useOptimisticReedit({ optimisticOwner, readDraft, applyDraftSnapshot, focusInput })` 返回 `{ handleReedit, pendingReeditKey, confirmReedit, cancelReedit }`，统一承载草稿冲突确认与 `pending` 附件回填。

4. **`ThreadColumn` 新增可选增强 props（保持既有调用与单测 100% 向后兼容）**
   - `slashSkills?: SlashSkillCandidate[]`、`slashCommands?: SlashCommandCandidate[]`、`readOnlyNotice?: ReactNode`、`workHrefFor?(message: Message): string | undefined`、`onCopyRequest?(payload)`、`onMenuRequest?(payload)`、`onPickerOpenChange?(open: boolean)`；
   - `renderBody` 签名扩展接收 `context: { bodyRef?: Ref<HTMLDivElement>; onCopyCode?: (el: HTMLElement) => void; availableMessageIds: ReadonlySet<string>; replacedIds: ReadonlySet<string> }`（作为可选第 5 参数，现有测试零破坏）。

5. **iOS `ChatText.plainPreview(_:participants:)`（`ChatText.swift`）**
   - 依次执行：① `display(text, participants: participants)` 解析完整 `<mention .../>`；② 替换完整 `[label](/tasks/...)` / `[label](https?://...)` 为 `label`；③ 替换被截断的 `[label](/tasks/...` / `[label](https?://...` 尾部为 `label`；④ 去除尾部未闭合的 `<mention...` 并 trim 尾空格。

### 主流程（话题内操作与输入交互）

```mermaid
sequenceDiagram
  participant User as 用户
  participant TC as ThreadColumn
  participant CC as ChatComposer
  participant MP as MessagePane (单面板浮层)

  User->>CC: 在话题输入 "/" 或 "@"
  CC-->>MP: onPickerOpenChange(true)
  User->>CC: 按 Esc
  Note over MP: 检测到 picker 打开，不关闭 ThreadColumn
  CC-->>MP: onPickerOpenChange(false)

  User->>TC: 右键/悬停话题消息点击「复制」或「回复」
  TC->>MP: onCopyRequest / onMenuRequest({ message, source: "thread", onReply })
  MP-->>User: 展示统一 ContextMenu / CopyNotice（回复回填至话题草稿）
```

## 五端对齐矩阵

| 端 | 处置方式 | 说明与验证 |
|---|---|---|
| **Web** | `shared`（本次主实施） | 抽离 `ChatComposer`、`MessageDeliveryStatus`、`OptimisticMessageRow` 与单面板操作接入，统一主会话与话题栏体验。 |
| **Desktop** | `shared`（与 Web 共用前端） | 自动继承全部共享组件改动，保持既有 Desktop 本地历史与草稿持久行为不变。 |
| **原生 iOS** | `native-sync`（轻量对齐） | `ThreadView` 已复用 `ChatMessageView` / `OptimisticBubbleView`；本次同步在 `ChatText.plainPreview`、`ChatListView`、`TopicEntryButton` 补齐预览解包与 `ChatTextTests` 单测。 |
| **IM Server** | `platform-exempt` | 纯客户端 UI 组件重构与展示解包，不改动任何服务端逻辑或契约。 |
| **Node** | `platform-exempt` | 不涉及节点执行运行时与网关逻辑。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **组 1：实现一致性与回归审查** | 主会话既有行为是否 0 回归；话题栏运行态、操作菜单、代码复制、乐观重编、`ChatComposer`（含 Esc 不误关话题）与 iOS 预览解包是否闭环且单测文件均 <= 400 行 | `change-code-review`（M1 实施完成后） | 基于 worktree `origin/develop..HEAD` 全量 diff + 全部既有与新增前端测试、iOS `ChatTextTests`、`docs_check.py` 与增量 delta-spec 对照 |

## 契约层增量 (delta-spec)

- **Web Chat UX**（`docs/specs/im/web-chat-ux.md`）：有增量，见 [specs/im/web-chat-ux.md](specs/im/web-chat-ux.md)（在既有 `Requirement: Web 能把话题与主时间线引用分开` 下补充话题运行态、消息操作、跨天日期、只读提示与输入器能力与主会话保持一致的 Scenario）。
- **iOS Client**（`docs/specs/im/ios-client.md`）：有增量，见 [specs/im/ios-client.md](specs/im/ios-client.md)（补充会话列表与话题入口纯文本预览解包任务 Markdown 链接与 `<mention>` 标签的 Scenario）。
- **Conversations and Messages / Task Graphs / Desktop / Node / Gateway**：`no spec delta`（无后端协议、存储、任务语义或节点行为变更）。

## 风险与回退

- **风险 1：`MessagePane` 与 `ThreadColumn` 既有 100+ 前端测试对 DOM 结构、ARIA label、`data-testid` 高度敏感**
  - **缓解**：保留全部既有类名、ARIA role/name、`data-testid`（如 `composer-reply`、`optimistic-failed-*`、`chat-time-divider`）与 `ThreadColumn` 可选新 props 的默认兼容行为；每抽离一个组件立即跑全量聊天单测与 `chat-workspace.integration.test.tsx`。
- **风险 2：话题输入框打开 `SlashPicker` / `MentionPicker` 时按 `Escape` 误关闭整个 `ThreadColumn`**
  - **缓解**：`ChatComposer` 同步 picker 打开态到 `MessagePane`，并补充专门回归测试覆盖「话题打开 SlashPicker 按 Esc 仅关浮层、再按 Esc 才关话题」。
- **风险 3：`ThreadColumn` 重编失败乐观消息时附件回填与「仅发送文字」协同**
  - **缓解**：统一走 `pending` + `uploads` 与 `ChatComposer` 的 `onlyText` 逻辑，并在 `thread-column` 回归测试覆盖。
- **回退**：纯前端与 iOS 展示函数改动，无数据或协议迁移，可直接 revert。

## 实施里程碑

| ID | 依赖 | 并行组 | 文件范围 | `[reviewer]` 退出标准（用户可观察） | `[worker]` 退出标准（实现与验证证据） |
|---|---|---|---|---|---|
| **M1** | 无 | — | `src/IM/frontend/src/features/chat/components/{chat-composer.tsx,message-status-meta.tsx,optimistic-send-bubble.tsx,message-pane.tsx,thread-column.tsx}`、相关 CSS 与测试；`src/IM/ios/NanoIM/Features/Chat/{ChatText.swift,ChatListView.swift,ThreadView.swift}` 与 `src/IM/ios/Tests/ChatTextTests.swift` | 1. 主聊天消息、运行态、复制/菜单、乐观发送与输入器（含 `@`、`/`、附件降级）与重构前完全一致；2. 话题栏补齐运行态秒表/耗时/失败提示、复制消息/代码块/右键菜单/工作轨迹、跨天日期分隔、只读提示、`SlashPicker` 与高亮镜像及附件失败「仅发文字」，且话题内按 Esc 优先关闭输入浮层而不误关话题；3. 原生 iOS 会话列表与话题按钮预览不再显示原始 `[标题](/tasks/...)` 或 `<mention>` | 1. 抽离并接入共享 `ChatComposer`、`MessageDeliveryStatus`、`buildTimeDividers`、`buildReplacedInteractiveIds`、`OptimisticMessageRow` / `useOptimisticReedit`，消除两处重复代码；2. 既有全部 `src/IM/frontend/src/features/chat/` 单测与 `chat-workspace.integration.test.tsx` 全绿，新增回归测试单文件 <= 400 行且覆盖话题运行态/菜单/复制/`SlashPicker`/Esc 防误关/附件降级；3. `npm run build` 通过；4. iOS `ChatText.plainPreview` + `xcodebuild ... -only-testing:NanoIMTests/ChatTextTests test` 全绿；5. `NANO_TEST_BASE_REF=origin/develop pytest tests/contract/test_test_naming_and_size_contract.py` 与 `python3 scripts/docs_check.py` 全绿 |

## Runbook for Reviewer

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
3. **核验新增测试体积与文档完整性**：
   ```bash
   NANO_TEST_BASE_REF=origin/develop pytest tests/contract/test_test_naming_and_size_contract.py -q
   python3 scripts/docs_check.py
   ```
