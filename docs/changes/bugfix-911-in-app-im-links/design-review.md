# Design Review: `bugfix-911-in-app-im-links`

## Round 1

### Metadata

- **reviewer**: Gate 2 independent design reviewer (`antigravity`, subagent `5184f5ea-4e00-4a69-ac5e-e95c374788de`)
- **target**:
  - `docs/changes/bugfix-911-in-app-im-links/incident.md`
  - `docs/changes/bugfix-911-in-app-im-links/design.md`
  - `docs/changes/bugfix-911-in-app-im-links/specs/im/web-chat-ux.md`
  - `docs/changes/bugfix-911-in-app-im-links/specs/im/desktop-client.md`
  - `docs/changes/bugfix-911-in-app-im-links/specs/im/ios-client.md`
  - `docs/changes/bugfix-911-in-app-im-links/milestones/M1/.gitkeep`
  - `docs/changes/bugfix-911-in-app-im-links/milestones/M2/.gitkeep`
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，按流程执行全量审查（独立核实代码库现状断言、生产装配链路、架构职责与复用、设计决定与用户约束、前端体验与原型边界、三份 delta-spec 及两个并行 milestone）。
- **started_at**: `2026-12-09T18:37:05+09:00`
- **completed_at**: `2026-12-09T18:43:51+09:00`
- **duration**: `6m 46s`

### Verdict

**Issues Found** — `3 CRITICAL` / `5 WARNING` / `3 Recommendations`

核心方向（Desktop 在共享前端按 `imOrigin` 识别站内路由、保留真实 `canonicalHref` 并拦截普通左键 SPA 导航、不修改 Rust 宿主沙箱与 PA 随包 Skill、客户端渲染层做只读缓存友好标签）整体合理；但在生产接线核查中发现 **3 个阻塞性缺陷**（受保护媒体相对 URL 归一化导致失效监听抛 `TypeError`、React Query 联系人缓存键与生产不匹配且未处理异步刷新、iOS 仅收口 `RootTabs` 顶层弹窗而遗漏任务卡/任务 Tab/Agent 活动等子视图局部 `.sheet` 重叠与遮挡）以及 **5 个需修订问题**，须在进入实施前收口。

---

### Coverage 与证据

#### 1. 现状断言与生产装配核实
- **已独立核实成立的断言**：
  - Desktop loopback 与 `imOrigin` 注入链路：`src/IM/frontend/src/desktop/desktop-context.ts:121-162` 确实提供 `isDesktopClient()` 与 `getDesktopImOrigin()`，并由 `apps/desktop/src/tray.rs:383-413` 在 `on_navigation` / `on_new_window` 兜底拦截非 loopback `http(s)` 交由 `open_external_url` 打开系统浏览器（不改 Rust 宿主即可保留 `Cmd/Ctrl+Click` 外链语义）。
  - 服务端生产 URL 形态：核实 `apps/im-server/src/work.ts:567`（`/chat/:id?message_id=...`）、`apps/im-server/src/personal-agent-creation.ts:104`（`/settings/agents/:id` 与 `/chat/:id`）、`apps/im-server/src/credential-requests.ts:461`、`apps/im-server/src/event-sources.ts:1167`（`?view=events`）、`apps/im-server/src/task-graphs.ts:565, 1596`、`apps/im-server/src/identity-routes.ts:842`（`/bind/confirm#token=...`）确由服务端或 PA 输出。
  - 前端 `remark-gfm` 解析行为：通过 Node 直接执行当前仓库 `unified + remark-parse + remark-gfm` 核实，`"聊天：https://im.nanoim.win/chat/c_a3lezz"` 与 `"设置：https://im.nanoim.win/settings/agents/family-health-assistant"` 在前端均可自动拆出 `link` 节点（但紧跟尾部中文标点如 `。`/`）` 会被吞入 URL，见 `R1-R2`）。
  - OpenUI 生成资产防漂移：核实 `scripts/generate-interactive-ui.ts:10-35` 仅消费组件 Zod schema 与 `description`，在 `open-intelligent-ui/components/{markdown,text}.tsx` 扩展可选 React Context 不影响 `npm run check:interactive-assets`。
  - iOS 复制保真机制：核实 `src/IM/ios/NanoIM/Features/Chat/ConversationView.swift:1028` 与 `ThreadView.swift:417` 均通过 `MarkdownContent.copy(ChatText.display(...))` 直接序列化原始 Markdown AST（`MarkdownView.swift:76-102`），确实不受展示层友好标签替换影响。
  - iOS 目标原生视图存在性：已核实 `ConversationView`、`TasksView`、`TaskGraphView`、`AgentsView`、`AgentCreateView`、`AgentProfileView`、`AgentWorkView`、`AgentEventSourcesView`、`AgentChannelsView`、`SettingsNodesView`、`ModelServicesNodesView`、`SettingsCompanyView`、`SettingsPoliciesView`、`SettingsAccountView` 均存在于 `src/IM/ios/NanoIM/`。
- **核实存在偏差或遗漏的生产接线**：详见 `R1-C1`、`R1-C2`、`R1-C3`、`R1-W1`、`R1-W2`、`R1-W3`、`R1-W5`。

#### 2. 架构职责、依赖方向与复用判断
- **跨包边界**：改动限定在 `src/IM/frontend/` 与 `src/IM/ios/`，不触及 `packages/dsh-integration`、`apps/node`、`apps/im-server`、`packages/personal-assistant`，符合 `AGENTS.md` 架构红线。
- **职责与复用判断**：
  - **复用既有 `TaskGraphLink` 与 `in-app-im-link.ts` 抽象**：合理。`task-graph-link.tsx` 已是 `message-pane.tsx`、`task-detail-drawer.tsx`、`agent-work-panel.tsx` 的公共链接入口，扩展为统一站内链接组件避免了多处分叉。
  - **Desktop 全局点击监听职责错位（见 `R1-W1`）**：`providers.tsx` 位于 `RouterProvider` 外层（`main.tsx:19-21`），不应反向耦合 `router` 单例；应归属已在 Router 内包裹全部 `appRoutes` 并持有 `useNavigate()` 的 `DesktopRouteAttentionLayout`（`src/IM/frontend/src/desktop/use-desktop-unsaved-form.tsx:86-89`）。
  - **缓存复用键与订阅机制不闭合（见 `R1-C2`）**：复用 React Query 既有缓存方向正确，但需对准真实生产键 `["contacts", userId]` / `["chat", "conversations"]` 并订阅缓存更新，避免与 `MarkdownContent` 的 `React.memo` 冲突。
  - **iOS 弹窗协同边界过窄（见 `R1-C3`）**：仅在 `RootTabs` 合并顶层 `activeLinkSheet` 未覆盖聊天任务卡、任务 Tab 和 Agent 活动页的局部 `.sheet`，需由统一导航关闭信号协调。
  - **无需一次性部署迁移**：已核实无后端/数据库/发布脚本变更，`design.md` 声明“无”成立。

#### 3. 需求、用户约束与前端体验/原型边界
- **用户澄清约束对齐**：不引入跨 App Universal Links（Q1），在客户端渲染层美化当前 IM 裸链接并零额外网络请求、保留复制真实 URL 与外部渠道原样（Q2），方向与用户澄清一致。
- **五端对齐矩阵**：已按 `change-workflow.md` 声明全部 5 个平台（`Web` / `Desktop (macOS)` / `Desktop (Windows)` / `iOS` / `Node`），但 Windows 平台枚举值写错（见 `R1-W5`）。
- **原型与体验边界**：按 `frontend-experience-review/references/prototype-and-runbook.md`，本需求为行内链接样式与文案增强，不因缺少 `prototype.html` 阻断；但 `design.md` 尚未定稿 17+ 路由的中英文兜底文案表、行内视觉形态（避免与 `聊天：`/`设置：` 前缀重复突兀）及跨 Web/Desktop/iOS 一致性规范（见 `R1-W4`）。

#### 4. Delta-spec 与 Milestone 检查
- **三份 delta-spec 锚定核实**：
  - `specs/im/web-chat-ux.md` 正确锚定 `docs/specs/im/web-chat-ux.md:413` 的 `Web IM 聊天链接按目标类型自然导航`，并保留全部既有 Scenarios；但其中“交互卡片相对链接”承诺与方案实现存在缺口（见 `R1-W2`）。
  - `specs/im/desktop-client.md` 锚定 `docs/specs/im/desktop-client.md:105`，但 `MODIFIED` 省略了既有 6 个 Scenario 正文与 Requirement 主干句（见 `R1-W5`）。
  - `specs/im/ios-client.md` 以 `ADDED Requirements` 新增至 `docs/specs/im/ios-client.md`，边界清晰，但需与 `R1-C3`、`R1-W3` 联动确保弹窗与子视图行为闭合。
- **并行 Milestone 检查**：M1（`src/IM/frontend/**`）与 M2（`src/IM/ios/**`）源码集互不相交；核实 `vite.ios.config.ts:48` 指向的 `src/IM/ios/NanoIM/Resources/IntelligentUI/` 为非 git 跟踪构建产物（`git ls-files` 为空），并行组 `G1` 无源码合并冲突。
- **`scripts/docs_check.py` 核实**：运行结果仅报告仓库中既有无关的 5 处 `docs/research/studies/linger-memory-and-evaluation-2026-11-27` 断链，`bugfix-911-in-app-im-links` 自身无文档完整性报错。

---

### 历史问题闭环

首轮审查（Round 1），无历史问题。

---

### Issues

#### `R1-C1` [CRITICAL] `protectedResourceUrl` 归一化为相对路径会破坏 `PrivateMessageImage` 访问撤销监听，且 `AttachmentPreviewModal` 未归一化 `imOrigin` 请求地址
- **具体位置**：
  - `docs/changes/bugfix-911-in-app-im-links/design.md:17`（涉及范围）
  - `docs/changes/bugfix-911-in-app-im-links/design.md:239`（风险 1 缓解）
  - 对照代码：`src/IM/frontend/src/features/chat/components/message-image.tsx:126-134`、`src/IM/frontend/src/features/chat/attachments/attachment-preview-modal.tsx:78-84, 162-166, 286-288`
- **证据**：
  1. `design.md:17, 239` 明确要求 `protectedResourceUrl` 命中 Desktop `imOrigin` 时“归一化为相对路径（`/im/v1/conversations/...`）”。但 `message-image.tsx:129` 在 `im:conversation-invalidated` 监听器中直接执行 `if (new URL(url).pathname.split("/")[4] !== id) return;`（未传第二个 `base` 参数），对相对路径调用 `new URL("/im/v1/...")` 会直接抛出 `TypeError: Invalid URL`。
  2. `attachment-preview-modal.tsx:162-166` 与 `:286-288` 对 `isSameOriginUrl(href)` 命中分支直接执行 `fetch(href)`。若仅按 `design.md:17` 令 `isSameOriginUrl` 兼容 Desktop `imOrigin` 而未将请求目标改写至 loopback origin，Desktop 会向 `https://<imOrigin>/...` 直接发起跨源请求。
- **未修后果**：Desktop 下打开以绝对 `imOrigin` 写出的受保护图片后，一旦发生会话权限撤销/退群事件，`invalidate` 回调抛异常并无法关闭预览对话框或刷新鉴权状态；同源非受保护附件在 Desktop 预览/下载触发 CORS 失败。
- **修订要求**：明确 `protectedResourceUrl` 命中当前 `imOrigin` 时归一化为当前 loopback 绝对 URL（`new URL(url.pathname, window.location.origin).href`，或在 `message-image.tsx:129` 同步传入 `window.location.href` 作为 `base`），并明确 `AttachmentPreviewModal` 对匹配当前 `imOrigin` 的同源 URL 先归一化至本地代理地址后再调用 `fetch`。

#### `R1-C2` [CRITICAL] 前端 `use-in-app-link-lookup.ts` 声明的缓存键 `["contacts"]` 与真实生产键不匹配，且未解决缓存异步就绪后的刷新
- **具体位置**：
  - `docs/changes/bugfix-911-in-app-im-links/design.md:13, 41`
  - 对照代码：`src/IM/frontend/src/app/providers.tsx:44`、`src/IM/frontend/src/features/chat/chat-workspace-page.tsx:493, 643, 656`、`src/IM/frontend/src/features/settings/agents/agent-profile-page.tsx:34`、`src/IM/frontend/src/features/chat/components/message-pane.tsx:2356-2436`
- **证据**：
  1. 生产代码中不存在精确键 `["contacts"]`：联系人列表实际写入 `["contacts", user?.id]`（`providers.tsx:44`、`chat-workspace-page.tsx:656`），助手页使用 `["contacts", self, "agents"]`（`agent-profile-page.tsx:34`），聊天工作台另有 `["chat", "agents"]`（`chat-workspace-page.tsx:643`）；会话列表写入 `["chat", "conversations"]`（`app-shell.tsx:60`、`chat-workspace-page.tsx:493`）。按方案精确读取 `["contacts"]` 在真实运行时将恒返回 `undefined`。
  2. `MarkdownContent`（`message-pane.tsx:2356`）使用 `React.memo` 包装且 `components` 仅依赖 `[participantMap, onCopyCode, interactiveMentionIds, onMentionClick, t]`。若 `use-in-app-link-lookup.ts` 仅做一次性 `getQueryData` 而不订阅 React Query 缓存变化，冷启动或深链进入会话时消息先于联系人/会话列表返回，裸链接会永久停留在兜底标签而不会更新为实体名。
- **未修后果**：真实产品中所有 `https://<imOrigin>/settings/agents/<agent_id>` 裸链接均无法命中本地助手名称，且异步缓存回填后无法自动收敛为真实名称。
- **修订要求**：明确 `use-in-app-link-lookup.ts` 对准当前登录用户的真实缓存键（`["chat", "conversations"]` 与 `["contacts", userId]`，并兼容 `["contacts", userId, "agents"]` / `["chat", "agents"]` 只读回查），且通过只读订阅（如 `queryClient.getQueryCache().subscribe` + `useSyncExternalStore`，或 `useQuery({ enabled: false })`）在不发起任何网络请求的前提下响应缓存更新。

#### `R1-C3` [CRITICAL] iOS 仅收口 `RootTabs` 顶层弹窗，遗漏任务卡、任务 Tab 与 Agent 活动等子视图局部 `.sheet` 导致的模态重叠与遮挡
- **具体位置**：
  - `docs/changes/bugfix-911-in-app-im-links/design.md:23, 125-127, 242-243`
  - `docs/changes/bugfix-911-in-app-im-links/incident.md:167-170`
  - 对照代码：`src/IM/ios/NanoIM/Features/Chat/TaskEmbeddedCardsView.swift:55-80`、`src/IM/ios/NanoIM/Features/Tasks/TasksView.swift:238`、`src/IM/ios/NanoIM/Features/Tasks/TaskGraphView.swift:158, 772, 787, 858-862`、`src/IM/ios/NanoIM/Features/Chat/ChatWorkNavigation.swift:59-79`、`src/IM/ios/NanoIM/Features/Chat/InteractiveNodeView.swift:392`、`src/IM/ios/NanoIM/App/NanoIMApp.swift:426-488`
- **证据**：
  1. 在真实 iOS 旅程中，任务详情与 Work 详情弹窗大量由子视图局部 `.sheet` 呈现：聊天内嵌任务卡（`TaskEmbeddedCardsView.swift:55` `.sheet(item: $inspectedRef)`）、任务 Tab/任务图（`TasksView.swift:238` / `TaskGraphView.swift:158` `.sheet(item: $selected)`）、点击 Agent 头像打开活动/Work（`ChatWorkNavigation.swift:59` `.sheet(item: $navigation.activity)`）以及旧版交互卡片弹窗（`InteractiveNodeView.swift:392`）。这些局部弹窗内部直接渲染 `MarkdownView`（`TaskGraphView.swift:772, 787`、`AgentWorkView.swift:657`）。
  2. 当上述局部 `.sheet` 打开时，点击其中站内链接会触发 `RootTabs` 的 `openURL`：若目标需要呈现 `RootTabs` 的 `activeLinkSheet`，UIKit 因当前已有子模态呈现而静默丢弃新的 `activeLinkSheet`；若目标为 `/chat/:id` 或切 Tab，`RootTabs` 只清空自己的 `activeLinkSheet`，旧的局部 `.sheet` 仍停留在屏幕最前遮挡目标页面。
  3. 同步核查发现：`TaskGraphView.swift:858-862` 渲染任务 `node.links` 使用原始 `Link(text, destination: url)`，不解析相对路径也未走友好标签；`NanoIMApp.swift:456-466` 异步拉取 `client.agentContact(id:)` 期间无加载/并发取消策略，失败仅写入 `chat.listError`（不在聊天列表时用户无感知）。
- **未修后果**：在最常见的任务卡详情弹窗和头像 Work 弹窗中点击站内链接时，目标页被旧弹窗遮挡或新弹窗静默失效，直接不满足 `incident.md:167-170` 验收标准。
- **修订要求**：设计统一的端内导航收起机制（例如 `RootTabs` 发出导航收起信号/令牌，由 `TaskEmbeddedCardsView`、`TasksView`、`TaskGraphView`、`ChatWorkNavigation`、`InteractiveModal` 监听并关闭自身局部 `.sheet`，待下一帧再呈现新的 `activeLinkSheet`）；同时明确 `agentDetail` 异步获取联系人的加载、并发覆盖取消与错误反馈方式，并覆盖 `TaskGraphView.swift:858-862` 的 `node.links`。

#### `R1-W1` [WARNING] Desktop 全局点击拦截耦合 `providers.tsx` 与浏览器单例 `router`，且遗漏相对路径非应用链接的 Desktop 外链兜底
- **具体位置**：
  - `docs/changes/bugfix-911-in-app-im-links/design.md:18, 106, 114-118`
  - 对照代码：`src/IM/frontend/src/main.tsx:19-21`、`src/IM/frontend/src/app/router.tsx:59, 63-64, 147`、`src/IM/frontend/src/desktop/use-desktop-unsaved-form.tsx:86-89`、`src/IM/frontend/src/app/providers.tsx:108-123`、`src/IM/frontend/src/test/render-router.tsx:49-53`
- **证据**：
  1. `AppProviders` 包裹在 `RouterProvider` 之外（`main.tsx:19-21`），若在 `providers.tsx` 直接调用 `router.navigate(...)`，会硬绑定 `createBrowserRouter` 全局单例，导致使用 `createMemoryRouter` 的测试（`renderRouter`）无法通过同一路径生效或在测试中污染 `window.history`。本仓已有位于 Router 上下文内、包裹全部 `appRoutes` 并已调用 `useNavigate()` 的 `DesktopRouteAttentionLayout`（`use-desktop-unsaved-form.tsx:86-89`），更适合承接 Desktop 全局站内导航分发。
  2. `providers.tsx:113` 现有全局点击拦截器以 `if (!/^https?:\/\//i.test(rawHref)) return;` 忽略所有相对路径。若消息或卡片中出现指向当前 IM 非应用页面的相对链接（如 `[关于](/about)`、`[博客](/blog)`、`[文档](/openapi.json)`），`TaskGraphLink` 不按 SPA 导航接管、`onDocClick` 又跳过相对路径，WebView 会直接在 `http://127.0.0.1:<port>/...` 导航并加载公开营销页或 404，违背 `specs/im/desktop-client.md:18` 与 `docs/specs/im/desktop-client.md:182`。
- **未修后果**：生产与测试路由接线分叉；Desktop 点击相对非应用路径在主窗口内加载官网/下载/404 且暴露 loopback 地址。
- **修订要求**：将 Desktop 全局点击导航边界移入 `DesktopRouteAttentionLayout`（使用活跃 `useNavigate()`）或经由 Router 内注册回调解耦；明确对未命中主应用路由且非 `blob:/data:/mailto:/file:/#hash/[download]` 的相对同源链接，在 Desktop 端拼接 `imOrigin` 后走 `openDesktopExternal`。

#### `R1-W2` [WARNING] 人类消息 `renderInlineContent`、交互卡片相对路径与 `submissionConflict` 链接存在落点遗漏及 iOS 无 Provider 默认行为未说明
- **具体位置**：
  - `docs/changes/bugfix-911-in-app-im-links/design.md:19, 123`
  - `docs/changes/bugfix-911-in-app-im-links/specs/im/web-chat-ux.md:18, 25`
  - `docs/changes/bugfix-911-in-app-im-links/specs/im/desktop-client.md:12`
  - 对照代码：`src/IM/frontend/src/features/chat/components/message-pane.tsx:2456-2493, 2544-2546`、`src/IM/frontend/src/features/chat/interactive/interactive-card.tsx:182-193, 253`、`src/IM/frontend/src/features/chat/interactive/open-intelligent-ui/components/style.ts:19-23`、`src/IM/frontend/src/ios-interactive/main.tsx:73-88`、`src/IM/ios/NanoIM/Features/Chat/InteractiveRuntime.swift:204, 323`、`src/IM/frontend/src/features/chat/attachments/attachment-preview-modal.tsx:60-66`
- **证据**：
  1. `design.md:123` 以“覆盖用户手贴链接”为决策理由，且 iOS 全部消息（含人类消息）都走 `MarkdownView`（`ChatMessageView.swift:133`）；但前端 `message-pane.tsx:2544-2546` 对普通人类消息走 `renderInlineContent`（仅切分 `` `code` `` 与 `**bold**`），既不把裸 URL 转为链接也不经 `TaskGraphLink`，导致 Web/Desktop 用户手贴链接不可点也无友好展示，与决策 4 及 iOS 表现矛盾。
  2. `specs/im/web-chat-ux.md:18` 与 `specs/im/desktop-client.md:12` 承诺交互卡片支持“指向当前 IM 服务主应用路由的**相对或绝对**链接”，但 `open-intelligent-ui/components/style.ts:19` 的 `webUrl()`、`interactive-card.tsx:184` 及 iOS `InteractiveRuntime.swift:204, 323` 均拒绝相对路径；同时 `interactive-card.tsx:253` 的 `submissionConflict` 锚点直接渲染原始 `<a href="/chat/...">`（触发整页重载），未替换为 `TaskGraphLink`。
  3. `open-intelligent-ui` 同样被 `vite.ios.config.ts` 打包进 iOS `WKWebView`（`src/IM/frontend/src/ios-interactive/main.tsx`），但 `design.md` 未明确 `InteractiveLinkContext` 在无 Provider（iOS 沙箱）时的默认回退仍需渲染原生 `<a target="_blank" rel="noopener noreferrer">` 以保持 `InteractiveWebView.swift` 拦截契约。
  4. `attachment-preview-modal.tsx:60-66` 的 Markdown 预览链接也硬编码 `target="_blank"`，未说明是纳入统一处理还是显式留作范围外。
- **未修后果**：人类手贴链接跨端不一致；交互卡片相对路径与冲突链接违背 delta-spec；iOS 交互卡片包若误改无 Provider 默认渲染会破坏链接点击。
- **修订要求**：明确是否同步扩展 `renderInlineContent` 支持裸 URL 识别与友好站内链接；明确交互卡片与 `InteractiveRuntime` 对相对路径的支持（或收窄 delta-spec 表述）、将 `interactive-card.tsx:253` 切换为 `TaskGraphLink`、锁定 `InteractiveLinkContext` 无 Provider 默认回退语义，并交代 `AttachmentPreviewModal` Markdown 预览链接边界。

#### `R1-W3` [WARNING] 路由白名单遗漏既有真实页面 `/settings/nodes/:nodeId/agents/new`，且 iOS 助手子视图权限与裸受保护附件链接边界未收口
- **具体位置**：
  - `docs/changes/bugfix-911-in-app-im-links/design.md:134-151, 173-186`
  - 对照代码：`src/IM/frontend/src/app/router.tsx:114-126`、`src/IM/ios/NanoIM/Features/Agents/AgentsView.swift:383-406, 480-482`、`src/IM/ios/NanoIM/Features/Me/SettingsNodesView.swift:185`、`src/IM/ios/NanoIM/UI/MarkdownView.swift:30-35`
- **证据**：
  1. Web（`router.tsx:122`）与 iOS（`AgentCreateView(client:nodeID:)`，`SettingsNodesView.swift:185`）均已提供 `/settings/nodes/:nodeId/agents/new`，但 `InAppImRouteKind` 与 `InAppIMRoute` 均遗漏该路由。
  2. iOS `AgentsView.swift:383-406` 中 `AgentChannelsView` 仅限 owner、`AgentEventSourcesView` 仅限 owner 且 `work_mode == "global"`、`AgentWorkView` 仅限 `work_mode == "global"`（个人助手仅限 owner）。`design.md:180` 直接按 `?view=events|channels|work` 弹出对应视图，未约定非 owner 或 `single_thread` 助手的校验与回退（例如先读 `agentContact` 判断权限/模式，不符合时回退 `AgentProfileView`）；亦未说明 `AgentCreateView` 在 `.sheet` 包装下与外层 `Done` 按钮的导航栏共存关系。
  3. iOS `MarkdownView.swift:30-35` 仅对显式 `Markdown.Link` 拦截 `/im/v1/conversations/.../attachments/...`；若新增裸 URL 扫描仅在 `inline()` 内给普通文本加 `.link`，则裸写的当前 IM 受保护附件/图片 URL 会经 `openURL` 落回 `.systemAction` 裸跳 Safari 导致鉴权失败。
- **未修后果**：真实存在的“在指定电脑新建助手”链接被甩出浏览器；iOS 通过深链误入无权管理子页；iOS 裸受保护附件链接跳 Safari 失败。
- **修订要求**：双端路由白名单补齐 `/settings/nodes/:nodeId/agents/new`；明确 iOS `/settings/agents/:id?view=...` 的权限与 `work_mode` 回退规则及 `AgentCreateView` 关闭交互；明确 iOS `MarkdownContent.pieces` 对裸写受保护附件/图片 URL 的切分或认证打开方式。

#### `R1-W4` [WARNING] 裸站内链接的友好标签文案映射与视觉形态未定稿，M1/M2 并行实施易出现跨端漂移与前缀冗余
- **具体位置**：
  - `docs/changes/bugfix-911-in-app-im-links/design.md:12, 20, 115, 121, 270-271`
  - 对照：`incident.md:9, 19, 30, 184`、`/Users/czj/.gemini/config/skills/frontend-experience-review/references/prototype-and-runbook.md`
- **证据**：
  1. `design.md` 将“友好标签”列为双端核心交付（M1 与 M2 同组 `G1` 并行），但未定义：
     - 全部 `InAppImRouteKind`（含带 `?message_id=` / `?thread=` / `?view=work|events|channels` / `?pair_browser=1` 等参数变体）在“命中本地实体名”与“未命中兜底”时的精确中英文文案映射表；
     - 在用户截图真实上下文（`聊天：https://im.nanoim.win/chat/c_a3lezz`、`设置：https://im.nanoim.win/settings/agents/family-health-assistant`）下的行内视觉形态与约束（例如：Web/Desktop 是轻量行内链接还是浅底药丸、是否带 12-14px 前置小图标、长会话名是否截断及上限、悬停 `title` 展示真实 URL；iOS 受 `SwiftUI.Text(AttributedString)` 行内排版限制如何保持轻量一致而非强行拆行）。
  2. 不以缺少 `prototype.html` 阻断，但这些文案与视觉边界属于 M1/M2 共享契约，在设计阶段留白会让两个并行 worker 各自发明不同的中英文文案和风格。
- **未修后果**：Web/Desktop 与 iOS 对同一条 PA 回复呈现出不一致的兜底标签或突兀样式，或出现生硬文案导致交付前体验返工。
- **修订要求**：在 `design.md` 补充一张紧凑的“裸站内链接展示与中英文兜底映射表”（明确实体名格式、未缓存兜底中英文、悬停/截断规则及 Web/Desktop vs iOS 行内视觉呈现约束），供 M1/M2 对齐。

#### `R1-W5` [WARNING] Desktop delta-spec 未完整保留 MODIFIED 既有 Scenarios，且 Desktop 平台枚举名与 iOS 实测验证前置存在偏差
- **具体位置**：
  - `docs/changes/bugfix-911-in-app-im-links/specs/im/desktop-client.md:5-18`
  - `docs/changes/bugfix-911-in-app-im-links/design.md:56, 227, 258-262, 270`
  - 对照：`docs/specs/im/desktop-client.md:105-138`、`packages/product-contracts/src/desktop-local-wire.ts:96`、`docs/development/frontend-experience.md:14-15`
- **证据**：
  1. `specs/im/desktop-client.md` 以 `## MODIFIED Requirements` 修订 `Desktop 主窗口保持既有 IM 业务权限、原生通知直达与按服务及账号隔离`，却用一行注释 `> 说明：保留既有 Scenario（...）` 略去了原 Requirement 下的 6 个既有 Scenario 正文与 Requirement 主干句（而同 unit 的 `specs/im/web-chat-ux.md` 则完整保留了全部既有 Scenarios）。且 `docs/specs/im/desktop-client.md:114` 原文已包含“从 PA 汇报链接点击原会话地址仍可在主窗口直接打开对应只读会话”，需在 `MODIFIED` 中清晰保留与衔接。
  2. `design.md:56` 与 `:270` 指定单测使用 `platform: "macos"` / `"windows"`，但 `packages/product-contracts/src/desktop-local-wire.ts:96` 的权威枚举为 `z.enum(['darwin-arm64', 'win32-x64'])`（`desktop-client.test.tsx:40, 147` 均如此使用）。
  3. 按 `docs/development/frontend-experience.md:14-15`，涉及 iOS 导航与弹窗切换的改动默认需在真实客户端/模拟器验证；`design.md:227, 260` 仅写 XCTest 与笼统的“无真机自动化环境时诚实标注”，未在 Runbook 写出具体 `xcodebuild test` scheme/destination 命令，也未确认本机 iOS 模拟器可用性或显式声明实测缺口边界。
- **未修后果**：归并 delta-spec 时可能误覆盖既有 Desktop 契约；M1 单测枚举与 TS/Zod 类型冲突；G2 验收阶段因 iOS 运行命令与模拟器验证边界不清而产生反复。
- **修订要求**：在 `specs/im/desktop-client.md` 完整保留该 MODIFIED Requirement 的所有既有 Scenarios（或合理拆分为 `ADDED Requirement` 避免重复大段复制）；将 `design.md:56, 270` 的平台字面量更正为 `"darwin-arm64"` / `"win32-x64"`；在 Runbook 补齐精确的 `xcodebuild` 命令及 iOS 模拟器交互验证/缺口说明。

---

### Recommendations

- **`R1-R1`**：`TaskGraphLink` 从 `<Link>` 改为普通 `<a href={canonicalHref} onClick={...}>` 后，建议在 `design.md` 顺手注明：点击处理须先调用外部传入的 `props.onClick?.(event)` 并尊重 `event.defaultPrevented`，对 `resolved.hasMessageLocation` 保留向 `navigate(appPath, { state: { sourceReturnUrl: location.pathname + location.search } })` 传态，确保 `chat-source-navigation.test.tsx` 与 `web-browser-pairing.test.tsx` 零回归。
- **`R1-R2`**：前端 `remark-gfm` 对 `聊天：https://im.nanoim.win/chat/c_a3lezz` 能正确断链，但对紧跟尾部中文标点（如 `请看https://im.nanoim.win/chat/c_a3lezz。` 或 `（https://im.nanoim.win/chat/c_a3lezz）`）会把中文句号/右括号吞入链接 `href`；可考虑同步在前端做与 iOS 一致的尾部中文标点剥离，避免两端在句末裸链接上出现微小差异。
- **`R1-R3`**：建议参考仓库已有的 `src/IM/shared/avatar-test-cases.json` 与 `schedule-display-vectors.json`，在 `src/IM/shared/` 维护一份轻量 `in-app-im-link-test-cases.json` 跨端共享向量，同时供 M1（Vitest）与 M2（XCTest）消费，长期锁住路由白名单、跨服隔离与裸链接友好文案一致性。


### Author Resolutions

- **`R1-C1` (`accepted`)**：核实 `message-image.tsx:129` 确以无 base 形式调用 `new URL(url)` 且 `attachment-preview-modal.tsx:162-166, 286-288` 直接 `fetch(href)`。已修订 `design.md`（涉及范围、关键决策 4、风险 1 与 M1 退出标准）及 `specs/im/desktop-client.md`：`protectedResourceUrl` 与 `AttachmentPreviewModal` 统一将当前 `imOrigin` 归一化为当前 loopback 绝对 URL（`new URL(..., window.location.origin).href`），既保证 `new URL(url)` 恒合法又避免跨源 CORS。
- **`R1-C2` (`accepted`)**：核实生产联系人缓存键为 `["contacts", userId]`（另有 `["contacts", userId, "agents"]` 与 `["chat", "agents"]`）且 `MarkdownContent` 使用 `React.memo`。已修订 `design.md`（涉及范围、可复用能力、关键决策 5、风险 2 与 M1 退出标准）：`use-in-app-link-lookup.ts` 对准真实生产键，并通过 `useSyncExternalStore` 只读订阅 `queryClient.getQueryCache()`，由 `TaskGraphLink` 内部直接订阅以在缓存异步就绪后自动刷新且零额外请求。
- **`R1-C3` (`accepted`)**：核实 `TaskEmbeddedCardsView`、`TasksView`、`TaskGraphView`、`ChatWorkNavigation`、`InteractiveNodeView` 确持有局部 `.sheet`，且 `TaskGraphView.swift:858-862` 未覆盖 `node.links`。已修订 `design.md`（涉及范围、关键决策 6、接口与数据流 §3、风险 3 与 M2 退出标准）及 `specs/im/ios-client.md`：新增跨子视图 `Notification.Name.nanoDismissPresentedSheets` 协同收起局部弹窗、单状态 `activeLinkSheet` 下一帧平滑切换、`agentLinkTask` 最新胜出可取消加载与可见错误反馈，并纳入 `TaskGraphView` `node.links`。
- **`R1-W1` (`accepted`)**：核实 `providers.tsx` 在 `RouterProvider` 外层且 `DesktopRouteAttentionLayout` 已位于 Router 内持有 `useNavigate()`。已修订 `design.md`（涉及范围、可复用能力、关键决策 2 与 M1 范围）及 `specs/im/desktop-client.md`：将 Desktop 全局点击导航边界移入 `DesktopRouteAttentionLayout`，并把未命中主应用路由的相对同源非应用链接（如 `/about`、`/blog`）按 `imOrigin` 拼接后交 `openDesktopExternal`。
- **`R1-W2` (`accepted`)**：核实四项缺口均成立。已修订 `design.md`（涉及范围、关键决策 5、M1/M2 退出标准）与 `specs/im/{web-chat-ux,desktop-client,ios-client}.md`：同步扩展人类消息 `renderInlineContent` 支持裸 URL 与友好内链；允许交互卡片与 iOS `InteractiveRuntime` 解析安全相对路径（`/...`，非 `//...`）；替换 `interactive-card.tsx:253` `submissionConflict` 为 `TaskGraphLink`；锁定 `InteractiveLinkContext` 无 Provider（iOS `WKWebView` 沙箱）时默认渲染原生 `<a target="_blank" rel="noopener noreferrer">`；将 `AttachmentPreviewModal` Markdown 预览链接接入 `TaskGraphLink` 并在站内导航前关闭弹窗。
- **`R1-W3` (`accepted`)**：核实 `/settings/nodes/:nodeId/agents/new` 在 Web 与 iOS 均真实存在，且 iOS 助手子视图有 owner/`work_mode` 权限边界及裸受保护附件漏网风险。已修订 `design.md`（路由白名单 §1/§3、关键决策 6、M1/M2 退出标准）及 `specs/im/ios-client.md`：双端补齐 `/settings/nodes/:nodeId/agents/new`；明确 iOS `?view=work|events|channels` 按 `AgentsView` 同口径校验并在不满足时回退 `AgentProfileView`、`AgentCreateView` 不叠加重复关闭栏；明确 iOS `MarkdownContent.pieces` 对裸受保护附件/图片先切分为端内认证组件。
- **`R1-W4` (`accepted`)**：已在 `design.md` 接口与数据流 §2 补充完整的《裸站内链接展示与中英文兜底映射表》，锁定全部 18 类路由及参数变体的实体名格式、中英文兜底文案、图标语义、Web/Desktop 轻量行内样式与截断/悬停规则及 iOS 行内排版约束，供 M1/M2 并行对齐。
- **`R1-W5` (`accepted`)**：已将 `specs/im/desktop-client.md` 改为独立的 `ADDED Requirement`（避免省略或重复复制既有 6 个 Scenario）；已将 `design.md` 中 Desktop 平台字面量统一更正为契约枚举 `"darwin-arm64"` / `"win32-x64"`；已在 Runbook 补齐精确 `xcodebuild test` 命令、`xcrun simctl` 前置核查及 iOS Simulator 交互验证与缺口声明规则。
- **`R1-R1` (`accepted`)**：已在 `design.md` 关键决策 3 显式注明 `TaskGraphLink` 先调外部 `props.onClick?.(event)`、尊重 `defaultPrevented` 并保留 `sourceReturnUrl` 传态。
- **`R1-R2` (`accepted`)**：已在 `design.md` 涉及范围与 M1 退出标准纳入前端裸链接尾部中文标点剥离，与 iOS 行为保持一致。
- **`R1-R3` (`rejected`)**：暂不新增 `src/IM/shared/in-app-im-link-test-cases.json`，理由是 M1（`src/IM/frontend/`）与 M2（`src/IM/ios/`）处于同并行组 `G1`，引入共享文件会破坏两者的严格文件零重叠并行边界；改为以 `design.md` §2 权威映射表作为单一真源，由 M1 与 M2 分别编写全量单测并在 G1 审查时交叉核对一致。


---

## Round 2

### Metadata

- **reviewer**: Gate 2 independent design reviewer (`antigravity`, subagent `5184f5ea-4e00-4a69-ac5e-e95c374788de`)
- **target**:
  - `docs/changes/bugfix-911-in-app-im-links/design.md`
  - `docs/changes/bugfix-911-in-app-im-links/specs/im/web-chat-ux.md`
  - `docs/changes/bugfix-911-in-app-im-links/specs/im/desktop-client.md`
  - `docs/changes/bugfix-911-in-app-im-links/specs/im/ios-client.md`
  - `docs/changes/bugfix-911-in-app-im-links/design-review.md`（Round 1 `Author Resolutions`）
- **review_mode**: `delta`
- **mode_reason**: 本轮修订聚焦关闭 Round 1 的全部 3 CRITICAL / 5 WARNING，触及接口细节、Router/弹窗接线、裸链接文案映射表、M1/M2 范围与三份 delta-spec，属于有界设计变化；`incident.md` 核心需求范围、`apps/desktop/src/tray.rs` 安全沙箱边界与 OpenUI Zod schema 防漂移边界未发生变化，故采用 `delta` 模式展开全部变化与波及范围，未受影响项沿用 Round 1 核实证据。
- **started_at**: `2026-12-09T18:48:23+09:00`
- **completed_at**: `2026-12-09T18:50:13+09:00`
- **duration**: `1m 50s`

### Verdict

**Issues Found** — `0 CRITICAL` / `1 WARNING` / `2 Recommendations`

Round 1 提出的全部 3 个 CRITICAL 与 5 个 WARNING 均已给出实质且可落地的修订并闭环；但在独立核查本轮新增的“交互卡片支持相对 `/...` 路径”设计时，发现 1 个涉及 `open-intelligent-ui` 媒体安全边界与 iOS `WKWebView` 相对 `<a>` 链接静默失效的 **WARNING（`R2-W1`）**，收口后即可进入实施。

---

### Coverage 与证据

- **未受影响项（`retained_from: Round 1`）**：`incident.md` 需求与澄清边界、`apps/desktop/src/tray.rs:383-413` 宿主沙箱行为、服务端生产 URL 形态、`scripts/generate-interactive-ui.ts` 生成产物防漂移机制、iOS `MarkdownContent.copy` 原始 AST 复制保真与 `vite.ios.config.ts` 输出非跟踪属性，本轮均无实质变更，沿用 Round 1 核实证据。
- **本轮变化与波及面独立核实**：
  - **受保护媒体与同源附件归一化（`design.md:17, 121-123`）**：核实 `new URL(url.pathname, window.location.origin).href` 可同时满足 `message-image.tsx:129` 的 `new URL(url)` 无 base 解析、`attachment-link.tsx:30` 的 `authFetch` 与 `attachment-preview-modal.tsx:162-166, 286-288` 的本地代理请求，无新副作用。
  - **前端只读缓存订阅与既有测试兼容（`design.md:13, 127`）**：核实 `["chat", "conversations"]`、`["contacts", userId]`、`["contacts", userId, "agents"]`、`["chat", "agents"]` 均匹配真实生产键；同步核实 `src/IM/frontend/src/features/chat/chat-source-navigation.test.tsx:250-251` 直接在无 `QueryClientProvider` 环境下渲染 `<TaskGraphLink>`（记入 `R2-R1` 提醒可选读取 `QueryClientContext`）。
  - **Desktop 全局点击边界（`design.md:18, 113-115`）**：核实 `DesktopRouteAttentionLayout`（`use-desktop-unsaved-form.tsx:86-89`）已包裹 `router.tsx:58-145` 全部路由，且 React Router `<Link>` 会在冒泡前 `preventDefault()`，不会与相对非应用路径外链化冲突。
  - **交互卡片相对路径与 `open-intelligent-ui` 边界（`design.md:19, 25, 233`）**：独立核实 `src/IM/frontend/src/features/chat/interactive/open-intelligent-ui/components/media.tsx:39, 87` 复用 `style.ts:19` 的 `webUrl()` 作为 `<img src>` 校验；同时核实 `src/IM/ios/NanoIM/Features/Chat/InteractiveWebView.swift:64, 115-125` 从 `file://` 加载卡片且只转发 `http`/`https` 方案，触发 `R2-W1`。
  - **iOS 跨弹窗协同、权限回退与 `AgentCreateView` 工具栏（`design.md:22-26, 130-134, 213-233`）**：独立核实 `src/IM/ios/NanoIM/Features/Agents/AgentsView.swift:854-855` 确认 `AgentCreateView` 确已自带 `.cancellationAction`（取消/关闭）与 `.confirmationAction`（创建）工具栏，外层 `.sheet` 不应叠加重复关闭栏；`Notification.Name.nanoDismissPresentedSheets` 覆盖全部 5 处局部 `.sheet` 持有者。
  - **三份 delta-spec 与 Runbook（`specs/im/*.md`, `design.md:301-318`）**：核实 `specs/im/desktop-client.md` 已改为独立 `ADDED Requirement` 不再覆盖原有 6 个 Scenario；平台枚举已更正为 `"darwin-arm64"` / `"win32-x64"`；通过 `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcodebuild -list -project src/IM/ios/NanoIM.xcodeproj` 与 `xcrun simctl list devices available` 独立证实 scheme `NanoIM`、target `NanoIMTests` 及 `iPhone 17 Pro`（iOS 26.4）模拟器均真实可用（`R2-R2` 建议注明 `DEVELOPER_DIR` 提示）。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮独立核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted`：归一化为当前 loopback 绝对 URL，同步处理 `AttachmentPreviewModal` | `design.md:17, 121-123, 285-286` 与 `specs/im/desktop-client.md:26` 已明确 `new URL(url.pathname, window.location.origin).href` 及同源 `fetch` 归一化，匹配 `message-image.tsx:129` 与 `attachment-preview-modal.tsx:162-166, 286-288` | `closed` |
| `R1-C2` | `accepted`：对准真实生产键并用 `useSyncExternalStore` 在 `TaskGraphLink` 订阅缓存 | `design.md:13, 44, 127, 288` 已修正为 `["chat", "conversations"]`、`["contacts", userId]`（回查 `["contacts", userId, "agents"]` / `["chat", "agents"]`），并在 `TaskGraphLink` 内部订阅规避 `MarkdownContent` `React.memo` 冻结 | `closed` |
| `R1-C3` | `accepted`：新增 `nanoDismissPresentedSheets` 收起子视图局部 `.sheet`，补齐 `agentLinkTask` 反馈与 `node.links` | `design.md:22-24, 130-134, 230-232, 289-290`、`specs/im/ios-client.md:9, 18-21` 与 M2 范围已覆盖 5 处局部弹窗、`agentLinkTask` 加载/错态及 `TaskGraphView` `node.links` | `closed` |
| `R1-W1` | `accepted`：移入 `DesktopRouteAttentionLayout` 并兜底相对非应用路径外链 | `design.md:18, 41, 113-115`、`specs/im/desktop-client.md:24-27` 与 M1 范围已将 Desktop 点击边界移入 Router 内，并覆盖相对非应用路径按 `imOrigin` 外链化 | `closed` |
| `R1-W2` | `accepted`：补齐人类消息、交互卡片相对路径、`submissionConflict`、无 Provider 默认回退与附件预览链接 | `design.md:16-19, 126, 233, 293-294` 与三份 delta-spec 已补齐原四项遗漏（本轮针对新增相对路径设计查出新的派生问题，见 `R2-W1`） | `closed` |
| `R1-W3` | `accepted`：补齐 `/settings/nodes/:nodeId/agents/new`、iOS 子视图权限回退与裸受保护附件切分 | `design.md:12, 22-23, 26, 133-134, 149, 222-223, 231` 与 `specs/im/ios-client.md:12-21` 已全部收口，并核实 `AgentsView.swift:854-855` 自带关闭栏 | `closed` |
| `R1-W4` | `accepted`：补充 18 类路由中英文映射表与跨端视觉形态规范 | `design.md:181-212` 已给出完整 18 类路由及参数变体映射表、Web/Desktop 行内样式/截断/悬停及 iOS 行内约束，M1/M2 有明确单一真源 | `closed` |
| `R1-W5` | `accepted`：`desktop-client.md` 改为 `ADDED Requirement`、更正平台枚举并补齐 `xcodebuild` Runbook | `specs/im/desktop-client.md:5-27` 改为独立 `ADDED Requirement`；`design.md:58-59, 325` 更正为 `"darwin-arm64"` / `"win32-x64"`；Runbook（`design.md:312-317`）已给出可执行的 `xcrun simctl` 与 `xcodebuild test` 命令（已实测 scheme/target 存在） | `closed` |
| `R1-R1` | `accepted` | `design.md:15, 118` 已采纳外部 `props.onClick` 先行与 `sourceReturnUrl` 传态 | `closed` |
| `R1-R2` | `accepted` | `design.md:12, 16, 325` 已纳入前端裸 URL 尾部中文标点剥离 | `closed` |
| `R1-R3` | `rejected`（保持 M1/M2 并行组 `G1` 零文件重叠） | 拒绝理由合理，`design.md` §2 映射表已足以约束双端单测与 G1 交叉校对 | `closed` |

---

### Issues

#### `R2-W1` [WARNING] `open-intelligent-ui` 允许相对路径未与 `media.tsx` 的 `webUrl()` 安全边界隔离，且 iOS `WKWebView` 卡片内相对 `<a>` 链接会被 `InteractiveWebView.swift` 静默丢弃
- **具体位置**：
  - `docs/changes/bugfix-911-in-app-im-links/design.md:19, 25, 233, 325-326`
  - `docs/changes/bugfix-911-in-app-im-links/specs/im/ios-client.md:9`
  - 对照代码：`src/IM/frontend/src/features/chat/interactive/open-intelligent-ui/components/style.ts:18-23`、`src/IM/frontend/src/features/chat/interactive/open-intelligent-ui/components/media.tsx:39, 87`、`src/IM/ios/NanoIM/Features/Chat/InteractiveWebView.swift:64, 111-127`
- **证据**：
  1. `style.ts:18-23` 的 `webUrl()` 明确注明 `/** An absolute http(s) URL, or null. Relative URLs would resolve against this app. */`，且被 `media.tsx:39, 87` 直接用于 `<img src={current}>`（`Photo` / `Image` / `SearchImage`）防模型生成卡片以相对路径 `/im/v1/...` 发起同源图片请求。`design.md:19` 笼统写 `open-intelligent-ui/components/{style,markdown,text}.tsx：允许安全相对 IM 路径（/...，排除 //...）`，未声明保持 `webUrl()` 仅接受绝对 `http(s)` 而单设专供链接使用的校验函数（如 `linkUrl()`），直接改 `webUrl()` 会弱化 `media.tsx` 的安全不变量。
  2. `design.md:19` 锁定 `InteractiveLinkContext` 在无 Provider 时（即 iOS `WKWebView` 沙箱 `src/IM/frontend/src/ios-interactive/main.tsx`）保持原生 `<a href={href} target="_blank" rel="noopener noreferrer">`。而 `InteractiveWebView.swift:64` 通过 `loadFileURL(index, ...)` 以 `file:///.../IntelligentUI/index.html` 加载页面：一旦卡片中的 Markdown 链接或 `Link` 组件产出相对 `href="/chat/c_1"`，WebKit 会将其解析为 `file:///chat/c_1`，而 `InteractiveWebView.swift:115-116, 124-125` 严格仅转发 `["http", "https"].contains(url.scheme?.lowercased() ?? "")`，导致该链接点击后被静默吞掉；`design.md:25, 233` 仅改了 `InteractiveRuntime.swift`（`open_url` 动作），未覆盖 `InteractiveWebView.swift` 中的 `<a href="/...">` 导航拦截，与 `specs/im/ios-client.md:9` 承诺矛盾。
- **未修后果**：若直接放宽 `webUrl()` 会引入交互卡片图片同源相对路径安全退化；若不补齐 `InteractiveWebView.swift` 对相对 `<a>` 链接的解析，iOS `nano-iui-1` 交互卡片内点击 `[打开会话](/chat/c_1)` 或 `Link("任务", "/tasks/tg_1")` 将完全无响应。
- **修订要求**：
  1. 在 `design.md:19` 明确保持 `style.ts` 的 `webUrl()` 严格只允许绝对 `http(s)`（`media.tsx` 行为零变化），新增独立的链接专用函数（如 `linkUrl()`）仅供 `markdown.tsx` 与 `text.tsx` 的 `Link` 组件放行安全相对路径（`/...`，排除 `//...`）；
  2. 明确 iOS `nano-iui-1` 卡片中相对 `<a>` 链接的端内打开机制（推荐在 M2 纳入 `src/IM/ios/NanoIM/Features/Chat/InteractiveWebView.swift`：当主 frame 链接激活或 `createWebViewWith` 收到 `url.isFileURL` 且 `url != indexURL` 且路径不在 bundle 资源目录内时，仅在其 `path` 匹配 `InAppIMRoute` 已知应用路由时，将其 `path + query + fragment` 拼接至 `runtime.client.baseURL` 后交由 `runtime.openURL?(resolvedURL)` —— 既不向 `WKWebView` 暴露 `baseURL`，又在只读历史卡片中同样生效）。

---

### Recommendations

- **`R2-R1`**：`src/IM/frontend/src/features/chat/chat-source-navigation.test.tsx:250-251` 直接在不带 `QueryClientProvider` 的环境中渲染 `<TaskGraphLink>`。建议在 `use-in-app-link-lookup.ts` 中通过 `useContext(QueryClientContext)` 可选读取 `QueryClient`（无 Provider 时静默退化为空查找而非调用会抛异常的 `useQueryClient()`），并确保 `useSyncExternalStore` 的 `getSnapshot` 返回引用稳定的快照/版本号以防 React 19 无限重渲染。
- **`R2-R2`**：本机默认 `xcode-select` 指向 `/Library/Developer/CommandLineTools`，而完整 Xcode 位于 `/Applications/Xcode.app`（已验证设置 `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer` 后 `xcodebuild -list` 与 `xcrun simctl list devices available` 均可正常列出 `NanoIM` / `NanoIMTests` 与 `iPhone 17 Pro`）。建议在 Runbook 的 iOS 命令旁注明按需设置 `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`。


### Author Resolutions

- **`R2-W1` (`accepted`)**：核实 `open-intelligent-ui/components/media.tsx:39, 87` 复用 `style.ts:19` 的 `webUrl()` 防相对同源图片请求，且 iOS `InteractiveWebView.swift:64, 115-125` 从 `file://` 加载卡片仅转发 `http`/`https`。已修订 `design.md`（涉及范围、接口与数据流 §3 与 M2 范围/退出标准）：明确保持 `webUrl()` 严格只允许绝对 `http(s)`、另设 `linkUrl()` 仅供 `markdown.tsx` / `text.tsx` 放行安全相对 `/...` 路径；同时将 `InteractiveWebView.swift` 纳入 M2，在主 frame 链接激活与 `createWebViewWith` 对非 bundle 目录且命中 `InAppIMRoute` 的相对 `file://` 路径按 `runtime.client.baseURL` 还原后转发 `runtime.openURL`。
- **`R2-R1` (`accepted`)**：已在 `design.md` 涉及范围明确 `use-in-app-link-lookup.ts` 经 `useContext(QueryClientContext)` 可选读取 `QueryClient`（无 Provider 时静默退化为空查找）并保证 `useSyncExternalStore` 快照引用稳定。
- **`R2-R2` (`accepted`)**：已在 `design.md` Runbook 的 iOS 命令旁注明按需前置 `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`。


---

## Round 3

### Metadata

- **reviewer**: Gate 2 independent design reviewer (`antigravity`, subagent `5184f5ea-4e00-4a69-ac5e-e95c374788de`)
- **target**:
  - `docs/changes/bugfix-911-in-app-im-links/design.md`
  - `docs/changes/bugfix-911-in-app-im-links/design-review.md`（Round 2 `Author Resolutions`）
- **review_mode**: `closure`
- **mode_reason**: 本轮仅针对 Round 2 遗留的 1 个 WARNING（`R2-W1`）与 2 条可选建议（`R2-R1`、`R2-R2`）在 `design.md` 做局部闭环修订，未变动 `incident.md`、三份 delta-spec 及其他已核实架构边界，按流程采用 `closure` 模式核实闭环，其余已审查项沿用 Round 1–2 证据（`retained_from: Round 1, Round 2`）。
- **started_at**: `2026-12-09T18:52:06+09:00`
- **completed_at**: `2026-12-09T18:52:18+09:00`
- **duration**: `12s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING` / `0 Recommendations`

Round 1 与 Round 2 提出的全部 3 个 CRITICAL 与 6 个 WARNING 均已闭环；架构职责清晰、跨包与安全边界闭合、三份 delta-spec 与两并行 Milestone（M1 `src/IM/frontend/**` 与 M2 `src/IM/ios/**` 零文件重叠）完备可执行，批准通过 Gate 2 进入实施阶段。

---

### Coverage 与证据

- **闭环核实**：对照修订后的 `design.md` 逐行核实 `R2-W1`、`R2-R1`、`R2-R2` 落地情况，确认 `InteractiveWebView.swift` 纳入 M2 未与 M1 产生文件重叠，`webUrl()` 与 `linkUrl()` 分离保住了 `media.tsx` 的图片安全边界，其余未受影响项沿用 `retained_from: Round 1, Round 2`。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮独立核实证据 | 状态 |
|---|---|---|---|
| `R2-W1` | `accepted`：保持 `style.ts` `webUrl()` 严格绝对 `http(s)`、新增 `linkUrl()` 专供链接放行相对 `/...`；将 `InteractiveWebView.swift` 纳入 M2 处理非 bundle 相对 `file://` 应用路由链接 | `design.md:19` 已明确 `webUrl()` 不改（保障 `media.tsx` 零退化）并单设 `linkUrl()`；`design.md:25, 233, 326` 已将 `InteractiveWebView.swift` 纳入 M2 范围与退出标准，明确仅在非 bundle 目录且命中 `InAppIMRoute` 时按 `runtime.client.baseURL` 还原后转发 `runtime.openURL`，兼顾 `WKWebView` 沙箱隔离与只读历史卡片可用性 | `closed` |
| `R2-R1` | `accepted`：经 `useContext(QueryClientContext)` 可选读取并保持 `useSyncExternalStore` 快照稳定 | `design.md:13` 已明确无 `QueryClientProvider` 静默退化为空查找及稳定快照/版本号，兼容 `chat-source-navigation.test.tsx:250-251` | `closed` |
| `R2-R2` | `accepted`：Runbook 注明按需前置 `DEVELOPER_DIR` | `design.md:312-314` 已在 `xcrun simctl` 与 `xcodebuild test` 命令补充 `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer` | `closed` |

---

### Issues

无（`0 CRITICAL` / `0 WARNING`）。

---

### Recommendations

无。
