# Design Review: bugfix-992-web-mobile-chat-ux-fixes

## Round 1

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`antigravity` subagent, `change-design-reviewer` + `frontend-experience-review` Design Mode)
- **target**: `.worktrees/bugfix-992-web-mobile-chat-ux-fixes/docs/changes/bugfix-992-web-mobile-chat-ux-fixes/`（`incident.md`、`design.md`、`specs/im/web-chat-ux.md`、`milestones/M1-web-mobile-ux-fixes/.gitkeep`，基于 `origin/develop`）
- **review_mode**: `full`
- **mode_reason**: 首轮 Gate 2 独立审查，对照 worktree 真实源码与既有单测逐项核查全部 16 项修复方案的接口、状态机、边界条件、样式布局、架构依赖、五端对齐矩阵、delta-spec 与审查安排。
- **started_at**: `2026-12-16T17:04:31+09:00`
- **completed_at**: `2026-12-16T17:12:40+09:00`
- **duration**: `8m 9s`

### Verdict

**Issues Found (`Changes Requested`)** — **3 CRITICAL / 4 WARNING**（另有 3 项非阻塞 Recommendations）

### Coverage 与证据

1. **输入与 Slash / 失败重编（Items 1, 4, 11, 13, 14）**：
   - 核实 `apps/node/src/capabilities.ts:137-143` 确已上报 `new`/`stop`/`compact`，`slash-candidates.ts:290-295` 未按名称去重；`filterSlashCandidates` 内以 `BUILT_IN_SLASH_NAMES` 过滤 `scopedDynamic` 可覆盖全部调用方，不破坏 `buildSlashCommands` 既有行为。
   - 核实 `slash-candidates.ts:155-234`、`chat-composer.tsx:189-231, 291-362` 与 `chat-workspace-page.tsx:780-785`：`matchSlashTrigger` 向光标后扫描 `/^[^\s/]*/` 扩展 token 尾边界、收集前导 bound mentions 的 `leadingAgentIds`、`handleSlashSelect` 固定 `replaceStart = match.start` 保留全部前导 `@`、`directControlCommand` 复用 `matchSlashTrigger` 兼容 `@Agent /stop`、`buildSlashCommands`/`buildSlashSkills` 记录 `agentIds` 并在 `chat-workspace-page.tsx:782` 透传 `agentId`，整体方向成立（需注意 `filterSlashCandidates` 对 `skills` 的过滤须位于 `if (skillMode) return matchedSkills` 之前，及更新受字段扩充影响的既有 `toEqual` 单测，见 `R1-R2`/`R1-R3`）。
   - 核实 `optimistic-send-bubble.tsx:275-288` 与主会话/话题双入口（`message-pane.tsx:819`、`thread-column.tsx:712`）：`handleReedit` 补充 `Boolean(current.replyTo)` 同时覆盖主时间线与话题列，边界闭合。
   - 核实 `chat-composer.tsx:527-554`、`mention-picker.tsx:105-116, 134-136` 与 `global.css:1984-1993, 3008-3029`：发现 `.chat-slash-anchor` 绝对定位包装会改变 `.chat-slash-picker` 包含块并引发 `pointer-events` 陷阱，已有 `MentionPicker` 无包装 `div` 模式可直接复用（见 `R1-W2`）。
   - 核实 `composer-controls.tsx:38-49`：`useComposerHeight` 加 `ResizeObserver` 须按 `clientWidth` 变化门控以防高度自改引发观察循环（见 `R1-W3`）。

2. **Mobile 话题菜单、焦点恢复、历史上下文回底与窄屏胶囊（Items 2, 3, 8, 9, 10）**：
   - 核实 `message-pane.tsx:1828-2030`、`global.css:1357-1435, 2223-2234, 2356-2378, 7214-7239`：`copyNotice`（`position: fixed; z-index: 100`）、`forwardBanner`（`.chat-forward-toast`，`position: fixed; z-index: 85`）、`ForwardMessageModal`（Radix `Dialog.Portal`）、`ContextMenu`（`.chat-message-menu`，`position: fixed; z-index: 80`）移出 `.chat-pane-main` 成为 `<section className="chat-pane">` 直接子级后，既脱离 `@media (max-width: 767px) { .chat-pane--with-thread > .chat-pane-main { display: none; } }`，也不改变 `.chat-pane--with-thread` 的 flex 排版；另核实 `IdentityCardPopover`（`identity-card-popover.tsx:4`）已通过 `createPortal` 挂载至 `document.body`，不受影响。
   - 核实 `message-pane.tsx:554-565, 744-749, 1902-1919` 与 `thread-column.tsx:469-471, 757-771`：`closeActionSurface` 仅在 `reason !== "branch"` 恢复原触发点焦点且 `onOpenThread` 改为 `closeActionSurface("branch")`，可根治「回复」「回复话题」焦点被抢回气泡的问题（`openForwardModal` 建议一并收口，见 `R1-R1`）。
   - 核实 `message-pane.tsx:909-987, 1014-1031, 1597-1601, 1763-1790` 与既有单测 `sidebar-nav-and-scroll.test.tsx:197-318`：发现历史上下文 `onExitContext` 遗漏同步 `.chat-pane-messages-stage--has-scroll-bottom`、平滑滚动状态机未覆盖 jsdom 既有断言（中间帧隐藏胶囊且 `unseenWhileScrolledUp === 1`）以及缺监听/定时器回收机制（见 `R1-W1`）。
   - 核实 `thread-unread-jump-pill.tsx:19-232` 与 `thread-unread-navigation.test.tsx:154-209`：关闭记忆改为 `{ conversationId, rootIds: Set<string> }`、无未读时清空，既修复旧未读清零后新未读被吞的缺陷，也兼容既有单测；但 `global.css:1507-1635` 的窄屏避让与内层截断规范存在作用域与按钮裁切风险（见 `R1-W3`）。

3. **多标签草稿、只读态清草稿、侧栏排序/置顶/搜索/本地化时间与离线缓存（Items 5, 6, 7, 12, 15, 16）**：
   - 核实 `composer-draft-store.ts:83-413`、`message-pane.tsx:514-517`、`chat-workspace-page.tsx:636, 1412-1440, 1748-1762`、`chat-public-visitor.test.tsx:16` 与 `composer-draft-persistence.test.tsx:1-128`：只读态通过独立的 `clearComposerConversationDraft` 清空草稿而不写入 `revokedConversations`，不会阻断公开群访客加入后发言或对端助手恢复公开后的撰写；但多标签增量合并与 `storage` 同步方案漏掉内存 `uploads` 保护、`useComposerDraft` 逐键通知、`thread/` 前缀跨标签清理与无草稿 no-op 守卫（见 `R1-C2`）。
   - 核实 `packages/product-contracts/src/im-chat-http.ts:20`、`chat-workspace-page.tsx:496, 711-715, 2128-2136, 2221-2246`、`conversation-sidebar.tsx:123-145, 512, 516-548, 615-630`、`personal-agent-entry.tsx:47-104`：发现用 `p.role === "personal"` 判定 PA 会误禁用同事公开 PA 单聊的置顶菜单（见 `R1-C1`）；移除 `conversation-sidebar.tsx:262` 未使用的 `directory` 依赖及点击 `×`/搜索态切 Tab 恢复 `searchInputRef` 焦点准确闭合；`ChatRowSummary` 复用 `lucide-react` `Pin` 对齐 `.pa-entry-pin` 合理。
   - 核实 `use-global-message-toast.ts:123-179, 299-322`、`chat-list-cache.ts:43-57`、`scripts/ci_change_scope.py:146-154`、`chat-offline-cache.test.tsx:102-109`：统一置顶优先比较器修复了新消息重排与 >200 离线截断掉置顶的问题，但未声明比较器须落于纯无 UI 依赖模块，存在污染 `chat-list-cache.ts` 共享依赖图的风险（见 `R1-W4`）。
   - 核实 `conversation-preview.ts:22-39`、`src/IM/frontend/src/i18n/index.ts` 与全仓测试检索：无既有测试硬编码断言 `"Yesterday"`，改按 `i18n.language` 输出「昨天」/ `"Yesterday"` 安全兼容。

4. **五端对齐矩阵、delta-spec、前端体验设计模式与流程门禁**：
   - 模拟运行 `scripts/docs_check.py::run_checks`（纳入本 unit 文件）返回 `0 problems`；运行 `scripts/check_platform_parity.py::evaluate_platform_parity`（模拟修改前端源码 + 本 unit）返回 `0 violations`；`## 五端对齐矩阵` 5 端行名、处置方式与理由合规；不触及 `ci_change_scope.py` 的 `JOURNEYS`、随包内置 Skills 或离线评测宿主。
   - 前端体验设计模式核对：16 项均属明确回归/既有视觉语言对齐，无待拍板新界面布局，不生成 `prototype.html` 符合原型边界；Gate 4 审查编组覆盖 `change-code-review`、`frontend-experience-review`、`product-journey-review` 与隔离实栈桌面 `1440×900` + 移动 `390×844` 录屏，证据方法相称。
   - 对照 `docs/specs/im/web-chat-ux.md`（尤其 L277-349、L1082、L1097、L1160-1178）核查 `specs/im/web-chat-ux.md`：发现 delta-spec 仅用 `ADDED Requirements` 而未以 `MODIFIED Requirements` 修订直接冲突的既有条款（见 `R1-C3`）。
   - 里程碑 `M1-web-mobile-ux-fixes` 单组无并行写冲突，退出标准区分 `[worker]` 与 `[reviewer]`。

### 历史问题闭环

首轮，无历史问题。

### Issues

- **R1-C1 (CRITICAL)** · `design.md:29, 82`（`Cmd+K` 中 PA 禁置顶判断误伤同事公开 PA）
  - **证据**：`design.md:29` 写明按 `c.type === "direct" && c.participants.some(p => p.type === "agent" && p.role === "personal")` 判断 PA 并置 `allowPin={false}`。核查 `packages/product-contracts/src/im-chat-http.ts:20`，`actor.role === "personal"` 标记的是所有个人助手角色（包括团队中其他同事对外公开的 PA）；而 `chat-workspace-page.tsx:496, 714-715, 2221-2246` 明确仅将当前登录用户自己的 `personalBinding?.conversation_id` 抽离到顶部固定 `PersonalAgentEntry` 槽位，与同事公开 PA 的 1:1 私聊属于 `ordinaryConversations` 中的普通可置顶会话。
  - **未修后果**：在团队协作场景中，用户与同事公开 PA 的普通私聊在正常侧栏和 `Cmd+K` 搜索中右键都会被误禁用「置顶/取消置顶」。
  - **要求修订**：改为由 `chat-workspace-page.tsx` 向 `ConversationSidebar` 透传权威标识 `personalConversationId={personalBinding?.conversation_id ?? null}`（同时在 `handleSidebarTogglePin` 补防御守卫），`ConversationSidebar` 在 `onContextMenu`（L618）与 `<SidebarRowContextMenu>`（L525）统一按 `allowPin={c.id !== personalConversationId}` 控制，不再使用 `p.role === "personal"` 启发式判断。

- **R1-C2 (CRITICAL)** · `design.md:25, 73-74`（`composer-draft-store.ts` 多标签合并与 `storage` 同步方案遗漏 `uploads` 保护、逐键通知、`thread/` 前缀跨标签清理及调用兼容）
  - **证据**：
    1. `composer-draft-store.ts:83, 183-216` 中 `uploads` 是纯内存上传队列、永不序列化进 `localStorage`；`composer-draft-store.ts:313-328` 中 `useComposerDraft` 依赖 `listeners.get(store)` 回调的变更 `scopeKey`（仅递增 `storeVersions` 只会刷新 `useComposerDraftPreviews` 侧栏预览，不会更新当前打开的会话输入框）。`design.md:73` 未说明 `storage` 事件如何保留本页活动 `uploads`（尤其是空正文+上传中附件的会话），也未说明逐键触发 `listeners`、防回写 `localStorage`、模块级单监听器防泄漏以及 `event.key === null || event.newValue === null`（另一标签登出/全清）的处理。
    2. `clearComposerConversationDraft` / `forgetComposerConversation` 若只按本页内存 `dirtyKeys` 合并写入，无法清除另一标签页写入 `localStorage` 的 `thread/${encodeURIComponent(conversationId)}/...` 话题草稿。
    3. `message-pane.tsx:515` 在 Desktop reload 时无参调用已导出的 `persistDesktopComposerDrafts(composerSnapshots)`；且 `chat-workspace-page.tsx` 在会话列表含只读观察会话或公开群访客频繁 refetch 时，若 `clearComposerConversationDraft` 无匹配内存/存储项仍执行写入与版本递增，会引发无意义重渲染和 `localStorage` 抖动。
  - **未修后果**：Tab B 编辑其他会话触发 `storage` 事件时会静默抹掉 Tab A 正在上传中的附件队列、已打开同会话的输入框不同步、跨标签残留已只读/撤权会话的话题草稿，或在 Desktop reload 破坏既有无参调用签名。
  - **要求修订**：明确：(a) `persistDesktopComposerDrafts` / `persistStoreToStorage` 保持向后兼容的可选参数 `{ dirtyKeys?: Iterable<string>; dirtyPrefixes?: Iterable<string> }`，按会话清理时同时传主会话 key 与 `threadDraftKey(conversationId, "")` 前缀；(b) 注册模块级单一 `storage` 监听器，仅对持久化字段发生变化的 key 更新内存并**保留其既有内存 `uploads`**，不删除仅含 `uploads` 的内存项，逐个对变化/删除的 scope key 通知 `listeners` 且不回写存储，并正确处理 `event.key === null || event.newValue === null`；(c) `clearComposerConversationDraft` 在内存和存储均无对应主/话题草稿时静默 no-op。

- **R1-C3 (CRITICAL)** · `specs/im/web-chat-ux.md:7-31`（delta-spec 仅用 `ADDED Requirements`，与 canonical `docs/specs/im/web-chat-ux.md` 既有条款直接冲突）
  - **证据**：
    - `docs/specs/im/web-chat-ux.md:1082`（`Web IM 区分展示话题未读并提供聊天内快速定位`）明文写有：`或用户手动关闭提示（直到未读话题数量变化前）时，跳转提示隐藏`，与本 unit Item 10（按 `root_message_id` 集合记忆、数量不变但换新话题也须重新弹出）直接矛盾。
    - `docs/specs/im/web-chat-ux.md:277-297`（未发送输入按会话隔离）、`L312-337`（slash 面板发现与填写）、`L1097`（失败消息重新编辑冲突检测仅写“已有草稿或待发附件”漏 `replyTo`）与 `L1160-1178`（侧栏 `Cmd+K` / 右键 / 回底胶囊）均为既有权威 Requirement，本 unit 修改了其具体适用条件与行为保证。
  - **未修后果**：归并 delta-spec 后，canonical `web-chat-ux.md` 将同时保留新旧两套矛盾条款（尤其未读话题跳转胶囊关闭语义），违反 delta-spec 规范并误导后续实现与评审。
  - **要求修订**：在 `specs/im/web-chat-ux.md` 中使用 `## MODIFIED Requirements` 锚定并修订上述既有 Requirement（完整保留其中仍适用的 Scenario，收紧/更新本次变化条款），避免仅用整块 `ADDED Requirements` 叠加重复且冲突的规则。

- **R1-W1 (WARNING)** · `design.md:20-21, 77-78`（回底胶囊历史上下文避让类名遗漏、jsdom 既有单测兼容与平滑滚动监听/定时器生命周期未闭环）
  - **证据**：
    1. `message-pane.tsx:1599`（`.chat-pane-messages-stage--has-scroll-bottom`）与 `message-pane.tsx:1763`（回底胶囊渲染，`design.md:77` 误写行号 `1759`）各自判断 `isScrolledUp || unseenWhileScrolledUp > 0`；`design.md` 漏改 L1599，历史上下文片尾双胶囊仍会冲突。
    2. 既有单测 `sidebar-nav-and-scroll.test.tsx:303-318` 在 `unseenWhileScrolledUp === 1` 时点击回底按钮，mock `scrollTo` 将 `scrollTop` 仅推至中间帧 `450`，随后立即断言回底胶囊消失、上滚至 `300` 后胶囊重现。`design.md:78` 延后清零/置位但未明确平滑滚动进行中胶囊隐藏态（如独立的 `isScrollingToBottom` 抑制态，或明确打断时保留未读计数），直接按字面实现会导致该用例失败。
    3. `design.md:78` 未声明在重复点击、向上滚动打断、切会话（`conversation.id` 变更）及组件卸载时清理一次性 `scrollend` 监听与兜底定时器；且超长历史平滑滚动耗时可超过固定 700ms，中途提前解除 `active` 会导致胶囊闪烁（建议改为每次向下 `scroll` 进展续期的短空闲防抖 + `scrollend`）。
  - **未修后果**：历史上下文双胶囊重叠、既有 Vitest 回归失败、切换会话后延迟定时器误调 `reportReadBoundary()` 或长对话回底中途胶囊闪烁。
  - **要求修订**：统一 `showScrollBottomPill` 同时控制 L1599 类名与 L1763 渲染；明确平滑滚动进行中隐藏胶囊且不提前置 `nearBottomRef = true`/不上报已读、打断或落定后按真实位置恢复胶囊或清零并上报已读；明确 `cancelSmoothScroll()` 清理路径（重入/上滑打断/切会话/卸载）及滚动期间防过早超时的续期/防抖策略。

- **R1-W2 (WARNING)** · `design.md:13, 23`（`.chat-slash-anchor` 绝对定位包装引入包含块与 `pointer-events` 失效风险）
  - **证据**：`chat-composer.tsx:539-554` 当前多包了一层 `<div ref={slashWrapRef}>` 仅用于外部 `mousedown` 关闭判断，而 `.chat-slash-picker`（`global.css:3008-3029`）本身已 `position: absolute; bottom: calc(100% + 4px); left: 0; right: 48px;` 且**未声明 `pointer-events: auto`**。若将包装 `div` 设为 `position: absolute`，它会成为 `.chat-slash-picker` 的包含块：不加 `pointer-events: none` 会挡住输入栏操作；加了 `pointer-events: none` 而漏给 `.chat-slash-picker` 补 `pointer-events: auto` 会导致 Slash 面板无法点击。同处一行的 `MentionPicker`（`mention-picker.tsx:105-116, 134-136`）已在组件内部通过 `pickerRef` + `ownerInputRef` 处理外部点击关闭，无需外层包装 `div`。
  - **未修后果**：引入隐蔽的点击穿透/遮挡回归，且在同组件内制造两套不对称的弹层 DOM 结构。
  - **要求修订**：优先对齐 `MentionPicker` 复用既有模式，直接移除 `chat-composer.tsx:540` 的外层 `div`，将外部 `mousedown` 监听收入 `SlashPicker`（或由 `SlashPicker` 接受 `containerRef` 挂在 `.chat-slash-picker` 根节点）；若保留 `.chat-slash-anchor`，须在方案中明确其定位几何与 `pointer-events: none` + `.chat-slash-picker { pointer-events: auto; }` 成对约束。

- **R1-W3 (WARNING)** · `design.md:14, 23, 85`（窄屏双胶囊 CSS 缺少 `--has-scroll-bottom` 门控与内层截断约束；`useComposerHeight` `ResizeObserver` 缺少仅按宽度触发防环）
  - **证据**：
    1. `global.css:1507-1635` 中 `.chat-thread-jump-wrap` 默认 `padding: 0 12px;`、`bottom: 12px;`。`design.md:23, 85` 在窄视口/分栏开话题下直接写 `.chat-thread-jump-wrap--below` 为 `bottom: 52px; padding-right: 0; justify-content: center;`，未限定仅在 `.chat-pane-messages-stage--has-scroll-bottom` 存在时才抬升，且 `padding-right: 0` 破坏左右 12px 对称留白；同时 `.chat-thread-jump-group` 仅自身补 `min-width: 0; overflow: hidden;` 而未给内层 `.chat-thread-jump-pill` / 内层 `span` / `.chat-thread-jump-status` 补 `min-width: 0; overflow: hidden; text-overflow: ellipsis;` 及给 `.chat-thread-jump-dismiss` / `.chat-thread-jump-action` / 图标补 `flex-shrink: 0`，窄屏溢出会优先裁掉右侧 `×` 关闭按钮。
    2. `composer-controls.tsx:38-49` 的 `resize()` 直接改写 `el.style.height`；若 `ResizeObserver` 监听 `el` 后无条件调用 `resize()`，自身改高度会反向触发 `ResizeObserver` 回调，在真实 Chromium 中引发 `ResizeObserver loop completed with undelivered notifications`。
  - **未修后果**：无回底胶囊时移动端未读话题胶囊异常悬空、窄屏超长提示裁掉关闭按钮、真实浏览器开关侧栏或折行输入触发 `ResizeObserver` 循环告警/抖动。
  - **要求修订**：将 `bottom: 52px; padding-right: 12px; justify-content: center;` 严格限定于 `.chat-pane-messages-stage--has-scroll-bottom .chat-thread-jump-wrap--below`（覆盖 `@media (max-width: 767px)` 与 `.chat-pane--with-thread`），补齐内层文本截断与按钮 `flex-shrink: 0`；`useComposerHeight` 的 `ResizeObserver` 记录 `lastWidth` 仅在宽度变化时重算高度并做 `typeof ResizeObserver === "function"` 兼容保护。

- **R1-W4 (WARNING)** · `design.md:26, 33, 81`（`compareConversationsPinnedFirst` 未指定纯模块落点，存在污染 `chat-list-cache.ts` 共享依赖图风险）
  - **证据**：`scripts/ci_change_scope.py:146-154` 将 `src/IM/frontend/src/features/chat/chat-list-cache.ts` 列为跨前端/Desktop/iOS/后端契约共享的 `FRONTEND_CORE_SHARED_FILES`，其当前仅依赖 `chat-local-db.ts` 与纯类型；而 `use-global-message-toast.ts` 引入了 React、React Router、TanStack Query、`auth-store`、`user-stream` 等重 UI 运行时依赖。`design.md:81` 未说明共享比较器的归属模块，也未区分 `use-global-message-toast.ts:299-322` 中 `conversation.read` 与 `conversation.preference_updated` 的重排触发条件。
  - **未修后果**：若将该比较器定义在 `use-global-message-toast.ts` 并由 `chat-list-cache.ts` 引入，会反向拉入 React/Router/Auth 依赖污染轻量共享缓存模块；在 `conversation.read` 时无条件重排也会引起不必要的列表次序抖动。
  - **要求修订**：明确 `compareConversationsPinnedFirst` 落在无 React/UI 依赖的纯模块（如 `src/IM/frontend/src/features/chat/conversation-sort.ts` 或 `chat-list-cache.ts`），并明确 `use-global-message-toast.ts:299-322` 仅在 `typeof payload.is_pinned === "boolean"`（或 `conversation.preference_updated`）时重排。

### Recommendations

- **R1-R1**：`message-pane.tsx:645` 的 `openForwardModal` 目前也调用 `closeActionSurface("dismiss")`，建议同步改为 `closeActionSurface("branch")`，避免转发弹窗打开后下一帧 `rAF(() => trigger.focus())` 与 Radix Dialog 争夺焦点；另 `onOpenThread` 若点击目标正是已打开的 `openThreadId`（`ThreadColumn` 不重新挂载），桌面端可在 `rAF` 补一次 `threadInputRef.current?.focus({ preventScroll: true })`。
- **R1-R2**：实施时需同步更新因返回字段扩充而受影响的精确 `toEqual` 既有单测：`slash-candidates.test.ts:32`（`buildSlashCommands` 新增 `agentIds`）及 `slash-candidates.test.ts:148-183`、`composer-slash-dnd.test.tsx:75-82`（`matchSlashTrigger` 新增 `leadingAgentIds`）。另建议顺手修正三处文档笔误：`incident.md:37` P2 项数为 6 项（总计 3+6+7=16）、`design.md:63` 示例 `"/ef|fort high"` 的 `end` 为 `7`（非 `8`）、`design.md:77` 行号为 `message-pane.tsx:1763`（非 `1759`）。
- **R1-R3**：`filterSlashCandidates` 按 `leadingAgentId` 过滤 `skills` 应放在 `if (skillMode) return matchedSkills;` 之前，确保 `@AgentA /skill:` 命名空间同样只展示 `AgentA` 支持的 Skill；`formatConversationDate` 可增加可选参数 `language = i18n.language` 便于纯函数单测。


## Round 2

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`antigravity` subagent, `change-design-reviewer` + `frontend-experience-review` Design Mode)
- **target**: `.worktrees/bugfix-992-web-mobile-chat-ux-fixes/docs/changes/bugfix-992-web-mobile-chat-ux-fixes/`（修订后 `design.md` 与 `specs/im/web-chat-ux.md`）
- **review_mode**: `delta`
- **mode_reason**: 针对 Round 1 的 3 CRITICAL / 4 WARNING 修订及本轮新增改动面（新建 `conversation-order.ts` 与 `MODIFIED Requirements` 完整度）做增量闭环复审；未受改动影响的其余 16 项源码核验沿用 Round 1 证据（`retained_from: Round 1`）。
- **started_at**: `2026-12-16T17:16:09+09:00`
- **completed_at**: `2026-12-16T17:17:23+09:00`
- **duration**: `1m 14s`

### Verdict

**Issues Found (`Changes Requested`)** — **1 CRITICAL / 1 WARNING**（Round 1 原 7 项中 5 项已闭环，2 项修订引入/遗留可快速收口的明确问题）

### Coverage 与证据

- **未变项引用（`retained_from: Round 1`）**：Items 1、2、3、4、7、10、11、12、15、16 源码核验、五端对齐矩阵（本轮再次运行 `docs_check.py` 与 `check_platform_parity.py` 均 `0` 报错）及 Gate 4 审查/录屏安排沿用 Round 1 结论。
- **本轮增量核查**：
  - 逐行对照修订后 `design.md`（L11-39、L61-93、L108-136）核实 `R1-C1`、`R1-C2`、`R1-W1`、`R1-W2`、`R1-W3` 全部闭环。
  - 对照 `tests/contract/test_ci_change_scope_contract.py:286-320` 实跑 `_collect_runtime_closure()` 核查 `chat-list-cache.ts` 的跨目录调用方：确认 `apps/im-server/tests/{settings,identity,control}-http-contract.test.ts` 与 `src/IM/frontend/src/ios-interactive/main.tsx` 均传递性 runtime-import `src/IM/frontend/src/features/chat/chat-list-cache.ts`，导致新建未登记的 `conversation-order.ts` 被 `chat-list-cache.ts` 导入时将直接击穿 CI 合约测试（见 `R2-C1`）。
  - 逐条校验 `specs/im/web-chat-ux.md` 6 个 `### Requirement:` 标题与 `docs/specs/im/web-chat-ux.md` 精确字符匹配（6/6 `MATCH`），并对照本仓既定 `MODIFIED Requirements` 归并惯例（`feat-988-multiplatform-chat-ux-polish/specs/im/web-chat-ux.md`、`refactor-800-multiplatform-parity/specs/im/web-chat-ux.md`），发现本轮 `MODIFIED` 块未保留既有仍适用的核心正文与 Scenarios（见 `R2-W1`）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R1-C1` | 改为向 `ConversationSidebar` 传入权威 `personalConversationId={personalBinding?.conversation_id ?? null}` 并防御 `handleSidebarTogglePin` | `design.md:35, 91` 已完全去除 `p.role === "personal"` 启发式，按 `c.id !== personalConversationId` 控制 `allowPin` | `closed` |
| `R1-C2` | `WeakMap` 跟踪脏 scope/前缀保持无参 `persistDesktopComposerDrafts(store)`；单一模块级 `storage` 监听保留 `uploads`、逐键通知、处理空值；`clearComposerConversationDraft` 清主+`thread/` 前缀且无草稿 no-op | `design.md:26-29, 81-83` 逐条覆盖全部 3 处缺口 | `closed` |
| `R1-C3` | `specs/im/web-chat-ux.md` 改为 6 项 `MODIFIED Requirements` 并锚定既有 canonical 标题 | 6 个标题与 `docs/specs/im/web-chat-ux.md` 精确匹配，但各 `MODIFIED` 块遗漏保留既有仍适用的正文与 Scenario，转由 `R2-W1` 跟踪 | `closed`（细化转 `R2-W1`） |
| `R1-W1` | 提取 `showScrollBottomPill` 同时驱动 L1599 与回底按钮；立即隐藏胶囊兼容单测；延迟 `nearBottomRef`/`reportReadBoundary` 至 `scrollend` + 可续期 700ms 定时器并在重入/上滑/切会话/卸载清理 | `design.md:20-21, 86-87` 完整闭环（仅 L20 注释行号仍笔误为 `L1759`，非阻塞） | `closed` |
| `R1-W2` | 移除 `<div ref={slashWrapRef}>` 流内包装，透传 `containerRef={slashWrapRef}` 到 `SlashPicker` 根容器 | `design.md:13, 50, 74` 完全对齐 `MentionPicker` 模式 | `closed` |
| `R1-W3` | 窄屏堆叠限定于 `.chat-pane-messages-stage--has-scroll-bottom .chat-thread-jump-wrap--below`（`bottom: 52px; padding-right: 12px;`）并补内层截断与 `flex-shrink: 0`；`ResizeObserver` 按 `clientWidth` 门控 | `design.md:14, 23, 92` 完整闭环 | `closed` |
| `R1-W4` | 新建零 UI 依赖 `conversation-order.ts` 供 `chat-list-cache.ts` 与 `use-global-message-toast.ts` 共用，且仅在 `is_pinned` 变更时重排 | 零 UI 依赖与 `is_pinned` 条件成立，但 `chat-list-cache.ts` 导入未登记新文件会破坏 `test_ci_change_scope_contract.py`，转由 `R2-C1` 跟踪 | `still-open`（转 `R2-C1`） |

### Issues

- **R2-C1 (CRITICAL)** · `design.md:30-32, 63, 90`（`chat-list-cache.ts` 导入新建 `conversation-order.ts` 将直接触发 `test_ci_change_scope_contract.py` CI 失败）
  - **证据**：在 worktree 实测 `tests/contract/test_ci_change_scope_contract.py:286-320` 的 `_collect_runtime_closure()`，以下 4 个跨目录入口均传递性 runtime-import `src/IM/frontend/src/features/chat/chat-list-cache.ts`：
    - `apps/im-server/tests/settings-http-contract.test.ts`（要求触发 `backend_tests`）
    - `apps/im-server/tests/identity-http-contract.test.ts`（要求触发 `backend_tests`）
    - `apps/im-server/tests/control-http-contract.test.ts`（要求触发 `backend_tests`）
    - `src/IM/frontend/src/ios-interactive/main.tsx`（要求触发 `ios_test`）
    而新建的 `src/IM/frontend/src/features/chat/conversation-order.ts` 未列于 `scripts/ci_change_scope.py:146-154` 的 `FRONTEND_CORE_SHARED_FILES`，`_run_scope(["src/IM/frontend/src/features/chat/conversation-order.ts"])` 不会启用 `backend_tests` 与 `ios_test`，必然导致 `test_real_cross_directory_runtime_imports_stay_covered_by_scope_script` 失败。
  - **未修后果**：实施按方案落地后，CI `tooling` 与 Runbook 中新增的 `pytest tests/contract/test_ci_change_scope_contract.py` 将直接红灯。
  - **要求修订**：不新建 `conversation-order.ts`（也无需改动触发全量 CI 的 `scripts/ci_change_scope.py`）；直接从**已在 `FRONTEND_CORE_SHARED_FILES` 中且零 UI 依赖的 `src/IM/frontend/src/features/chat/chat-list-cache.ts`** 导出 `compareConversationsPinnedFirst`，由 `use-global-message-toast.ts` 从 `../chat-list-cache` 导入复用。

- **R2-W1 (WARNING)** · `specs/im/web-chat-ux.md:7-65`（`MODIFIED Requirements` 未保留既有仍适用的 Requirement 核心保证与 Scenarios）
  - **证据**：按本仓 `MODIFIED Requirements` 规范与既有范例（如 `docs/changes/archive/feat-988-multiplatform-chat-ux-polish/specs/im/web-chat-ux.md`），归并时 `MODIFIED` 块对应替换 canonical spec 中同名 Requirement 的完整定义。本轮 `specs/im/web-chat-ux.md` 的 6 个 `MODIFIED` Requirement 仅写了本次新增的 1 条 Scenario 且大幅裁剪了原 Requirement 正文（例如 `Web IM 主聊天与话题支持 0ms 乐观发送、不锁输入框与独立失败恢复` 仅剩 1 句重编冲突，丢失 0ms 乐观发送、超时先核对、跨会话失败提示等全部既有正文与 3 条 Scenario；`Web IM 消息气泡支持复制与长按/右键菜单` 丢失 8 条既有 Scenario；`Web IM 区分展示话题未读并提供聊天内快速定位` 丢失原 3 条 Scenario 中的跨页补拉、侧栏拆分展示等保证）。
  - **未修后果**：归并入 `docs/specs/im/web-chat-ux.md` 时若按 `MODIFIED` 语义整块替换，将意外删除约 25 条仍有效的 canonical Scenarios 与核心 SHALL 保证。
  - **要求修订**：在 `specs/im/web-chat-ux.md` 的 6 个 `MODIFIED Requirements` 中保留各 Requirement 原有仍适用的正文与 Scenarios（仅就本次变化处做精确修改/追加，与 `feat-988` 保持同一格式），使归并时可直接无损替换对应 canonical Requirement。

### Recommendations

- **R2-R1**：`design.md:20` 行号注释仍写作 `L1759`（实际 `message-pane.tsx` 为 `L1763`），修订时可顺手更正；`design.md:38` 提到 `conversation-preview.test.ts`，目前仓内尚无该文件，若新增该单测请标为新建测试文件。


## Round 3

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`antigravity` subagent, `change-design-reviewer` + `frontend-experience-review` Design Mode)
- **target**: `.worktrees/bugfix-992-web-mobile-chat-ux-fixes/docs/changes/bugfix-992-web-mobile-chat-ux-fixes/`（修订后 `design.md` 与 `specs/im/web-chat-ux.md`）
- **review_mode**: `closure`
- **mode_reason**: 仅针对 Round 2 遗留的 1 CRITICAL (`R2-C1`) 与 1 WARNING (`R2-W1`) 做定向闭环核验；其余 16 项设计与审查安排沿用 Round 1 / Round 2 核查证据（`retained_from: Round 1, Round 2`）。
- **started_at**: `2026-12-16T17:19:51+09:00`
- **completed_at**: `2026-12-16T17:20:14+09:00`
- **duration**: `23s`

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING**

### Coverage 与证据

- **未变项引用（`retained_from: Round 1, Round 2`）**：全部 16 项源码落点与边界、五端对齐矩阵、前端体验设计模式及 Gate 4 审查与录屏安排沿用 Round 1 / Round 2 证据。
- **本轮闭环核验**：
  - 检索 `design.md` 确认零 `conversation-order` 残留；`design.md:30-32, 63, 90` 明确直接从已在 `scripts/ci_change_scope.py` `FRONTEND_CORE_SHARED_FILES` 中且零 UI 依赖的 `src/IM/frontend/src/features/chat/chat-list-cache.ts` 导出 `compareConversationsPinnedFirst`，由 `use-global-message-toast.ts` 从 `../chat-list-cache` 导入复用，不引入未登记跨目录共享文件，满足 `test_ci_change_scope_contract.py`。
  - 逐条程序化比对 `specs/im/web-chat-ux.md`（213 行）与 `docs/specs/im/web-chat-ux.md`：6 个 `MODIFIED Requirements` 标题与 canonical 100% 精确匹配，且各条目的既有核心正文与仍适用 Scenarios 全部完整保留（6+1 / 6 / 9 / 3 / 3 / 3 条），仅在本次变化处做精确增修，归并无损。
  - 模拟纳入本 unit 全量文件执行 `scripts/docs_check.py::run_checks` 与 `scripts/check_platform_parity.py::evaluate_platform_parity` 均为 `0` 报错。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R2-C1` | 移除新建 `conversation-order.ts`，改为直接从已在 `FRONTEND_CORE_SHARED_FILES` 且零 UI 依赖的 `chat-list-cache.ts` 导出 `compareConversationsPinnedFirst` 供 `use-global-message-toast.ts` 复用 | `design.md:30-32, 63, 90` 已修订且全文件无 `conversation-order` 引用，满足 `test_ci_change_scope_contract.py` 跨目录闭环要求 | `closed` |
| `R2-W1` | 在 `specs/im/web-chat-ux.md` 的 6 个 `MODIFIED Requirements` 中完整保留 canonical `docs/specs/im/web-chat-ux.md` 所有仍适用的正文与 Scenarios，仅在变化处精确增修 | 逐项核对 6 个 Requirement 正文与全部 31 条 Scenarios（保留原有全部 30 条并新增 1 条多标签/只读草稿 Scenario），旧的“直到未读话题数量变化前”条款已精准替换为按 `root_message_id` 集合记忆 | `closed` |

### Issues

无。

### Recommendations

无新增建议（Round 1 `R1-R1`、`R1-R2`、`R1-R3` 与 Round 2 `R2-R1` 仍作为实施阶段参考）。
