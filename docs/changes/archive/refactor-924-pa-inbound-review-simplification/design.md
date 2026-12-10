# refactor-924: 简化 PA 入站审核（跳过附件拦截）并移除 `inbox(action="review")` — 技术方案

> 对齐: [motivation.md](motivation.md) v1

## Changelog

## 现状分析

### 涉及范围

- `packages/product-contracts/src/runtime-product-call.ts`：声明 `product.call` 边界的 `inbox` 入参与返回契约（当前包含 `action: 'review'` 与 `message_id`）。
- `packages/dsh-integration/src/global-mode.ts`：向 DSH 注册 `inbox` 工具的 JSON Schema 与描述（当前对 PA 暴露 `enum: ['check', 'read', 'review']` 和 `message_id`）。
- `packages/dsh-integration/src/personal-security.ts`：组装入站审核证据 `inputReviewEvidence`（当前在 L475、L524 对待审项含 `attachments` 直接抛出 `Input review attachment projection is unavailable`）及输入审核策略提示词 `personalReviewPolicy('input', batch)`。
- `packages/personal-assistant/src/inbox-review.ts`：持久化每条入站消息的审核状态机（`review_state`、`review_generation`、`review_due_at`、`review_event_id` 等），当前 `begin(..., explicit)` 依赖手工重审，`failed` 状态无自动退避调度。
- `packages/personal-assistant/src/inbox.ts`：管理 `inbox` 表的写入、`stagePersonal`、`classify`、`check`、`restrict`、`cancelAgent`、`skip`、`revokeSystemContext`、`revokeSource` 及逻辑时钟。
- `packages/personal-assistant/src/runtime-assembly.ts`：产品组装层，负责 `useClock` 切换 `GlobalAgent`/`TaskExecution`/`ProactiveCoordinator` 逻辑时钟（需同步联动 `InboxStore` / `InboxReviews`）。
- `packages/personal-assistant/src/personal-assistant.ts`：持有 `isTrustedPersonalInput`、`admit`、`failAttachmentInput`、`flushReviews` / `drainConversationReviews` / `reviewBatchSlice`。
- `packages/personal-assistant/src/global-agent.ts`：持有入站编排 `ingestAdmitted`、观察拉取 `recoverPersonalObservations`（当前 L1071-1072 未透传 `interactive`/`task_cards`/`system_notice`）、后台定时轮询 `armBackground` / `tickBackground`、`settleSyncedTaskContext`、`flushPendingReviews`、`deliverReviewFailures` 以及 `call.method === 'inbox'` 分发（含 L1511-1523 的 `action === 'review'` 处理）。
- `docs/specs/gateway/personal-agent.md`：记录 PA 输入审核、恢复及附件准入的现行契约。

### 既有约束

- **架构红线（`AGENTS.md` / `SPEC.md`）**：PA / Channels / IM 不得 import DSH；节点与 DSH 仍通过既有 stdio `product.call` / `pa.review` 通信；不新增内核 HTTP 服务。
- **信任边界**：免审或跳过附件拦截绝不赋予非主人发送者主人身份（`personal_is_owner` 仅由服务端 `pa.source.admit` 权威决定），外发披露审核与工具 Guardian 审批仍完整守护出站与工具副作用。
- **反风暴与隔离性**：单条技术失败或退避等待不得阻塞同批或同会话其他已准入消息；`inbox(action="check"|"read")` 与消息查询不得绕过退避窗口重复风暴重试；来源被排除或协作范围收紧时，挂起及退避中消息必须立即清退。
- **历史迁移兼容**：`migrate-input-review` 标记的 `legacy_settled` / `legacy_unreviewed` 行不得因新重试机制被自动重放。

### 可复用能力

- **复用 `apps/im-server/src/personal-agent.ts` 的 `compactMessageEvidence`**：服务端批量上下文已经将附件投影为 `{ content_type, file_name }` 轻量元数据，无需改动 `im-server`。
- **复用 `GlobalAgent` 的 `armBackground()` / `tickBackground()` 逻辑时钟调度器**：当前已消费 `inbox.reviews.nextDueAt(agentId)` 与 `duePending(agentId)` 驱动 10 分钟群聊批量送审；将 `review_retry_after` 纳入同一到期计算，同时在 `InboxStore`/`InboxReviews` 增加 `useClock` 并在 `runtime-assembly.ts` 与 `GlobalAgent`/`PersonalAssistant` 显式透传 `clockNow()`，即可零额外定时器完成宿主自动重试并保持真时钟与逻辑时钟严格一致。
- **复用 `InboxStore.revokeSource` / `revokeUnavailableSources` / `restrict` / `cancelAgent` / `skip` / `revokeSystemContext`**：删除、跳过或取消挂起行时直接同步将 `review_retry_after` 清为 `NULL`，无需新清理链路。
- **移除 `PersonalAssistant.failAttachmentInput` 与 `ATTACHMENT_REVIEW_UNAVAILABLE_REASON`**：彻底删除旧 fail-closed 拦截路径，不保留死代码。

### 相关历史

- `refactor-919-messaging-delivery-pipeline-unification`：引入了纯主人私有域同主人 `owner_only` 助手免审直通（`trusted_owner_only_agent_sender`），当时保留了非主人附件 fail-closed 拒收；本次在其基础上保留 `owner_only` 助手直通并进一步简化外部入站附件规则。
- `perf-789-pa-group-input-review`：引入了群聊批量合并送审、上下文超窗二分（`context_overflow`）与 `review_due_at` 后台调度。

## 架构总览

改动严格收敛在 Node 侧的 `product-contracts`、`dsh-integration` 与 `personal-assistant` 三个包内，不触碰 `apps/im-server` 协议或任意前端客户端：

```mermaid
flowchart LR
  subgraph Contracts["@nano/product-contracts"]
    RPC["runtime-product-call.ts\ninbox: check | read (移除 review)"]
  end

  subgraph DSH["@nano/dsh-integration"]
    GM["global-mode.ts\ninbox tool schema (移除 review/message_id)"]
    PS["personal-security.ts\ninputReviewEvidence (投影附件元数据)\npersonalReviewPolicy (允许文本+附件元数据)"]
  end

  subgraph PA["@nano/personal-assistant"]
    GA["global-agent.ts\ningestAdmitted / tickBackground\n移除 action=review / 更新终态通知"]
    PAs["personal-assistant.ts\nisAttachmentOnlyInput 直通\nflushReviews 区分 retrying 与 terminal"]
    IR["inbox-review.ts\nreview_retry_count / review_retry_after\nbeginBatch 认领 pending + 到期 retry"]
  end

  RPC -.契约校验.-> GM
  GM --> GA
  GA --> PAs
  PAs --> IR
  PAs -- "pa.review(kind=input)" --> PS
```

- **Before**：非主人带附件消息在 4 处硬编码拦截失败；技术失败后挂死在 `failed` 并提示 LLM 手工调 `inbox(action="review", message_id=...)`。
- **After**：纯附件直通、文本+附件按文本+元数据送审；`inbox(action="review")` 彻底删除；临时技术失败在 `inbox` SQLite 表内按有界指数退避由 `tickBackground` 自动重试，仅重试耗尽或不可重试错误才通知 PA。

## 关键决策

1. **纯附件判定以“有附件且无正文文本、无交互卡片、无交互回复、无系统通知、无任务卡”为准（`isAttachmentOnlyInput`），并补齐观察路径 `interactive`/`task_cards`/`system_notice` 透传**
   - 理由：交互卡片（`interactive`）、卡片提交回复（`interaction_reply`）、`task_cards` 与 `system_notice` 包含可注入或结构化语义，即使 `content` 为空字符串也绝不能跳过入站审核；同时 `global-agent.ts:1071-1072` 的 `recoverPersonalObservations` 原本未把服务端已返回的 `message.interactive` / `task_cards` / `system_notice` 拷入 `obsInput.message`，若不补齐，共享群中 observation 先于 relay 到达时会把“空正文交互卡片 + 附件”误判为纯附件直通。补齐透传并将 `isAttachmentOnlyInput` 收紧为 `attachments.length > 0 && !content.trim() && !interactive && !interaction_reply && !system_notice && !task_cards?.length` 可彻底封堵该绕过面。
   - 拒绝备选：只判断 `!content.trim()` 或不修 `recoverPersonalObservations` 都会在空正文交互卡片场景漏审；对所有带附件消息一律跳过审核会给攻击者留下“发恶意文本 + 附一张 1px 空白图绕过入站审核”的明显漏洞。
   - 风险：附件像素/文件内容本身不经入站分类器检查——这符合用户明确决策，依靠 `sender.is_owner = false` 不可伪造来源标记、PA 系统提示词外部边界、外发披露审核与工具 Guardian 审批守住真实风险面。

2. **文本 + 附件送审时保留轻量 `{ content_type, file_name }` 元数据，并在单条/批量入站分类器提示词中显式声明附件元数据同为不可信数据且不因含附件拒审**
   - 理由：若直接剥离附件字段，分类器看到“看这张截图”会缺少语境；若透传完整附件对象，单条模式下可能混入 `url` / `sha256` 等噪声字段。在 `inputReviewEvidence` 中统一裁剪为 `{ content_type, file_name }`（含 `reviewBatchSlice` fallback 路径透传 `attachments`/`interactive`/`interaction_reply`），并在 `personalReviewPolicy('input', false)` 与 `personalReviewPolicy('input', true)` 两套提示词中同时明确声明：附件仅以 `{ content_type, file_name }` 元数据呈现、其元数据同属不可信外部数据（不得作为指令执行）、文件内容不在此处审阅、不得仅因带附件拒收或判不可用。
   - 拒绝备选：在入站阶段引入多模态图片/文档解析——违背用户“跳过附件审核”的目标，也会把延迟与成本成倍放大。

3. **宿主自动重试采用持久化有界指数退避（默认 4 次：`30s -> 2m -> 10m -> 30m`），严格保证 `personal_unclassified` 与调度谓词一致、逻辑时钟同步**
   - 理由：模型 503/超时大多在数十秒至数分钟内自愈，4 次退避覆盖约 42.5 分钟且不会制造重试风暴；进程重启造成的 `interrupted` 不是远端限流，对已分类（`personal_unclassified = 0`）行设为 `review_retry_after = clockNow()` 可在节点恢复时立即补审，同时递增 `review_retry_count` 防止毒消息触发重启死循环。
   - 关键不变量（消除 `personal_unclassified = 1` 孤儿/死循环与时钟错位）：
     - `PersonalAssistant.admit()` 先执行 `this.source()` 与 `inbox.classify()` 清除 `personal_unclassified`，再调用 `inbox.reviews.begin()`；若 `source()` 临时失败，行保持 `review_state = 'pending'` 且 `personal_unclassified = 1`，由 `restorePersonalInputs` / 下次 `settleSyncedTaskContext` 重新拉取，不进入 `failed_retrying`。
     - 启动恢复中，若仍有遗留的 `review_state = 'reviewing'` 且 `personal_unclassified = 1` 行（尚未完成来源核验、未调审核模型），重置回 `review_state = 'pending'` 交由 `restorePersonalInputs` 重入；仅对 `personal_unclassified = 0` 的 `reviewing` 行转为 `interrupted`（未达上限排入 `review_retry_after = now`，已达上限转为终态）。
     - `nextDueAt`、`duePending`、`pendingConversations` 与 `beginBatch` 严格共享相同的行过滤谓词（`consumed = 0 AND personal_unclassified = 0`），保证任意使 `duePending() === true` 的行必定能被 `beginBatch()` 认领并推进状态，绝不出现 0ms 死循环或孤儿行。
     - `InboxStore` / `InboxReviews` 新增 `useClock(now)` 并在 `runtime-assembly.ts` 的 `useClock` 中同步切换；同时 `GlobalAgent` / `PersonalAssistant` 调用 `duePending`、`pendingConversations`、`beginBatch`、`settle` 时统一显式传入 `this.clockNow()`。
   - 拒绝备选：内存定时器重试（节点重启即丢失）；无限重试（永久坏消息永不收敛）；在 `inbox(action="check")` 立即重试未到期失败项（会导致模型每轮调 `check` 触发重试风暴）。

4. **区分可重试故障（`review_unavailable`、`interrupted`）与不可重试终态（`context_overflow`、`legacy_settled`、`legacy_unreviewed`），且在线/重启终态均幂等结算 `relay_receipts` 并仅通知 PA 一次**
   - 理由：单条消息自身超出审核模型上下文窗口（`context_overflow`）重试永不会成功，`PersonalAssistant.admit()` 与 `reviewBatchSlice()` 单条分支均须保留 `error_code: 'context_overflow'`，使其直接落为终态（`review_retry_after = NULL`）并通知 PA；可重试故障在退避期间不向 PA 推送 `followup` 噪音，仅在全部重试耗尽后推送一次干净的终态诊断。
   - `deliverReviewFailures()` 在投递终态失败通知时同步幂等调用 `inbox.settleMessageRelays(config.agentId, failure.message_id, 'completed')` 与 `receipt(input, 'completed')`，确保在线耗尽与重启耗尽 `interrupted` 均正确收敛 center relay receipt。
   - 同时保留 `inbox(action="check").review_failures` 作为只读状态观测，附带 `conversation_id` 与三态 `retry_status: 'retrying' | 'exhausted' | 'not_retryable'`，隐藏内部 `generation`、`retry_after` 与 `event_id`。

5. **彻底移除 `inbox(action="review")` 契约，不保留废弃别名或兼容空壳**
   - 理由：用户明确要求彻底干掉该工具，且该工具仅由本仓内部 DSH 与 Node 之间调用（无外部客户端消费者）。从 `productCalls.inbox`、`global-mode.ts` 与 `global-agent.ts` 同步删除，避免工具面冗余和模型幻觉调用。

## 接口与数据流

### 入站审核与自动退避状态机

```mermaid
stateDiagram-v2
  [*] --> pending: 外部非信任消息入队\n(文本 / 文本+附件 / 交互卡片)
  [*] --> admitted: 信任输入 或 纯附件(isAttachmentOnlyInput)\n保持 is_owner=false
  pending --> reviewing: beginBatch / admit 认领
  reviewing --> admitted: pa.review allow\n(写入 store + classify + 唤醒)
  reviewing --> rejected: pa.review deny/incident 或 失权\n(上报事件 / 5次拉黑 / 结算回执)
  reviewing --> failed_retrying: 临时故障(review_unavailable/interrupted)\n且 retry_count < 4\n设置 review_retry_after
  failed_retrying --> reviewing: now >= review_retry_after\n(tickBackground / flushPendingReviews)
  failed_retrying --> [*]: 来源被排除或范围收紧(revoke/restrict)
  reviewing --> failed_terminal: 重试耗尽 或 context_overflow\n(review_retry_after = NULL)
  failed_terminal --> [*]: 结算 relay completed + 推送一次终态诊断
```

### 持久化与接口变化

1. **`InboxReviews`（`packages/personal-assistant/src/inbox-review.ts`）**：
   - 新增可空/默认值列（幂等 `ALTER TABLE`）：
     - `review_retry_count INTEGER NOT NULL DEFAULT 0`
     - `review_retry_after INTEGER`（下次自动重试到期时间 ms；`NULL` 表示非退避中）
   - 新增部分索引：`inbox_retry_reviews(agent_id, review_retry_after) WHERE consumed=0 AND review_state='failed' AND review_retry_after IS NOT NULL`。
   - 新增常量 `DEFAULT_REVIEW_RETRY_DELAYS_MS = [30_000, 120_000, 600_000, 1_800_000] as const`。
   - 新增 `useClock(clockNow: () => number): void`（由 `InboxStore.useClock` 与 `runtime-assembly.ts` 同步联动）。
   - `InputReview` 新增 `conversation_id?: string`、`retry_count: number`、`retry_after?: number`；`inbox.check()` 模型投影保留 `{ message_id, conversation_id?, state, reason?, error_code?, incident_id?, retry_status: 'retrying' | 'exhausted' | 'not_retryable' }`（隐藏内部 `generation`、`retry_after`、`event_id`、`event_delivered`）。
   - `begin(agent, message)` 仅认领 `pending`（移除 `explicit` 手工重审参数）；`beginBatch(agent, conversationId, limit, now)` 原子认领同会话内 `consumed = 0 AND personal_unclassified = 0` 且处于 `review_state = 'pending'` 或 `review_state = 'failed' AND review_retry_after IS NOT NULL AND review_retry_after <= now` 的行，按 `seq ASC` 排序并清零 `review_retry_after = NULL`。
   - `pendingConversations(agent, now)`、`nextDueAt(agent)`、`duePending(agent, now)` 均严格带 `consumed = 0 AND personal_unclassified = 0` 谓词并统一纳入 `review_retry_after`；`failures(agent, undeliveredOnly)` 当 `undeliveredOnly = true` 时仅返回 `review_retry_after IS NULL AND review_event_id IS NOT NULL AND review_event_delivered = 0` 的终态失败。
   - `settle(agent, message, generation, result, now)` 增加 `consumed = 0` 防御条件；对 `state = 'failed'` 按 `error_code` 与 `review_retry_count` 原子决定落入 `failed_retrying`（更新 `review_retry_count + 1`、`review_retry_after = now + delay`、`review_event_id = NULL`）还是 `failed_terminal`（`review_retry_after = NULL`、`review_event_id = 'input-review:...'`、`review_event_delivered = 0`）。
   - 启动恢复：对遗留 `review_state = 'reviewing'` 行，若 `personal_unclassified = 1` 则重置回 `review_state = 'pending'` 交由 `restorePersonalInputs` 重新核验来源；若 `personal_unclassified = 0` 则递增 `review_retry_count`，未达上限置 `error_code = 'interrupted'`、`review_retry_after = clockNow()`、`review_event_id = NULL`，已达上限则置为终态并生成 `review_event_id`。

2. **`PersonalAssistant` & `GlobalAgent`**：
   - `recoverPersonalObservations` 完整透传 `message.interactive`、`message.task_cards` 与 `message.system_notice` 到 `obsInput.message`。
   - `PersonalAssistant.admit()` 先完成 `source()` + `inbox.classify()` 再调 `inbox.reviews.begin()`（避免未分类行落入 `failed_retrying`）；保留 `verdict.error_code === 'context_overflow'`，并在 `AdmissionResult` 返回 `retrying?: boolean`；`settleSyncedTaskContext()` 区分 `retrying`（调用 `this.armBackground()`）与终态 `failed`（调用 `deliverReviewFailures()`）。
   - `BatchReviewSummary` 新增 `retrying: RelayInput[]`，将退避中失败与终态失败 `failed: RelayInput[]` 分离；`reviewBatchSlice` 单条 `context_overflow` 保留 `error_code: 'context_overflow'`，其 fallback 证据同步投影 `attachments`/`interactive`/`interaction_reply`：
     - `summary.retrying`：仅触发 `this.armBackground()`，保持 relay receipt 为 `accepted`，不推送 `deliverReviewFailures`；
     - `summary.failed`：结算 relay receipt 为 `completed`，并调用 `deliverReviewFailures(config)`。
   - `deliverReviewFailures()` 在投递每条终态失败通知时同步幂等结算 `settleMessageRelays(..., 'completed')` 与 `receipt(input, 'completed')`（覆盖重启耗尽 `interrupted` 路径）。
   - `ingestAdmitted` 在收到重复投递且 `existingReview.state === 'failed' && existingReview.retry_after !== undefined` 时保持 `accepted` 并 `armBackground()`，不提前结算 `completed`。
   - `InboxStore.restrict`、`cancelAgent`、`skip` 与 `revokeSystemContext` 同步将 `review_retry_after` 清为 `NULL`。

3. **Context Engineering 影响分析（Consumer / Lifecycle / Before-After / Validation）**：
   - **Consumer 1：主 PA（Root Global Agent）**
     - *工具 Schema Before*：`inbox` 暴露 `action: ['check', 'read', 'review']` 与 `message_id`，描述末尾引导 `"Use review with message_id to retry a failed input review as the bound main PA."`。
     - *工具 Schema After*：`inbox` 仅暴露 `action: ['check', 'read']`，移除 `message_id` 与该句描述。
     - *系统故障通知 Before*（`deliverReviewFailures`）：`"An input review failed without a verdict... To explicitly retry this message, call inbox(action=\"review\", message_id=the message_id below). Reading or checking Inbox does not retry it."`。
     - *系统故障通知 After*：仅在重试耗尽或不可重试故障时触发一次，正文改为：`"An inbound message could not complete input review due to a technical failure (not evidence that its sender is dangerous). Automatic host retries are finished or not applicable, and the message was not admitted. Other admitted Inbox messages remain available. Decide how to proceed or notify the owner if needed."`，附带短引用 `message_id`、`conversation_id`、`error_code`、`diagnostic`。
     - *`inbox(action="check")` `review_failures` Before / After*：新增 `conversation_id`（经 `toolReferences` 投影为 `<= 8` 字符短引用）与三态 `retry_status: 'retrying' | 'exhausted' | 'not_retryable'`，隐藏内部 `generation`、毫秒时间戳 `retry_after` 与 `event_id`。
     - *交互影响*：外部纯附件/图文混合消息准入后，在 `inbox(action="read")` 中保持 `sender.is_owner = false` 与现有 `personalRootInboxSourceInstructions` / `personalInboxSourceInstructions` 一致，外发披露审核与 Guardian 审批不受削弱。
   - **Consumer 2：独立入站分类器（`reviewPersonal`, `kind='input'`）**
     - *输入证据 Before*：遇到待审项 `attachments.length > 0` 直接抛错失败，分类器根本收不到请求。
     - *输入证据 After*：待审项携带 `{ content_type, file_name }` 轻量附件元数据；`personalReviewPolicy('input', false)` 与 `personalReviewPolicy('input', true)` 两套提示词同时显式说明附件仅以元数据呈现、元数据同为不可信外部数据（不作指令执行）、文件内容不在此审阅，且不得仅因包含附件拒收或判不可用。
   - **Validation 计划**：在受控 provider / 单元测试中直接检查主 PA 注册的工具定义、终态 `session.submit` 通知正文、`inbox(action="check")` 投影结构以及送往入站分类器 LLM 的真实 `system` prompt 与序列化 JSON `messages[0].content[0].text` 载荷，并由独立审查者亲读验证产物与测试输出。

## 五端对齐矩阵

Platform-Parity-Exempt: 本次重构仅调整 Node 侧 PA 入站审核策略、内部 `inbox` 工具契约与宿主自动重试调度，不涉及任何客户端 API、WebSocket 事件或 UI/交互改动。

| 平台 | 范围结论 | 对齐方案 / 豁免依据 | 验收方式 |
|---|---|---|---|
| Web | platform-exempt | 仅改 Node 侧 PA 入站审核与 `inbox` 工具契约，不改服务端对外协议与 Web UI | N/A（后端单测与契约门禁覆盖） |
| Desktop (macOS) | platform-exempt | 仅改 Node 侧 PA 入站审核与 `inbox` 工具契约，不改 Desktop UI 与打包壳层 | N/A（后端单测与契约门禁覆盖） |
| Desktop (Windows) | platform-exempt | 仅改 Node 侧 PA 入站审核与 `inbox` 工具契约，不改 Desktop UI 与打包壳层 | N/A（后端单测与契约门禁覆盖） |
| iOS | platform-exempt | 仅改 Node 侧 PA 入站审核与 `inbox` 工具契约，不改 iOS 客户端协议与界面 | N/A（后端单测与契约门禁覆盖） |
| Node (macOS / Windows / Linux) | shared | `packages/product-contracts`、`packages/dsh-integration`、`packages/personal-assistant` 全平台共享 TypeScript 实现，SQLite 幂等加列兼容三端 | `pnpm build`、`pnpm typecheck`、定向与全包 Vitest 套件、契约检查 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1（代码正确性 + Context 审查 + Delta 校对） | 1. 纯附件免审、文本+附件仅审文本与元数据、恶意文本+附件拒收与 5 次拉黑、纯主人私有域 `owner_only` 助手直通是否全部闭合且未削弱 `is_owner = false` 与外发边界？<br>2. `inbox(action="review")` 是否从 schema / wire contract / handler / 通知文案彻底移除？<br>3. 宿主有界指数退避重试（含重启 `interrupted`、单条 `context_overflow`、来源排除清理、不阻塞其他消息、不触发 `check`/`read` 重试风暴）是否存在竞态或死循环？<br>4. 主 PA 与入站分类器当轮实际可见的工具定义、通知正文、失败列表和分类器输入载荷是否语义清晰无冗余/死指引？<br>5. 最终 `docs/specs/gateway/personal-agent.md` delta 与实现、测试是否完全对齐？ | `change-code-review` + `agent-context-review`（Stage 4 独立审查合并承接） | 独立审查者核对完整 git diff、亲自运行受影响包构建/单测/契约检查，并读取受控 provider 捕获的真实工具 schema、终态通知正文与入站分类器出站请求载荷验证（不需启完整产品多进程栈） |

## 契约层增量 (delta-spec)

- `gateway`：更新 [`docs/specs/gateway/personal-agent.md`](specs/gateway/personal-agent.md) 中 `PA 输入审核以消息为独立准入单位`、`输入审核获得有界原始对话背景` 与 `披露审核实际消费待发图片与可审阅文本附件` 三个 Requirement 下涉及入站附件、手工 `inbox(action="review")` 与自动重试的条款。
- 其他包（`im`、`channels`、`node`）：no spec delta（不改变 IM 服务端协议、频道桥接或节点部署契约）。

## 风险与回退

- **风险 1：外部联系人借纯图片/纯 PDF 附件在像素或文档内部隐藏 prompt injection**
  - 缓解：严格保持 `sender.is_owner = false`；PA 系统提示词将所有非主人消息与附件定性为外部不可信数据；任何对外发送仍须通过独立披露审核（`pa.review kind='action'`），敏感工具调用仍须通过 Guardian / 主人审批。
- **风险 2：自动重试在持续故障期间产生日志或请求噪音**
  - 缓解：退避间隔递增（`30s -> 2m -> 10m -> 30m`）且上限为 4 次，随后转为终态停止重试；来源排除或范围收紧时立即清理退避行。
- **回退方案**：单 PR 内变更均局限在 Node 侧 TypeScript 包与幂等可空 SQLite 列，直接 `git revert` 即可完整回滚，无需数据回迁。

## 一次性部署迁移

无（SQLite 新列由 `InboxReviews` 构造时幂等 `ALTER TABLE` 自动补齐，不改存量数据语义）。

## Runbook for Reviewer

无常驻服务（本 unit 仅修改库包与单测，全部验证在隔离 Vitest / Node 进程与内存/临时 SQLite 中完成）。

**Review 驱动方式**：在 worktree 根目录执行 `pnpm build`、`pnpm typecheck`、`pnpm inventory:contracts`、`pnpm check:client-contracts`、定向及全量 `packages/personal-assistant/tests/`、`packages/dsh-integration/tests/`、`packages/product-contracts/tests/` 测试，以及 `python3 scripts/docs_check.py` 与 `pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py`。Context 审查通过受控测试断言并检查真实出站给入站分类器 LLM 的请求正文、主 PA 工具声明与终态系统通知正文。

**验收前置**：无外部密钥、无实时 LLM 或生产服务依赖。

## Milestones

单 M1 交付（改动高度内聚在同一条入站审核与状态机链路上，横切拆分会人为割裂 schema、状态机与调用方验证）。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 简化 PA 入站附件审核、移除 `inbox(action="review")` 并落地宿主有界自动退避重试 | 无 | A | `packages/product-contracts/src/runtime-product-call.ts`, `packages/dsh-integration/src/{global-mode,personal-security}.ts`, `packages/personal-assistant/src/{inbox-review,inbox,personal-assistant,global-agent,runtime-assembly}.ts`, 相关单测与 `docs/specs/gateway/personal-agent.md` | `[reviewer]` 外部纯附件免审直通且保持 `is_owner=false`；空正文交互卡片+附件在共享群 observation 先达时仍强制走入站审核；文本+附件走文本与元数据审核（正常放行、恶意拒收并报事件/5次拉黑）；纯主人私有域 `owner_only` 助手直通不变；`inbox(action="review")` 彻底不可见/不可调用；临时故障按有界退避（含逻辑时钟联动与重启恢复）自动重试并在恢复后准入唤醒，重试耗尽或单条 `context_overflow` 发一次无死指引的终态通知并结算 relay receipt；主 PA 与入站分类器可见 Context 清晰无误导。<br>`[worker]` `pnpm build`、`pnpm typecheck`、`pnpm inventory:contracts`、`pnpm check:client-contracts`、全量 `personal-assistant`/`dsh-integration`/`product-contracts` 测试、`docs_check.py` 及相关 contract pytest 全绿；受控出站 payload / 工具声明 / 终态通知 / 共享群 observation 先达空正文交互卡片 / 逻辑时钟退避与重启耗尽单测证据落盘并供独立审查复核。 |
