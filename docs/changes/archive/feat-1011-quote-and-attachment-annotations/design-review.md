# feat-1011 Design Review

## Round 1

- **Reviewer**: independent `change-design-reviewer` subagent
- **Target**: `docs/changes/feat-1011-quote-and-attachment-annotations/design.md`（对齐 `spec.md` v1；worktree `/Users/czj/Repos/nano-multiagent/.worktrees/feat-1011-quote-and-attachment-annotations`；Base `origin/unit/feat-1010-artifact-viewer` `38bc7445c`；Reviewed HEAD `01ec0344d8c033d58ca56c0bf12f905ceebb5fd7`）
- **review_mode**: `full`
- **mode_reason**: Gate 2 首次独立审查，全量核对需求覆盖、现状断言、真实代码装配落点、契约/路由/代码生成、HTML 沙箱隔离、Thread 自动寻址与 Agent Context 投影、五端对齐矩阵、审查安排、delta-spec、Runbook 与 Milestones。
- **started_at**: `2026-12-18T13:00:37+09:00`
- **completed_at**: `2026-12-18T13:08:11+09:00`
- **duration**: `7m 34s`

### Verdict

**Changes Requested** — `3 CRITICAL / 4 WARNING`

核心产品方向与高层架构合理：扩展既有 `reply_to` 契约承载 `quoted_text`（而非正文私有语法）、复用宿主消息 Thread 承载附件批注（而非另建孤立评论表）、坚持 HTML `sandbox="allow-scripts"` 零放宽边界，以及将 `agent-context-review` + `product-journey-review` + `frontend-experience-review` + `change-code-review` 完整纳入审查编组和录屏计划，均与仓库红线一致。但对照真实代码与 CI 门禁核实后，在 **HTTP 路由/查询登记与 Zod/Relay/幂等校验契约及 HTML 沙箱坐标可行性**、**话题内附件自动寻址唤醒 / PA 观察透传 / `ToolReferences` 短 ID 投影**、**五端对齐矩阵 `Node` 声明与 `check_platform_parity.py` 门禁冲突**，以及**前端 `im_attachment` 入口缺失 `messageId`、局部引用草稿比较/恢复链路、delta-spec 精确锚点与 Runbook 命令**上存在明确断口，需在 `design.md` 中修订闭环后再放行进入实施。

### Coverage 与证据

1. **需求覆盖与核心决策一致性**：
   - 已逐条对照 `spec.md`（L1–109）与 `design.md`（L1–168）：方案 A 路由（主聊天 → 主输入框、Thread 栏 → Thread 输入框、不自动新开 Thread）、移动端 `< 768px` 底部划词抽屉兜底、5 类封闭附件锚点（`lines`、`md-section`、`csv-rows`、`html-region`、`media-timestamp`）、复用原消息 Thread、右侧仅本附件批注列表与话题 `re: 文件名 · 锚点` 双向回跳、以及 Agent 上下文透传均已纳入方案主干。
   - **发现缺口**：HTML 区域坐标采集方案与 `sandbox="allow-scripts"` 矛盾（`R1-C1`）；非根消息附件或已取消关注话题的 Agent 自动寻址唤醒未闭合（`R1-C2`）；外部影子会话禁话题与非 IM 附件边界未界定（`R1-W1`）。
2. **真实代码库装配落点与契约核验**：
   - 已核实 `packages/product-contracts/src/{chat,im-chat-http,im-http-routes,im-http-query,im-operation-domains,im-chat-frames,index,native-http-validation}.ts`、`scripts/generate-client-contracts.ts`、`scripts/contract-inventory/{index,im-domains,im-invariants}.ts`。
   - 已核实 `apps/im-server/src/{schema.sql,db,messaging,message-records,message-input,message-attempts,threads,work,server,chat-http,personal-agent,personal-input-context,conversation-actions,html-preview-bridge}.ts`：确认 `db.ts:34-54` 支持幂等 `addColumn("messages", ...)`（故无需一次性部署迁移 `deployment-prompt.md`），确认 `server.ts:417-443` 与 `html-preview-bridge.ts:34-50` 的 HTML 沙箱 CSP 边界。
   - 已核实 `packages/personal-assistant/src/{single-thread,inbox,global-agent,attention,tool-references}.ts` 及 `packages/personal-assistant/assets/skills/`。
   - 已核实 `src/IM/frontend/src/features/chat/` 下的 `artifacts/{artifact-context,artifact-panel,artifact-content-view,artifact-types,artifact-inventory,markdown-artifact-view}.tsx/.ts`、`attachments/{attachment-chip,attachment-link,message-video,html-preview-frame,html-preview-bridge}.tsx/.ts`、`components/{composer-draft-store,chat-composer,message-pane,thread-column,message-image}.tsx/.ts`、`chat-api.ts`、`chat-workspace-page.tsx` 与 `optimistic-send-store.ts`。
   - **发现缺口**：见 `R1-C1`、`R1-C2`、`R1-W1`、`R1-W2`。
3. **五端对齐矩阵与 CI 门禁**：
   - 运行 `scripts/docs_check.py` 全量通过（262 maintained Markdown sources, 77 required routes），`parse_platform_parity_matrix` 解析 `design.md` `## 五端对齐矩阵` 5 行名称合法（`problems = []`）。
   - 使用 `scripts/check_platform_parity.py:evaluate_platform_parity` 对 `feat-1011` 规划修改文件实测模拟：确认 `Node (macOS / Windows / Linux)` 声明 `native-sync` 但不修改 `apps/node/` 会直接触发 `[NATIVE_SYNC_MISSING]` 阻断（`R1-C3`）；同时确认 `iOS` 声明 `platform-exempt` 合理（且重新生成 `GeneratedContracts.swift` 已被 `check_platform_parity.py:85-87` 排除，不触发 iOS 源码误报），并记录 `im-chat-http.ts` 触发 `people/Web`、`people/iOS` `retained` 表的提示（`R1-R1`）。
4. **审查安排、原型边界与关键旅程录屏**：
   - 审查安排（`design.md:127-136`）已覆盖 `change-code-review` + `agent-context-review`（编组 1）和 `frontend-experience-review` + `product-journey-review`（编组 2，隔离实栈真实 Chromium 桌面 + `390×844` 移动端），且规划 2 段原速（×1）带红点指针的 H.264 MP4 录屏存档于 `~/.cache/nano-evidence/journeys/feat-1011/`，与可见影响及 Agent Context 改动相称。
   - **原型边界判断**：本 unit 未生成 `prototype.html`；核心方案 A 路由与交互已由用户在前置分支会话明确拍板，且复用既有 `ArtifactPanel` / `ThreadColumn` / `ChatComposer` 视觉基线，不因无原型文件阻断，但已针对入口归属与视觉分工给出缺口/建议（`R1-W1`、`R1-R4`）。
5. **契约层增量 (delta-spec)、Runbook 与 Milestones**：
   - 已核对 `docs/specs/im/{spec,conversations-messages,web-chat-ux}.md` 与 `docs/specs/gateway/routing-delivery.md`，发现 delta-spec 缺少具体 `ADDED`/`MODIFIED` Requirement 锚点及 `spec.md` 计数说明（`R1-W3`）。
   - Runbook 启动/停栈/健康检查命令与 `scripts/e2e-up.sh` / `server.ts:679`（`/healthz`）一致，但缺失 `check:client-contracts` / `inventory:contracts` 门禁命令与 5 类附件测试样本准备说明（`R1-W4`）。
6. **架构与复用判断**：
   - 职责边界清晰，严格遵守 `SPEC.md`：契约归 `@nano/product-contracts`，持久化/校验/话题建链与过滤归 `apps/im-server`，模型上下文投影归 `packages/personal-assistant`，交互与渲染归 `src/IM/frontend`，不碰 DSH 运行时也不引入第二套评论表或第二套 Agent Loop。

### 历史问题闭环

无（Round 1 首审）。

### Issues

#### `R1-C1` [CRITICAL] 共享契约、HTTP 路由/查询登记、Zod/Relay/幂等校验存在多处断口，且 HTML 框选坐标字段与 iframe 沙箱红线冲突

- **位置**：`design.md` `## 现状分析`（L11–12）、`## 关键决策 #3`（L68–70）、`## 接口与数据流 §1`（L77–87）、`## 风险与回退`（L146）
- **证据**：
  1. **路由与 Query 白名单缺失**：`packages/product-contracts/src/im-chat-http.ts:212-215` 的 `endpoint()` 强校验 `url` 必须登记在 `packages/product-contracts/src/im-http-routes.ts`；`apps/im-server/src/server.ts:401-403` 在 `preHandler` 对已登记路由调用 `validateImQuery()`，而 `packages/product-contracts/src/im-http-query.ts:93-96` 对未登记条目默认返回 `noQuery`（任何 query 参数直接 `400 unknown query parameter`）。`design.md` 未列出 `im-http-routes.ts`、`im-http-query.ts`（需为 `GET /im/v1/conversations/:conversation_id/messages/:message_id/attachment-annotations` 声明 `attachment_url` 查询参数）以及需同步运行的 `scripts/generate-client-contracts.ts`（更新 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` 以通过 `pnpm run check:client-contracts`）。
  2. **Zod 响应/中继 schema、输入解析与幂等指纹断口**：
     - `packages/product-contracts/src/im-chat-http.ts:105` 的 `message.shape.reply_to` 未含 `quoted_text`，`message`（L102）与 `relayMessage`（L128，采用 `.pick({...})` 显式白名单）以及 `packages/product-contracts/src/index.ts:67-83` 的 `RelayInput['message']` 均未含 `attachment_annotation`；这些 schema 同时驱动 `apps/im-server/src/chat-http.ts:9`、`apps/im-server/src/messaging.ts:2032`（`chatRelayHttp.thread.response.parse`）、`apps/im-server/src/gateway.ts:177` 与 `apps/node/src/main.ts:891`（`decodeRelayInput`）。
     - `apps/im-server/src/message-input.ts:10`（`commonMessageFields = chatHttp.createMessage.body.pick(...)`）未提及纳入 `reply_quoted_text` 与 `attachment_annotation`。
     - `apps/im-server/src/message-attempts.ts:21-34`（`messageAttemptPayload` / `contentFields`）未明确将 `reply_quoted_text` 与 `attachment_annotation` 纳入幂等载荷指纹，同 `Idempotency-Key` 传入不同摘录或锚点时无法按既有语义返回 `409 message_attempt_conflict`。
     - `apps/im-server/src/message-records.ts:328-331` 的 `loadHistory(..., summary=true)` 使用显式列名 `SELECT`，需同步补入 `attachment_annotation_json`。
  3. **5 类锚点精确契约未收口，且 `html-region` 依赖了沙箱下不可读字段**：`design.md:79-83` 未写明 `AttachmentAnnotationInput` 与服务端冻结 `AttachmentAnnotationRef`（由服务端基于宿主消息附件记录派生 `attachment_file_name`，防客户端伪造）及 5 类锚点的精确字段与范围约束（例如 `lines`/`csv-rows` 正整数起止、`media-timestamp` 非负有限秒数、`md-section` 非空章节标题、`reply_quoted_text` 无 `reply_to_message_id` 时拒绝或忽略、`attachment_annotation` 与 `interaction_reply` 互斥规则）。尤其 `design.md:69, 146` 声称父页覆盖层直接采集 `(x, y, w, h, viewport_width, document_width, document_height)`，但在 `sandbox="allow-scripts"`（无 `allow-same-origin`）隔离下父页无法读取跨源 iframe 的 `documentElement.scrollWidth/scrollHeight` 或内部滚动偏移，只能读取父页覆盖层自身的视口宽高（`viewport_width`, `viewport_height`）；若要支持文档级尺寸/滚动感知，则必须明确复用既有 `html-preview-bridge.ts` 受控 `postMessage` 只读上报并经宿主校验，而不能声称仅靠父页透明层即可读取 `document_width/document_height`。
- **未修后果**：实现阶段无法通过 `typecheck`、`pnpm run check:client-contracts` 与 `pnpm run inventory:contracts`；新 GET 端点所有带 `?attachment_url=` 的请求均返回 400；幂等重试冲突漏检；HTML 框选坐标在无同源访问权下无法按设计实现。
- **修订要求**：
  - 补齐 `im-http-routes.ts`、`im-http-query.ts`、`im-chat-http.ts`（`message`/`reply_to`/`relayMessage`/`chatRelayHttp.thread`）、`index.ts`（`RelayInput`）、`generate-client-contracts.ts`、`message-input.ts`、`message-attempts.ts` 与 `message-records.ts` summary SQL 落点。
  - 给出 `AttachmentAnnotationInput`、`AttachmentAnnotationRef` 与 5 类封闭锚点的完整字段 schema、服务端派生/防伪规则及外部影子会话拒写语义。
  - 将 `html-region` 坐标方案修订为与 `sandbox="allow-scripts"` 严格自洽的设计（采用父页视口坐标系 `(x, y, w, h, viewport_width, viewport_height)` 或明确通过既有 `html-preview-bridge.ts` 做有界只读视口/滚动上报与宿主校验）。

#### `R1-C2` [CRITICAL] 附件批注的话题自动寻址唤醒、PA 观察透传与 Agent 短 ID 投影（`ToolReferences`）未闭合

- **位置**：`design.md` `## 现状分析`（L12–13）、`## 关键决策 #4`（L72–73）、`## 接口与数据流 §3`（L106–115）
- **证据**：
  1. **话题关注与自动寻址遗漏 `threads.ts` 与 `personal-agent.ts`**：
     - 实查 `apps/im-server/src/threads.ts:37-69`（`recordThreadDelivery`）：群话题中仅 `m.sender_user_id`、正文 `<mention>` 和 `m.reply_to_json` 发送者进入 `named`（触发首次关注或**重新激活**已取消关注），`m.root_author` 仅在首次创建时默认关注、不会在取消关注后重激活。
     - 当附件位于**话题内某条回复**（`spec.md:79` 明确覆盖主消息与话题回复的附件），或附件宿主 Agent 此前已取消关注该话题时，用户仅提交 `attachment_annotation` 而未显式 `@Agent` 或设置 `reply_to`，该 Agent 不会被写入/重激活 `thread_follows`。
     - 同样地，`apps/im-server/src/messaging.ts:1145, 1158, 1218`（`dispatchMessageRelays` / `deliveryFacts`）与 `apps/im-server/src/personal-agent.ts:195-199, 224-228`（`sourceFacts` / `addressedAgents`）均仅认 mentions / `interaction_reply` / `reply_to`，未把 `attachment_annotation` 对应的宿主消息作者 Agent 纳入 `mentioned_agent_ids` / `addressed_to_agent`（及 PA 观察/参与路由判定）。
  2. **PA 观察消息构造白名单会静默丢弃 `attachment_annotation`**：实查 `packages/personal-assistant/src/global-agent.ts:1227-1232`，PA 从 `pa.observations.read` 拼装 `obsInput.message` 时仅拷贝白名单字段（`reply_to`、`interactive`、`task_cards`、`system_notice` 等），未透传 `attachment_annotation`，会导致 PA 在观察通道完全丢失附件锚点上下文。
  3. **Agent 短 ID 投影（`ToolReferences`）与 `projectChatReplyContext` 返回形状未闭合**：
     - 实查 `packages/personal-assistant/src/tool-references.ts:34-35, 494-580`（`MAX_AGENT_ID_LENGTH = 8`、`projectMessageRecord`）：暴露给模型的工具返回（`inbox`、`read_messages`、`search_messages`、`worker.thread.read`）必须将所有长 `message_id` 压为 8 字符短 ID，并将受保护附件 `url` 映射为 `attachment_id: "a_xxxxxx"` 以便模型直接调用 `download_attachment`。`design.md:114` 要求在 `inbox` / `read_messages` JSON 中保留 `attachment_annotation` 对象，却未在 `tool-references.ts` 中对 `attachment_annotation.attachment_message_id` 做 `messageRef` 压缩或附加 `attachment_id`（`attachmentRef`）。
     - `design.md:112` 描述 `projectChatReplyContext` 优先输出 `quoted_text`（标注为 `Quoted excerpt`），但实查 `single-thread.ts:585-593`、`inbox.ts:1137`、`global-agent.ts:3211-3218` 与 `work.ts:651` 均直接读取 `projectChatReplyContext` 返回对象的 `text` 字段；未写明是否保留 `text` 兼容并附带 `quoted_text` / `is_partial_quote` 标识，容易破坏现有消费方与契约单测。
- **未修后果**：对「话题回复中的附件」或「已取关话题中的附件」发起批注时，目标 Agent 无法被唤醒；PA 观察丢失附件锚点；模型收到的 JSON 暴露原始 32 位 ID 且无法直接用短 `attachment_id` 下载对应文件查看精确行号。
- **修订要求**：
  - 在 `design.md` 明确补入 `apps/im-server/src/threads.ts`（`recordThreadDelivery` 将附件宿主作者加入 `named` 并遵守既有 `owner_only`/`project` 范围过滤）、`apps/im-server/src/messaging.ts`（`dispatchMessageRelays` / `deliveryFacts`）、`apps/im-server/src/personal-agent.ts`（`addressedAgents` / `sourceFacts`）、`packages/personal-assistant/src/global-agent.ts`（L1227 PA 观察透传 `attachment_annotation`）与 `packages/personal-assistant/src/tool-references.ts`（`projectMessageRecord` 投影 `attachment_annotation.attachment_message_id` 为短 ID 并附加 `attachment_id`）。
  - 明确 `projectChatReplyContext` 返回字段设计（如保留 `text` 为摘录优先、新增 `is_excerpt` / `quoted_text` 标记以兼顾现有消费方与 `Quoted excerpt` 呈现）。

#### `R1-C3` [CRITICAL] `## 五端对齐矩阵` 将 `Node (macOS / Windows / Linux)` 声明为 `native-sync` 会直接触发 CI 五端门禁失败

- **位置**：`design.md` `## 五端对齐矩阵`（L125）、`## Milestones`（L168）
- **证据**：
  - `design.md:125` 声明 `Node (macOS / Windows / Linux)` 为 `native-sync`，但实际改动仅落在 `packages/personal-assistant`，不修改 `apps/node/`。
  - 实查 `scripts/check_platform_parity.py:47, 220-231`：`PLATFORM_SURFACE_PREFIXES["Node (macOS / Windows / Linux)"] = ("apps/node/",)`；对规划变更集合模拟执行 `evaluate_platform_parity()` 实际输出阻断错误：
    `[NATIVE_SYNC_MISSING] design.md declares 'Node (macOS / Windows / Linux)' as 'native-sync', but no files under ('apps/node/',) were modified.`
  - 参照本仓既有同模式 unit（如 `docs/changes/archive/feat-860-memory-and-message-search/design.md:250`、`docs/changes/archive/feat-1004-pa-observation-wake/design.md:33`），纯共享 TypeScript 包（`packages/personal-assistant`）跨三系统统一生效、无 `apps/node/` 宿主变更时，处置方式应为 `shared`。
- **未修后果**：PR 阶段 `check_platform_parity.py` 必败，阻断合入。
- **修订要求**：将 `## 五端对齐矩阵` 中 `Node (macOS / Windows / Linux)` 行的处置方式改为 `shared`，并在同步范围中说明通过共享包 `packages/personal-assistant` 跨 macOS / Windows / Linux 统一生效、无 `apps/node/` 平台分支代码，由 `packages/personal-assistant` 单测覆盖。

#### `R1-W1` [WARNING] 前端附件入口均未传递 `messageId`，且未界定外部影子会话与非 IM 附件的批注边界

- **位置**：`design.md` `## 现状分析`（L14–16, L29）、`## 接口与数据流`（L77–104）
- **证据**：
  1. 实查 `src/IM/frontend/src/features/chat/` 全部 `kind: "im_attachment"` 打开入口：`attachments/attachment-chip.tsx:151-156`、`attachments/attachment-link.tsx:80-85`、`attachments/message-video.tsx:441-446` 与 `components/message-image.tsx:185-190` 均**未传递 `messageId`**（当前只有 `artifacts/artifact-inventory.ts:91` 传入了 `messageId: msg.id`）。并且 `artifacts/artifact-context.tsx:244-258` 在标签去重命中 `existing.source.kind === source.kind` 时直接复用旧 tab 对象而不补全 `messageId`。若用户从聊天消息气泡直接点开代码/Markdown/CSV/HTML 附件或视频，右侧面板拿不到 `messageId`，无法拉取或提交批注。
  2. 实查 `apps/im-server/src/threads.ts:303-304`：外部影子会话（`external_source != null`）服务端明确拒绝建话题（`422 threads are not available in external chats`），而 `artifact-context.tsx:451-456` 的 `canWrite` 对外部影子会话可能仍为 `true`；此外右侧面板还承载 `desktop_workspace`、`inline_snippet`、`local_file` 三类无 IM 宿主消息的产物。`design.md` 未界定这些场景的批注 UI 行为。
- **未修后果**：从消息气泡直接打开附件时批注加载与提交全部失效；在外部影子会话或本地/代码块预览中错误露出批注输入并在提交时 422 失败。
- **修订要求**：
  - 在 `design.md` 明确改造 `attachment-chip.tsx`、`attachment-link.tsx`、`message-video.tsx`（及调用方 `message-pane.tsx` / `thread-column.tsx`）透传 `messageId`（及可选 `threadRootMessageId`），并在 `artifact-context.tsx` 标签去重时补齐新传入的 `messageId`（同时支持按 `inventory` 回退反查）。
  - 明确仅原生非外部会话（`!conversation.external_source`）中的 `im_attachment` 显示附件批注面板，外部影子会话及非 `im_attachment` 来源隐藏批注提交区。

#### `R1-W2` [WARNING] 前端局部引用草稿比较与乐观发送/重试通道漏掉 `quoted_text`

- **位置**：`design.md` `## 现状分析`（L15）、`## 关键决策 #1`（L58–61）
- **证据**：
  - 实查 `src/IM/frontend/src/features/chat/components/composer-draft-store.ts:149`（`snapshotEqualsPersisted`）与 `L477`（`editComposerDraft`）：均仅比较 `replyTo?.message_id`，未比较 `replyTo?.quoted_text`。用户在同一条消息内先划选句子 A 点「引用」、再改选句子 B 点「引用」时，`editComposerDraft` 判定未变化而不刷新 `revision`（幂等键基础），跨标签同步也会漏同步。
  - 实查 `src/IM/frontend/src/features/chat/chat-api.ts:214, 248`、`chat-workspace-page.tsx:1845-1852, 2549-2552`、`optimistic-send-store.ts:47-48, 614, 756-757` 与 `send-attempt-store.ts:10, 210`：主聊天与话题的乐观发送/断网失败重试链路当前只透传 `replyToMessageId`，未透传 `replyQuotedText`（`replyTo.quoted_text`）。
- **未修后果**：同消息改选不同摘录后发送/重试发生幂等键复用冲突；弱网失败重试或刷新恢复后局部摘录丢失、退回整条引用。
- **修订要求**：在 `design.md` 中补齐 `composer-draft-store.ts`（`quoted_text` 纳入相等与 `revision` 变更判断）、`chat-api.ts`、`chat-workspace-page.tsx`、`optimistic-send-store.ts` 与 `send-attempt-store.ts` 的局部引用透传与恢复落点。

#### `R1-W3` [WARNING] `## 契约层增量 (delta-spec)` 缺少具体 `ADDED`/`MODIFIED` 锚点、精确计数更新与既有原生选区/权限约束消歧

- **位置**：`design.md` `## 契约层增量 (delta-spec)`（L138–142）
- **证据**：
  - `design.md:140-142` 仅给出三行高层概括，未按 `docs/specs/CONTRIBUTING.md` 标明哪些既有 Requirement 为 `MODIFIED`、哪些为 `ADDED` 及对应包入口计数更新：
    1. `docs/specs/im/web-chat-ux.md:373-382`（`Web IM 消息气泡支持复制与长按/右键菜单`）要求桌面选区优先保留浏览器原生复制与右键菜单；`L1047-1090`（话题与主时间线引用分离）与 `L1112-1134`（乐观发送与 `replyTo` 冲突检测）涉及引用交互。需明确桌面划词浮窗作为原生选区的轻量补充（不拦截 `Cmd/Ctrl+C` 和选区右键菜单），移动端不弹浮条而在消息操作菜单提供「划词引用」抽屉。
    2. `docs/specs/im/spec.md:24-25`（`Conversations and Messages` 当前 `52`、`Web Chat UX` 当前 `62`）与 `docs/specs/gateway/spec.md` 的精确 Requirement 计数变更未写明（`scripts/docs_check.py:698` 会严格校验）。
    3. `docs/specs/im/conversations-messages.md` 与 `docs/specs/gateway/routing-delivery.md` 需明确附件批注自动建话题与自动寻址作者 Agent 仍受既有协作范围（`team`/`project`/`owner_only`）和外部影子会话禁话题规则约束。
- **未修后果**：归并后可能与既有规范产生二义性（如误判桌面浮窗违反原生选区条款），或因漏改计数导致 `docs_check.py` 报错。
- **修订要求**：在 `## 契约层增量 (delta-spec)` 按目标文件逐项写清 `ADDED` / `MODIFIED` Requirement 名称、既有约束保留边界及 `spec.md` 精确计数变化。

#### `R1-W4` [WARNING] `## Runbook for Reviewer` 缺少契约门禁校验命令与 5 类附件 / Agent 验收样本准备方式

- **位置**：`design.md` `## Runbook for Reviewer`（L154–162）
- **证据**：
  - 本 unit 触及 `packages/product-contracts/`、`apps/im-server/`、`packages/personal-assistant/` 与 `src/IM/frontend/`，但 Runbook 未列出远端 CI 必跑的 `pnpm run check:client-contracts`、`pnpm run inventory:contracts`、`python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py`。
  - `spec.md` 要求在真实 Chromium 隔离 E2E 栈验证 5 类附件（Code/MD/CSV/HTML/Media）的批注、自动建话题与双向回跳，以及 Agent 上下文透传；Runbook 仅提供账号 `nano / nano1234`，未说明 5 类测试附件样本的准备/上传方式以及 Agent 场景在隔离栈（如 `--profile daily` 或自动化集成测试分工）的驱动方式。
- **未修后果**：独立 reviewer 无法按 Runbook 一次性完成全部契约门禁与 5 类附件实栈复现。
- **修订要求**：在 `## Runbook for Reviewer` 增补上述 4 条契约/文档门禁命令，并写明 5 类附件样本准备方式及 Agent 批注上下文验收入口。

### Recommendations

- **`R1-R1`（提前预备 `people` 关键场景 `retained` 表）**：实测 `scripts/check_platform_parity.py` 显示修改 `packages/product-contracts/src/im-chat-http.ts` 会触发 `JOURNEYS['people']`（要求 `people/Web` 与 `people/iOS` 在 `review.md` 中声明 `retained`）。建议在 `design.md` 备注或在最终 `review.md` 按模板提前补齐这两行，避免 PR 门禁返工。
- **`R1-R2`（`forkConversation` 局部引用保真回归测试）**：`apps/im-server/src/conversation-actions.ts:369-374` 复制主时间线 `reply_to_json` 时天然保留 `quoted_text`；建议在单测中顺带覆盖带 `quoted_text` 的主消息 fork 后摘录完整保留。
- **`R1-R3`（右侧面板「引用」与「批注」的交互分工清晰化）**：`artifact-content-view.tsx:1236-1276` 顶栏已有「引用 / Quote」按钮（向当前输入框追加 Markdown `>` 引用）。建议在 UI 文案与视觉层级上清晰区分「引用到聊天/话题」与「添加锚点批注（沉淀到原消息话题）」，降低用户误点成本。
- **`R1-R4`（随包内置 Skill 暂不改动的边界确认）**：本次不新增/变更 Agent 工具名或参数 schema（仅丰富入站/Inbox/`read_messages` 中消息上下文的呈现），按 `change-workflow.md` 暂无需改动 `packages/personal-assistant/assets/skills/`；待实施后通过 `agent-context-review` 核实模型对 `[Attachment annotation on ...]` + `attachment_id` 的理解再决定是否补充提示。


## Round 2

- **Reviewer**：independent `change-design-reviewer` subagent (same as Round 1)
- **Target**：`docs/changes/feat-1011-quote-and-attachment-annotations/design.md` (HEAD `a2c7768a50d3547678bd7795093b9635b78cd435`, commit `docs(change): address all Gate 2 Round 1 design review findings for feat-1011`, diff vs Round 1 HEAD `01ec0344d8c033d58ca56c0bf12f905ceebb5fd7`)
- **review_mode**：`closure`
- **mode_reason**：Round 1 所有 3 CRITICAL 与 4 WARNING 均在同一作者提交 `a2c7768a50d3547678bd7795093b9635b78cd435` 内集中修订，核心架构（Plan A 路由、5 类封闭锚点、话题复写、双向回跳、Agent 上下文投影）保持不变，执行增量闭环复审并复验未改段。
- **started_at**：`2026-12-18T13:11:19+09:00`
- **completed_at**：`2026-12-18T13:12:20+09:00`
- **duration**：`1m1s`

### Verdict

**Approved** — 0 CRITICAL / 0 WARNING

Round 1 提出的全部 3 项 CRITICAL（`R1-C1`、`R1-C2`、`R1-C3`）与 4 项 WARNING（`R1-W1`、`R1-W2`、`R1-W3`、`R1-W4`）均已在 `design.md`（HEAD `a2c7768a50d3547678bd7795093b9635b78cd435`）完整落地，且 4 项 Recommendations（`R1-R1`–`R1-R4`）也已同步吸收。Gate 2 设计审查通过，可进入实施阶段。

### Coverage 与证据

- **对照文件**：完整审阅修订后的 `design.md`（L1–238）及与 Round 1 的增量修订，逐条核对真实代码契约（`packages/product-contracts/`、`apps/im-server/`、`packages/personal-assistant/`、`src/IM/frontend/`、`scripts/`）。
- **门禁与解析脚本复验**：
  - `python3 scripts/docs_check.py` → `documentation integrity passed: 262 maintained Markdown sources, 77 required routes`。
  - `scripts/check_platform_parity.py:parse_platform_parity_matrix()` 解析修订后 `design.md` 的 `## 五端对齐矩阵` → `problems: []`（5 端全部合法）。
  - `scripts/check_platform_parity.py:evaluate_platform_parity()` 模拟本 unit 计划改动文件集合（含 `GeneratedContracts.swift`、`NativeHTTPValidation.js`、`packages/personal-assistant/src/inbox.ts`，无 `apps/node/` 改动）→ `[NATIVE_SYNC_MISSING]` 报错已彻底消除；仅剩 `people/Web` 与 `people/iOS` 的 `[JOURNEY_MISSING]` 提示（待实施收尾写入 `review.md`，且 `design.md:181` 已提前说明）。
- **未变更区域复核（`retained_from: Round 1`）**：核心方案 A 路由与话题模型、移动端回退体验、4 项独立审查安排（`agent-context-review` + `product-journey-review` + `frontend-experience-review` + `change-code-review`）以及 `milestones/M1/.gitkeep` 基线与 Round 1 结论一致，无退化。

### 历史问题闭环

| Issue | 严重度 | 核验状态 | 闭环证据（`design.md` HEAD `a2c7768a5`） |
|---|---|---|---|
| `R1-C1` | CRITICAL | `closed` | 完整补齐 `im-http-routes.ts`、`im-http-query.ts`（`attachment_url`）、`im-chat-http.ts`（`message`/`reply_to.quoted_text`/`relayMessage.pick(...)`/`chatRelayHttp.thread`/`listAttachmentAnnotations`）、`index.ts`（`RelayInput['message']`）、`generate-client-contracts.ts` 同步、`message-input.ts`、`message-attempts.ts`（幂等指纹）、`message-records.ts` summary `SELECT`、5 类封闭锚点完整字段/校验与服务端派生 `file_name` 规则，以及 `html-region` 收口为宿主 overlay 视口坐标 `(x, y, w, h, viewport_width, viewport_height)` 兼容 `sandbox="allow-scripts"`（L11–24, L35, L80–83, L95–140）。 |
| `R1-C2` | CRITICAL | `closed` | 明确 `threads.ts`（`recordThreadDelivery` 在协作范围过滤后将主消息作者加入 `named`）、`messaging.ts`（`dispatchMessageRelays`/`deliveryFacts`）、`personal-agent.ts`（`sourceFacts`/`addressedAgents`）、`global-agent.ts:1227` PA 观察白名单、`tool-references.ts`（`projectMessageRecord` 经 `messageRef` 压缩 `attachment_message_id` 并由 `attachmentRef` 附加 `attachment_id`）及 `projectChatReplyContext` 向后兼容契约（`text` 优先 `quoted_text` + 可选 `is_excerpt?: true`）（L23, L26–27, L85–86, L98–100, L154–169）。 |
| `R1-C3` | CRITICAL | `closed` | `## 五端对齐矩阵` 中 `Node (macOS / Windows / Linux)` 已由 `native-sync` 改为 `shared`（L179），并已通过 `evaluate_platform_parity()` 实测确认 `[NATIVE_SYNC_MISSING]` 消除。 |
| `R1-W1` | WARNING | `closed` | 明确 `AttachmentChip`/`AttachmentLink`/`MessageVideo`/`MessageImage` 的 `messageId` 透传、`artifact-context.tsx` 同 URL 去重回填与 `inventory` 兜底，以及外部影子会话（`external_source != null`）与非 `im_attachment` 隐藏批注入口（L30, L44, L78, L144–147）。 |
| `R1-W2` | WARNING | `closed` | 补齐 `composer-draft-store.ts`（`snapshotEqualsPersisted` 与 `editComposerDraft` 纳入 `replyTo?.quoted_text ?? ""` 并递增 `revision`）及 `reply_quoted_text` 经 `chat-api.ts`、`chat-workspace-page.tsx`、`optimistic-send-store.ts`、`send-attempt-store.ts` 的端到端透传（L29, L70–71, L148–150）。 |
| `R1-W3` | WARNING | `closed` | 按目标文档逐项列出 `ADDED` / `MODIFIED` Requirement 锚点、桌面原生选区与右键菜单共存条款、协作范围与外部会话边界，并精确标明 `docs/specs/im/spec.md` 计数变更（`52 -> 53`、`62 -> 63`）（L36, L194–203）。 |
| `R1-W4` | WARNING | `closed` | `## Runbook for Reviewer` 已补齐 `check:client-contracts`、`inventory:contracts`、`docs_check.py`、`check_platform_parity.py`、400 行测试契约检查与 Vitest/构建命令，以及 5 类附件样本准备和 Agent 批注上下文验收说明（L221–230）。 |

注：`R1-R1`–`R1-R4` 亦已在 `design.md` L42、L88–89、L155、L181、L187 妥善吸收。

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

- **`R2-R1`（`im-http-query.ts` 与 `im-chat-http.ts` 的 Zod 归属微调）**：`design.md:136` 提到在 `im-http-query.ts` 注册 `z.object({ attachment_url: z.string().min(1) })`；实际代码里 `im-http-query.ts` 仅用 `fields(['attachment_url'], [])` 声明字段名白名单（不引入 Zod），而 Zod 校验 schema 应放在 `packages/product-contracts/src/im-chat-http.ts` 的 `chatHttp.listAttachmentAnnotations.query` 中。实施时按源码既有模式拆分即可，无需再开设计轮次。
- **`R2-R2`（`check_platform_parity.py` 参数全称）**：`design.md:226` 写成 `--base origin/develop`（Python `argparse` 前缀匹配可运行，但脚本定义的完整参数名为 `--base-ref`），实施后校验或写入 `review.md` 时建议使用 `--base-ref origin/develop`。
