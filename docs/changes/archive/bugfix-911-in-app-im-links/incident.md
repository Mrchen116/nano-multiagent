# bugfix-911: 客户端内点击当前 IM 站内链接在应用内打开

## Relations

- Related: `feat-484-chat-message-interactions`, `bugfix-830-work-execution-links`

## 原始报告

用户原话（附 macOS Crewden Desktop 聊天窗口截图 `media_1796807796398_3ee158c2.jpg`，箭头指向 `Personal Agent · feishu` 回复中的 `聊天：https://im.nanoim.win/chat/c_a3lezz` 与 `设置：https://im.nanoim.win/settings/agents/family-health-assistant`，同屏上方消息亦包含具名链接 `(原话 ↗)`）：

> 我们在desktop上，这些链接是不是要做一些处理，否则点开是浏览器打开，很奇怪

后续补充原话：

> 好，开unit

> windows也要修，手机上也要修

> 显示上是不是就可以不显示https://im.nanoim.win/chat/c_a3lezz这种链接形式，而是显示友好点？

（Agent 解读：用户在 Crewden Desktop macOS 端点击 PA 回复中的当前 IM 站内会话与设置链接时被甩到系统浏览器，期望在 macOS Desktop、Windows Desktop 及手机端上点击当前已连接 IM 的站内链接时都在客户端内部自然打开；同时希望站内裸链接在客户端界面上以更友好的方式展示，而不是直接露出原始 URL。）

## 澄清记录

- Q1：本次「手机上也要修」的范围，是否聚焦在「Crewden 各客户端 App 内部」点击当前已连接 IM 的站内链接（聊天正文含裸链接/Markdown 链接、任务/Work 详情、交互卡片）直接在应用内打开，不包含从外部 App（如微信/飞书/浏览器）点 `https://im.nanoim.win/...` 时系统级唤起 App（Universal Links）？
  - 推荐：本次只做 App 内部站内链接的端内导航与一致性修复（覆盖 macOS Desktop、Windows Desktop、iOS 原生端及共享前端的 Web/移动 Web），不做跨 App 的 Universal Links。
  - A（用户原话）：
    > 对

- Q2：站内裸链接的友好展示，是否在客户端渲染层（Desktop / Web / iOS）仅针对“当前已连接 IM 的裸 URL”（可见文字本身就是网址时）美化为友好标签（优先使用本地已有会话/助手名称，未缓存时平滑兜底为中英文可读标签，不额外发起瀑布请求），同时保留具名 Markdown 链接原文字、代码块内原样、外部渠道原样，以及悬停/右键复制链接/整条消息复制的真实完整 URL？
  - 推荐：放在客户端渲染层做美化并直接合进 `bugfix-911`，不强改 PA 输出为 Markdown 语法以免破坏微信等外部纯文本渠道的可读性。
  - A（用户原话）：
    > 要

## 现象与复现

### 1. Crewden Desktop（macOS / Windows）

1. 在 Crewden Desktop 登录任意 IM 服务（例如 `https://im.nanoim.win`）。
2. 在聊天消息、任务详情、Agent Work 面板或交互卡片中看到指向**当前已连接 IM 服务**的绝对链接，例如：
   - 会话链接：`https://im.nanoim.win/chat/c_a3lezz`
   - 来源消息定位链接：`[原话](https://im.nanoim.win/chat/<id>?message_id=<mid>)`
   - 助手与设置链接：`https://im.nanoim.win/settings/agents/family-health-assistant`、`/settings/nodes`、`/settings/models` 等
   - 任务链接：`https://im.nanoim.win/tasks/<graph_id>`
   - 受保护附件/图片绝对链接：`https://im.nanoim.win/im/v1/conversations/<cid>/attachments/<aid>`
3. **期望**：在 Desktop 主窗口内直接导航到对应会话/设置/任务界面（或端内预览附件），不显示外链 `↗` 图标，不切出系统浏览器；右键复制链接地址时仍得到真实可分享的当前 IM 公网链接。
4. **实际**：
   - 具名站内链接（如截图上方 `(原话 ↗)`）被错误渲染为外链并附带 `↗` 图标；
   - 点击后均被拦截并拉起系统默认浏览器打开，用户不得不切出桌面客户端，且在系统浏览器中可能未登录导致被重定向到登录页；
   - 同一份逻辑同时运行在 macOS 与 Windows Desktop（两者共享 Tauri WebView 宿主与 `src/IM/frontend`），双端均复现。

### 2. Web / 移动 Web

1. 在浏览器或手机 Web 端打开 IM，消息中包含指向普通会话页的站内链接（如 `/chat/c_a3lezz` 或 `https://im.nanoim.win/chat/c_a3lezz`，不带 `message_id`）。
2. **期望**：在单页应用内平滑跳转，保留当前应用状态与草稿语义。
3. **实际**：不带 `message_id` 的 `/chat/:id` 未被路由组件接管，触发整页刷新；交互卡片中的站内链接也无条件走新标签页打开。

### 3. iOS 原生客户端（iPhone）

1. 在 Crewden iOS App 内打开聊天、任务详情、助手详情、Work 详情或交互卡片，点击指向当前已连接 IM 服务的站内链接：
   - **缺漏的站内路由**：点击 `/chat`、`/tasks`、`/settings`、`/settings/agents`、`/settings/agents/new`、`/settings/nodes`、`/settings/models`、`/settings/company`、`/settings/policies`、`/settings/account`、`/me` 等站内链接时，App 无法在端内打开，直接跳往 Safari（其中 `/settings/agents/new` 甚至被当成 `agent_id = "new"` 请求接口报错）；
   - **弹窗内站内链接失活**：在以 sheet 弹出的任务详情、助手详情或 Work 详情中点击任何站内链接（即使是指向 `/chat/:id` 或 `/settings/agents/:id`），会直接跳往 Safari，无法在 App 内跳转；
   - **紧贴中文标点的裸 URL**：PA 回复中常见如 `聊天：https://im.nanoim.win/chat/c_a3lezz`（全角冒号后无空格的裸链接），在 iOS 原生 Markdown 渲染下的可点击识别存在缺口待一并核实修齐。

## 影响范围

- **受影响用户与平台**：所有使用 Crewden Desktop（macOS / Windows）、Crewden iOS 原生客户端及 Web / 移动 Web 的用户，在 PA 汇报、助手创建回执（如 `nano-agent-creation` 输出的 `urls.chat` 与 `urls.settings`）、来源消息引用（`原话`）、任务/Work 互链和交互卡片跳转场景下高频触发。
- **严重程度**：高频体验缺陷，且直接破坏已声明的 Desktop 契约（[desktop-client.md](../../../specs/im/desktop-client.md#L114) 明确要求“从 PA 汇报链接点击原会话地址仍可在主窗口直接打开对应只读会话”）。
- **数据损坏风险**：无数据损坏，但跳出至外部浏览器可能导致用户误以为未登录、丢失当前阅读/回复上下文，且受保护附件绝对 URL 跳外链会因无登录态而无法访问。

## 根因分析（RCA）

### 症状与直接原因

1. **Desktop loopback origin 与真实 IM origin 割裂（macOS & Windows 共因）**
   - Crewden Desktop 的前端运行在本地回环宿主 `http://127.0.0.1:<port>`，当前连接的真实 IM 服务域名通过启动上下文注入为 `imOrigin`（`src/IM/frontend/src/desktop/desktop-context.ts` 的 `getDesktopImOrigin()`）。
   - 然而前端多处站内/外链判定硬编码只对比 `window.location.origin`，未把当前已连接的 `imOrigin` 视为站内同源：
     - `src/IM/frontend/src/features/chat/components/message-content-policy.ts`（`classifyChatLink`）与 `src/IM/frontend/src/features/chat/components/message-pane.tsx`：将所有 `https://<imOrigin>/...` 判成 `"external"`，导致渲染 `target="_blank"` 及具名外链 `↗` 图标。
     - `src/IM/frontend/src/features/tasks/task-graph-link.tsx`（`TaskGraphLink`）：仅匹配 `window.location.origin`，且白名单仅覆盖 `/tasks`、`/settings` 与带 `message_id` 的 `/chat/:id`，漏掉普通 `/chat/:id` 等主应用路由。
     - `src/IM/frontend/src/app/providers.tsx`（Desktop 全局 `onDocClick` 拦截器）：只要 `parsed.origin !== window.location.origin` 即 `preventDefault()` 并调用 `openDesktopExternal()` 拉起系统浏览器。
     - `src/IM/frontend/src/features/chat/components/message-image.tsx`（`protectedResourceUrl`）：同样仅比对 `window.location.origin`，导致写成绝对 `imOrigin` 的受保护图片/附件链接绕过端内认证加载。
     - 交互卡片相关外链入口（`src/IM/frontend/src/features/chat/interactive/interactive-card.tsx` 的 `open_url` 及 `open-intelligent-ui` 的 `markdown.tsx` / `text.tsx`）：未区分当前 IM 站内路由与外部网页，全部按外部链接处理。
     - Tauri 宿主兜底（`apps/desktop/src/tray.rs` 的 `on_navigation` / `on_new_window`）：只放行 loopback host，其余 `http(s)` 一律交 `open_external_url` 甩给系统浏览器。

2. **iOS 原生端链接路由覆盖不全与 SwiftUI 环境作用域遗漏**
   - `src/IM/ios/NanoIM/App/NanoIMApp.swift` 中 `RootTabs` 的 `.environment(\.openURL, ...)` 仅硬编码处理了 `/chat/:id`、`/tasks/:id` 和 `/settings/agents/:id`（且未排除 `/settings/agents/new`，也未区分 `?view=events` / `?view=channels` 等子视图），其余应用内路径（`/chat`、`/tasks`、`/settings`、`/settings/agents`、`/settings/nodes`、`/settings/models`、`/settings/company`、`/settings/policies`、`/settings/account`、`/me` 等）一律落回 `.systemAction` 打开 Safari。
   - `.sheet(item: $taskLink)`、`.sheet(item: $agentLink)`、`.sheet(item: $agentWorkLink)` 链式挂接在 `.environment(\.openURL, ...)` 之后（作用域之外），导致弹窗内点击站内链接无法命中自定义 `openURL` 拦截器而跳出 Safari；同时连续切换 sheet 的生命周期需要显式收口。
   - `src/IM/ios/NanoIM/UI/MarkdownView.swift` 直接基于 `Document(parsing: text)` 构建 `AttributedString`；当消息正文包含紧跟中文标点（如 `聊天：https://...`）或裸写的 URL 时，裸 URL 链接识别与 Desktop/Web 行为存在潜在不一致，需在设计与实现阶段用实测验证并补齐。

### 为什么这类缺陷会进入代码

- 服务端（如 `apps/im-server/src/work.ts`、`apps/im-server/src/personal-agent-creation.ts`、`apps/im-server/src/credential-requests.ts`）与 PA 技能约定使用带 `publicUrl` 的完整绝对地址（便于跨渠道与分享复用），而前端链接策略（`feat-484`）最初仅以 Web 单一 origin 为前提设计；
- 后续引入 Desktop loopback 代理架构与 iOS 多处设置/详情页时，缺少一份跨端共享的“当前已连接 IM 站内链接路由归属与回归矩阵”，导致各端分别做局部特判并产生漂移。

### 与既有 Current Specs 的关系

- [docs/specs/im/desktop-client.md](../../../specs/im/desktop-client.md#L109-L114) 已要求外部网站通过系统浏览器打开且不携带凭据、PA 汇报链接在主窗口直接打开只读会话；当前实现未满足后者。
- [docs/specs/im/web-chat-ux.md](../../../specs/im/web-chat-ux.md#L413-L442) 已要求 IM 内链在当前产品内导航，同时不把未知同源文档/API/下载地址强行交给 SPA Router；本次修复保持该边界，并补齐 Desktop（macOS/Windows）与 iOS 原生端的一致契约。

## 修复方向

1. **统一“当前已连接 IM 站内链接”识别边界（所有客户端一致）**
   - 仅将指向**当前已连接 IM 服务**（Web 为当前页 origin；Desktop 为本地宿主及当前 `imOrigin`；iOS 为当前登录服务的 `baseURL`）的受支持应用路由判为站内链接。
   - **严格保持服务隔离与安全边界**：指向其他 IM 服务域名或外部网站的链接一律视为外链，通过系统浏览器打开且不携带 IM 凭据；指向当前 IM 服务但非应用主界面路径（如 `/about`、`/blog`、安装包下载或未知文档路径）不强行交由应用内视图承接，保持由系统浏览器打开（Web 沿用原生同源文档导航）。
   - 指向当前 IM 服务的受保护图片/附件绝对链接，按端内已认证资源加载/预览处理，不跳系统浏览器。
2. **Desktop（macOS & Windows）与 Web / 移动 Web 统一端内导航**
   - 覆盖聊天正文、任务详情、Agent Work 面板与交互卡片中的站内链接；
   - 站内链接不再显示外链 `↗` 图标，左键点击在主窗口/当前标签通过应用内路由直接打开（保留草稿、来源返回上下文与会话切换状态）；
   - Desktop 端在右键复制链接地址或悬停查看目标时，保留真实可分享的当前 IM 域名地址，不暴露本地 `127.0.0.1` 端口。
3. **iOS 原生端补齐路由覆盖、弹窗传播与裸链接识别**
   - 统一 `openURL` 与外部路由解析表，覆盖 iOS 已具备原生界面的全部站内路由（会话、话题、消息定位、任务列表/详情、助手列表/创建/详情/Work/事件源/通道、节点、模型服务、公司成员、策略、账号/我等）；
   - 确保任务/助手/Work 等弹窗与交互卡片内的站内链接同样走端内导航，弹窗间跳转平滑切换不冲突；
   - 补齐聊天正文等 Markdown 文本中裸 URL（含紧跟中文标点场景）的识别与可点击打开体验。
4. **当前 IM 裸站内链接的客户端渲染层友好展示（全端一致）**
   - 在 Desktop（macOS & Windows）、Web / 移动 Web 与 iOS 原生客户端的渲染层，对**裸写**的当前已连接 IM 应用内链接（如 `https://im.nanoim.win/chat/c_a3lezz`、`https://im.nanoim.win/settings/agents/family-health-assistant`）展示为友好、轻量的站内链接标签（优先显示本地已加载的会话标题或助手名称，未命中本地数据时零额外网络瀑布平滑兜底为可读的中英文页面名称，如「打开会话」「助手设置」「节点管理」「查看任务」等）。
   - 不覆盖作者显式书写的具名 Markdown 链接文字，不影响行内代码/代码块中的原文，不改动底层消息文本（保持微信/飞书等外部纯文本渠道可读性）；悬停、右键复制链接地址与整条消息复制保留真实完整 URL。
   - 外站链接、跨服务器链接、非应用公开页保持原样，不做站内美化。
5. **范围外（明确不做）**
   - 不包含从外部第三方 App（如微信、飞书、系统浏览器）点击 `https://im.nanoim.win/...` 时系统级唤起 Crewden 客户端的 Universal Links / App Links 体系。

## 验收标准

### Requirement: Desktop（macOS / Windows）与 Web 客户端内点击当前 IM 站内链接在应用内打开

Crewden Desktop（macOS 与 Windows）及 Web / 移动 Web 客户端 SHALL 将指向当前已连接 IM 服务的应用内路由识别为站内链接，在当前应用内直接导航，而不跳出到系统浏览器或误标为外链。

#### Scenario: Desktop 点击 PA 回复中的会话与助手设置绝对链接
- **GIVEN** 用户在 macOS 或 Windows 版 Crewden Desktop 已登录某 IM 服务（如 `https://im.nanoim.win`），聊天消息中包含该服务的绝对链接（例如 `https://im.nanoim.win/chat/<id>`、`https://im.nanoim.win/settings/agents/<agent_id>` 或具名来源链接 `[原话](https://im.nanoim.win/chat/<id>?message_id=<mid>)`）
- **WHEN** 用户普通左键点击该链接
- **THEN** 客户端在当前主窗口内直接打开对应会话、消息定位或设置页面，不拉起外部系统浏览器
- **AND** 具名站内链接不显示外链箭头图标；来源消息定位保留返回原会话上下文；未发送草稿不因整页重载丢失

#### Scenario: Desktop 站内链接保留真实可分享地址
- **GIVEN** 用户在 macOS 或 Windows 版 Crewden Desktop 查看聊天正文中的当前 IM 站内绝对链接
- **WHEN** 用户悬停查看链接目标或右键复制链接地址
- **THEN** 得到的链接地址保持为当前 IM 服务的真实公网/服务域名地址，不暴露本地回环 `127.0.0.1` 地址

#### Scenario: Desktop 任务详情、Work 面板与交互卡片内的站内链接同样端内打开
- **GIVEN** 用户在 Crewden Desktop 的任务详情、Agent Work 面板或聊天交互卡片中看到指向当前已连接 IM 服务应用路由的链接或打开链接动作
- **WHEN** 用户点击该链接或动作
- **THEN** 客户端在当前主窗口内打开对应目标界面，不跳出到系统浏览器

#### Scenario: Desktop 与 Web 保留外链、跨服务隔离与非应用同源路径边界
- **GIVEN** 用户在 Crewden Desktop 或 Web 查看聊天或卡片中的链接，目标为外部网站、另一台不同域名的 IM 服务，或当前 IM 服务的非应用页面（如公开介绍页、博客、下载页或未知文档路径）
- **WHEN** 用户点击该链接
- **THEN** Desktop 通过系统默认浏览器打开该地址且不携带 IM 登录凭据，不触发静默切换服务器；Web 对跨源链接在新标签页打开，对未知同源文档保留原生导航而不强制交给前端 SPA 路由

#### Scenario: 当前 IM 绝对路径的受保护附件或图片保持端内认证访问
- **GIVEN** 聊天消息中包含使用当前已连接 IM 服务完整域名写出的受保护附件或图片链接
- **WHEN** 用户在 Desktop 或 Web 查看或点击该链接
- **THEN** 客户端通过端内已认证附件/图片链路加载或预览，不直接裸跳外部浏览器导致鉴权失败

### Requirement: iOS 原生客户端内点击当前 IM 站内链接在应用内打开

Crewden iOS 客户端 SHALL 在聊天正文、任务详情、助手/Work 详情弹窗与交互卡片中识别当前已连接 IM 服务的站内链接（含 Markdown 链接与裸 URL），并在 App 内导航到对应原生页面。

#### Scenario: iOS 聊天正文中点击裸写或紧贴中文标点的当前 IM 链接
- **GIVEN** 用户在 Crewden iOS 客户端的聊天界面看到形如 `聊天：https://im.nanoim.win/chat/<id>` 或 `设置：https://im.nanoim.win/settings/agents/<agent_id>` 的当前 IM 站内链接
- **WHEN** 用户点击该链接
- **THEN** 该链接可被正常识别为可点击链接，并在 App 内直接打开对应会话或助手设置界面，不跳往系统 Safari

#### Scenario: iOS 点击各类站内设置、任务与会话链接在端内打开
- **GIVEN** 用户在 Crewden iOS 客户端内看到指向当前已连接 IM 服务的站内链接，涵盖会话/话题/消息定位、任务总览与详情、助手列表/创建/详情/Work/事件源/通道，以及节点、模型服务、公司成员、策略与账号设置等 App 已具备原生界面的页面
- **WHEN** 用户点击该链接
- **THEN** App 直接切换或呈现对应的原生页面，不跳出到 Safari，也不将保留路径（如新建助手）误作实体 ID 查询

#### Scenario: iOS 弹窗（任务、助手、Work）与交互卡片内点击站内链接不跳出 Safari
- **GIVEN** 用户在 Crewden iOS 客户端已打开任务详情、助手详情或 Work 详情弹窗，或正在操作聊天中的交互卡片
- **WHEN** 用户点击其中指向当前已连接 IM 服务站内路由的链接
- **THEN** App 平滑切换到对应站内目标界面，不跳往 Safari，也不会因弹窗重叠导致界面无响应

#### Scenario: iOS 外部链接、跨服务链接与无原生承接页面保持安全降级
- **GIVEN** 用户在 Crewden iOS 客户端点击外部网站链接、非当前已连接 IM 服务的链接，或当前 IM 服务上无原生界面承接的公开/非应用路径
- **WHEN** 系统执行打开动作
- **THEN** 客户端交由系统浏览器打开且不附带 IM 凭据，不影响当前 App 登录态与聊天上下文

### Requirement: 当前 IM 裸站内链接在客户端以友好标签展示且保留原地址语义

Crewden Desktop（macOS 与 Windows）、Web / 移动 Web 与 iOS 原生客户端 SHALL 将消息中裸写的当前已连接 IM 应用内链接渲染为友好的站内链接标签，同时保留具名链接、代码块原文与复制真实完整地址的能力。

#### Scenario: 裸写的当前 IM 会话与设置链接渲染为友好标签
- **GIVEN** 消息正文包含裸写的当前已连接 IM 应用内链接（如 `聊天：https://im.nanoim.win/chat/<id>`、`设置：https://im.nanoim.win/settings/agents/<agent_id>` 或 `/settings/nodes`、`/tasks/<id>` 等）
- **WHEN** 用户在 Desktop（macOS / Windows）、Web 或 iOS 客户端阅读该消息
- **THEN** 界面以友好的站内链接样式展示可读名称（本地已加载对应会话或助手名称时优先显示其实体名，未缓存时展示清晰的中英文页面名称兜底，不露出原始冗长 URL 与内部随机 ID），且不因渲染链接产生额外网络加载卡顿

#### Scenario: 具名 Markdown 链接、代码原文与外部链接保持各自语义不被误改
- **GIVEN** 消息中包含具名站内链接（如 `[原话](https://im.nanoim.win/chat/<id>?message_id=<mid>)`）、行内代码或代码块中的 URL、或外部网站/跨服务链接
- **WHEN** 用户在任意客户端阅读该消息
- **THEN** 具名站内链接保留作者原文字不被覆盖；代码中的 URL 原样展示不可误美化；外部链接与跨服务链接不套用站内友好标签

#### Scenario: 友好展示不丢失真实链接的复制与分享能力
- **GIVEN** 一条包含裸写当前 IM 站内链接的消息在客户端中以友好标签呈现
- **WHEN** 用户执行整条消息复制，或在 Desktop/Web 上悬停查看目标或右键复制链接地址
- **THEN** 复制出的内容或链接目标保留完整、真实可分享的当前 IM 服务 URL，不丢失原地址且不暴露 Desktop 本地回环地址
