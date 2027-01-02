# feat-1275: 助手设置聚焦层级与目录页体验重构（B1） — 技术方案

> 对齐: spec.md v1（基线 `origin/develop@7ef65066d`）

## Changelog

## 现状分析

### 涉及范围

- **路由与详情挂载入口**：
  - `src/IM/frontend/src/features/settings/agents/agent-profile-page.tsx`（235 行）：`/settings/agents/:agentId` 的实际路由挂载入口（`router.tsx:148`）。当拥有者浏览全局助手「工作」页（`?view=work`）时，该组件卸载 `AgentDetailPage` 并直接渲染 `AgentIdentity` + `AgentSettingsButton` + `AgentNavigation`；此外第 125 行含硬编码中文 `'Agent 已删除'`。
  - `src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx`（2880 行存量）：拥有者浏览非 `work` 视图及设置页（`?view=config`、`?view=channels`）的主面板；持有 `draft`、`baseConfig`、既有 `jumpTarget` ref（L1226–1246）及 `useBlocker`（L1785–1792）草稿离开守卫。
  - `src/IM/frontend/src/features/settings/agents/agent-detail-navigation.tsx`（248 行）：承接 `AgentIdentity`、`AgentSettingsButton`、`AgentNavigation`、`SettingsIndex`，是新组件 `FocusedAgentSettingsHeader` 与 `AgentSettingsSidebarNav` 的落点。
  - `src/IM/frontend/src/features/settings/agents/agent-lifecycle.tsx`：提供顶栏「管理 ▾」与停用/启用/删除按钮，含 6 处中文 `'Agent'` 硬编码（L117/121/123/200/295/355）。
- **样式与响应式布局**：
  - `src/IM/frontend/src/features/settings/agents/agent-details.css`（289 行）与 `agent-settings.css`（1456 行存量）：管理主页、设置页单/双栏容器查询（`@container (max-width: 820px)` / `@container (max-width: 640px)`）与目录页排版。
- **助手目录与左栏**：
  - `src/IM/frontend/src/features/settings/agents/agents-list-page.tsx`（94 行）：`/settings/agents` 目录页，持有「创建助手」「从其他团队导入助手」按钮。
  - `src/IM/frontend/src/features/settings/agents/agent-directory.tsx`（93 行）：被目录页与桌面左栏复用的搜索与「我的 / 团队」筛选器，含硬编码中文空态「智能体」。
  - `src/IM/frontend/src/features/settings/agents/agents-rail-desktop.tsx`（121 行）：桌面左栏，L66 含硬编码 `'智能体'`。
  - `src/IM/frontend/src/features/settings/agents/personal-agent-entry.tsx`（165 行）与 `agent-row.tsx`（121 行）：渲染个人助手入口与普通助手行。
- **文案与随包内置手册同步**：
  - `src/IM/frontend/src/i18n/zh.json`：统一 `shell.tabs.agents`、`shell.userMenu.newAgent` 与残余用户面「智能体 / Agent」文案。
  - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md`（L91）：同步「智能体页」→「助手页」，使主 PA 引用界面路径与新版导航保持一致。
- **原始基线对照素材**：
  - `/Users/czj/.codex/visualizations/2026/12/30/01a2c707-4a4f-7fa0-9aa7-74d860b74ee8/Crewden-UX-handoff.md` B1 节及实拍基线截图 `Crewden-UX-evidence/B1-1.png`（目录创建按钮孤立与整行节点名）、`B1-2.png`（称呼混用）、`B1-3.png`（390px 手机端 4 行顶栏占 238px 挤压正文）。

### 既有约束

- 遵循 `SPEC.md` 与 `AGENTS.md` 分层红线：不修改后端 API、不触及 `packages/product-contracts` 或 DSH 运行时。
- 遵循 `scripts/check_source_size.py`：原本 `<=800` 行的生产源码文件（如 `agent-detail-navigation.tsx`、`agent-profile-page.tsx`、`agent-directory.tsx`、`agents-list-page.tsx`、`agent-row.tsx`）修改后均须保持 `<=800` 行；`agent-detail-page.tsx` 为既有存量，将新增专注头与单层导航组件封装在 `agent-detail-navigation.tsx` 中，避免主文件膨胀。
- 保持所有深链（`?view=overview`、`?view=work`、`?view=config`、`?view=channels` 等）兼容；遵守 `agent-detail-page.tsx:1233` 的切换重设草稿逻辑与 `L1785-1792` 的 `useBlocker` 全 `?view=` 变更拦截契约。
- 遵循 `useIsMobile()` 断点（`< 768px`，`src/IM/frontend/src/hooks/use-is-mobile.ts:4`）与跨 768px 视口保持 `AgentChannelsPanel` 弹窗草稿不卸载约束（`agent-detail-page.test.tsx:204`）。
- 遵循 `docs/product/web-im-principles.md` 与 `feat-1188` 视觉令牌：暖黄 `--im-hero` 在设置态唯一聚焦「保存」，非设置态唯一聚焦「发消息」。

### 可复用能力

- **复用** `agent-detail-page.tsx:1226-1246` 既有的 `jumpTarget` ref 与 `useEffect([activeSection])` 滚动聚焦机制（含 `delete` 特殊定位），直接承接「外部连接 → 配置分组」跳转，不另建平行 ref。
- **复用** `agent-detail-page.tsx:1785-1792` 既有的 `useBlocker` + `leavingForChat` + `beforeunload` 草稿守卫，所有离开 `config`（含切至 `channels`、返回来源页、切左栏助手、点发消息、返回目录）统一走同一离开确认弹窗。
- **复用** `AgentLifecycleAction`、`useIsMobile()` 与既有 `agent-back` 返回目录按钮。
- **改造** `AgentNavigation`、`SettingsIndex` 与 `AgentDirectory`：新增 `FocusedAgentSettingsHeader`、`AgentSettingsSidebarNav` 及 `AgentDirectory` 的非 rail `toolbarActions` 插槽，并给 `AgentRow` 增加默认 `true` 的可选 `showDevice?: boolean`。

### 相关历史

- `feat-1188-calm-commercial-palette`（`#984`）：确立全站浅紫 + 暖米黄配色令牌。
- `feat-1202-consumer-settings-ux`（`#1024`）：完成 B1 轻量部分（隐藏目录行 `agent_id`、保留按 ID 搜索、统一大部分中文称呼为「助手」、手机设置态收起一级标签）。
- `feat-1207-engine-brand-ux`（`#1025`）：引入品牌引擎卡片与模型标签统一。

## 架构总览

改造聚焦「实际路由入口贯通 `returnView`」「设置态单行专注头 + 单层统一导航」「目录内聚工具条与无闪烁按需设备名」三处结构边界：

```mermaid
flowchart LR
  subgraph Profile["AgentProfilePage (/settings/agents/:agentId)"]
    WorkView["?view=work（卸载 DetailPage）\n点 ⚙ → navigate(?view=config, state:{returnView:'work'})"]
  end

  subgraph Detail["AgentDetailPage"]
    Browse["浏览态（overview / abilities / automation / sessions）\nAgentIdentity + ⚙（带当前页作 returnView）+ 暖黄发消息 + agent-tabs-row"]
    Settings["专注设置态（config / channels）\nFocusedAgentSettingsHeader（← 返回来源页 + 身份 + 管理 + 轻量发消息）\n.agent-settings-layout（CSS 响应式不卸载）\n├─ AgentSettingsSidebarNav（单层：资料/模型/协作/设备/删除 + 外部连接）\n└─ 正文区（config 表单 或 channels 面板）"]
  end

  WorkView -- "location.state.returnView='work'" --> Settings
  Browse -- "location.state.returnView=currentView" --> Settings
  Settings -- "点 ← 返回（经 useBlocker 守卫）" --> WorkView
  Settings -- "点 ← 返回（经 useBlocker 守卫）" --> Browse
```

## 关键决策

1. **桌面端设置态保留可调宽左侧助手目录栏，收起右侧主区多余导航层级**
   - *理由*：桌面端存在多助手快速切换与“从左栏切换至个人助手或其他助手时触发未保存草稿拦截”的既有契约（`agent-detail-page.test.tsx:277`）。右侧主区从 4 条叠放横栏压缩为「单行 `FocusedAgentSettingsHeader` + 单层 `AgentSettingsSidebarNav`」后，层级已降至最简且不损失切换效率。
   - *拒绝备选*：全屏隐藏 `AgentsRailDesktop`（破坏既有左栏草稿拦截契约与批量切换效率）。
2. **通过 React Router `location.state.returnView` 贯通 `AgentProfilePage` 与 `AgentDetailPage`，支持从「工作」等任意页进设置并原路返回**
   - *理由*：真实路由在 `?view=work` 时会卸载 `AgentDetailPage` 并由 `AgentProfilePage` 承载 `⚙` 入口；仅把返回目标存在 `AgentDetailPageContent` 内部 state 会导致从「工作」进设置时丢失来源。将 `returnView` 写入 `location.state`（`AgentProfilePage` 传 `{ returnView: work ? "work" : "overview" }`，`AgentDetailPage` 传 `{ returnView: currentNonSettingsSection }`），并在 `config ↔ channels` 切换时原样透传 `location.state`、`agentId` 变化或目标对当前 `work_mode` 不可用时安全回落 `"overview"`。
   - *文案与可访问性*：当 `returnView === "overview"`（含 `?view=config` 直链默认）时按钮名为「概览 / Overview」（配 `←` 图标）；当来自其他页（如 `work`）时显示「返回工作 / Back to Work」（`abilities` →「返回能力」，`automation` →「返回自动化」，`sessions` →「返回对话」）。
3. **设置态严格沿用既有 `useBlocker` 草稿守卫与 CSS 响应式 `.agent-settings-layout`，不重造平行守卫**
   - *理由*：核查源码确认 `agent-detail-page.tsx:1233` 在每次 `activeSection` 切换后将 `draft` 重置为 `baseConfig.current`，而 `L1785-1792` 的 `useBlocker` 已拦截全部 `?view=` 变更（含 `config → channels` 和 `config → returnView`），天然满足 `spec.md`「未保存时切外部连接或返回均触发离开确认」。同时 `config` 与 `channels` 均渲染在同一个 `.agent-settings-layout` 容器内，通过 CSS 断点切换桌面左侧栏与窄屏顶部横向条，不按 `isMobile` 分支卸载 `AgentChannelsPanel`，保证跨 768px 断点时外部连接草稿完整保留。
4. **将「外部连接」并入 `AgentSettingsSidebarNav` 单层导航，复用既有 `jumpTarget` ref 承接跨页定位**
   - *理由*：消除独立的 `助手设置 | 外部连接` 二级条与手机端原生 `跳转到` `<select>`。在 `channels` 点击任一配置分组（如「模型与推理」）时，写入既有 `jumpTarget.current = groupId` 并调用 `setActiveSection("config")`（透传 `returnView` state），由现有 `useEffect([activeSection])` 自动滚动并聚焦 `[data-group="model"]`。
5. **手机窄屏（`< 768px` / `390×844`）专注头保留返回目录键与安全换行，双行总高控制在 ~104px**
   - *理由*：保留移动端左端 `agent-back`（`<ChevronLeft />`，`aria-label={t("agents.title")}`）以确保用户可一步返回 `/settings/agents` 目录并沿用 `agent-edit.test.tsx:832` 的草稿拦截；紧接 `32px` 头像与可截断名称（`min-width: 0; text-overflow: ellipsis`）；右侧为紧凑「← 概览/工作」返回按钮、纯图标轻量「发消息」（保留 `aria-label={t("chat.contacts.message")}`，取消暖黄底色避免与「保存」抢主操作）与「管理 ▾」。当助手处于已停用态（`AgentLifecycleAction` 渲染「启用」+「删除助手」两按钮）或名称极长时，右侧操作组允许在次行自动折行（`flex-wrap: wrap`）而不发生截断或横向溢出；正常启用态保持单行约 52px + 横向滚动胶囊条约 44px，首屏直接露出第一个可编辑表单卡片。
6. **目录页通过 `AgentDirectory.toolbarActions` 收拢操作区，设备名消歧基于未过滤全量自有助手（含个人助手）计算**
   - *理由*：`AgentDirectory` 新增可选 `toolbarActions?: ReactNode`（仅 `!rail` 渲染于 `.agent-directory-toolbar` 内，与搜索框、「我的 / 团队」处于同一 `max-width: 960px` 居中容器）；`AgentsListPage` 将「从其他团队导入助手」与「创建助手」经 `toolbarActions` 传入。设备名显示判定在搜索过滤**之前**针对全部自有助手（`ownedManaged` + 个人助手 `bound`）计算 `distinctNodeNames.size > 1 || hasDuplicateDisplayName`，再传入 `AgentGroups` → `AgentRow(showDevice)`，避免搜索收窄后设备名突然闪烁消失，也覆盖 PA 与普通助手同名/跨设备的场景。
7. **全量收口中文「助手」称呼（含 `agent-lifecycle.tsx`、`agent-profile-page.tsx` 与随包文档 `web-im-and-agents.md`）**
   - *理由*：统一主导航、左栏、目录空态、管理菜单、状态提示与随包手册为「助手」（保留「个人助手」与技术标识字段 `Agent ID`），并显式同步更新既有测试预期（见 §测试迁移与回归清单）。

## 接口与数据流

### 组件接口变更（均为内部前端接口，无后端/契约变化）

1. **`FocusedAgentSettingsHeader`**（位于 `agent-detail-navigation.tsx`）：
   - Props：`avatar`, `name`, `badge?`, `device?`, `status?`, `agentStatus?`, `returnLabel`（如 `概览` / `返回工作`）, `onReturn`, `onBackToList`（移动端返回 `/settings/agents`）, `messageAction`（轻量发消息按钮节点）, `lifecycleAction`（`AgentLifecycleAction` 节点）。
2. **`AgentSettingsSidebarNav`**（位于 `agent-detail-navigation.tsx`，取代原设置态 `SettingsIndex` + `agent-subnav` 组合）：
   - Props：`personal: boolean`, `activeSection: "config" | "channels"`, `onSelectConfigGroup: (groupId: string) => void`, `onSelectChannels: () => void`。
   - 渲染结构：桌面宽屏为左侧 `168px` 固定纵列（基础分组 + 分割线 + `外部连接`）；容器收窄至单栏断点（`@container (max-width: 820px)` 及移动端 `< 768px`）自动切换为单行横向可滚动胶囊条（`overflow-x: auto; flex-wrap: nowrap`），不再渲染原生 `跳转到` `<select>`。
3. **`AgentDirectory`**（位于 `agent-directory.tsx`）：
   - 新增可选 prop：`toolbarActions?: ReactNode`（仅 `!rail` 时渲染在顶栏工具区右侧）。
   - 在过滤前基于全部自有助手（`ownedManaged` + 个人助手 `bound`）计算 `shouldShowManagedDevice(ownedAgents, personalBinding, personalContact)`，透传 `showDevice` 至 `AgentGroups` → `AgentRow`。
4. **`AgentRow`**（位于 `agent-row.tsx`）：
   - 新增可选 prop：`showDevice?: boolean`（默认 `true`，保证既有独立单测 `agent-row.test.tsx` 行为不变）。
5. **`returnView` 状态流**：
   - 类型：`type AgentReturnView = "overview" | "work" | "sessions" | "abilities" | "automation"`。
   - 进入设置：`setSearchParams({ view: "config" }, { state: { returnView } })`（在 `AgentProfilePage` 与 `AgentDetailPage` 两处入口统一传入）。
   - 在 `config` ↔ `channels` 之间切换：`setSearchParams({ view: next }, { replace: true, state: { returnView } })` 保留来源页；当 `agentId` 变化时从新路由的 `location.state?.returnView` 重读（缺省为 `"overview"`）。
   - 返回来源页：`setSearchParams({ view: safeReturnView }, { replace: true })`（若 `safeReturnView === "work"` 且当前为非 global 助手则回落 `"overview"`），天然受 `useBlocker` 草稿守卫拦截。

### 随包内置 Skill Context 影响说明（Agent Context Engineering）

- **Consumer**：主 PA 在用户询问 Crewden Web 界面管理/删除助手路径时按需读取 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md`。
- **Context Lifecycle**：无常驻 Prompt 增量；该文档属于按需读取参考文件（`references/*.md`），本次仅修正 1 处术语漂移。
- **Before / After**：`web-im-and-agents.md:91`「均可在**智能体页**顶部」→「均可在**助手页**顶部」，与前端 `shell.tabs.agents` 重命名为「助手」保持一致，不改变任何工具参数、权限边界或行为决策。
- **Validation**：经 `docs-check` 与 Stage 4 编组 1（合并 `agent-context-review`）核对 diff 确认无语义漂移。

### 既有测试迁移与回归清单（针对默认 `?view=config` 与称呼变更）

- `src/IM/frontend/src/features/settings/agents/agent-detail-page.test.tsx`：原默认 `config` 挂载后直接点一级标签（`能力`/`对话`）或断言 `设置` 按钮 `aria-pressed="true"` 的用例，更新为先点专注头「概览」退出设置态（同时验证进入专注设置头、单层导航切 `外部连接`、再切回分组与返回来源页）。
- `src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx`：核对 L151（脏草稿切 `Work`）与 L832（390px 手机端验证 `Agents` 返回键、底部聊天 tab、`Message` 按钮与 `Overview` 返回按钮的草稿拦截）——专注头保留移动端 `Agents` 返回键、`Overview` 返回按钮与轻量 `Message` 按钮，L832 完整保持通过；L151 若默认在 `config` 下测离开至其他 tab，改经专注头退出/切至 `Channels` 验证同等草稿拦截语义。
- `src/IM/frontend/src/features/settings/agents/agent-features-panel.test.tsx`、`agent-prompt-preview.test.tsx`：核对默认 `config` 挂载后的入口点击路径。
- `src/IM/frontend/src/i18n/i18n.test.ts`（L44）、`src/IM/frontend/src/app/App.test.tsx`（L94）、`src/IM/frontend/src/features/settings/agents/agents-list-page.test.tsx`（L66–72）、`agent-lifecycle.test.tsx`、`agent-profile-page.test.tsx`：同步中文「助手」称呼预期，并补充目录工具条、单设备/多设备/同名设备名消歧、390px 专注头（含已停用态换行防溢出）及 `AgentProfilePage(work) → AgentDetailPage(config) → work` 全链路回归测试。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
| --- | --- | --- |
| `Web` | `shared` | 核心改造落于 `src/IM/frontend/src/features/settings/agents/` 与 `i18n/zh.json`；以 Vitest 单元测试 + 真实 `--profile daily` 隔离后端 Chromium 双视口（`1280×800` 与 `390×844`）实测、截图与录屏验证（M1）。 |
| `Desktop (macOS)` | `shared` | Crewden Desktop 主窗口直接复用 `src/IM/frontend` 同一套助手设置与目录 UI，无原生宿主/IPC/桌面系统操作变更；由共享 Web 实测与 `tsc`/`vite build` 覆盖（M1）。 |
| `Desktop (Windows)` | `shared` | 同 macOS Desktop，主窗口 WebView 共享前端 UI，无 Windows 平台特有交互改动（M1）。 |
| `iOS` | `platform-exempt` | 原生 SwiftUI 客户端采用单栏原生 `NavigationStack` 推入式导航，不存在桌面 6 层导航或 Web 390px 四行顶栏挤压问题；本次不改后端与跨端契约。因改动触及 `agent-directory.tsx`/`agents-list-page.tsx`（命中 CI `people` 场景）与 `agent-detail-page.tsx`（命中 CI `settings` 场景），Stage 4 `review.md` 须在五端关键场景复核表中同时核验并登记 `people/iOS`（`src/IM/ios/UITests/LocalFirstLaunchUITests.swift`）与 `settings/iOS`（`src/IM/ios/Tests/AgentContractsTests.swift`）两项 `retained`。 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 纯前端布局、导航与文案同步（含 1 处随包文档术语同步），不涉及 `apps/node` 守护进程或 CLI 执行逻辑。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
| --- | --- | --- | --- |
| 编组 1：代码、契约与随包手册审查 | 1. `AgentProfilePage` ↔ `AgentDetailPage` 的 `returnView` 贯通、`useBlocker` 草稿守卫、单层导航 `jumpTarget` 跳转及跨 768px 外部连接草稿保持是否闭合？<br>2. 目录 `toolbarActions`、全量未过滤设备名消歧、中英文称呼统一（含 `agent-lifecycle.tsx`/`agent-profile-page.tsx`）与 800 行源码门禁是否全部通过？<br>3. `docs/specs/im/agents-nodes.md` 契约增量、`people/iOS` + `settings/iOS` 复核表及随包手册 `web-im-and-agents.md` 术语同步是否准确无漂移？ | `change-code-review` + `agent-context-review`（Stage 4，合并同组） | 审查最终 diff、新增与既有 Vitest 回归套件、`tsc -b`、`vite build`、`check_source_size.py`、`check_platform_parity.py`、`check_change_unit_archived.py`、`./scripts/docs-check`、delta-spec 与随包文档 diff。 |
| 编组 2：前端视觉与交互体验审查 | 1. `1280×800` 与 `390×844` 下「从禅的工作页进入专注设置 → 改默认模型（含未保存返回拦截与保存）→ 切换外部连接与配置分组 → 返回工作页」是否流畅清晰、无层级冗余或视觉抢戏？<br>2. 手机 390px 正常态与已停用态专注头均无挤压/横向溢出，且首屏露出可编辑表单正文？<br>3. 宽屏目录工具区与列表对齐、单设备隐藏重复节点名与多设备/同名显示设备名是否直观？ | `frontend-experience-review`（Stage 4） | 基于隔离 `--profile daily` 活栈 + Playwright Chromium 真实操作，交接活栈地址、`.e2e-daily.json`、`1280×800` 与 `390×844` 实拍截图及关键旅程录屏，由独立审查者按原基线 `B1-1.png`～`B1-3.png` 前后对照核验。 |

**关键旅程录屏**: 需要录制；在最终受审版本使用 `--profile daily` 隔离活栈与 Playwright Chromium，分别在 `1280×800`（桌面端）与 `390×844`（手机端）录制连续关键旅程（目录页 → 进入「禅」工作页 → 点设置进入专注设置 → 体验未保存拦截 → 修改默认模型并保存 → 单层导航切换「外部连接」再切回「模型与推理」→ 点返回回到「工作」页），录完自看核实并随交付汇报提供文件位置（不写入 PR）。

## 契约层增量 (delta-spec)

- `im`：`docs/specs/im/agents-nodes.md` 修订既有 `Requirement: Web 助手详情按用户目标组织` 并补充目录页与称呼统一条款（见 `specs/im/agents-nodes.md`），归档时归并入 `docs/specs/im/agents-nodes.md`。

## 风险与回退

- **风险 1（既有测试默认 `?view=config` 挂载后直接访问非设置一级标签）**：
  - 缓解：已在 §既有测试迁移与回归清单逐文件盘点受影响测试；保留移动端 `agent-back`（`Agents`/`助手`）、`Overview`/`概览` 返回按钮、`Message`/`发消息` 轻量按钮与 `外部连接`/`Channels` 按钮语义，仅将原“在设置态直接点其他主页一级 Tab”的旧断言更新为符合新聚焦架构的操作路径。
- **风险 2（390px 窄屏已停用助手双按钮撑爆头部或横向溢出）**：
  - 缓解：专注设置头采用两段可弹性折行布局（身份行 `min-width: 0` 截断，多动作态自动折行并控制水平内边距），并在 Playwright `390×844` 实测正常态与停用态 `scrollWidth <= clientWidth`。
- **回退方案**：纯前端与 1 处随包文档术语改动，无后端接口或数据结构变更，可随时单 PR 干净回退。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
| --- | --- | --- | --- |
| 隔离日常验收栈（IM + Gateway + 前端） | `cd .worktrees/feat-1275-agent-settings-ia && ./scripts/e2e-down.sh` | `cd .worktrees/feat-1275-agent-settings-ia && ./scripts/e2e-up.sh --profile daily` | `curl -sf "$(jq -r .im_base_url .worktrees/feat-1275-agent-settings-ia/.e2e-daily.json)/healthz"` |

**Review 驱动方式**:
1. 前端测试与构建：`cd .worktrees/feat-1275-agent-settings-ia/src/IM/frontend && npx vitest run src/features/settings/agents/ src/i18n/i18n.test.ts src/app/App.test.tsx && npx tsc -b && npx vite build`
2. 真实产品双视口实测与录屏：在 `./scripts/e2e-up.sh --profile daily` 隔离栈上使用 Playwright Chromium 在 `1280×800` 与 `390×844` 实操并核验截图/录屏（与 `B1-1.png`～`B1-3.png` 对照）。
3. 仓内门禁：`python3 scripts/check_source_size.py --base origin/develop --head HEAD`、`./scripts/docs-check`、`python3 scripts/check_platform_parity.py`。

**验收前置**: 无（完全复用仓库 `--profile daily` 隔离模板，不依赖外部账号、真实收费模型或生产环境）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
| --- | --- | --- | --- | --- | --- |
| M1 | 助手设置专注层级、目录内聚与称呼统一 | — | — | `agent-profile-page.tsx`, `agent-detail-navigation.tsx`, `agent-detail-page.tsx`, `agent-lifecycle.tsx`, `agent-details.css`, `agent-settings.css`, `agents-list-page.tsx`, `agent-directory.tsx`, `agents-rail-desktop.tsx`, `personal-agent-entry.tsx`, `agent-row.tsx`, `zh.json`, `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md`, 对应测试与 `specs/im/agents-nodes.md` | `[reviewer]` 1) `1280×800` 与 `390×844` 下从「禅」的工作页（`AgentProfilePage`）进入设置均呈现 `FocusedAgentSettingsHeader` + 单层 `AgentSettingsSidebarNav`（含外部连接），无多余主页一级标签与二级切换条；390px 正常态与停用态均无横向溢出且首屏露出可编辑正文；2) 修改配置未保存时点返回/切换外部连接/切换左栏助手/点发消息均触发离开确认，保存后点返回直接回到原「工作」页；跨 768px 缩放保留外部连接草稿；3) 宽屏目录工具条与列表对齐，基于全量自有助手（含 PA）判定按需设备名（单设备唯一名隐藏、多设备或同名显示、搜索不闪烁且支持按 ID 搜索）；4) 主导航、目录、左栏、管理菜单、设置页与随包手册中文称呼统一为「助手」（保留「个人助手」）。<br>`[worker]` 1) 新增覆盖上述全部场景的 Vitest 测试并更新受影响旧断言，全量关联套件（`src/features/settings/agents/`、`i18n.test.ts`、`App.test.tsx`）通过；2) `npx tsc -b`、`npx vite build`、`check_source_size.py`（0 阻断）、`check_platform_parity.py`、`./scripts/docs-check` 通过；3) 在 `--profile daily` 隔离活栈用 Playwright Chromium 实测并留存 `1280×800` 与 `390×844` 实拍截图及关键旅程录屏，同时在 `review.md` 补齐 `people/iOS` 与 `settings/iOS` 两行 `retained` 复核记录。 |
