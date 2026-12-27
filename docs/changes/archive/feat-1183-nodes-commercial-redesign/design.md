# feat-1183: 节点管理页商业化重构 — 技术方案

> 对齐: [spec.md](spec.md) v1

## Changelog

## 现状分析

### 涉及范围

- **Web / Desktop 共享节点管理界面与路由**：
  - `src/IM/frontend/src/app/router.tsx`：当前 `settings/nodes` 仅挂 `index`（`NodesPage`）和 `:nodeId/agents/new`（`AgentCreatePage`），缺少 `:nodeId` 详情子页路由。
  - `src/IM/frontend/src/features/settings/settings-center-nav.tsx`：`isSettingsCenterPath()` 仅匹配精确路径集合，且左侧「节点」`<NavLink to="/settings/nodes" end>` 带 `end` 属性；需改为识别 `/settings/nodes/:nodeId`（严格排除 `/settings/nodes/:nodeId/agents/new`），移除 `end` 或显式计算激活态与 `aria-current="page"` 使详情子页保持高亮。
  - `src/IM/frontend/src/features/settings/nodes/`：`nodes-page.tsx`（165 行）、`node-details.tsx`（81 行）、`nodes-page.css`（86 行）、`node-runtime-settings-section.tsx`（702 行）、`node-runtime-settings-section.css`（231 行）、`node-update-panel.tsx`（88 行）、`node-surface.tsx`（42 行）、`browser-pairing-section.tsx`（368 行）。
  - `src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`（1,299 行）与 `desktop-node-onboarding-banner.tsx`（承载 `unbound` / `takeover_available` / `foreign_owner` 与两步转移确认）：当前 `/settings/nodes` 列表页直接内联展开庞大的 1,299 行本机节点管理卡、四层嵌套边框的高级运行设置和日志折叠面板，与远端节点的 456px 右侧 `NodeDrawer` 完全割裂。
  - `src/IM/frontend/src/features/navigation/in-app-im-link.ts`：需补充 `/settings/nodes/:nodeId`（`settings_node_detail`）站内链接识别及对应 i18n 友好标签 `chat.inAppLinks.nodeDetail`。
  - `src/IM/frontend/src/i18n/locales/zh.json`、`en.json`：统一精炼节点目录与详情子页中英文文案。
- **随包内置产品手册**：
  - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md`（L10）：同步将旧路径“「设置 → 节点」的「本机节点」高级设置中打开弹窗修改”更新为“「设置 → 节点」中进入本机节点详情修改”。
- **契约文档**：
  - `docs/specs/im/agents-nodes.md`、`docs/specs/im/desktop-client.md`、`docs/specs/im/auth-tenancy.md`。

### 既有约束

- **架构与零协议改动**：不修改任何中心 IM HTTP API、WebSocket 协议、Gateway RPC、Desktop Rust 宿主接口或数据库 Schema。
- **单文件行数门禁（`check_source_size.py`）**：所有新建文件必须 `< 800` 行；存量超过 800 行的文件（`desktop-local-computer-card.tsx` 当前 1,299 行）修改后净增量必须 `<= 0`；当前 702 行的 `node-runtime-settings-section.tsx` 在重构时顺手拆分引擎行/安全审核子组件以保持 comfortably `< 650` 行。
- **既有契约不回归**：
  - `isSettingsCenterPath("/settings/nodes/node-1/agents/new") === false`（`settings-center.test.tsx`）。
  - `/settings/nodes?node=<nodeId>`（来自 `model-services-panel.tsx` 护栏链接）自动进入对应节点详情页并定位至 `#runtime-settings`。
  - `/settings/nodes?pair_browser=1` 保持「仅 1 台在线节点时直入其详情并展开 Chrome 配对弹窗；0 台或多台在线节点时停留在列表不猜测」；同时保留 `/settings/nodes?pair_browser=<nodeId>` 定向进入指定在线节点详情并展开 Chrome 配对弹窗的能力（`nodes-page.tsx` L90–L92、`web-browser-pairing.test.tsx`、`agents-nodes.md`）。
  - `/settings/nodes#node-<nodeId>` 保持锚点定位（`node-chip.tsx` 与 `node-update-panel.test.tsx`）。
  - Desktop 本机未绑定 / 接管（`takeover_available`）/ 异账号（`foreign_owner`）继续由 `DesktopNodeOnboardingBanner inline` 承载（保持零自动绑定与 `DesktopTransferRequiredError` 两步转移确认，不另建重复横幅）；本机已托管态（`managed_online` / `managed_stopped`）保持 `gateway_config_mismatch` 冲突脱敏告警、仅改引擎/安全审核模型时免重启热生效、仅改本机环境变量时提示重启且有在途任务时二次确认、网络代理独立弹窗热生效不干扰外层草稿。
  - `NodeDetails` 保留命名导出以兼容 `stale-while-error-settings.test.tsx` 的保活断言。

### 可复用能力

- **复用** `DesktopNodeOnboardingBanner`（承载 `unbound` / `takeover_available` / `foreign_owner` 与两步转移确认）、`NodeConnectGuide`、`NodeUpdatePanel`、`BrowserPairingSection`、`CustomAcpWorkerModal`、`DesktopProxySummaryRow`、`DesktopNodeDiagnostics`、`node-display.tsx`（`computerName`, `computerVersion`, `lastSeenTime`, `isComputerOnline`, `NodeStatus`）与全部现有 API/React Query hook：
  - 远端：`listNodes`、`updateNode`、`getNodeCapabilities`、`updateNodeRuntimeSettings`、`refreshNodeWorkers`、`manageNodeBrowser`、`startNodeUpdate`、`cancelNodeUpdate`、`getOnboarding`；
  - 本机 Desktop（`src/IM/frontend/src/desktop/desktop-api.ts`）：`inspectDesktopLocalNode`、`getDesktopContext`、`controlDesktopLocalNode`（启停/重启及 `{ action: "autostart", enabled }`）、`saveDesktopLocalNodeConfig`、`refreshDesktopWorkers`、`probeDesktopAcpWorker`、`upsertDesktopAcpWorker`、`deleteDesktopAcpWorker`、`manageDesktopLocalBrowser`、`getDesktopNetworkProxy`。
- **改造** `NodeUpdatePanel`：新增可选 `variant?: "inline" | "detail"`（默认 `"detail"`），在目录列表（`"inline"`）仅于需要关注或可操作状态（`available`、进行中/切换中、失败/回退/中断、`legacy`、`recovery_required`、`incompatible`）渲染紧凑内联更新条，隐藏列表中的 `succeeded` / `source` / `unpublished` / `cancelled` 非紧急噪音框，而在详情页按需完整呈现。
- **改造** `NodeRuntimeSettingsSection`：拆分出引擎扁平列表与安全审核模型子组件，样式升级为全宽单层 1px 分割线列表（移除每条引擎独立嵌套边框），并新增 `returnTo` prop（默认 `/settings/nodes/${encodeURIComponent(nodeId)}`）让零模型 API 跳转「模型」页后能精确返回当前节点详情页。
- **拆解改造** `desktop-local-computer-card.tsx`：将其拆分为：
  1. `use-desktop-local-node.ts`（`< 420` 行，统一封装 `inspectDesktopLocalNode`、`getDesktopContext` 冲突监听、lifecycle/autostart/config/refresh/ACP mutations、脏状态与草稿同步）；
  2. `desktop-local-node-detail-sections.tsx`（`< 550` 行，在 `/settings/nodes/:nodeId` 详情页内以与远端节点完全一致的扁平单层分割线风格承载本机启停控制、开机自启、网络代理摘要、本机引擎与安全审核、高级与诊断中的环境变量与脱敏日志、以及上下文浮动保存条）；
  3. 保留轻量 `DesktopLocalComputerCard`（`< 220` 行，复用上述 hook 与子区块作为兼容包装器，支撑 `desktop-local-computer-card.test.tsx` 等现有独立单测）。

### 相关历史

- `feat-1170`（PR #961）：确立了统一设置中心（`SettingsCenterShell` 左侧导航、`900×640` 最小窗宽、全站统一「节点」命名与「通用与桌面」扁平单层行视觉基线）。
- `feat-1168`（PR #959）：实现了 Desktop 本机节点修改引擎/安全审核模型免重启热生效与仅环境变量变更才触发平滑重启确认的语义，本次详情页浮动保存条完整延续。

## 五端对齐矩阵

| 端 / 平台 | 对齐状态 | 说明与边界 |
|---|---|---|
| Web | native-sync | 重构 `src/IM/frontend/src/` 下的 `/settings/nodes` 统一紧凑目录与新增 `/settings/nodes/:nodeId` 全宽详情子页，独立连接/恢复弹窗，兼容全部深链与站内链接路由。 |
| Desktop (macOS) | shared | 与 Web 共用同一前端目录与详情子页；将原列表内联 1,299 行本机卡片收敛为置顶「本机」列表行 + 统一详情页内本机区块，完整保留本地生命周期、自启、代理、热生效、日志与冲突保护。 |
| Desktop (Windows) | shared | 与 macOS Desktop 共享同一前端构建与本机桥接逻辑，无平台分叉。 |
| iOS | platform-exempt | 原生 iOS `SettingsNodesView` → `SettingsNodeView` → `NodeRuntimeSettingsView` 已采用原生列表推入全宽详情架构，且本次零后端协议改动，无需修改 Swift 代码。 |
| Node (macOS / Windows / Linux) | platform-exempt | 不涉及节点运行时进程或 Gateway RPC 改动。 |

## 架构总览

```mermaid
flowchart LR
  Nav["SettingsCenterShell\n左侧导航「节点」持续高亮"] --> List["/settings/nodes\nNodesPage（统一紧凑目录）"]
  Nav --> Detail["/settings/nodes/:nodeId\nNodeDetailPage（全宽统一详情）"]
  List -. "unbound / takeover_available / foreign_owner" .-> Banner["DesktopNodeOnboardingBanner inline\n（既有安全边界与两步转移确认）"]
  List -- "点击任意节点行\n（本机或远端）" --> Detail
  Detail -- "‹ 节点 面包屑" --> List
  List -- "+ 连接节点 / 重新连接 / 恢复" --> Modal["NodeConnectDialog\n（独立连接/恢复弹窗）"]
  Detail -- "重新连接 / 恢复" --> Modal
  Detail -- "isLocalDesktopNode === true" --> LocalSec["DesktopLocalNodeDetailSections\n启停 · 自启 · 代理 · 引擎/审核 · 环境/日志"]
  Detail -- "远端节点" --> RemoteSec["BrowserPairing + NodeRuntimeSettings\n助手列表 · 连接诊断"]
  List -. "?node=id / ?pair_browser=1|<id>" .-> Detail
```

**Before → After 核心变化**：
- **Before**：`/settings/nodes` 在 Desktop 塞入 1,299 行内联大卡（四层边框套娃），远端节点卡片挂着低价值“已更新/源码部署”灰紫框，点击远端节点弹出 456px 右侧 `NodeDrawer` 遮罩模糊整页并挤压标题按钮。
- **After**：`/settings/nodes` 成为单一白底卡片构成的统一节点目录（本机置顶带 `本机` 标识与左边框轻强调，仅展示可操作更新/异常条；未绑定/接管/异账号仍由 `DesktopNodeOnboardingBanner inline` 在顶部紧凑提示）；点击任意节点进入设置中心内全宽 `/settings/nodes/:nodeId` 子页，本机与远端共享同一身份头 + 扁平单层分割线分区架构 + 按需折叠「高级与诊断」；连接/恢复引导收敛为独立居中弹窗。

## 关键决策

1. **采用 `/settings/nodes/:nodeId` 设置中心内全宽子页替代 456px 右侧 `NodeDrawer`**
   - **理由**：节点详情承载身份、浏览器集成、多引擎清单、自定义 ACP 增删改、安全审核模型、助手列表及本机启停/环境变量/日志，属于标准基础设施对象管理页（对标 Linear / Tailscale / Vercel / Cloudflare）。放入设置中心全宽子页后，左侧设置导航持续提供全局定位，宽敞空间消除按钮挤压换行，并让深链可直达、浏览器前进后退自然可用。
   - **拒绝备选**：继续放大右侧抽屉宽度（在 `900×640` 窄窗下仍会挤压或遮盖整页，且无法统一本机与远端体验）；脱离设置中心做全屏页（丢失左侧导航上下文）。
   - **风险**：依赖旧 `role="dialog"` 读取远端节点详情的单测需同步迁移为断言全宽详情页；同时保留 `NodeDetails` 命名导出以兼容 `stale-while-error-settings.test.tsx`。

2. **统一本机与远端节点进入同一目录行与同一详情页模型，复用 `DesktopNodeOnboardingBanner` 承载未绑定/接管/异账号**
   - **理由**：用户心智中“本机”和“远端”都是「节点」，本机托管节点仅多出「启停/重启、开机自启、网络代理摘要、环境变量、运行日志」五项本机能力。把本机已托管节点（`managed_online` / `managed_stopped`）置顶放入统一目录行、点击进入 `/settings/nodes/:nodeId` 全宽详情页，而未绑定（`unbound`）、可接管（`takeover_available`）与异账号（`foreign_owner`）继续交由既有的 `<DesktopNodeOnboardingBanner inline />` 在列表顶部紧凑呈现，避免职责重复且 100% 保留异账号两步转移确认等安全边界。
   - **拒绝备选**：新建另一套 `DesktopLocalNodeBanner` 重复实现未绑定/接管/异账号逻辑；或保留列表内联大卡片。
   - **风险**：本机托管节点处于 `managed_stopped` 或刚启动尚未出现在 IM `listNodes()` 列表时，目录与详情页如何保持一致？**对策**：当 `inspect.node_id` 存在且归属当前账号但未命中 `listNodes()` 时，目录基于 `inspect` 合成置顶本机行并允许进入 `/settings/nodes/:localNodeId`，详情页直接由 `useDesktopLocalNode` 驱动而不依赖 IM 列表命中；当 `isConflict`（`gateway_config_mismatch`）存在时，详情页显式禁用启停、改名、自启、Chrome 配对、引擎与环境变量等写操作，仅保留「重新检查」与只读日志/诊断查看。

3. **全页采用“白底外卡 + 1px 单层水平分割线”扁平设计，并分层隔离保存条与瞬时反馈**
   - **理由**：呼应 `feat-1170`「通用与桌面」及用户明确反馈（拒绝“一层套一层的 UI”），每张分区卡（`.nodes-card`）内部全部使用平铺行 + `border-top: 1px solid var(--im-border)`，执行引擎行不再套独立圆角框；列表行仅在 `available` / 进行中 / 失败 / `recovery_required` / `incompatible` 时显示紧凑更新条，日常健康的 `current` / `succeeded` / `source` / `unpublished` 不制造噪音。
   - **反馈分层约束**：重命名成功、复制日志、刷新模型等瞬时反馈采用就地轻提示（如标题旁短暂状态文本或右上角独立浮层），绝不放置在底部居中与底部浮动保存条（`position: sticky; bottom: 16px`）重叠遮挡。

4. **详情页「此节点上的助手」统一支持点击跳转 `/settings/agents/:agentId` 并保持刷错保活**
   - **理由**：将原 `NodeDetails` 不可点 `<div>` 与本机卡纯文本摘要统一升级为可点击列表行（头像 + 名称 + 右箭头），远端节点数据源继续使用 `useQuery(["onboarding", userId], getOnboarding)`（出错但已有 `data` 时保留已渲染列表并提示过时，兼容 `stale-while-error-settings.test.tsx`），本机节点合并 `inspect.agents` 与 `onboarding.agents` 去重展示，在线时可一键跳转对应助手配置页或新建助手。

5. **无损兼容全部既有深链、站内链接与侧栏激活态**
   - `/settings/nodes?node=<id>`：列表页自动 `navigate(`/settings/nodes/${encodeURIComponent(id)}#runtime-settings`, { replace: true })`，详情页识别 `#runtime-settings` 滚入视口。
   - `/settings/nodes?pair_browser=1`：数据就绪后若在线节点数 `=== 1`（含在线本机节点），自动跳转 `/settings/nodes/${encodeURIComponent(onlyOnline.node_id)}?pair_browser=1` 并展开 Chrome 配对弹窗；若在线节点数 `!== 1`，停留在列表不猜测。
   - `/settings/nodes?pair_browser=<nodeId>`：数据就绪后若目标 `nodeId` 存在且在线，直接跳转 `/settings/nodes/${encodeURIComponent(nodeId)}?pair_browser=1` 并展开 Chrome 配对弹窗；否则停留在列表。
   - `/settings/nodes#node-<id>`：保留目录行 `id={`node-${node.node_id}`}` 锚点定位。
   - `in-app-im-link.ts`：新增 `settings_node_detail` 识别 `/settings/nodes/:nodeId`（3 段路径且非 `new`），友好标签读取新增的 `chat.inAppLinks.nodeDetail`（中：「节点详情」/ 英：「Node details」），图标为 `laptop`。

## 接口与数据流

本次不新增或修改任何后端 HTTP / WS / IPC 协议，全部复用既有真实接口：
- 远端节点（`src/IM/frontend/src/features/settings/im-settings-api.ts`、`agents/im-agent-config-api.ts`）：
  - `GET /im/v1/nodes`、`PATCH /im/v1/nodes/:id/config`、`GET /im/v1/nodes/:id/capabilities`、`PUT /im/v1/nodes/:id/runtime-settings`、`POST /im/v1/nodes/:id/workers/refresh`、`POST /im/v1/nodes/:id/acp-workers/probe`、`PUT/DELETE /im/v1/nodes/:id/acp-workers/:rt`、`POST /im/v1/nodes/:id/browser`、`POST /im/v1/nodes/:id/updates`、`DELETE /im/v1/nodes/:id/updates/:opId`、`GET /im/v1/onboarding`。
- Desktop 本机节点（`src/IM/frontend/src/desktop/desktop-api.ts` 与 `packages/product-contracts/src/desktop-http.ts`）：
  - `inspectDesktopLocalNode`（`GET /desktop/v1/local-node/inspect`）、`getDesktopContext`（`GET /desktop/v1/context`）、`controlDesktopLocalNode`（`POST /desktop/v1/local-node/lifecycle`，含 `start` / `stop` / `restart` / `autostart`）、`saveDesktopLocalNodeConfig`（`PUT /desktop/v1/local-node/config`）、`refreshDesktopWorkers`（`POST /desktop/v1/local-node/refresh-workers`）、`probeDesktopAcpWorker`（`POST /desktop/v1/local-node/acp-workers/probe`）、`upsertDesktopAcpWorker`（`POST /desktop/v1/local-node/acp-workers/upsert`）、`deleteDesktopAcpWorker`（`POST /desktop/v1/local-node/acp-workers/delete`）、`manageDesktopLocalBrowser`（`POST /desktop/v1/local-node/browser`）、`getDesktopNetworkProxy`（`GET /desktop/v1/network-proxy`）。

关键路由匹配规则（`settings-center-nav.tsx`）：
```ts
export function isSettingsNodeDetailPath(pathname: string): boolean {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const parts = normalized.split("/").filter(Boolean);
  return parts.length === 3 && parts[0] === "settings" && parts[1] === "nodes" && parts[2] !== "new";
}

export function isSettingsCenterPath(pathname: string): boolean {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return SETTINGS_CENTER_EXACT_PATHS.has(normalized) || isSettingsNodeDetailPath(normalized);
}
```
在 `SettingsCenterNav` 中移除「节点」`<NavLink to="/settings/nodes">` 的 `end` 属性，改为显式基于 `useLocation().pathname` 计算 `nodesActive = normalizedPath === "/settings/nodes" || isSettingsNodeDetailPath(normalizedPath)` 并设置 `className` 与 `aria-current={nodesActive ? "page" : undefined}`，确保 `/settings/nodes` 与 `/settings/nodes/:nodeId` 均高亮且 `/settings/nodes/:nodeId/agents/new` 绝不误匹配。

## 前端原型

- **要通过原型判断的设计决定**：
  1. 统一节点目录页（本机置顶 + 去除非紧急更新框 + 未绑定/异账号顶卡）的扫描效率与信息密度；
  2. 全宽节点详情子页（设置中心左侧导航 + `‹ 节点` 面包屑 + 身份头 + 扁平单层分割线卡片）取代 456px 窄抽屉的整体视觉层级；
  3. 桌面端本机节点与远端节点共享同一详情骨架、并将「环境变量 + 运行日志 + 连接信息」默认折叠于「高级与诊断」后的整页克制感；
  4. 上下文浮动保存条在引擎热更新、环境变量平滑重启、在途任务二次确认以及与右上角轻提示分层互不遮挡的表现；
  5. 配置冲突态禁用写操作，以及 `1280×800`、`900×640`、`390×844` 三视口下的响应式排版与无溢出表现。
- **原型入口**：[prototype.html](prototype.html)
- **用户目标与体验方案**：让用户一眼分辨全部节点运行状态与待处理事项，点击任一节点即在设置中心原位全宽完成改名、启停、浏览器配对、执行引擎/自定义 ACP、安全审核与排障，不跳出上下文、不被窄抽屉挤压、不被层层边框干扰。
- **用户需要判断的问题**：列表是否足够清爽易扫？详情页从顶部身份头到底部折叠诊断的阅读顺序与留白是否接近顶级商业软件？窄桌面与移动端是否自然？
- **呈现方式与覆盖范围**：现有 App Rail + 设置中心导航作真实背景 + 完整可交互的节点列表、本机/远端详情、未绑定/异账号（两步转移确认）、空态、失败态、零模型 API 态、配置冲突态（写操作禁用）、在途任务重启确认与独立连接/代理弹窗。
- **交互边界**：左侧主导航（聊天/同事/任务/智能体）及其他设置项为静态背景；节点列表、进入/返回详情、改名、启停、自启、引擎切换、环境变量编辑、在途任务二次确认、保存/放弃、日志实时过滤与弹窗为本地状态模拟；顶部深色演示栏不属于产品 UI。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| `/settings/nodes`（Desktop 与 Web 列表） | 用户反馈截图（`media_1798269769526_a302f8bb.jpg` 与 `media_1798269755735_73b3c1b7.jpg`）：Desktop 列表内联 1,299 行 `DesktopLocalComputerCard` 且多达四层边框套娃；远端节点每张卡片下方都有大块灰紫「已更新 / 源码部署」框 | **沿用**：全站「节点 / 本机节点」术语、在线数统计与 `DesktopNodeOnboardingBanner` 安全边界；**改善**：消除列表内联大面板与无操作价值提示框，让列表回归 1 秒可扫的商业目录 | 单一白底统一目录卡，本机置顶带紫左边框与「本机」标签，仅可操作更新或异常冲突显示紧凑行内条 |
| 远端节点详情（原 `NodeDrawer`） | 用户反馈截图（`media_1798269755735_73b3c1b7.jpg`）：点击远端节点弹出 456px 右侧抽屉并模糊整页，引擎标题与 `+ 添加本地 ACP 引擎 / 刷新模型` 挤成一行、长表单窄柱滚动吃力 | **沿用**：按需改名、Chrome 配对、引擎与安全审核模型热生效、助手列表与折叠诊断；**改善**：彻底移除窄抽屉挤压，统一本机与远端心智，助手行支持直达配置页 | 设置中心内全宽 `/settings/nodes/:nodeId` 子页，左侧设置导航持续高亮「节点」，顶部 `‹ 节点` 面包屑 + 清晰身份头 + 扁平单层分割线卡片 |
| 通用与桌面（`/settings/general`） | 已合入 PR #961 的扁平 `.settings-card` / `.settings-row` 视觉体系与 `DesktopProxySummaryRow` | **沿用**：保持同一设置中心内的视觉语言、字号、圆角、色彩与代理弹窗单一入口，避免相邻页面风格割裂 | 节点详情页复用 Crewden `--im-*` 令牌与单层分割线行节奏，网络代理保持一行摘要 + 次级弹窗按钮 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| 统一节点目录卡（本机置顶 + 仅可操作更新条 + 无内联大面板 + 未绑定/异账号顶卡） | must-match | `/settings/nodes` | `1280×800`, `900×640`, `390×844`；Desktop 本地在线/冲突/未绑定/异账号、Web 远端、空态、错误态 | M1 `[reviewer]` #1 & `[worker]` #2 |
| 全宽统一节点详情子页（设置中心导航高亮 + `‹ 节点` 面包屑 + 身份头与就地重命名 + 反馈分层不遮挡） | must-match | `/settings/nodes/:nodeId` | `1280×800`, `900×640`, `390×844`；本机与远端节点、改名校验/失败保草稿/成功同步 | M1 `[reviewer]` #2 & `[worker]` #2 |
| 零嵌套扁平分区分组（本机运行控制、浏览器集成、全宽执行引擎与安全审核、可点击助手列表、默认折叠的高级与诊断、冲突态禁写） | must-match | `/settings/nodes/:nodeId` | `1280×800`, `900×640`, `390×844`；有/无模型 API 态、自定义 ACP、冲突禁写、折叠展开与日志搜索 | M1 `[reviewer]` #3 & `[worker]` #2 |
| 上下文浮动保存条（干净态隐藏；引擎热生效 vs 环境变量平滑重启 vs 在途任务二次确认；与轻提示分层无重叠） | must-match | `/settings/nodes/:nodeId` | `1280×800`, `900×640`；干净态、仅改引擎态、改环境变量态、在途任务确认态、保存成功/失败态 | M1 `[reviewer]` #4 & `[worker]` #2 |
| 独立连接/恢复引导弹窗与深链兼容（`?node=`, `?pair_browser=1|<id>`, `#node-`, `/agents/new` 独立） | must-match | `/settings/nodes` & `/settings/nodes/:nodeId` | `1280×800`, `390×844`；连接弹窗、深链跳转 | M1 `[reviewer]` #5 & `[worker]` #1 |
| 原型顶部深色评审控制栏与橙色虚线标注 | out-of-scope | 仅 `prototype.html` | N/A | 真实产品不含原型演示条与标注 |

### 原型走查

- **实际渲染与走查范围**：使用 headless Playwright Chromium 实际渲染 `prototype.html` 并逐张检查 `1280×800`（列表标注开关、本机详情、冲突禁写态、在途任务重启确认态、异账号两步确认态、Toast 与浮动保存条并存分层）、`900×640`（窄桌面列表与远端详情）、`390×844`（移动端列表与详情），零横向溢出。
- **当前产品对照及代表性截图**：基线对照用户此前提供的两张真实桌面截图；经 Round 2 修订后的全量最新原型截图保存在本机 `~/.cache/nano-evidence/feat-1183-proto/`（`01-list-1280-annotated.png`、`02-list-1280-clean.png`、`03-local-detail-1280-top.png`、`04-local-detail-1280-bottom-dirty.png`、`05-list-900x640.png`、`06-remote-detail-900x640.png`、`07-list-390x844.png`、`08-detail-390x844.png`、`09-conflict-and-busy-1280.png`、`10-foreign-owner-1280.png`）。
- **体验判断与修正**：
  1. 修复 `< 节点` 面包屑竖排换行、移动端元数据孤立 `·` 分隔符与「重命名」换行缩进，并全量重拍 `06-remote-detail-900x640.png` 等截图验证通过；
  2. 解决 Toast（改移右上角 `top: 68px; right: 24px` 独立浮层）与底部浮动保存条重叠问题，并在真实实现中延续「瞬时轻提示与底部保存条分层避让」原则；
  3. 去掉 `.n-card` 的 `overflow: hidden` 并避免父子节点嵌套标注，消除标注模式下橙色标签裁切重叠；
  4. 补齐冲突态禁用不适用写操作、日志搜索框局部 DOM 更新保焦点（连续输入 `"WARN"` 不失焦）、默认展开评审决策清单、以及「在途任务重启二次确认」与「Desktop 异账号 `foreign_owner` 两步转移确认」分支。
- **未验证项**：无（所有规划视口与交互分支均已实际渲染核验；真实产品联调将在 M1 与 Stage 4 实测）。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Group 1（代码、手册与契约一致性审查） | 模块拆分（原 1,299 行本机卡拆解与 `node-runtime-settings-section.tsx` 瘦身）、路由与设置中心边界、既有安全/热生效/草稿保护语义、深链与站内链接识别、`nanoassistant-docs/references/getting-started.md` 同步、单测覆盖与 delta-spec 是否准确无回归？ | `change-code-review`（Stage 4） | 审查完整 git diff、`npx tsc --noEmit`、受影响 Vitest 测试套件、`npm --prefix src/IM/frontend run build`、`check_source_size.py`、`check_platform_parity.py`、`./scripts/docs-check` 与 delta-spec 逐条核对 |
| Group 2（真实前端体验与端到端用户旅程审查） | 真实构建的节点目录、统一全宽详情页、本机/远端状态、就地重命名、引擎/安全审核、浏览器配对、深链跳转与连接弹窗在 `1280×800` / `900×640` / `390×844` 下是否达到顶级商业产品自明性、无套娃视觉协调与完整交互闭环？ | `frontend-experience-review` + `product-journey-review`（Stage 4，共享同一隔离运行现场） | 1. 远端/真实在线节点链路：在 worktree 隔离 `--profile daily` 真实服务上通过 Playwright Chromium 实际操作并截三视口留证；<br>2. Desktop 本机态前端渲染与交互链路：在同一隔离服务承载的真实前端产物中，通过 Playwright `addInitScript` 注入 Desktop 启动上下文（`window.__CREWDEN_DESKTOP_BOOT__`）并拦截 `/desktop/v1/*` 本地端点模拟在线/冲突/异账号/在途任务状态完成真实界面操作验收（原生 Tauri Rust 宿主 IPC 本次零改动，由既有 `desktop-local-computer-card.test.tsx` / `desktop-workspace.test.tsx` / `desktop-client.test.tsx` 与 GitHub Desktop CI 覆盖） |

**关键旅程录屏**: 需要交付。在 Stage 4 同一隔离运行现场使用 Playwright + ffmpeg 录制并自查关键帧，保存至 `~/.cache/nano-evidence/journeys/feat-1183-nodes-commercial-redesign/`：
1. `01-nodes-list-and-detail-1280x800.mp4`（`1280×800`，真实隔离服务：设置中心进入「节点」目录 → 查看干净列表 → 点击真实在线节点进入全宽详情子页 → 就地重命名 → 调整执行引擎与安全审核并保存 → 展开高级与诊断 → 打开独立连接弹窗 → 返回列表）；
2. `02-desktop-local-node-detail-1280x800.mp4`（`1280×800`，同一真实前端产物 + Playwright Desktop 上下文与 `/desktop/v1/*` 模拟本地宿主响应，README 中明确注明为前端 Desktop 模式实录：置顶「本机」节点目录 → 进入本机节点统一详情页 → 切换自启/打开网络代理弹窗/切换引擎触发「免重启热生效」保存条 → 展开高级与诊断添加环境变量切换「保存并重启生效」与在途任务二次确认）；
3. `03-nodes-responsive-900x640-390x844.mp4`（真实隔离服务：窄桌面 `900×640` 与移动端 `390×844` 列表进详情、面包屑返回与操作流畅度展示）。

## 契约层增量 (delta-spec)

- `im / agents-nodes`：[specs/im/agents-nodes.md](specs/im/agents-nodes.md)（更新 `docs/specs/im/agents-nodes.md` 中节点列表按需展示可操作更新条、节点详情升级为设置中心内全宽统一子页 `/settings/nodes/:nodeId`、深链 `?node=` / `?pair_browser=1|<nodeId>` 路由至详情子页，以及在线执行引擎与安全审核管理入口表述，并完整保留所有既有仍适用 Scenarios）。
- `im / desktop-client`：[specs/im/desktop-client.md](specs/im/desktop-client.md)（更新 `docs/specs/im/desktop-client.md` 中本机节点管理位置从列表内联大卡片收敛为统一目录置顶「本机」行 + 统一全宽详情子页，完整保留全部本地启停、自启、代理、实时引擎目录真相源、自定义 ACP 40s/48s/504/503 防静默降级、日常 Chrome 配对及失败回滚语义）。
- `im / auth-tenancy`：[specs/im/auth-tenancy.md](specs/im/auth-tenancy.md)（更新 `docs/specs/im/auth-tenancy.md` 中 `Web 账号设置分清个人资料、团队身份与关联管理` 导语段，补充 `/settings/nodes/:nodeId` 归属设置中心二级导航并高亮「节点」、同时保持 `/settings/nodes/:nodeId/agents/new` 独立，并完整保留其下全部 4 个既有 Scenarios）。

## 风险与回退

- **风险 1：既有测试依赖旧右侧抽屉 `role="dialog"` 或原内联本机卡定位器**
  - **缓解**：梳理所有引用 `/settings/nodes`、`NodeDetails`、`DesktopLocalComputerCard` 的测试文件，在确保真实用户语义 100% 保留的前提下同步更新交互断言（由弹窗内查找改为全宽详情页查找），同时保留 `NodeDetails` 与 `DesktopLocalComputerCard` 兼容导出。
- **风险 2：本机节点 `inspect` 与 IM `listNodes` 存在短暂异步不同步（如本机已停止或刚启动）**
  - **缓解**：当桌面端 `inspect` 已有当前账号 `node_id`（`managed_online` / `managed_stopped`）时，即使 `listNodes()` 尚未含该节点或状态滞后，列表与详情页均以本机 `inspect` 补齐本地状态并稳定渲染，不误报“未找到节点”。
- **回退方案**：纯前端单 PR 改动、零后端/数据迁移；如需回退直接 revert 本 PR 提交即可无损恢复旧版界面。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM Server + Gateway + 前端静态产物） | `cd /Users/czj/Repos/nano-multiagent/.worktrees/feat-1183-nodes-commercial-redesign && ./scripts/e2e-down.sh --wt /tmp/nano-e2e-feat-1183` | `cd /Users/czj/Repos/nano-multiagent/.worktrees/feat-1183-nodes-commercial-redesign && npm --prefix src/IM/frontend run build && ./scripts/e2e-up.sh --wt /tmp/nano-e2e-feat-1183 --profile daily` | `source /tmp/nano-e2e-feat-1183/.e2e-ports.env && curl -fsS "$IM_URL/im/v1/health"` |

**Review 驱动方式**：
- Group 1：运行 `cd src/IM/frontend && npx tsc --noEmit`、受影响 Vitest 测试套件、`npm --prefix src/IM/frontend run build`，以及仓库 CI 脚本 `check_source_size.py --base origin/develop`、`check_platform_parity.py --base origin/develop`、`./scripts/docs-check`。
- Group 2：
  - **真实 Web/IM 与在线节点路径**：连接上述隔离 `--profile daily` 服务的 `IM_URL`（测试账号 `nano` / `nano1234`），经 Playwright Chromium 在 `1280×800`、`900×640`、`390×844` 三个视口实操节点列表、全宽详情页、重命名、引擎/安全审核、高级与诊断、连接弹窗与深链；
  - **Desktop 本机节点前端渲染与交互路径**：在同一隔离服务承载的真实前端构建页面中，使用 Playwright `addInitScript` 注入 Desktop 启动上下文（`window.__CREWDEN_DESKTOP_BOOT__`）并拦截 `/desktop/v1/*` 本地宿主端点，实际点击验证置顶「本机」行、启停、自启、代理摘要弹窗、免重启热生效 vs 环境变量平滑重启与在途任务确认保存条、配置冲突禁写与异账号两步确认；原生 Tauri Rust 宿主桥接未在本 unit 改动，明确为覆盖边界并由既有 Desktop 单测与 CI 保障。

**验收前置**：本机已安装 Playwright Chromium 与 `ffmpeg`（启动前可由 `command -v ffmpeg` 与 `node -e "import('playwright')"` 核验）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 节点目录与全宽统一详情子页商业化重构 | 无 | A | `src/IM/frontend/src/app/router.tsx`, `src/IM/frontend/src/features/settings/settings-center-nav.tsx`, `src/IM/frontend/src/features/settings/nodes/*`, `src/IM/frontend/src/desktop/desktop-local-*`, `src/IM/frontend/src/desktop/use-desktop-local-node.ts`, `src/IM/frontend/src/features/navigation/in-app-im-link.ts`, `src/IM/frontend/src/i18n/locales/*.json`, `packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md`, 相关 Vitest 单测 | `[reviewer]` 1. `/settings/nodes` 呈现统一紧凑商业目录（本机置顶带「本机」标签、无列表内联大面板与非紧急“已更新/源码”噪音条；空态/加载失败/刷新失败/桌面未绑定与异账号 `DesktopNodeOnboardingBanner` 区分清晰）；<br>2. 点击任一节点进入设置中心内全宽 `/settings/nodes/:nodeId` 子页（左侧栏「节点」保持高亮与 `aria-current="page"`、顶部 `‹ 节点` 面包屑、身份头与就地重命名失败保草稿，反馈提示与保存条分层不遮挡），彻底取代 456px 窄抽屉；<br>3. 详情页以零嵌套扁平分割线卡片有序呈现本机运行控制（仅本机）、浏览器集成、全宽执行引擎与安全审核（含零 API 引导）、可点击助手列表与默认折叠的高级与诊断，配置冲突态禁用不适用写操作；<br>4. 本机节点上下文浮动保存条仅在修改/出错/确认时出现，清晰区分免重启热生效、环境变量平滑重启与在途任务二次确认；<br>5. 连接/恢复引导独立弹窗、`?node=` / `?pair_browser=1|<id>` / `#node-` / `/agents/new` / 站内链接全兼容，随包手册代理路径已同步，且 `1280×800`、`900×640`、`390×844` 视觉协调无溢出、术语统一「节点」。<br>`[worker]` 1. `npx tsc --noEmit`、全部受影响 Vitest 测试套件及 `npm --prefix src/IM/frontend run build` 通过；`check_source_size.py --base origin/develop` 与 `check_platform_parity.py --base origin/develop` 零阻断（新建文件 `< 800` 行，原 1,299 行 `desktop-local-computer-card.tsx` 净增量 `<= 0`）；<br>2. 在隔离 `--profile daily` 真实服务上完成三视口原型对照截图自检（含 Desktop 本机态 Playwright 注入验证）并录制关键旅程 MP4 效果视频保存至 `~/.cache/nano-evidence/journeys/feat-1183-nodes-commercial-redesign/`。 |
