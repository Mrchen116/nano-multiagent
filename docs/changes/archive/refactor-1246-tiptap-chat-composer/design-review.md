# Design Review: refactor-1246-tiptap-chat-composer

## Round 1

### Metadata

- **Reviewer**: independent `change-design-reviewer` (with embedded `frontend-experience-review` design-mode check)
- **Target**: `docs/changes/refactor-1246-tiptap-chat-composer/` (`motivation.md`, `design.md`, `specs/im/web-chat-ux.md`, `m1/.gitkeep`, `m2/.gitkeep`)
- **review_mode**: `full`
- **mode_reason**: Round 1 initial Gate 2 design review for a new Full change unit.
- **started_at**: `2026-12-29T12:09:47+09:00`
- **completed_at**: `2026-12-29T12:14:30+09:00`
- **duration**: `4m43s`

### Verdict

**Issues Found** (`3 CRITICAL`, `2 WARNING`, `3 Recommendations`) — **Changes Requested**.

---

### Coverage 与证据

#### 1. 现状断言与仓库核实

- **Web/Desktop 输入栏体量与结构**：已核实 `src/IM/frontend/src/features/chat/components/chat-composer.tsx`（1374 行）、`composer-mentions.ts`（416 行）、`composer-task-links.ts`（457 行）、`emoji/composer-emoji.ts`（434 行）、`mention-parser.ts`（173 行）、`composer-draft-store.ts`（724 行），合计 3,578 行；Web 3 处与 iOS 2 处（`ComposerTaskLink.swift:265`、`DefaultEmojiCatalog.swift:542`）确存在同源 `prefixCap` 截断公式。
- **依赖与版本**：已通过 npm 核实 `@tiptap/core`、`@tiptap/pm`、`@tiptap/react`、`@tiptap/extensions`、`@tiptap/extension-{document,paragraph,text,hard-break}` 均存在 `3.35.3`，且 `@tiptap/react@3.35.3` 声明 `react: "^17.0.0 || ^18.0.0 || ^19.0.0"`、`@tiptap/extensions@3.35.3` 导出 `./placeholder` 与 `./undo-redo`，与当前 React `19.1.1` 兼容。
- **真实路径与配置偏差**：核实发现 3 处仓库事实偏差——(a) iOS 表情测试文件名为 `src/IM/ios/Tests/DefaultEmojiTests.swift`，不存在 `DefaultEmojiCatalogTests.swift`；(b) `src/IM/frontend` 不在 `pnpm-workspace.yaml` 内，CI 使用 `npm --prefix src/IM/frontend ci` 与 `src/IM/frontend/package-lock.json`（不改根 `pnpm-lock.yaml`）；(c) `emoji-art.tsx` 通过 `src/IM/shared/default-emoji-svgs.json` 构造 `data:image/svg+xml` Data URI 而非静态图标资源 URL。详见 `R1-W2`。
- **外部产品组装与调用入口核实**：已逐一核对 `message-pane.tsx`、`message-pane-composer.tsx`、`use-main-composer.ts`、`thread-column.tsx`、`use-message-actions.tsx`、`mention-picker.tsx`、`slash-picker.tsx`、`conversation-tasks-panel.tsx`、`task-graphs-page.tsx`、`composer-draft-store.ts`、`message-selection-utils.ts`、`use-workspace-layout.tsx`、`chat-image-viewer-canvas.tsx`、`sidebar-launcher.tsx`、`use-mobile-viewport.ts`。发现多处 `<textarea>` 强耦合点未在 `design.md` 收口（详见 `R1-C2`）。

#### 2. 架构与设计决定评估

- **选型与职责边界（总体方向成立）**：迁移 Web/Desktop 输入栏到 Tiptap v3 / ProseMirror、采用同步原生 DOM `inline + atom` 节点（禁用 React Portal NodeView）、保留 `ComposerSnapshot` 作为跨模块与持久化契约、以纯函数 `composer-doc.ts` 桥接 `Doc ↔ Snapshot`、不改动 IM Server wire 协议与 Rust Desktop 宿主——整体职责划分合理，严格遵守 `AGENTS.md` 跨包依赖边界（`src/IM/frontend` 仅依赖 `@nano/product-contracts`），避免了不必要的本地草稿存储格式迁移，也为未来富文本块/内联格式演进保留了合理的 Schema 扩展点。
- **既有能力复用**：复用 `MentionPicker`、`SlashPicker`、`EmojiPicker`、`composer-draft-store.ts`、`reconstructWireContent`、`parseMentions`、`pasteComposerFiles`、`formatTaskLinkMarkdown`、`parseInlineEmojiSegments` 均恰当，无重复造轮子。
- **关键未收口设计缺陷**：
  1. **iOS `reconcile` 数学守卫逻辑错误**（`R1-C1`）：Decision 6 仅在 `delta >= 0` 时启用 `prefixCap`，会直接打断其声称 100% 保留的既有测试 `reconcileLeadingMatchingCharAndRemoveTrailingAppended`（Repro B，`delta = -1`）。
  2. **外部 Ref / DOM 契约存在真实断口**（`R1-C2`）：`message-pane.tsx:354` 的 `event.target === composerRef.current`、`conversation-tasks-panel.tsx:207` 的 `document.querySelector(".chat-pane-composer textarea")`、`MentionPicker`/`SlashPicker` 的 `===`/`!==` 归属判定与 `use-main-composer.ts`/`thread-column.tsx` 的 `value.length` / `focus({ preventScroll: true })` 尚未闭合。
  3. **ProseMirror 编辑契约关键未决项**（`R1-C3`）：换行模型（`paragraph+` vs `HardBreak`）内部矛盾；ProseMirror 目标阶段 keymap（如 `Paragraph` 的 `Enter -> splitBlock`）与 `window` 冒泡阶段 `MentionPicker`/`SlashPicker`（含 `Escape` `!e.defaultPrevented` 守卫）及 `handleNativeComposerEnter`（repeat / mobile / IME `229`）的优先级契约缺失；外部富 HTML 粘贴清洗与 `handleDrop` / `AttachmentDropzone` 文件拖放协作未明确。

#### 3. 用户约束、Delta-Spec、五端矩阵与前端体验审查

- **用户约束覆盖**：`motivation.md` 明确的彻底内核迁移、macOS + Windows 桌面与 Web 覆盖、iOS 同源加固、本期不开启富文本工具栏但预留 Schema 演进边界均已映射至设计与里程碑。
- **Delta-Spec 核对**：`specs/im/web-chat-ux.md` 正确锚定 `docs/specs/im/web-chat-ux.md`；两条 `MODIFIED` Requirement 完整保留所有既有 Scenario（分别为 2 条与 8 条），新增的中文 IME 组合保持绑定描述为纯用户可观察行为，不会误判其他等价实现为回归；将话题条款中过时的「`@mention` 高亮镜像层」更新为共享内联实体编辑与高亮能力与迁移事实一致。经检索 `docs/specs/`，无其他残留「镜像层 / textarea」耦合条款。
- **五端对齐矩阵与自动化门禁**：已核对 `scripts/docs_check.py`（通过）与 `scripts/check_platform_parity.py`（docs-only 校验通过）；五端处置（`Web: native-sync`、`Desktop (macOS): shared`、`Desktop (Windows): shared`、`iOS: native-sync`、`Node: platform-exempt`）准确。
- **前端体验设计与原型边界（`frontend-experience-review` 设计模式）**：本次属于底层编辑内核重构且明确保持既有视觉与交互不变（不新增工具栏、不改信息架构与页面布局），按 `prototype-and-runbook.md` 属于「前端内部重构、恢复既定交互」，无需生成 `prototype.html`，跳过原型合理。但在真实平台验收前置上，`Runbook for Reviewer` 存在不可执行的隔离健康检查命令，且未列出 `--profile daily`、macOS Desktop WKWebView 构建启动方式及 `check_desktop_acceptance.py` 对应的桌面操作范围（详见 `R1-W1`）。
- **审查安排与关键旅程录屏**：审查安排正确纳入了 `change-code-review` + `frontend-experience-review` + `product-journey-review`，未将真实平台验收降级为纯单测/受控桩；关键旅程录屏判定为「需要录制」并与可见交互修复相称，建议按 `docs/development/journey-recording.md` 补齐保存目录与 WKWebView 原生录屏说明（`R1-R3`）。
- **一次性部署迁移**：无服务端/数据库/运行库结构变更，确无需 `deployment-prompt.md`。
- **Milestones 与并行性**：`M1`（`src/IM/frontend/`）与 `M2`（`src/IM/ios/`）边界完全正交，无文件写冲突，可安全并行。

---

### Issues

#### `R1-C1` [CRITICAL] Decision 6 的 iOS `reconcile` `prefixCap` 守卫条件（仅限 `delta >= 0`）在数学上会直接破坏既有测试 `reconcileLeadingMatchingCharAndRemoveTrailingAppended`（Repro B）

- **位置**：`docs/changes/refactor-1246-tiptap-chat-composer/design.md` §关键决策 #6、§Milestones `M2`
- **证据**：
  - `design.md` Decision 6 规定：仅当 `candidateCap < rawCommonPrefix` **且 `delta >= 0`** 时才核实尾部一致性并启用 `prefixCap`，否则保留 `rawCommonPrefix`，并声称「这样既 100% 保留 `reconcileLeadingMatchingCharAndRemoveTrailingAppended` 既有测试」。
  - 核实 `src/IM/ios/Tests/ComposerTaskLinkTests.swift:279-289`（`reconcileLeadingMatchingCharAndRemoveTrailingAppended` 的 Repro B）：
    - `previousText = "让" + title`（长度 `1 + L`，链接位于 `[1, 1 + L]`），`nextText = title`（长度 `L`），`nextCursor = 0`。
    - 此处 `delta = -1 < 0`，`rawCommonPrefix = 1`（两者均以 `"让"` 开头），`candidateCap = 0 < rawCommonPrefix`。
    - 若因 `delta < 0` 跳过 `prefixCap` 而保留 `prefixLen = 1`，随后求得 `suffixLen = L - 1`、`prevEditEnd = (1 + L) - (L - 1) = 2`；原链接 `[1, 1 + L]` 既不满足 `span.end <= prefixLen` 也不满足 `span.start >= prevEditEnd`，将被直接丢弃（返回 `[]`），导致 Repro B 断言失败。
- **未修后果**：M2 按设计实施必然破坏既有单测或被迫临场偏离设计方案。
- **修改要求**：修订 Decision 6，同时为插入与纯删除两条分支建立尾部一致性判据：
  - `delta >= 0`（插入/替换增容）：仅当 `prev[candidateCap .. prevLen] == next[candidateCap + delta .. nextLen]` 时采用 `candidateCap`；
  - `delta < 0`（删除）：仅当 `candidateCap - delta <= prevLen` 且 `prev[candidateCap - delta .. prevLen] == next[candidateCap .. nextLen]` 时采用 `candidateCap`；
  - 其余情况一律保留 `rawCommonPrefix`。同步核对在 `prev` / `next` 存在尾部变化或滞后光标时不会误截断前导实体。

#### `R1-C2` [CRITICAL] `ChatComposerHandle` 迁移未闭合真实外部调用点，将破坏 `Esc` 不误关话题栏、任务栏「回聊天讨论」聚焦与 Picker 焦点归属判定

- **位置**：`docs/changes/refactor-1246-tiptap-chat-composer/design.md` §关键决策 #5、§接口与数据流
- **证据**：
  1. `src/IM/frontend/src/features/chat/components/message-pane.tsx:354`：
     `if ((mainPickerOpen && event.target === composerRef.current) || (threadPickerOpen && event.target === threadInputRef.current)) return;`
     当 `composerRef` / `threadInputRef` 改为 `ChatComposerHandle`（或包装容器 `HTMLElement`）后，`event.target === ref.current` 恒为 `false`（句柄对象不等于 DOM 节点，且 `contenteditable` 内事件目标可能为子 `<p>` 节点），导致主/话题输入框候选浮层打开时按 `Escape` 直接穿透到 `exitFocusMode()` 或 `closeThread()`，违反 canonical `web-chat-ux.md` 契约。
  2. `src/IM/frontend/src/features/tasks/conversation-tasks-panel.tsx:207-211`：
     `const el = document.querySelector<HTMLTextAreaElement>(".chat-pane-composer textarea"); el.focus(); el.setSelectionRange(next.cursor, next.cursor);`
     该组件未持有 `ChatComposer` ref，迁移移除 `<textarea>` 后该查询必返回 `null`，同会话内从本会话任务面板点击「去聊天讨论 / 回聊天讨论」将静默失去聚焦与末尾光标定位。
  3. `src/IM/frontend/src/features/chat/components/mention-picker.tsx:76-86` 与 `slash-picker.tsx:113-118`：
     现有 `ownerInputRef?: RefObject<HTMLElement | null>` 使用了 `target === owner || active === owner`，且 `mention-picker.tsx:86` 在 `Escape` 分支额外使用 `isEditableTextTarget(target) && target !== owner`。若改为 `ChatComposerHandle` 或容器元素而未将所有 `===` / `!==` 全部替换为 `contains(node)`，编辑区子节点上的按键将被误判为「来自其他输入框」。
  4. `src/IM/frontend/src/features/chat/components/thread-column.tsx:548,719-721` 与 `use-main-composer.ts:97-98,111-112,329-330`：
     分别依赖 `focus({ preventScroll: true })` 及 `input.value.length` + `setSelectionRange(end, end)`。
- **未修后果**：实施后会出现候选面板开着按 `Esc` 误关话题栏、任务栏点讨论不聚焦输入框、或话题/主栏多输入框共存时 Picker 按键归属错乱等高优交互回归。
- **修改要求**：在 Decision 5 与接口清单中明确：
  - 完整定义 `ChatComposerHandle` 接口：`focus(options?: FocusOptions)`、`focusEnd(options?: FocusOptions)`、`contains(node: EventTarget | Node | null): boolean`（以及内部 `.ProseMirror` DOM 访问器），并在 `message-pane.tsx:354`、`MentionPicker`、`SlashPicker`、`use-main-composer.ts`、`thread-column.tsx` 统一改为基于 `ChatComposerHandle`（替换所有 `===`/`!==`/`.value.length`/`setSelectionRange`）；
  - 明确 `conversation-tasks-panel.tsx` 在同会话带入任务标签后的聚焦与末尾光标桥接方式（例如通过 `MessagePane` / context 回调调用 `composerRef.current?.focusEnd()`，或提供具名 DOM/registry 句柄，不再查询 `.chat-pane-composer textarea`）。

#### `R1-C3` [CRITICAL] ProseMirror 换行文档模型自相矛盾，且缺失键位优先级（vs `window` Picker）、外部 HTML 粘贴清洗与文件拖放协作契约

- **位置**：`docs/changes/refactor-1246-tiptap-chat-composer/design.md` §架构总览、§关键决策 #1/#3、§接口与数据流（CSS 与自动增高布局约束）
- **证据**：
  1. **换行模型矛盾**：§架构总览同时列出 `Paragraph + HardBreak`，§CSS 与自动增高布局约束写「多行通过 `HardBreak` 或单段落换行平滑增高」，未裁决规范表示。实际受影响的链路包括：`appendTaskLinkToDraft` 使用 `"\n\n"` 分隔、`matchSlashTrigger` 仅允许整篇草稿开头（而非第 2 行行首）触发 `/`、`MENTION_TRIGGER_RE` 允许任意换行后触发 `@`、`Placeholder` 在多空段落下的显隐，以及未来扩展块级富文本（`heading`/`list`/`codeBlock`）需要 `block+`（`paragraph+`）模型。
  2. **ProseMirror 目标阶段 keymap 与 `window` 冒泡阶段 Picker 冲突**：`MentionPicker`（`mention-picker.tsx:114`）与 `SlashPicker`（`slash-picker.tsx:147`）均绑定 `window` 冒泡阶段 `keydown`，其中 `MentionPicker` 对 `Escape` 检查 `!e.defaultPrevented`（`mention-picker.tsx:82`）。而 ProseMirror 在 `.ProseMirror` 元素（目标阶段）先执行 `handleKeyDown` 及扩展 keymap（默认 `Paragraph` 绑定 `Enter -> splitBlock`）。若设计不明确键位顺序，桌面按 `Enter` 确认候选时会先被 ProseMirror 拆段、或按 `Enter` 提交与 `Shift+Enter` 换行/移动端 `Enter` 换行/`event.repeat` 防重（原 `handleNativeComposerEnter`）冲突、或在 `Escape` 上提前 `preventDefault()` 导致 `MentionPicker` 不响应。
  3. **粘贴与文件拖放边界遗漏**：
     - 决策 3 仅说明纯文本粘贴与内部 `data-crewden-*` HTML 往返，未规定**外部富 HTML 粘贴**（例如从网页、聊天消息气泡或外部文档复制带样式/标签内容粘贴）如何剥离非白名单 HTML、保留纯文本换行并复用 `parseInlineEmojiSegments`（以兑现 canonical `web-chat-ux.md`「粘贴含内置 token 的文本（跳过代码段）自动还原为图形」）。
     - `AttachmentDropzone` 包裹主聊天与话题区处理文件拖放，但 ProseMirror 默认在 `.ProseMirror` 注册 `drop` 监听；未明确 `handleDrop` 在检测到文件载荷时如何与 `AttachmentDropzone` 协同（防止拦截或重复上传）。
- **未修后果**：M1 实施时会在多行草稿往返、`/` 跨行误触发、键盘确认候选拆行、粘贴网页带入脏格式或拖放文件双传/失效上反复返工。
- **修改要求**：在 `design.md` 明确补齐以下三项契约：
  1. 选定唯一规范换行模型（建议标准 `paragraph+` 面向未来富文本块扩展，明确 `Shift+Enter` 与移动端 `Enter` 的节点行为，以及 `serializeDocToSnapshot` / `hydrateSnapshotToDoc` 对 `\n` / `\n\n` 与 `HardBreak`（若保留）的确定性双向规则）；
  2. 明确 `editorProps.handleKeyDown` 与 `MentionPicker` / `SlashPicker` 的事件优先级顺序（含 `isComposing || keyCode === 229`、`event.repeat`、桌面 `Enter`/`Shift+Enter` vs 移动端 `Enter`、`hasSelectableMention`/`hasSelectableSlash` 打开时阻止 ProseMirror 默认 `Enter`/`Tab`/`ArrowUp`/`ArrowDown` 且不破坏 `Escape` 关闭浮层）；
  3. 明确粘贴策略（文件优先走 `pasteComposerFiles` → 含 Crewden 内部片段保留三类原子节点 → 外部粘贴降级为纯文本 `CRLF/CR -> LF` 并经 `parseInlineEmojiSegments` 跳过代码段水合表情）及 `handleDrop` 对文件拖放的放行/去重规则。

#### `R1-W1` [WARNING] `Runbook for Reviewer` 隔离栈命令与端口文件不实，且缺失 `--profile daily`、macOS Desktop WKWebView 启动方式与桌面原生验收操作范围

- **位置**：`docs/changes/refactor-1246-tiptap-chat-composer/design.md` §本次审查安排、§Runbook for Reviewer
- **证据**：
  1. `design.md` §Runbook for Reviewer 健康检查写 `curl -fsS "http://127.0.0.1:${E2E_IM_PORT}/openapi.json" >/dev/null`（端口取自 `.e2e-state.json`）。核实 `scripts/e2e-up.sh:191,352,454` 与 `apps/im-server/src/`：实际端口文件为 **`.e2e-ports.env`**、变量名为 **`IM_PORT`**，健康检查端点为 **`/health`**（仓库无 `.e2e-state.json`、`E2E_IM_PORT` 或 `/openapi.json`）。
  2. `design.md` 启动命令仅写 `./scripts/e2e-up.sh`，未按 `docs/development/frontend-experience.md:30` 与 `docs/development/worktree-runtime.md:62` 指定 `--profile daily --wt <绝对路径>`；默认 profile 仅建 `e2e`/`e2e-peer`/`e2e-global`，不包含 M1 退出标准点名的 `@禅` 与预置群聊。
  3. M1 退出标准及 §本次审查安排均要求真实 **macOS Desktop WKWebView** 实测并通过 `scripts/check_desktop_acceptance.py`，但 Runbook 未给出隔离构建/启动 macOS Desktop（含 `node apps/desktop/tests/file-journey.mjs` 与 `scripts/verify_desktop_file.py`）的命令，也未在设计中显式申报受影响的桌面原生操作范围（至少含 `文件粘贴`、`剪贴板`、`快捷键`，若触及 `handleDrop`/拖放同步覆盖 `拖放`）。
- **未修后果**：实施者与审查者无法直接按 Runbook 复现 `@禅` 群聊与 macOS WKWebView 真实环境，且在 CI 运行 `check_desktop_acceptance.py` 时容易漏报桌面操作项。
- **修改要求**：修正 Runbook 启停/健康检查命令（`./scripts/e2e-up.sh --profile daily --wt <abs-path>`、`source .e2e-ports.env && curl -fsS "http://127.0.0.1:${IM_PORT}/health"`），补充隔离 macOS Desktop WKWebView 驱动与 `apps/desktop/tests/file-journey.mjs` 指引，并在 §本次审查安排明确受影响的桌面操作清单。

#### `R1-W2` [WARNING] `design.md` 存在 3 处仓库文件路径与资源事实不准确

- **位置**：`docs/changes/refactor-1246-tiptap-chat-composer/design.md` §现状分析、§关键决策 #2、§Runbook for Reviewer、§Milestones（`M1`、`M2`）
- **证据**：
  1. `design.md` 3 处引用 `src/IM/ios/Tests/DefaultEmojiCatalogTests.swift`，仓库中实际文件为 `src/IM/ios/Tests/DefaultEmojiTests.swift`（前者不存在）。
  2. `design.md` M1 范围列出 `pnpm-lock.yaml` / `package-lock.json`；经核实 `pnpm-workspace.yaml` 仅含 `apps/*` 与 `packages/*`，`.github/workflows/ci.yml:359,367` 使用 `npm --prefix src/IM/frontend ci` 依赖 `src/IM/frontend/package-lock.json`，不应改动根 `pnpm-lock.yaml`。
  3. Decision 2 写 `InlineEmojiNode` 直接复用「既有图标资源 URL」；经核实 `src/IM/frontend/src/features/chat/emoji/emoji-art.tsx:11-26` 实际是从 `src/IM/shared/default-emoji-svgs.json` 经私有函数 `toSvgDataUri` 生成 `data:image/svg+xml;utf8,...` Data URI，需显式导出/复用该 Data URI helper。
- **未修后果**：下游 M1/M2 worker 易改错 lockfile、新建重复测试文件或误找静态资源路径。
- **修改要求**：将上述 3 处引用修正为仓库实际路径与机制。

---

### Recommendations

- **`R1-R1`（无障碍、移动端软键盘与单行基线对齐）**：在 `design.md` 补充 `editorProps.attributes` 映射（`role="textbox"`、`aria-multiline="true"`、`aria-label`、`title`、`enterkeyhint={isMobile ? "enter" : undefined}`、`aria-disabled`）与 `editor.setEditable(!disabled)`，保证无障碍语义、移动端回车换行键提示及既有测试选择器兼容；CSS 侧明确移除 `global.css:7980` 的 `.chat-composer-highlight-mirror`（保留 `[contenteditable="true"]` 的移动端 `16px` 防缩放）并确保 `InlineEmojiNode` 与 `TaskLinkNode` 插入不引起单行高度跳动。
- **`R1-R2`（`echoDigest` 计算边界与纯表情草稿判定）**：明确 `echoDigest` 仅基于文档序列化字段 `(draft, draftMentions, draftTaskLinks, draftEmojis)` 并随 `draftScopeKey` 重置，避免 `uploads`/`pending`/`replyTo`/`slashDismissed` 更新触发 `setContent` 干扰 IME；同时顺手核对 `use-main-composer.ts` 的 `composerBlocksCooperationStart`（目前 `snap.draft.trim()` 对仅含 `\u3000` 的纯表情草稿会返回 `false`，可按 `hasDraftTextOrEmoji` 保持一致）。
- **`R1-R3`（关键旅程录屏保存路径与桌面端录制方式）**：按 `docs/development/journey-recording.md` 补注录屏保存目录（`~/.cache/nano-evidence/journeys/refactor-1246-tiptap-chat-composer/`）及说明：macOS Desktop WKWebView 原生拼音 IME 组合过程须使用 macOS 窗口录屏而非仅以 Chromium Playwright 代替。


### Author Resolutions (Round 1)

- **`R1-C1`** — `accepted`: 经核实 `ComposerTaskLinkTests.swift:279-289` Repro B（`delta = -1, cursor = 0`）确实会被仅限 `delta >= 0` 的守卫打断。已修订 `design.md` §关键决策 #6 与 M2，补齐 `delta >= 0`（插入）与 `delta < 0`（删除）双向尾部一致性校验，数学上同时保留 Repro A / Repro B 并杜绝滞后光标吞掉前导实体。
- **`R1-C2`** — `accepted`: 经核实 `message-pane.tsx:354`、`conversation-tasks-panel.tsx:207`、`mention-picker.tsx:76-86`、`slash-picker.tsx:113-118`、`thread-column.tsx` 与 `use-main-composer.ts` 的全部外部 DOM/ref 依赖。已修订 `design.md` §关键决策 #5 与 §接口与数据流，明确 `ChatComposerHandle` 完整接口、全量 `contains` 替换及 `composer-focus-registry.ts` 同会话任务栏聚焦桥接。
- **`R1-C3`** — `accepted`: 经核实 `slash-picker.tsx`、`mention-picker.tsx` 与 `attachment-dropzone.tsx` 的事件相位与交互契约。已修订 `design.md` §关键决策 #1/#3 与 §架构总览，确立唯一规范 `paragraph+` 换行模型（本期不引入 `HardBreak`）、完整 `handleKeyDown` vs `window` Picker 键位优先级（含 `Escape` 不抢占与 `event.repeat` 防重）、外部富 HTML 清洗并复用 `parseInlineEmojiSegments` 跳过代码段，以及 `handleDrop` 与 `AttachmentDropzone` 的文件拖放去重协同规则。
- **`R1-W1`** — `accepted`: 经核实 `scripts/e2e-up.sh` 与 `docs/development/frontend-experience.md`。已修正 `design.md` §Runbook for Reviewer 为 `--profile daily --wt "$PWD"`、`.e2e-ports.env`、`IM_PORT` 与 `/health`，补充 macOS Desktop WKWebView 隔离构建/启动及 `file-journey.mjs` / `verify_desktop_file.py` 命令，并在 §本次审查安排显式申报桌面原生验收操作范围（`文件粘贴`、`剪贴板`、`快捷键`、`拖放`）。
- **`R1-W2`** — `accepted`: 已将 3 处路径与资源事实修正为 `src/IM/ios/Tests/DefaultEmojiTests.swift`、`src/IM/frontend/package-lock.json`（不触碰根 `pnpm-lock.yaml`）及从 `emoji-art.tsx` 导出 `inlineEmojiDataUri` 复用 `src/IM/shared/default-emoji-svgs.json` SVG Data URI。
- **`R1-R1` / `R1-R2` / `R1-R3`** — `accepted`: 均已并入 `design.md`（`editorProps.attributes` 无障碍与移动端 `enterkeyhint`、CSS `global.css:7980` 清理与行高对齐、`docDigest` 仅依赖文档四元组且对齐 `composerBlocksCooperationStart`、录屏目录 `~/.cache/nano-evidence/journeys/refactor-1246-tiptap-chat-composer/` 与 macOS 原生窗口录屏说明）。


---

## Round 2

### Metadata

- **Reviewer**: independent `change-design-reviewer` (same reviewer continuity from Round 1; includes `frontend-experience-review` design-mode verification)
- **Target**: `docs/changes/refactor-1246-tiptap-chat-composer/design.md` (with Round 1 `Author Resolutions`)
- **review_mode**: `delta`
- **mode_reason**: Round 2 addresses bounded design revisions across Decisions #1/#2/#3/#5/#6, §接口与数据流, §本次审查安排, §Runbook for Reviewer, and §Milestones (including removing `HardBreak` in favor of canonical `paragraph+` and adding `composer-focus-registry.ts`), while `motivation.md`, `specs/im/web-chat-ux.md`, five-platform parity dispositions, and milestone boundaries remain unchanged (`retained_from: Round 1`).
- **started_at**: `2026-12-29T12:18:20+09:00`
- **completed_at**: `2026-12-29T12:20:10+09:00`
- **duration**: `1m50s`

### Verdict

**Approved** (`0 CRITICAL`, `0 WARNING`, `0 Recommendations`).

---

### Coverage 与证据（Delta）

- **未受影响项（`retained_from: Round 1`）**：`motivation.md` 目标与用户验收场景、`specs/im/web-chat-ux.md` delta-spec 锚定与条款保留、五端对齐矩阵处置（`Web: native-sync` / `Desktop (macOS): shared` / `Desktop (Windows): shared` / `iOS: native-sync` / `Node: platform-exempt`）、无需 HTML 原型的边界判断、无一次性部署迁移、以及 `M1`/`M2` 并行边界均未变更，沿用 Round 1 核实证据；`scripts/docs_check.py` 与 `scripts/check_platform_parity.py` 复跑均通过。
- **本轮变化与新增边界核实**：
  - **规范 `paragraph+` 模型（Decision #1）**：移除 `HardBreak`，确立唯一换行表示 `doc -> paragraph+`、`"\n"` 确定性拆分/拼接（空行对应空段落，保障 `appendTaskLinkToDraft` 的 `"\n\n"` 往返）以及第 1 段（`$from.index(0) === 0`）限定 `/` 触发，消除双轨歧义并自然承接未来富文本块级扩展。
  - **键位优先级、粘贴清洗与拖放协同（Decision #3）**：对照 `mention-picker.tsx:82-114`、`slash-picker.tsx:113-147` 与 `attachment-dropzone.tsx:88-115` 复核——`handleKeyDown` 在 `Escape` 放行不 `preventDefault()` 满足 `MentionPicker` `!e.defaultPrevented` 守卫，在可选项 `Arrow`/`Enter`/`Tab` 返回 `true` 阻止 ProseMirror 拆段且不阻断冒泡；外部 HTML 统一经 `text/plain` + `parseInlineEmojiSegments` 剥离脏格式并保留代码段豁免；`handleDrop` 对文件载荷调用 `event.preventDefault()` 且不 `stopPropagation()`，与 `AttachmentDropzone` 的 React 冒泡 `onDrop`（不检查 `defaultPrevented`）无缝配合、避免双传。
  - **外部 Ref / DOM 闭合与 `composer-focus-registry.ts`（Decision #5）**：`ChatComposerHandle`（`focus(options?)`、`focusEnd(options?)`、`contains(node)`、`domElement`）闭合了 `message-pane.tsx:354`、`mention-picker.tsx:76-86`、`slash-picker.tsx:113-118`、`use-main-composer.ts`、`thread-column.tsx` 全部耦合点；新增轻量 `composer-focus-registry.ts` 按 `draftScopeKey` 注册/反注册句柄，以低耦合方式替代 `conversation-tasks-panel.tsx:207` 的硬编码 `.chat-pane-composer textarea`，避免跨多层组件透传 ref。
  - **iOS 双向 `reconcile` 尾部一致性守卫（Decision #6）**：对照 `ComposerTaskLinkTests.swift:260-289` 数学复核，插入（`delta >= 0`）与删除（`delta < 0`）两条尾部全等分支分别精确保留 Repro A 与 Repro B，同时在滞后/组合起点光标场景下拒绝过截断并保留 `rawCommonPrefix`。（注：`ConversationView.swift` 两处 `nextCursor` 实参实际位于 L2284/L2290，不影响方案语义与实施定位。）
  - **Runbook 与桌面原生验收（§本次审查安排、§Runbook for Reviewer）**：核实 `scripts/e2e-up.sh`、`scripts/package-macos-desktop.py`、`apps/desktop/tests/file-journey.mjs`、`scripts/verify_desktop_file.py` 均真实存在；启动与健康检查命令（`--profile daily --wt "$PWD"`、`.e2e-ports.env`、`IM_PORT`、`/health`）及桌面操作范围（`文件粘贴`、`剪贴板`、`快捷键`、`拖放`）完整准确。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` — 补齐 `delta >= 0` 与 `delta < 0` 双向尾部一致性校验 | 已核实 `design.md` Decision #6 与 M2 退出标准：插入分支校验 `prev[candidateCap..prevLen] == next[candidateCap + delta..nextLen]`，删除分支校验 `candidateCap - delta <= prevLen` 且 `prev[candidateCap - delta..prevLen] == next[candidateCap..nextLen]`，对照 `ComposerTaskLinkTests.swift:260-289` Repro A/B 与滞后光标用例均成立。 | `closed` |
| `R1-C2` | `accepted` — 完整定义 `ChatComposerHandle`、全量 `contains` 替换及 `composer-focus-registry.ts` | 已核实 `design.md` Decision #5 与 §接口与数据流：逐项覆盖 `message-pane.tsx:354`、`mention-picker.tsx:76-86`、`slash-picker.tsx:113-118`、`use-main-composer.ts`、`thread-column.tsx` 及 `conversation-tasks-panel.tsx:207`，无遗漏外部 DOM/ref 断口。 | `closed` |
| `R1-C3` | `accepted` — 锁定 `paragraph+` 模型、键位优先级、外部 HTML 清洗与 `handleDrop` 协同 | 已核实 `design.md` Decision #1/#3 及 `attachment-dropzone.tsx:88-115` / `mention-picker.tsx:82-114` / `slash-picker.tsx:113-147`：换行模型、IME/repeat/Picker/`Escape` 键位顺序、外部粘贴剥离+代码段豁免及文件拖放去重均已闭合。 | `closed` |
| `R1-W1` | `accepted` — 修正 Runbook 隔离命令、补全 macOS WKWebView 驱动与桌面操作范围 | 已核实 `design.md` §本次审查安排与 §Runbook for Reviewer：`--profile daily --wt "$PWD"`、`.e2e-ports.env`、`IM_PORT`、`/health`、`scripts/package-macos-desktop.py`、`apps/desktop/tests/file-journey.mjs`、`scripts/verify_desktop_file.py` 及 4 项桌面操作范围均与仓库脚本一致。 | `closed` |
| `R1-W2` | `accepted` — 修正 3 处文件路径与资源引用 | 已核实 `design.md` 全文：`src/IM/ios/Tests/DefaultEmojiTests.swift`、`src/IM/frontend/package-lock.json`（明确不改根 `pnpm-lock.yaml`）、`emoji-art.tsx` 导出 `inlineEmojiDataUri`（底层 `default-emoji-svgs.json`）均与仓库事实一致。 | `closed` |
| `R1-R1` / `R1-R2` / `R1-R3` | `accepted` — 全部采纳并写入 `design.md` | 已核实 `editorProps.attributes` 与 `global.css:7980` 清理、`docDigest` 4-tuple 与 `composerBlocksCooperationStart` 对齐、录屏目录 `~/.cache/nano-evidence/journeys/refactor-1246-tiptap-chat-composer/` 与 macOS 原生窗口录屏说明均已落盘。 | `closed` |

---

### Issues

无。

### Recommendations

无。
