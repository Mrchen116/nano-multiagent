# bugfix-1078-work-sync-403-isolation 审查与验证记录

## 范围与版本

- **Change Unit**：`bugfix-1078-work-sync-403-isolation`（Bugfix lite）
- **基线**：`origin/develop`（`9088db43e`）
- **Reviewed HEAD**：`c6deaec529e7729e7f049add6acddba028d075ee`
- **审查方式**：独立 `research` 子代理对首轮提交 `5fd8b0c1c4dcfdf2d57f9f302b894d1c4706f824` 执行全量审查，并在修复两项阻塞缺陷及非阻塞建议后，对增量提交 `5fd8b0c1c4dcfdf2d57f9f302b894d1c4706f824..c6deaec529e7729e7f049add6acddba028d075ee` 执行复审通过。

## 独立审查结果

| 检查项 | 判断 | 依据与说明 |
|---|---|---|
| `WorkSync` 403 宽限重试与 `seenEventIds` 交集跟踪 | pass | 仅对上传路径 `403 scope_not_allowed` 实施最多 3 次短退避重试（`500ms`/`1000ms`/`2000ms`，尊重更大 `Retry-After` 且 `preserveBackoff`）；以连续失败批次交集判定是否耗尽宽限，新入队瞬态 403 事件获独立重试窗口；`acknowledge`/`redacted`/`stop`/滚动时正确清理状态；WARN 日志包含 `batch_size` 与准确 `attempts`。 |
| `isolateForbiddenBatch` 二分缩批与单条确认、非隔离日志 | pass | `lo`/`hi`/`mid`、`from + lo`、`through_seq` 进展校验与单条确认（自愈返回 200 则直接放行）逻辑正确；`recoverCorruptJournal` 先判定 `quarantineRecoveries >= 2` 与 `quarantined.length` 再上报 `onError`，延后路径抛出独立 `WARN work_sync_forbidden_deferred`，不重复打印误导性 `quarantined` 日志。 |
| IM 跨 `journal_id` 清理残留 `work_sync_uploads` | pass | `apps/im-server/src/work-sync.ts` 在同节点串行保护（`activeNodes`）下于 `upload.journal_id !== journal` 时清理旧 `work_sync_parts`、`work_sync_uploads` 及暂存文件，消除滚动后健康分片上传遭遇 24h `409 event_identity_conflict` 的风险；同 `journal_id` 身份冲突仍严格返回 `409`。 |
| 非事件级 403 保护 | pass | `GET /cursor 403` 不进入任何隔离路径；`POST /events 403 node_not_registered` 不匹配 `scope_not_allowed`，按常规退避重试且零误隔离。 |
| `inbox.ts` `forbiddenSessions` 防循环重播 | retained | 滚动重播 `session_registered` 时按 `JSON.stringify([root_agent_id, session_id])` 跳过已因 `scope_not_allowed` 隔离的会话，且带 `json_valid(raw_event)=1` 与字符串类型校验；重建 Agent 生成新 `session_id` 不受影响。 |
| 节点重连待删 Agent 排序（`agent-deletion.ts` / `main.ts`） | pass | 无待删 Agent 时保持立即 `enableWork()` 快速路径；存在待删时按 `agentLifecycle.waitFor(intent.agent_id)` 等待目标生命周期并完成 `deletions.apply(intent)`（含 redaction 注册）后再开启 `workAvailable` 与 `workSync.signal()`；`current()` 断连与删除/等待异常均安全围栏，不阻塞健康 Agent；已补充 Google 风格 docstring。 |
| 回归与端到端测试覆盖 | pass | 覆盖瞬态 403、混合批量永久 403、批头自愈后新入队瞬态 403、`session_registered` 不重播、`GET /cursor 403`、`node_not_registered`、分片上传 403、真实 IM 跨 `journal_id` 清理与 E2E 分片滚动、真实 `NodeAgentLifecycle` 并发删除与 `waitForAgent` 拒绝。 |
| 架构边界与跨包契约 | aligned | 无新增跨包越界依赖，未引入 DSH private import 或运行时 fork；`test_runtime_dependency_contract.py`（16/16）与 `test_evaluation_worker_wire.py`（6/6）通过。 |
| 契约规格变更核对 | no spec delta | 属于既有同步容错与重连顺序缺陷修复，不改变 IM 外部授权策略或客户端协议。 |

## 问题与关闭

- 阻塞/确认问题：无。
- 首轮审查（`5fd8b0c1c4dcfdf2d57f9f302b894d1c4706f824`）发现的 2 项阻塞问题与非阻塞改进均已在 `c6deaec529e7729e7f049add6acddba028d075ee` 修复并通过复审确认：
  1. 分片 403 隔离滚动后 IM `work_sync_uploads` 残留旧 `journal_id` 的 `committed=0` 记录导致后续健康分片上传 24h `409` 停摆：已在 `apps/im-server/src/work-sync.ts` 于 `upload.journal_id !== journal` 时清理旧分片记录与文件，并补齐服务端单测与真实 IM E2E 测试。
  2. `forbiddenRetry` 仅按批头键计数可能令批头自愈后新入队的瞬态 403 事件 0 次宽限被误隔离：已维护连续失败 403 批次 `event_id` 交集，对未出现在全部失败批次中的可疑事件开启独立宽限重试，并补齐回归测试。
  3. 非阻塞改进：`recoverCorruptJournal` 与 `WARN work_sync_forbidden_deferred` 日志去重准确化、`WARN work_sync_forbidden_retry` 补充 `batch_size`、`startWorkWithPendingDeletions` 补充 Google 风格 docstring、补齐 `GET /cursor 403` 与真实 `NodeAgentLifecycle` 并发删除/拒绝测试并放宽 `node_not_registered` 测试超时余量。
- 后续观察（非阻塞，不构成当前变更缺陷）：
  - `forbiddenSessions` 仅随 `purgeAgent` 清理，无 TTL（仅在长于 3.5s 的瞬态 403 或未走 `purgeAgent` 且精确复用 `(root_agent_id, session_id)` 时受影响）。
  - 普通非 LAN 重连路径下 `workAvailable` 保持 `true`，`startWorkWithPendingDeletions` 不额外暂停已有 HTTP 上传线程；完整 `deletions.apply(intent)` 等待与已对齐范围一致。

## 验证证据

- 构建：`tsc -p`（`product-contracts`、`channels`、`cli-runtime`、`dsh-integration`、`personal-assistant` 含 `tsconfig.contracts.json`、`node`、`im-server`）— 全部通过。
- 测试（全部通过）：
  - `packages/personal-assistant/tests/work-sync.test.ts`（21/21）
  - `apps/im-server/tests/work-sync.test.ts`（25/25）
  - `apps/im-server/tests/e2e/work-registration-recovery.test.ts`（2/2）
  - `apps/node/tests/agent-lifecycle.test.ts`（18/18）
  - `packages/personal-assistant/tests/node-work-store.test.ts`（6/6）
  - `tests/contract/test_runtime_dependency_contract.py`（16/16）
  - `tests/contract/test_evaluation_worker_wire.py`（6/6）

## 流程收口

- 最终结论：Approved
- 开放问题：无
