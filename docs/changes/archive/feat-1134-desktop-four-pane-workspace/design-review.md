# feat-1134 设计审查

## Round 1

- reviewer: 独立 Gate 2 Design Reviewer (`change-design-reviewer`, subagent `dbacca6b-1597-4fa6-b06d-9c4765f2c0dc`)
- target: `docs/changes/feat-1134-desktop-four-pane-workspace/{spec.md,design.md,specs/im/web-chat-ux.md,M1-four-pane-layout/README.md}` 对照基线 `origin/develop` (`19c5d8090`)
- review_mode: full
- mode_reason: 首轮核实 S1–S5、现有前端组件与测试兼容性、五端对齐矩阵、契约增量及验收安排。

### Verdict

Issues Found · 5 CRITICAL / 5 WARNING。需修订后复审。只审方案，未运行产品或判定实现通过。

### Coverage

- 核对 `docs/specs/im/web-chat-ux.md`（L1048–1091、L1250–1271）与 `docs/specs/im/spec.md`（L21–42）。
- 核对 `app-shell.css:4`（`.im-shell-rail` 实际宽 `88px`）、`app-shell.tsx:80`（激活态 `/chat` `NavLink`）、`use-chat-panels.tsx`、`chat-workspace-page.tsx`、`message-pane.tsx:338–344`、`message-pane-header.tsx`、`thread-column.tsx`、`message-markdown.tsx`、`artifact-panel.tsx`、`artifact-context.tsx`、`desktop-sidebar-host-panel.tsx`、`use-message-scroll.ts`、`ime-guard.ts` 与 `task-graphs.css:374–375`。
- 核对既有测试：`chat-workspace.integration.test.tsx:580–681`、`artifact-workspace.test.tsx`、`artifact-thread-mobile.test.tsx`、`sidebar-shell.test.tsx`、`thread-column.test.tsx`、`thread-chat-parity.test.tsx`、`app-shell.test.tsx`。

### Issues

- **R1-C1 (CRITICAL)**：delta-spec `specs/im/web-chat-ux.md` 缺少 `## MODIFIED Requirements` 更新既有 `Web IM 聊天支持右侧并行 Artifact 工作台与多格式文件查看`（L1250–1259），且 `design.md` 未注明同步 `docs/specs/im/spec.md` 的 Requirement 计数。
- **R1-C2 (CRITICAL)**：生产主导航栏 `.im-shell-rail` 实际宽 `88px` 而非 `64px`，四栏共存阈值应为 `1364px`（非 `1340px`），回退工作区宽估算需用 `viewportWidth - 88`。
- **R1-C3 (CRITICAL)**：桌面端点击激活态 `/chat` `NavLink` 会导航回 `/chat` 卸载当前会话，需显式 `preventDefault()` 并限定无选中会话/欢迎页不可收起列表。
- **R1-C4 (CRITICAL)**：`Escape` 事件流与 `MessagePane` 合成 `onKeyDown`（直接 `closeThread`）及 `artifact-panel.tsx:252–259` 未 `preventDefault` 的菜单监听冲突，需定义确定性分层消费链并统一使用 `isImeComposing`。
- **R1-C5 (CRITICAL)**：S2 位于 `MessagePane` 内部而非 `ChatWorkspaceShell`；`ArtifactPanel` 内部已有 `.artifact-resize-handle` 会与 S3 重复；`DesktopSidebarHostPanel` 需合并 `workspaceLayout.isDraggingResize` 到 WebView 护盾；`ConversationTasksPanel`（`336px`/`384px`）未纳入求解器宽度预算。
- **R1-W1 (WARNING)**：`main-side` 不应混入 `focusMode`；需补齐 4 态聚焦全部迁移规则、`Ctrl+Shift+E` 及 `pairSideRatio` 不覆写 `crewden:artifact-panel-width:v1`。
- **R1-W2 (WARNING)**：宽表渲染在 `message-markdown.tsx` 而非 `message-contents.tsx`，需保持模块级组件缓存、限定仅话题内溢出才显示微展开入口、添加 `data-clipboard-exclude` 且不破坏独立 `.im-md-table` 样式。
- **R1-W3 (WARNING)**：`MessagePaneHeader` 顶栏侧栏按钮同样需要存活标签指示点；明确窄窗退让主聊天时话题面包屑点击行为及保留 `<aside aria-label="Thread/话题">`。
- **R1-W4 (WARNING)**：`useReflowReadingAnchor` 需在 `scroll` 时持续记录锚点并在贴底跟随时保持贴底，不与 `useMessageScroll` / `stickRef` 冲突。
- **R1-W5 (WARNING)**：桌面端 `.chat-pane-header`（`24px`）与 `.chat-pane-messages`（`20px`）存在 4px 头像左错位，需统一对齐并保持移动端不变。

### Author Resolutions

- **R1-C1**：已在 `specs/im/web-chat-ux.md` 补齐 `## MODIFIED Requirements` 更新既有 Artifact 工作台条款，并在 `design.md` 明确同步 `docs/specs/im/spec.md` 计数（`66 → 67`）。
- **R1-C2**：已全量修正为 `RAIL_WIDTH_PX = 88`、四栏共存阈值 `1364px` 及 `viewportWidth - 88` 回退估算。
- **R1-C3**：已明确桌面 `AppShell` 激活态 `/chat` 无修饰键主按键点击调用 `preventDefault()` 再派发 `crewden:chat-rail-click`，无选中会话/欢迎页禁止收起列表。
- **R1-C4**：已定义 4 级确定性 `Escape` 链：`isImeComposing` 护盾 → `artifact-panel` 菜单 `preventDefault/stopPropagation` → `MessagePane` 内聚焦态优先 `exitFocusMode`（`normal` 态保留原 `closeThread`）→ `WorkspaceLayoutProvider` 冒泡兜底 `side-focus`。
- **R1-C5**：已明确 S1/S3 归属 `ChatWorkspacePage`（`ArtifactPanel` 检测到外部布局上下文时隐藏重复内部手柄、独立渲染保留原回退）、S2 归属 `MessagePane`、`DesktopSidebarHostPanel` 合并 `isDraggingResize`、求解器纳入 `tasksRailOpen` 宽度预算。
- **R1-W1~W5 & Recommendations**：全部采纳并写入 `spec.md`、`design.md` R2 及 `specs/im/web-chat-ux.md`。

## Round 2

- reviewer: 独立 Gate 2 Design Reviewer (`change-design-reviewer`, subagent `dbacca6b-1597-4fa6-b06d-9c4765f2c0dc`)
- target: 修订后的 `spec.md`、`design.md`（R2）、`specs/im/web-chat-ux.md`、`M1-four-pane-layout/README.md`
- review_mode: delta
- mode_reason: 复核 Round 1 全部 5 CRITICAL、5 WARNING 与 3 条 Recommendations 的闭环修订。

### Verdict

Approved · 0 CRITICAL / 0 WARNING。仅为 Gate 2 设计通过，尚无产品实测结论。

### Coverage 与历史问题闭环

- R1-C1 · closed。`specs/im/web-chat-ux.md` 已补 `## MODIFIED Requirements` 更新既有 Artifact 并行工作台条款，`design.md` 已记录归并时同步 `docs/specs/im/spec.md` 计数（`66 → 67`）且保留未改动的既有 Scenario 2–3。
- R1-C2 · closed。全文档统一为 `RAIL_WIDTH_PX = 88`、四栏共存视口阈值 `1364px` 及 `viewportWidth - 88` 回退估算。
- R1-C3 · closed。已明确桌面激活态 `/chat` `NavLink` 无修饰键主按键点击调用 `preventDefault()` 并派发 `crewden:chat-rail-click`，无选中会话/欢迎页不可收起列表。
- R1-C4 · closed。4 级确定性 `Escape` 链覆盖 `isImeComposing`、菜单 `preventDefault/stopPropagation`、`MessagePane` 聚焦优先退出及 `WorkspaceLayoutProvider` 冒泡兜底（实施时对任意 `focusMode !== "normal"` 生效，覆盖焦点落在右侧工作台的 `thread-side` 场景）。
- R1-C5 · closed。S1/S3 归属 `ChatWorkspacePage`（`ArtifactPanel` 在外部上下文下抑制重复手柄且保留独立单测兼容）、S2 归属 `MessagePane`、`DesktopSidebarHostPanel` 合并 `isDraggingResize`、求解器纳入 `ConversationTasksPanel` 宽度预算。
- R1-W1~W5 & Rec 1–3 · closed。4 态聚焦迁移表与 `pairSideRatio` 隔离、模块级 `MarkdownTable` 与 `MarkdownSurfaceContext` + `data-clipboard-exclude`、`MessagePaneHeader` 存活点、贴底阅读锚定保护、桌面头像 20px 左对齐及回归测试/i18n/reduced-motion 均已收口。

### Issues

无。
