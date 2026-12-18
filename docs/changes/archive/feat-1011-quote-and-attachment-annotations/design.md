# feat-1011: 消息划词引用与附件精准锚点批注 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **共享契约与代码生成（`packages/product-contracts` + `scripts/generate-client-contracts.ts`）**：
  - `packages/product-contracts/src/chat.ts`：扩展 `ChatReplyReference`（新增 `quoted_text?: string`）、`projectChatReplyContext`（兼容 `text` 并新增 `quoted_text` / `is_partial_quote` 标识）、新增封闭 5 类 `AttachmentAnnotationAnchor`、`AttachmentAnnotationInput`、`AttachmentAnnotationRef`、`ChatMessage.attachment_annotation`、`formatAttachmentAnnotationForAgent` 与锚点校验/标准化工具。
  - `packages/product-contracts/src/im-http-routes.ts`、`im-http-query.ts`、`im-chat-http.ts`、`index.ts`：
    - 登记新只读路由 `GET /im/v1/conversations/:conversation_id/messages/:message_id/attachment-annotations` 及其必填查询参数 `attachment_url`（避免 `server.ts` `validateImQuery` 400 拒绝）；
    - 更新 `chatHttp.createMessage.body`（新增 `reply_quoted_text`、`attachment_annotation`）、`message` 响应 schema（`reply_to.quoted_text`、`attachment_annotation`）、`relayMessage.pick(...)` 白名单、`chatRelayHttp.thread` 与 `RelayInput['message']`；
    - 运行 `tsx scripts/generate-client-contracts.ts` 同步生成客户端契约产物（`GeneratedContracts.swift` / `NativeHTTPValidation.js`）确保 `pnpm run check:client-contracts` 通过。
- **IM 中心服务端（`apps/im-server/src/`）**：
  - `schema.sql`、`db.ts`：在 `messages` 表新增可空列 `attachment_annotation_json TEXT` 及索引，并通过既有 `db.ts` 幂等 `addColumn("messages", "attachment_annotation_json", "TEXT")` 自动补齐存量 SQLite 库。
  - `message-input.ts`、`message-attempts.ts`：将 `reply_quoted_text` 与 `attachment_annotation` 纳入 `commonMessageFields` 输入解析与 `messageAttemptPayload` 幂等载荷指纹（同 `Idempotency-Key` 不同摘录或锚点返回 `409 message_attempt_conflict`）。
  - `messaging.ts`、`threads.ts`、`personal-agent.ts`、`message-records.ts`、`work.ts`、`server.ts`：
    - 校验并冻结 `reply_to.quoted_text` 与 `attachment_annotation`（派生权威 `file_name` / `content_type`、验证同会话与宿主附件存在性、拒绝外部影子会话与 `interaction_reply` 组合、验证 `thread_root_message_id` 合法性防嵌套话题）；
    - 在 `message-records.ts` 的 `insert`、`projectMessage` 与 `loadHistory(..., summary=true)` 显式 `SELECT` 补入 `attachment_annotation_json`；
    - 在 `threads.ts`（`recordThreadDelivery`）、`messaging.ts`（`dispatchMessageRelays` / `deliveryFacts`）与 `personal-agent.ts`（`sourceFacts` / `addressedAgents`）中将附件宿主消息作者纳入 `named` / 自动寻址与话题重新激活（严格遵守既有 `team` / `project` / `owner_only` 协作范围过滤）；
    - 注册 `GET /im/v1/conversations/:conversation_id/messages/:message_id/attachment-annotations` 路由，并在 `work.ts`（`read_messages`）透传结构化 `reply_to` 与 `attachment_annotation`。
- **模型上下文与助手路由（`packages/personal-assistant/src/`）**：
  - `tool-references.ts`：`projectMessageRecord` 对 `attachment_annotation.attachment_message_id` 执行 `messageRef` 8 字符短 ID 压缩，并通过 `attachmentRef` 附加 `attachment_id`（便于模型直接调用 `download_attachment` 读取源文件）。
  - `single-thread.ts`、`inbox.ts`、`global-agent.ts`：Single-Thread 入站提示词、Global 收件箱、委派线程 Worker 以及 `global-agent.ts` 的 PA 观察消息白名单（`obsInput.message`）统一透传并格式化 `reply_to.quoted_text` 与 `attachment_annotation`。
- **Web / Desktop 共享前端（`src/IM/frontend/src/features/chat/`）**：
  - 局部划词引用：`message-selection-shortcut.tsx`（统一承载桌面悬浮 `Copy | Quote` 浮窗与移动端贴合输入框顶部的原位选中操作条）、`message-selection-utils.ts`，并更新 `message-actions.tsx`（消息正文内长按让位给系统原生选词，选区变化自动取消挂起长按）、`chat-types.ts`、`chat-api.ts`、`composer-draft-store.ts`（`quoted_text` 纳入相等比较与 `revision` 更新）、`optimistic-send-store.ts`、`send-attempt-store.ts`、`chat-workspace-page.tsx`、`chat-composer.tsx`、`message-pane.tsx`、`thread-column.tsx`。
  - 附件精准锚点批注：`artifacts/attachment-annotations.ts`、`artifacts/attachment-annotations-panel.tsx`、`artifacts/html-region-overlay.tsx`，更新 `attachments/{attachment-chip,attachment-link,message-video}.tsx`、`components/message-image.tsx`（透传 `messageId`）、`artifacts/{artifact-context,artifact-content-view,markdown-artifact-view,artifact-panel,artifact-panel.css}` 与 `thread-column.tsx`（`re: 文件名 · 锚点` 双向跳转徽章）。

### 既有约束

- 遵循 [SPEC.md](../../../SPEC.md) 分层边界：`apps/im-server`、`src/IM/frontend`、`packages/personal-assistant` 仅通过 `@nano/product-contracts` 共享契约，前端不导入 `@deepseek-ai/*`。
- 保持 HTML 预览沙箱安全边界：`sandbox="allow-scripts"`（无 `allow-same-origin`），HTML 区域框选坐标系严格使用父页覆盖层视口坐标，不跨源访问 iframe DOM，也不放宽 CSP。
- 保留桌面端浏览器原生复制（`Cmd/Ctrl+C`）与选区右键菜单能力（符合 `web-chat-ux.md` 既有条款），划词浮窗仅作为轻量非模态补充。
- 不改动已归档的 PR #797（`unit/feat-1010-artifact-viewer`）提交历史；本分支基于 `origin/unit/feat-1010-artifact-viewer` 堆叠开发。
- 所有新增测试文件控制在 400 行软上限内（`tests/contract/test_test_naming_and_size_contract.py`）。

### 可复用能力

- **复用既有 `reply_to_json` 与点击回跳**：`messages.reply_to_json` 已存冻结 JSON 快照且在时间线/话题/WS 全链路及 `forkConversation` 透传；直接向 `ChatReplyReference` 增加可选 `quoted_text?: string` 零迁移复用全套机制。
- **复用既有隐式 Thread 建链与投递链**：`POST /im/v1/conversations/:conversation_id/messages` 传入 `thread_root_message_id` 已自动建话题、更新关注与未读、广播 WS 与唤醒 Agent。
- **复用既有 `ArtifactWorkspaceContext`、Thread 桌面并列布局与 `db.ts` 幂等加列**：在 `ArtifactWorkspaceContext` 增加 `openAttachmentAtAnchor(...)` 与 `pendingJump`，并在标签去重命中时自动回填新传入的 `messageId`（必要时从 `inventory` 反查补齐）。

### 相关历史

- `docs/changes/archive/feat-1010-artifact-viewer/`：建立了右侧并行 Artifact 工作台、Thread 桌面内联并列与移动端单文件预览 Sheet，本 unit 在其上增量扩展消息划词局部引用与附件锚点批注。

## 架构总览

```mermaid
flowchart LR
  subgraph Web["Web / Desktop WebView (src/IM/frontend)"]
    Sel["MessageSelectionShortcut<br/>(Desktop Pill & Mobile Composer Bar)"] -->|Plan A: 当前栏 setReplyTo(quoted_text)| Comp["Main / Thread Composer<br/>+ Draft/Optimistic/Retry Store"]
    Art["ArtifactContentView<br/>(Lines / MD / CSV / HTML Overlay / Media)"] -->|捕获 5 类封闭 Anchor| AnnPanel["AttachmentAnnotationsPanel"]
    ThreadCol["ThreadColumn<br/>(re: file · anchor 跳转徽章)"] -->|openAttachmentAtAnchor| Art
  end

  Comp -->|POST /messages<br/>reply_to_message_id + reply_quoted_text| IM["apps/im-server"]
  AnnPanel -->|POST /messages<br/>thread_root_message_id + attachment_annotation| IM
  AnnPanel -->|GET /messages/:mid/attachment-annotations?attachment_url=...| IM

  IM -->|WS message.created / thread| Web
  IM -->|Relay / Inbox / PA Obs / read_messages| PA["packages/personal-assistant<br/>(ToolReferences + Single-Thread + Global + Worker)"]
```

## 关键决策

1. **局部引用扩展既有 `reply_to` 契约，并全链路透传至草稿、乐观发送与断网重试**
   - 理由：复用 `reply_to_message_id` 校验、冻结快照、气泡回跳、fork 保真与 Agent 唤醒，避免正文混写私有引用语法；同步更新 `composer-draft-store.ts`（`quoted_text` 纳入相等比较与 `revision` 递增）、`optimistic-send-store.ts` 与 `send-attempt-store.ts` 保证同消息改选摘录不冲突、弱网重试不丢摘录。
   - 拒绝备选：正文内联 `> ...\n> msg=<id>` 解析。
   - 风险：旧客户端（iOS）忽略 `quoted_text` 时自动回退展示 `reply_to.content`，零破坏。

2. **附件批注复用 `POST /messages` + `messages.attachment_annotation_json`，读侧新增按附件过滤的只读端点**
   - 理由：写侧 100% 复用既有消息幂等、隐式 Thread 建链、关注未读、WS 广播与 Agent 投递；读侧通过 `GET /im/v1/conversations/:conversation_id/messages/:message_id/attachment-annotations?attachment_url=...` 直接按 `(conversation_id, thread_root_id, normalized attachment_url)` 过滤返回，即使话题含数百条普通闲聊也能一次拉全本附件批注。
   - 拒绝备选：另建独立评论表与评论写接口（违背复用 Thread 原则并割裂通知与唤醒）。
   - 风险：外部影子会话（`external_source != null`）服务端禁建话题，且非 `im_attachment`（本地文件/代码块/桌面工作区文件）无 IM 宿主消息；前端在这些场景统一隐藏批注提交区，服务端同样显式 422 拒写。

3. **HTML 区域批注严格采用父页透明覆盖层视口坐标系，不跨源探测 iframe 文档尺寸**
   - 理由：`/artifact-sandbox.html` 运行于严格 `sandbox="allow-scripts"`（无 `allow-same-origin`），父页无法读取跨源 iframe 的 `documentWidth/documentHeight` 或内部滚动偏移。开启「框选批注」时在 iframe 容器正上方叠加透明 `cursor: crosshair` 覆盖层，采集 `(x, y, w, h, viewport_width, viewport_height)`（基于容器 CSS 像素并经有限正数校验），跳转高亮时按当前容器宽高与 `viewport_width / viewport_height` 等比映射绘制高亮框，100% 保持沙箱隔离与零协议耦合。
   - 拒绝备选：跨源读取 iframe DOM 或引入 Raft `porthole` 协议。
   - 风险：若用户在超长 HTML 页内自行滚动后再点旧批注，高亮框锚定在当时视口相对坐标位置；界面清晰标注为「框选区域」并支持在当前视口复现位置。

4. **附件批注自动寻址并重新激活宿主消息作者 Agent，且对模型暴露压缩短 ID 与 `attachment_id`**
   - 理由：不论附件位于主时间线根消息还是话题内某条回复、也不论宿主 Agent 此前是否取消关注该话题，提交 `attachment_annotation` 时由 `threads.ts`（`recordThreadDelivery`）、`messaging.ts`（`dispatchMessageRelays` / `deliveryFacts`）与 `personal-agent.ts`（`sourceFacts` / `addressedAgents`）统一将宿主消息作者纳入 `named` / 自动寻址（受既有 `team` / `project` / `owner_only` 范围约束）；模型侧经 `tool-references.ts` 压缩 `attachment_message_id` 为 8 字符短 ID 并附加 `attachment_id`，使 Agent 可直接 `download_attachment` 核对精确行号或段落。

5. **右侧面板清晰区分「引用到聊天/话题（Quote）」与「批注（Annotations）」**
   - 理由：工具栏保留既有「引用 / Quote」（把文件名或划选文字带入当前聊天/话题输入框），新增独立的「批注 (N) / Annotations (N)」开关与按格式触发的「批注 `L12–18` / `§ 章节` / `Rows 3–5` / `框选批注` / `批注 01:23`」入口，沉淀为原消息话题的结构化锚点回复，职责一目了然。

## 接口与数据流

### 1. 共享契约精确定义（`packages/product-contracts`）

#### A. 局部引用扩展（`chat.ts` / `im-chat-http.ts`）
- `ChatReplyReference` 新增可选字段：`quoted_text?: string`（最大 1200 字符）。
- `chatHttp.createMessage.body` 与 `message-input.ts` 新增：`reply_quoted_text?: string`（可选；若传入非空 `reply_quoted_text` 但未传 `reply_to_message_id`，服务端返回 `422`；若同时传 `interaction_reply`，维持 `422` 互斥）。
- `projectChatReplyContext(reply)` 返回形状保持向后兼容：
  - `text` 字段在存在非空 `reply.quoted_text` 时优先返回截断后的 `quoted_text`（否则回退为截断后的 `reply.content`），确保 `single-thread.ts`、`inbox.ts`、`global-agent.ts`、`work.ts` 既有消费方零破坏；
  - 同步新增可选布尔标记 `is_excerpt?: true`（当 `text` 来自 `quoted_text` 时为 `true`），供提示词格式化区分为 `Quoted excerpt from ...` vs `Quoted earlier message from ...`。

#### B. 封闭 5 类附件锚点与批注对象（`chat.ts` / `im-chat-http.ts`）
```ts
export type AttachmentAnnotationAnchor =
  | { kind: "lines"; start: number; end: number; quote?: string }
  | { kind: "md-section"; heading_id: string; heading_title: string; quote?: string }
  | { kind: "csv-rows"; start: number; end: number; quote?: string }
  | { kind: "html-region"; x: number; y: number; w: number; h: number; viewport_width: number; viewport_height: number; quote?: string }
  | { kind: "media-timestamp"; time_sec: number };

export interface AttachmentAnnotationInput {
  attachment_message_id: string;
  attachment_url: string;
  anchor?: AttachmentAnnotationAnchor;
}

export interface AttachmentAnnotationRef extends AttachmentAnnotationInput {
  /** 服务端从宿主消息权威附件记录派生并冻结，不信任客户端传值。 */
  file_name: string;
  content_type?: string;
}
```
- **严格校验与防伪规则（`apps/im-server/src/messaging.ts`）**：
  1. `attachment_annotation` 不可与 `interaction_reply` 同传（`422`）；外部影子会话（`external_source != null`）禁止提交（`422`）。
  2. `attachment_message_id` 必须存在于同一 `conversation_id` 且处于合法可见状态；`attachment_url` 按规范化 pathname 必须命中该宿主消息 `attachments` 中的真实条目，服务端直接从该条目冻结 `file_name` 与 `content_type`。
  3. 话题归属校验：若宿主消息本身为根消息（`thread_root_id IS NULL`），`thread_root_message_id` 必须等于 `attachment_message_id`（缺省时服务端校验要求一致或显式指定，前端始终显式传递）；若宿主消息已是话题内回复（`thread_root_id IS NOT NULL`），`thread_root_message_id` 必须等于该宿主消息的 `thread_root_id`（严禁话题内再建嵌套话题，不匹配返回 `422`）。
  4. 5 类锚点白名单重建（剥离任意未知字段；序列化 JSON `<= 4096` 字节；`quote` 裁剪至 `<= 400` 字符）：
     - `lines` / `csv-rows`：`start`、`end` 均为 `>= 1` 的正整数且 `end >= start`；
     - `md-section`：`heading_id`、`heading_title` 均非空字符串（各 `<= 200` 字符）；
     - `html-region`：`x`/`y` 为 `>= 0` 有限数，`w`/`h`/`viewport_width`/`viewport_height` 为 `> 0` 有限数，统一四舍五入并限制在 `<= 100_000`；
     - `media-timestamp`：`time_sec` 为 `>= 0` 有限数，服务端保留 3 位小数（毫秒精度）。
  5. `messageAttemptPayload`（`message-attempts.ts`）纳入 `reply_quoted_text` 与 `attachment_annotation` 参与 `Idempotency-Key` 冲突比对。

#### C. 路由登记与响应透传
- `packages/product-contracts/src/im-http-routes.ts` 新增：`GET /im/v1/conversations/:conversation_id/messages/:message_id/attachment-annotations`。
- `packages/product-contracts/src/im-http-query.ts` 为该路由登记查询白名单：`attachment_url: z.string().min(1)`。
- `packages/product-contracts/src/im-chat-http.ts`：
  - 新增 `chatHttp.listAttachmentAnnotations`（返回 `{ thread_root_message_id: string, items: ChatMessage[] }`）；
  - 更新 `message`、`relayMessage`（`.pick({...})` 纳入 `attachment_annotation`）、`chatRelayHttp.thread` 与 `packages/product-contracts/src/index.ts` `RelayInput['message']`。
- 运行 `tsx scripts/generate-client-contracts.ts` 同步生成客户端契约文件，确保 `pnpm run check:client-contracts` 与 `pnpm run inventory:contracts` 通过。

### 2. 前端 `messageId` 与草稿透传路径

- **所有 `im_attachment` 打开入口补齐 `messageId`**（`R1-W1`）：
  - `message-pane.tsx` 与 `thread-column.tsx` 向 `AttachmentChip`、`AttachmentLink`、`MessageVideo`、`MessageImage` 传入当前消息 `messageId`；
  - `artifact-context.tsx` 在 `openArtifact` 去重命中已有 tab 时，若旧 tab 缺 `messageId` 而新 source 携带 `messageId`，原地回填；若仍缺失则按规范化 URL 从 `inventory` 反查补齐；
  - `artifact-context.tsx` 同步记录 `conversationSupportsAnnotations`（仅原生非外部会话且 `source.kind === "im_attachment"` 且具备 `messageId` 时启用附件批注面板）。
- **局部引用草稿与发送全链路**（`R1-W2`）：
  - `composer-draft-store.ts`：`snapshotEqualsPersisted` 与 `editComposerDraft` 同时比较 `replyTo?.message_id` 与 `replyTo?.quoted_text ?? ""`，确保同消息改选摘录递增 `revision` 并同步跨标签页；
  - `chat-api.ts`、`chat-workspace-page.tsx`、`optimistic-send-store.ts`、`send-attempt-store.ts` 全链路透传 `reply_quoted_text`（对应 `replyTo.quoted_text`），保证乐观气泡、刷新恢复与失败重试均保留局部摘录。

### 3. Agent Context 影响说明

- **Consumer**：Single-Thread 模式主 Agent（`single-thread.ts`）、Global 模式主 Agent 收件箱（`inbox.ts`）、PA 观察通道（`global-agent.ts` L1227）、Global 委派线程 Worker（`global-agent.ts`）以及调用 `read_messages` 查历史的任意 Agent（`apps/im-server/src/work.ts`）。
- **Context Lifecycle**：仅在消息携带 `reply_to.quoted_text` 或 `attachment_annotation` 时注入对应上下文；普通消息零额外 token。本次不新增/修改 Agent 工具名与参数 schema，随包内置 Skills（`packages/personal-assistant/assets/skills/`）暂无需改动。
- **Before / After**：
  - *Before（局部引用）*：Agent 看到整条原消息前 1200 字，不知用户具体追问哪一句。
  - *After（局部引用）*：`projectChatReplyContext` 返回 `text = quoted_text` 且 `is_excerpt = true`，Single-Thread/Worker 标注 `Quoted excerpt from <name> (IM message ID <shortId>)`，保留短 ID 供按需 `read_messages`。
  - *Before（附件批注）*：无结构化锚点且话题内附件批注不唤醒非根消息作者。
  - *After（附件批注）*：
    1. 服务端自动寻址宿主消息作者 Agent（遵循既有范围过滤）；
    2. `tool-references.ts`（`projectMessageRecord`）将 `attachment_annotation.attachment_message_id` 压为 8 字符短 ID（`messageRef`）并附加 `attachment_id`（`attachmentRef`，供 `download_attachment` 直接取文件）；
    3. 经 `formatAttachmentAnnotationForAgent` 统一呈现：
       ```text
       [Attachment annotation on `panel-layout.ts` · L12–L18 (attachment_id=a_xxxxxx)]
       > const maxWidth = Math.max(MIN_WIDTH, rowWidth - MIN_CHAT);
       这里可以把最大宽度放宽一些
       ```
- **Validation**：新增单元测试覆盖 `projectChatReplyContext`、`formatAttachmentAnnotationForAgent`、`tool-references.ts`、`single-thread.ts`、`inbox.ts`、`global-agent.ts`（含 PA 观察透传）与 `work.ts`，并由独立 `agent-context-review` 核验。

## 五端对齐矩阵

| 平台 | 处置方式 | 同步范围与验证投影 |
|---|---|---|
| `Web` | `native-sync` | `src/IM/frontend/src/features/chat/` 实现桌面划词浮窗（移动网页静默）、局部引用草稿/重试透传、5 类附件 Raft 风格就地悬浮锚点批注输入卡、按本附件过滤批注列表与话题双向跳转徽章；通过 Vitest 单测与真实 Chromium 隔离 E2E 验证。 |
| `Desktop (macOS)` | `shared` | 主窗口 WebView 共享 `src/IM/frontend` 构建产物，无 `apps/desktop/` 原生宿主变更，完整继承 Web 能力。 |
| `Desktop (Windows)` | `shared` | 同上，主窗口 WebView 共享 `src/IM/frontend` 构建产物，无 Windows 专属宿主差异。 |
| `iOS` | `native-sync` | 局部划词引用在原生 SwiftUI/UIKit 客户端同步实现：`MarkdownView.swift`（`TaskTagUITextView` 实现 `UITextViewDelegate.textView(_:editMenuForTextIn:suggestedActions:)` 将 `引用` / `话题` 注入 Apple 系统原生编辑菜单）、`ChatModels.swift`（`ChatReply.quoted_text`）、`ChatAPI.swift`（`reply_quoted_text`）、`CachedThreadReply.swift`、`ChatMessageView.swift`、`ConversationView.swift` 与 `ThreadView.swift`，并通过 iOS 26.4 模拟器单元测试验收（右侧多栏 Artifact 附件批注因 iOS 无桌面并列工作台保持 `platform-exempt`）。 |
| `Node (macOS / Windows / Linux)` | `shared` | 模型上下文投影与短 ID 映射位于跨三系统共享包 `packages/personal-assistant/`（无 `apps/node/` 平台分支代码），跨 macOS / Windows / Linux 统一生效，由 `packages/personal-assistant` 单测覆盖。 |

> 备注（关键场景复核）：因本次触及 `packages/product-contracts/src/im-chat-http.ts`，`scripts/check_platform_parity.py` 会触发 `people` 关键场景校验；本改动不涉及联系人搜索与个人主页，收尾 `review.md` 按模板填报 `people/Web` 与 `people/iOS` 为 `retained` 并附对应回归测试路径。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1（代码 + 契约 + Agent Context 独立审查） | 路由/Query 登记、Zod/Relay/幂等指纹、5 类锚点校验与防伪、话题自动寻址与范围过滤、HTML 沙箱隔离、`ToolReferences` 短 ID 投影、PA 观察透传、Single-Thread/Global/`read_messages` 模型可见输出及最终 delta-spec 对齐 | `change-code-review` + `agent-context-review`（合并派发，M1 完成后） | 审阅 `origin/unit/feat-1010-artifact-viewer..HEAD` 完整 diff；核实 `check:client-contracts`、`inventory:contracts`、`docs_check.py`、`check_platform_parity.py` 及 IM/PA/前端单测；核实模型上下文投影与 `forkConversation` 回归实测输出 |
| 编组 2（前端体验 + 真实产品旅程独立审查） | 桌面划词浮窗定位与原生复制/右键共存、方案 A 路由（主聊天 vs 话题、不新开话题）、移动端 `< 768px` 原位原生划词与输入框顶部操作条、5 类附件（Code/MD/CSV/HTML/Media）批注建话题与仅本附件过滤列表、点击定位高亮以及话题 `re: 文件名 · 锚点` 双向回跳 | `frontend-experience-review` + `product-journey-review`（合并派发，共享隔离 E2E 活栈） | 在隔离 worktree E2E 实栈（`./scripts/e2e-up.sh`）使用真实 Chromium 覆盖 `1360×860` 桌面与 `390×844` 移动端全场景操作并目视核对截图 |

**关键旅程录屏**：适用。在最终受审版本的隔离 E2E 现场按 `journey-recording.md` 录制 2 段原速（×1）带红点指针的 H.264 MP4 与关键帧总览图，存档于 `~/.cache/nano-evidence/journeys/feat-1011/`：
1. `01-selection-quote-desktop-and-mobile.mp4`（`1360×860` 主聊天 & 话题划词浮窗 `Copy | Quote`、方案 A 路由、发送与点击跳回 + `390×844` 移动端原位原生划词与输入框顶部操作条）；
2. `02-attachment-anchored-annotations.mp4`（`1360×860` 代码行号 / Markdown 章节 / CSV 行 / HTML 区域框选 / 视频时间戳批注、自动建话题、右侧仅本附件列表定位高亮，以及话题 `re: 文件名 · 锚点` 徽章双向回跳）。

## 契约层增量 (delta-spec)

- **`docs/specs/im/conversations-messages.md`**：
  - `MODIFIED` 既有消息引用回复与话题投递条款：支持可选局部摘录 `reply_quoted_text` 冻结写入 `reply_to.quoted_text`（纳入幂等指纹与 `forkConversation` 保留）。
  - `ADDED` **`### Requirement: 聊天附件支持复用原消息话题的五类结构化锚点批注`**（`Conversations and Messages` 计数 `52 -> 53`，同步更新 `docs/specs/im/spec.md`）：定义 `lines` / `md-section` / `csv-rows` / `html-region` / `media-timestamp` 封闭校验、服务端权威派生文件名、自动建话题/复用宿主话题（禁止嵌套话题与外部影子会话拒写）、按附件过滤查询端点，以及遵守既有协作范围的宿主作者自动寻址。
- **`docs/specs/im/web-chat-ux.md`**：
  - `MODIFIED` **`### Requirement: Web IM 消息气泡支持复制与长按/右键菜单`** 与 **`### Requirement: Web IM 聊天支持右侧并行 Artifact 工作台与多格式文件查看`**：明确桌面划词浮窗为浏览器原生复制与右键菜单的轻量非模态补充（不拦截 `Cmd/Ctrl+C` 和选区右键菜单），移动端在原消息正文长按自动让位给系统原生选词，不在选区上方叠加冲突浮条，改为贴合输入框顶部的选中文字操作条；明确主聊天与话题的局部引用均按方案 A 路由至当前栏输入框并支持点击回跳；明确仅原生非外部会话的 IM 附件在右侧 Artifact 面板提供五类锚点批注、仅本附件批注列表与话题 `re: 文件名 · 锚点` 双向跳转。
  - `ADDED` **`### Requirement: Web 聊天与话题支持桌面划词浮窗局部引用与附件就地悬浮锚点批注`**（`Web Chat UX` 计数 `62 -> 63`，同步更新 `docs/specs/im/spec.md`）。
- **`docs/specs/im/ios-client.md`**：
  - `ADDED` **`### Requirement: iOS 原生聊天与话题支持消息原位划词并通过系统编辑菜单局部引用`**（`iOS Client` 计数 `46 -> 47`，同步更新 `docs/specs/im/spec.md`）。
- **`docs/specs/gateway/routing-delivery.md`**：
  - `MODIFIED` 既有入站话题/引用上下文投递条款（同步核对 `docs/specs/gateway/spec.md` 计数，如不新增独立 Requirement 则保持原计数不变）：明确局部引用摘录（`quoted_text` / `is_excerpt`）与附件锚点批注（含短 `attachment_message_id` 与 `attachment_id` 及 `[Attachment annotation on ...]` 摘要）透传至 Single-Thread、Global Inbox、PA 观察通道、委派线程 Worker 与 `read_messages`，且附件宿主作者自动寻址受既有协作范围约束。

## 风险与回退

- **HTML 框选坐标与滚动边界**：父页覆盖层在 `sandbox="allow-scripts"` 下基于容器视口坐标记录 `(x, y, w, h, viewport_width, viewport_height)`，高亮渲染按当前容器宽高比缩放；若长页面内部已滚动，高亮位置对应当时视口相对坐标，零沙箱放宽。
- **桌面与移动选区原生交互防冲突**：排除输入区、按钮/链接、引用预览块及跨消息选区；常规拖选 80ms 防抖、三击立即响应；不拦截右键菜单与 `Cmd/Ctrl+C`；移动端在消息正文长按直接让位给系统原生选区手柄，选区操作条固定贴合输入框顶部，完全避开系统选区上方浮条。
- **回退方案**：新增协议字段与 DB 列均可空且向后兼容，回滚本 PR 即可无损恢复至 `feat-1010` 基线。

## 一次性部署迁移

无。`apps/im-server/src/db.ts` 在启动初始化时以幂等 `addColumn("messages", "attachment_annotation_json", "TEXT")` 自动补齐存量 SQLite 数据库。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM Server + Gateway） | `cd /Users/czj/Repos/nano-multiagent/.worktrees/feat-1011-quote-and-attachment-annotations && ./scripts/e2e-down.sh` | `cd /Users/czj/Repos/nano-multiagent/.worktrees/feat-1011-quote-and-attachment-annotations && ./scripts/e2e-up.sh` | `source .e2e-ports.env && curl -fsS "$IM_URL/healthz"` |

**Review 驱动方式**：
1. **契约、文档与门禁核验（编组 1）**：
   - `pnpm run check:client-contracts`
   - `pnpm run inventory:contracts`
   - `python3 scripts/docs_check.py`
   - `python3 scripts/check_platform_parity.py --base origin/unit/feat-1010-artifact-viewer`
   - `GITHUB_BASE_REF=unit/feat-1010-artifact-viewer python3 -m pytest tests/contract/test_test_naming_and_size_contract.py -q`
   - `npx vitest run apps/im-server/tests/... packages/personal-assistant/tests/...` 与 `cd src/IM/frontend && npx vitest run --maxWorkers=4 && npm run build`
2. **真实产品与视觉旅程核验（编组 2）**：
   - 启动隔离 E2E 栈后使用测试账号 `nano / nano1234`（及配套种子脚本上传代码 `.ts`、Markdown `.md`、CSV `.csv`、HTML `.html` 与最小可播放 `.mp4`/`.wav` 五类样本至同一演示会话），在真实 Chromium 核验 `1360×860` 桌面与 `390×844` 移动端全场景及 Agent 上下文投影集成结果。

**验收前置**：无外部云账号依赖；本机已具备 Node、pnpm、Python 3、Playwright Chromium 与 ffmpeg。

## Milestones

| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| `M1` | 无 | `G1` | `packages/product-contracts`、`apps/im-server`、`packages/personal-assistant`、`src/IM/frontend/src/features/chat/` | `[reviewer]` 桌面主聊天与话题划词浮窗及移动端原位划词底部操作条按方案 A 路由并支持局部引用回跳、草稿不丢与重试保真；右侧代码/MD/CSV/HTML/音视频五类附件均可发起精准锚点批注并复用原消息话题双向定位（外部影子会话与非 IM 附件隐藏批注提交）；Agent 在 Single-Thread / Global Inbox / PA 观察 / `read_messages` 中清晰获得文件名、短 ID、`attachment_id`、锚点与摘录。<br>`[worker]` `check:client-contracts`、`inventory:contracts`、`docs_check.py`、`check_platform_parity.py` 与 400 行单测门禁全通过；IM/PA/前端单测与前端构建全绿；真实 Chromium 隔离 E2E 全绿并交付 2 段原速 H.264 MP4 录屏与关键帧总览。 |
