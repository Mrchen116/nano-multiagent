# Design Review: `bugfix-987-web-composer-mention`

## Round 1

### Metadata

- **Reviewer**: independent Gate 2 design reviewer (`change-design-reviewer`, subagent `e9edd998-1aa0-4ca4-b499-add38b572500`)
- **Review Target**: `docs/changes/bugfix-987-web-composer-mention/`（`incident.md`、`design.md`、`specs/im/web-chat-ux.md`）
- **Workspace**: `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-987-web-composer-mention`
- **review_mode**: `full`
- **mode_reason**: Round 1 首轮设计审查，按流程完整核对现状断言、设计决定、用户约束、架构边界、五端对齐矩阵、delta-spec、本次审查安排/录屏计划、Runbook 与 Milestone。
- **started_at**: `2026-12-16T12:36:30+09:00`
- **completed_at**: `2026-12-16T12:42:37+09:00`
- **duration**: `6m 7s`

### Verdict

**Issues Found** (`0 CRITICAL / 5 WARNING`)

### Coverage 与证据

- **现状断言与真实组装入口核对**：已对照工作区内真实生产入口核实：
  - `src/IM/frontend/src/features/chat/chat-workspace-page.tsx`（L725-769 组装 `mentionCandidates` 且未排除 `selfUserId`；L2242-2333 是生产唯一 `<MessagePane>` 装配入口，按 `key={messages:${displayConversation.id}}` 切换会话）
  - `src/IM/frontend/src/features/chat/components/chat-composer.tsx`（L23-41 正则高亮镜像层；L112-122 `MENTION_RE.exec(draft)` 锚定末尾且 `mentionVisible` 混用空态展示与 `Enter` 拦截；L160-178 `handleSlashSelect` 写入无区间 `DraftMention`；L180-197 截断光标后正文；L199-217 键盘处理）
  - `src/IM/frontend/src/features/chat/components/mention-picker.tsx`（L30-33 仅前缀匹配 `display_name`；L44-79 缺少 `!e.shiftKey`、`Tab`、`keyCode === 229`、`scrollIntoView` 与无障碍角色；L94-103 空态）
  - `src/IM/frontend/src/features/chat/components/mention-parser.ts`（L82-106 `DraftMention`、`MENTION_RE`、`indexOf` 顺序替换）
  - `src/IM/frontend/src/features/chat/components/message-pane.tsx`（L453-483 `insertMention` 与 `draftSeed`；L744-787 `commit`；L1344 话题 `Escape` 分层；L1617 主 `<ChatComposer>`）与 `thread-column.tsx`（L653-694 `send`；L1010 话题 `<ChatComposer>`）
  - `src/IM/frontend/src/features/chat/components/composer-draft-store.ts`（L23-27 `ComposerDraftMention`；L122-181 Desktop `sessionStorage` 持久化）及 `optimistic-send-bubble.tsx`（L257-273 `useOptimisticReedit`）与 `optimistic-send-store.ts`（L347-358, 600-610, 675-688）
  - `src/IM/frontend/src/features/chat/components/slash-picker.tsx`、`composer-controls.tsx`、`remark-mention.ts`、`src/IM/ios/NanoIM/Features/Chat/ChatText.swift`（L66-79, L117-134）及 `apps/im-server/src/messaging.ts`（L265-272 全局 `matchAll` 解析 `<mention/>`）
  - 现有测试与样式：`thread-chat-parity.test.tsx`（L129-134）、`mention-picker.test.tsx`、`message-pane.test.tsx`（L802-845, L1743-1780）、`src/IM/frontend/src/styles/global.css`（L1920-2015, L2933-3012）。
- **设计决定与用户约束**：保留 `<textarea>` + 透明镜像层并升级 `DraftMention` 为可选 `[start, end)` 区间、排除邮箱前导 `(?<![A-Za-z0-9._%+-])` 且兼容半角 `@`/全角 `＠`（符合 `incident.md` Q1/Q2 澄清结论）、镜像层仅渲染真实绑定区间、发送前统一 `trimDraftWithMentions` 再重建与入队，总体方向扎实且与 `AGENTS.md` / `SPEC.md` 边界一致；但在受控光标同步、空候选态按键分流、边界编辑/回退校验上存在 3 处需收口的缺口（见 `R1-W1`、`R1-W2`、`R1-W3`）。
- **架构判断（职责、依赖方向与复用）**：
  - 将光标触发、区间解析/调和、整块退格与候选搜索排序集中到纯函数模块 `composer-mentions.ts` 作为单一事实源，供 `ChatComposer`、`MentionPicker`、`mention-parser.ts`、`MessagePane`、`ThreadColumn` 共享，职责清晰且无多余抽象层；继续保持主聊天框与话题框共用 `ChatComposer`，不引入 `contenteditable` 或 DSH/后端协议改动，维护与回归代价最低。
  - 正确复用了 `SlashPicker` 的键盘/无障碍范式、`composer-controls.tsx` 的 WebKit `keyCode === 229` 经验、iOS `ChatText.swift` 的邮箱边界与防双空格策略，以及 `feat-982` 已补齐的 `MentionCandidate.username` / `agent_id` 字段。
  - 依赖方向上需留意 `mention-parser.ts` 与 `composer-mentions.ts` 的类型定义位置以避免双向依赖（见 `R1-R2`）。
- **五端对齐矩阵、自动化脚本与原型/审查/录屏/Runbook**：
  - `./scripts/docs-check` 通过（254 maintained Markdown sources, 77 required routes）；`python3 scripts/check_platform_parity.py --changed-files src/IM/frontend/src/features/chat/components/chat-composer.tsx docs/changes/bugfix-987-web-composer-mention/design.md` 通过；改动不命中 `scripts/ci_change_scope.py` 的 `JOURNEYS`。
  - 原型边界判断成立：本次不引入新面板或信息架构变更，复用既有样式，免做 `prototype.html` 符合原型判断边界；后端协议与模型可见输入不变，无 Agent Context 影响，不需要 `agent-context-review`。
  - 本次审查安排（`change-code-review` + `frontend-experience-review` + `product-journey-review`，共享隔离 worktree IM 与真实 Chromium 浏览器）与关键旅程录屏计划（Web 桌面 1440×900 Playwright 录屏至 `~/.cache/nano-evidence/journeys/bugfix-987-web-composer-mention/`）与用户可见影响相称。
  - Runbook 中 IM 健康检查 URL `/api/health` 与真实路由 `/health` 不一致（见 `R1-W5`）。
- **Delta-spec 与 Milestone**：
  - `specs/im/web-chat-ux.md` 正确锚定 `docs/specs/im/web-chat-ux.md`，`MODIFIED` 保留既有身份展示保证，`ADDED` 覆盖光标触发、真高亮、退格与重排发送；但 `MODIFIED` 中键盘 `Enter`/`Tab` 条款未限定桌面端，与 canonical spec 既有的「手机输入框按换行键不选取候选」条款冲突（见 `R1-W4`）。
  - Milestone M1 单组无并行冲突，退出标准区分 `[reviewer]` 与 `[worker]` 且覆盖 13 条 Scenario。

### 历史问题闭环

无（Round 1 首轮审查）。

### Issues

#### `R1-W1`（WARNING）：`ChatComposer` 受控光标状态在外部草稿变更、会话恢复与 `handleSlashSelect` 路径下的同步契约未闭合

- **位置**：`design.md` `## 现状分析`（L15, L18）、`## 关键决策`（决策 2、决策 6）、`## 接口与数据流`（L113-150）。
- **证据**：
  1. `ChatComposer` 是受控组件，本方案将 `@` 触发改为依赖组件内追踪的折叠光标位置（`selectionStart`/`selectionEnd`），但真实生产代码存在 5 条绕过 `ChatComposer.onChange` 直接写入 `draft` / `draftMentions` 的路径：
     - **切回会话恢复草稿**：`docs/specs/im/web-chat-ux.md:279` 规定切换会话须保留「仍开着的 `@mention` / slash 状态」。当 `ChatComposer` 首次挂载或 `draftScopeKey` 切换并收到既有草稿（如 `"@Al"`）时，若本地光标 state 初始化为 `0`（而非 `draft.length`），`matchMentionTrigger` 将返回 `null`，导致切回会话时 `@mention` 选择器不再恢复。
     - **快捷 `@提及`**：`message-pane.tsx:453-467` 的 `insertMention` 直接写 `composerStore` 后在 `requestAnimationFrame` 调用 `setSelectionRange(nextDraft.length, nextDraft.length)`（不触发 `onChange`，且在 jsdom 及部分浏览器中程序性 `setSelectionRange` 不保证触发 `onSelect`）。
     - **失败重编**：`optimistic-send-bubble.tsx:257-273` 的 `useOptimisticReedit` 直接将 `displayDraft` + `draftMentions` 写回 store，随后仅 `requestAnimationFrame(focusInput)`，不更新光标 state。
     - **发送清框与 `draftSeed`**：`message-pane.tsx:473, 777` 与 `thread-column.tsx:679` 直接将 `draft` 置空或替换为 seed 文本，若组件本地光标仍停留在旧偏移量，下一轮渲染会越界或错位。
     - **群聊 `/effort` 命令选择**：`chat-composer.tsx:160-178` 的 `handleSlashSelect` 在群聊选择带 `targetAgentId` 的命令时会写入 `@${target.display_name} /effort ` 和一条 `DraftMention`（目前未带 `start: 0, end: label.length`，也未同步光标 state 与 `mirrorRef.scrollTop`）。
- **未修后果**：下游实施时极易在切回会话、快捷 `@提及`、失败重编或发送清框后出现本地光标 state 与受控 `draft` 失步，引发已打开 `@mention` 状态丢失、误弹出/不弹出选择器，或群聊 `/effort` 提及缺少精确区间。请在 `design.md` 中明确受控 `draft` / `draftScopeKey` 外部变更时的光标初始值、夹紧/同步规则（默认落到 `draft.length` 或与 `inputRef` 同步）以及 `handleSlashSelect` 同步写入 `[0, label.length)` 区间与滚动同步。

#### `R1-W2`（WARNING）：空候选态（`mentionCandidates.length === 0`）下的 `Enter` / `Tab` / `Escape` 分流契约在 `design.md` 中缺失

- **位置**：`design.md` `## 关键决策`、`## 接口与数据流`；对照 `incident.md` 现象 5.3 / Scenario 12 与真实源码 `chat-composer.tsx:117-122, 201-216`、`mention-picker.tsx:41, 64-75, 94-103`。
- **证据**：
  1. `incident.md` 现象 5.3 与 Scenario 12 明确要求修复「无可提及成员的群聊中输入 `@` 显示空态后按 `Enter` 卡在插入换行、既不关闭也不发送」的缺陷；且本 unit 新增「排除 `selfUserId`」后，仅含本人的群聊都会真实命中 `mentionCandidates.length === 0`。
  2. 当前真实根因在 `chat-composer.tsx:117-122` 与 `212-216`：`mentionVisible` 在 `mentionCandidates.length === 0` 时为 `true`，导致 `handleKeyDown` 在 L213 `if (mentionVisible) return;` 直接放行给 `<textarea>` 插入换行，而 `mention-picker.tsx:64` 又因 `filtered.length === 0` 提前 `return` 不处理 `Enter`。
  3. `design.md` 在 7 条关键决策、纯函数契约与时序图中完全未交代空候选态的显示条件与按键状态机（即必须区分 `mentionVisible`——控制空态浮层渲染、`onPickerOpenChange` 与 `Esc` 关闭——与 `hasSelectableMention` / `filteredCandidates.length > 0`——仅此时由 `MentionPicker` 拦截桌面 `Enter`/`Tab` 确认，空态按桌面 `Enter` 应走常规 `e.preventDefault(); onSubmit(false)` 发送，按 `Tab` 不拦截或安全放行；同时明确空态在输入非空 query 时是否仍展示空态提示）。
- **未修后果**：实施者可能误把空态浮层整体移除（改变既有空态提示与 `Esc` 分层），或漏拆 `mentionVisible` 与 `hasSelectableMention` 导致 Scenario 12 未修复。

#### `R1-W3`（WARNING）：`resolveMentionSpans` 回退匹配与 `reconcileDraftMentions` 紧邻边界编辑规则不完整，仍存在前缀串人与边界伪高亮漏洞

- **位置**：`design.md` `## 关键决策`（决策 1 L66、决策 3 L73）与 `## 接口与数据流`（`resolveMentionSpans` L111-112、`reconcileDraftMentions` L115-116）；对照 `src/IM/ios/NanoIM/Features/Chat/ChatText.swift:72`。
- **证据**：
  1. **决策 1 与函数契约内部不一致（缺右侧词边界）**：`design.md` L66 明确写无区间旧条目按「长标签优先 + **词边界校验** + 不重叠」回退定位，但 L112 的 `resolveMentionSpans` 契约仅写了「长标签优先 + **非邮箱前导边界**回退匹配」，遗漏了右侧词边界校验（对照 iOS `ChatText.swift:72` 的 `(?=\s|$|[\p{P}\p{S}])`）。若旧快照或外部夹具含无区间 `{ label: "@Al" }` 而正文为纯文本 `@Alice`，仅校验前导边界仍会把 `@Alice` 的前 3 字符错配成 `@Al`，发送后破坏为 `<mention .../>ice`。
  2. **`reconcileDraftMentions` 未约束紧贴边界的插入语义**：L116 仅定义「编辑区之前的区间不变，编辑区之后的区间整体平移 `delta`，与编辑区重叠的区间立即解除绑定」。当光标恰好位于已绑定 `@Alice`（`[0, 6)`）的左边界 `0` 插入 `foo` 形成 `foo@Alice`（`prevEditStart=0, prevEditEnd=0`，按 `m.start >= prevEditEnd` 会平移为 `[3, 9)`），或在删除尾空格后于右边界 `6` 插入 `s` 形成 `@Alices`（按 `m.end <= prevEditStart` 会保留 `[0, 6)`）时，`foo@Alice` 或 `@Alices` 都会残留半截蓝色高亮并在发送时误产出 `<mention/>`（而中文/标点紧贴如 `你好@Alice`、`@Alice，` 仍应保留绑定）。
- **未修后果**：旧草稿回退仍可能前缀吞字，紧邻边界补字/粘贴邮箱前缀仍会出现假高亮并违背「输入框高亮与发送结果严格一致」的核心验收目标。请在 `design.md` 中补齐 `resolveMentionSpans` 回退的右边界校验（对齐 iOS 规则）以及 `reconcileDraftMentions` 平移后对新前导/紧随词边界的失效判定（例如前导变为 `[A-Za-z0-9._%+-]` 或紧随变为 ASCII 词字符时立即解除绑定）。

#### `R1-W4`（WARNING）：Delta-spec 新增键盘确认条款未限定桌面端边界，与 canonical spec 既有的「手机换行键不选取候选」契约冲突

- **位置**：`docs/changes/bugfix-987-web-composer-mention/specs/im/web-chat-ux.md:11-16`；对照 `docs/specs/im/web-chat-ux.md:400, 717-725` 及既有回归测试 `src/IM/frontend/src/features/chat/components/message-pane.test.tsx:836-845`。
- **证据**：
  1. Canonical spec `docs/specs/im/web-chat-ux.md:721-724` 已明确契约：「**WHEN** 用户在手机输入框按换行键，包括提及或斜杠前缀正在显示候选时 → **THEN** 输入框保留多行草稿，不自动发送或选取候选；候选仍可点击选取」，并由 `message-pane.test.tsx:836`（`keeps mobile Enter as newline while mention candidates are open`）自动守护。
  2. 本次 delta-spec 的 `MODIFIED` Requirement（L15）写成无条件的「`Enter` 与 `Tab` 确认选中当前高亮成员，`Shift+Enter` 保持输入框换行」，未限定为桌面键盘（也未声明保留移动端键盘换行语义），直接改变了既有条款的适用条件。
  3. 同步需在 `design.md` 中明确 `MentionPicker` 监听 `Tab` / `Enter` 时须同时排除 `e.shiftKey`（避免 `Shift+Tab` 反向切换焦点被吞）与 `e.metaKey`/`e.ctrlKey`/`e.altKey`，并保持 `ChatComposer` 中 `handleNativeComposerEnter(e, isMobile)` 对移动端 `Enter` 的先行放行语义不被破坏。
- **未修后果**：归并至 `docs/specs/im/web-chat-ux.md` 后，同一 canonical spec 内出现两条相互矛盾的 `Enter` 选取条款，后续实施或验收可能误判移动端换行行为为回归或破坏移动端多行编辑。

#### `R1-W5`（WARNING）：`Runbook for Reviewer` 中的 IM 健康检查端点 `/api/health` 不存在

- **位置**：`design.md` `## Runbook for Reviewer`（L192）。
- **证据**：
  - `design.md:192` 的健康检查命令写为：`source .e2e-ports.env && curl -fsS "$IM_URL/api/health"`。
  - 核查真实服务定义：`packages/product-contracts/src/im-service-http.ts:25-26` 与 `apps/im-server/src/server.ts:664-665` 注册的健康检查路径为 `/health` 和 `/healthz`；`scripts/e2e-up.sh:352` 使用 `http://127.0.0.1:$IM_PORT/health`（`docs/development/worktree-runtime.md:121` 使用 `$IM_URL/openapi.json`）。仓库中不存在 `/api/health` 路由。
- **未修后果**：独立审查者直接执行 Runbook 健康检查命令会得到 404 或 SPA HTML 响应而非 JSON 健康检查，导致验收前准备命令失效。请更正为 `source .e2e-ports.env && curl -fsS "$IM_URL/health"`。

### Recommendations

- **`R1-R1`（`role="option"` 对既有测试查询的影响提前提示）**：`MentionPicker` 复用 `SlashPicker` 的 `role="listbox"` + `<button role="option">` 无障碍语义后，`<button>` 的隐式角色会变为 `option`，除 `design.md` 风险 1 已列出的 `thread-chat-parity.test.tsx:130` 外，`mention-picker.test.tsx`（L19-28, L42）与 `message-pane.test.tsx`（L1747-1780）中多处 `getByRole("button", { name: /Planner/ })` 也需同步改为 `option`（或可访问名查询）。建议在风险 1 中一并列出，减少实施阶段意外测试失败排查。
- **`R1-R2`（理顺 `composer-mentions.ts` 与 `mention-parser.ts` 的单向依赖）**：当前架构图中 `mention-parser.ts` 调用 `composer-mentions.ts` 的 `resolveMentionSpans`，而 `composer-mentions.ts` 又依赖 `DraftMention` 类型。建议将 `DraftMention` 定义下沉到 `composer-mentions.ts` 并由 `mention-parser.ts` 重导出，保持完全单向的模块依赖图。
- **`R1-R3`（在 Runbook 中补充 `--profile daily` 测试群造数提示）**：`config/e2e/daily/team.yaml` 默认仅预置主人 `nano` 与 3 位助手，尚不足以在真实浏览器直接验证“超过单屏可视高度（`max-height: 220px`）键盘滚动”“真人 `@username` 搜索”“前缀包含/同名成员重排”“无可提及成员空态”。建议在 Runbook 的“Review 驱动方式”中补充一句具体提示（例如新建 1 个仅含本人的空群 + 1 个含带空格/同名/前缀包含/超过 6 名成员的群聊），降低 Gate 4 实测准备成本。

### Author Resolutions

- **`R1-W1`**: `accepted` — 在 `design.md` 关键决策 2 补齐「受控光标同步契约」，覆盖全部 5 条外部草稿写入路径（挂载/切会话默认落到 `draft.length` 保住已开 `@mention` 恢复、外部草稿变更夹紧/同步选区与 `mirrorRef.scrollTop`、`handleSlashSelect` 与 `insertMention` 写入精确 `[start, end)` 区间）。
- **`R1-W2`**: `accepted` — 在 `design.md` 关键决策 6 显式拆分 `mentionVisible` 与 `hasSelectableMention`，明确空候选态（含排除本人后的单人群聊）保留空态提示与 `Esc` 关闭，但桌面按 `Enter` 正常提交、`Tab` 不拦截。
- **`R1-W3`**: `accepted` — 在 `design.md` 决策 1、决策 3 与核心纯函数契约补齐：`resolveMentionSpans` 旧条目回退增加右侧词边界 `(?=\s|$|[\p{P}\p{S}])`（对齐 iOS）；`reconcileDraftMentions` 对保留/平移后的区间复核前导非 `[A-Za-z0-9._%+-]` 且紧随非 ASCII 词字符 `[A-Za-z0-9_]`，即时解除 `foo@Alice` / `@Alices` 绑定。
- **`R1-W4`**: `accepted` — 修订 `specs/im/web-chat-ux.md` 的 `MODIFIED` Requirement，将 `Enter`/`Tab` 确认限定为桌面端纯按键（不含 `Shift` 等修饰键）并显式保留手机端换行不选候选契约；同步在 `design.md` 决策 6 注明排除修饰键并保持 `handleNativeComposerEnter(e, isMobile)` 优先放行。
- **`R1-W5`**: `accepted` — 已将 `design.md` Runbook 健康检查修正为 `source .e2e-ports.env && curl -fsS "$IM_URL/health"`。
- **`R1-R1`**: `accepted` — 在 `design.md` 风险 1 补充 `role="option"` 对 `mention-picker.test.tsx` 与 `message-pane.test.tsx` 的同步调整提示。
- **`R1-R2`**: `accepted` — 将 `DraftMention` 定义下沉至 `composer-mentions.ts` 并由 `mention-parser.ts` 重导出，保持完全单向模块依赖。
- **`R1-R3`**: `accepted` — 在 `design.md` Runbook 的 Review 驱动方式中补充了隔离测试群（单人空群 + 超 6 人含带空格/同名/前缀包含/真人 `@username` 群 + 私聊）的造数提示。


## Round 2

### Metadata

- **Reviewer**: independent Gate 2 design reviewer (`change-design-reviewer`, subagent `e9edd998-1aa0-4ca4-b499-add38b572500`)
- **Review Target**: `docs/changes/bugfix-987-web-composer-mention/`（`design.md`、`specs/im/web-chat-ux.md`、`design-review.md`）
- **Workspace**: `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-987-web-composer-mention`
- **review_mode**: `delta`
- **mode_reason**: 本轮修订均为有界局部设计补齐（受控光标同步契约、空候选态按键分流、边界编辑/回退校验、delta-spec 桌面/移动端限定、`DraftMention` 单向依赖下沉与 Runbook 修正），未变更 `incident.md`、核心架构路线、五端对齐矩阵、审查/录屏安排或 Milestone 范围，因此采用 `delta` 模式核验所有变更段、波及面与历史问题闭环，未变动面沿用 Round 1 证据。
- **started_at**: `2026-12-16T12:44:58+09:00`
- **completed_at**: `2026-12-16T12:45:22+09:00`
- **duration**: `24s`

### Verdict

**Approved** (`0 CRITICAL / 0 WARNING`)

### Coverage 与证据

- **本轮变更与波及范围核对**：
  - `design.md` `## 现状分析`（L13-14）、`## 架构总览`（L53-55）、`## 接口与数据流`（L102）：`DraftMention` 已下沉至底层纯模块 `composer-mentions.ts` 并由 `mention-parser.ts` 重导出，消除双向 import，单向依赖闭合。
  - `design.md` 关键决策 1/2/3/6（L64-93）与纯函数契约（L120-125）：核实受控光标同步契约（5 条外部写入路径 + 挂载/切会话默认 `draft.length` + `handleSlashSelect` 区间写入）、`mentionVisible` 与 `hasSelectableMention` 拆分及空候选态按键分流、`resolveMentionSpans` 右侧词边界 `(?=\s|$|[\p{P}\p{S}])` 与 `reconcileDraftMentions` 前导/紧随词边界复核，逻辑自洽且未引入新冲突。
  - `specs/im/web-chat-ux.md`（L15-16）：`MODIFIED` 场景已将纯 `Enter`/`Tab` 确认限定为桌面端（排除 `Shift` 等修饰键），并显式保留手机端换行不选候选、点选确认的契约，与 canonical spec `docs/specs/im/web-chat-ux.md:400, 717-725` 完全兼容。
  - `design.md` `## 风险与回退`（L188-190）与 `## Runbook for Reviewer`（L203, L207）：已补充 `role="option"` 影响清单、将健康检查更正为 `curl -fsS "$IM_URL/health"`，并补充隔离测试群造数提示。
  - 自动化核验：`./scripts/docs-check`（254 maintained Markdown sources, 77 required routes）与 `python3 scripts/check_platform_parity.py --changed-files src/IM/frontend/src/features/chat/components/chat-composer.tsx docs/changes/bugfix-987-web-composer-mention/design.md` 均通过。
- **未受影响项沿用**：`retained_from: Round 1` — `incident.md` 13 条验收 Scenario、核心 `<textarea>` + 区间追踪架构与 `AGENTS.md` / `SPEC.md` 边界、五端对齐矩阵、原型边界与无 Agent Context 影响判断、本次审查安排（`change-code-review` + `frontend-experience-review` + `product-journey-review`）、关键旅程录屏计划与 Milestone M1 范围及退出标准均未变动，Round 1 核查证据继续有效。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-W1` | `accepted` | `design.md:72-75` 明确了首次挂载/`draftScopeKey` 切换默认落 `draft.length`、5 条外部写入路径的聚焦/夹紧同步及 `mirrorRef.scrollTop` 同步，并将 `handleSlashSelect`（`[0, label.length)`）与 `insertMention` 纳入精确区间写入。 | `closed` |
| `R1-W2` | `accepted` | `design.md:87-91` 明确拆分 `mentionVisible`（空态渲染、`onPickerOpenChange`、`Escape` 关闭）与 `hasSelectableMention`（仅存在可选候选且非移动端时拦截桌面纯 `Enter`/`Tab`），空候选态桌面按 `Enter` 走 `onSubmit(false)`、`Tab` 不拦截。 | `closed` |
| `R1-W3` | `accepted` | `design.md:67, 78, 121, 125` 对齐了 `resolveMentionSpans` 回退的左右词边界（前导非 `[A-Za-z0-9._%+-]`，右侧 `(?=\s|$|[\p{P}\p{S}])`），并要求 `reconcileDraftMentions` 对保留/平移后的区间复核前导非 `[A-Za-z0-9._%+-]` 且紧随非 `[A-Za-z0-9_]`，消除 `foo@Alice` / `@Alices` 伪绑定与旧草稿前缀吞字。 | `closed` |
| `R1-W4` | `accepted` | `specs/im/web-chat-ux.md:15-16` 与 `design.md:90` 将纯 `Enter`/`Tab` 确认限定于桌面端键盘且排除 `Shift`/`Meta`/`Ctrl`/`Alt` 修饰键，并显式保留手机端 `Enter` 换行不选候选（由 `handleNativeComposerEnter(e, isMobile)` 优先放行），与 canonical spec 无冲突。 | `closed` |
| `R1-W5` | `accepted` | `design.md:203` 已将健康检查修正为 `source .e2e-ports.env && curl -fsS "$IM_URL/health"`，与 `packages/product-contracts/src/im-service-http.ts:25` 及 `scripts/e2e-up.sh:352` 一致。 | `closed` |
| `R1-R1` / `R1-R2` / `R1-R3` | `accepted` | 分别已落实至 `design.md:188-190`、`design.md:13-14, 53-55, 102`、`design.md:207`，无新增副作用。 | `closed` |

### Issues

无。

### Recommendations

无。
