# feat-913: AI 协作双人观察会话展示双方组合头像 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **Web 前端 (`src/IM/frontend/src/`)**：
  - `features/chat/components/avatar.tsx`：`directAvatarId(chat, self)` 仅取单个 peer（优先 `participants.find(a => a.type === "agent")`），无双人组合头像组件。
  - `features/chat/components/assistant-portrait.tsx`：`AssistantPortrait` 渲染无底衬 SVG 角色剪影，尚未支持轮廓隔断描边参数。
  - `features/chat/components/conversation-sidebar.tsx`：列表行（`ChatRowSummary`）与消息搜索结果行直接内联 `chat.type === "group" ? <GroupAvatar /> : <Avatar id={directAvatarId(...)} />`。
  - `features/chat/components/message-pane.tsx`：主聊天顶栏直接内联 `GroupAvatar` / `Avatar`，且 `directAgent` 未排除 `conversation.is_observer || conversation.direct_kind === "agent-agent"`，导致观察会话顶栏误绑单 Agent 的 `agentActivityTrigger`。
  - `features/chat/components/pending-conversation-pane.tsx`：加载占位顶栏同样内联 `GroupAvatar` / `Avatar`。
  - `styles/global.css`：定义 `.chat-avatar`、`.chat-sidebar-row`（含 `:hover` 与 `--active` 背景）与 `.chat-pane-header`，尚无 `.chat-pair-avatar` 及背景隔断变量 `--im-pair-cutout`。
- **iOS 原生端 (`src/IM/ios/NanoIM/`)**：
  - `UI/AvatarIdentity.swift`：`AvatarIdentity.conversation(_:selfID:)` 仅返回 `.group` 或单个 `.actor(peer)`（优先 `chat.peerAgent`）；`AvatarFace` 仅有 `.person / .group / .agent` 三种形态。
  - `UI/AssistantPortrait.swift`：`AvatarView` 按 `AvatarFace` 渲染单头像，尚无双头像对角叠放与透明轮廓隔断渲染。
  - `Features/Chat/ConversationView.swift`：`directContact` 未排除 `conversation.is_observer == true || conversation.direct_kind == "agent-agent"`，观察会话标题会误绑单方 `work.activity`。
  - `Features/Chat/ChatInfoView.swift`：`identityHeader` 对 `chat.is_observer == true` 单独手写了横向 `HStack(spacing: -15)`，与列表/顶栏不一致，可统一复用 `AvatarView(id: .conversation(chat, selfID: store.user.id), size: 64)`。
  - 既有消费方 `ChatListView.swift` 已统一调用 `AvatarView(id: .conversation(chat, selfID: ...), size: 42)`；`NanoIMApp.swift`（前台横幅）与 `TaskEditorView.swift`（关联会话选择器）同样复用该入口，在组件层自动兼容 `.pair`，同时严格保持既有业务边界（`ChatStore.swift` 不为只读观察会话触发前台横幅，`TaskEditorView.swift` 仅列 `can_write == true` 会话）。

### 既有约束

- 遵循 [AGENTS.md](../../../AGENTS.md) 与 [Web IM Principles](../../product/web-im-principles.md)：保持 Crewden 活泼亲和风格、会话身份可辨认、动效与视觉装饰服从阅读效率；前端不依赖私有后端字段或新增 API。
- 真人自定义受保护头像仍沿用现有内存缓存与按需拉取机制（`useUserAvatarUrl` / `AvatarImageStore`），不将受保护头像字节落盘，离线/失败时稳定回退首字母圆章。
- 后端 [conversation-name.ts](../../../apps/im-server/src/conversation-name.ts) 以 `members.filter(m => m.id !== readerId)` 的稳定顺序生成 `A ↔ B` 标题；前端与 iOS 必须沿用同一顺序提取 `[A, B]`，避免图文错序。

### 可复用能力

- **Web**：直接复用现有 `AvatarIdentities`、`IdentityDirectory`、`AssistantPortrait`、`useUserAvatarUrl`、`colorForAgentSeed`、`initialsOf` 和 `GroupAvatar`，在 `avatar.tsx` 中新增 `pairAvatarIds` / `PairAvatar` / `ConversationAvatar` 统一收口所有会话头像调用点。
- **iOS**：直接复用现有 `AvatarDirectory`、`AvatarImageStore`、`AssistantPortrait` 及其矢量资产 `portrait-personal-*` / `portrait-agent-*`；通过扩展 `AvatarIdentity` / `AvatarFace` 支持 `.pair(first, second)` 让全部既有 `.conversation(chat, selfID:)` 调用点无感升级。

### 相关历史

- `docs/specs/im/web-chat-ux.md`（`Network 展示 Agent 私聊并标识只读`、`聊天身份与群聊选择信息清楚可辨`）与 `docs/specs/im/ios-client.md`（`聊天输入和身份延续 Web 体验`）定义了只读观察会话在「AI 协作 / Network」的收纳与真人/Agent 头像一致性；此前未对 1v1 观察会话的双人头像展示做专门定义。

## 架构总览

改动全部收敛在客户端视图与身份解析层（Web 共享于 Desktop，iOS 原生同步），不触及后端 HTTP/WS 协议或 Node 运行时：

```mermaid
flowchart LR
  Conv["Conversation\n(type, direct_kind, is_observer, participants)"] --> WebRes["Web: resolveConversationAvatar\n(group | pair[A,B] | direct[peer])"]
  Conv --> IOSRes["iOS: AvatarIdentity.conversation\n(.group | .pair(A,B) | .actor(peer))"]

  WebRes --> WebComp["ConversationAvatar\n(GroupAvatar / PairAvatar / Avatar)"]
  WebComp --> WebSurfaces["Sidebar Row / Search Hit /\nMessagePane Header / Pending Header"]

  IOSRes --> IOSComp["AvatarView\n(.group / .pair diagonal+cutout / single)"]
  IOSComp --> IOSSurfaces["ChatListView / ChatInfoView\n(+ 共享组件自动兼容横幅与任务选择器)"]
```

- **Before**：所有 `type === "direct"` 会话统一解析为单个 `peer`（优先首个 Agent），导致「AI 协作」下所有双人观察私聊撞脸同一个 Personal Agent，且聊天顶栏错误绑定单 Agent 活动触发器。
- **After**：`type === "direct"` 且 `(is_observer || direct_kind === "agent-agent")` 且排除本人后存在 `>= 2` 位参与者时，统一解析为有序双人组合 `[A, B]`，在固定槽位内对角叠放渲染，并屏蔽双人观察会话顶栏的单 Agent 活动触发器。

## 关键决策

### 1. 统一双人协作头像判定与 `[A, B]` 取序规则（Web 与 iOS 同源语义）

**结论**：当且仅当 `chat.type === "direct"`、`(chat.is_observer === true || chat.direct_kind === "agent-agent")` 且过滤掉当前用户 `self`（同时比对 `user_id` 与 `id`）后至少有 2 位参与者时，取前两位 `[others[0], others[1]]` 渲染双人组合头像；不足 2 位时回退既有单头像逻辑；`chat.type === "group"` 继续渲染群头像。

- **理由**：与后端 `conversationName()` 的 `members.filter(m => m.id !== readerId)` 完全同序，确保左上 `A` 对应标题左侧、右下 `B` 对应标题右侧；同时覆盖 `is_observer === true`（他人 ↔ PA、Agent ↔ Agent）与可能未带 `is_observer` 的旧/测试 `direct_kind === "agent-agent"` 夹具。
- **拒绝备选**：按角色强行把 PA 固定在左上或右下。拒绝原因：在 `jennywei ↔ Personal Agent` 中会导致头像顺序与标题文字左右相反，增加认知摩擦。

### 2. 视觉构图采用「固定槽位对角叠放 + 无底衬剪影 + 轮廓隔断」（方案 1）

**结论**：保持原有等宽正方形槽位（Web 列表 `36px` / 顶栏 `34px`，iOS 列表 `42px` / 横幅 `32px` / 详情 `64px`），左上放置后层 `A`，右下放置前层 `B`：
- **子头像视觉体量配平**：Agent 角色剪影因 `80×80` viewBox 内含固有留白，取 `round(size * 0.72)` 并向外微探 `~1px`；真人圆形头像（照片或双字圆章）为满圆，取 `round(size * 0.62)` 并内收 `~1px`，使 Agent 与真人在混搭时视觉重心一致。
- **Web 前景隔断**：
  - 前景为 Agent：`AssistantPortrait` 新增可选 `cutout?: boolean`，为真时在主体路径底层绘制一条 `strokeWidth="12" strokeLinejoin="round"` 的同形状轮廓路径，颜色消费 `var(--im-pair-cutout, var(--im-surface, #ffffff))`。
  - 前景为真人：外层圆容器加 `box-shadow: 0 0 0 2px var(--im-pair-cutout, var(--im-surface, #ffffff))`。
  - `.chat-pair-avatar` 显式声明 `position: relative; display: inline-flex; flex-shrink: 0;` 且**不设置** `overflow: hidden`，避免向外微探 `~1px` 的团子与 `2px` 轮廓隔断被裁切。
  - 在 `.chat-sidebar-row`（默认 `var(--im-surface)`、`:hover` `var(--im-hover)`、`--active` `#f1f1f1`）与 `.chat-pane-header`（`var(--im-surface)`）声明 `--im-pair-cutout`，确保所有背景态无缝融合。
- **iOS 前景隔断**：
  - 使用 SwiftUI `.compositingGroup()` + `.blendMode(.destinationOut)` 在双头像离屏层中用前景的扩张轮廓镂空后层被压边缘：真人使用 `Circle`（直径 `subHuman + 4`），Agent 使用同一模板矢量剪影 `Image` 配合显式 `.foregroundStyle(.black)` 做 **8 向小半径偏移描边**（确保四角星、水滴等含凹角或非对称剪影在任意尺寸下均匀隔断，不因 `scaleEffect` 导致局部扩边不足）。
  - 双头像内每个子面各自计算并应用独立的 `swatch.foreground`（不依赖外层共享的 `.foregroundStyle`），确保两个子头像在任意组合下配色准确。
  - 这样在 `List` 普通态、点击高亮态与浅/深色模式下均真正透出底层背景，无需硬编码行背景色。
- **拒绝备选**：方案 2（Agent 套浅灰圆形微底盘）。实际出图对照表明，`36px` 下给原本带留白的团子再套一层圆底盘会显著压缩有效面部尺寸，表情模糊且不如无底衬剪影活泼清晰。

### 3. 观察会话顶栏不绑定单 Agent 活动触发器，双头像不叠加状态点

**结论**：
- Web `message-pane.tsx` 计算 `directAgent` 时增加 `!conversation.is_observer && conversation.direct_kind !== "agent-agent"` 守卫；
- iOS `ConversationView.swift` 计算 `directContact` 时同步增加 `conversation.is_observer != true && conversation.direct_kind != "agent-agent"` 守卫；
- `PairAvatar` / iOS `.pair` 分支忽略单点在线状态绿点，避免遮挡右下角头像或产生“绿点属于哪一方”的歧义。

## 接口与数据流

不涉及网络协议、数据库或 IPC 变更，仅扩展客户端本地头像解析接口：

- **Web (`src/IM/frontend/src/features/chat/components/avatar.tsx`)**：
  - `export function pairAvatarIds(chat: Conversation, self: string | null): [string, string] | null`
  - `export function PairAvatar({ ids, size = 36 }: { ids: [string, string]; size?: number })`
  - `export function ConversationAvatar({ chat, selfUserId, size = 36, status, groupLabel }: { chat?: Conversation | null; selfUserId?: string | null; size?: number; status?: "online" | "offline" | "running" | null; groupLabel: string })` — 收口 `conversation-sidebar.tsx`（含消息搜索命中行 `chat` 缺失时的空 ID 安全降级）、`message-pane.tsx`、`pending-conversation-pane.tsx` 全部 4 处调用点；保持 `<Avatar>` 既有公开 Props (`id | size | status`) 不变。
  - `AssistantPortrait` 新增可选 `cutout?: boolean`（为真时在主体 `<path>` 下方叠加 `stroke="var(--im-pair-cutout, var(--im-surface, #ffffff))"` 的隔断轮廓）。
- **iOS (`src/IM/ios/NanoIM/UI/AvatarIdentity.swift` & `AssistantPortrait.swift`)**：
  - `AvatarFace` 新增 `indirect case pair(AvatarFace, AvatarFace)`。
  - `AvatarIdentity` 新增 `static func pair(_ first: AvatarIdentity, _ second: AvatarIdentity) -> Self`，内部采用 `indirect enum`（或子身份数组）保存两个子 `AvatarIdentity` 引用（避免 Swift 值类型递归存储错误），并在 `AvatarDirectory.resolve(_:)` 中分别解析两端最新头像/自定义照片版本，确保更换头像或改名后双头像实时同步刷新。
  - `AvatarIdentity.conversation(_ chat: Conversation, selfID: String)`：群聊返回 `.group(chat.id)`；满足双人协作条件返回 `.pair(.actor(first), .actor(second))`；其余保持原有单头像解析。
  - `AvatarView` 渲染 `.pair(firstFace, secondFace)`，按子面独立解析 `swatch` 配色，采用 `0.72`（Agent）/ `0.62`（Person）比例对角叠放 + `.compositingGroup()` `.destinationOut`（Agent 采用 8 向偏移轮廓、Person 采用扩张圆）镂空；并忽略 `online` 绿点。

## 五端对齐矩阵

| 平台 | 处置方式 | 变更内容与验证投影 |
|---|---|---|
| `Web` | `shared` | 在 `src/IM/frontend/src/features/chat/components/{avatar,assistant-portrait,conversation-sidebar,message-pane,pending-conversation-pane}.tsx` 与 `styles/global.css` 实现 `pairAvatarIds`、`PairAvatar`、`ConversationAvatar`、轮廓隔断与观察会话顶栏守卫；由 Vitest 单测 + 真实浏览器渲染视觉走查验收 |
| `Desktop (macOS)` | `shared` | 主窗口 WebView 复用 `src/IM/frontend` 构建产物，无 macOS 原生宿主专有变更；随 Web 单测与构建共享验证 |
| `Desktop (Windows)` | `shared` | 主窗口 WebView 复用 `src/IM/frontend` 构建产物，无 Windows 原生宿主专有变更；随 Web 单测与构建共享验证 |
| `iOS` | `native-sync` | 同步更新 `src/IM/ios/NanoIM/UI/{AvatarIdentity,AssistantPortrait}.swift` 与 `Features/Chat/{ConversationView,ChatInfoView}.swift`，实现 `.pair` 身份解析、动态目录同步刷新、对角叠放与 `.destinationOut` 轮廓镂空及观察会话标题守卫；由 Xcode `AvatarTests`（含 `ImageRenderer` 像素/渲染验证与自定义头像解析回归）与 iOS 编译验证 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 纯 IM 客户端会话头像视觉展示与顶栏点击守卫变更，不涉及节点运行时、RPC 契约或 Agent 执行链路 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| `code-and-experience-review` | 1. Web 与 iOS 实现是否完整覆盖 `spec.md` 全部 Scenario、保持 `[A, B]` 与标题同序、保护单聊/群聊/单参与者降级边界，且无遗漏调用点？<br>2. 观察会话顶栏是否均已解除单 Agent 活动触发器误绑，且真人受保护头像加载/回退/刷新在双头像槽内完全正常？<br>3. Web 真实渲染画面（列表普通/悬停/选中态、顶栏、Agent↔Agent 与 真人↔PA 混搭、与上方置顶单聊对齐）与 iOS `ImageRenderer` 渲染验证是否达到清晰、协调、无硬边穿帮的体验标准？<br>4. delta-spec 与五端对齐矩阵是否准确闭合？ | `change-code-review` + `frontend-experience-review`（M1 实施后，同组审查共享代码 diff、单测与真实渲染截图） | 独立审查者阅读完整 diff 与 delta-spec，核验 Vitest 单测、frontend build/typecheck、`xcodebuild test`（含 `AvatarTests` 渲染输出）、`./scripts/docs-check`、`check_platform_parity.py`，并直接查验真实 Web 前端构建渲染出的各状态截图（及 iOS `ImageRenderer` 渲染截图）给出三态裁决 |

## 契约层增量 (delta-spec)

- `im` (`docs/specs/im/web-chat-ux.md`)：增量文件 [specs/im/web-chat-ux.md](specs/im/web-chat-ux.md)（修改 `Network 展示 Agent 私聊并标识只读`，补充双人协作观察私聊在列表、搜索与桌面顶栏以标题同序展示对角组合双头像、保留无底衬剪影与轮廓隔断、不叠状态点且顶栏不误绑单 Agent 活动弹窗，同时完整保留既有 4 个 Scenario）。
- `im` (`docs/specs/im/ios-client.md`)：增量文件 [specs/im/ios-client.md](specs/im/ios-client.md)（修改 `iOS 独立客户端保持 IM 业务与权限契约` 的 `聊天输入和身份延续 Web 体验` Scenario，补充双人协作观察私聊在列表与会话详情头按标题同序展示对角组合双头像且标题不误绑单 Agent 活动入口，保持只读观察会话静默零横幅及其余全部既有 Scenario）。

## 风险与回退

- **风险 1：Web 悬停态或新容器背景色未设置 `--im-pair-cutout` 导致隔断边与背景轻微色差**。
  - 缓解：在 `.chat-sidebar-row`、`:hover`、`--active`、`.chat-pane-header` 显式映射 `--im-pair-cutout` 到对应背景 token，默认回退 `var(--im-surface, #ffffff)`；视觉验证覆盖常规、悬停与选中态。
- **风险 2：iOS `AvatarDirectory` 中参与者头像稍后更新（如联系人加载完成或用户更换自定义头像）时 `.pair` 子头像未同步刷新**。
  - 缓解：`AvatarIdentity` 保存两个子 `AvatarIdentity` 引用，在 `AvatarDirectory.resolve(_:)` 中递归解析两子项而非冻结静态快照，并补充回归单测验证。
- **回退方案**：纯客户端 UI 与身份映射增量，无持久层或协议变更；回退对应 commit 即可恢复旧行为。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务改动（纯 Web 静态前端与 iOS 原生 UI 组件改动）。

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| Web 前端开发预览（仅真实浏览器截图核验时按需启动） | `pkill -f "vite.*--port 4179"` | `npm --prefix src/IM/frontend run dev -- --host 127.0.0.1 --port 4179` | `curl -fsS http://127.0.0.1:4179/ >/dev/null` |

**Review 驱动方式**：
- Web 单测与构建：`npm --prefix src/IM/frontend test -- src/features/chat/components/avatar.test.tsx src/features/chat/components/conversation-sidebar.test.tsx src/features/chat/components/message-pane.test.tsx src/features/chat/components/person-avatar-consistency.test.tsx` 与 `npm --prefix src/IM/frontend run build`。
- Web 真实渲染视觉核验：启动上述隔离 `vite dev --host 127.0.0.1 --port 4179`（无需后端常驻服务），通过 Playwright 驱动真实 `/chat` 路由并使用 `page.route('**/im/v1/**', ...)` 与 `page.routeWebSocket('**/im/ws*', ...)`（或返回可控离线/空闲 WS 占位）注入已登录会话、代表性 6 类对话（置顶 PA 单聊、`Personal Agent ↔ 家庭健康助手`、`Personal Agent ↔ 禅`、`jennywei ↔ Personal Agent`、`Personal Agent ↔ 林夏` 覆盖真人在右下前景及 22px 中文双字首字母、`林夏照片 ↔ Personal Agent` 受保护 `/im/v1/users/*/avatar` PNG、纯 Agent 群聊）、消息搜索结果以及悬停/选中态，截取实际 DOM 渲染图至会话 artifact 目录（不提交仓库）供独立审查直接核验；验证结束后执行 `pkill -f "vite.*--port 4179"` 回收进程。
- iOS 编译、单测与渲染核验：运行 `xcodebuild test -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIM -destination 'platform=iOS Simulator,name=iPhone 16' -only-testing:NanoIMTests/AvatarTests`（或本机可用 iPhone Simulator），并在 `AvatarTests` 中通过 `ImageRenderer` 校验双头像与单头像像素差异，覆盖 `Agent ↔ Agent`、`真人 ↔ PA` 与 `PA ↔ 真人`（含前景真人圆章与自定义照片、8 向镂空剪影）并可选导出核验 PNG 至会话 artifact 目录（不提交仓库）。
- 文档与五端门禁：`./scripts/docs-check` 与 `python3 scripts/check_platform_parity.py`。

**验收前置**：本机 Node/Playwright 与 Xcode + iOS Simulator（仅用于原生编译与 `AvatarTests` 单元测试，无需外部账号或收费模型服务）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | Web 与 iOS 同步实现 AI 协作双人组合头像与顶栏边界修正 | 无 | `G1` | `src/IM/frontend/src/features/chat/components/{avatar,assistant-portrait,conversation-sidebar,message-pane,pending-conversation-pane}.tsx`、`src/IM/frontend/src/styles/global.css`、前端对应测试；`src/IM/ios/NanoIM/UI/{AvatarIdentity,AssistantPortrait}.swift`、`src/IM/ios/NanoIM/Features/Chat/{ConversationView,ChatInfoView}.swift`、`src/IM/ios/Tests/AvatarTests.swift` | **[reviewer]** 1. Web（含 Desktop 共享前端）在「AI 协作」列表、消息搜索结果、桌面聊天顶栏与加载占位顶栏，以及 iOS 在聊天列表与会话详情头中，对双人只读观察私聊与 `Agent ↔ Agent` 私聊按标题 `A ↔ B` 同序展示对角叠放双头像（无底衬 Agent 剪影 + 前景轮廓隔断），且不叠加状态绿点。<br>2. 普通私聊保持对方单头像与原有在线状态/活动弹窗，纯 Agent 群聊保持群聊图标，单参与者异常观察会话安全回退单头像；只读观察会话继续保持不触发前台消息横幅的既有静默约束。<br>3. Web 与 iOS 双人观察会话顶栏均不再误绑单 Agent 活动触发器。<br>4. 真实渲染画面在白底常规态、悬停态、灰底选中态下轮廓隔断清晰自然，行标题左缘与置顶单聊对齐，覆盖 `Agent ↔ Agent`、`真人 ↔ PA` 与 `PA ↔ 真人`（含真人在右下前景、照片头像与 22px 中文双字首字母）组合且体量均衡。<br>**[worker]** 1. 新增/更新 Web 单元测试覆盖 `pairAvatarIds`、`PairAvatar`、`ConversationAvatar`（含 `chat` 缺失降级）、侧边栏/搜索/顶栏渲染、观察会话不绑 `agentActivityTrigger` 及真人自定义头像刷新与回退；前端相关测试全绿且 `npm --prefix src/IM/frontend run build` 通过。<br>2. 更新 iOS `AvatarTests` 覆盖 `.conversation` 双人解析（含 `Agent ↔ Agent`、`他人 ↔ PA`、`PA ↔ 他人`、群聊、普通私聊、单参与者降级）、`AvatarDirectory` 动态更新自定义头像与 Agent 形象、`ImageRenderer` 双头像渲染差异（含 8 向镂空与子面独立配色）及观察会话不触发 `directContact`；`xcodebuild test` 全绿。<br>3. 产出真实 Web 前端 Playwright 渲染截图（按 Runbook 覆盖 6 类会话、搜索结果、常规/悬停/选中态与顶栏）及 iOS `ImageRenderer` 渲染核验图供独立审查直接核验。<br>4. 通过 `./scripts/docs-check`、`python3 scripts/check_platform_parity.py` 与 `tests/contract/test_runtime_dependency_contract.py`。 |
