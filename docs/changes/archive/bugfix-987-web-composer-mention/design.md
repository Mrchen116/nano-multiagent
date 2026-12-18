# bugfix-987: Web 输入栏 @提及 触发、追踪高亮与选择器交互修复 — 技术方案

> 对齐: incident.md v1

## Changelog

## 现状分析

### 涉及范围

本 unit 仅改动 Web / Desktop 共享前端 `src/IM/frontend/src/features/chat/`：

- `src/IM/frontend/src/features/chat/components/composer-mentions.ts`（新增纯模块）：作为唯一底层模块定义 `DraftMention`（带可选区间 `start?: number; end?: number`）并集中维护输入栏光标触发、区间解析/调和、整块退格、提及高亮切片与候选搜索排序，保持完全单向依赖（`mention-parser.ts`、`chat-composer.tsx`、`mention-picker.tsx`、`message-pane.tsx`、`thread-column.tsx` 单向引用它）。
- `src/IM/frontend/src/features/chat/components/mention-parser.ts`：重导出 `DraftMention`，承担 `<mention type="user" target_id="..."/>` 解析、纯文本预览、带偏移修正的 `trimDraftWithMentions` 与发送前 `reconstructWireContent` 重建。
- `src/IM/frontend/src/features/chat/components/chat-composer.tsx`：主会话与群话题共用的受控输入栏，负责光标追踪、提及/斜杠选择器显隐、高亮镜像层渲染与滚动同步、按键与输入事件处理。
- `src/IM/frontend/src/features/chat/components/mention-picker.tsx`：群聊 `@提及` 候选浮层，负责筛选、排序展示、键盘导航、滚动跟随、IME 防护与无障碍语义。
- `src/IM/frontend/src/features/chat/chat-workspace-page.tsx`：构建 `mentionCandidates` 列表（需过滤掉 `selfUserId`）。
- `src/IM/frontend/src/features/chat/components/message-pane.tsx` & `thread-column.tsx`：分别向 `ChatComposer` 透传会话级标识、调用 `insertMention`（快捷 `@提及`）、以及发送提交前调用带区间偏移修正的裁剪与重建。
- `src/IM/frontend/src/features/chat/components/composer-draft-store.ts`：`ComposerDraftMention` 扩展可选区间字段 `start?: number; end?: number`（兼容既有草稿与桌面 `sessionStorage` 反序列化）。

### 既有约束

- **架构边界（`AGENTS.md` / `SPEC.md`）**：不引入 DSH import、不修改后端 `<mention type="user" target_id="..."/>` 协议、不新增内核或后端接口。
- **主聊天框与话题框共享组件**：`docs/specs/im/web-chat-ux.md` 规定主聊天框与话题回复框共享 `ChatComposer`、`MentionPicker` 与草稿隔离机制，不得为话题框另写分叉逻辑。
- **草稿持久化与向后兼容**：Desktop 端在热更新/重载时会把 `ComposerSnapshot`（含 `draftMentions`）序列化到 `sessionStorage`，且失败重试气泡（`optimistic-send-bubble.tsx`）会回填 `displayDraft` + `draftMentions`；新字段必须可选并兼容旧数据。
- **视觉对齐**：输入层与镜像层必须维持完全一致的字符排版、换行和 `scrollTop`，不改变 `.chat-composer-mention-highlight` 既有视觉风格。
- **文件行数契约**：保持新增与修改文件结构清晰、模块化，遵循仓内测试文件拆分约束。

### 可复用能力

- **`SlashPicker`（`slash-picker.tsx`）的键盘与无障碍范式**：已有 `useId`、`role="listbox"` / `role="option"` / `aria-activedescendant`、`candidatesKey` 驱动的高亮重置、`scrollIntoView({ block: "nearest" })` 与 `Enter || Tab` 确认。**复用其交互范式**到 `MentionPicker`，并补齐 `!e.shiftKey` 和 WebKit `keyCode === 229` 防护。
- **`composer-controls.tsx` 中的 WebKit IME 判断**：已有 `isComposing || keyCode === 229` 经验。**复用同一判断逻辑**（可抽小 helper 或保持一致）到 `MentionPicker` 与整块退格逻辑。
- **iOS `ChatText.swift` 的边界与后段保留思路**：iOS 已使用 `(?<![A-Za-z0-9._%+-])` 排除邮箱/英文词内 `@` 并在选中替换时检查是否已有紧随空格避免双空格。**在 Web 端采用一致规则**，并额外兼容全角 `＠`（`U+FF20`）。
- **`MentionCandidate` 已有 `username` 与 `agent_id` 字段**（`feat-982` 补齐）：直接复用为 `MentionPicker` 检索字段，无需额外接口。

### 相关历史

- `bugfix-358-group-mention-broken`：确立了输入框持有可读 `@显示名`、发送前由 `reconstructWireContent` 重建 `<mention type="user" target_id="..."/>` 的总体方案，避免 XML 破坏 IME 与光标宽度对齐。本 unit 延续该总体路线，但将“纯字符串首处查找”升级为“区间精准追踪”。
- `4f42b4486`（`refactor(im): unify main chat and thread UI components`）：将主聊天框和话题框合并到 `ChatComposer`，同时将 `MENTION_RE` 简化为锚定字符串末尾。本 unit 保持双框共享架构不变。
- `feat-982-unified-identity-card`：为 `MentionCandidate` 增加了 `username` / `subtitle`，并在 `MessagePane` 统一了桌面悬停点击名字与手机长按头像的 `insertMention`。本 unit 须确保 `insertMention` 同步写入精确 `[start, end)` 区间，且不影响 `feat-982` 的快捷 `@` 与副标题显示。

## 架构总览

改动全部收敛在 Web IM 前端 `features/chat` 内，以新增的纯函数模块 `composer-mentions.ts` 作为单一事实源，统一驱动光标触发、编辑调和、整块退格、镜像高亮与候选检索：

```mermaid
flowchart LR
  WS["chat-workspace-page.tsx\n(exclude selfUserId)"] --> MP["message-pane.tsx / thread-column.tsx\n(insertMention, trim+reconstruct on send)"]
  MP --> CC["chat-composer.tsx\n(cursor tracking, backspace, mirror scroll)"]
  CC --> CM["composer-mentions.ts\n(trigger / reconcile / backspace / spans / filter)"]
  CC --> PK["mention-picker.tsx\n(search / Tab+Enter / scrollIntoView / IME / a11y)"]
  PK --> CM
  Parser["mention-parser.ts\n(re-export DraftMention,\nspan-aware reconstructWireContent & trimDraftWithMentions)"]
  MP --> Parser
  Parser --> CM
```

**Before vs After**：
- **Before**：`ChatComposer` 直接对整段 `draft` 执行 `/@([^@\s]*)$/`；`onChange` 不维护 `draftMentions`；`buildMirrorNodes` 用无上下文正则给任何 `@词` 染蓝；`reconstructWireContent` 顺序 `indexOf` 替换首处文本；`MentionPicker` 仅做显示名前缀过滤且缺键盘滚动、`Tab`、IME 229 防护与关闭态隔离。
- **After**：`ChatComposer` 追踪折叠光标并仅在非邮箱边界的半角 `@` / 全角 `＠` 处触发；每次插入或编辑通过 `composer-mentions.ts` 维护精确 `[start, end)` 提及区间（带旧数据兼容回退）；镜像层仅对已解析的有效绑定区间上色；发送前统一对未裁剪草稿做带偏移修正的裁剪与按区间重建；`MentionPicker` 与 `ChatComposer` 共用同一筛选排序函数并补齐全部常规 IM 键盘与状态语义。

## 关键决策

1. **采用「文本 + 可选 `[start, end)` 区间列表」升级 `DraftMention`，不引入富文本 `contenteditable` 编辑器**
   - 理由：当前 `<textarea>` + 透明镜像层方案已通过多轮中英文 IME、软换行与原生撤销栈验证；保留 `<textarea>` 并给 `DraftMention` 增加可选 `start?: number; end?: number` 即可彻底消除 `indexOf` 串人、假高亮和残留脏数据，改动面小、回归风险低，且完全兼容既有 `sessionStorage` 草稿和单测构造。
   - 拒绝备选：重写为 `contenteditable` / Lexical / ProseMirror（对多端 WebView、中文 IME、移动端虚拟键盘与现有草稿存储破坏面过大）。
   - 风险与缓释：若旧快照或外部测试仅传 `{ label, type, target_id }` 缺 `start`/`end`，由 `resolveMentionSpans` 按“长标签优先 + 左右词边界校验（非邮箱前导 `(?<![A-Za-z0-9._%+-])` 且右侧为空白、行尾或标点/符号 `(?=\s|$|[\p{P}\p{S}])`，对齐 iOS `ChatText.swift`）+ 不重叠”回退定位一次；此后所有交互编辑自动持有精确区间。

2. **触发前导边界采用「排除邮箱/英文词字符 `(?<![A-Za-z0-9._%+-])`」，同时兼容半角 `@` 与全角 `＠`，并明确受控光标同步契约**
   - 理由：阻止 `alice@`、`first.last@`、`dev_1@` 等邮箱误弹，同时保留中文/标点/Emoji/括号/行首/空白后直接敲 `@` 或 `＠` 的零摩擦体验，并与本仓 iOS 端 `ChatText.wire` 边界一致（已在 `incident.md` Q2 与用户确认）。
   - 额外保护：若光标恰好落在某个已绑定有效提及区间内或紧贴其右边界（`start <= cursor <= end`），不重复弹出选择器，避免移动光标检查文字时误弹窗。
   - **受控光标同步契约（覆盖 5 条绕过 `onChange` 的外部草稿写入路径）**：
     1. 首次挂载或 `draftScopeKey` 切换（主聊天会话切换 / 话题切换）时，光标状态默认初始化为当前受控 `draft.length`（折叠选区），确保切回已有 `"@Al"` 草稿的会话时仍能恢复已打开的 `@mention` 状态（遵守 `docs/specs/im/web-chat-ux.md` 的会话隔离恢复契约）。
     2. 每当 `draft` 由外部路径变更（快捷 `insertMention`、失败重编 `useOptimisticReedit`、发送清框、`draftSeed`、`handleSlashSelect`）且未经过组件自身 `onChange` 时，若 `inputRef.current` 当前聚焦且其选区仍在 `[0, draft.length]` 内则同步真实选区，否则夹紧并落到 `draft.length`；同时在布局生效后同步 `mirrorRef.current.scrollTop`。
     3. `handleSlashSelect`（群聊选择带 `targetAgentId` 的 `/effort` 命令）与 `MessagePane.insertMention` 均写入精确 `[start, end)` 区间（前者 `[0, label.length)`，后者 `[prefix.length, prefix.length + label.length)`），并同步更新光标与镜像层滚动。

3. **退格整块删除在光标紧贴提及右边界（`selectionStart === m.end`）时生效；边界编辑同步校验合法性**
   - 理由：插入 `@Alice ` 后，用户若在后面打了正文再连按退格清空正文，先删尾随空格再按一次退格才整块删除 `@Alice`，避免误删刚选好的提及；一旦退格触及 `@Alice` 本体，一次性删净整段并移除绑定，不留半截伪高亮。若用户主动用鼠标点进 `@Alice` 内部做局部修改，或在紧邻左边界插入邮箱/英文词字符（如变成 `foo@Alice`）、或在删除空格后紧邻右边界插入 ASCII 词字符（如变成 `@Alices`），`reconcileDraftMentions` 会立即解除该条绑定并取消蓝色高亮（而中文/标点紧贴如 `你好@Alice`、`@Alice，` 保持有效），确保所见即所得。

4. **高亮镜像层只渲染已绑定提及区间，绝不对未点选的手打文本、邮箱或私聊上色**
   - 理由：彻底消除“变蓝了却没触发 Agent”的状态说谎，同时天然支持带空格名称（如 `@Personal Assistant`）与任意多语种/符号开头名称的完整高亮。
   - 滚动同步：除 `onScroll` 外，在 `draft`、高度重算及程序性光标更新后（`useLayoutEffect` / `requestAnimationFrame`）同步 `mirrorRef.current.scrollTop = inputRef.current.scrollTop`。

5. **候选列表由工作区排除 `selfUserId`，搜索排序由 `filterMentionCandidates` 统一承载**
   - 理由：在 `chat-workspace-page.tsx` 构建 `mentionCandidates` 时排除 `uid === selfUserId`，避免出现 `@自己`。`ChatComposer` 与 `MentionPicker` 共用 `filterMentionCandidates(candidates, query)`，按优先级排序：① `display_name` 前缀命中 → ② `display_name` 子串命中 → ③ `username` 前缀/子串命中 → ④ `agent_id` 前缀/子串命中（仅当 `username`、`agent_id`、`subtitle` 均缺省时才按 `user_id` 回退，兼顾最小单测夹具且不误匹配已隐藏的内部 UUID）。

6. **明确拆离「浮层可见 (`mentionVisible`)」与「存在可选候选 (`hasSelectableMention`)」，并在桌面/移动端保持一致按键分流；关闭态按会话与编辑重置**
   - 空候选态与按键分流：
     - `mentionVisible = isGroup && mentionMatch !== null && !mentionDismissed && (mentionCandidates.length === 0 || filteredCandidates.length > 0)`：负责控制 `<MentionPicker>` 渲染（含 `mentionCandidates.length === 0` 时的空态提示）、`onPickerOpenChange` 通知与 `Escape` 优先关闭浮层（不误关话题栏）。
     - `hasSelectableMention = mentionVisible && filteredCandidates.length > 0`：仅当存在实际可选候选且非移动端时，桌面键盘的纯 `Enter` 与纯 `Tab`（显式排除 `e.shiftKey`、`e.metaKey`、`e.ctrlKey`、`e.altKey` 及 IME `isComposing || keyCode === 229`）由 `MentionPicker` 拦截确认选中；移动端 `Enter` 继续由 `handleNativeComposerEnter(e, isMobile)` 先行放行保留换行（遵守 canonical spec 移动端多行编辑契约，候选通过点击选取）。
     - 当处于空候选态（`mentionVisible && !hasSelectableMention`，例如排除 `selfUserId` 后的单人群聊）时：桌面按纯 `Enter` 走常规 `e.preventDefault(); onSubmit(false)` 正常提交消息，按 `Tab` 不拦截，按 `Escape` 可收起空态提示。
   - 关闭态隔离：`dismissedMentionKey` 绑定 `(draftScopeKey, draft, triggerStart)` 并在用户 `onChange` 编辑或 `draftScopeKey` 切换时立即清空，解决删除重打同一草稿或切换未卸载会话时的黏滞问题。

7. **不制作独立 HTML 原型，亦无 Agent Context 变更**
   - 理由：本次改动不引入新面板、新布局或信息架构变化，视觉样式复用既有 `.chat-composer-mention-highlight` 与 `.chat-mention-picker`；用户感知的核心是实时输入/光标/键盘交互，适合通过 Vitest 交互测试与真实浏览器端到端验证及录屏直接检验。后端 `<mention type="user" target_id="..."/>` 协议与模型可见上下文完全不变，按 `docs/development/agent-context-engineering.md` 无 Context 影响。

## 接口与数据流

### 数据结构

```ts
// composer-mentions.ts (re-exported by mention-parser.ts; mirrored by composer-draft-store.ts)
export type DraftMention = {
  label: string;       // e.g. "@Personal Assistant"
  type: "agent" | "user";
  target_id: string;
  start?: number;      // UTF-16 inclusive start offset in draft
  end?: number;        // UTF-16 exclusive end offset in draft (end - start === label.length)
};

export interface MentionTriggerMatch {
  start: number;       // index of '@' or '＠'
  end: number;         // current cursor (selectionStart)
  query: string;       // text between '@'/'＠' and cursor
}
```

### 核心纯函数契约（`composer-mentions.ts` & `mention-parser.ts`）

- `resolveMentionSpans(text: string, mentions: readonly DraftMention[]): ResolvedDraftMention[]`
  - 校验带 `start`/`end` 的条目（边界有效、`text.slice(start, end) === label`、不与已确认区间重叠）；对无区间的旧条目按长标签优先 + 左右词边界校验（前导非 `[A-Za-z0-9._%+-]` 且右侧为行尾、空白或 Unicode 标点/符号 `[\p{P}\p{S}]`）+ 不重叠回退匹配；返回按 `start` 升序排列的不重叠区间列表。
- `matchMentionTrigger(text: string, selectionStart: number, selectionEnd: number, mentions: readonly DraftMention[]): MentionTriggerMatch | null`
  - 仅在折叠选区（`selectionStart === selectionEnd`）下截取 `text.slice(0, selectionStart)` 匹配 `(?:^|(?<![A-Za-z0-9._%+-]))[@＠]([^@＠\s]*)$`；若命中起点属于某个已绑定区间且光标未越过该区间，返回 `null`。
- `reconcileDraftMentions(prevText: string, nextText: string, prevMentions: readonly DraftMention[], nextCursor?: number): DraftMention[]`
  - 计算单一编辑的公共前缀（受 `nextCursor` 上界约束，精确区分相邻同名提及删除）与公共后缀；编辑区之前的区间不变，编辑区之后的区间整体平移 `delta`，与编辑区重叠的区间立即解除绑定；并对保留/平移后的区间复核新前导字符不为 `[A-Za-z0-9._%+-]` 且新紧随字符不为 ASCII 词字符 `[A-Za-z0-9_]`，否则解除绑定（避免 `foo@Alice`、`@Alices` 残留伪绑定）。
- `applyMentionSelection(draft: string, mentions: readonly DraftMention[], match: MentionTriggerMatch, candidate: Pick<MentionCandidate, "user_id" | "display_name">): { draft: string; mentions: DraftMention[]; cursor: number }`
  - 用 `@${display_name}` 替换 `[match.start, match.end)`；若紧随字符不是空格则补一个空格，光标落到该空格之后；后段文本与后段已有提及区间完整保留并平移。
- `tryAtomicMentionBackspace(draft: string, mentions: readonly DraftMention[], selectionStart: number, selectionEnd: number): { draft: string; mentions: DraftMention[]; cursor: number } | null`
  - 仅在折叠光标恰好等于某已绑定区间 `m.end` 时生效，整块删除 `[m.start, m.end)` 并平移后段区间，光标移至 `m.start`。
- `filterMentionCandidates(candidates: readonly MentionCandidate[], query: string): MentionCandidate[]`
  - 统一驱动 `ChatComposer` 显隐与 `MentionPicker` 展示顺序。
- `trimDraftWithMentions(draft: string, mentions: readonly DraftMention[]): { draft: string; mentions: DraftMention[] }`
  - 发送前同步裁剪首尾空白并按前导空白长度平移区间，供 `reconstructWireContent` 与乐观发送/失败重编（`displayDraft` + `draftMentions`）共用。
- `reconstructWireContent(draftText: string, mentions: readonly DraftMention[]): string`
  - 先通过 `resolveMentionSpans` 得到按 `start` 排序的不重叠区间，再从右向左或分段拼接替换为 `<mention type="${m.type}" target_id="${m.target_id}"/>`，彻底消除前缀吃长名与同名对调。

### 主交互时序

```mermaid
sequenceDiagram
  participant U as 用户
  participant TA as ChatComposer (textarea)
  participant CM as composer-mentions
  participant PK as MentionPicker
  participant Store as ComposerSnapshot / Send

  U->>TA: 移动光标到正文中间并输入 '@' 或 '＠'
  TA->>CM: reconcileDraftMentions + matchMentionTrigger(nextText, selStart, selEnd)
  CM-->>TA: MentionTriggerMatch(start, end, query)
  TA->>CM: filterMentionCandidates(candidates, query)
  TA->>PK: 渲染候选列表 (已排除本人, 支持子串/username/agent_id)
  U->>PK: 方向键翻选(scrollIntoView) + Tab/Enter(非 Shift/非 IME)
  PK->>TA: onSelect(candidate)
  TA->>CM: applyMentionSelection(draft, mentions, match, candidate)
  CM-->>TA: nextDraft(保留后段) + 更新后带区间 mentions + nextCursor
  TA->>Store: onDraftPatch({ draft, draftMentions })
  TA->>TA: 聚焦并恢复光标与 mirror.scrollTop
  U->>TA: 回车发送
  TA->>Store: trimDraftWithMentions -> reconstructWireContent -> onSend
```

## 五端对齐矩阵

| 平台 | 处置方式 | 影响与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 改造 `src/IM/frontend/src/` 聊天输入栏与提及选择器全链路（主聊天框与话题框共用）；通过 Vitest 单元/集成测试、前端生产构建及隔离真实栈浏览器交互实测与录屏验证全部 13 条 Scenario |
| `Desktop (macOS)` | `shared` | 桌面主窗口 WebView 直接复用 `src/IM/frontend` 构建产物，`ComposerDraftMention` 可选区间字段兼容既有 `sessionStorage` 草稿持久化，不改动 `apps/desktop/` 原生宿主代码；由 Web 端构建与浏览器实测覆盖 |
| `Desktop (Windows)` | `shared` | 同上，主窗口 WebView 复用 `src/IM/frontend` 构建产物，不改动 Windows 宿主代码；由 Web 端构建与浏览器实测覆盖 |
| `iOS` | `platform-exempt` | 本 unit 聚焦修复 Web / Desktop 共享输入栏的 `@提及` 缺陷；iOS 原生客户端（`src/IM/ios/NanoIM/Features/Chat/ChatText.swift`）已采用基于 `NSRange` 光标的独立触发与替换机制，不共享 Web 前端代码，且不改动协议或跨端共享契约 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不改动 `apps/node/`、节点 RPC、执行运行时或后端 `<mention/>` 协议；服务端 `mentionedAgents` 已支持正文任意位置的 `<mention type="user" target_id="..."/>` |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 组 1 · 代码与契约审查 | 实现是否完整覆盖 `incident.md` 全部 13 条 Scenario 与 `design.md` 决策；区间调和/整块退格/重排/旧草稿回退无边界漏洞；`insertMention`、话题框与失败重编偏移一致；测试覆盖充分、前端构建通过且 delta-spec 与 canonical spec 准确对齐 | `change-code-review`（Gate 4） | 审查最终 diff、`pnpm --dir src/IM/frontend test`、`pnpm --dir src/IM/frontend build`、`./scripts/docs-check`、`check_platform_parity.py` 及 delta-spec 对账 |
| 组 2 · Web 输入栏真实交互与体验审查 | 在真实浏览器（桌面 1440×900）运行本 worktree 构建的前端与本地 IM，主聊天框与群话题框中：先写字回头补 `@`、中文直连 `@`/`＠`、邮箱不误触、私聊不高亮、带空格名完整高亮、手打/退格无假高亮、多提及重排不串人、排除本人与子串/username 检索、方向键滚动、`Tab`/`Enter`/`Shift+Enter`、关闭态与跨群重置、空态发送及长草稿滚动对齐是否真实自明且无闪烁错位 | `frontend-experience-review` + `product-journey-review`（Gate 4，合并同组共享隔离 worktree IM 现场） | 共享运行中的 worktree 隔离 IM（`./scripts/e2e-up.sh --profile daily` 或隔离本地栈）与真实 Chromium 浏览器交互实测、截图与录屏复核 |

**关键旅程录屏**: 在最终受审版本使用同一隔离 Web 现场，以 Playwright 录制 1 条 Web 桌面（1440×900）关键交互短录屏（覆盖先写字中间/开头补 `@`、中文直连 `@`、邮箱不误触、带空格成员高亮与手打不高亮、整块退格、子串/username 搜索 + 键盘翻选 `Tab` 确认 + 发送后气泡芯片验证），保存到 `~/.cache/nano-evidence/journeys/bugfix-987-web-composer-mention/`，自看关键帧并在最终回复交付给 owner（不写入 PR）。

## 契约层增量 (delta-spec)

- **IM Web Chat UX**：`docs/specs/im/web-chat-ux.md` — 增量见 `docs/changes/bugfix-987-web-composer-mention/specs/im/web-chat-ux.md`（`MODIFIED` `群聊 @ 候选列表展示可读身份而非内部 ID`，补充排除本人、子串与用户名/标识检索及常规键盘/IME/状态语义；`ADDED` `群聊输入框按光标位置触发、精准追踪并如实高亮 @提及`，覆盖光标感知触发与后段保留、全角 `＠`、邮箱防误触、真高亮与整块退格、重排/同名/前缀包含准确送达）。
- **IM Conversations and Messages / iOS Client / Desktop Client / Gateway / Node**：`no spec delta`（后端 `<mention/>` 解析已支持任意位置，Desktop 通过 WebView 共享前端行为，iOS 原生实现与 Node 均不在本 unit 修改范围内）。

## 风险与回退

- **风险 1（旧单测断言未选中 `@Al` 即染蓝与 `role="option"` 角色变化）**：
  - 既有测试 `thread-chat-parity.test.tsx:130` 断言在未按 Enter 选中前 `.chat-composer-mention-highlight` 就已包含 `@Al`；随着“未绑定文本不虚假高亮”成为明确契约，需更新为选中前不高亮、选中 `@Alice ` 后高亮 `@Alice`。
  - `MentionPicker` 补齐 `role="listbox"` + `<button role="option">` 无障碍语义后，`<button>` 隐式角色变为 `option`，`mention-picker.test.tsx` 与 `message-pane.test.tsx` 中既有按 `role="button"` 查询候选项的用例需同步更新为 `role="option"`。
- **风险 2（jsdom 与真实浏览器光标事件差异）**：jsdom 下 `fireEvent.change` 不会自动触发 `onSelect`，但 `e.target.selectionStart` 会反映当前末尾；因此 `onChange` 必须主动读取 `e.target.selectionStart` / `selectionEnd` 更新光标状态，同时通过 `onSelect` / `onKeyUp` / `onClick` 响应纯光标移动。
- **风险 3（组合输入期间误删绑定或误触发）**：在中文 IME `compositionstart` ~ `compositionend` 期间，`onChange` 收到临时拼音文本，通过 `isComposing || keyCode === 229` 保护键盘确认与整块退格，避免组合态误选或误删。
- **回退方案**：所有改动集中在前端聊天输入栏模块，无数据迁移或协议变更；若出现异常，直接回退本 PR 即可完整恢复原行为。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离本地 IM + Web 前端（worktree） | `./scripts/e2e-down.sh` | `pnpm --dir src/IM/frontend build && ./scripts/e2e-up.sh --profile daily` | `source .e2e-ports.env && curl -fsS "$IM_URL/health"` |

**Review 驱动方式**:
1. 窄验证与构建：在 worktree 根目录运行 `pnpm --dir src/IM/frontend test`、`pnpm --dir src/IM/frontend build` 与 `./scripts/docs-check`。
2. 真实浏览器交互验收：使用上述隔离栈（`.e2e-ports.env` 中的 `IM_URL`，测试账号 `nano` / `nano1234`），按需在隔离库/界面中准备 1 个仅含本人的空群（验证排除本人后的空候选态与空态 `Enter` 发送）和 1 个含带空格名称、同名、前缀包含、真人 `@username` 且超过 6 名成员的测试群（验证单屏超长列表键盘滚动、子串/username 检索与重排防串人），再叠加一个私聊会话，在真实 Chromium 浏览器中同时验证主聊天框与群话题框的全部 13 条 Scenario。

**验收前置**: 无仓库外外部账号或收费凭据依赖；隔离栈使用仓库自带本地 SQLite 与 `--profile daily` 阵容（不依赖外网模型回复验证前端输入与发送内容持久化）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | Web 输入栏 `@提及` 光标触发、区间追踪高亮与选择器交互修复 | 无 | A | `src/IM/frontend/src/features/chat/`（`composer-mentions.ts`、`mention-parser.ts`、`chat-composer.tsx`、`mention-picker.tsx`、`chat-workspace-page.tsx`、`message-pane.tsx`、`thread-column.tsx`、`composer-draft-store.ts` 及对应单测/集成测试） | **[reviewer]** 1. 群聊主框与话题框先写字后在开头/中间补 `@`、中文或标点直连 `@`/`＠` 均正常触发并保留后段正文；邮箱/英文词内 `@` 不误触；私聊不弹出且不高亮。 2. 仅已绑定提及高亮（带空格名称整段高亮），手打文本/邮箱无假高亮；前缀包含名称、同名成员与多提及重排发送后芯片与目标身份 100% 准确；退格在提及末尾整块删除且清理绑定。 3. 选择器排除本人，支持显示名子串及 `username`/`agent_id` 检索，方向键跟随滚动，`Tab`/`Enter` 确认，`Shift+Enter` 换行，IME 组合态不误选，关闭态重打与切会话正常重置，空态按 `Enter` 不卡死，长草稿滚动与镜像层对齐。 **[worker]** 1. 为 `composer-mentions.ts`、`mention-parser.ts`、`mention-picker.tsx`、`chat-composer.tsx`、`message-pane.tsx`、`thread-column.tsx` 补齐单测与交互回归测试，全部通过且无 console 报错。 2. `pnpm --dir src/IM/frontend test`、`pnpm --dir src/IM/frontend build`、`./scripts/docs-check`、`python3 scripts/check_platform_parity.py` 全绿。 3. 在隔离 Web 真实浏览器复测主聊天框与话题框关键场景并录制短录屏保存至 `~/.cache/nano-evidence/journeys/bugfix-987-web-composer-mention/`。 |
