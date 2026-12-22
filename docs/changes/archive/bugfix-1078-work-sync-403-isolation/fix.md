# bugfix-1078-work-sync-403-isolation

- **类型**：Bugfix lite
- **分支**：`unit/bugfix-1078-work-sync-403-isolation`
- **基线**：`origin/develop`（`9088db43e`）

Platform-Parity-Exempt: 仅修复 Node/PA 运行时内部 `WorkSync` 对 HTTP 403 的重试/隔离滚动机制与节点重连时删除 redaction 的启动顺序，不涉及 Web/Desktop/iOS 客户端界面或共享前后端契约变更。

## 现象与复现

1. **单条 HTTP 403 毒事件头阻塞整节点所有 Agent（问题 #3）**
   - 节点上所有 Global Agent 共用同一条 Work journal。
   - 当某条事件（例如手动从 `config.yaml` 删除的 Agent 残留事件、worker 事件类型/归属非法、或 `session_linked` 的 `parent_session_id` 不匹配）被 IM 持续返回 `403 scope_not_allowed` 时，`WorkSync` 每 <= 30s 无限重试同一 `from_seq`，导致同节点所有其他健康 Agent 的后续 Work 事件永久无法同步。
2. **节点重连时抢在删除 redaction 前触发无谓 403**
   - 节点 `onState('ready')` 重连恢复存在 `snapshot.agent_deletions` 时，`apps/node/src/main.ts:968-972` 在 `transitions` 完成与 `deletions.apply(intent)` 注册 redaction 之前先设置了 `workAvailable = true` 并调用 `workSync.signal()`，可能抢跑发送已失效 Agent 的未 redacted 事件，自造瞬态 403。

## 根因

1. `packages/personal-assistant/src/work-sync.ts`（commit `9088db43e`）：
   - `request()` 的 pause 列表为 `[400, 409, 413]`，`403` 不在内（且不能把 `403` 加入整节点级 `this.paused`，否则会把健康 Agent 永久停摆并破坏瞬态 `403` 自愈）。
   - `bugfix-1069` 的缩批与 `quarantineCorruptJournal` 滚动隔离仅覆盖 `error.status === 400`。
   - `run()` 对 `403` 按指数退避（上限 30s）无限重试同一 `from_seq`。
2. `packages/personal-assistant/src/inbox.ts`：
   - `rolloverJournalLocked()` 会重播 `workStore.allRegisteredSessions()` 中所有未标记 `inbox_deleted_agents` 的会话；若某手动删除 Agent 的 `session_registered` 因 `403 scope_not_allowed` 被隔离，下一次滚动会立即重新写入该 `session_registered`，造成死信隔离循环。
3. `apps/im-server/src/work-records.ts`：
   - L484-488（worker 事件类型/归属非法）与 L492-493（`session_linked` parent 不匹配）为确定性永久 `403 scope_not_allowed`。
   - L394-400（`agent_profiles` 不存在或 `is_stale=1`）既可能是永久 403（手动删除残留），也可能是瞬态 403（`agent.create` 节点先于 IM 落库激活，或重连期间尚未注册 deletion redaction）。
4. `apps/im-server/src/work-sync.ts`：
   - 分片上传（`PUT /events/:seq/parts/:part`）查询 `work_sync_uploads WHERE node_id=? AND committed=0` 未区分 `journal_id`；若某分片事件因 `403`/`400` 触发客户端隔离并滚动到新 `journal_id`，旧 `journal_id` 残留的 `committed=0` 记录会导致后续健康 Agent 的任意分片上传持续返回 `409 event_identity_conflict`（最长 24h）并使整节点 `WorkSync` 永久 `paused`。
5. `apps/node/src/main.ts:968-972`：
   - 重连初始化无条件先打开 `workAvailable = true` 并调用 `workSync.signal()`，未等待待执行的 `agent_deletions` 完成 redaction 注册。

## 修复范围与方案（已对齐）

1. `packages/personal-assistant/src/work-sync.ts`：
   - 对 `403 scope_not_allowed`（仅限 `append` 与 `uploadEvent` 上传路径，不误伤 `GET /cursor` 或非事件级 403）实施有界重试宽限：同一 `(journal_id, from_seq, event_id)` 最多短退避重试 3 次（`500ms` / `1000ms` / `2000ms`，同时尊重更大的 `Retry-After`），并记录在连续失败批次中均出现过的 `event_id` 交集，确保新入队的瞬态 403 事件在缩批定位后仍保有独立宽限期而不被 0 次重试误隔离。
   - 超过重试阈值仍持续 `403 scope_not_allowed` 时，视为永久毒事件：多事件批次复用二分缩批并直接确认单条可疑事件（若单条确认时已自愈返回 200 则直接放行不隔离），定位后复用 `quarantineCorruptJournal` 写入本地死信表 `work_journal_quarantine` 并滚动生成新 `journal_id`，立即恢复同节点其他健康 Agent 同步。
   - 全程静默自愈：通过 `onError` 输出清晰的 `WARN` 日志（含 `status=403`、`code`、`journal_id`、`seq`、`event_id`、`root_agent_id`、`batch_size`、`attempt(s)`）并本地死信留证，不新增整节点 pause，不向用户弹窗报错；当单轮已达 `quarantineRecoveries >= 2` 未实际隔离时仅抛出 `WARN work_sync_forbidden_deferred`，不重复打印误导性的 `quarantined` 日志。
   - `redacted()` / `stop()` / 游标推进（`acknowledge`）时清理 403 重试状态；保持 `400` / `409` / `413` / `local_journal_gap` / `invalid_cursor` 原有语义不变。
2. `packages/personal-assistant/src/inbox.ts`：
   - `rolloverJournalLocked()` 重播 `session_registered` 时跳过 `work_journal_quarantine` 中已因 `scope_not_allowed` 被隔离的 `(root_agent_id, session_id)`，防止手动删除 Agent 的注册记录在滚动后反复死信循环。
3. `apps/im-server/src/work-sync.ts`：
   - `uploadPart` 发现同节点 `committed=0` 的残留分片上传属于旧 `journal_id`（`upload.journal_id !== journal`）时清理旧分片记录与临时目录，放行新 `journal_id` 上的健康分片上传；同一 `journal_id` 内的身份冲突仍严格返回 `409 event_identity_conflict`。
4. `apps/node/src/agent-deletion.ts` 与 `apps/node/src/main.ts`：
   - 新增可测协调函数 `startWorkWithPendingDeletions`：当 `snapshot.agent_deletions` 为空时保持原有快速路径（先 `enableWork()` 再 `await transitions`）；存在待删除 Agent 时，先按目标 `agentLifecycle.waitFor(intent.agent_id)` 等待对应生命周期收口并完成 `deletions.apply(intent)`（含 `agent.deletion.work` redaction 注册与本地 journal 替换），再开启 `workAvailable = true` 与 `workSync.signal()`，不破坏无关健康 Agent 的重连与错误重试语义。

## 非目标

- 不把 `403` 加入 `WorkSync` 的整节点 `paused` 列表。
- 不修改 `apps/im-server` 的 403 判定规则或 HTTP 传输协议。
- 不新增面向用户的 403 弹窗或提醒。

## 修复与验证

### 实施摘要

- `packages/personal-assistant/src/work-sync.ts`：
  - 新增 `forbiddenQuarantinableServerCodes = {'scope_not_allowed'}` 与有界重试宽限（最多 3 次短退避：`500ms` / `1000ms` / `2000ms`，同时尊重更大的 `Retry-After`），使用 `preserveBackoff` 避免拉升全局 `backoff`。
  - 以 `(journalId, from, first.event_id)` 跟踪重试次数并维护连续失败 403 批次中 `event_id` 的交集 `eventIds`；缩批定位后若可疑事件未出现在此前全部失败批次中，则为其开启独立的 3 次宽限重试。
  - 批量路径实现 `isolateForbiddenBatch` 二分缩批并在必要时单独确认可疑事件（若已自愈返回 200 则直接放行不隔离），定位后复用 `quarantineCorruptJournal` 移入 `work_journal_quarantine` 并滚动 `journal_id`；分片上传路径（`uploadEvent`）同样支持 3 次宽限重试后单条隔离滚动。
  - 全程静默自愈，通过 `onError` 输出包含 `status=403`、`code`、`journal_id`、`seq`、`event_id`、`root_agent_id`、`batch_size`（重试日志）与 `attempt(s)` 的 `WARN` 日志；单轮达 `quarantineRecoveries >= 2` 时仅抛出 `WARN work_sync_forbidden_deferred`，不重复打印误导性的 `quarantined` 日志。
- `packages/personal-assistant/src/inbox.ts`：
  - `rolloverJournalLocked()` 重播 `session_registered` 时跳过 `work_journal_quarantine` 中已因 `scope_not_allowed` 隔离的 `(root_agent_id, session_id)`，防止手动删除 Agent 的注册事件在滚动后循环重播。
- `apps/im-server/src/work-sync.ts`：
  - `uploadPart` 检测到同节点 `committed=0` 的残留分片上传属于旧 `journal_id`（`upload.journal_id !== journal`）时清理旧 `work_sync_parts`、`work_sync_uploads` 与暂存文件，避免 `403`/`400` 隔离或 `journalFloor` 滚动后的新分片上传触发 24h `409 event_identity_conflict` 导致整节点暂停；同 `journal_id` 内的身份冲突仍严格返回 `409`。
- `apps/node/src/agent-deletion.ts`、`apps/node/src/main.ts`：
  - 抽出 `startWorkWithPendingDeletions` 协调重连启动顺序：无待删 Agent 时保持立即 `enableWork()` 的快速路径；存在 `snapshot.agent_deletions` 时先按目标 `agentLifecycle.waitFor(intent.agent_id)` 等待对应生命周期收口并执行 `deletions.apply(intent)`（含 `agent.deletion.work` redaction 注册与本地 journal 替换），再开启 `workAvailable = true` 与 `workSync.signal()`。

### 验证结果

- 编译（`tsc -p`）：`product-contracts`、`channels`、`cli-runtime`、`dsh-integration`、`personal-assistant`（含 `tsconfig.contracts.json`）、`node`、`im-server` 全部通过（无报错）。
- 测试（全部通过）：
  - `packages/personal-assistant/tests/work-sync.test.ts`（21/21）：覆盖瞬态 403 恢复、混合批量永久 403 二分缩批隔离、`session_registered` 不重复重播、单条确认自愈、批头自愈后新入队瞬态 403 独立宽限重试、非事件级 `403 node_not_registered` 与 `GET /cursor 403` 不误隔离、分片上传永久 403 隔离。
  - `apps/im-server/tests/work-sync.test.ts`（25/25）：覆盖跨 `journal_id` 分片上传清理旧 403 残留 `committed=0` 记录且保留同 `journal_id` `409` 校验。
  - `apps/im-server/tests/e2e/work-registration-recovery.test.ts`（2/2）：覆盖真实 IM + `WorkSync` + `InboxStore` 下 ghost 分片事件 403 隔离滚动后同节点健康 Agent 分片事件正常送达。
  - `apps/node/tests/agent-lifecycle.test.ts`（18/18）：覆盖重连存在待删 Agent 时先完成 redaction 再启用 `WorkSync`、无待删快速路径、断连围栏、删除异常不阻塞健康 Agent、`waitForAgent` 拒绝及配合真实 `NodeAgentLifecycle` 的并发删除。
  - `packages/personal-assistant/tests/node-work-store.test.ts`（6/6）。
  - `tests/contract/test_runtime_dependency_contract.py`（16/16）。
  - `tests/contract/test_evaluation_worker_wire.py`（6/6）。
