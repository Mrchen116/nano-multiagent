# bugfix-992: Web 与 Mobile Web 聊天输入、话题菜单、侧栏排序与阅读体验回归专修 — 技术方案

> 对齐: incident.md v1

## Changelog

## 现状分析

### 涉及范围

- **Slash 与输入框（`src/IM/frontend/src/features/chat/`）**：
  - `components/slash-candidates.ts` & `chat-workspace-page.tsx`：内建命令去重（过滤节点上报的 `stop`/`new`/`compact`）；`SlashMatch` 扩展 `leadingAgentIds: string[]` 并将 `end` 扩展到当前 `/` token 尾边界（避免词中补全残留词尾）；`buildSlashCommands` / `buildSlashSkills` 记录 `agentIds?: string[]` 使 `filterSlashCandidates` 在群聊单前导 `leadingAgentId` 下同步过滤专属命令与 Skill。
  - `components/slash-picker.tsx` & `components/chat-composer.tsx`：`handleSlashSelect` 始终以 `replaceStart = match.start` 保留全部前导 `@`（若选中命令的 `targetAgentId` 未出现在 `match.leadingAgentIds` 则在 `match.start` 插入 `@目标Agent /cmd `，已在则仅插入 `/cmd `）；`directControlCommand` 兼容前导 `@mention`（当 `slashMatch` 位于草稿尾部且 `!skillMode` 且命中 `stop|new|compact` 时单次 Enter 直接发送）；移除 `<div ref={slashWrapRef}>` 流内包装，直接向 `<SlashPicker>` 透传 `containerRef={slashWrapRef}`（与 `MentionPicker` 同一无包装模式，彻底消除 flex gap 6.4px 水平抖动与 `pointer-events` 遮挡风险）。
  - `components/composer-controls.tsx`：`useComposerHeight` 增补 `ResizeObserver` 监听 textarea 宽度变化，并以 `el.clientWidth !== lastWidth` 门控避免修改 `style.height` 触发观察死循环。
  - `components/optimistic-send-bubble.tsx`：`handleReedit` 冲突检测补充 `Boolean(current.replyTo)`。
- **消息菜单、Mobile 话题栏、滚动与胶囊（`src/IM/frontend/src/features/chat/components/` & `styles/global.css`）**：
  - `components/message-pane.tsx`：
    - `closeActionSurface` 仅在 `reason !== "branch"` 时恢复焦点到原气泡，`onOpenThread` 改为 `closeActionSurface("branch")`；
    - 将 `copyNotice`、`forwardBanner`、`ForwardMessageModal`、`ContextMenu` 移出 `<AttachmentDropzone className="chat-pane-main">` 成为 `<section className="chat-pane">` 的直接子级，确保移动端 `.chat-pane--with-thread > .chat-pane-main { display: none; }` 时仍完整可见；
    - 统一提取 `const showScrollBottomPill = isScrolledUp || unseenWhileScrolledUp > 0 || Boolean(onExitContext)` 同时驱动 `.chat-pane-messages-stage--has-scroll-bottom` 类名（L1599）与底部回底胶囊渲染（L1759）；
    - `scrollToLatestBottom` 启动平滑滚动时仍立即隐藏胶囊（`setIsScrolledUp(false)`、`setUnseenWhileScrolledUp(0)`，兼容既有 `sidebar-nav-and-scroll.test.tsx:312`），但**不提前**将 `nearBottomRef.current = true` 或调 `reportReadBoundary()`；改由一次性 `scrollend` 监听 + 可续期 700ms 兜底定时器在滚动落定后收口 `active = false` 并调用 `updateNearBottom()` + `reportReadBoundary()`（若同步调用 `scrollTo` 后距底已 `<= NEAR_BOTTOM_PX` 如 jsdom 同步环境则立即收口；在重入、用户上滑打断、切会话或卸载时完整清理监听与定时器）。
  - `components/thread-unread-jump-pill.tsx`：关闭记忆从 `{ conversationId, count }` 改为 `{ conversationId, rootIds: Set<string> }`，无未读时自动清空，新 `root_message_id` 到达即重新展示。
  - `styles/global.css`：`.chat-thread-jump-group` 补 `min-width: 0; overflow: hidden;`、内层文案补省略截断、操作/`×` 按钮补 `flex-shrink: 0`；在 `@media (max-width: 767px)` 及 `.chat-pane--with-thread` 窄主栏下，严格限定在 `.chat-pane-messages-stage--has-scroll-bottom .chat-thread-jump-wrap--below` 将下移胶囊上抬至 `bottom: 52px; padding-right: 12px; justify-content: center;` 避免与回底胶囊叠压；新增 `.chat-sidebar-pin-icon`。
- **草稿多标签合并、只读清空与侧栏（`src/IM/frontend/src/features/chat/`）**：
  - `components/composer-draft-store.ts` & `chat-workspace-page.tsx`：
    - 内部用 `WeakMap<DraftStore, Set<string>>` 跟踪自上次落盘以来的脏 scope（与需删除的对话前缀），保持 `persistDesktopComposerDrafts(store)` 无参调用兼容（不破坏 `message-pane.tsx:515` Desktop reload）；
    - Web `localStorage` 写入前读取最新 JSON，仅按脏 scope / 清理前缀增量合并写入，不覆盖其他标签页的会话草稿；
    - 注册模块级单次 `window.addEventListener("storage", ...)`（处理 `event.key === null || event.newValue === null` 外部清空及他标签更新），同步内存 `Map` 时**保留各会话纯内存 `uploads` 队列**、不回写存储，并同时递增 `storeVersions` 与按变更 `scopeKey` 逐键通知 `useComposerDraft` 的 `listeners`；
    - 新增 `clearComposerConversationDraft(store, conversationId)`：同时清理主会话键与 `thread/${encodeURIComponent(conversationId)}/` 前缀键（覆盖内存与 `localStorage` 中其他标签写入的同会话话题草稿），不写 `revokedConversations`（恢复可写后允许重写），若该会话在内存与存储中均无草稿则静默 no-op；`chat-workspace-page.tsx` 在会话列表或当前会话监测到 `can_write === false || Boolean(dissolved_at)` 时自动调用该函数清空草稿。
  - `chat-list-cache.ts` & `hooks/use-global-message-toast.ts`：
    - 直接从已在 `scripts/ci_change_scope.py` `FRONTEND_CORE_SHARED_FILES` 中且零 UI 依赖的 `chat-list-cache.ts` 导出共享纯函数 `compareConversationsPinnedFirst(left, right)`（避免新增未登记共享文件击穿 `test_ci_change_scope_contract.py`）；
    - `chat-list-cache.ts:truncateConversations` 与 `use-global-message-toast.ts`（`patchConversationPreview` 导入 `../chat-list-cache`）统一使用该函数；`use-global-message-toast.ts` 消费 `conversation.preference_updated` 时仅当 `typeof payload.is_pinned === "boolean"` 触发重排。
  - `components/conversation-sidebar.tsx` & `components/conversation-preview.ts`：
    - `ChatRowSummary` 对 `chat.is_pinned` 渲染置顶图标（对齐 iOS `pin.fill`）；
    - `chat-workspace-page.tsx` 向 `ConversationSidebar` 传入权威 `personalConversationId={personalBinding?.conversation_id ?? null}`（同时在 `handleSidebarTogglePin` 做 `if (target.id === personalConversationId) return` 防御守卫），按 `c.id !== personalConversationId` 决定搜索态与常规列表的 `allowPin`，绝不误伤团队中同事公开 PA 的普通 1:1 私聊；
    - 移除搜索 `useEffect` 未使用的 `directory` 依赖；
    - 点击搜索清空 `×` 或 `searchActive` 下切筛选 Tab 时恢复 `searchInputRef` 焦点；
    - `formatConversationDate` 按当前 i18n 语言输出「昨天」/ `"Yesterday"`（检查 `conversation-preview.test.ts` 与相关日期单测同步覆盖中英文）。

### 既有约束

- 不修改 `packages/product-contracts`、`apps/im-server` 或 `src/IM/ios`（iOS 原生修复在独立批次 C）；Desktop macOS/Windows WebView 共享 `src/IM/frontend`。
- 严格保留 `feat-988` / `bugfix-987` 既有契约：名称前缀 > 子串排序、不匹配 `description`、移动端 `Enter` 换行、`DISTILL_ENTRY_ENABLED = false`、Desktop `sessionStorage` 热更新草稿键。
- 保持 `chat-list-cache.ts` 仅依赖纯类型/纯函数模块，不引入 React/UI/store 传递依赖。
- 新建测试文件不超过 400 行。

### 可复用能力

- 复用 `composer-mentions.ts` 的 `resolveMentionSpans` 识别多词绑定提及并提取 `leadingAgentIds`。
- 复用 `MentionPicker` 的无外层包装 `div` 模式到 `SlashPicker`。
- 复用 `lucide-react` 的 `Pin` 图标渲染普通置顶会话标识。
- 复用 `i18n` 实例（`src/IM/frontend/src/i18n`）在 `formatConversationDate` 本地化「昨天」。

### 相关历史

- `bugfix-987-web-composer-mention` & `feat-988-multiplatform-chat-ux-polish`：本次直接清扫其落地后的周边回归与遗留体验缺陷。
- `bugfix-990-im-sync-unread-correctness`（PR #778）：同步修复服务端与 `use-global-message-toast.ts` 的同步/未读缺陷，本 unit 保持改动面正交。

## 架构总览

本 unit 全量落在 `src/IM/frontend/src/`（单 Milestone `M1-web-mobile-ux-fixes`），分三块高内聚修改：
1. **输入与菜单层**：`slash-candidates.ts` + `slash-picker.tsx` + `chat-composer.tsx` + `composer-controls.tsx` + `optimistic-send-bubble.tsx` + `message-pane.tsx`（菜单位置/焦点/滚动状态机）；
2. **草稿与侧栏层**：`composer-draft-store.ts` + `chat-workspace-page.tsx` + `conversation-sidebar.tsx` + `conversation-preview.ts` + `use-global-message-toast.ts` + `chat-list-cache.ts`；
3. **窄屏胶囊与视觉层**：`thread-unread-jump-pill.tsx` + `global.css`。

## 关键决策

1. **`SlashPicker` 内建命令去重 + 保留前导 `@` + 词中全 token 替换 + 单前导 Agent Skill/命令过滤 + 无外包装消抖**
   - `BUILT_IN_SLASH_NAMES = new Set(["stop", "new", "compact"])`：`filterSlashCandidates` 从 `scopedDynamic` 中过滤上述 3 项，使 i18n 内建项唯一出现。
   - `matchSlashTrigger` 在光标后扫描 `/^[^\s/]*/` 扩展 `end` 至当前 `/` token 尾边界；同时从已解析的前导 bound mentions 中收集全部 Agent ID 到 `leadingAgentIds: string[]`（单 Agent 时 `leadingAgentId = leadingAgentIds[0]`）。
   - `handleSlashSelect` 始终设 `replaceStart = match.start`（绝不设为 `0` 删除前导 `@`）；仅当 `target && !match.leadingAgentIds.includes(target.agent_id)` 时插入 `@${target.display_name} ${baseToken}` 并附加对应 `DraftMention`。
   - `directControlCommand` 复用 `matchSlashTrigger`：当光标在草稿末尾、非 `skillMode` 且 `prefix` 精确为 `stop | new | compact`（无论裸输还是 `@Plan Two /stop`）时，关闭候选面板使单次 `Enter` 直接提交。
   - `buildSlashCommands` 与 `buildSlashSkills` 记录 `agentIds?: string[]`，在 `isGroup && leadingAgentId` 时同步过滤动态命令与 Skill。
   - 移除 `<div ref={slashWrapRef}>` 包装，向 `SlashPicker` 新增 `containerRef?: RefObject<HTMLDivElement | null>` 直接挂到其根 `position: absolute` 容器，零额外 flex 子项。

2. **Mobile Web 话题菜单移出 `.chat-pane-main` + `"branch"` 不反向抢焦点**
   - 将 `copyNotice`、`forwardBanner`、`ForwardMessageModal`、`ContextMenu` 移到 `</AttachmentDropzone>` 之后（仍在 `<section className="chat-pane">` 内），脱离 `.chat-pane--with-thread > .chat-pane-main { display: none; }` 的隐藏作用域且保持所有组件测试 DOM 归属不变。
   - `closeActionSurface` 仅在 `reason !== "branch"` 时向 `trigger` 恢复焦点；`onOpenThread` 改调 `closeActionSurface("branch")`。

3. **多标签页按脏 scope 增量合并写入 `localStorage` + `storage` 安全同步 + 只读态彻底清空草稿**
   - `composer-draft-store.ts` 用 `WeakMap` 记录每 store 的脏 scope 与待清前缀，保持 `persistDesktopComposerDrafts(store)` 无参签名；写 `localStorage` 前读取最新 JSON 合并后写回。
   - 单一模块级 `window.addEventListener("storage", ...)` 同步变更的 `localKey`（含 `event.key === null || event.newValue === null` 整库清空）：逐 scope 对比，保留纯内存 `uploads` 队列、不触发回写，并同时递增 `storeVersions` 与逐键通知 `listeners` 刷新当前活跃输入框与侧栏 `[草稿]`。
   - `clearComposerConversationDraft(store, conversationId)` 同步清理内存与 `localStorage` 中的主会话键及 `thread/${encodeURIComponent(conversationId)}/` 前缀键（无草稿时静默 no-op，不加入 `revokedConversations`）；`chat-workspace-page.tsx` 对只读会话（`can_write === false || Boolean(dissolved_at)`）立即调用清理。

4. **平滑滚动状态机由 `scrollend` + 可续期 700ms 定时器收口，历史上下文始终显示回底胶囊**
   - 统一 `showScrollBottomPill = isScrolledUp || unseenWhileScrolledUp > 0 || Boolean(onExitContext)` 驱动 `.chat-pane-messages-stage--has-scroll-bottom` 与回底胶囊显隐。
   - `scrollToLatestBottom` 在执行 `scrollTo({ top: el.scrollHeight, behavior: "smooth" })` 时立即隐藏胶囊（保持 `sidebar-nav-and-scroll.test.tsx:312` 行为）但不提前 `nearBottomRef.current = true` 或 `reportReadBoundary()`；若调用后距底已 `<= NEAR_BOTTOM_PX` 立刻收口并上报已读，否则监听一次性 `scrollend` 与 700ms 兜底定时器（每次向下滚动进度帧续期定时器以兼容长列表），并在重入、上滑打断、切会话或卸载时清理监听与定时器。

5. **权威 `personalConversationId` 禁置顶、纯模块置顶排序、搜索稳定与窄屏胶囊堆叠避让**
   - 直接从零 UI 依赖且已在 `FRONTEND_CORE_SHARED_FILES` 中的 `chat-list-cache.ts` 导出 `compareConversationsPinnedFirst` 供 `chat-list-cache.ts:truncateConversations` 与 `use-global-message-toast.ts` 共用；`conversation.preference_updated` 仅在 `typeof payload.is_pinned === "boolean"` 时重排。
   - `ChatRowSummary` 对 `chat.is_pinned` 渲染 `<Pin size={12} className="chat-sidebar-pin-icon" aria-hidden="true" />`；`ConversationSidebar` 接收权威 `personalConversationId?: string | null`，仅对 `c.id === personalConversationId` 禁用置顶（不误伤同事公开 PA），且 `handleSidebarTogglePin` 同步防御。
   - `conversation-sidebar.tsx` 移除搜索 `useEffect` 的 `directory` 依赖，点 `×` 与搜索态切 Tab 后恢复 `searchInputRef` 焦点；`formatConversationDate` 本地化「昨天」；`useComposerHeight` 的 `ResizeObserver` 按 `clientWidth` 变化门控防环；`ThreadUnreadJumpPill` 改为 `{ conversationId, rootIds: Set<string> }` 忽略集；窄屏/开话题栏 `.chat-pane-messages-stage--has-scroll-bottom .chat-thread-jump-wrap--below` 上抬至 `bottom: 52px; padding-right: 12px; justify-content: center;`。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 全部 16 项 Web / Mobile Web 修复落地于 `src/IM/frontend/src/`，由 Vitest + 隔离实栈桌面 `1440×900` 与移动 `390×844` 真浏览器旅程验证 |
| `Desktop (macOS)` | `shared` | 主窗口 WebView 复用 `src/IM/frontend/src/`，保持 `sessionStorage` 热更新草稿键契约 |
| `Desktop (Windows)` | `shared` | 同上，主窗口 WebView 复用前端修复 |
| `iOS` | `platform-exempt` | 本 unit 专修 Web / Mobile Web 前端回归与体验缺口（未改后端接口或共享契约）；iOS 原生侧对应项在紧随其后的独立批次 C（`bugfix-993`）中原生实现 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不改动 `apps/node`，前端去重兼容既有节点能力载荷 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Group 1 · 代码正确性与契约审查 | 16 项 P1/P2/P3 修复逻辑、边界、回归测试与 delta-spec 是否闭环且无破坏既有契约 | `change-code-review`（Gate 4） | 阅读全部 diff、delta-spec，核验 Web 全量 Vitest、生产构建、`docs_check.py`、`check_platform_parity.py` 与 `test_ci_change_scope_contract.py` |
| Group 2 · Web / Mobile Web 体验与产品旅程审查 | 桌面 `1440×900` 与移动 `390×844` 实栈浏览器下：Slash 去重与不删 `@`、右键回复直输、Mobile 话题长按菜单、置顶图标与排序、只读清草稿、窄屏胶囊不叠压是否全部达成 | `frontend-experience-review` + `product-journey-review`（Gate 4） | 在隔离 `./scripts/e2e-up.sh` 活栈上通过真实 Chromium 桌面与移动视口交互验证并核对关键旅程录屏与截图 |

**关键旅程录屏**: 交付 1 段隔离实栈录屏（桌面 `1440×900` + 移动 `390×844` 关键交互，保存至 `~/.cache/nano-evidence/journeys/bugfix-992-web-mobile-chat-ux-fixes/01-web-mobile-ux.mp4`）。

## 契约层增量 (delta-spec)

- `im/web-chat-ux`: [specs/im/web-chat-ux.md](specs/im/web-chat-ux.md) — 以 `MODIFIED Requirements` 修订既有 6 项 canonical 契约条款（草稿隔离与只读清空、Slash 面板、消息右键/长按菜单与移动话题可见、未读话题跳转胶囊 ID 记忆、失败重编引用冲突检测、侧栏置顶/搜索/回底胶囊）。

## 风险与回退

- 单纯前端修改，零后端/协议改动，单 PR 可随时 `git revert`。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E IM Server + Web Frontend | `./scripts/e2e-down.sh`（在 `.worktrees/bugfix-992-web-mobile-chat-ux-fixes` 内，待全部独立审查者收口后执行） | `./scripts/e2e-up.sh` | `curl -sf http://127.0.0.1:<im_port>/health` 返回 200 且浏览器可打开 Web 入口 |

**Review 驱动方式**:
1. 自动化：`pnpm --dir src/IM/frontend exec vitest run --maxWorkers=4` + `pnpm --dir src/IM/frontend run build` + `python3 scripts/docs_check.py` + `python3 scripts/check_platform_parity.py` + `pytest tests/contract/test_ci_change_scope_contract.py`
2. 实栈真浏览器（Group 2）：连接隔离活栈在桌面 `1440×900` 与移动 `390×844` 实测核心交互并复核录屏。

**验收前置**: 本机 Node/pnpm 与 Playwright Chromium。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-web-mobile-ux-fixes` | Web 与 Mobile Web 16 项输入、菜单、草稿、侧栏与滚动缺陷全量修复 | 无 | - | `src/IM/frontend/src/` 及对应测试 | `[reviewer]` 16 项缺陷在源码、单测与桌面/移动实栈真浏览器旅程全部验证通过，无视觉叠压或既有回归；`[worker]` 新增覆盖单测（单文件 < 400 行）、Web 全量 Vitest 与构建全绿、交付隔离实栈录屏与截图 |
