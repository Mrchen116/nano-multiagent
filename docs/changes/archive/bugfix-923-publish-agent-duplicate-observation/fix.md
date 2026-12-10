# bugfix-923: 修复 `Messaging.publishAgent` 及卡片消息对同一 `message_id` 向 `pa_source_events` 重复写入观察记录

## Relations

- Related: `feat-920`、`refactor-919`、`refactor-800`、`feat-616`

## 原始报告

排查并修复 `Messaging.publishAgent` 对同一条消息向 `pa_source_events` 写入 2 条重复观察记录的问题（源自 PR #700 / `feat-920` 中 `fast-check` 模型测试暴露的现象）。

背景事实（基于 `origin/develop` `d25f42457`）：
1. `apps/im-server/src/messaging.ts:799-808`：`publishAgent` 在事务内调用 `insertMessage(..., "completed", { publish: false })` 写入了一条 `delivery_status='completed'` 的 `message.created` 事件（触发 `schema.sql:personal_observation_event` 写入第 1 条 `pa_source_events`），紧接着第 808 行又调用 `records.chatEvent(id, m.id, { type: 'message.completed', ... }, 'completed')` 写入第 2 条事件（再次触发写入第 2 条 `pa_source_events`）。
2. 因为 `pa_source_events` 唯一键是 `(binding_id, source_event_id)` 而非 `(binding_id, message_id)`，同一条 `publishAgent` 消息会产生 2 行 `pa_source_events` 并多触发一次 PA 唤醒（虽然下游 `InboxStore` 按 `message_id` 去重）。
3. `apps/im-server/tests/messaging-model-oracle.ts` 中 `PublishAgentCmd` 目前因此放宽为 `expectObservation: "at_least_one"`；修复后应同步收紧回 `"exact_one"` 并跑通 `messaging-model-invariants.test.ts`（含 `FC_NUM_RUNS=100`）与全量 `im-server` 回归（确认不影响前端/外部依赖 `message.completed` 事件的逻辑）。

请按本仓 `AGENTS.md` 与 `docs/development/change-workflow.md` 流程（基于最新 `origin/develop` 开隔离 worktree、建立 Bugfix lite change unit）先核实 `message.completed` 事件消费者与触发器去重方案（例如触发器防重复 vs 事件发射去重），对齐后再推进修复、审查与提 PR。

## 现象 / 复现

1. **`Messaging.publishAgent` 对同一条消息写入 2 条 `pa_source_events` 并唤醒 PA 2 次**：
   - 在主人参与且被 PA 旁观（或非主人专属私聊但主人参与）的会话中，非 PA 的 Global Agent 调用 `Messaging.publishAgent`（`apps/im-server/src/messaging.ts:790-808`）发送一条消息。
   - 事务内 `insertMessage(..., 'completed', { ..., publish: false })`（经 `message-records.ts:553`）向 `conversation_events` 插入第 1 条事件 `E1`（`event_type='message.created'`, `delivery_status='completed'`），触发 `schema.sql:592-617` 的 `personal_observation_event` 向 `pa_source_events` 插入第 1 行（`kind='message.created'`, `source_event_id=E1.event_id`）；事务提交后第 807 行 `this.publishMessages([m])`（`messaging.ts:1127`）调用 `this.wakePersonalEvent(E1.event_id)` 唤醒 PA 第 1 次。
   - 紧接着第 808 行 `this.records.chatEvent(id, m.id, { type: 'message.completed', data: { content: m.content, token_usage: null } }, 'completed')` 向 `conversation_events` 插入第 2 条事件 `E2`（`event_type='message.completed'`, `delivery_status='completed'`），再次触发 `personal_observation_event` 向 `pa_source_events` 插入第 2 行（`kind='message.completed'`, `source_event_id=E2.event_id`），并经 `publishEvent`（`messaging.ts:174`）调用 `this.wakePersonalEvent(E2.event_id)` 唤醒 PA 第 2 次。
   - `apps/im-server/tests/messaging-model-oracle.ts:311` 中 `PublishAgentCmd` 因此被迫放宽为 `expectObservation: "at_least_one"`；若改为 `"exact_one"`，运行 `pnpm exec vitest run apps/im-server/tests/messaging-model-invariants.test.ts` 立即因 `obsRows.length === 2` 失败。
2. **同类先写 `message.created('completed')` 再写 `message.completed('completed')` 的卡片消息写路径存在同源重复观察与潜在队列卡死风险**：
   - 普通全局 Agent 在与主人的私聊（`cid != b.conversation_id`，主人为参与者）中创建凭证请求卡（`apps/im-server/src/credential-requests.ts:541-601` 及后续结算 L696/850/975/1002/1050/1076/1116/1154）、事件源提案卡（`apps/im-server/src/event-source-proposals.ts:276-313, 367-373`）或 Worker 权限审批卡（`apps/im-server/src/worker-permission-cards.ts:56, 105`）时，均先以 `delivery_status='completed'` 插入 `message.created`，再在建卡或结卡时对同一 `message_id` 写入 `message.completed('completed')`，同样会对同一 `message_id` 产生 2~3 条 `pa_source_events`。
   - 尤其在 `WorkerPermissionCards.finish()`（`worker-permission-cards.ts:100, 105`）中，结卡会原地修改 `messages.content`（追加审批结果标签）后再发 `message.completed`：若 PA 已先消费第 1 条 `message.created` 观察并落入 `InboxStore`，后续消费第 2 条 `message.completed` 观察时读取到新 `content`，会在 `packages/personal-assistant/src/inbox.ts:361-363` 触发 `Error: Relay input identity conflict`，导致 `recoverPersonalObservations`（`packages/personal-assistant/src/global-agent.ts:1100-1103`）留下永久 `pending` 事件并中断同轮后续观察拉取。

## 根因

- **代码定位**：
  - `apps/im-server/src/schema.sql:547-552, 592-617`（`pa_source_events` 唯一约束与 `personal_observation_event` 触发器）；
  - `apps/im-server/src/messaging.ts:177-179, 790-808, 1127`（`publishAgent` 双事件写入与按 `source_event_id` 触发的 `wakePersonalEvent`）。
- **历史演进与为什么会进来**：
  - **功能引入点**：`feat-616`（`cf1befff9`）引入 `pa_source_events`（唯一键 `UNIQUE(binding_id, source_event_id)`）与触发器 `personal_observation_event`，同时监听 `'message.created'` 与 `'message.completed'`。其原始意图是统一覆盖两类消息生命周期：真人/系统消息仅写 `message.created`（非 `running`），而 Single-Thread 流式回复在 `turn_start` 写 `message.created(delivery_status='running')` 空占位、在流结束写 `message.completed(delivery_status='completed')`。
  - **双事件契约引入点**：`39f159d9f` 及后续 `refactor-800`（`43d69477b`）、`6a0dc19f1` 在 `Messaging.publishAgent` 中同时写入终态 `message.created(delivery_status='completed')` 与 `message.completed(delivery_status='completed')`，使所有客户端与 E2E 监听者无需区分 Agent 是流式（Single-Thread）还是非流式显式发布（Global `publishAgent`），均可统一消费 `message.completed` 完成信号。
  - **暴露过程**：`refactor-919`（`107fdb9d4`）在 `personal_observation_event` 中加入 `AND NEW.delivery_status != 'running'`，消除了 Single-Thread `turn_start` 的空壳观察（使其收敛为单条 `message.completed` 观察）；但非流式 `publishAgent`（以及凭证卡/提案卡/Worker 权限卡）的两条事件均为 `delivery_status='completed'` 且具有不同的 `conversation_events.event_id`，`UNIQUE(binding_id, source_event_id)` 无法按消息身份去重，随后被 `feat-920`（`0c0726bdd`）的 `fast-check` 状态机不变量 I2 检出。
- **原始设计意图与修复必须保住的不变量**：
  1. **保留 `publishAgent` 及卡片流的 `message.completed` 对外事件契约**：
     - Web 前端无 `notification_hint` 兼容累加器（`src/IM/frontend/src/features/notifications/agent-completion-accumulator.ts:88-120`）对非交互卡片的 `publishAgent` 文本/附件消息在 `message.created` 时记入 `pendingByMessageId`，依赖后续 `message.completed` 生成完成提醒并清理 `sessionStorage`；主分支 `use-global-message-toast.ts:351` 也依赖 `message.completed` 刷新会话列表查询。
     - Desktop 原生通知回退分类器（`apps/desktop/src/notifications.rs:687-774, 1553-1574`）对非卡片 Agent 消息同样依赖 `message.completed`。
     - 服务端多端通知对账测试（`apps/im-server/tests/notification-parity.test.ts:226-258`）、直聊话题事件测试（`apps/im-server/tests/thread-unread-navigation.test.ts:214-230`）及关键路径 E2E（`tests/e2e/critical_paths/*.py` 的 `ws.wait_for_event("message.completed")`）均依赖 `message.completed` 正常写入 `conversation_events` 并向 WebSocket 广播。
  2. **PA 消息观察满足“单绑定 × 单终态消息至多 1 条观察记录 + 至多 1 次唤醒”**：
     - Single-Thread 流式回复在 `turn_start`（`delivery_status='running'`）时仍保持 0 条观察，在终态 `message.completed`（排除 `agent_disabled` / `collaboration_scope_restricted` 拆解事件）时恰产生 1 条 `pa_source_events` 并唤醒 1 次。
     - 真人消息、`publishAgent` 非流式 Agent 消息及各类带 `message.created('completed')` + `message.completed('completed')` 的卡片消息，在符合观察条件时对同一 `(binding_id, message_id)` 仅产生 1 条 `pa_source_events` 且仅在事务提交后唤醒 PA 1 次。
     - 无主人参与的 PA 私聊（如双 Agent 私聊）继续只走 `relay_tasks`，`pa_source_events` 保持 0 条。
  3. **兼容存量数据库升级**：
     - 存量 SQLite 库（含生产库与评测快照）历史上可能已存在同一 `(binding_id, message_id)` 且 `dedupe_key IS NULL` 的重复已处理行；数据库启动与迁移不得在打开存量库时因历史重复行建唯一索引报错崩溃，同时升级前已写入 `pa_source_events` 的消息在升级后收到后续 `message.completed` 时也不得再次产生重复观察。

Platform-Parity-Exempt: 本次修复仅收敛 `apps/im-server` 内部 PA 观察入队去重与后端测试不变量，对外 HTTP/WebSocket 事件帧（含 `message.created`、`message.completed` 及 `notification_hint`）与共享契约零变更，Web、Desktop、iOS 与 Node 客户端无需同步改动。

## 契约增量说明

`no spec delta`：本次修复恢复现有规范（`docs/specs/im/personal-agent.md`）对非 `running` 终态消息单次进入 PA 观察与提交后唤醒的既有保证，不改变任何对外 HTTP/WebSocket 事件结构、`notification_hint` 或共享契约字段，无需修改 `docs/specs/`。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与不变量回归审查 | 1) 同一 `(binding_id, message_id)` 在 `publishAgent`、流式回复、系统拆解及卡片状态流转下是否严格最多产生 1 条 `pa_source_events` 与 1 次提交后 PA 唤醒；2) `message.completed` WebSocket 广播与 `notification_hint` 是否保持无损；3) 存量含历史重复行的 SQLite 库打开与迁移是否安全幂等；4) `messaging-model-oracle.ts` 收紧为 `"exact_one"` 后 `FC_NUM_RUNS=100` 与全量 `im-server` 回归是否通过 | `change-code-review` | 独立代码审查核对最终 diff，实测 `FC_NUM_RUNS=100` 模型化不变量测试、存量库升级/去重单测、全量 `apps/im-server` 测试及本地契约/文档/多端门禁 |

## 修复

1. **`pa_source_events` 触发器与唯一部分索引按 `(binding_id, message_id)` 消息级去重**：
   - 在 `apps/im-server/src/schema.sql` 的 `pa_source_events` 表定义补齐 `dedupe_key TEXT`，同步声明部分唯一索引 `pa_source_events_dedupe(binding_id, dedupe_key) WHERE dedupe_key IS NOT NULL` 与消息查询索引 `pa_source_events_binding_message(binding_id, message_id) WHERE message_id IS NOT NULL`。
   - 更新 `personal_observation_event` 触发器：在 `INSERT OR IGNORE INTO pa_source_events` 时写入 `dedupe_key = CASE WHEN NEW.message_id IS NOT NULL THEN 'message:' || NEW.message_id END`，并增加 `AND (NEW.message_id IS NULL OR NOT EXISTS (SELECT 1 FROM pa_source_events existing WHERE existing.binding_id=b.binding_id AND existing.message_id=NEW.message_id AND existing.kind IN ('message.created','message.completed')))`。新消息由唯一索引硬约束去重；升级前 `dedupe_key IS NULL` 的在途存量消息在升级后收到后续 `message.completed` 时亦由 `NOT EXISTS` 拦截，且历史重复行不会因无条件唯一索引阻塞启动。
   - 在 `apps/im-server/src/db.ts` 执行 `schema.sql` 前对已存在的 `pa_source_events` 表幂等补齐 `dedupe_key` 列，兼容未携带该列的早期存量库与直接执行 `schema.sql` 的新库。
2. **`Messaging.publishAgent` 同事务落库 `message.completed` 并保持提交后有序广播与单次唤醒**：
   - 在 `apps/im-server/src/messaging.ts` 的 `publishAgent()` 事务内以 `publish = false` 落库 `message.completed` 事件（与 `message.created`、`agent_message_dispatch_log`、`relay_tasks` 同事务原子提交）；事务提交后依次调用 `this.publishMessages([m], { deferDelivery: true })`（广播 `message.created` 并按 `source_event_id` 唤醒 PA 1 次）、`this.publishCommitted(completedFrame)`（广播 `message.completed`，不重复触发唤醒查询）与 `this.deliverRelays(...)`。
   - 对其他写路径（如 `WorkerPermissionCards`、`CredentialRequestsService`、`EventSourceProposals` 或手工 `records.chatEvent(..., 'message.completed')`），第 2 条事件因未向 `pa_source_events` 插入新行，`wakePersonalEvent(eventId)` 按 `WHERE e.source_event_id=?` 查询亦自动跳过第 2 次唤醒。
3. **收紧 `fast-check` 状态机不变量并补充回归测试**：
   - 在 `apps/im-server/tests/messaging-model-oracle.ts` 移除 `"at_least_one"` 放宽枚举，将 `PublishAgentCmd` 的 `expectObservation` 收紧回 `"exact_one"`。
   - 在 `apps/im-server/tests/messaging-model-invariants.test.ts` 新增定向回归测试，验证：(a) `publishAgent` 同时向 WebSocket 广播 `message.created` 与 `message.completed`，但仅写入 1 条带 `dedupe_key = 'message:<id>'` 的 `pa_source_events` 并仅唤醒 PA 1 次；(b) `WorkerPermissionCards.create()` → PA 读取并写入 `InboxStore` → `finish()` 修改正文并发射 `message.completed` 全链路保持单条观察、无 `Relay input identity conflict`；(c) 无 `dedupe_key` 列且含历史重复 `(binding_id, message_id)` 行的存量 SQLite 库经 `openDatabase()` 无错升级，且升级前消息在升级后收到 `message.completed` 仍保持单条观察。

## 验证

- **修复前失败复现（Red）**：先将 `messaging-model-oracle.ts` 中 `PublishAgentCmd` 收紧为 `"exact_one"`，运行 `FC_SEED=42 pnpm exec vitest run apps/im-server/tests/messaging-model-invariants.test.ts` 稳定失败并收缩出最小反例 `[PublishAgent(c_grp,ga,text)]`（`I2 expected single observation: expected 2 to be 1`）。
- **修复后模型化不变量与定向验证（Green）**：
  - `FC_SEED=42 pnpm exec vitest run apps/im-server/tests/messaging-model-invariants.test.ts` → `3/3 passed`；
  - `FC_NUM_RUNS=100 pnpm exec vitest run apps/im-server/tests/messaging-model-invariants.test.ts` → `3/3 passed`（100 轮随机命令序列全部通过）。
- **全量 `apps/im-server` 回归**：`apps/im-server/tests/` 全部 135 个测试套件（含 3 个前端合同套件与 `notification-parity`、`thread-unread-navigation`、`worker-permission-cards` 等）共 678 项测试全部通过。
- **构建、契约、文档与多端门禁**：`pnpm build`、`pnpm typecheck`、`pnpm check:client-contracts`、`pnpm inventory:contracts`、`pnpm check:ios-runtime`、`git diff --check`、`./scripts/docs-check`、`python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-923-publish-agent-duplicate-observation`、`NANO_TEST_BASE_REF=origin/develop pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py -q` 全部通过。
- **独立代码审查与收口**：独立 `change-code-review` 结论为 `Approved`（`0 findings`），详见 [review.md](review.md)。
