# feat-1220: 智能体页与同事页左侧列表支持左右拖拽调宽 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- `src/IM/frontend/src/hooks/use-resizable-pane-width.ts`（新增）：通用桌面左侧列表栏宽状态、容器自适应上限（`useLayoutEffect` 首帧同步测量 + `ResizeObserver` 监听）、指针拖拽（仅真实位移后正常抬起落盘、`pointercancel`/卸载/`disabled` 切换自动清理且不污染偏好）、键盘微调/复位与 `localStorage` 持久化 hook 及纯计算函数。
- `src/IM/frontend/src/components/resizable-pane-splitter.tsx`（新增）：复用 `.ws-splitter` 视觉语言的通用 1px 垂直拖拽分隔线组件（无折叠钟形拉手、无聊天专属上下文依赖）。
- `src/IM/frontend/src/features/settings/agents/agents-rail-desktop.tsx` & `agent-settings.css`：智能体桌面左侧列表（被 `AgentDetailPage`、`AgentProfilePage`、`AgentCreatePage` 共用）接入 `useResizablePaneWidth` 与 `ResizablePaneSplitter`，`.im-agent-settings-rail` 由固定 `flex: 0 0 232px` 调整为 `flex: 0 0 auto; min-width: 0;` 并以内联 `width` + `flexBasis` 驱动默认 `280px` 及实时拖拽宽度，移除重复 `lg:border-r`。
- `src/IM/frontend/src/features/people/people-directory-page.tsx` & `people-directory.css`：同事目录桌面双栏由固定 CSS Grid `clamp(300px, 27vw, 376px)` 切换为 Flex 布局（`.im-people-sidebar:not([hidden]) { flex: 0 0 auto; min-width: 0; border-right: 0; }` + `.im-people-detail { flex: 1; min-width: 0; }`）并接入 `useResizablePaneWidth`（传入 `disabled: mobile || !active`）与 `ResizablePaneSplitter`，默认宽 `280px`，移动窄屏（`< 768px`）保持全宽单栏且不渲染分隔线。
- `src/IM/frontend/src/styles/global.css`：为 `.im-agent-panel` 补齐 `min-width: 0` 防止右侧主区在窄窗/宽侧栏下撑出横向溢出；新增全局拖拽态样式 `body.im-pane-resizing`（`user-select: none; cursor: col-resize !important`）以及 `body.im-pane-resizing iframe { pointer-events: none !important; }`，防止智能体「工作」页（`agent-trajectory.tsx:301` 沙箱 `<iframe>`）在向右拖拽时吞噬指针事件。
- `src/IM/frontend/src/i18n/zh.json` & `en.json`：为智能体列表与同事列表分隔线补齐中英文 `aria-label` 文案。
- `docs/specs/im/web-chat-ux.md` & `docs/specs/im/spec.md`：归并新增桌面智能体/同事列表可调宽 Requirement 并同步索引计数（`72 → 73`）、`Covers` 摘要与 `> 对齐: feat-1220`。
- 新增及更新单元测试：`src/IM/frontend/src/hooks/use-resizable-pane-width.test.tsx`、`src/IM/frontend/src/features/settings/agents/agents-rail-desktop.test.tsx`、`src/IM/frontend/src/features/people/people-directory-page.test.tsx`。

### 既有约束

- Web 与 Crewden Desktop（macOS WKWebView / Windows WebView2）共用 `src/IM/frontend/src/`；原生 iOS 为独立 SwiftUI 单栏结构。
- 分层约束：`hooks/` 与 `components/` 不反向依赖 `features/chat/`；跨页复用采用中性原语，不把聊天页四栏上下文（`WorkspaceLayoutProvider`）泄漏到非聊天路由。
- `AGENTS.md` / CI 契约：新增生产源文件 `< 800` 行，新增测试文件 `< 400` 行；`src/IM/frontend/src/features/people/people-directory-page.tsx` 命中 `ci_change_scope.py` 的 `people` 旅程，归档审查时须在 `review.md` 核对并记录 `people/iOS` 既有原生旅程保留结论；`docs/specs/im/spec.md` 中 `Web Chat UX` 的 Requirement 计数须与 `web-chat-ux.md` 实际 `### Requirement:` 标题数一致（由 `scripts/docs_check.py` 严格校验）。
- 已有单测契约：`agents-rail-desktop.test.tsx` 断言 `agents-rail-desktop` 具有 `hidden` 与 `lg:flex` 类（仅 `>= 1024px` 展示）。
- 真实挂载点核实：智能体「工作」页路由查询参数为 `?view=work`（`agent-profile-page.tsx:35`），渲染 `<div className="agents-overview">` 与右侧沙箱轨迹 `<iframe>`（`agent-trajectory.tsx:301`）；同事页在 `!active`（待审批）态提前返回横幅不挂载 `.im-people-directory`（`people-directory-page.tsx:148–152`）。

### 可复用能力

- **复用 CSS 视觉原语 `.ws-splitter`**（`src/IM/frontend/src/styles/global.css`）：已有静止 1px `var(--im-border)`、11px 宽容指针热区（`::before`）、悬停/焦点/拖拽态 2px `var(--im-accent)` 高亮（`::after`）与 `cursor: col-resize` / `touch-action: none`（且未声明 `display`，可与 Tailwind `hidden lg:block` 正常组合），直接复用可保证与聊天页 S1 100% 视觉手感一致。
- **不直接复用 `WorkspaceSplitter` / `WorkspaceLayoutProvider`**：二者强耦合聊天四栏状态机、Artifact 侧栏、会话折叠钟形拉手与 `crewden:workspace-layout:v1` 存储结构；抽离轻量的 `useResizablePaneWidth` + `ResizablePaneSplitter` 边界更干净且不引入聊天折叠副作用。

### 相关历史

- `feat-1134-desktop-four-pane-workspace`：确立了聊天页第一条分隔线 S1 的交互与视觉标准（默认 `280px`、范围 `216px–380px`、右侧最小主区 `340px`、键盘步长 `16px / Shift 48px`、`Home` 与双击复位、偏好值与临时窄窗压缩分离）。
- `feat-795-people-discovery` / `feat-951-people-profiles`：定义了同事目录双栏桌面与单栏移动端的交互与路由契约。

## 架构总览

```mermaid
flowchart LR
  subgraph Shared["Shared Primitives (hooks + components)"]
    Hook["useResizablePaneWidth<br/>clamp / ResizeObserver / drag / localStorage"]
    Split["ResizablePaneSplitter<br/>reuses .ws-splitter (1px + 11px hit zone)"]
  end

  subgraph Agents["Agents Pages (>= 1024px)"]
    AR["AgentsRailDesktop<br/>(Detail / Profile / Work / Create)"]
    AR --> Hook
    AR --> Split
  end

  subgraph People["People Page (>= 768px)"]
    PD["PeopleDirectoryPage<br/>.im-people-sidebar + .im-people-detail"]
    PD --> Hook
    PD --> Split
  end
```

- **Before**：`AgentsRailDesktop` 写死 `flex: 0 0 232px` + `lg:border-r`；`PeopleDirectoryPage` 写死 `grid-template-columns: clamp(300px, 27vw, 376px) minmax(0, 1fr)` + `border-right`；两页均无拖拽分隔线。
- **After**：两页通过同一对轻量原语（`useResizablePaneWidth` + `ResizablePaneSplitter`）渲染默认 `280px` 宽的左侧栏与 1px 拖拽分隔线（替代原静态 `border-right` 避免双线），分别独立持久化偏好宽度，并在容器变窄时自动临时收敛而不覆盖用户偏好。

## 关键决策

1. **采用轻量独立原语 `useResizablePaneWidth` + `ResizablePaneSplitter`，复用 `.ws-splitter` 样式类而非耦合聊天 `WorkspaceLayoutProvider`**
   - 理由：智能体页与同事页只需「单侧列表宽调节 + 右侧最小宽保护 + 双击/键盘复位 + 持久化」，不需要聊天四栏焦点模式或折叠钟形拉手；直接复用 `.ws-splitter` 样式即可做到像素级一致，同时保持 `hooks/` / `components/` -> `features/*` 依赖方向单向干净。
   - 拒绝备选：在 `AppShell` 全局挂载四栏布局引擎（过度设计且污染非聊天页状态）。
   - 风险：未来若聊天页 `.ws-splitter` 样式重构需同步兼顾本组件；因 `.ws-splitter` 位于全局 `global.css` 顶层规则且无 `.chat-workspace` 前缀限定，风险极低。

2. **智能体页与同事页各自使用独立 `localStorage` 键（`crewden:pane-width:agents-rail:v1`、`crewden:pane-width:people-sidebar:v1`），默认均对齐 `280px`**
   - 理由：两页内容密度与用户习惯不同，各自记住偏好且互不覆盖聊天页 `crewden:workspace-layout:v1`；同步在 `useState` 初始化读取可保证 `AgentDetailPage` / `AgentProfilePage` / `AgentCreatePage` 路由或标签切换卸载重挂载时零闪烁。
   - 拒绝备选：共用同一个宽度键或写入聊天页存储键（会意外联动影响其他页面）。

3. **在 `AgentsRailDesktop` 内部直接返回 Fragment（`<aside>` + `<ResizablePaneSplitter className="hidden lg:block" />`）并监听父容器 `ResizeObserver`**
   - 理由：`AgentsRailDesktop` 已被 3 个智能体页面（5 个状态分支）的 flex 容器复用；收口在组件内部即可一次覆盖配置、主页、工作、加载/报错及新建全态，零改动侵入 `agent-detail-page.tsx`、`agent-profile-page.tsx`、`agent-create-page.tsx`。
   - 关键 CSS 约束：`.im-agent-settings-rail` 改为 `flex: 0 0 auto; min-width: 0;`（移除固定 `232px` `flex-basis`，避免 Flexbox 下 `flex-basis` 优先级覆盖内联 `width`），并在 `<aside>` 内联同时设置 `width` 与 `flexBasis`；`<aside>` 保持 `hidden lg:flex` 且分隔线同步 `hidden lg:block`，避免 `768px–1023px` 区间出现孤立分隔线；同时在 `.im-agent-panel` 补齐 `min-width: 0`。

4. **同事页 `.im-people-directory` 改用 Flex 布局并处理 `!active` 挂载时机**
   - 理由：相比 CSS Grid 固定三列模板，Flex 布局在「右侧无选中成员 / 加载态 / 空搜索态」及移动端隐藏侧栏时结构更自然，无空列错位问题。
   - 关键 CSS 与挂载约束：`.im-people-directory` 设为 `display: flex; flex: 1; min-width: 0; min-height: 0;`；`.im-people-sidebar:not([hidden])` 设为 `flex: 0 0 auto; min-width: 0; border-right: 0;`（移动端 `@media (max-width: 767px)` 兜底 `flex: 1 1 auto; width: auto !important; border-right: 0;`）；`.im-people-detail` 显式补齐 `flex: 1; min-width: 0;` 保持 `.im-person-profile` 居中且防溢出。`PeopleDirectoryPage` 向 `useResizablePaneWidth` 传入 `disabled: mobile || !active`，确保待审批账号在页内转为 `active` 挂载 `.im-people-directory` 时重新挂接 `ResizeObserver`。

5. **严格分离「用户偏好宽 `preferredWidth`」与「容器受限后的生效宽 `effectiveWidth`」，并保护拖拽期 `<iframe>` 与无位移点击**
   - 理由：
     - `useLayoutEffect` 首帧同步读取一次容器 `getBoundingClientRect().width` 后挂 `ResizeObserver`，避免 `768px` 窄窗首帧以 `380px` 闪现一帧后才收敛至 `339px`。
     - 当容器宽 `W > 0` 时，生效上限 `effectiveMax = Math.min(380, Math.max(216, W - 340 - 1))`，生效宽 `effectiveWidth = clamp(preferredWidth, 216, effectiveMax)`；窗口缩窄时仅压低 `effectiveWidth` 保护右侧至少 `340px`，绝不改写 `preferredWidth` 与 `localStorage`。
     - 指针拖拽维护独立的临时 `dragWidth` 预览态，**仅在发生实际横向位移（`hasMoved` / `dx !== 0`）且正常 `pointerup` 时**才将最终宽度提交到 `preferredWidth` 并持久化到 `localStorage`；单击聚焦（`dx === 0`）、`pointercancel`、组件卸载或 `disabled` 切换为 `true` 时只清掉临时拖拽预览、事件监听与 `body.im-pane-resizing`，绝不静默覆盖宽屏偏好。
     - 拖拽期间除 `body.im-pane-resizing { user-select: none; cursor: col-resize !important; }` 外，显式加 `body.im-pane-resizing iframe { pointer-events: none !important; }`，防止智能体「工作」页（`/settings/agents/<id>?view=work`）右侧原生轨迹沙箱 `<iframe>` 吞噬指针事件导致拖拽卡死。

## 接口与数据流

```ts
// src/IM/frontend/src/hooks/use-resizable-pane-width.ts
export const DEFAULT_LIST_PANE_WIDTH_PX = 280;
export const MIN_LIST_PANE_WIDTH_PX = 216;
export const MAX_LIST_PANE_WIDTH_PX = 380;
export const MIN_DETAIL_PANE_WIDTH_PX = 340;
export const SPLITTER_KEY_STEP_PX = 16;
export const SPLITTER_KEY_SHIFT_STEP_PX = 48;

export const AGENTS_RAIL_WIDTH_STORAGE_KEY = "crewden:pane-width:agents-rail:v1";
export const PEOPLE_SIDEBAR_WIDTH_STORAGE_KEY = "crewden:pane-width:people-sidebar:v1";

export interface UseResizablePaneWidthOptions {
  storageKey: string;
  defaultWidth?: number;
  minWidth?: number;
  maxWidth?: number;
  minContentWidth?: number;
  /** Element whose width (or parentElement width when observeParent=true) bounds max rail width. */
  containerRef: React.RefObject<HTMLElement | null>;
  observeParent?: boolean;
  disabled?: boolean;
}

export interface ResizablePaneWidthState {
  width: number;
  minWidth: number;
  maxWidth: number;
  isDragging: boolean;
  startDrag: (event: React.PointerEvent<HTMLElement>) => void;
  resetWidth: () => void;
  nudgeWidth: (deltaPx: number) => void;
}
```

数据流：
1. **初始化与首帧测量**：同步读取 `localStorage.getItem(storageKey)`，非法/缺失值安全回退 `280` 并 clamp 至 `[216, 380]`；当 `!disabled` 时，`useLayoutEffect` 先同步读取目标容器 `getBoundingClientRect().width`，再挂 `ResizeObserver` 持续更新 `containerWidth`（环境不支持或未布局为 `0` 时 `effectiveMax = maxWidth`）；当 `disabled` 切换为 `true` 时立即中断任何在途拖拽并清理 `body.im-pane-resizing`。
2. **指针拖拽**：仅响应主按键（`event.button === 0`）且 `!disabled`，`event.preventDefault()`，记录 `startX` 与当前 `effectiveWidth`，给 `document.body` 挂 `im-pane-resizing`（防选字、锁定 `col-resize` 光标并置 `iframe { pointer-events: none !important }`），`window` 监听 `pointermove` 实时更新临时 `dragWidth` 并标记 `hasMoved`（当 `dx !== 0`）。
   - 正常 `pointerup`：清理监听、body 类与临时预览；**仅当 `hasMoved` 为 `true`** 时将最终合法宽度提交到 `preferredWidth` 并写入 `localStorage`。
   - `pointercancel` / 组件卸载 / `disabled` 变 `true`：清理监听、body 类与临时预览，**不提交未确认位移、不覆盖 `preferredWidth` 与 `localStorage`**。
3. **键盘与双击**：`ResizablePaneSplitter` 暴露标准 `role="separator"`、`tabIndex={0}`、`aria-orientation="vertical"`、`aria-label`、`aria-valuenow/min/max`；`ArrowLeft`/`ArrowRight` 按 `16px`（`Shift` 为 `48px`）基于当前 `effectiveWidth` 步进至 `[minWidth, effectiveMax]` 并立即持久化；`Home` 与 `onDoubleClick` 复位 `preferredWidth` 为 `280px` 并立即持久化。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | `src/IM/frontend/src/` 新增共享拖拽原语并接入智能体页与同事页；通过 Vitest 单测、真实 Chromium 多视口交互实测与关键旅程录屏验证 |
| `Desktop (macOS)` | `shared` | 桌面主窗口 WKWebView 直接加载同一套 `src/IM/frontend/src/` 静态前端，无独立宿主代码变更；交互语义与 Web 完全共享 |
| `Desktop (Windows)` | `shared` | 桌面主窗口 WebView2 直接加载同一套 `src/IM/frontend/src/` 静态前端，直接解决用户截图反馈的 Windows 智能体页分隔线不可拖动问题 |
| `iOS` | `platform-exempt` | 原生 SwiftUI 客户端为单栏列表→详情推送结构，不存在桌面双栏水平分隔线；同事/智能体原生入口保持不变（按关键场景复核核对 `people/iOS`） |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 纯前端双栏布局与浏览器本地持久化偏好，不涉及节点侧运行逻辑、RPC 或配置变更 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 组 1（代码、契约与前端体验合并独立审查） | 1. 共享拖拽原语及智能体/同事页接线是否正确、无事件/监听/存储泄漏、窄窗点击不污染偏好、Work 页 `<iframe>` 不截断拖拽、满足边界约束与既有单测；2. 最终 canonical delta-spec（`web-chat-ux.md` + `spec.md` 计数）与实现一致，`people/iOS` 关键场景保留理由成立；3. Web 真实界面上智能体页（配置/公开主页/工作 `?view=work`/新建）与同事页的默认 280px 视觉协调、拖拽手感、双击复位、窄窗保护（含 `768×840` 长姓名与按钮排版）与移动单栏无回归 | `change-code-review` + `frontend-experience-review`（交付前冻结提交） | 独立审查者核对冻结 diff、Vitest 测试与 `docs_check` 输出，并基于本轮活栈 / 真实 Chromium 实测截图、DOM 几何测量证据及关键旅程录屏帧（覆盖 `1280×840`、`1024×768`、`768×840`、`390×844` 视口）独立判真 |

**关键旅程录屏**: 录制 1 条桌面关键旅程录屏（Chromium `1280×840`，带光标与点击高亮，转码保存至 `~/.cache/nano-evidence/journeys/feat-1220-resizable-agents-and-people-rails/01-agents-and-people-resizable-rails.mp4` 及 `README.md`），覆盖：智能体详情页默认 280px → 拖拽调宽至 ~350px → 切换 `?view=work`（跨轨迹 iframe 拖拽调窄再拉宽）与新建页并刷新保持宽度 → 双击分隔线恢复 280px → 切至同事页默认 280px 拖拽调宽、刷新保持、窗口缩窄保护右侧与拉宽恢复偏好；录后用 `ffmpeg` 抽关键帧自看确认并在最终回复中交付给用户（不提交到仓库）。

## 契约层增量 (delta-spec)

- `docs/specs/im/web-chat-ux.md`（**ADDED**）：新增 `### Requirement: 智能体页与同事页桌面左侧列表支持与聊天页一致的左右拖拽调宽与独立持久化`，包含 3 条 Scenario：
  1. `智能体页桌面左侧列表默认 280px、拖拽调宽（含工作页轨迹 iframe 穿透保护）与双击/键盘复位`（覆盖 `>= 1024px` 详情/公开主页/工作 `?view=work`/新建全分支，`216px–380px`、右侧 `>= 340px`、页内切换与刷新持久化）；
  2. `同事页桌面左侧列表默认 280px、拖拽调宽复位与移动窄屏单栏保持`（覆盖 `>= 768px` 双栏独立拖拽与 `< 768px` 单栏无分隔线）；
  3. `窄窗临时保护右侧主区不覆盖用户偏好且三页宽度偏好独立`（覆盖缩窗收敛、单击不污染偏好、拉宽复原与聊天/智能体/同事三页互不干扰）。
  - **既有保留范围**：聊天页四栏分隔线及高斯曲线折叠拉手（`feat-1134`）、智能体页 `< 1024px` 隐藏桌面侧栏、同事页 `< 768px` 单栏返回导航均保持不变。
- `docs/specs/im/spec.md`（**MODIFIED**）：同步 `> 对齐: feat-1220`，更新 `Canonical Areas` 表中 `Web Chat UX` 行的 `Covers` 摘要（补充智能体页与同事页桌面左侧列表 280px 默认宽与可拖拽调宽）及 `Requirements` 计数 `72 → 73`。
- 随包内置 Skill（`packages/personal-assistant/assets/skills/`）：无影响（不涉及工具、权限、配置项或工作模式变化）。

## 风险与回退

- **风险 1**：`AgentsRailDesktop` 处于不同父容器（`flex h-full overflow-hidden` 与 `.agents-overview`）时，若右侧面板缺少 `min-width: 0` 可能在拖到 `380px` 时产生横向滚动，且 `agent-detail-page.tsx:1830` 的 `renderDetailState` 未用 `.im-agent-panel`。
  - 缓解：在 `.im-agent-panel` 补充 `min-width: 0`，并在 `1024px` 与 `1280px` 真实 Chromium 实测核验正常态与加载/报错态下 `document.documentElement.scrollWidth <= window.innerWidth`。
- **风险 2**：智能体工作页（`?view=work`）右侧沙箱轨迹 `<iframe>` 可能截断指针事件。
  - 缓解：通过 `body.im-pane-resizing iframe { pointer-events: none !important; }` 在拖拽期屏蔽 iframe 指针捕获，并在真实 Chromium 工作页实测拖过 iframe 区域。
- **风险 3**：同事页由 Grid 切为 Flex 后，空结果态、`768px` 窄窗长姓名/按钮排版或移动窄屏切换可能出现错位。
  - 缓解：`.im-people-detail { flex: 1; min-width: 0; }` + `@media (max-width: 767px)` 强制 `width: auto !important; flex: 1 1 auto;`，并在 `768×840`（含长中英文姓名与 `Edit profile`）与 `390×844` 真实 Chromium 实测。
- **回退**：单 commit 纯前端隔离改动，直接 `git revert` 即可无副作用回退；客户端 `localStorage` 中新增的独立键不会影响旧版本。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 前端开发/预览服务器（隔离验证用） | 停止对应隔离测试进程（`./scripts/e2e-down.sh` 或终止隔离 Vite 进程） | 在 worktree 内运行 `npm --prefix src/IM/frontend run dev -- --host 127.0.0.1 --port <free-port>`（或通过隔离 IM + 前端静态构建启动） | `curl -fsS http://127.0.0.1:<free-port>/` 返回 200 |

**Review 驱动方式**:
1. 在 worktree 运行前端单测与构建：`npm --prefix src/IM/frontend test -- src/hooks/use-resizable-pane-width.test.tsx src/features/settings/agents/agents-rail-desktop.test.tsx src/features/people/people-directory-page.test.tsx` 与 `npm --prefix src/IM/frontend run build`。
2. 在真实 Chromium（Playwright）中针对本轮隔离运行实例打开：
   - `/settings/agents/<owned-id>`（`AgentDetailPage` 配置页）
   - `/settings/agents/<owned-id>?view=work`（`AgentProfilePage` `.agents-overview` + 原生轨迹 `<iframe>` 跨 iframe 拖拽）
   - `/settings/agents/<other-id>`（他人公开助手主页 `.agents-overview`）
   - `/settings/agents/new`（`AgentCreatePage` 新建页）
   - `/people` 与 `/people/<user-id>`（`PeopleDirectoryPage` 双栏与单栏）
   实测默认 `280px`、拖拽调宽至 `350px`/`220px`、刷新与页内切换持久化、双击与 `Home` 复位 `280px`、方向键微调、窄窗单击不污染偏好与缩窗保护/拉宽复原（`1280×840`、`1024×768`、`768×840` 含长姓名与按钮排版）、以及移动窄屏单栏（`390×844`），核对截图、几何尺寸及关键旅程录屏关键帧。

**验收前置**: 无（本机已具备 Node 24、Playwright Chromium 与 `ffmpeg`，不依赖外部账号或第三方凭据）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 共享左侧栏拖拽原语与智能体/同事页接入 | 无 | — | `src/IM/frontend/src/hooks/use-resizable-pane-width.ts`、`src/IM/frontend/src/components/resizable-pane-splitter.tsx`、`src/IM/frontend/src/features/settings/agents/{agents-rail-desktop.tsx,agent-settings.css}`、`src/IM/frontend/src/features/people/{people-directory-page.tsx,people-directory.css}`、`src/IM/frontend/src/styles/global.css`、`src/IM/frontend/src/i18n/{zh,en}.json`、对应单测、`docs/specs/im/web-chat-ux.md` 与 `docs/specs/im/spec.md` | `[reviewer]` 在真实浏览器中验证智能体页（配置/他人公开主页/工作 `?view=work` 跨轨迹 iframe/新建）与同事页左侧列表均默认 280px、拖拽 216–380px 平滑无选字不卡顿、双击/Home 复位、方向键微调、刷新与页内切换持久化且三页互不干扰、窄窗单击不污染偏好且保护右侧无溢出（含 `768×840` 同事页排版）拉宽复原、移动窄屏保持单栏且无分隔线；视觉与聊天页 S1 协调。<br>`[worker]` 新增及既有单测全绿（含窄窗单击不污染偏好、`pointercancel`/`disabled` 清理与 `body.im-pane-resizing` 覆盖）、`npm --prefix src/IM/frontend run build` 通过、真实 Chromium 多视口截图/几何断言与 1 条关键旅程录屏（`~/.cache/nano-evidence/journeys/feat-1220-resizable-agents-and-people-rails/`）落盘自检可复核、`docs_check` / `check_platform_parity` / `check_desktop_acceptance` / `check_source_size` / `check_change_unit_archived` 全部通过。 |
