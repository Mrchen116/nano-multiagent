# feat-1011: 消息划词引用与附件精准锚点批注 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- `packages/product-contracts/src/chat.ts`、`packages/product-contracts/src/im-chat-http.ts`：定义局部引用摘录 `quoted_text`、封闭 5 类附件锚点 `AttachmentAnnotationAnchor` / `AttachmentAnnotationRef`、Agent 格式化辅助 `formatAttachmentAnnotationForAgent`，以及只读查询端点 `chatHttp.listAttachmentAnnotations`。
- `apps/im-server/src/schema.sql`、`db.ts`、`messaging.ts`、`message-records.ts`、`message-attempts.ts`、`work.ts`、`server.ts`：扩展 `messages.attachment_annotation_json` 列（含既有库幂等 `ALTER TABLE`）、校验 `reply_quoted_text` 与 `attachment_annotation`、在 `POST /im/v1/conversations/:conversation_id/messages` 写入与投影、新增 `GET /im/v1/conversations/:conversation_id/messages/:message_id/attachment-annotations` 过滤查询，以及在 `read_messages` 中返回完整结构化上下文。
- `packages/personal-assistant/src/single-thread.ts`、`inbox.ts`、`global-agent.ts`：确保 Single-Thread 入站提示词、Global 收件箱与委派线程 worker 均清晰呈现局部引用摘录（`quoted_text`）与附件锚点批注（文件名 + 精确锚点 + 摘录 + 意见）。
- `src/IM/frontend/src/features/chat/`：
  - 普通消息划词浮窗（`message-selection-shortcut.tsx`、`message-selection-utils.ts`）与移动端底部划词抽屉（`message-select-text-drawer.tsx`），接入 `message-pane.tsx`、`thread-column.tsx` 与 `chat-composer.tsx`；
  - 右侧附件锚点批注模块（`artifacts/attachment-annotations.ts`、`artifacts/attachment-annotations-panel.tsx`、`artifacts/html-region-overlay.tsx`），接入 `artifacts/artifact-context.tsx`、`artifacts/artifact-content-view.tsx`、`artifacts/markdown-artifact-view.tsx`、`artifacts/artifact-panel.tsx`、`artifacts/artifact-panel.css` 与 `thread-column.tsx`。

### 既有约束

- 遵循 [SPEC.md](../../../SPEC.md) 分层边界：`apps/im-server`、`src/IM/frontend`、`packages/personal-assistant` 仅通过 `@nano/product-contracts` 共享契约，前端不导入 `@deepseek-ai/*`。
- 保持 HTML 预览沙箱安全边界：`sandbox="allow-scripts"`（无 `allow-same-origin`），HTML 区域框选必须由父页覆盖层完成，不得放宽 iframe 沙箱或 CSP。
- 不改动已归档的 PR #797（`unit/feat-1010-artifact-viewer`）提交历史；本分支基于 `origin/unit/feat-1010-artifact-viewer` 堆叠开发。
- 所有新增测试文件控制在 400 行软上限内（`tests/contract/test_test_naming_and_size_contract.py`）。

### 可复用能力

- **复用既有 `reply_to_json` 与点击回跳**：`messages.reply_to_json` 已存冻结 JSON 快照且在时间线/话题/WS 全链路透传；直接向 `ChatReplyReference` 增加可选字段 `quoted_text?: string` 无需新增表或破坏性迁移。
- **复用既有隐式 Thread 创建与投递链**：`POST /im/v1/conversations/:conversation_id/messages` 传入 `thread_root_message_id` 已自动创建话题、更新 `thread_follows`、计入未读、触发 WS `message.created` 与 Agent 唤醒。
- **复用既有 `ArtifactWorkspaceContext` 与 Thread 侧栏并列布局**（`feat-1010`）：在 `ArtifactWorkspaceContext` 上新增可选 `pendingJump` 状态与 `openAttachmentAtAnchor(...)` 方法即可实现话题徽章一键打开右侧附件并精准定位。

### 相关历史

- `docs/changes/archive/feat-1010-artifact-viewer/`：建立了右侧并行 Artifact 工作台、Thread 桌面内联并列模式与移动端单文件预览 Sheet，本 unit 在其上增量扩展附件精准批注能力。

## 架构总览

```mermaid
flowchart LR
  subgraph Web["Web / Desktop WebView (src/IM/frontend)"]
    Sel["MessageSelectionShortcut &<br/>Mobile SelectTextDrawer"] -->|Plan A: 当前栏 setReplyTo(quoted_text)| Comp["Main / Thread Composer"]
    Art["ArtifactContentView<br/>(Lines / MD / CSV / HTML Overlay / Media)"] -->|捕获 Anchor| AnnPanel["AttachmentAnnotationsPanel"]
    ThreadCol["ThreadColumn<br/>(re: file · anchor 徽章)"] -->|openAttachmentAtAnchor| Art
  end

  Comp -->|POST /messages<br/>reply_to_message_id + reply_quoted_text| IM["apps/im-server"]
  AnnPanel -->|POST /messages<br/>thread_root_message_id + attachment_annotation| IM
  AnnPanel -->|GET /messages/:mid/attachment-annotations| IM

  IM -->|WS message.created / thread| Web
  IM -->|Relay / Inbox / read_messages| PA["packages/personal-assistant<br/>(Single-Thread + Global + Worker)"]
```

- **普通消息局部引用**：在既有 `reply_to` 机制上增加可选 `reply_quoted_text` / `reply_to.quoted_text`，保持单条消息回复语义、权限与跳转不变，严格按方案 A 路由至当前所在栏输入框。
- **附件锚点批注**：批注本质是宿主消息 Thread 中的一条普通回复 + 经服务端校验冻结的 `attachment_annotation_json`；读侧提供按 `(message_id, attachment_url)` 过滤的只读端点并结合现有 WS `message.created` 实时更新。

## 关键决策

1. **局部引用扩展既有 `reply_to` 契约，而非在消息正文混写私有 Markdown 语法**
   - 理由：Crewden 已有完整的 `reply_to_message_id` 校验、冻结快照、气泡点击回跳、Agent 唤醒与 `projectChatReplyContext`；增加可选 `reply_quoted_text` → `reply_to.quoted_text` 可零迁移复用全套权限、幂等与跳转链路，且正文保持干净不污染。
   - 拒绝备选：类似 Raft 的 `> excerpt\n> msg=<id>` 正文内联解析——在 Crewden 中会与现有 `reply_to` 形成两套并行引用机制并增加伪造校验负担。
   - 风险：旧客户端（如 iOS）不识别 `quoted_text` 时仍平滑回退显示整条 `reply_to.content`，零破坏。

2. **附件批注直接落表在 `messages.attachment_annotation_json`，写入复用 `POST /messages`，读侧提供专用过滤端点**
   - 理由：复用单条消息写入通道即可 100% 继承幂等键、话题自动建链、参与者关注、`thread_deliveries` 未读、WS 广播与 Agent 唤醒；同时新增 `GET /im/v1/conversations/:cid/messages/:mid/attachment-annotations?attachment_url=...` 避免话题 reply 超过分页时漏拉早期批注。
   - 拒绝备选：另建独立评论表与评论接口——违背「复用原消息 Thread、不造孤岛」原则，且会复制一套通知/WS/Agent 唤醒逻辑。
   - 风险：需在服务端严格校验 `attachment_message_id` 属于同一会话、`attachment_url` 确为该消息附件、以及 `thread_root_message_id` 必须严格等于该消息自身（根消息）或其所属 `thread_root_id`（话题内回复），杜绝嵌套话题或跨消息伪造。

3. **HTML 区域批注采用父页透明框选层与高亮层，零放宽 iframe `sandbox="allow-scripts"`**
   - 理由：`/artifact-sandbox.html` 无 `allow-same-origin`；父页在「框选批注」开启时在 iframe 容器上叠加透明 `cursor: crosshair` 覆盖层采集 `(x, y, w, h, viewport_width, document_width, document_height)`，跳转时在对应坐标短暂绘制紫色高亮框，既直观又完全不触碰沙箱边界。
   - 拒绝备选：向 iframe 注入 DOM picker 协议（类 Raft `porthole`）——本轮明确不做 `porthole` 且跨源文档结构复杂。

4. **附件批注自动寻址附件作者 Agent，确保 Agent 被唤醒并获得结构化锚点前缀**
   - 理由：当用户对 Agent 发出的附件添加批注时，若未显式 `@Agent`，服务端根据附件宿主消息发送者为 Agent 自动将其纳入话题关注并触发寻址唤醒；Agent 读取上下文（Single-Thread、Global Inbox、委派 Worker 与 `read_messages`）统一经 `formatAttachmentAnnotationForAgent` 呈现 `[Attachment annotation on \`file\` · <anchor>]` + 摘录 + 正文。

## 接口与数据流

### 1. 共享契约增量（`packages/product-contracts`）

- `ChatReplyReference` 增加可选字段：`quoted_text?: string`（最大 1200 字符）。
- `chatHttp.createMessage.body` 增加：
  - `reply_quoted_text?: string`（仅在提供 `reply_to_message_id` 时有效，trim 后截断/校验 `<= 1200`）；
  - `attachment_annotation?: AttachmentAnnotationInput`（封闭 5 类锚点：`lines`、`md-section`、`csv-rows`、`html-region`、`media-timestamp`；`quote <= 400` 字符；JSON `<= 4096` 字节）。
- `ChatMessage` 增加可选字段：`attachment_annotation?: AttachmentAnnotationRef`。
- 新增只读端点 `chatHttp.listAttachmentAnnotations`：
  - `GET /im/v1/conversations/:conversation_id/messages/:message_id/attachment-annotations?attachment_url=<encoded>`
  - 响应：`{ thread_root_message_id: string, items: ChatMessage[] }`（仅返回属于该会话该附件且带 `attachment_annotation` 的话题消息，按时间正序返回）。

### 2. 核心写读时序

```mermaid
sequenceDiagram
  participant U as 用户 (Web/Desktop)
  participant Art as ArtifactPanel
  participant IM as apps/im-server
  participant PA as Personal Assistant / Agent

  U->>Art: 在代码选行 L12-18 并提交批注
  Art->>IM: POST /im/v1/conversations/:cid/messages<br/>{thread_root_message_id, content, attachment_annotation}
  IM->>IM: 校验会话权限 + 附件归属 + 锚点白名单 + 隐式建 Thread
  IM-->>Art: 201 ChatMessage (含冻结 attachment_annotation)
  IM-->>U: WS message.created (刷新 ThreadColumn 与 ArtifactPanel)
  IM->>PA: 派发话题消息（含 attachment_annotation）
  PA->>PA: formatAttachmentAnnotationForAgent 注入文件名/锚点/摘录/意见
```

### 3. Agent Context 影响说明

- **Consumer**：Single-Thread 模式主 Agent（`single-thread.ts`）、Global 模式主 Agent 收件箱（`inbox.ts`）、Global 委派线程 Worker（`global-agent.ts`）、以及调用 `read_messages` 查看历史的任意 Agent（`apps/im-server/src/work.ts`）。
- **Context Lifecycle**：仅在消息本身包含 `reply_to.quoted_text` 或 `attachment_annotation` 时注入对应片段；不包含该字段的普通消息零额外 token。
- **Before / After**：
  - *Before（局部引用）*：Agent 仅看到原消息前 1200 字整段，无法分辨用户具体指哪一句。
  - *After（局部引用）*：`projectChatReplyContext` 优先输出 `quoted_text`（标注为 `Quoted excerpt`），保留原消息 ID 供按需 `read_messages`。
  - *Before（附件批注）*：无结构化锚点；用户只能手工在聊天里描述“第几行/第几分几秒”。
  - *After（附件批注）*：Agent 在消息正文前直接看到 `[Attachment annotation on \`metrics.csv\` · Rows 3–5]` + `> 摘录` + 用户批注意见，并在 `inbox` / `read_messages` JSON 中同时保留结构化 `attachment_annotation` 对象。
- **Validation**：新增单元/契约测试覆盖 Single-Thread、Global Inbox、Worker 与 `read_messages` 投影输出，并在审查阶段执行独立 `agent-context-review`。

## 五端对齐矩阵

| 平台 | 处置方式 | 同步范围与验证投影 |
|---|---|---|
| `Web` | `native-sync` | `src/IM/frontend/src/features/chat/` 实现划词浮窗、移动端抽屉、5 类附件锚点捕获/定位/批注面板与话题回跳徽章；通过 Vitest 单测与真实 Chromium 隔离 E2E 验证。 |
| `Desktop (macOS)` | `shared` | 主窗口 WebView 直接复用 `src/IM/frontend` 构建产物，零原生宿主变更；继承 Web 全部划词引用与附件锚点批注能力。 |
| `Desktop (Windows)` | `shared` | 同上，主窗口 WebView 共享 `src/IM/frontend` 构建产物，无 Windows 专属宿主差异。 |
| `iOS` | `platform-exempt` | 原生 SwiftUI 客户端非 WebView 复用；新增的 `reply_to.quoted_text` 与 `attachment_annotation` 均为可选增量字段，iOS 解码安全忽略并保持既有整条引用与话题回复渲染不回归，后续按原生交互单独排期。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `packages/personal-assistant` 同步更新 Single-Thread、Global Inbox 与委派线程 Worker 对 `reply_to.quoted_text` 和 `attachment_annotation` 的上下文投影与话题唤醒，并通过单测覆盖。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1（代码 + 契约 + Agent Context 独立审查） | 协议字段校验、防伪边界（跨消息/跨附件/嵌套话题/沙箱隔离）、单测完整性、delta-spec 一致性，以及 Agent 在 Single-Thread / Global Inbox / `read_messages` 中看到的局部引用与附件锚点上下文是否清晰无歧义 | `change-code-review` + `agent-context-review`（合并派发，M1 完成后） | 审阅 `origin/unit/feat-1010-artifact-viewer..HEAD` 完整 diff、执行契约/前端/IM/PA 单测、核查 `formatAttachmentAnnotationForAgent` 与 `projectChatReplyContext` 实测输出 |
| 编组 2（前端体验 + 真实产品旅程独立审查） | 桌面划词浮窗定位与边界保护、方案 A 路由（主聊天 vs Thread）、移动端划词抽屉防冲突、5 类附件（Code/MD/CSV/HTML/Media）批注建话题与过滤列表、点击定位高亮及话题 `re: 文件名 · 锚点` 双向回跳是否真实可用且体验自然 | `frontend-experience-review` + `product-journey-review`（合并派发，共享隔离 E2E 活栈） | 在隔离 worktree E2E 实栈（`./scripts/e2e-up.sh`）通过真实 Chromium 操作全部桌面与移动端（`390×844`）场景并目视审查截图与交互 |

**关键旅程录屏**：适用。在最终受审版本的隔离 E2E 现场按 `journey-recording.md` 录制 2 段原速（×1）带红点指针的 H.264 MP4 与关键帧总览图，存档于 `~/.cache/nano-evidence/journeys/feat-1011/`：
1. `01-selection-quote-desktop-and-mobile.mp4`（`1360×860` 主聊天 & 话题划词浮窗 `Copy | Quote`、方案 A 路由、发送与点击跳回 + `390×844` 移动端底部划词引用抽屉）；
2. `02-attachment-anchored-annotations.mp4`（`1360×860` 代码行号 / Markdown 章节 / CSV 行 / HTML 区域框选 / 视频时间戳批注、自动建话题、右侧仅本附件列表定位高亮，以及话题 `re: 文件名 · 锚点` 徽章双向回跳）。

## 契约层增量 (delta-spec)

- **IM 消息与话题契约**（`docs/specs/im/conversations-messages.md`）：增补 `reply_to.quoted_text` 局部引用快照与 `attachment_annotation` 五类封闭锚点校验、复用宿主消息 Thread 写入及按附件过滤查询契约。
- **Web Chat UX 契约**（`docs/specs/im/web-chat-ux.md` + `docs/specs/im/spec.md` 计数更新）：新增 Requirement 覆盖桌面主聊天/话题划词浮窗、移动端划词抽屉、右侧附件五类锚点批注、仅本附件批注列表与话题双向跳转徽章。
- **Gateway 路由与上下文交付契约**（`docs/specs/gateway/routing-delivery.md`）：增补局部引用摘录与附件锚点批注在 Agent 入站上下文及收件箱中的透传与自动寻址保证。

## 风险与回退

- **HTML 框选坐标偏移风险**：iframe 内部滚动或窗口缩放后，绝对像素坐标可能与视觉位置略有偏差。缓解：存储 `(x, y, w, h, viewport_width, document_width, document_height)`，高亮渲染时按当前容器宽度等比缩放，确保不同面板宽度下框选位置保持准确。
- **选词事件与现有点击/长按冲突风险**：在桌面端排除交互控件与引用预览块、对常规拖选加 80ms 防抖、三击立即响应；移动端禁用浮条改走显式「划词引用」抽屉，零干扰系统原生选词。
- **回退方案**：所有新增协议字段均为可选字段、DB 列允许 `NULL`；回滚 PR 即可安全还原，不影响既有消息与话题读取。

## 一次性部署迁移

无。`apps/im-server/src/db.ts` 在启动建表/检查时以幂等 `ALTER TABLE messages ADD COLUMN attachment_annotation_json TEXT` 自动补齐历史 SQLite 库列。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM Server + Gateway） | `cd /Users/czj/Repos/nano-multiagent/.worktrees/feat-1011-quote-and-attachment-annotations && ./scripts/e2e-down.sh` | `cd /Users/czj/Repos/nano-multiagent/.worktrees/feat-1011-quote-and-attachment-annotations && ./scripts/e2e-up.sh` | `source .e2e-ports.env && curl -fsS "$IM_URL/healthz"` |

**Review 驱动方式**：编组 1 基于分支 diff 与全套自动化单测/契约校验复核代码与 Agent Context；编组 2 直接访问隔离 E2E 栈的 `$IM_URL`（测试账号 `nano / nano1234`），在真实 Chromium 下验证桌面与移动端完整旅程并复核截图。

**验收前置**：无外部云账号依赖；本机已安装 Node 24/25、pnpm、Python 3、Playwright Chromium 与 ffmpeg。

## Milestones

| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| `M1` | 无 | `G1` | `packages/product-contracts`、`apps/im-server`、`packages/personal-assistant`、`src/IM/frontend/src/features/chat/` | `[reviewer]` 桌面主聊天与话题划词浮窗及移动端划词抽屉均按方案 A 路由并支持局部引用回跳；右侧代码/MD/CSV/HTML/音视频五类附件均可发起精准锚点批注并复用原消息 Thread 双向定位；Agent 读取上下文清晰呈现文件名、锚点与摘录。<br>`[worker]` 契约生成与 inventory 通过，IM/PA/前端单测全绿（新增测试文件均 `<= 400` 行），前端构建与真实 Chromium E2E 校验全绿并交付 2 段原速 H.264 MP4 录屏。 |
