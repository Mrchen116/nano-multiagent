# Design Review: refactor-924-pa-inbound-review-simplification

## Round 1

- **Reviewer**: independent Gate 2 design reviewer (`antigravity` subagent, `change-design-reviewer` + `agent-context-review` Design Mode)
- **Target**: `docs/changes/refactor-924-pa-inbound-review-simplification/` (`motivation.md`, `design.md`, `specs/gateway/personal-agent.md`, `milestones/M1/.gitkeep`)
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立审查，覆盖现状断言、架构与职责边界、关键决策、状态机闭环、Context Review（设计模式）、delta-spec 与 M1 退出标准。
- **started_at**: `2026-12-10T16:09:21+09:00`
- **completed_at**: `2026-12-10T16:17:00+09:00`
- **duration**: `7m 39s`

### Verdict

**Issues Found** (`Changes Requested`) — **2 CRITICAL / 3 WARNING**（另有 3 项可选 Recommendations）

---

### Coverage 与证据

1. **现状断言与实际产品组装入口核实**：
   - 核实实际组装入口 `apps/node/src/main.ts`（L201、L1220–1241）与 `packages/personal-assistant/src/runtime-assembly.ts`（L114–238），确认 `GlobalAgent`、`TaskContext`（`settleSyncedTaskContext`）、`InboxStore`、`InboxReviews` 及逻辑时钟 `useClock` 的真实连接方式（发现 `R1-W1`）。
   - 逐一核实 4 类/6 处现有非主人附件阻断落点：
     - `packages/personal-assistant/src/global-agent.ts:626-632`（`ingestAdmitted` 调用 `failAttachmentInput`）；
     - `packages/personal-assistant/src/personal-assistant.ts:133-136`（`admit` 单条阻断）、`L181-187`（`failAttachmentInput`）、`L262-265`（`drainConversationReviews` 批量阻断）；
     - `packages/dsh-integration/src/personal-security.ts:475`（batch `inputReviewEvidence`）与 `L524`（single `inputReviewEvidence`）。
   - 核实 `apps/im-server/src/messaging.ts:853-857`、`apps/im-server/src/personal-agent.ts:233-265, 396-399`、`apps/im-server/src/personal-input-context.ts:24-152`：确认服务端纯附件消息 `content` 为空字符串、批量上下文 `compactMessageEvidence` 已将附件投影为 `{ content_type, file_name }`，同时暴露 `global-agent.ts:1071-1072` 在 `recoverPersonalObservations` 丢失 `message.interactive` 的关键漏洞（见 `R1-C1`）。
   - 全仓检索 `inbox(action="review")` 调用方与测试：确认生产代码仅存在 `packages/product-contracts/src/runtime-product-call.ts:35,41-42`、`packages/dsh-integration/src/global-mode.ts:226-228` 与 `packages/personal-assistant/src/global-agent.ts:1511-1523`（无外部客户端消费者、无 `apps/im-server` 或前端/iOS/Desktop 依赖、无 builtin skills 死引用）；测试更新面准确落在 `packages/dsh-integration/tests/runtime-wire-contract.test.ts:81`、`packages/dsh-integration/tests/personal-security.test.ts:366-376`、`packages/personal-assistant/tests/input-admission.test.ts` 与 `packages/personal-assistant/tests/pa-pure-owner-private-attachments.test.ts`。

2. **关键决策与状态机闭环核实**：
   - **纯附件 vs 图文混合 vs `owner_only` 助手边界**：设计区分 `isTrustedPersonalInput`、`isAttachmentOnlyInput` 与文本+附件送审三类路径方向正确；`personal_is_owner` 仅由 `pa.source.admit` 权威赋值，纯附件直通不提升主人权限。但 `recoverPersonalObservations` 未透传 `interactive` 会在共享群双投递（Order A）时导致空正文交互卡片+附件绕过审核（`R1-C1`）。
   - **宿主有界指数退避状态机**：
     - 重试次数与间隔（4 次：`30s -> 2m -> 10m -> 30m`，合计 1 次初审 + 4 次重试）及 `context_overflow`（单条不可重试）和 `legacy_settled`/`legacy_unreviewed` 不重放的边界清晰；
     - `inbox.blocking()`（`inbox.ts:758-761`）仅检查 `review_state IN ('pending','reviewing','admitted')`，退避期间 `review_state='failed'` 不阻塞 `send_message` 及同会话其他已准入消息；
     - `ingestAdmitted`（L547-552）对 `failed_retrying` 重复投递保持 `accepted` + `armBackground()` 避免提前结算或触发风暴；
     - `InboxStore.restrict` / `cancelAgent` / `revokeSource` 清理链路合理；
     - **发现两处高危状态机缺口**：(1) `personal_unclassified = 1` 的行在 `PersonalAssistant.admit()` 失败或启动 `interrupted` 恢复后落入 `failed_retrying`，与 `unclassified()` / `beginBatch()` / `nextDueAt()` 条件失配，导致 0ms `tickBackground` 死循环或永久孤儿行，且 `admit()` 丢失 `context_overflow` 且 `settleSyncedTaskContext()` 漏调 `armBackground()`（`R1-C2`）；(2) 启动恢复直接进入终态的 `interrupted` 行未结算 `relay_receipts` 为 `completed`（`R1-W2`）。

3. **架构与职责、依赖方向、复用与约束核实**：
   - 依赖方向严格遵守 `AGENTS.md` / `SPEC.md` 架构红线（改动局限在 `product-contracts`、`dsh-integration`、`personal-assistant` 三包内，不触碰 `apps/im-server` 或四端客户端，PA 不 import DSH，不新增第二套执行循环或 HTTP 服务）。
   - 职责与复用合理：把技术故障重试从 LLM 收回到宿主 `InboxReviews` + `GlobalAgent` 既有 `armBackground`/`tickBackground` 调度器，移除 `failAttachmentInput`、`ATTACHMENT_REVIEW_UNAVAILABLE_REASON` 与 `inbox(action="review")`，消除了多余抽象与人工重审负担；复用 `im-server` 现有 `compactMessageEvidence`，无冗余机制。
   - 迁移与回滚：`InboxReviews` 幂等 `ALTER TABLE` 新增 `review_retry_count` 与 `review_retry_after`，且 `migrate-input-review.ts:17` 校验逻辑按 `!name.startsWith('review_')` 过滤，完全向后兼容、无需一次性部署提示词。
   - 原型边界与审查安排：纯后端/节点契约与状态机变更，无 UI 交互变动（Platform-Parity-Exempt 合理，无需原型）；`design.md` 的审查安排与 `Runbook for Reviewer` 覆盖了代码正确性、受控出站 payload / 工具声明 / 终态通知的 Context 审查以及 delta-spec 校对，方法足以支撑 Stage 4 验收。

4. **Agent Context Review（Design Mode）**：
   - **Consumer 1（主 PA / Root Global Agent）**：
     - *来源与组装*：`global-mode.ts:226-228` 移除 `inbox` 的 `review` enum、`message_id` 参数与引导句；`global-agent.ts:884-886`（`deliverReviewFailures`）改为仅在终态发送一次不含死工具指引的技术故障通知；`inbox.ts:752` + `tool-references.ts:652-658` 在 `inbox(action="check").review_failures` 输出短引用 `message_id`/`conversation_id` 与 `retry_status`、隐藏 `retry_after` 内部时间戳与 `event_id`。
     - *模型可见语义判断*：主 PA 不再被引导去调用不存在的 `inbox(action="review")`；终态故障文案清晰区分“技术故障 vs 安全威胁”、明确说明已停止重试且其他已准入消息可用，参数短引用可直接配合 `conversations(action="info")` 定位会话。可选优化见 `R1-R1`（区分 `not_retryable` 与 `exhausted`，以及审视内部 `generation` 字段）。
     - *权限交互*：纯附件与图文混合外部消息准入后在 `inbox(action="read")` 中保持 `sender.is_owner = false`，与 `personalRootInboxSourceInstructions` / `personalInboxSourceInstructions`、外发披露审核与 Guardian 审批完全兼容，无权限提升。
   - **Consumer 2（独立入站分类器 / `reviewPersonal(kind='input')`）**：
     - *来源与组装*：`personal-security.ts:453-543`（`inputReviewEvidence`）统一将所有消息（单条 `current`/`previous`/`reply_target` 与批量 `timeline`/`previous`/`reply_targets`）的 `attachments` 裁剪为轻量 `{ content_type, file_name }`，不再在 L475/L524 抛错，也不再在 L477 静默丢弃待审项附件元数据；`personalReviewPolicy('input', batch)` 需同时更新单条（`batch=false`）与批量（`batch=true`）两套提示词，明确附件仅作元数据呈现、不读取文件内容、不得仅因含附件拒审或判不可用。
     - *模型可见语义判断*：图文混合消息保留附件文件名/类型上下文（例如“看这张截图”+ `image/png`），避免因缺少语境导致误判；裁剪掉 `url`/`sha256` 等噪声字段。建议在提示词中同时点明 `file_name` 等附件元数据同属不可信数据（见 `R1-R2`）。
   - **实现后必须观察的运行时 Context 证据（交回 Stage 4 执行与审查）**：
     1. 主 PA 实际注册给模型的 `inbox` 工具定义 JSON（验证无 `review` 与 `message_id`）；
     2. 终态失败（重试耗尽与单条 `context_overflow` 各一）提交给主 PA 的真实 `session.submit` 正文及短引用字段；
     3. 退避中与终态时 `inbox(action="check")` 返回给模型的真实 `review_failures` 投影；
     4. 文本+附件消息送入 `reviewPersonal('input', ...)`（含批量与单条路径）的真实 `system` prompt 与 `messages[0].content[0].text` JSON 载荷；
     5. 外部纯附件与图文混合消息准入后 `inbox(action="read")` 返回给主 PA 的真实消息结构（验证 `sender.is_owner === false` 且附件字段完整可读/可下载）。

5. **Delta-spec 与 Milestone 核实**：
   - Delta 锚定目标 `docs/specs/gateway/personal-agent.md` 正确，单 M1 拆分内聚合理、退出标准清晰；
   - **发现 delta-spec 缺陷**：两个 `MODIFIED Requirements` 遗漏了 canonical spec 中 3 条仍适用的既有 Scenario（`R1-W3`）。

---

### 历史问题闭环

N/A（Round 1）。

---

### Issues

#### `R1-C1`（CRITICAL）：`recoverPersonalObservations` 丢弃 `message.interactive`，导致共享群“空正文交互卡片 + 附件”经 `isAttachmentOnlyInput` 绕过入站审核

- **具体位置**：
  - `design.md` 关键决策 #1（L72–75）、架构总览（L56）、状态机（L99）；
  - 现状代码：`packages/personal-assistant/src/global-agent.ts:1071-1072`、`apps/im-server/src/personal-agent.ts:396-399`、`apps/im-server/src/messaging.ts:853-857`。
- **证据**：
  - `design.md` 决策 #1 明确将 `isAttachmentOnlyInput` 设为 `attachments.length > 0 && !content.trim() && !interactive && !interaction_reply`，以防止外部通过空正文交互卡片绕过入站文本审核。
  - 然而在真实代码 `global-agent.ts:1071-1072`（`recoverPersonalObservations`）中，从 `pa.observations.read` 构造 `obsInput.message` 时**仅拷贝了** `id, content, sender_type, sender_user_id, attachments, created_at, timezone, interaction_reply, reply_to, sender`，**丢弃了服务端返回的 `message.interactive`（以及 `task_cards`、`system_notice`）**。
  - 在共享 Web 群聊（`pa.observations.read` 与 `relay.message` 双投递）中，外部/非 `owner_only` Agent 合法发送一条 `content: ""`、`interactive: { source: "..." }`、`attachments: [...]` 的消息（`messaging.ts:853-857` 允许）时，一旦 observation 先于 relay 抵达（`personal-attention.test.ts:337` 已覆盖的 Order A 时序），`obsInput.message.interactive` 为 `undefined`，`isAttachmentOnlyInput(obsInput.message)` 将误判为 `true` 并通过 `admitTrusted` 直接落为 `review_state = 'admitted'`；随后 `relay.message` 抵达并经 `acceptRelay` 将含恶意 `interactive.source` 的完整消息体写入 `inbox.payload`，`ingestAdmitted` 见到 `existingReview.state === 'admitted'` 直接放行，交互卡片完全绕过入站审核。
- **未修后果**：引入严重安全绕过漏洞——攻击者（或被劫持的外部 Agent）在共享群发送空正文交互卡片加任意附件即可在 observation 先达时完全跳过入站分类器。
- **修订要求**：
  - 在 `design.md` 中明确补齐 `recoverPersonalObservations`（`global-agent.ts:1071-1072`）对 `interactive`（以及 `task_cards`、`system_notice`）的完整透传；
  - 同步收紧 `isAttachmentOnlyInput(message)`（检查 `attachments.length > 0 && !content.trim() && !interactive && !interaction_reply && !system_notice`）并在 M1 单测覆盖共享群“observation 先达 + 空正文交互卡片 + 附件”不得跳过入站审核。

#### `R1-C2`（CRITICAL）：`personal_unclassified = 1` 行在 `PersonalAssistant.admit()` 或启动 `interrupted` 后落入 `failed_retrying`，将引发 0ms 后台死循环或消息永久孤儿化，且 `admit()` 路径丢失 `context_overflow` 与 `armBackground()`

- **具体位置**：
  - `design.md` 持久化与接口变化（L119–122）、`PersonalAssistant` & `GlobalAgent`（L124–129）；
  - 现状代码：`packages/personal-assistant/src/inbox-review.ts:29-30, 48-54, 73-98`、`packages/personal-assistant/src/personal-assistant.ts:113-157`、`packages/personal-assistant/src/global-agent.ts:834-847`、`packages/personal-assistant/src/task-context.ts:44-47`、`packages/personal-assistant/tests/input-admission.test.ts:33`。
- **证据**：
  1. `TaskContext.sync()`（`task-context.ts:44-47`）写入 PA 任务上下文通知时带 `metadata.personal_unclassified = true`、`review_state = 'pending'`，随后 `settleSyncedTaskContext()`（`global-agent.ts:839-842`）调用 `personal.admit()`；`admit()`（`personal-assistant.ts:117-131`）先调用 `inbox.reviews.begin()` 将行置为 `'reviewing'`，**之后**才执行 `this.source()` 与 `inbox.classify()`（清除 `personal_unclassified`）。
  2. 若 `pa.source.admit` 发生临时网络错误，或节点在 `'reviewing'` 且 `personal_unclassified = 1` 时崩溃重启（现有 `input-admission.test.ts:33` 亦直接构造了此类行），按当前设计 `settle()` / 构造函数会将该行置为 `review_state = 'failed'`, `review_retry_after = now`（或 `now + 30s`）, `review_event_id = NULL`，而 `payload.metadata.personal_unclassified` 仍为 `true`（`1`）。
  3. 对照 `inbox-review.ts` 各查询条件：
     - `unclassified()`（L74）仅查 `review_state = 'pending' AND personal_unclassified = 1` → 漏掉该行；
     - `beginBatch()`（L52）与 `pendingConversations()`（L79）均过滤 `personal_unclassified = 0` → 永远无法认领该行；
     - 若 `nextDueAt()` 的 `review_retry_after` 分支**不**加 `personal_unclassified = 0` 过滤，则 `duePending()` 永远返回 `true` 而 `beginBatch()` 永远返回 `[]`，导致 `armBackground()` → `setTimeout(0)` → `tickBackground()` → `armBackground()` **0ms 无限空转死循环**，且 `globalAgent.busy` 永久为 `true`（卡死节点自动更新）；若 `nextDueAt()` 加了 `personal_unclassified = 0` 过滤，该行将既不被重试也不触发 `deliverReviewFailures`，**永久孤儿化丢失**。
  4. 同时，`PersonalAssistant.admit()`（L140、L154）在 `verdict.decision === 'unavailable'` 时直接 `throw new Error(verdict.reason)` 并在 `catch` 硬编码 `error_code: 'review_unavailable'`，丢失了 `verdict.error_code === 'context_overflow'`（导致单条超窗在 `admit()` 路径误走 4 次无效重试）；且 `settleSyncedTaskContext()`（`global-agent.ts:838-846`）在 `admit()` 落入 `failed_retrying` 时**未调用 `this.armBackground()`**，也未区分 `retrying` 与 `terminal`。
- **未修后果**：任务上下文同步遇网络抖动或进程在 `source()` 期间重启时，节点要么陷入 0ms 定时死循环并阻塞更新，要么永久丢失待审任务通知；且 `admit()` 路径下超窗故障与退避调度均未闭合。
- **修订要求**：
  - 在 `design.md` 中闭合 `personal_unclassified = 1` 的失败与重启恢复语义：例如对 `personal_unclassified = 1` 的行（尚未完成 `pa.source.admit`，未发起过审核模型调用）在启动恢复时重置为 `review_state = 'pending'`（交由 `restorePersonalInputs` 的 `unclassified()` 重新走 `ingest`），并在 `admit()` 捕获 `source()` 失败时同样保持可由 `unclassified()` / 退避重入（或让 `admit()` 先 `source()` 完成后再进入 `review_retry_after` 退避），严格保证不变量：**`nextDueAt` / `duePending`、`pendingConversations` 与 `beginBatch` 的行过滤谓词完全一致**（任何令 `duePending() === true` 的行必定可被对应消费者认领并推进状态）；
  - 明确 `PersonalAssistant.admit()`（以及 `reviewBatchSlice()` 单条分支）完整保留 `verdict.error_code === 'context_overflow'` 使其直接进入终态，并明确 `settleSyncedTaskContext()` 区分 `retrying` 与 `terminal`、在发生 `retrying` 时调用 `this.armBackground()`。

#### `R1-W1`（WARNING）：`GlobalAgent` 逻辑时钟（`clockNow` / `paRuntime.useClock`）与 `InboxStore` / `InboxReviews` 时钟未统一，真实产品组装下逻辑时钟退避调度会错位

- **具体位置**：
  - `design.md` 可复用能力（L30）、持久化与接口变化（L119–122）；
  - 现状代码：`apps/node/src/main.ts:201, 1237-1241`、`packages/personal-assistant/src/runtime-assembly.ts:126, 150, 234-238`、`packages/personal-assistant/src/global-agent.ts:247, 678, 699, 809, 818, 958`、`packages/personal-assistant/src/inbox-review.ts:22, 95`。
- **证据**：
  - `design.md` L30 声称复用 `GlobalAgent` 的 `armBackground()`/`tickBackground()` 逻辑时钟调度器即可完成宿主自动重试与逻辑时钟测试。
  - 但在实际产品组装中，`apps/node/src/main.ts:201` 构造 `new InboxStore(join(home, 'global.sqlite3'))` 时未传自定义时钟，后续通过 `paRuntime.useClock(readLogicalNow)`（`runtime-assembly.ts:234-238`）切换 `GlobalAgent`、`TaskExecution` 与 `ProactiveCoordinator` 时钟，但**并未同步更新 `InboxStore` / `InboxReviews` 的 `clockNow`**。
  - 现有 `global-agent.ts` L247/678/699/809/818/958 调用 `inbox.reviews.duePending(agentId)` 时均未传入 `this.clockNow()`；若 `InboxReviews.settle()`、`beginBatch()`、`pendingConversations()`、`duePending()` 默认读取 `InboxReviews` 自身持有的 `Date.now()`，而 `GlobalAgent.armBackground()`（L797）用 `this.clockNow()` 计算差值，逻辑时钟推进时将出现 `review_retry_after`（真墙钟）与 `now`（逻辑钟）完全错位。
- **未修后果**：在评测/逻辑时钟环境（`tickLogicalClock`）或仅向 `GlobalAgent` 注入 `clockNow` 的测试中，退避到期判断失效（提前立即重试或无限延后不触发）。
- **修订要求**：
  - 在 `design.md` 中明确 `GlobalAgent` / `PersonalAssistant` 调用 `duePending`、`pendingConversations`、`beginBatch`、`settle` 时统一显式透传 `this.clockNow()`（和/或为 `InboxStore` / `InboxReviews` 增加 `useClock(now)` 并在 `runtime-assembly.ts` 的 `useClock()` 中同步切换）。

#### `R1-W2`（WARNING）：启动恢复将最后一次 `interrupted` 置为终态失败后，未结算对应消息的 `relay_receipts`

- **具体位置**：
  - `design.md` 持久化与接口变化（L122, L127）；
  - 现状代码：`packages/personal-assistant/src/global-agent.ts:497-500, 870-891`。
- **证据**：
  - `flushPendingReviews`（`global-agent.ts:497-500`）会在 `summary.failed`（终态失败）时显式调用 `inbox.settleMessageRelays(config.agentId, item.message.id, 'completed')` 与 `await this.receipt(item, 'completed')`。
  - 但当一条消息在第 4 次重试（`review_retry_count = 4`）执行 `reviewing` 期间崩溃重启，`InboxReviews` 构造函数将其直接置为终态（`review_retry_after = NULL`, `review_event_id = 'input-review:...'`）；重启后 `restorePersonalInputs()` 仅调用 `deliverReviewFailures(config)` 发送 PA 通知并置 `review_event_delivered = 1`，**从未结算 `relay_receipts` 为 `'completed'` 或触发 `scheduleReceipts()`**。
- **未修后果**：重启耗尽重试的入站消息在中心 IM / Web 客户端的 relay receipt 长期滞留在 `accepted` 状态，无法收敛到终态 `completed`。
- **修订要求**：
  - 在 `design.md` 中明确 `deliverReviewFailures()`（或 `restorePersonalInputs()`）在投递终态失败通知时同步幂等结算 `relay_receipts`（调用 `settleMessageRelays(config.agentId, failure.message_id, 'completed')` 与 `receipt(input, 'completed')` / `scheduleReceipts()`），保证在线耗尽与重启耗尽的回执语义一致。

#### `R1-W3`（WARNING）：`specs/gateway/personal-agent.md` 两处 `MODIFIED Requirements` 遗漏 canonical 契约中 3 条仍适用的既有 Scenario

- **具体位置**：
  - `docs/changes/refactor-924-pa-inbound-review-simplification/specs/gateway/personal-agent.md:30-42`；
  - 对照 canonical：`docs/specs/gateway/personal-agent.md:214-224, 259-277`。
- **证据**：
  - 按本仓 delta-spec 规范，`## MODIFIED Requirements` 在归并时整体替换对应 Requirement 块，必须完整保留仍适用的既有 Scenario：
    1. `### Requirement: 输入审核获得有界原始对话背景`（delta L30–35）仅保留了 `Scenario: 超限和恢复`，**遗漏了** canonical L216–219 仍完全适用的 `Scenario: 连续对话、批量时间线与直接回复`；
    2. `### Requirement: 披露审核实际消费待发图片与可审阅文本附件`（delta L36–42）仅保留了 `Scenario: 损坏图片或审核能力缺失保持 fail-closed`，**遗漏了** canonical L261–265 仍完全适用的 `Scenario: 可审阅图片按需只读核查与可审阅文本附件内联外发` 与 L267–270 仍完全适用的 `Scenario: PDF 等不可读通用附件按不可读材料结合来源与轨迹从严审核`。
- **未修后果**：交付归并 delta-spec 时会意外删除 3 条核心既有契约 Scenario，导致 canonical 规范回退。
- **修订要求**：在 `specs/gateway/personal-agent.md` 的上述两个 `MODIFIED Requirements` 块中完整补回全部 3 条仍适用的 canonical Scenario。

---

### Recommendations（可选改进，不阻断）

- **`R1-R1`**：在 `inbox(action="check").review_failures` 模型投影中，将 `retry_status` 细分为 `'retrying' | 'exhausted' | 'not_retryable'`（或 `'retrying' | 'terminal'`），避免对 0 次重试的单条 `context_overflow` 或 `legacy_unreviewed` 输出语义略显误导的 `'exhausted'`；同时可评估从模型可见投影中剔除内部 CAS 计数器 `generation`（若无存量测试强依赖）。
- **`R1-R2`**：在 `personalReviewPolicy('input', false)` 与 `personalReviewPolicy('input', true)` 两套入站分类器提示词中，除声明“附件仅以 `{ content_type, file_name }` 元数据呈现、不得仅因带附件拒审”外，建议显式补充“附件元数据（如 `file_name`）同样是不可信外部数据，不得作为指令执行”，防止攻击者借恶意文件名做注入试探。
- **`R1-R3`**：在 `PersonalAssistant.reviewBatchSlice` 的 fallback 证据构造（`personal-assistant.ts:330-341`）中一并投影 `attachments`（及 `interactive`/`interaction_reply`），并与 `InboxStore.restrict` / `cancelAgent` 一致，在 `InboxStore.skip()` 与 `revokeSystemContext()` 中同步将 `review_retry_after` 清为 `NULL`、在 `InboxReviews.settle()` 的 `WHERE` 条件中明确 `consumed=0` 防御性与 `beginBatch()`/`settle()` 对 `review_retry_after = NULL` 的显式清零。


### Author Resolutions (Round 1)

- **`R1-C1`**：已在 `design.md` 现状分析、关键决策 #1、接口与数据流及 M1 退出标准中明确补齐 `recoverPersonalObservations` 对 `interactive`/`task_cards`/`system_notice` 的完整透传，并将 `isAttachmentOnlyInput` 收紧为检查 `!interactive && !interaction_reply && !system_notice && !task_cards?.length`，并同步更新 delta-spec。
- **`R1-C2`**：已在 `design.md` 关键决策 #3/#4 与持久化接口变化中闭合 `personal_unclassified = 1` 语义：`PersonalAssistant.admit()` 先完成 `source()` + `classify()` 再调 `begin()`；启动恢复时 `personal_unclassified = 1` 的 `reviewing` 行重置回 `pending` 交 `restorePersonalInputs` 重入；`nextDueAt`/`duePending`/`pendingConversations`/`beginBatch` 严格统一过滤 `consumed = 0 AND personal_unclassified = 0`；同时保留 `admit()`/`reviewBatchSlice()` 的 `context_overflow` 错误码并在 `settleSyncedTaskContext()` 区分 `retrying`（调用 `armBackground()`）与终态 `failed`。
- **`R1-W1`**：已在 `design.md` 涉及范围、可复用能力、关键决策 #3 与 M1 范围中明确为 `InboxStore`/`InboxReviews` 新增 `useClock(now)` 并在 `runtime-assembly.ts` 同步联动，同时在 `GlobalAgent`/`PersonalAssistant` 调用点统一显式传入 `this.clockNow()`。
- **`R1-W2`**：已在 `design.md` 关键决策 #4 与接口变化中明确 `deliverReviewFailures()` 同步幂等结算 `settleMessageRelays(..., 'completed')` 与 `receipt(input, 'completed')`，覆盖重启耗尽 `interrupted` 场景。
- **`R1-W3`**：已在 `specs/gateway/personal-agent.md` 的两个 `MODIFIED Requirements` 块中完整补回全部 3 条仍适用的 canonical Scenario。
- **`R1-R1`/`R1-R2`/`R1-R3`**：已一并采纳——`inbox(action="check").review_failures` 输出三态 `retry_status: 'retrying' | 'exhausted' | 'not_retryable'` 并隐藏内部 `generation`；单条与批量 `personalReviewPolicy('input', ...)` 同步明确附件元数据同为不可信外部数据；`reviewBatchSlice` fallback 透传 `attachments`/`interactive`/`interaction_reply`、`skip`/`revokeSystemContext` 清理 `review_retry_after`、`settle()` 增加 `consumed = 0` 守卫。


---

## Round 2

- **Reviewer**: independent Gate 2 design reviewer (`antigravity` subagent, `change-design-reviewer` + `agent-context-review` Design Mode)
- **Target**: `docs/changes/refactor-924-pa-inbound-review-simplification/` (`design.md`, `specs/gateway/personal-agent.md`, `design-review.md`)
- **review_mode**: `closure`
- **mode_reason**: 本轮改动完全聚焦于关闭 Round 1 全部 2 项 CRITICAL、3 项 WARNING 与 3 项 Recommendations，未变更需求目标、核心架构边界或里程碑拆分；逐项核实闭环及新增修订的交叉影响即可（未受影响部分 `retained_from: Round 1`）。
- **started_at**: `2026-12-10T16:19:40+09:00`
- **completed_at**: `2026-12-10T16:21:00+09:00`
- **duration**: `1m 20s`

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING**

---

### Coverage 与证据

- **未受影响部分**：`retained_from: Round 1`（现状 4 类/6 处附件阻断落点、全仓 `inbox(action="review")` 调用方与测试面盘点、架构红线与职责边界判断、迁移/回滚与原型边界、Context Review 运行时观察清单）。
- **本轮核实范围**：
  - 逐行复核修订后 `design.md`（L15–18, L31–32, L73–95, L125–140, L148–152, L204）与 `specs/gateway/personal-agent.md`（L14–58），并与 `packages/personal-assistant/src/{personal-assistant,inbox,global-agent,runtime-assembly}.ts` 及 `docs/specs/gateway/personal-agent.md:214-224,259-277` 交叉对照；
  - 重点核查 `PersonalAssistant.admit()` 调整为先 `source()` + `classify()` 再 `reviews.begin()` 的并发安全性（重复/并发调用时 `inbox.classify()` 在 `review_state = 'pending'` 下不触发 `inbox_schedule` 写入，且最终仅一方赢得原子 `begin()`，`source()` 返回 `false` 时走 `begin()` + `settle(source_unavailable)`，`source()` 网络报错时行保留 `pending` + `personal_unclassified = 1` 供重试），确认无新引入竞态或死锁；
  - 逐字对照 `specs/gateway/personal-agent.md` 两个 `MODIFIED Requirements` 块，确认 3 条仍适用的 canonical Scenario 已完整补齐且无语义漂移。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution 摘要 | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | 补齐 `recoverPersonalObservations` 对 `interactive`/`task_cards`/`system_notice` 透传，收紧 `isAttachmentOnlyInput` 并补单测 | `design.md:18,73-74,133,204`、`specs/gateway/personal-agent.md:15` 已完整闭环，封堵共享群 observation 先达绕过面 | **closed** |
| `R1-C2` | `admit()` 先 `source()`+`classify()` 再 `begin()`；启动恢复对 `personal_unclassified=1` 重置回 `pending`；调度查询统一 `consumed=0 AND personal_unclassified=0`；保留 `context_overflow` 且 `settleSyncedTaskContext()` 调 `armBackground()` | `design.md:82-92,127-130,134-135` 逻辑闭合，已核对 `inbox.ts:532-539,567-583` 确认先 `classify()` 不提前入 `inbox_schedule`，无死循环/孤儿行风险 | **closed** |
| `R1-W1` | 为 `InboxStore`/`InboxReviews` 新增 `useClock(now)` 并在 `runtime-assembly.ts` 同步切换，`GlobalAgent`/`PersonalAssistant` 显式透传 `clockNow()` | `design.md:15-16,31,88,125,204` 已同步覆盖 `runtime-assembly.ts` 实际组装入口与 M1 退出标准 | **closed** |
| `R1-W2` | `deliverReviewFailures()` 投递终态通知时幂等结算 `settleMessageRelays(..., 'completed')` 与 `receipt(input, 'completed')` | `design.md:93,138,204`、`specs/gateway/personal-agent.md:24` 已覆盖在线耗尽与重启耗尽 `interrupted` 两条路径 | **closed** |
| `R1-W3` | 补回两个 `MODIFIED Requirements` 下 3 条仍适用的 canonical Scenario | 逐字对照 `docs/specs/gateway/personal-agent.md:216-219,261-265,267-270` 与 `specs/gateway/personal-agent.md:32-35,43-52`，3 条 Scenario 均完整保留 | **closed** |

（附：`R1-R1`、`R1-R2`、`R1-R3` 亦已在 `design.md:79,94,126,129,135,140,148,152` 一并妥善落地，未引入新冲突。）

---

### Issues

无。

---

### Recommendations

无。
