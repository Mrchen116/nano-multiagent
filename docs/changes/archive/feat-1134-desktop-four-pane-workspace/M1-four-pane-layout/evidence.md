# M1 验收证据：桌面端四栏工作台自适应布局与聚焦交互

- **Unit**: `feat-1134-desktop-four-pane-workspace`
- **Branch**: `unit/feat-1134-desktop-four-pane-workspace`
- **Verified HEAD**: `831ff0478`

## 1. 自动化构建与单测 / 集成测试

- **前端生产构建（`tsc -b && vite build`）**:
  - 命令：`cd src/IM/frontend && npm run build`
  - 结果：通过（`✓ built in 8.48s`，0 TypeScript 错误）。
- **核心与回归 Vitest 套件（12 个测试文件，303 项用例）**:
  - 命令：`cd src/IM/frontend && ./node_modules/.bin/vitest run src/features/chat/workspace-layout.test.ts src/features/chat/four-pane-workspace.test.tsx src/features/chat/artifacts/artifact-workspace.test.tsx src/features/chat/artifacts/artifact-thread-mobile.test.tsx src/features/chat/artifacts/sidebar-shell.test.tsx src/features/chat/components/thread-column.test.tsx src/features/chat/components/thread-chat-parity.test.tsx src/features/chat/components/message-pane.test.tsx src/features/chat/chat-workspace.integration.test.tsx src/features/chat/ime-guard.test.tsx src/app/shell/app-shell.test.tsx src/i18n/i18n.test.ts`
  - 结果：**12 passed (12) / 303 passed (303)**。
  - 新增专项测试：
    - `workspace-layout.test.ts`（9 项）：`1440px` 四栏共存、`1280px` 退让列表、`1040px` 按焦点保护 `Thread+Side` 或 `Main+Side`、用户主动收起与自动退让隔离、欢迎页禁止收起、`thread-focus`/`thread-side`/`side-focus` 4 态、`ConversationTasksPanel` 384px 宽度预算、`localStorage` 持久化与旧 `crewden:artifact-panel-width:v1` 迁移、`applySplitterResize` 在 `1440px` 压缩态 1:1 跟手与 `1680px` 严格 `Thread → Main → List` 相邻优先顺推、奇数像素 `Math.floor` 零超宽保证。
    - `four-pane-workspace.test.tsx`（8 项）：`thread-focus → open side → thread-side → close side → Esc` 完整链路、`pairSideRatio` 不污染普通 `side` 偏好宽、S1 左拖阈值松手前实时折叠与未松手回弹、`preCollapseListWidth` 保真持久化、S1 悬停收起弧 + 左侧主导航激活态 `聊天` 点击恢复、键盘方向键微调与双击复位、压缩 4 栏 S3 1:1 调宽、`thread-side → side-focus → closePanel() → thread-focus`、`SidebarLauncher[role="menu"]` 与真实弹层菜单的 `Escape` 优先级隔离、欢迎页禁用收起守卫。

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
  - 全部 6 张主实测截图与 5 张独立审查截图均已目视复核。
