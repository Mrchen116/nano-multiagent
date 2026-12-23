# feat-1134 桌面端四栏工作台自适应布局与聚焦交互设计

对应 [spec](spec.md)。

## Changelog

- R1 初稿：基于用户多轮确认的高保真四栏原型及 3 条正式版收口规则，完成单一布局状态机、镜像高斯曲线拉手、阅读锚点保活与五端对齐设计。
- R2 修订（响应 Gate 2 Round 1 审查）：补齐 `specs/im/web-chat-ux.md` 的 `## MODIFIED Requirements` 与 `docs/specs/im/spec.md` 计数更新说明；按真实 `88px` 主导航栏与 3 条 `1px` 分隔线修正四栏共存视口阈值（`1367px`）与回退估算；明确 `AppShell` 激活态 `/chat` 点击 `preventDefault()` 与无选中会话守卫；细化确定性 `Escape` 优先级链（含 IME、`artifact-panel` 菜单 `preventDefault`、`MessagePane` 聚焦优先退出与 `side-focus` 兜底）；修正 S1/S2/S3 真实 DOM 归属、单测独立渲染兼容、`DesktopSidebarHostPanel` 护盾合并及 `ConversationTasksPanel` 宽度预算；收紧聚焦状态机为 4 态并明确全部迁移规则、`pairSideRatio` 不污染 `panelWidth`、`message-markdown.tsx` 宽表范围、`MessagePaneHeader` 存活点、阅读锚定贴底保护、桌面头像 20px 左对齐及回归测试与 reduced-motion 约束。

## 现状分析

### 涉及范围
当前聊天工作台布局分散在多处：`src/IM/frontend/src/features/chat/use-chat-panels.tsx` 仅用硬编码视口断点类（`1024–1179px` / `1180–1479px`）切换侧栏显隐，且回退宽度估算误用 `64px`（实际 `.im-shell-rail` 为 `88px`，见 `app-shell.css:4`）；`src/IM/frontend/src/styles/global.css` 将 `.chat-sidebar` 写死为 `300px`、`.chat-thread-column` 写死为 `min(440px, 46%)` 且无拖拽手柄和展开能力，且 `.chat-pane-header`（`padding-left: 24px`）与 `.chat-pane-messages`（`padding-left: 20px`）存在 4px 头像左错位；`src/IM/frontend/src/features/chat/artifacts/artifact-panel.tsx` 虽已有左侧拖拽与 `Maximize2`/`Minimize2` 展开按钮，但展开时 `.chat-workspace--artifact-expanded` 仅隐藏 `.chat-pane` 而残留 `.chat-sidebar`，且无法与话题展开/并排对照联动。

### 既有约束
- 严格遵守 `SPEC.md` 依赖边界，本变更全部位于 `src/IM/frontend/src/`（Web 与 Desktop 共用前端）及 `docs/`，不触及 `packages/product-contracts/`、`apps/im-server/`、`apps/node/`、`apps/desktop/` 原生宿主代码或 iOS 原生代码。
- 完整保留既有平板抽屉（`768–1023px`）、移动端单栏/全屏预览（`< 768px`）、桌面本会话任务栏互斥逻辑、IME 组合态 `Escape` 护盾（`isImeComposing`）、多标签栏拖拽/溢出/右键菜单、`composer-draft-store` 草稿持久化以及 `ArtifactPanel` / `ThreadColumn` 独立渲染单测兼容性。
- 不改变后端 API、WS 协议、模型上下文或随包内置 Skills。

### 可复用能力
- 复用 `ArtifactWorkspaceContext` 的 `isOpen`、`isExpanded`、`panelWidth`、`tabs`、`setPanelWidth`、`toggleExpanded`、`closePanel` 与 `DesktopSidebarHostPanel` 既有 `onResizeDragChange` WebView 护盾回调。
- 复用 `composer-draft-store` 的主聊天/话题独立草稿存储、`use-message-scroll.ts` 滚动状态与 `desktop-history-view` 的已读定位机制。
- 复用 `lucide-react` 既有 `Maximize2`、`Minimize2`、`PanelRight`、`X` 图标及 `global.css` 设计令牌。

### 相关历史
- `feat-1010-artifact-viewer` 与 `feat-1031-desktop-sidebar-workspace` 建立了右侧可拖多标签工作台与桌面浏览器/终端/Work 宿主集成。
- `refactor-888-unify-chat-thread-ui` 统一了主聊天与话题的消息渲染、草稿与引用体验。

## 架构总览

引入单一、纯函数可测的桌面四栏求解器与上下文，并严格按现有真实 DOM 层级安放三条分隔线：

```
workspace-layout.ts (纯函数求解器 + 常量 RAIL_WIDTH_PX=88 + localStorage 读写)
        │
        ▼
WorkspaceLayoutProvider (use-workspace-layout.tsx)
  ├── 追踪 workspaceWidth (ResizeObserver，回退 viewportWidth - 88)、focusMode (4 态)、prefWidths、userCollapsedList、activeDiscussion、isDraggingResize
  ├── 双向同步 ArtifactWorkspaceContext (isOpen / isExpanded / panelWidth) 与 threadOpen / tasksRailOpen
  ├── 提供 S1/S2/S3 拖拽、S1 实时磁吸折叠+24px 迟滞回弹、双击复位、键盘方向键调节与 WebView dragging 护盾
  └── 监听 AppShell 派发的 `crewden:chat-rail-click` 及全局快捷键 (`⌘⇧S`/`Ctrl+Shift+S`、`⌘⇧E`/`Ctrl+Shift+E`、side-focus `Esc`)
        │
        ├──▶ ChatWorkspacePage / ChatWorkspaceShell (样式类 + S1 分隔线 + 左侧高斯曲线拉手 + S3 分隔线)
        ├──▶ ConversationSidebar (保持纯净 `消息 +` 顶栏，无常驻收起键)
        ├──▶ MessagePane (S2 分隔线置于 .chat-pane-main 与 ThreadColumn 之间 + 分级 Escape 优先退出聚焦)
        ├──▶ MessagePaneHeader (桌面左内边距 20px 与消息头像严对齐 + 侧栏收起有存活标签时显示存活指示点)
        ├──▶ ThreadColumn (`×` 左侧单图标 Maximize2/Minimize2、隐藏主聊天时无边框面包屑 + 侧栏存活点、useReflowReadingAnchor 自动锚定)
        ├──▶ message-markdown.tsx (模块级 MarkdownTable 包装，仅在 ThreadColumn 真实横向溢出并悬停时显示微展开入口 + data-clipboard-exclude)
        └──▶ DesktopSidebarHostPanel / ArtifactPanel (在 WorkspaceLayoutProvider 内隐藏内部重复拖拽手柄，合并 workspaceLayout.isDraggingResize 至 WebView 护盾，独立渲染时保持原回退行为)
```

## 关键决策

1. **四栏精确空间契约、真实 `88px` 导航栏与任务栏预算（`workspace-layout.ts`）**
   - 实际 `.im-shell-rail` 宽 `88px`（`RAIL_WIDTH_PX = 88`，不改主导航宽度以免影响全站页面）；回退工作区宽度为 `Math.max(0, viewportWidth - (isMobile ? 0 : 88))`。
   - 最小可用宽：`list = 216px`（默认 `280px`，最大 `380px`）、`main = 340px`（`flex: 1`）、`thread = 360px`（默认 `460px`）、`side = 360px`（默认 `480px`）；对照模式（`thread-side`）默认比例 `52% / 48%`（独立字段 `pairSideRatio`）。
   - 四栏最小宽与 3 条 `1px` 分隔线之和为 `1279px`（`216 + 340 + 360 + 360 + 3`），对应含 `88px` 主导航的 `1367px` 视口（1440px MacBook Pro 有效工作区 `1352px >= 1279px`，可四栏共存）。
   - **方案 A 统一第三栏与按会话独立记忆（`conversation-companion-state.ts` + `use-chat-panels.tsx` + `group-settings.tsx`）**：桌面第三栏统一承接本会话协同面板（**话题 `ThreadColumn`、本会话任务 `ConversationTasksPanel` 与瞬态停靠群设置 `GroupSettings(docked)` 单栏互斥**），共享 `MIN_PANE_WIDTHS.thread = 360`、`--ws-thread-width`、`S2` 拖拽调宽、1040px 无边框面包屑与窄窗自动退让，且均可与第四栏右侧工作台（`DesktopSidebarHostPanel`）并排共存不互相遮挡。窗口骨架（列表收放与栏宽偏好）跟窗口走，而第三栏持久化视图（话题/本会话任务）与第四栏（工作台标签）统一按登录账号与会话 ID 独立持久化（`crewden:conversation-companion:v1:<userId>`，真实 LRU 上限 60 会话）：切至新会话只展示新会话现场（绝不跨会话泄漏任务栏），切回原会话自动恢复未手动关闭的话题或本会话任务，主动点击 `×`（或常规态 `Esc` 关话题）才清除，显式深链/消息定位优先，移动端窄屏切会话不自动弹出覆盖层；瞬态群设置切会话自动关闭，点 `✕` / `Esc` / 再点 `⚙` 关闭后自动无损还原原第三栏的话题或本会话任务（底层 `ThreadColumn` 通过 `.chat-pane--slot3-superseded` 保活不卸挂）。
   - 确定性退让顺序（仅 `viewportWidth >= 1024px` 桌面模式生效；`< 1024px` 保持既有 `768–1023px` 抽屉与 `< 768px` 移动单栏）：① 先退 `list`（`yielded.list = true`）→ ② 仍不足时退非焦点聊天栏（`activeDiscussion === "thread"` 退 `main` 保「话题 + 侧栏」，否则退 `thread` 保「主聊 + 侧栏」）。
   - **严格状态隔离**：`userCollapsedList`（仅在有选中会话且非欢迎页时允许为 `true`）与 `yielded.list` 分字段维护；窗口变宽仅恢复 `yielded`，绝不弹出 `userCollapsedList`；`localStorage` 仅保存手动拖拽后的 `prefWidths`（与独立 `pairSideRatio`），临时压缩或聚焦模式绝不覆写偏好（`thread-side` 下拖动 S3 仅更新 `pairSideRatio`，不调用 `ArtifactWorkspaceContext.setPanelWidth`）。

2. **三条分隔线真实 DOM 归属、直操物理与镜像高斯曲线拉手**
   - **DOM 归属**：
     - `S1`（`list | main`）：渲染于 `ChatWorkspacePage` 中 `ConversationSidebar` 右侧（仅当 `visible.list && (visible.main || visible.thread || visible.side)` 时显示）；
     - `S2`（`main | slot3`）：打开话题时渲染于 `MessagePane` 中 `.chat-pane-main` 与 `<ThreadColumn>` 之间（被瞬态群设置接管时不挂载），打开本会话任务或停靠群设置时渲染于 `ChatWorkspacePage` 中对应第三栏左侧（三者严格互斥，同帧至多挂载一条，仅当 `visible.main && visible.thread` 时显示）；
     - `S3`（`thread/main | side`）：渲染于 `ChatWorkspacePage` 中 `DesktopSidebarHostPanel` 左侧（携带 `data-testid="artifact-resize-handle"`，仅当桌面非聚焦态 `visible.side && (visible.thread || visible.main)` 时显示）；`ArtifactPanel` 通过 `useOptionalWorkspaceLayout()` 检测到存在外部布局上下文时不再渲染自身重复的 `.artifact-resize-handle`，独立渲染（如单元测试）时完整保留自身拖拽手柄与原行为。
   - **拖拽与键盘交互**：静止 `1px`，热区 `11px`，支持 `role="separator"`、`tabIndex={0}`、`aria-orientation="vertical"`、`aria-valuenow` 与左右方向键（`16px` / `Shift` `48px`）、双击恢复对应栏默认宽。`S2` 左拖优先压主聊天至 `340px`，触底后顺推可见列表至 `216px`。
   - **镜像高斯曲线拉手与实时磁吸**：
     - `S1` 上下居中处悬停浮现向左相切的高斯曲线微凸拉手（`‹`）可一键收起；左拖越过 `216px` 阻尼区（`< 152px`）时**在松手前即刻实时折叠**，未松手右拉过 `+24px` 迟滞阈值即刻原地弹回；
     - 折叠后（且有选中会话）在主导航右边缘上下居中呈现向右相切的高斯曲线微弧（静止极淡微凸，悬停柔和舒展露出 `›`），支持点击或右拉实时拉出（拉出过程同样带迟滞防抖）；
     - 拖动期间全局设置 `isDraggingResize = true`，关闭栏宽 CSS 过渡，并由 `DesktopSidebarHostPanel` 合并 `resizeDragging || Boolean(workspaceLayout?.isDraggingResize)` 驱动 `SidebarBrowserView` 的 `forceOccluded` WebView 护盾；尊重 `@media (prefers-reduced-motion: reduce)`。
   - **`AppShell` 左侧「聊天」导航复用**：桌面端且当前已在 `/chat` 或 `/chat/:conversationId` 时，`NavLink to="/chat"` 的 `onClick` 在无修饰键主按键点击下调用 `event.preventDefault()` 并派发 `crewden:chat-rail-click`（避免退回 `/chat` 卸载当前会话）；当 `!conversationId` 或处于欢迎页时忽略列表折叠请求。

3. **4 态统一聚焦状态机与完整迁移表**
   - 仅保留 4 个用户意图聚焦态：`normal` | `thread-focus` | `thread-side` | `side-focus`（窄窗下的「主聊天 + 侧边栏」由求解器 `yielded.thread` 表达，不混入 `focusMode`）。
   - **完整状态迁移规则**：
     - 话题 `Maximize2` / `Minimize2` 或 `⌘⇧E` / `Ctrl+Shift+E`（仅当当前会话打开了话题且焦点未在可输入控件内或显式快捷键触发时）：
       - 若在 `normal`：侧边栏关闭 → 进入 `thread-focus`；侧边栏已开 → 进入 `thread-side`（隐藏列表与主聊天，让话题和侧边栏并排享受全宽）；
       - 若在 `thread-focus` 或 `thread-side` → 还原回 `normal`；
       - 若在 `side-focus` 且话题已开 → 进入 `thread-side`。
     - 处于 `thread-focus` 时打开任意侧边栏资源（附件、代码块、Work、桌面网页/终端）→ 自动迁移至 `thread-side`。
     - 处于 `thread-side` 时收起侧边栏（`×` / `⌘\` / 关掉最后一个标签）→ 退回 `thread-focus`。
     - 侧边栏 `Maximize2` / `Minimize2`（与 `ArtifactWorkspaceContext.isExpanded` 双向同步）：
       - 展开 → 记录 `prevModeBeforeSideFocus` 并进入 `side-focus`（同步隐藏 `.chat-sidebar`、`.chat-pane-main` 与 `.chat-thread-column`，修复既有展开仍残留列表的缺陷）；
       - 还原 → 回到 `prevModeBeforeSideFocus`；在 `side-focus` 关闭侧边栏 → 回到 `prevModeBeforeSideFocus === "thread-side" ? "thread-focus" : "normal"`。
     - 关闭话题（`×`）时若处于 `thread-focus` / `thread-side` → 自动复位为 `normal` 并清除该会话记住的话题态；切换会话时自动退出全宽聚焦态回 `normal`，并按会话独立恢复目标会话记住的话题、本会话任务栏与侧边栏标签；在第三栏从话题切换至本会话任务栏时自动退出 `thread-focus` / `thread-side` 回 `normal`，保留第四栏侧边栏并排共存。
   - **`activeDiscussion` 追踪**：打开话题、本会话任务或停靠群设置（含在 1040px 自动让位态下于任务与群设置间切换）均设 `"thread"`，关闭第三栏设 `"main"`，点击/聚焦 `.chat-pane-main` 设 `"main"`，点击/聚焦 `.chat-thread-column`、`.conv-tasks-panel` 或 `.group-settings-drawer--docked` 设 `"thread"`。
   - **无冗余顶栏与面包屑**：
     - `.chat-pane-header` 桌面左内边距统一对齐 `.chat-pane-messages`（`20px`，`< 768px` 移动端保持现有返回按钮布局不变），确保主聊天顶栏头像与消息流头像严格左对齐；
     - `MessagePaneHeader` 的 `chat-header-artifacts-toggle` 与 `ThreadColumn` 隐藏主聊天时的快捷侧栏按钮在「侧栏收起且当前会话存在存活标签」时均呈现轻量紫色存活指示点；
     - 主聊天被隐藏（`thread-focus` / `thread-side` / 窄窗退让主聊天）时，`ThreadColumn` 保持 `<aside aria-label={t("chat.messagePane.threadTitle")}>` 不变，与 `ConversationTasksPanel` 及 `GroupSettings(docked)` 一样在标题左侧展示无边框面包屑 `{conversation.title} › 话题 / 本会话任务 / 群设置`：处于聚焦态点击 `{conversation.title}` 退出聚焦还原分栏，处于窄窗自动退让主聊天态点击 `{conversation.title}` 将 `activeDiscussion` 切回 `"main"` 切回主聊天；
     - 所有新增文案（中/英）统一写入 `src/IM/frontend/src/i18n/{zh,en}.json` 并通过 `i18n.test.ts` 校验。

4. **确定性 `Escape` 优先级链**
   1. 任何处理前均使用 `isImeComposing(event)`（`ime-guard.ts`）放行中文输入法组合态。
   2. 浮层/菜单优先关闭并阻止冒泡：`artifact-panel.tsx` 溢出菜单与标签右键菜单关闭时调用 `event.preventDefault(); event.stopPropagation()`，避免一次 `Esc` 同时关菜单又退聚焦。
   3. `MessagePane` 合成 `onKeyDown`：若 `workspaceLayout && workspaceLayout.focusMode !== "normal"`，优先调用 `event.preventDefault(); workspaceLayout.exitFocusMode(); return;`；当瞬态停靠 `GroupSettings` 正在占用第三栏（`slot3Superseded`）时放行给 `GroupSettings` 自身 `Escape` 监听（先取消改名/加人/确认态，再关闭群设置并还原原第三栏，且当主聊天 `@`/`/` 候选浮层打开或群设置处于窄窗退让态时不拦截）；仅在 `normal` 态下沿用既有 `closeThread()` 逻辑（100% 保留 `chat-workspace.integration.test.tsx:580–680` 与 `thread-chat-parity.test.tsx:119–162` 行为）。
   4. `WorkspaceLayoutProvider` 的 `window` 冒泡阶段监听：当处于 `side-focus`（此时 `.chat-pane` 已隐藏，事件不经过 `MessagePane`）且 `!event.defaultPrevented && !isImeComposing(event) && !asDrawer` 且页面无打开的 `[role="dialog"], [role="alertdialog"], [role="menu"]` 时，退出 `side-focus` 回到 `prevModeBeforeSideFocus`。

5. **跨重排阅读行无感锚定与话题宽表按需展开**
   - `useReflowReadingAnchor(containerRef, { isPinnedToBottom })`：
     - 在用户普通滚动时节流记录当前视口距顶 25% 焦点线的语义块（优先 `tr`，其次带 `[id]` 的消息节点）及其相对偏移量 `offsetTop`；同时也暴露 `captureNow()` 供拖拽/聚焦切换前主动快照。
     - 当 `ResizeObserver` 检测到 `clientWidth` 变化时：若 `isPinnedToBottom()` 为真（如 `useMessageScroll` 的 `mode === "following"` 或 `ThreadColumn` 的 `stickRef.current === true`），则保持贴底（`scrollTop = scrollHeight`）而不把视口拉离底部误弹“回到底部”胶囊；否则按已记录锚点同步补偿 `scrollTop += (newOffsetTop - savedOffsetTop)`，全程静默无教学条或黑底提示。
   - `message-markdown.tsx` 模块级 `MarkdownTable` 组件：
     - 仅在 `.im-md-table-wrap` 容器下启用溢出检测与右缘渐隐，不修改 `.im-md-table` 在 `attachment-preview-modal.tsx` 和 `markdown-artifact-view.tsx` 中的既有独立样式。
     - 通过轻量 `MarkdownSurfaceContext`（默认 `"default"`，`ThreadColumn` 内提供 `"thread"`）限定仅在**话题内**且表格真实横向溢出（`scrollWidth > clientWidth + 4`）且尚未处于 `thread-focus` 时，悬停浮现轻巧展开微图标（带 `data-clipboard-exclude` 防止整条复制混入按钮文字）；主聊天短表/宽表及未溢出短表均零多余装饰。

## 接口与数据流

- 不涉及后端接口、RPC、WebSocket 或 `packages/product-contracts` 变更。
- 前端新增模块（均位于 `src/IM/frontend/src/features/chat/`）：
  - `workspace-layout.ts`：纯函数布局求解器 `solveWorkspaceLayout`、宽度常量（含 `RAIL_WIDTH_PX = 88`）、持久化存取（键 `crewden:workspace-layout:v1`，兼容读取既有 `crewden:artifact-panel-width:v1`）。
  - `use-workspace-layout.tsx`：`WorkspaceLayoutProvider`、`useWorkspaceLayout`、`useOptionalWorkspaceLayout`。
  - `components/workspace-splitter.tsx`：统一分隔线与镜像高斯曲线拉手（`WorkspaceSplitter` + `LeftEdgePullHandle`）。
  - `hooks/use-reflow-reading-anchor.ts`：跨宽度重排阅读行无感锚定 Hook。
- 跨组件轻量事件：`AppShell` 桌面激活态点击 `/chat` 时阻止默认导航并派发 `crewden:chat-rail-click`。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | `src/IM/frontend` 四栏求解器、拖拽、镜像高斯拉手、话题聚焦/并排、阅读锚定、宽表溢出微入口及真实 Chromium 桌面多宽度体验验证 |
| Desktop (macOS) | shared | 主窗口 WKWebView 复用同一 `src/IM/frontend` 实现，且合并 `workspaceLayout.isDraggingResize` 复用 `DesktopSidebarHostPanel` 既有 WebView 拖拽护盾接口；本单未改原生 Rust 宿主或桌面系统交互 |
| Desktop (Windows) | shared | 主窗口 WebView2 复用同一 `src/IM/frontend` 实现，无 Windows 原生宿主或 IPC 变更 |
| iOS | platform-exempt | 原生 SwiftUI 客户端为移动端单栏形态，不适用桌面四栏分栏，IM 协议与消息模型均未变更 |
| Node (macOS / Windows / Linux) | platform-exempt | 纯 IM 前端桌面布局交互升级，不涉及 Node 运行时、Gateway 或 PA 逻辑 |

## 本次审查安排

| 分组 | 能力与阶段 | 决定性证据 |
|---|---|---|
| S1–S5 逻辑、状态机与回归 | change-code-review（独立 full） | `workspace-layout` 纯函数单测、四栏集成测试、既有 chat/thread/artifact/shell/i18n 回归全绿、delta-spec 与 `docs/specs/im/spec.md` 计数一致性及 WebView 护盾接线核对 |
| 桌面真实四栏体验与交互 | frontend-experience-review + product-journey-review（独立） | 隔离真实 IM + 真实前端构建在 Chromium `1440×900` / `1368×900` / `1280×860` / `1040×860` / `820×860` / `390×844` 视口实测三线拖拽、S1 实时磁吸折叠/回弹、高斯曲线拉手、主聊天头像对齐、宽表展开与话题+资料并排对照、跨重排阅读行锚定与双草稿保活截图与实操记录 |

## 契约层增量 (delta-spec)

将 [增量](specs/im/web-chat-ux.md)（含 `ADDED` 新四栏要求与 `MODIFIED` 既有 Artifact 并行工作台要求）归并至 `docs/specs/im/web-chat-ux.md`，并同步更新 `docs/specs/im/spec.md` 中 `web-chat-ux.md` 的 Requirement 计数（`66 → 67`）；沿用其余 IM、Gateway、iOS、Node 与随包内置 Skill 契约，无数据迁移或模型上下文变更。

## 风险与回退

- **风险 1**：既有单测在不包裹 `WorkspaceLayoutProvider` 的情况下直接渲染 `ArtifactPanel` 或 `ThreadColumn`。**缓解**：通过 `useOptionalWorkspaceLayout()` 安全降级，保持独立组件渲染兼容。
- **风险 2**：高频率 `pointermove` 拖拽触发大量 React 重渲染、WebView 吃事件或滚动锚点抖动。**缓解**：拖拽中禁用过渡动画、合并 `isDraggingResize` 启用 `SidebarBrowserView` 护盾、贴底态免拉离、单帧同步补偿 `scrollTop`。
- **风险 3**：与现有窄屏断点（`768–1023px` 平板抽屉、`< 768px` 移动端单栏）或本会话任务栏冲突。**缓解**：`< 1024px` 保持既有 `artifactAsDrawer` / `isMobile` 路径；任务栏宽度纳入求解器。
- **回退**：纯前端布局层变更，无数据结构或协议变更，可单提交安全回退；本地持久化键缺省或异常时自动回落至默认宽度。

## Runbook for Reviewer

1. **构建与自动化回归**：在隔离 worktree 内使用 Node 24 执行单测、回归与构建：
   ```bash
   npm --prefix src/IM/frontend test -- --run \
     src/features/chat/workspace-layout.test.ts \
     src/features/chat/four-pane-workspace.test.tsx \
     src/features/chat/chat-workspace.integration.test.tsx \
     src/features/chat/artifacts/artifact-workspace.test.tsx \
     src/features/chat/artifacts/artifact-thread-mobile.test.tsx \
     src/features/chat/artifacts/sidebar-shell.test.tsx \
     src/features/chat/components/thread-column.test.tsx \
     src/features/chat/components/thread-chat-parity.test.tsx \
     src/app/shell/app-shell.test.tsx \
     src/i18n/i18n.test.ts
   npm --prefix src/IM/frontend run build
   ./scripts/docs-check
   ```
2. **隔离真实栈启动**：遵循 `docs/development/worktree-runtime.md`，使用独立运行目录、独立端口与回环 `im-server`（优先 `./scripts/e2e-up.sh` 或隔离 `apps/im-server/lib/main.js` + `src/IM/frontend` 构建/预览），初始化一次性测试账号并造含 5 列宽 Markdown 对比表与附件/代码块消息的话题，禁止连接生产或日用数据。
3. **真实浏览器体验核验**：使用 Chromium 在 `1440×900`、`1368×900`、`1280×860`、`1040×860`、`820×860`（平板抽屉）及 `390×844`（移动单栏）视口逐项验证：
   - 三条分隔线拖拽、最小宽保护、双击复位与键盘方向键；
   - `S1` 悬停高斯微弧点击收起、左拖过阈值**松手前实时折叠**与未松手右拉回弹、左侧边线高斯微弧点击/右拉恢复、点击左侧「聊天」导航不跳回空欢迎页，核对主聊天头像与消息头像严格左对齐；
   - 话题宽表悬停展开微入口与话题 `Maximize2/Minimize2` 展开、点击表内资料进入「话题 + 侧边栏」并排对照、收起侧边栏后台保活与主聊天/话题存活点、分级 `Esc` 还原，核对阅读行不跳、贴底不误弹回底胶囊、双草稿完好；
   - `1368px`（`>= 1367px` 阈值）四栏共存与 `1280px` / `1040px` 自动退让与拉宽自恢复，以及手动收起列表拉宽不擅自弹出；
   - 切换会话关闭原话题并退出聚焦、中英文界面与零控制台错误。
4. **收尾回收**：审查完成后停止本轮隔离回环服务（`./scripts/e2e-down.sh` 或清理对应 PID）与临时浏览器进程，确认端口释放、删除临时运行目录。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-four-pane-layout | 桌面端四栏工作台布局、聚焦状态机与体验验收 | 无 | G1 | `workspace-layout.ts`、`use-workspace-layout.tsx`、`workspace-splitter.tsx`、`use-reflow-reading-anchor.ts`、`use-chat-panels.tsx`、`chat-workspace-page.tsx`、`message-pane.tsx`、`message-pane-header.tsx`、`use-message-scroll.ts`、`thread-column.tsx`、`message-markdown.tsx`、`artifact-panel.tsx`、`desktop-sidebar-host-panel.tsx`、`app-shell.tsx`、`global.css`、`artifact-panel.css`、`i18n/{zh,en}.json` 与配套单测/集成测试 | [worker] 单测/集成/构建全绿、真实隔离站 Chromium 验收通过并打开预览给 J 实测。[reviewer] 独立代码审查与前端体验/旅程审查通过，`docs-check` / 平台对齐 / 归档门禁全绿。 |
