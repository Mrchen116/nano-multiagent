# refactor-888: 统一 Web 主会话与话题（Thread）消息渲染、乐观发送与输入器复用架构

## Relations

- Related: [feat-887-conversation-tasks-panel](../archive/feat-887-conversation-tasks-panel/spec.md)

## 原始诉求

> 帮我再检查下thread中和外面会话中，还是否有其他差异？我觉得代码架构上两者尽可能复用才对吧
>
> 我不单指这个任务体系。

> ok，按你的推荐做

> ok，可以合入，并继续

## 澄清记录

- Q1: 主会话与话题栏（Thread）复用改造是合并进 `feat-887` 还是单独拆分为独立重构 change unit？
  A: 用户确认按推荐先合入 `feat-887`（PR #663 已合入 `develop`），随后单独开启本 `refactor` unit 系统性收口主会话与 Thread 的组件复用。
- Q2: 话题输入框里是否同步开启与主会话一致的 `/` 斜杠命令 & Skill 选择器（`SlashPicker`）以及 iOS 纯文本预览对齐？
  A: 用户答复「确认」，明确开启话题内 `SlashPicker` 并按 `motivation.md` 范围推进。

## 现状痛点

在 `feat-887` 修复话题内任务系统通知暴露原始 Markdown / `<mention>` 之后，对 `src/IM/frontend/src/features/chat/components/message-pane.tsx` 与 `thread-column.tsx`（及原生 iOS `ThreadView.swift` / `ChatListView.swift`）做了全量对照，发现 Web 端主会话与话题栏虽然共享了正文 `MessageContents`，但外层气泡壳、乐观发送行与输入器均各自维护了一套并行实现，已造成明显的能力缺口与长期维护漂移：

1. **消息行与状态展示分叉**（`thread-column.tsx:398-433` vs `message-pane.tsx:2410-2541`）：
   - **运行态与失败态缺失**：主会话 `MessageBubble` 展示 Agent `running` 橙点与实时秒表、`completed` 耗时、`failed` 错误提示、`interaction_reply` 排队提示与 `update_wait` 提示；`ThreadColumn.bubble` 完全缺失，用户在话题内无法判断 Agent 是否正在执行或已失败。
   - **消息操作能力缺失**：主会话支持桌面悬停工具条与右键/长按菜单（复制整条消息、复制代码块 `onCopyCode`、打开 Agent 工作轨迹 `workHref`、引用回复）；`ThreadColumn` 仅有单个孤立的「回复」按钮，无法复制消息、无法复制代码块、无右键菜单、无工作轨迹入口。
   - **`MessageContents` 上下文透传缺项**：`message-pane.tsx:1730-1736` 向 `ThreadColumn` 传入 `MessageContents` 时漏传 `availableMessageIds`、`replacedIds` 和 `onCopyCode`，导致引用锚点可用性、交互卡片替换态和代码复制与主会话不一致。
   - **跨天日期分隔与只读提示缺失**：长线话题跨天回复仅显示 `HH:MM` 且无日期分隔线；只读会话（解散群/只读公开群）在话题内直接隐藏输入栏，无不可写原因说明。
2. **乐观发送与失败重编整段复制粘贴**（`thread-column.tsx:435-489, 348-381` vs `message-pane.tsx:1461-1548`）：
   - 失败长按 450ms、右键菜单、`OptimisticStatusSlot`、`applyReedit`、`handleReedit`、`ReeditConflictDialog` 在两处几乎逐行拷贝（约 90–100 行重复状态机），后续改动极易单边漂移。
3. **输入器 Composer 重复实现导致能力漂移**（`thread-column.tsx:522-553` vs `message-pane.tsx:1561-1645`）：
   - 话题输入器缺少 `/` 斜杠命令与 Skill 选择器（`SlashPicker`）、缺少输入框 `@mention` 高亮镜像层（`chat-composer-highlight-mirror`）。
   - 话题输入器不渲染草稿恢复后的 `pending` 附件，附件上传失败时缺少「仅发送文字」降级按钮；`MentionPicker` 触发未按 `isGroup` 对齐；缺少移动端 `enterKeyHint` 与桌面端快捷键 `title` 提示。
4. **iOS 端架构对比与小口子**：
   - 原生 iOS `ThreadView.swift` 已直接复用主会话的 `ChatMessageView` 与 `OptimisticBubbleView`，不存在 Web 的壳层分叉；但 `ChatListView.swift:26` 与 `ThreadView.swift:40` 的纯文本预览尚未像 Web `plainPreviewText` 一样解包任务 Markdown 链接与残缺 `<mention` 标签。

## 目标状态

将 Web 端主会话与话题栏收敛为**同一套共享消息与输入组件体系**，`ThreadColumn` 退化为只负责话题分页、关注开关（Follow）、话题定位（`locate`）和单右栏头栏的薄壳：

1. **共享消息行与状态/操作体系**：主会话与话题栏复用统一的消息状态条（运行中秒表、耗时、失败态、排队与更新等待提示）、消息操作能力（复制整条、复制代码块、右键/长按菜单、工作轨迹跳转与回复）、系统消息渲染、跨天日期分隔与统一组装的 `MessageContents` 上下文（补齐 `availableMessageIds`、`replacedIds`、`onCopyCode`）。
2. **共享乐观发送行与失败重编恢复**：抽离单一 `OptimisticMessageRow` + 重编冲突恢复逻辑供主会话与话题栏共用，消除两份重复实现。
3. **共享输入器 `ChatComposer`**：抽离统一受控输入器，让主会话与话题栏共用草稿输入、`@mention` 高亮镜像层、`@mention`（按 `isGroup` 规则一致）、`/` `SlashPicker`、附件拖拽/粘贴/`pending` 展示/失败「仅发送文字」、引用回复条、IME 回车与快捷键提示。
4. **多端预览文本一致**：同步补齐原生 iOS 会话列表与话题入口纯文本预览对任务 Markdown 链接与 `<mention>` 标签的解包，与 Web `plainPreviewText` 一致。

## 用户侧验收标准（不变性）

现在用户在 Web / Desktop 聊天中既在主时间线也在右侧话题栏内收发消息、@成员、发附件、与 Agent 协作及处理乐观发送失败；重构后**主会话所有既有交互与视觉基线保持不变**，且**话题栏补齐并对齐上述一致体验**（同时保留话题独有的根消息置顶、回复计数分隔、关注开关与话题内引用跳转）。

### Requirement: 主会话与话题消息呈现、运行态及操作能力一致

主会话消息流与话题栏 SHALL 复用同一套消息渲染、状态反馈与操作体系，在保持主会话既有行为不变的前提下，使话题栏具备一致的运行态、操作菜单、跨天日期语义与只读说明。

#### Scenario: 主会话全部既有消息体验保持不变
- **WHEN** 用户在 Web / Desktop 主聊天中浏览普通文本、Markdown/代码块、图片/文件附件、交互卡片、系统通知，执行复制消息、复制代码块、悬停/右键/长按菜单、引用回复、开话题、跳工作轨迹或观察 Agent 运行计时与失败态
- **THEN** 视觉布局、交互触发方式与结果均与重构前完全一致，无回归

#### Scenario: 话题栏补齐运行态反馈、消息操作、跨天日期与完整上下文
- **WHEN** Agent 在话题内运行、完成或失败，或用户在话题消息上悬停/右键/长按/点击代码块复制，或浏览跨天话题回复与只读会话话题
- **THEN** 话题内消息清晰展示与主会话一致的运行中秒表、完成耗时、失败提示、排队与节点更新等待提示
- **AND** 话题消息支持复制整条消息、复制代码块、右键/长按操作菜单（含回复、复制、查看工作轨迹）与跨天日期分隔，交互卡片替换态及消息引用锚点表现与主会话一致；只读话题明确呈现只读原因而不静默消失
- **AND** 话题独有的根消息置顶、回复数分隔线、关注开关（Follow）、更早回复加载与话题内引用跳转定位保持原有行为不变

### Requirement: 主会话与话题共享乐观发送与失败恢复体验

主会话与话题栏 SHALL 使用同一套本地乐观气泡渲染与失败恢复交互（重试、重新编辑含草稿冲突确认、取消发送）。

#### Scenario: 主会话与话题的乐观发送及失败重编行为一致
- **WHEN** 用户在主会话或话题中发送消息（含纯文本、`@提及`、引用与附件），或遇到可重试/不可重试发送失败后点击重试、重新编辑或右键/长按取消发送
- **THEN** 0ms 清空输入框、乐观气泡上屏、快网静默收敛、失败红叹号、草稿非空时的重编替换确认弹窗及取消发送行为在主会话与话题栏完全一致，与重构前基线无回归

### Requirement: 主会话与话题共享输入器能力与草稿隔离

主会话与话题栏 SHALL 共用同一输入器组件，并在按会话与按话题隔离草稿的前提下提供一致的输入增强与附件降级体验。

#### Scenario: 话题输入框具备与主会话一致的高亮、斜杠命令、@规则与附件降级
- **WHEN** 用户在主会话或话题输入框中输入 `@` 提及成员、输入 `/` 唤起命令或 Skill、粘贴/拖拽附件、在附件上传失败后选择「仅发送文字」、使用中文输入法选词回车或切换会话/话题
- **THEN** 主会话与话题输入框均正确呈现 `@mention` 高亮镜像层、`SlashPicker`（按会话能力一致）、仅在群聊触发 `@mention` 选择器、已恢复 `pending` 附件与失败后「仅发送文字」降级
- **AND** 主会话草稿与各话题草稿继续按各自 key 独立保存，互不覆盖；从任务面板或人名卡片追加引用/提及到目标草稿的行为与重构前一致

### Requirement: 原生 iOS 纯文本预览不泄漏原始任务链接与提及标签

原生 iOS 会话列表与话题入口预览 SHALL 与 Web 一致解包任务 Markdown 链接及 `<mention>` 标签，避免原始语法暴露。

#### Scenario: iOS 聊天列表与话题按钮预览任务系统消息或提及
- **WHEN** 某会话最新消息或某话题最新回复包含 `[任务名](/tasks/...)`（含服务端截断尾巴）或 `<mention type="user" target_id="..."/>`
- **THEN** iOS 聊天列表预览与话题入口预览展示可读的任务标题与 `@成员名`，不显示原始方括号 URL 或 XML 标签

## 影响范围

- **Web / Desktop 共享前端**（`src/IM/frontend/src/features/chat/`）：
  - `components/message-pane.tsx`、`components/thread-column.tsx`
  - 拟抽离的共享模块：`ChatComposer`、共享消息壳/状态/操作与 `OptimisticMessageRow`、共享 `MessageContents` 渲染装配（具体文件拆分与接口边界在 `design.md` 确定）
  - 相关 CSS 与既有单测/集成测试（`message-pane*.test.tsx`、`thread-column.test.tsx`、`chat-workspace.integration.test.tsx`）
- **原生 iOS**（`src/IM/ios/NanoIM/Features/Chat/`）：
  - `ChatText.swift`、`ChatListView.swift`、`ThreadView.swift`、`ConversationView.swift` 及对应单测（仅补齐纯文本预览解包与参与者透传，iOS 主/话题消息体已复用 `ChatMessageView` 无需大改）
- **非目标 / 不变更**：
  - 不变更任何后端 HTTP / WebSocket 协议、数据库 Schema 或 `packages/product-contracts/`。
  - 不改动主会话与话题的视觉风格、路由结构或单右栏互斥规则（已由 `feat-887` 确立）。
  - 不顺手重写 iOS `ConversationView` / `ThreadView` 的导航与分页状态机。

## 迁移与回滚策略

- **渐进式抽离与行为不变保证**：按「共享乐观行与消息状态/操作 → 共享 `ChatComposer` → 话题对齐与清理重复代码 → iOS 预览对齐」分里程碑推进；每一步保持既有全部前端聊天单测与集成测试（`message-pane*.test.tsx`、`thread-column.test.tsx`、`chat-workspace.integration.test.tsx`）全绿，并新增覆盖话题运行态、消息复制/右键菜单、`SlashPicker`、附件失败降级与 iOS 预览解包的回归测试。
- **回滚策略**：本 unit 为纯前端组件重构与 iOS 展示辅助函数微调，无持久化格式或服务端接口变更；若合入后发现回归，可直接 revert 本 PR 恢复重构前组件，无数据迁移风险。
