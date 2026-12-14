# feat-979 · 类 Slack 消息链接展开与单条消息转发 — 技术方案

## Changelog

- 2026-12-14（R2 修订）：根据 Gate 2 Round 1 独立审查修正：对齐 `preview.sender` 与既有 `actor` / `attachHumanAvatars` / `ActorRef` 契约；补齐 `sender_type !== 'system'` 与复数 `credential_requests` 过滤；将 `last_message_preview` 裸消息链接净化前移至服务端 120 字符截断前；明确 Web `bodyRef` / `data-clipboard-exclude` / `sr-only` 保真复制与 `hasMessageActions`；修正真实用户流失效事件（`conversation.membership_changed`、`user.profile_updated`、`message.discarded`/`reconciled`）与访客 TTL；补齐 `im-http-routes.ts`、`NativeHTTPValidation.js`、M3 重新生成 `GeneratedContracts.swift` 及 iOS `@Environment(\.openURL)` 跨会话跳转与幂等键重建细节。
- 2026-12-14（R1 初版）：初版技术方案与 delta-spec 定稿，覆盖统一消息引用指针模型、批量按权预览接口、Web / Desktop 与 iOS 原生同步实现。

## 现状分析

- **消息深链定位已齐备**：
  - Web / 桌面端 [in-app-im-link.ts](../../../src/IM/frontend/src/features/navigation/in-app-im-link.ts) 与 `ChatWorkspacePage` 已支持 `/chat/<conversation_id>?message_id=<id>` 及话题回复 `/chat/<conversation_id>?thread=<root_id>&message_id=<id>` 的站内平滑跳转与高亮定位；但当前对裸链仅渲染轻量文字标签，不展开原消息预览卡片。
  - iOS 端 [ChatMessageSearch.swift](../../../src/IM/ios/NanoIM/Features/Chat/ChatMessageSearch.swift)（`ChatMessageLocation.from(_:origin:)`）、[InAppIMLink.swift](../../../src/IM/ios/NanoIM/App/InAppIMLink.swift) 与 [NanoIMApp.swift](../../../src/IM/ios/NanoIM/App/NanoIMApp.swift)（`RootTabs.handleInAppURL`）已支持同源消息链接解析、跨会话切换与话题/主消息定位。
- **服务端鉴权、预览截断与单消息查询现状**：
  - [messaging.ts](../../../apps/im-server/src/messaging.ts) 的 `access(principal, conversationId, agentId, 'read'|'write')` 统一裁决公开群、私密群、私聊、已解散历史、观察者与移出撤权；`GET /im/v1/conversations/:id/messages/:message_id` 已可单条查询，但缺少按查看者批量解析引用预览（含投影后的来源会话名、交互静态摘要及防存在性探测的统一受限降级）的只读接口。
  - [messaging.ts](../../../apps/im-server/src/messaging.ts) 与 [message-records.ts](../../../apps/im-server/src/message-records.ts) 在服务端即对 `last_message_preview` 做 120 字符截断；而单条话题消息规范 URL 长度可达 ~119 字符，若仅在客户端美化，会被服务端截断在 `?message_id=` 中途，因此必须在服务端截断前同步净化裸消息链接。
- **双端消息操作与复制机制现状**：
  - Web / 桌面端 [message-actions.tsx](../../../src/IM/frontend/src/features/chat/components/message-actions.tsx) 与 iOS 端 [ConversationView.swift](../../../src/IM/ios/NanoIM/Features/Chat/ConversationView.swift) / [ThreadView.swift](../../../src/IM/ios/NanoIM/Features/Chat/ThreadView.swift) 均未提供「复制链接」与「转发」。
  - Web 端「复制消息」通过 `serializeMessageBody(bodyRef.current)` 序列化 `.chat-message-body` 实时 DOM，且 `hasMessageActions` 当前依赖 `hasCopyableBody`，设计需保证折叠独立链接行后仍完整保留 `bodyRef`、`data-history-message` 与真实 URL 复制保真。
- **Agent 侧工具解析已兼容**：
  - [tool-references.ts](../../../packages/personal-assistant/src/tool-references.ts) 的 `resolveMessageId` 与 `resolveTarget` 直接透传完整 IM 会话/消息 ID；消息正文中的规范站内消息链接对 PA / Global Agent 原生可见，Agent 可直接按既有 `read_messages` 工具并受 IM 服务端源会话读权限约束查证原文，无需改动 Node / PA 运行时。

## 架构总览

采用 **单轨纯指针模型（Unified Link-First Reference）**：

1. **统一表达**：不论用户通过「复制链接 → 粘贴发送」还是「转发弹窗 → 选目标会话 + 可选附言 → 发送」，发出消息的持久载荷均是既有 `POST /im/v1/conversations/:target_id/messages` 的普通消息正文，其中包含规范站内消息 URL：
   - 主消息：`<imOrigin>/chat/<conversation_id>?message_id=<message_id>`
   - 话题回复：`<imOrigin>/chat/<conversation_id>?thread=<thread_root_message_id>&message_id=<message_id>`
   - 转发带附言时按 `<trimmedNote>\n<canonicalUrl>` 拼接，不带附言时即为 `<canonicalUrl>`。不新增跨会话消息快照表、不复制源消息正文或受保护附件到目标会话、不新增反向转发通知。
2. **集中按权解析**：新增只读批量预览端点 `POST /im/v1/messages/previews`，客户端收集可见消息中的站内消息链接并批量请求；服务端逐条以当前登录查看者身份调用 `access(principal, conversation_id, undefined, 'read')` 裁决，返回 `available` / `restricted` / `unavailable`。
3. **跨端解析一致**：通过共享测试向量文件 `src/IM/shared/message-reference-vectors.json` 固定同源链接识别（严格按当前 origin 匹配，不放宽到任意域名）、尾标点剥离（明确对齐含 ASCII `:` 在内的尾标点规则）、去重、单消息上限（最多展开 3 张卡片）、代码/具名链接排除及独立行与行内区分规则，Web TypeScript 与 iOS Swift 严格对齐。

## 关键决策

### 1. 为什么采用 Unified Link-First 而非新增 `forwarded_from` 数据库字段
- **单一事实源**：避免同时维护「手贴链接展开」和「转发专用字段」两套存储、SSE、幂等重试、搜索、复制和 Agent 序列化链路。
- **天然零泄露与零迁移**：无需数据库迁移或旧客户端兼容分支；旧端、整条消息复制与 Agent 读取都能直接看到真实附言与规范 URL。
- **渲染洁净度与 Web DOM 复制保真**：
  - 当规范消息链接作为独立行出现且已渲染对应预览卡片时，视觉上折叠该冗余独立裸链行（仅展示附言 + 引用卡片）；若链接嵌入句子行内，则正文保留既有友好链接标签并在正文下方渲染引用卡片。
  - Web 端实现约束：`.chat-message-body` 始终保持挂载（保留 `bodyRef` 与桌面端本地已读记录依赖的 `data-history-message`）；引用预览卡片标记 `data-clipboard-exclude`（或渲染在 `bodyRef` 外侧）以免污染复制正文；被视觉折叠的独立链接行在 `.chat-message-body` 内保留视觉隐藏的 `sr-only` `<a data-im-bare-url={canonicalUrl}>`（或由 `serializeMessageBody` 读取的显式保真节点），确保无论是「附言 + 独立链」还是「纯独立链」，`serializeMessageBody` 都能完整输出 `<附言>\n<canonicalUrl>` 或 `<canonicalUrl>`；Web 卡片本身保留真实 `<a>` 链接语义。
  - Web 端 `message-pane.tsx` 与 `thread-column.tsx` 的 `hasMessageActions` 同时纳入 `shareEligible`，保证无文字但带附件的合格消息在只读会话中也能正常呼出「复制链接 / 转发」。
  - Web 端人类消息（`renderInlineMarkdown`）与 Agent 消息（`ReactMarkdown`）统一使用共享提取器的区间/行规则，避免两套渲染路径在代码/具名链接或独立行折叠上出现分歧。

### 2. 严格零泄露的权限裁决与防探测设计
- `POST /im/v1/messages/previews` 路由入口调用 `ctx.identity.authenticateRequest(req)`，仅允许有效真人登录会话调用（路由层直接拒绝 Gateway 令牌与非活跃用户，与 `reconcileReadHistory` / `messageContext` 保持一致）。
- 单次请求最多 20 条引用（空数组或超过 20 条返回 `400`），服务端按 `(conversation_id, message_id)` 去重。
- 对每条引用：
  1. 调用 `access(principal, conversation_id, undefined, 'read')`。仅将权限/不存在拒绝（HTTP 403/404 业务异常）统一映射为 `{ conversation_id, message_id, status: "restricted" }`（不吞 500 内部异常），不区分“无权”与“会话不存在”，彻底消除会话存在性探测（oracle）；不返回 `conversation_title`、`sender`、`content_excerpt` 或任何附件信息。
  2. 仅当查看者对 `conversation_id` 具备读权限时，再查源消息：若消息不存在、`sender_type === 'system'`、`system_notice_json` 非空、存在关联的 `credential_requests` 记录（`EXISTS(SELECT 1 FROM credential_requests WHERE message_id = m.id)`）或 `delivery_status` 不在 `['completed', 'sent', 'pending']`，返回 `{ conversation_id, message_id, status: "unavailable" }`。
  3. 其余合法消息返回 `status: "available"`，其中：
     - `conversation_title` 按当前查看者视角投影（复用 `conversation-name.ts` 规则：私聊为对端显示名，群聊为群名）；
     - `thread_root_message_id` 取数据库权威值（不轻信链接参数），确保缺少 `&thread=` 的链接也能准确跳进原话题；
     - `sender` 复用既有 `actor` 投影与 `attachHumanAvatars(db, res)`（保留 `avatar_id`、`avatar_variant`、`avatar_version: string | null`、`role`、`user_id`），防止外部通道未映射发送者误挂主人自定义头像，且 `type` 仅限 `'user' | 'agent'`；
     - `content_excerpt` 将 `<mention ...>` 解析为可读显示名并裁剪至有界长度（≤ 240 字符）；若源消息为交互回复且正文为空/极短，优先提取 `message_interactive.preview_title` / `search_text` 作为静态摘要并标 `is_interactive: true`，不下发交互控件状态或提交动作；
     - `attachments` 仅返回源消息既有受保护附件的元数据与原源会话 URL（不复制附件；`content_type` 允许为 `string | null`，`size` 可选并在可从 `message_images.byte_size` 查得时回填），图片缩略预览仍走既有受保护媒体接口二次鉴权。

### 3. 缓存隔离、真实事件撤权失效与有界展开
- **按账号隔离的内存缓存**：Web 使用 `['message-preview', viewerId, conversationId, messageId]`（React Query，仅内存态、不持久化到跨会话离线存储）；iOS 在 `ChatStore` 维护仅内存态预览缓存，切号、登出时立即清空。
- **真实用户流事件失效与访客 TTL**：
  - 订阅并响应实际 IM 用户流事件：`conversation.membership_changed`（覆盖成员移除、群解散、改名、公开/私密可见性切换与私聊删除，并兼容旧 `conversation.deleted`）、`contacts.changed`、`user.profile_updated`（发送者昵称/头像更新）、`message.discarded` / `message.reconciled`（源消息撤回/调和），失效对应 `conversation_id` / `message_id` 的缓存；长连接重连或状态重同步时全量失效预览缓存。
  - 为覆盖「公开群切为私密群时非成员访客不收到 `conversation.membership_changed` 广播」的边界，内存预览缓存设定有界 `staleTime`（≤ 60 秒）并在会话重新挂载/回前台时按需复验，确保访客侧及时收敛为受限态。
- **请求合并与有界展示**：客户端对同批渲染的新增引用做去重与短窗口合批（≤ 20/批），避免列表滚动时 N+1 请求；单条消息最多展开 3 张引用卡片，超出部分保持友好可点击链接；卡片内部绝不递归展开源消息里嵌套的链接。

### 4. 可分享消息资格、转发目标筛选与会话列表预览
- **可复制链接 / 可转发消息资格（双端统一）**：`sender.type !== 'system'`、`system_notice == null`、`(credential_requests?.length ?? 0) === 0`、`delivery_status in ['completed', 'sent', 'pending']`，且已落库确认（非本地乐观发送中/失败占位）。任意可读会话（含只读公开群预览、历史会话）中的合格消息均可复制链接或发起转发。
- **可转发目标会话筛选（双端统一）**：仅列出当前用户有权发言的原生会话（`can_write !== false && dissolved_at == null && is_observer !== true && is_member !== false && external_source == null`），支持按会话标题与参与者显示名实时过滤搜索；提交仍经服务端写权限最终裁决。
- **私密源会话提示**：当源会话为私聊或非公开群（`type === 'direct' || visibility !== 'public'`）时，转发弹窗固定展示克制的权限提示（中文：「仅原会话成员可查看原消息内容」；英文：「Only members of the original conversation can view this message」）。
- **发送失败保护、幂等键与成功反馈**：
  - 转发提交携带 `Idempotency-Key`（iOS 同时按服务端要求附带 `sender: { type: "user", id: currentUserId }`）；网络失败重试同一 `(targetConversationId, content)` 时复用原 `Idempotency-Key`，用户一旦修改附言或切换目标会话立即生成新的 `Idempotency-Key`（避免触发 `409 message_attempt_conflict`）。
  - 失败时保持弹窗打开、保留已输入附言与目标选择并提示重试；成功后关闭弹窗、停留在当前阅读位置，并弹出轻量通知（含「前往查看」快捷跳转）。
- **服务端截断前净化会话列表预览**：
  - 在 `apps/im-server/src/messaging.ts` 与 `message-records.ts` 生成 `last_message_preview` 执行 120 字符截断**之前**（与 `readableMentions` 同阶段），将正文中的当前 IM 裸消息链接替换为紧凑的中性占位标记（如 `[message-link]`），避免 URL 在 `?message_id=` 处被截断成残缺裸链；Web（`conversation-preview.ts`）与 iOS（`ChatListView.swift` / `ChatText.swift`）将该标记（及实时 WS/乐观发送本地预览中的裸消息链接）本地化渲染为 `[消息链接]` / `[Message link]`，有附言时保留附言前缀。

## 接口与数据流

### 共享契约（`packages/product-contracts` & 客户端代码生成）

1. 在 `packages/product-contracts/src/im-http-routes.ts` 注册 `'/im/v1/messages/previews': route({ POST: 'json' })`。
2. 在 `packages/product-contracts/src/im-chat-http.ts` 新增 `resolveMessagePreviews`：
   - **Method & Path**：`POST /im/v1/messages/previews`
   - **Request Body**：
     ```ts
     {
       references: Array<{
         conversation_id: string; // min 1
         message_id: string;      // min 1
       }> // min 1, max 20
     }
     ```
   - **Response Body**：
     ```ts
     {
       items: Array<
         | {
             conversation_id: string;
             message_id: string;
             status: 'available';
             conversation_title: string;
             conversation_type: 'direct' | 'group';
             thread_root_message_id: string | null;
             sender: {
               type: 'user' | 'agent';
               id: string;
               user_id?: string | null;
               display_name: string;
               avatar_id?: string;
               role?: 'personal';
               avatar_variant?: number | null;
               avatar_version?: string | null;
             };
             content_excerpt: string;
             created_at: string;
             attachments: Array<{
               url: string;
               content_type: string | null;
               file_name?: string | null;
               size?: number | null;
               is_image: boolean;
             }>;
             is_interactive: boolean;
           }
         | {
             conversation_id: string;
             message_id: string;
             status: 'restricted' | 'unavailable';
           }
       >;
     }
     ```
3. **契约生成与 Tree-Shaking 配合**：
   - M1 运行 `scripts/generate-client-contracts.ts` 同步更新 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`（路由表）与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`（校验包）。
   - 因 `generate-client-contracts.ts` 按 Swift 源码引用对 `IMNativeOperation` 做 tree-shaking，M3 在 `IMClient` / `ChatStore` 中新增遵守 `IMHTTPBody` 与 `IMHTTPReply`（指向 `.chatResolveMessagePreviews`）的请求/响应类型后，须再次执行 `scripts/generate-client-contracts.ts` 生成 `static let chatResolveMessagePreviews`。

### 关键数据流

1. **复制链接**：`MessageAction` → 构造规范 URL → 写入系统剪贴板 → 轻量提示「已复制链接」。
2. **转发**：`MessageAction` → 打开转发目标选择器（预览原消息摘要 + 非公开源权限提示 + 目标搜索 + 可选附言）→ `POST /im/v1/conversations/:targetId/messages`（带 `Idempotency-Key`）→ 目标会话与实时流收到新消息 → 当前页弹出「已转发至 `<目标>` · 前往查看」提示。
3. **按权展开卡片**：消息渲染前用共享解析规则提取裸消息链接（≤ 3）→ 客户端内存缓存命中且未过期即展示，未命中合批调用 `POST /im/v1/messages/previews` → `available` 渲染紧凑引用卡片（Web 经应用内路由跳转，iOS 经 `@Environment(\.openURL)` 触发 `RootTabs.handleInAppURL` 完成跨会话切换、高亮定位与关闭话题/Sheet），`restricted` / `unavailable` 渲染受限占位卡片。

## 前端原型

### Web / Desktop（宽屏 1280 & 窄屏 390）

- **消息操作栏**：沿用 `message-actions.tsx` 紧凑图标条与右键/长按菜单，补充「复制链接」（`Link2`）与「转发」（`Forward`），按既有视觉权重与顺序克制排布，不撑破窄屏工具栏（移动端/窄屏收纳于长按菜单）。
- **引用预览卡片（气泡内）**：左侧 3px 主题色/中性竖条，紧凑两到三行：
  ```text
  ┌─ 帮我跟进一下这个结论
  │  ┃ 林晓 · #产品讨论（话题） · 14:20
  │  ┃ 下周二前完成接口冻结，客户端按共享向量对齐…
  │  ┃ [缩略图] 📎 1 个附件                   查看原文 ›
  └───────────────────────────────────────────────
  ```
  无权/不可用降级卡片：
  ```text
  │  ┃ 🔒 仅原会话成员可查看此消息
  ```
- **转发弹窗**：居中轻量 Dialog（窄屏 390 为底部 Sheet / 全宽适配），包含：顶部标题「转发消息」、搜索框、可写会话列表（头像 + 名称 + 群/私聊标识，单选高亮）、底部已选摘要 + 可选附言输入框 + 非公开源提示条 +「取消 / 发送」按钮。

### iOS 原生（SwiftUI）

- **长按上下文菜单**：在 `ConversationView` 与 `ThreadView` 的消息 `.contextMenu` 中新增「转发」（`arrowshape.turn.up.right`）与「复制链接」（`link`），按消息资格显隐。
- **原生转发 Sheet**：`NavigationStack` `.sheet` 呈现，顶部 `.searchable` 搜索可写原生会话，列表展示原生 `AvatarView` + 会话名 + 选中勾选，底部 `safeAreaInset` 放置附言输入框、非公开源权限提示与发送按钮（键盘弹出不遮挡发送动作）。
- **原生引用预览卡片**：沿用 `ChatReplyLabel` 视觉语言的左侧细竖条卡片，复用现有受保护图片缩略加载（带源会话鉴权）；点击通过 `@Environment(\.openURL)` 传入规范消息 URL（由 `RootTabs.handleInAppURL` 统一处理跨会话切换、`messageLocation` 定位与 Sheet 关闭）；受限态采用原生 `lock` 图标与 `.secondary` 文本。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| Web | native-sync | `src/IM/frontend/src` 新增复制链接、转发弹窗、按权展开卡片与预览净化 | 共享向量单测、前端组件与集成测试、1280/390 真实浏览器验证 |
| Desktop (macOS) | shared | 共用 `src/IM/frontend` 主窗口 WebView，不改桌面宿主与 IPC | 沿用 Web 构建与前端回归，保留 `data-history-message` 已读契约 |
| Desktop (Windows) | shared | 共用 `src/IM/frontend` 主窗口 WebView，不改桌面宿主与 IPC | 沿用 Web 构建与前端回归，无平台宿主差异 |
| iOS | native-sync | `src/IM/ios/NanoIM` 原生菜单、转发 Sheet、引用卡片与跨会话跳转 | Swift 共享向量单测、原生构建测试、模拟器真实操作与前后对比 |
| Node (macOS / Windows / Linux) | platform-exempt | 规范消息链接天然经正文与既有 `read_messages` + 服务端权限裁决生效，不改节点与 PA 运行时 | 后端权限回归核对 Agent 读权限边界不变 |

## 本次审查安排

| 编组 | 能力 | 问题与证据 |
|---|---|---|
| 代码与契约 | change-code-review | 服务端源会话鉴权与防存在性探测零泄露、`actor` 头像与外部阴影隔离、截断前预览净化、共享解析向量双端一致性、撤权与切号缓存失效、Web/iOS/Server 测试与 delta-spec 完整对齐 |
| 多端体验与旅程 | frontend-experience-review、product-journey-review | Web/桌面（1280/390）与 iOS 模拟器真实走通复制链接、公开群与私聊转发、有权卡片展开回跳、无权成员受限降级与既有聊天操作回归 |

## 契约层增量 (delta-spec)

- [specs/im/conversations-messages.md](specs/im/conversations-messages.md)（新增批量按权消息引用预览解析与会话预览截断前净化契约）
- [specs/im/web-chat-ux.md](specs/im/web-chat-ux.md)（更新站内聊天链接导航契约以覆盖消息链接展开并保留全部 6 个既有场景；新增 Web/桌面复制链接与轻量转发契约）
- [specs/im/ios-client.md](specs/im/ios-client.md)（新增 iOS 原生复制链接、转发与引用卡片契约）
- 随包内置 Skills（`packages/personal-assistant/assets/skills/`）核对结果：本次不新增或变更任何 Agent 工具参数、配置项、工作模式或权限模型，无需同步修改内置 Skills。

## 风险与回退

- **跨权限信息泄露风险**：通过路由层人类身份鉴权、服务端统一 `access(..., 'read')` 裁决、无权与不存在会话统一返回 `restricted`、`actor` 原样携带 `avatar_id` 隔离外部阴影头像、不复制附件以及客户端按账号隔离内存缓存 + 真实流事件失效 + 访客 TTL 兜底控制。
- **列表滚动 N+1 与卡片高度失控风险**：通过客户端去重合批（≤ 20/次）、单消息最多展开 3 张卡片、正文截断与禁止嵌套递归展开控制。
- **回退策略**：服务端端点为纯新增只读路由，消息存储沿用既有文本消息，零数据库 schema 变更；如需回退，直接回退前端与新增路由即可，已发出的转发消息自动平滑退化为可点击的站内友好链接。

## 一次性部署迁移

无（不涉及数据库表结构变更或历史数据迁移）。

## Runbook for Reviewer

1. 使用 `./scripts/e2e-up.sh --profile daily`（或独立隔离 IM 服务）启动隔离测试环境，准备至少 2 个真人账号（成员 A、成员 B）、1 个公开群（A、B 均可见）、1 个私密群或 A 的私聊（B 不在其中）及 1 个 Global Agent / PA 会话。
2. **Web / Desktop（1280 宽屏 + 390 窄屏）**：
   - A 在公开群主消息与话题回复分别执行「复制链接」与「转发」（含附言与空附言）至另一会话，核对卡片展示、附件缩略图、点击回跳高亮、会话列表预览友好占位、以及复制整条消息保留完整附言与真实 URL。
   - A 从私密群/私聊触发「转发」，核对权限提示文案；转发到 A 与 B 共同会话后，切换 B 账号登录核对受限占位卡片与零信息泄露；把 B 从原群移除或将公开群改为私密后核对原展开卡片降级。
   - 验证系统通知、凭据卡片无复制链接/转发入口，验证无正文但有附件的消息可正常显示入口；验证多链接上限（>3）、嵌套引用不递归、代码/具名链接不误展开、转发失败后修改附言重试不报冲突。
3. **iOS 模拟器**：在独立模拟器和同一隔离 IM 上复现上述主消息/话题复制链接、原生转发 Sheet（含搜索、非公开源提示、失败保留草稿）、有权卡片展开与跨会话点击回跳、以及无权降级。
4. **Agent 侧核对**：将公开群消息转发给有权 PA/Agent，核对消息正文含附言与规范链接且 Agent 可按既有权限读取；将无权私密群消息链接发给 Agent，核对 Agent 无法越权读取。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 服务端引用预览接口、预览净化、共享契约与解析向量 | Gate 2 | 串行前置 | `packages/product-contracts`、`src/IM/shared`、`apps/im-server`、`scripts/generate-client-contracts.ts` | `im-http-routes.ts` / `resolveMessagePreviews` 契约与 `GeneratedContracts.swift` / `NativeHTTPValidation.js` 同步、共享解析向量定稿、服务端截断前预览净化与权限/零泄露/外部头像/交互摘要/系统消息与 `credential_requests` 过滤/批量边界测试全绿 |
| M2 | Web / Desktop 复制链接、转发弹窗与引用卡片 | M1 | 并行组 A | `src/IM/frontend/src` | 共享向量单测、前端组件与集成测试全绿（含 `serializeMessageBody` 复制保真、附件-only 消息操作栏、事件撤权失效与幂等键重建），1280/390 真实场景验通 |
| M3 | iOS 原生复制链接、转发 Sheet 与引用卡片 | M1 | 并行组 A | `src/IM/ios/NanoIM` | 新增 `IMHTTPBody`/`IMHTTPReply` 并重跑 `generate-client-contracts.ts` 生成 `chatResolveMessagePreviews`、Swift 共享向量单测与原生测试全绿（含 `openURL` 跨会话回跳、事件撤权与切号清缓存），模拟器真实旅程验通 |
