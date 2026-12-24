# 独立审查与收口记录：`feat-1134-desktop-four-pane-workspace`

## 范围与版本

- **Change Unit**: `feat-1134-desktop-four-pane-workspace`（Full unit）
- **executed_base**: `origin/develop`（分支创建基线 `19c5d8090`）
- **effective_base**: `origin/develop`
- **validated_at**: `5435863f1`
- **effective_through**: `5435863f1`
- **整体结论**: **Approved**（全部独立代码审查、方案 A、停靠槽位 3 群设置及子 WebView 快捷键修复四轮增量独立复审、前端体验审查与真实产品旅程审查均通过，零遗留开放问题）

## 审查结果

| 审查维度 | 能力 / 来源 | 审查范围 | 受审版本 | 判断 | 关键证据与说明 |
|---|---|---|---|---|---|
| 代码正确性与契约一致性 | `change-code-review`（独立 subagent，基础 + 方案 A + 停靠群设置 + 子 WebView 快捷键四轮复审） | 全量 `origin/develop...5435863f1` 代码 diff、布局求解器与拖拽顺推、4 态聚焦状态机、`Escape`/IME 优先级、WebView 指针护盾、子 WebView `⌘K`/`⌘⇧S`/`⌘⇧E`（macOS & Windows）转发与提交后聚焦、方案 A 槽位 3（Thread / Tasks / 瞬态停靠群设置）与按会话独立记忆、账号/撤权隔离与 delta-spec 校对 | `5435863f1` | pass | 子 WebView 快捷键 Round 2 增量复审确认全部 3 WARNING / 1 NIT 均已闭环无回归（`check_source_size` 0 阻断、Rust 172/172 + Vitest 132/132 通过），web-chat-ux 与 task-graphs 两份 delta-spec 判定 `aligned` |
| 桌面端真实体验与视觉一致性 | `frontend-experience-review`（独立 subagent + 方案 A 与群设置截图复核） | 隔离真实构建 `http://127.0.0.1:18134` 下 14 张多视口真实截图与 DOM 坐标实测（`1440` / `1368` / `1280` / `1040` / `820` / `390`） | `948b25490` | pass | 主聊天顶栏与消息流头像展开/收起双态严格左对齐（`Δ=0px`），镜像高斯曲线拉手视觉克制自然，5 列宽表展开零横向滚动，1440px 四栏 Tasks+Side、GroupSettings+Side 与 1040px 面包屑均目视通过 |
| 端到端用户旅程与恢复链路 | `product-journey-review`（独立 subagent + 方案 A 与群设置实机增量实测） | 真实登录与种子数据下逐项走通欢迎页守卫、三线拖拽/键盘微调/跨刷新持久化、S1 实时磁吸折叠回弹、宽表展开与 `Thread+Side` 并排对照、`side-focus` 关闭回退、分级 `Esc`、按会话独立恢复 Thread/Tasks 与不跨会话泄漏、瞬态群设置零遮挡接管与关闭自动还原原第三栏、1040px 单击恢复被让位栏与多断点让位自恢复 | `948b25490` | pass | 全链路实操断言全部通过，跨重排阅读行锚定误差 `< 0.5px`，双草稿与存活标签点无损，零未捕获控制台/页面错误 |

## 历史问题闭环

- **代码审查 Round 1（`ac869237c`）全部关闭于 `831ff0478`**：
  - `C1`（压缩四栏下左拖/微调 S3 反向跳动且未先推话题）：抽取纯函数 `applySplitterResize` 锚定相邻可见栏宽，实现 S1/S2/S3 严格相邻优先顺推与 1:1 跟手，单测与 `1440px` 实机浏览器均验证通过。
  - `C2`（`artifact-panel.css` 旧 `1024–1199px` 规则将 `.chat-sidebar` 锁死在 `236px`）：限定旧规则仅用于 `:not(.chat-workspace--four-pane)`，实测 `1040px` 三栏零溢出且 S1 可自由调宽。
  - `C3`（从 `thread-side` 进入 `side-focus` 后直接关闭侧边栏被二次 effect 覆盖回 `normal`）：修正 `artifact.isExpanded` 同步分支按 `sideOpen` 正确退回 `thread-focus`，单测与实机验证通过。
  - `C4`（桌面 `SidebarLauncher` 常驻 `role="menu"` 阻塞 `side-focus` 的 `Esc`，且 `MessagePane` 未拦截其他弹层菜单）：导出共享 `hasBlockingOverlayOpen()` 排除 `.sidebar-launcher-list` 并同步接入 `WorkspaceLayoutProvider` 与 `MessagePane`。
  - `W1`–`W5` 与 `N1`–`N5`：改用幂等 `artifact.setExpanded(false)`、宽表悬停微入口限定 `normal` 态、`ChatWorkspaceShell` 传入路由 `conversationId`、S1 实时折叠同步更新 `prefWidthsRef.current` 与卸载清理监听器、`.artifact-panel--inline:not(.artifact-panel--expanded)` 作用域修复、`Math.floor` 零超宽收敛、`tableRef` 观察流式表格、贴底重排兜底及新增回归单测，全部在 Round 2 复审验证闭环。
- **前端体验与旅程审查 `WARNING` 关闭于 `831ff0478`**：
  - 列表隐藏或聚焦态下按 `⌘K` / `Ctrl+K` 时未展开列表而静默切入搜索视图：`ConversationSidebar` 通过 `useOptionalWorkspaceLayout()` 自动调用 `revealList()` 并在 `requestAnimationFrame` 聚焦搜索框，已在隔离真机实测确认列表展开且焦点精准落入搜索输入框。
- **方案 A 增量独立代码审查（`6fc4da24a`）全部关闭于 `00e8b4cc0`**：
  - `Critical #1`（切号/未授权 URL 线程写入与撤权未及时清理桌面任务态）：`use-chat-panels.tsx` URL 线程记忆增加 `activeConversation?.id === conversationId && !activeConversation.external_source` 守卫，订阅 `im:conversation-invalidated` 并在 `onRevoked` 立即关闭并清理桌面持久化状态（含回归集成测试）。
  - `Warning #2–#7` 与 `NIT`：修复任务面包屑缺失 i18n 键为 `chat.workspaceLayout.backToMainChat`、将 60 会话上限改为真实 LRU（含单测）、传递 `hasActiveThread: threadIsOpen` 消除同帧双挂、初始化 `activeDiscussion` 纳入 `tasksRailOpen`、补全 `returnNavigation` 与 `openDirectChatWithContact` 的会话恢复路由、修复 `1040px` 自动退让态单击顶栏任务按钮一步拉出任务栏、补充 `onFocusCapture` / Desktop `storageKey` 隔离与 `design.md` 同步。
- **停靠槽位 3 群设置增量独立代码审查（`6194dc2da`）全部关闭于 `948b25490`**：
  - `Critical #1`（停靠群设置 `Escape` 监听抢占主聊天 `@`/`/` 候选浮层或在窄窗退让态误关）：`group-settings.tsx` `Escape` 监听增加 `!workspaceLayout.solved.visible.thread` 与 `.chat-mention-picker, .chat-slash-picker` 外部目标放行守卫，并优先取消行内确认与加人态。
  - `Warning #2–#5` 与 `NIT`：`MessagePane` 在 `slot3Superseded` 时不重复挂载 `S2` 分隔线（单测验证仅 1 条）、派生 `activeThreadOpen = threadOpen && !groupSettingsOpen` 防止陈旧 `⌘⇧E` 聚焦、独立追踪 `prevTasksRailOpenRef`/`prevGroupSettingsOpenRef` 保证 1040px 切换即刻晋升焦点、同步 `web-chat-ux.md`（桌面并排 vs 平板浮层）与 `design.md`，并在 `conversation-sidebar.tsx` `⌘K` 守卫排除 `.group-settings-drawer--docked`。

- **macOS 原生实测发现与子 WebView 快捷键修复独立增量复审（`5435863f1`）**：
  - 在 `948b25490` 实机 macOS `WKWebView` 验收中，S1/S2/S3 跨原生子网页拖拽防吞指针、S1 磁吸、主聊/Thread/群设置快捷键、子网页 `⌘W`/`⌘\`、五列宽表聚焦、方案 A 与停靠群设置均一次通过，并精准暴露 3 项子网页聚焦态快捷键问题（`⌘K` 未展开折叠列表、`⌘⇧S`/`⌘⇧E` 未透传）。
  - `5435863f1` 在 `apps/desktop/src/sidebar_browser/{macos,windows}.rs`、`desktop-sidebar-stream.ts`、`desktop-sidebar-host-panel.tsx`、`conversation-sidebar.tsx` 与 `use-workspace-layout.tsx` 完成跨端修复，并在 Round 2 独立增量复审中闭环全部 3 WARNING（`pendingSearchFocusRef` 提交后聚焦消除 React 19 `MessageChannel` 与 `rAF` 竞态、`hasBlockingOverlayOpen()` 补齐 `[role="alertdialog"]` 守卫、`toggleList()` 补齐 `isDesktopFourPane` 守卫）与回归单测，结论 `Approved`。

## 桌面原生验收表

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 快捷键 | macOS WKWebView | 实测 | `5435863f1` | 用户提供的原生复测：点击子网页正文，列表收起时按 ⌘K 并键入 beta，连续各按两次 ⌘⇧S、⌘⇧E，网页输入框实按 ⌘S、⌘E、Esc、⌘C、⌘V（另于前序 `948b25490` 用户提供的原生实测覆盖主聊/Thread/群设置 ⌘⇧S、⌘⇧E、⌘K、Esc 与 S1-S3 跨子网页拖拽） | 搜索展开并命中 Beta，列表收放、话题并排聚焦及四栏还原各一次，子网页未收到这三种组合键；普通按键、复制和粘贴各收到一次，跨子网页拖拽与主界面按键全过 | M1-four-pane-layout/evidence.md#3-macos-原生-wkwebview-实测948b25490与子-webview-快捷键修复验证5435863f1（用户提供并已核验可读的截图与探针位于 `/tmp/crewden-feat1134-mac-evidence-r2/03-K-typed.png`、`05-S-first.png`、`06-S-second.png`、`08-E-first.png`、`09-E-second.png`、`10-native.png`、`11-clipboard.png` 与 `probe.jsonl`） |
| 快捷键 | Windows WebView2 | 缺口 | `5435863f1` | 未在 Windows WebView2 桌面客户端执行系统按键 | 待 Windows 桌面打包验收 | 本次同步补齐 `apps/desktop/src/sidebar_browser/windows.rs` 的 `Ctrl+Shift+S`/`Ctrl+Shift+E` 子 WebView 转发与共享前端修复；当前为 macOS 开发机无 Windows WebView2 运行环境，显式记录为桌面原生验收缺口 |

## 流程收口

- **最终 delta 校对**：aligned（已按 `specs/im/web-chat-ux.md` 与 `specs/im/task-graphs.md` 精确归并至 `docs/specs/im/web-chat-ux.md`、`docs/specs/im/task-graphs.md` 并更新 `docs/specs/im/spec.md` 索引计数 `66 → 67`）
- **开放问题 / pending / inconclusive**：无
- **测试资源清理**：隔离预览临时服务（端口 `18134`）与临时数据目录 `/tmp/nano-feat-1134-preview` 仅服务于本机交付试用，不侵入主仓或生产环境，验证完毕后随交付闭环回收。
