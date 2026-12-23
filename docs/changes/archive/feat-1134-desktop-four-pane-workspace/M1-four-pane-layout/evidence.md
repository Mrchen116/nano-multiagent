# M1 验收证据：桌面端四栏工作台自适应布局与聚焦交互

- **Unit**: `feat-1134-desktop-four-pane-workspace`
- **Branch**: `unit/feat-1134-desktop-four-pane-workspace`
- **Verified HEAD**: `5435863f1`

## 1. 自动化构建与单测 / 集成测试

- **前端生产构建（`tsc -b && vite build`）**:
  - 命令：`cd src/IM/frontend && npm run build`
  - 结果：通过（`✓ built in 13.44s`，0 TypeScript 错误）。
- **核心与回归 Vitest 套件（12 个测试文件，295 项用例，另含 `app-shell.test.tsx` / `ime-guard.test.tsx` / `i18n.test.ts` 全量通过）**:
  - 新增与更新专项测试：
    - `conversation-companion-state.test.ts`（3 项）：按账号+Desktop 工作区键与会话 ID 隔离 Thread/Tasks、二者单栏互斥替换、主动关闭清除及真实 LRU（60 会话上限）淘汰。
    - `workspace-layout.test.ts`（9 项）：方案 A 槽位 3 统一承接 Thread 或 Conversation Tasks 与槽位 4 侧边栏在 `1440px` 四栏共存、`1040px` `Tasks+Side` / `Main+Side` 让位、`side-focus` 同步隐藏 Tasks，以及 S1/S2/S3 相邻优先顺推与零超宽收敛。
    - `chat-workspace.integration.test.tsx`：新增端到端集成测试验证「A 会话打开 Thread → 切至 B（不泄漏）→ 切回 A 自动恢复 → 切为本会话任务并同时打开侧边栏并排共存 → 切至 B（不泄漏任务栏）→ 切回 A 自动恢复任务栏 → 收到 `im:conversation-invalidated` 立即关闭并清除持久化状态」。

## 2. 隔离真实构建 Chromium 端到端与视觉验证

- **环境**：worktree 编译产物 `apps/im-server/lib/main.js` + `src/IM/frontend/dist`，独立 SQLite `/tmp/nano-feat-1134-preview/im.sqlite3`，独立端口 `127.0.0.1:18134`，中文语言态（`im_lang = zh`），真实登录、真实会话与含 5 列宽对比表 + 代码块的 Agent 话题消息。
- **全流程实测（30/30 断言通过，零 console/page 错误）**：
  - `1440×900` 初始三栏：`list=280 / main=610 / thread=460`，`overflowX=0`，主聊天顶栏头像与消息流头像左对齐误差 **`0px`**（列表展开 `389px vs 389px`，列表收起 `108px vs 108px`），标题栏无多余常驻按钮。
  - 拖拽 S2 拉宽话题 `+161px`：话题第 2 行阅读锚点偏移仅 **`0.1px`**；双击 S2 复位至 `460px`。
  - 窄话题宽表（`scrollWidth=557 > clientWidth=380`）悬停浮现轻巧展开微入口（含 `data-clipboard-exclude`）；点击原地展开至 `1352px` 全宽后 5 列宽表 **零横向滚动**（`scrollWidth=1272 / clientWidth=1272`），顶栏呈无边框面包屑 `桌面端四栏实测 › 话题`。
  - 在展开话题态点击代码块「在右侧打开」自动进入 `thread-side` 并排对照（`703px / 648px`）；展开侧边栏全宽隐藏列表与主聊/话题（`1352px`）；从 `side-focus` 直接点 `×` 正确退回 `thread-focus`；收起侧边栏后话题与主聊天顶栏均呈现紫色存活标签点；按 `Esc` 退出聚焦回到常规三栏且不关闭话题，主聊天与话题两处未发送草稿 100% 完好。
  - S1 左拖过阈值在松手前实时折叠、未松手右拉越过迟滞缓冲即刻弹回；收起后左缘居中高斯微弧悬停舒展 `›`，点击、右拉、点击左侧主导航激活态 `聊天`（不退回 `/chat` 欢迎页）、以及 `⌘K`/`Ctrl+K` 均可无损恢复列表并自动聚焦搜索框。
  - `1440px` 压缩四栏下左拖 S3 `24px` 侧边栏 1:1 增宽（`399 → 424px`）且相邻话题优先吸收（`393 → 368px`），零反向跳动。
  - 多视口响应验证：`1440px`（`216/340/393/400`）→ `1368px`（`216/340/360/361` 四栏共存）→ `1280px`（列表退让 `340/419/431`）→ `1040px`（主聊触发保 `Main+Side`，话题焦点保 `Thread+Side`）→ `820px`（平板覆盖抽屉）→ `390px`（移动全屏 Sheet）→ 拉回 `1440px`（系统退让栏位自动恢复；用户显式收起的列表保持收起不擅自弹出）。
  - 方案 A 统一会话现场记忆与槽位 3 任务栏实测（16/16 断言通过，零页面错误，另增 2 张实机截图 `07-real-tasks-side-4pane.png` / `08-real-1040-tasks-side.png` 目视复核）：A 会话未关 Thread 切去 B 再回 A 自动恢复、点 `×` 留在 A 不跳回 B 且再切换保持关闭；`1440px` 下「消息 `216`｜主聊 `341`｜本会话任务 `393`｜侧边栏 `399`」四栏并排共存且 S2 可自由拖宽；A 的本会话任务不泄漏至 B，切回 A 自动恢复；`1040px` 下自动隐藏空 `.chat-pane` 呈现 `Tasks (495) + Side (456)` 与无边框面包屑（悬停提示「切回主聊天」），点击面包屑切回 `Main+Side` 后单击顶栏任务按钮一步重新拉出 `Tasks+Side`。
  - 停靠槽位 3 群设置实测（10/10 断言通过，零页面错误，新增真机截图 `09-real-group-settings-slot3-4pane.png` 目视复核）：打开本会话任务后再点 `⚙` 群设置无缝接管槽位 3（零遮罩、零半截任务栏露出），同时打开侧边栏呈现完整四栏（`216 / 341 / 393 / 399`）；按 `Esc` 精准关闭群设置并立即还原原任务栏或带草稿的原 Thread（仅挂载 1 条 `S2`、不触发陈旧 `⌘⇧E` 聚焦、不抢占主聊天 `@`/`/` 候选浮层 `Esc`）；切会话自动关闭瞬态群设置；`⚙` 顶栏按钮与 `☑` 统一展示激活浅紫态。
  - 全部 9 张主实测截图与 5 张独立审查截图均已目视复核。

## 3. macOS 原生 `WKWebView` 实测（`948b25490`）与子 WebView 快捷键修复验证（`5435863f1`）

- **前序 macOS 原生实测（用户提供，Apple Silicon macOS 26.5.2，源码 `948b25490`）**：
  - 隔离原生客户端 + 系统级 `CGEvent` 鼠标与键盘输入验证：**S1/S2/S3 跨原生子网页拖拽防吞指针、S1 实时磁吸回弹、主聊/Thread/群设置快捷键（`⌘⇧S` / `⌘⇧E` / `⌘K` / `Esc` 与 `@`/`/` 弹层 `Esc`）、子网页 `⌘W`/`⌘\`、五列宽表聚焦、方案 A 按会话记忆、群设置停靠槽位 3 与原生网页并排**均一次通过；暴露子网页聚焦态 3 项快捷键缺口（`⌘K` 未展开已折叠列表、`⌘⇧S` / `⌘⇧E` 未透传）。
- **修复与自动化复验（`5435863f1`）**：
  - `apps/desktop/src/sidebar_browser/macos.rs`（新增纯函数 `match_macos_sidebar_shortcut` 与单元测试）与 `windows.rs` 对齐透传 `Cmd/Ctrl+Shift+S`（`toggle_conversation_list`）和 `Cmd/Ctrl+Shift+E`（`toggle_thread_focus`），不拦截无 Shift 的 `Cmd/Ctrl+S`/`E` 与 `Esc`。
  - `conversation-sidebar.tsx` 导出 `GLOBAL_CHAT_SEARCH_EVENT`，改用 `pendingSearchFocusRef` + 提交后 `useEffect` 聚焦搜索框，并统一复用 `hasBlockingOverlayOpen()`；`desktop-sidebar-host-panel.tsx` 使用 `workspaceLayoutRef` 避免 WS 重连并在 `<1024px` 守卫列表切换。
  - **自动化验证**：`cargo test --manifest-path apps/desktop/Cargo.toml`（172 通过 / 0 失败 / 3 忽略）、前端核心 Vitest 5 文件 132 项全部通过（含新增 `desktop-sidebar-host-panel.test.tsx` 4 项子 WebView 转发/提交聚焦/守卫用例）、`tsc -b && vite build` 通过、`scripts/check_source_size.py` 0 阻断。
- **macOS 原生 `WKWebView` 定向复测通过（用户提供并已逐项核验截图与 `probe.jsonl` 可读，Apple Silicon macOS 26.5.2，源码 `5435863f1` / 编译 `3872d988b`）**：
  - 4/4 全过（截图与探针事件记录见 `/tmp/crewden-feat1134-mac-evidence-r2/`，包含 `03-K-typed.png`、`05-S-first.png`、`06-S-second.png`、`08-E-first.png`、`09-E-second.png`、`10-native.png`、`11-clipboard.png`、`probe.jsonl`）：
    - 子网页获焦且列表收起态按 `⌘K`：折叠列表自动展开、搜索框精准获焦、直接键入 `beta` 命中 Beta，子网页 KeyK 计数为 `0`；
    - 子网页获焦连续按两次 `⌘⇧S`：第 1 次折叠列表、第 2 次恢复列表，网页持续获焦、组合键计数为 `0`；
    - 子网页获焦连续按两次 `⌘⇧E`：第 1 次进入 Thread 与网页并排聚焦、第 2 次还原四栏，网页持续获焦、组合键计数为 `0`；
    - 网页原生键放行回归：网页输入框实按 `⌘S`、`⌘E`、`Esc` 各收到一次，输入 `r2` 后 `⌘C`/`⌘V` 得到 `r2r2`；隔离环境已 `--stop` 并清理完毕。macOS `WKWebView` 原生验收缺口正式闭环。
