# bugfix-911: 客户端内点击当前 IM 站内链接在应用内打开 — 技术方案

> 对齐: `docs/changes/bugfix-911-in-app-im-links/incident.md`

## Changelog

## 现状分析

### 涉及范围

- **Web / Desktop（macOS & Windows）共享前端（`src/IM/frontend/src/`）**：
  - `src/IM/frontend/src/features/navigation/in-app-im-link.ts`（新增）：统一的当前 IM 源判定、主应用路由白名单解析（含 `/settings/nodes/:nodeId/agents/new`）、裸 URL 尾部中文/英文标点剥离、以及裸站内链接友好标签与类别图标元信息解析。
  - `src/IM/frontend/src/features/navigation/use-in-app-link-lookup.ts`（新增）：经 `useContext(QueryClientContext)` 可选读取 `QueryClient`（在无 `QueryClientProvider` 的孤立单测中静默退化为空查找不抛错），基于 `useSyncExternalStore`（保持引用稳定的快照/版本号）只读订阅 React Query 缓存更新，读取当前登录用户真实生产键 `["chat", "conversations"]`、`["contacts", userId]`（并回查 `["contacts", userId, "agents"]`、`["chat", "agents"]`），零额外网络请求提供会话标题与助手显示名，并在缓存异步回填后自动刷新友好标签。
  - `src/IM/frontend/src/features/chat/components/message-content-policy.ts`：`classifyChatLink` 增加 Desktop `imOrigin` 认知；`serializeMessageBody` 对相对路径与美化裸链接按当前真实 IM 源输出完整可分享 URL。
  - `src/IM/frontend/src/features/tasks/task-graph-link.tsx`：升级为统一站内链接组件，承接全部已知应用内路由的 SPA 导航、Desktop 真实 `canonicalHref` 保留（悬停与右键复制不暴露 `127.0.0.1`）、外部 `props.onClick` 先行调用并尊重 `defaultPrevented`、来源定位 `sourceReturnUrl` 状态传递、以及裸站内 URL 的响应式友好渲染（服务聊天正文、任务详情抽屉、Agent Work 面板、交互卡片与附件 Markdown 预览）。
  - `src/IM/frontend/src/features/chat/components/message-pane.tsx`：Agent `MarkdownContent` 接入更新后的 `classifyChatLink`、`TaskGraphLink` 与裸链接尾部中文标点清洗；人类消息 `renderInlineContent` 同步增加普通文本段（排除行内代码与 `<mention>`）的裸 `http(s)://` URL 识别，复用同一套 `classifyChatLink` + `TaskGraphLink` 链路，确保用户手贴链接在 Web/Desktop 与 iOS 表现一致。
  - `src/IM/frontend/src/features/chat/components/message-image.tsx`、`src/IM/frontend/src/features/chat/attachments/attachment-preview-modal.tsx`：`protectedResourceUrl` 兼容 Desktop `imOrigin` 并归一化为**当前 loopback 绝对 URL**（`new URL(url.pathname, window.location.origin).href`，避免 `message-image.tsx:129` `new URL(url)` 抛 `TypeError`，同时确保 `authFetch` 走本地代理鉴权）；`AttachmentPreviewModal` 将同源（含 `imOrigin`）非受保护资源归一化至当前 loopback origin 后再 `fetch`，且其 Markdown 预览链接改用 `TaskGraphLink`（点击站内链接时先关闭预览弹窗）。
  - `src/IM/frontend/src/desktop/use-desktop-unsaved-form.tsx`、`src/IM/frontend/src/app/providers.tsx`：将 Desktop 全局点击导航分发移入位于 Router 上下文内的 `DesktopRouteAttentionLayout`（复用活跃 `useNavigate()`，不再耦合浏览器 `router` 单例，兼容 `MemoryRouter` 测试）；同时兜底处理 Desktop 上未命中主应用路由的**相对同源非应用链接**（非 `blob:/data:/mailto:/file:/#hash/[download]`），拼接 `imOrigin` 后交 `openDesktopExternal(...)` 打开系统浏览器，防止在 loopback 窗口打开公开页或 404。
  - `src/IM/frontend/src/features/chat/interactive/interactive-card.tsx`、`src/IM/frontend/src/features/chat/interactive/open-intelligent-ui/components/{style,markdown,text}.tsx`：保持 `style.ts` 的 `webUrl()` 严格只允许绝对 `http(s)`（确保 `media.tsx` 图片加载安全边界零变化），新增独立的链接专用校验函数 `linkUrl()` 仅供 `markdown.tsx` 与 `text.tsx` 的 `Link` 组件放行安全相对 IM 路径（`/...`，排除 `//...`）；`open_url` 命中当前 IM 应用路由时走端内 `navigate(appPath)`；将 `interactive-card.tsx` 中 `submissionConflict` 裸 `<a>` 替换为 `TaskGraphLink`；`open-intelligent-ui` 注入可选 `InteractiveLinkContext`（Web/Desktop 由 `InteractiveCard` 提供，**无 Provider 时（如 iOS `WKWebView` 沙箱包 `src/IM/frontend/src/ios-interactive/main.tsx`）默认保持原生 `<a className="iui-link" href={href} target="_blank" rel="noopener noreferrer">` 渲染**，确保 `InteractiveWebView.swift` 拦截契约零破坏）。
  - `src/IM/frontend/src/styles/global.css`、`src/IM/frontend/src/i18n/zh.ts`、`src/IM/frontend/src/i18n/en.ts`：站内友好链接轻量样式与中英文兜底文案。
- **iOS 原生客户端（`src/IM/ios/NanoIM/`）**：
  - `src/IM/ios/NanoIM/App/InAppIMLink.swift`（新增）：统一的当前 IM 站内路由解析器（含 `/settings/nodes/:nodeId/agents/new`）、友好标签生成器、只读名称索引 `InAppLinkDirectory` 及统一的模态关闭通知 `Notification.Name.nanoDismissPresentedSheets`。
  - `src/IM/ios/NanoIM/App/NanoIMApp.swift`：统一 `.environment(\.openURL, ...)` 与 `.onOpenURL` 路由分发；合并顶层链接弹窗为单状态 `InAppLinkSheet`；将自定义 `openURL` 与 `InAppLinkDirectory` 同时注入 `TabView` 与 `.sheet(item: $activeLinkSheet)` 内容；跳转时广播 `nanoDismissPresentedSheets` 收起子视图局部弹窗；对 `agentDetail` 异步获取联系人做可取消最新胜出任务（`agentLinkTask`）、权限与 `work_mode` 校验回退（不满足 `?view=work|events|channels` 条件时安全回退 `AgentProfileView`）及显式加载/错误反馈；避免与 `AgentCreateView` 自带关闭栏产生重复按钮。
  - `src/IM/ios/NanoIM/Features/Chat/TaskEmbeddedCardsView.swift`、`src/IM/ios/NanoIM/Features/Tasks/TasksView.swift`、`src/IM/ios/NanoIM/Features/Tasks/TaskGraphView.swift`、`src/IM/ios/NanoIM/Features/Chat/ChatWorkNavigation.swift`、`src/IM/ios/NanoIM/Features/Chat/InteractiveNodeView.swift`：监听 `nanoDismissPresentedSheets` 及时关闭各自局部 `.sheet`，彻底消除子模态叠加丢弃与遮挡；`TaskGraphView` 的 `node.links` 同步支持相对路径解析与当前 IM 友好标签展示。
  - `src/IM/ios/NanoIM/Features/Chat/InteractiveRuntime.swift`、`src/IM/ios/NanoIM/Features/Chat/InteractiveWebView.swift`：`InteractiveRuntime` 的 `open_url` 事件与动作支持安全相对路径（`/...`，排除 `//...`），按 `client.baseURL` 解析后走 `openURL`；`InteractiveWebView` 在主 frame 链接激活与 `createWebViewWith` 收到 `url.isFileURL` 且 `url != indexURL` 且路径不在 bundle 资源目录内时，仅当其 `path` 命中 `InAppIMRoute` 已知应用路由时将其 `path + query + fragment` 拼接至 `runtime.client.baseURL` 后转发 `runtime.openURL?(resolvedURL)`（既不向 `WKWebView` 暴露 `baseURL`，又让卡片内相对 `<a href="/...">` 在实时与只读历史卡片中均可端内打开）。
  - `src/IM/ios/NanoIM/UI/MarkdownView.swift`：在 `MarkdownContent.pieces` 中于普通文本（非代码、非显式链接）阶段扫描裸 `http(s)://` URL（支持中文全角标点如 `聊天：https://...` 并剥离尾部中英文标点）：若匹配当前 IM 受保护附件/图片路径则切分为 `.attachment` / `.image` 走端内鉴权加载；若匹配当前 IM 主应用路由则以友好标签渲染并保留 `.link = url`；保持 `MarkdownContent.copy(...)` 原文保真。
  - `src/IM/ios/Tests/`：新增/扩展 `InAppIMLinkTests`、`MarkdownContentTests` 等单元测试。
- **不在代码修改范围内**：`apps/desktop/src/` Rust 宿主（继续作为非 loopback 导航与新窗口沙箱边界）、`apps/im-server/`、`apps/node/`、`packages/personal-assistant/`（含随包内置 Skills）。

### 既有约束

- **跨包依赖边界（`AGENTS.md` / `SPEC.md`）**：前端与 iOS 仅消费既有 IM 路由与客户端本地状态，不引入新后端协议或跨包违规导入。
- **OpenUI 随包资产防漂移（`change-workflow.md`）**：`open-intelligent-ui` 仅扩展可选的 React 渲染层链接适配上下文与安全相对路径解析，**不改动**任何组件 Zod schema 或给模型看的 `description`，保持 `nano-interactive-ui` 产物无漂移，并通过 `npm run check:interactive-assets` 校验。
- **Desktop 凭据与跨服务隔离（`docs/specs/im/desktop-client.md`）**：仅当前已连接 `imOrigin` 的已知主应用路由在主窗口内导航；其他域名（含其他 IM 服务）与非应用同源路径（含相对非应用路径）继续通过系统默认浏览器打开且不携带凭据，绝不静默切换服务器。
- **Web 同源非 SPA 文档边界（`docs/specs/im/web-chat-ux.md`）**：Web 端对未知同源文档/API/下载地址不强制交给 SPA Router。
- **五端对齐（`docs/development/change-workflow.md`）**：须在 `## 五端对齐矩阵` 逐行声明五端处置与验证投影。

### 可复用能力

- **用**：`src/IM/frontend/src/desktop/desktop-context.ts` 的 `isDesktopClient()` 与 `getDesktopImOrigin()` —— 已由 Tauri 宿主在 `darwin-arm64` 与 `win32-x64` 一致注入并随切服更新。
- **用**：`src/IM/frontend/src/desktop/use-desktop-unsaved-form.tsx` 的 `DesktopRouteAttentionLayout` —— 已在 Router 内部包裹全部 `appRoutes` 并持有 `useNavigate()`，适合承接 Desktop 全局点击拦截而无需反向引用 `router` 单例。
- **用**：`src/IM/frontend/src/features/chat/components/message-content-policy.ts` 的 `isLabelJustUrl()` 与 `serializeMessageBody()` —— 已有“链接文本是否等于 URL”判断与整条消息复制序列化链路。
- **改**：`src/IM/frontend/src/features/tasks/task-graph-link.tsx` —— 已被 `message-pane.tsx`、`task-detail-drawer.tsx`、`agent-work-panel.tsx` 复用，直接升级为统一站内链接组件，避免多套分叉。
- **用**：React Query 既有生产缓存 `["chat", "conversations"]`、`["contacts", userId]`（回查 `["contacts", userId, "agents"]` / `["chat", "agents"]`）及 iOS `RootTabs` 已有 `chat.conversations` 与 `avatarContacts` —— 零额外网络请求提供会话标题与助手名称。
- **用**：iOS 既有原生页面 `ConversationView`、`TasksView`、`TaskGraphView`、`AgentsView`、`AgentCreateView`（含 `nodeID` 预选）、`AgentProfileView`、`AgentWorkView`、`AgentEventSourcesView`、`AgentChannelsView`、`SettingsNodesView`、`ModelServicesNodesView`、`SettingsCompanyView`、`SettingsPoliciesView`、`SettingsAccountView` 及 `ServerOrigin.same` / `ChatMessageLocation.from`。
- **不用**：不修改 `apps/desktop/src/tray.rs` 做 Rust 侧 URL 改写，也不修改 `packages/personal-assistant/assets/skills/` 强迫 PA 改写外部渠道消息格式。

### 相关历史

- `feat-484-chat-message-interactions`：确立了 Web 聊天链接分类（`classifyChatLink`）、具名外链 `↗` 提示与整条消息复制保留 URL 的语义；本 unit 延续该契约并补齐 Desktop `imOrigin`、全应用路由与裸站内链接友好展示。
- `bugfix-830-work-execution-links`：补充了 Work 面板及 PA 汇报链接跳转；本 unit 解决该类链接在 Desktop 误跳系统浏览器以及在 iOS 弹窗中跳出 Safari 的问题。

## 五端对齐矩阵

| 平台 | 处置方式 | 范围与验证投影 |
|---|---|---|
| `Web` | `shared` | 经 `src/IM/frontend/src/` 统一站内路由导航（含普通 `/chat/:id`、人类手贴链接、交互卡片与附件 Markdown 预览）及裸站内链接友好展示；保留未知同源文档原生导航与复制原地址语义；投影至 M1 单测与浏览器交互验证 |
| `Desktop (macOS)` | `shared` | 主窗口 WKWebView 复用 `src/IM/frontend/src/`，凭 `getDesktopImOrigin()` 将当前 IM 应用路由在主窗口内导航、隐藏外链 `↗`、保留真实 `imOrigin` 复制地址并展示友好标签；外链/跨服/非应用路径（含相对非应用路径）仍由 `openDesktopExternal` 与宿主沙箱交系统浏览器；热更新即生效；投影至 M1 Desktop（`platform: "darwin-arm64"`）单测与 Playwright Desktop 上下文实测 |
| `Desktop (Windows)` | `shared` | 主窗口 WebView2 与 macOS 共享同一 `src/IM/frontend/src/` 与 `window.__CREWDEN_DESKTOP__` 注入契约；单测显式覆盖 `platform: "win32-x64"` 下普通左键端内导航、`Ctrl+Click` 放行外链、相对非应用路径外链化及友好展示；热更新即生效；投影至 M1 Desktop Windows 单测矩阵 |
| `iOS` | `native-sync` | SwiftUI 原生端新增 `InAppIMLink.swift`，补齐 `NanoIMApp.swift` 全站原生路由、权限回退与跨 `.sheet`（含局部弹窗收起）传播，扩展 `MarkdownView.swift` 裸 URL（含中文标点紧贴与裸受保护附件/图片）识别与友好标签呈现并保持复制原文保真，扩展 `TaskGraphView` `node.links` 与 `InteractiveRuntime` 相对路径；投影至 M2 Swift XCTest 与 iOS 模拟器测试 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 本次变更纯属客户端界面链接导航与文本呈现，不涉及 `apps/node` 守护进程、CLI、本地执行或 Gateway 中继协议 |

## 架构总览

改动前，各客户端把“当前页面地址”等同于“当前 IM 源”，且链接分类、路由跳转、全局点击兜底、人类/Agent 消息渲染与卡片动作分散在多处各自判断；改动后，Web/Desktop 共享一层纯函数策略 `in-app-im-link.ts` + 响应式只读缓存 Hook + 统一组件 `TaskGraphLink` + Router 内 `DesktopRouteAttentionLayout` 全局兜底，iOS 对应一层纯 Swift 策略 `InAppIMLink.swift` + 统一 `handleInAppURL` + 跨子视图 `nanoDismissPresentedSheets` 协同，两端保持一致的路由归属与友好展示规则。

```mermaid
flowchart LR
  subgraph FE["Web / Desktop (darwin-arm64 & win32-x64) — src/IM/frontend"]
    POLICY["in-app-im-link.ts\n当前 IM 源 + 主应用路由 + 尾标点清洗 + 友好标签"]
    CACHE["use-in-app-link-lookup.ts\nuseSyncExternalStore 订阅 conversations / contacts,userId"]
    MD["message-pane(Agent+Human) / task-detail / agent-work / preview-modal\nTaskGraphLink"]
    CARD["interactive-card + open-intelligent-ui\nInteractiveLinkContext(无Provider回退原生<a>) + open_url"]
    DOC["DesktopRouteAttentionLayout\nRouter 内全局 click 拦截 + 相对非应用路径外链"]
    RES["message-image.tsx / attachment-preview-modal.tsx\nloopback 绝对 URL 归一化"]
    ROUTER["React Router useNavigate(appPath)"]
    EXT["openDesktopExternal / _blank"]
    MD --> POLICY
    CARD --> POLICY
    DOC --> POLICY
    MD --> CACHE
    CARD --> CACHE
    POLICY -- "当前 IM 应用路由" --> ROUTER
    POLICY -- "外链 / 跨服 / Desktop 非应用路径" --> EXT
    RES -- "当前 IM 受保护资源/同源附件" --> AUTH["authFetch / fetch 经本地代理"]
  end

  subgraph IOS["iOS 原生客户端 — src/IM/ios/NanoIM"]
    IPOLICY["InAppIMLink.swift\nServerOrigin.same + 全站原生路由 + 友好标签"]
    IMD["MarkdownView.swift / TaskGraphView.node.links\n裸 URL 扫描(中文标点/受保护附件切分) + 友好文本"]
    ICARD["InteractiveWebView / InteractiveRuntime\n(支持安全相对路径)"]
    IROOT["RootTabs.handleInAppURL\n注入 TabView 与 .sheet + 权限回退 + 可取消加载"]
    DISMISS["nanoDismissPresentedSheets\n统一收起任务卡/任务图/Work/卡片局部 .sheet"]
    ISHEET["单状态 activeLinkSheet / Tab / ChatPath"]
    ISAFARI["Safari (.systemAction)"]
    IMD --> IPOLICY
    ICARD --> IROOT
    IMD --> IROOT
    IROOT --> IPOLICY
    IROOT --> DISMISS
    IPOLICY -- "命中原生路由" --> ISHEET
    IPOLICY -- "外链 / 跨服 / 无原生承接路径" --> ISAFARI
  end
```

## 关键决策

### 1. Desktop（macOS / Windows）站内导航全部落在共享前端，不修改 Rust 原生宿主
- **理由**：macOS WKWebView（`darwin-arm64`）与 Windows WebView2（`win32-x64`）共享同一套 `src/IM/frontend` 与 `window.__CREWDEN_DESKTOP__.imOrigin` 上下文；在前端完成路由识别与 SPA 导航不仅避免页面整页刷新与草稿丢失，还能通过既有 Desktop UI 热更新直接下发双端，无需重装原生安装包。Tauri 宿主 `apps/desktop/src/tray.rs` 继续作为非 loopback 导航与新窗口（含 `Cmd/Ctrl+Click`）的安全隔离兜底。
- **拒绝备选**：在 Rust `on_navigation` / `on_new_window` 中将 `im_origin` 改写为 loopback 路由 —— 会导致每次点击整页刷新、丢失草稿与来源返回态，且必须发新版原生安装包。
- **风险**：绕过 `TaskGraphLink` 的普通 `<a>`（如动态卡片或第三方子组件）仍可能触发原生点击；通过将 Desktop 全局点击边界放到 Router 内的 `DesktopRouteAttentionLayout` 统一收口。

### 2. Desktop 全局点击边界落在 `DesktopRouteAttentionLayout`（Router 内），而非 `providers.tsx`
- **理由**：`AppProviders` 在 `RouterProvider` 外层（`main.tsx:19-21`），若直接调用 `router.navigate` 会硬耦合浏览器单例并绕过 `createMemoryRouter` 测试。`DesktopRouteAttentionLayout`（`use-desktop-unsaved-form.tsx:86-89`）已在 Router 内部包裹所有 `appRoutes` 并持有 `useNavigate()`，可同时服务生产与测试。同时，它对未命中主应用路由的**相对同源非应用链接**（如 `/about`、`/blog`、`/openapi.json`，排除 `#hash`、`mailto:`、`file:`、`blob:`、`data:` 与 `[download]`）按 `imOrigin` 补全绝对 URL 后交 `openDesktopExternal`，防止 Desktop 在回环窗口内打开公开营销页或 404。
- **拒绝备选**：在 `providers.tsx` 直接 import `router` 单例 —— 破坏测试隔离且保留相对非应用路径漏网。

### 3. DOM `href` 保留真实 `imOrigin` 公网地址，仅无修饰键左键点击拦截走 SPA `navigate`
- **理由**：Desktop 下若直接用 `<Link to="/chat/c_a3lezz">`，DOM `href` 会变成 `http://127.0.0.1:<port>/chat/c_a3lezz`，悬停与右键“复制链接地址”会暴露本机回环端口。保持 `<a href={canonicalHref}>` 为真实 `https://<imOrigin>/...`，在点击处理中先调用外部 `props.onClick?.(event)` 并尊重 `event.defaultPrevented`，再于无修饰键左键点击时 `event.preventDefault()` 并调用 `navigate(appPath, state)`（对带 `message_id` 的来源链接保留 `{ state: { sourceReturnUrl: location.pathname + location.search } }`），同时保留浏览器原生右键菜单与 `Cmd/Ctrl+Click` 外部打开能力。
- **拒绝备选**：自定义右键菜单或改写 `href` 为相对路径 —— 破坏浏览器原生锚点语义。

### 4. 受保护媒体与同源附件统一归一化为当前 loopback 绝对 URL
- **理由**：`message-image.tsx:129` 的 `im:conversation-invalidated` 回调直接对 `url` 执行 `new URL(url)`（无 base），若归一化为相对路径会抛 `TypeError`；`attachment-preview-modal.tsx:162-166, 286-288` 对同源非受保护附件直接 `fetch(href)`，若未把 `imOrigin` 改写至 loopback origin 会触发 CORS。统一归一化为 `new URL(pathname + search, window.location.origin).href`（受保护资源不含 search/hash，仅 `pathname`），既保证 `new URL(url)` 恒合法，又让 `authFetch`/`fetch` 全程走 Desktop 本地代理鉴权。
- **拒绝备选**：归一化为相对路径 `/im/v1/...` —— 破坏既有 `new URL(url)` 调用点。

### 5. 裸站内 URL 仅在渲染层美化（含人类手贴链接），通过只读订阅响应真实生产缓存
- **理由**：保持底层消息文本为完整 URL 可确保微信/飞书等外部纯文本渠道直接可点；客户端仅在渲染层对“可见文字等于 URL”的当前 IM 应用内链接替换为友好标签，并同步覆盖 Agent Markdown 与人类消息 `renderInlineContent`（剥离尾部中文/英文标点，与 iOS 对齐）。
- **只读缓存订阅**：`use-in-app-link-lookup.ts` 通过 `useSyncExternalStore` 订阅 `queryClient.getQueryCache()`，读取当前登录用户真实缓存键 `["chat", "conversations"]` 与 `["contacts", userId]`（回查 `["contacts", userId, "agents"]` / `["chat", "agents"]`），**零额外网络请求**，且在 `TaskGraphLink` 内部直接订阅，不受 `MarkdownContent` 的 `React.memo` 阻断，缓存异步回填后自动从兜底文案收敛为真实实体名。
- **复制保真**：美化锚点标注 `data-im-bare-url={canonicalHref}`，`serializeMessageBody` 遇到该属性直接输出真实完整 URL，具名链接输出 `label (absoluteUrl)`（Desktop 下相对路径以 `imOrigin` 补全）；iOS `MarkdownContent.copy(...)` 直接遍历原始 Markdown AST，天然保真。

### 6. iOS 统一 `InAppIMRoute`、跨子视图模态协同收起与权限/裸附件闭合
- **理由**：
  1. 真实 iOS 旅程中任务卡（`TaskEmbeddedCardsView`）、任务图（`TasksView`/`TaskGraphView`）、Agent 活动弹窗（`ChatWorkNavigation`）与卡片弹窗（`InteractiveNodeView`）均持有局部 `.sheet`。`RootTabs.handleInAppURL` 广播 `Notification.Name.nanoDismissPresentedSheets` 让所有局部弹窗同步关闭，并把顶层链接弹窗收口为单状态 `activeLinkSheet`（在清空与广播后的下一主线程帧呈现新 sheet），同时在 `TabView` 与 `.sheet(item: $activeLinkSheet)` 内容内部**双向注入** `openURL` 与 `InAppLinkDirectory`，彻底消除弹窗遮挡与逃逸 Safari。
  2. `/settings/agents/:id?view=work|events|channels` 先经可取消的 `agentLinkTask` 拉取 `agentContact(id:)`，复用 `AgentsView` 同口径的 owner 与 `work_mode == "global"` 校验，不满足时安全回退 `AgentProfileView`；加载态与失败错误在当前可见弹窗/根层显式提示，不静默写进不可见的 `chat.listError`。
  3. `MarkdownContent.pieces` 在文本切分阶段先扫描裸 URL，命中当前 IM 受保护附件/图片路径时切分为 `.attachment`/`.image` 走端内鉴权下载预览，避免裸跳 Safari。

## 接口与数据流

### 1. 前端统一路由解析契约（`src/IM/frontend/src/features/navigation/in-app-im-link.ts`）

```ts
export type InAppImRouteKind =
  | "chat_list"
  | "chat_conversation"
  | "tasks_list"
  | "task_detail"
  | "settings_root"
  | "settings_agents_list"
  | "settings_agent_new"
  | "settings_node_agent_new"
  | "settings_agent_detail"
  | "settings_nodes"
  | "settings_models"
  | "settings_company"
  | "settings_policies"
  | "settings_account"
  | "people"
  | "me"
  | "onboarding"
  | "bind_confirm";

export interface ResolvedInAppImRoute {
  kind: InAppImRouteKind;
  /** Path + query + hash passed to React Router `navigate()`. */
  appPath: string;
  /** Canonical public URL kept on DOM `href` and clipboard copy (uses `imOrigin` on Desktop). */
  canonicalHref: string;
  entityId?: string;
  nodeId?: string;
  view?: string;
  hasMessageLocation?: boolean;
  threadId?: string;
  pairBrowser?: boolean;
}

export interface InAppLinkEntityLookup {
  conversationTitle(conversationId: string): string | undefined;
  agentName(agentId: string): string | undefined;
}
```

### 2. 裸站内链接展示与中英文兜底映射表（M1 / M2 共享规范）

- **适用条件**：仅当链接为当前已连接 IM 应用内路由且为**裸 URL**（可见文字等同于 URL 本身）时应用；具名 Markdown 链接（如 `[原话](...)`）与行内代码/代码块保持原样。
- **行内视觉约束**：
  - **Web / Desktop**：采用轻量行内内链芯片样式（`im-md-link--in-app`，微弱主题浅底 + 圆角，前附 13px 同色线性小图标，无外链 `↗` 箭头），长实体名在 `max-width: 24ch` 处单行省略，悬停 `title` 显示完整 `canonicalHref`。与前置文字（如 `聊天：`、`设置：`）同行自然衔接，不强制换行，也不叠加冗余冒号。
  - **iOS**：受 `SwiftUI.Text(AttributedString)` 行内排版机制约束，渲染为紧凑同色行内链接文案（不强行拆成独立块或打断段落），长实体名截断上限 24 字符（超出加 `…`），保持与 Web/Desktop 完全一致的中英文文案。

| 路由 / 参数变体 | 命中本地实体名（zh / en） | 未命中兜底（zh / en） | 图标语义（Web/Desktop） |
|---|---|---|---|
| `/chat` | — | `消息列表` / `Chats` | `message-square` |
| `/chat/:id` | `{title}` / `{title}` | `打开会话` / `Open chat` | `message-square` |
| `/chat/:id?message_id=...` | `{title} · 原消息` / `{title} · Original message` | `查看原消息` / `View message` | `message-square` |
| `/chat/:id?thread=...` | `{title} · 话题` / `{title} · Thread` | `查看话题` / `View thread` | `message-square` |
| `/tasks` | — | `任务列表` / `Tasks` | `list-checks` |
| `/tasks/:id`（含 `?scope`/`?node`） | — | `查看任务` / `View task` | `list-checks` |
| `/settings`、`/settings/agents` | — | `助手列表` / `Agents` | `bot` |
| `/settings/agents/new` | — | `新建助手` / `New agent` | `bot` |
| `/settings/nodes/:nodeId/agents/new` | — | `新建助手` / `New agent` | `bot` |
| `/settings/agents/:id`（默认） | `{name} · 设置` / `{name} · Settings` | `助手设置` / `Agent settings` | `sliders-horizontal` |
| `/settings/agents/:id?view=work` | `{name} · 工作记录` / `{name} · Work` | `工作记录` / `Agent work` | `activity` |
| `/settings/agents/:id?view=events` | `{name} · 事件源` / `{name} · Event sources` | `事件源` / `Event sources` | `webhook` |
| `/settings/agents/:id?view=channels` | `{name} · 外部通道` / `{name} · Channels` | `外部通道` / `Channels` | `plug` |
| `/settings/nodes`（默认） | — | `节点管理` / `Computers` | `laptop` |
| `/settings/nodes?pair_browser=1` | — | `连接日常 Chrome` / `Connect Daily Chrome` | `laptop` |
| `/settings/models` | — | `模型服务` / `Model services` | `cpu` |
| `/settings/company` | — | `成员管理` / `Company members` | `users` |
| `/settings/policies` | — | `用量与规则` / `Usage & policies` | `shield` |
| `/settings/account`、`/me` | — | `账号设置` / `Account settings` | `user-cog` |
| `/people`（Web/Desktop） | — | `同事` / `People` | `users` |
| `/onboarding`（Web/Desktop） | — | `初始化引导` / `Onboarding` | `sparkles` |
| `/bind/confirm`（Web/Desktop） | — | `确认设备绑定` / `Confirm binding` | `link` |

### 3. iOS 统一路由解析与弹窗契约（`src/IM/ios/NanoIM/App/InAppIMLink.swift`）

- `InAppIMRoute.parse(_ url: URL, origin: URL) -> InAppIMRoute?`：校验 `ServerOrigin.same(origin, url)` 且无 `user`/`password`，严格按匹配优先级解析（静态保留路径先于动态 `:id`）：
  - `/chat` → `.chatList`（切聊天 Tab 并清空 `chatPath`）
  - `/chat/:id`（含 `?message_id=` / `?thread=`）→ `.chat(id, location, threadRootID)`
  - `/tasks` → `.tasksList`（切任务 Tab）
  - `/tasks/:id`（含 `?scope=` / `?node=`）→ `.task(id, scope, node)`
  - `/settings`、`/settings/agents` → `.agentsList`（切助手 Tab）
  - `/settings/agents/new` → `.agentCreate(nodeID: nil)`
  - `/settings/nodes/:nodeId/agents/new` → `.agentCreate(nodeID: nodeId)`
  - `/settings/agents/:id`（含 `?view=work|events|channels`）→ `.agentDetail(id, requestedTab)`（拉取 `agentContact(id:)` 后按 `canManage` 与 `work_mode == "global"` 校验，不满足时回退 `AgentProfileView`）
  - `/settings/nodes` → `.settingsNodes`
  - `/settings/models` → `.settingsModels`
  - `/settings/company` → `.settingsCompany`
  - `/settings/policies` → `.settingsPolicies`
  - `/settings/account`、`/me` → `.settingsAccount`
  - 其余路径（如 `/about`、`/blog`、`/people`、未知路径）返回 `nil` 交 Safari（不带凭据）。
- `InAppLinkSheet` 单状态枚举 + `Notification.Name.nanoDismissPresentedSheets`：
  - `AgentCreateView` 自带关闭操作栏，外层 `.sheet` 不叠加重复的“完成”按钮；其余无自带关闭栏的详情页提供单个“完成/Done”关闭项。
  - `agentDetail` 使用 `agentLinkTask` 最新胜出可取消加载，弹窗内呈现加载骨架并在加载失败时提供可见错误提示与关闭按钮。
- `InteractiveRuntime.swift` & `InteractiveWebView.swift`：`InteractiveRuntime` 的 `open_url` 支持以 `/` 开头（非 `//`）的安全相对路径，基于 `client.baseURL` 解析后再交由 `openURL` 闭包进入 `RootTabs.handleInAppURL`；`InteractiveWebView` 同步处理卡片内相对 `<a href="/...">` 被 WebKit 解析为非 bundle `file://` URL 的情形，仅在其 `path` 匹配 `InAppIMRoute` 时按 `runtime.client.baseURL` 还原绝对地址并转发 `runtime.openURL`。

### 4. 核心点击与渲染主流程

```mermaid
sequenceDiagram
  actor U as 用户
  participant UI as 消息(Agent/人类)/任务/Work/卡片/预览
  participant P as 统一策略 (in-app-im-link / InAppIMLink)
  participant C as 只读缓存订阅 (conversations / contacts)
  participant NAV as 应用内路由 (useNavigate / RootTabs)
  participant OS as 外部浏览器 (openDesktopExternal / Safari)

  Note over UI,C: 渲染阶段
  UI->>P: 解析 href + currentUrl (+ Desktop imOrigin / iOS baseURL)
  alt 命中当前 IM 受保护附件/图片
    UI-->>U: 归一化本地代理 URL / iOS 切分受保护附件组件
  else 命中当前 IM 主应用路由
    opt 裸 URL (可见文字 == URL)
      P->>C: 只读订阅查找会话/助手名称（无网络请求）
      C-->>P: 命中实体名或按映射表返回中英文兜底名
    end
    UI-->>U: 渲染无 ↗ 的站内链接（DOM href 保留真实 IM 域名）
  else 外链 / 跨服 / 非应用路径
    UI-->>U: 保留原外链样式与安全属性
  end

  Note over U,OS: 点击阶段
  U->>UI: 普通点击链接
  alt 命中当前 IM 主应用路由
    UI->>NAV: 端内导航至目标页面（关闭预览/局部 sheet，保留草稿/返回态）
  else 外链 / 跨服 / Desktop 非应用同源路径
    UI->>OS: 系统默认浏览器打开（不携带 IM 凭据）
  end
```

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1：跨端代码与契约审查 | 1) 前端与 iOS 实现是否完全覆盖 `incident.md` 全部验收场景、边界与安全隔离（跨服、非应用同源与相对路径、受保护媒体 loopback 绝对 URL 归一化、真实缓存键只读订阅、人类消息与交互卡片覆盖、iOS 子模态收起与权限回退、复制保真、OpenUI 产物无漂移）；2) 三份 delta-spec 是否与最终实现和现有 `docs/specs/im/` 语义一致 | `change-code-review`（交付前） | 审阅完整 diff、Vitest 前端/Desktop（`darwin-arm64` + `win32-x64`）单测输出、`check:interactive-assets`、`build` / `build:ios-ui` 输出、iOS `xcodebuild test` 结果与 `specs/im/*.md` delta 校对 |
| G2：桌面、Web 与 iOS 体验与交互验收 | 1) 聊天正文（含 Agent 回复与人类手贴）中的当前 IM 裸链接（如 `聊天：https://...`、`设置：https://...`）与具名内链（如 `原话`）在真实界面中是否视觉自然、不喧宾夺主、无多余 `↗` 图标；2) 在真实运行界面及 Desktop 注入上下文下点击会话/设置/来源定位/交互卡片/附件预览/外链是否符合预期，悬停与整条复制是否保留真实公网 URL；3) iOS 模拟器测试与（若可用）界面导航核对 | `frontend-experience-review` + `product-journey-review`（交付前合并同组，共享同一隔离运行现场与 Playwright / 模拟器验证） | 隔离前端/IM 服务实测与 Playwright 截图走查（Web 与 Desktop 注入上下文态），留存实际画面截图、点击跳转与剪贴板输出证据；iOS 运行 `xcodebuild test`（iOS Simulator），若本机无真机/模拟器 UI 自动化会话则按 `frontend-experience.md` 在证据中显式记录实测边界与剩余缺口 |

## 契约层增量 (delta-spec)

- `IM / Web Chat UX`：[specs/im/web-chat-ux.md](specs/im/web-chat-ux.md)（目标 `docs/specs/im/web-chat-ux.md`）—— 扩展既有 `Web IM 聊天链接按目标类型自然导航`，覆盖全主应用路由 SPA 导航、人类消息与交互卡片链接、裸站内 URL 的友好展示及复制真实地址保真。
- `IM / Desktop Client`：[specs/im/desktop-client.md](specs/im/desktop-client.md)（目标 `docs/specs/im/desktop-client.md`）—— 以 `ADDED Requirement` 新增 Desktop（macOS / Windows）当前 `imOrigin` 站内链接主窗口直达、真实域名复制保真、裸链接友好展示与外链/跨服/非应用路径隔离契约（完整保留既有 Requirement 与全部 6 个 Scenario 不被误覆盖）。
- `IM / iOS Client`：[specs/im/ios-client.md](specs/im/ios-client.md)（目标 `docs/specs/im/ios-client.md`）—— 新增原生 iOS 全站内链接路由导航（含权限回退）、跨弹窗与交互卡片 `openURL` 传播、中文标点紧贴裸 URL 与裸受保护附件识别、友好标签呈现及复制保真契约。
- `Gateway`：`no spec delta`（不涉及节点/中继行为变更）。

## 风险与回退

- **风险 1：受保护媒体/附件在 Desktop 传入绝对 `imOrigin` URL 引发 `new URL(url)` 异常或跨源 CORS**
  - **缓解**：`protectedResourceUrl` 统一归一化为当前 loopback 绝对 URL（`new URL(url.pathname, window.location.origin).href`），`AttachmentPreviewModal` 同理将同源 `imOrigin` URL 改写至 `window.location.origin` 后再 `fetch`。
- **风险 2：缓存异步回填后裸链接标签不刷新或误发额外请求**
  - **缓解**：`use-in-app-link-lookup.ts` 使用 `useSyncExternalStore` 只读订阅 React Query 缓存事件，读取真实生产键 `["chat", "conversations"]` 与 `["contacts", userId]`（回查 agents 键），由 `TaskGraphLink` 内部直接订阅，不触发网络请求且不受 `MarkdownContent` `React.memo` 阻断。
- **风险 3：iOS 局部 `.sheet` 与 `RootTabs` 顶层弹窗冲突导致跳转被遮挡或静默丢弃**
  - **缓解**：统一广播 `nanoDismissPresentedSheets` 关闭任务卡/任务图/Agent 活动/卡片等局部 `.sheet`，顶层收敛为单一 `activeLinkSheet` 并在清理后的下一帧呈现新弹窗；`agentDetail` 做可取消最新胜出加载与权限回退。
- **风险 4：iOS 裸 URL 扫描误伤代码块、显式链接或裸受保护附件 URL**
  - **缓解**：仅在 `MarkdownContent.pieces` 中扫描普通文本叶子节点（排除代码与显式链接），命中受保护附件/图片路径先切分为 `.attachment`/`.image` 走认证加载，并做括号配对与中英文尾随标点剥离。
- **风险 5：修改 `open-intelligent-ui` 引发生成资产漂移或破坏 iOS `WKWebView` 卡片链接**
  - **缓解**：不改组件 Zod schema 与 `description`，且锁定 `InteractiveLinkContext` 无 Provider 时默认渲染原生 `<a target="_blank" rel="noopener noreferrer">`；M1 强制跑通 `npm run check:interactive-assets` 与 `npm run build:ios-ui`。
- **回退方案**：所有改动集中在客户端前端链接路由层与 iOS 链接处理层，无数据库迁移、无后端协议破坏性变更，单次 revert 即可无损回退。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM Server + Frontend，用于真实产品体验与交互验证） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh --profile daily`（纯前端联调可用 `cd src/IM/frontend && npm run dev`） | 见 `e2e-up.sh` 输出端口的 `/health` 或前端页面加载 |

**Review 驱动方式**：
- **前端与 Desktop（`darwin-arm64` / `win32-x64` 共享 WebView 层）**：
  - `cd src/IM/frontend && npm run test -- src/features/navigation/ src/features/chat/components/message-content-policy.test.ts src/features/chat/components/message-pane.test.tsx src/desktop/desktop-client.test.tsx src/features/chat/interactive/interactive-card.test.tsx src/features/chat/chat-source-navigation.test.tsx src/features/settings/nodes/web-browser-pairing.test.tsx`
  - `cd src/IM/frontend && npm run check:interactive-assets && npm run build && npm run build:ios-ui`
  - 在隔离栈上用 Playwright 对 Web 与注入 `window.__CREWDEN_DESKTOP__` 的 Desktop 态截图与交互验收（检查裸链接友好标签、具名链接无 `↗`、左键端内导航、悬停与整条复制保留 `imOrigin`、外链/非应用路径走 `openDesktopExternal`）。
- **iOS 原生端**（若本机默认 `xcode-select` 指向 CommandLineTools，按需前置 `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`）：
  - 查询本机可用模拟器：`DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcrun simctl list devices available`
  - 运行定向与全量单元测试：`DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcodebuild test -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIM -destination 'platform=iOS Simulator,name=<可用iPhone模拟器>' -only-testing:NanoIMTests/InAppIMLinkTests -only-testing:NanoIMTests/MarkdownContentTests -only-testing:NanoIMTests/InteractiveRuntimeTests`（并跑通 `NanoIMTests` 相关回归套件）。
  - 交互实测边界：若本机环境支持 iOS Simulator 交互运行，补充截图/导航实测；若仅具备无头 `xcodebuild test` 条件，在 `review.md` 诚实标注“已覆盖 Swift 编译与 Simulator XCTest 回归，未执行真机/模拟器手工交互走查”。

**验收前置**：本机已安装 Node/pnpm（前端测试与构建）、Playwright 浏览器及 macOS Xcode + iOS Simulator 运行时（运行 `xcrun simctl list devices available` 确认）。

## Milestones

> 拆分依据：M1（`src/IM/frontend/`，覆盖 Web、移动 Web、Desktop `darwin-arm64` & `win32-x64`）与 M2（`src/IM/ios/`，覆盖 iOS 原生 SwiftUI 客户端）文件集合完全不相交且使用独立工具链（Vite/Vitest/Playwright vs Xcode/XCTest），拆为同并行组 `G1` 的两个独立 milestone 可无冲突并行实施与分端验证。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | Web 与 Desktop（macOS / Windows）站内链接导航与友好展示 | 无 | G1 | `src/IM/frontend/src/features/navigation/**`、`src/IM/frontend/src/features/chat/components/message-content-policy.*`、`src/IM/frontend/src/features/chat/components/message-pane.*`、`src/IM/frontend/src/features/chat/components/message-image.*`、`src/IM/frontend/src/features/chat/attachments/attachment-preview-modal.tsx`、`src/IM/frontend/src/features/tasks/task-graph-link.tsx`、`src/IM/frontend/src/desktop/use-desktop-unsaved-form.tsx`、`src/IM/frontend/src/app/providers.tsx`、`src/IM/frontend/src/features/chat/interactive/**`、`src/IM/frontend/src/desktop/desktop-client.test.tsx`、`src/IM/frontend/src/styles/global.css`、`src/IM/frontend/src/i18n/{zh,en}.ts` | `[reviewer]` 在 Desktop（macOS / Windows）与 Web 上：1) 点击聊天（含 Agent 回复与人类手贴）、来源定位、任务、Work 面板、交互卡片与附件 Markdown 预览中的当前 IM 应用路由链接（含 `/settings/nodes/:nodeId/agents/new`）直接在应用内打开、不跳浏览器且具名内链不显示 `↗`；2) 裸站内链接严格按映射表显示友好标签（缓存异步回填后自动更新为真实实体名且零额外请求），具名链接与代码块保持原样；3) Desktop 悬停、右键复制与整条复制保留真实 `imOrigin` 公网 URL 不露出 `127.0.0.1`；4) 外站、跨服与 Desktop 非应用同源/相对路径仍走系统浏览器且不带凭据，受保护媒体/附件绝对链接走本地代理鉴权且会话撤销监听不报错。<br>`[worker]` 新增并跑通 `in-app-im-link`、真实缓存键只读订阅、`message-content-policy`、`message-pane`（Agent + 人类消息与尾标点剥离）、`desktop-client`（覆盖 `platform: "darwin-arm64"` 与 `"win32-x64"`、普通左键 vs `metaKey`/`ctrlKey`、相对非应用路径外链化）、`interactive-card`（含 `open_url`、相对路径、`submissionConflict` 与无 Provider 默认回退）、`message-image`（含 `im:conversation-invalidated` 回归）与 `attachment-preview-modal` 单测；`npm run check:interactive-assets`、`npm run build`、`npm run build:ios-ui` 全绿；保留 Playwright 实测截图与 DOM/复制验证证据。 |
| M2 | iOS 原生客户端全站内链接导航、弹窗协同与裸链接友好展示 | 无 | G1 | `src/IM/ios/NanoIM/App/InAppIMLink.swift`、`src/IM/ios/NanoIM/App/NanoIMApp.swift`、`src/IM/ios/NanoIM/UI/MarkdownView.swift`、`src/IM/ios/NanoIM/Features/Chat/TaskEmbeddedCardsView.swift`、`src/IM/ios/NanoIM/Features/Tasks/TasksView.swift`、`src/IM/ios/NanoIM/Features/Tasks/TaskGraphView.swift`、`src/IM/ios/NanoIM/Features/Chat/ChatWorkNavigation.swift`、`src/IM/ios/NanoIM/Features/Chat/InteractiveNodeView.swift`、`src/IM/ios/NanoIM/Features/Chat/InteractiveRuntime.swift`、`src/IM/ios/NanoIM/Features/Chat/InteractiveWebView.swift`、`src/IM/ios/NanoIM.xcodeproj/project.pbxproj`、`src/IM/ios/Tests/**` | `[reviewer]` 在 iOS 原生端：1) 聊天正文与任务 `node.links` 中紧贴中文标点的裸 URL（如 `聊天：https://im.nanoim.win/chat/<id>`）可被识别点击并按映射表展示为友好标签（优先本地会话/助手名，否则清晰兜底），具名链接与代码块原样保留，裸写受保护附件/图片走端内认证加载，复制正文保留完整真实 URL；2) 会话、话题、消息定位、任务列表/详情、助手列表/创建（含指定节点新建）/详情/Work/事件源/通道（含权限与 `work_mode` 回退）及节点/模型/公司/策略/账号设置链接均在 App 内打开对应原生界面；3) 从顶层弹窗、任务卡/任务图/Agent 活动局部弹窗与交互卡片（含 `open_url` 与相对 `<a href="/...">` 路径）点击站内链接均平滑收起旧弹窗并切换到目标，不跳 Safari、不遮挡；4) 外站、跨服及无原生承接页面仍安全降级到系统浏览器。<br>`[worker]` 新增并跑通 Swift XCTest 覆盖 `InAppIMRoute.parse` 全路由与边界（含 `/settings/agents/new`、`/settings/nodes/:nodeId/agents/new`、权限/模式回退、跨服与非原生路径拒绝）、`MarkdownContent` 裸 URL（含中文冒号、尾随标点与裸受保护附件切分）、友好标签映射表、`MarkdownContent.copy` 原文保真、`InteractiveRuntime` 相对路径与 `InteractiveWebView` 相对 `file://` 站内链接解析（排除 bundle 资源目录）；确认 Xcode 工程同步且 Simulator `xcodebuild test` 通过。 |
