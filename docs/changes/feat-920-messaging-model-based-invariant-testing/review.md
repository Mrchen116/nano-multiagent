# Code Review: feat-920-messaging-model-based-invariant-testing

## 范围与版本

- **Unit**: `feat-920-messaging-model-based-invariant-testing`
- **Branch**: `unit/refactor-919-messaging-delivery-pipeline-unification`
- **Reviewed Range**: `e6e92c104..0c0726bddbc1c7737f478fa6e1ed5cd1a2607a58`（实现 diff：`bad931159..0c0726bddbc1c7737f478fa6e1ed5cd1a2607a58`，含前置契约产物同步提交 `7742585ee`）
- **Reviewed HEAD**: `0c0726bddbc1c7737f478fa6e1ed5cd1a2607a58`
- **Review Mode**: `full`（Round 1 独立 Stage 4 代码审查）
- **整体结论**: **Changes Requested**（`1 MAJOR / 1 MINOR`，均为模型化不变量检查器缺口，需补齐后复审）

## 审查结果

| 审查维度 | 覆盖范围与依据 | 判断 |
|---|---|---|
| Reference Oracle 与 `fast-check` 属性测试（I1–I5） | `apps/im-server/tests/messaging-model-oracle.ts`、`apps/im-server/tests/messaging-model-invariants.test.ts`：驱动真实 SQLite + `Gateway` + `Messaging` + `ChatStreaming` + `PersonalAgents` + `RelayDelivery` + `InboxStore`；`numRuns=25`（661ms）与 `FC_NUM_RUNS=100`（2.36s）均通过；但 I1 缺失“禁止中继上界”断言且 `eligibleCandidates()` 回调生产 `canAgentAccessConversation` 形成循环预言机（`F1`），`DrainRelaysCmd` 过滤 `relayEligible` 漏检未取消的失效 `queued` 中继（`F2`） | `fail` |
| 基线证伪证据与零生产代码残留 | `evidence/falsification.md` 记录 3 类真实缺陷变异与 `fast-check` 收缩反例；`git diff e6e92c104..0c0726bdd -- apps/im-server/src/ packages/` 为空，零残留生产代码变更 | `pass` |
| 确定性 E2E 必保活 `#21` / `#22` | `test_agent_dm_and_attachment_roundtrip_critical_path.py`（118 行）、`anthropic_sse_agent_dm_attachments_recording.py`（219 行）、`_im_client.py`、`scripts/fixtures/README.md`、`docs/development/e2e-critical-paths.md`：真实上传 → 跨会话转发 → `download_attachment` + `read` 读取字节并回显唯一 token → Single-Thread 流式回复经 Inbox 返回 → 原会话带复制附件字节一致回传；`scripts/e2e-critical.sh -k test_agent_dm_and_attachment_roundtrip` 23.56s 实测通过且进程干净回收 | `pass` |
| `groupReply` Mock 样板清理与夹具对齐 | `control-fixture.ts`、`personal-fixture.ts`（含与 `gateway.ts:1017-1025` 一致的 `:${agent_id}` 键归一化）及 12 个测试文件全部清理完毕；`grep` 零命中；12 个受影响文件（90 tests）及全量 `apps/im-server/tests/`（135 files / 677 tests）全部通过 | `pass` |
| 契约、规范、体积与文档门禁 | `pnpm typecheck`、`pnpm inventory:contracts`、`pnpm check:client-contracts`、`ruff check`、`ruff format --check`、`python3 scripts/docs_check.py`、`python3 scripts/check_platform_parity.py`、`pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py` 全部绿灯；`7742585ee` 同步 `NativeHTTPValidation.js` 契约产物无异常 | `pass` |
| 契约层增量（`delta-spec`） | 无产品契约变更，与 `design.md` 声明一致 | `no spec delta` |

## Findings

### `F1` [MAJOR] `assertMessagingInvariants` 缺失 I1 禁止中继上界校验，且 `eligibleCandidates` 回调生产函数导致参考模型循环论证

- **file**: `apps/im-server/tests/messaging-model-oracle.ts`
- **line**: `150-157, 190-207`
- **severity**: `MAJOR`（Blocking）
- **status**: `CONFIRMED`
- **summary**:
  1. `design.md:27` 明确要求 I1 校验“`relay_tasks` 中非取消目标集合与参考模型按当前成员、`collaboration_scope`、`pa_contact_blocks`、话题关注与发送者排除规则计算出的合法活跃接收 Agent 集合严格一致”。但 `assertMessagingInvariants`（`150-157`）仅校验“无重复”和下界（`expectedRelayAgents ⊆ anyRelay`），**完全未校验上界**（即 `activeAgents` / `relay_tasks` 不得包含不在 `expectedRelayAgents` 中的非法目标）。
  2. `eligibleCandidates()`（`190-207`）直接查询 `sut.db` 并调用生产代码 `canAgentAccessConversation(sut.db, profile, conv)`，而 `OracleModel` 已维护的 `model.scopes`、`model.blockedUsers`、`model.removedExtGroupMembers` 并未被参考模型用于计算预期接收集（`model.blockedUsers` 甚至全程仅用于翻转开关，从未被任何断言读取）。
- **failure_scenario**:
  - 若回归导致 `PublishAgentCmd` 的 `NO_REPLY`（`expected = new Set()`）被误中继、被屏蔽联系人 `u2` 在 `c_pa_u2` 仍误中继给 `pa`、`owner_only` 或已移除成员 `u_ga` 在 `c_ext_grp` 仍收到中继、或 Agent 发消息误自回环给自身，`for (const expectedAgent of tracked.expectedRelayAgents)` 不会检查多余的 `relay_tasks` 行，测试会直接**假绿**。
  - 若 `canAgentAccessConversation` 自身引入权限放宽缺陷，SUT 与 `eligibleCandidates()` 会返回相同的错误集合，参考模型无法捕获该回归。
- **fix_direction**:
  1. 在 `assertMessagingInvariants` 的 I1 校验中补充上界断言：该消息创建的所有未取消中继（乃至所有历史中继）的 `agent_id` 必须全部属于 `tracked.expectedRelayAgents`（禁止任何越权/被屏蔽/自回环/`NO_REPLY` 中继）。
  2. 将 `eligibleCandidates(model, conversationId, senderAgentId, senderUserId)` 改为纯基于 `OracleModel`（`model.scopes`、`model.blockedUsers`、`model.removedExtGroupMembers`）及夹具静态会话拓扑计算，移除对生产 `canAgentAccessConversation(sut.db, ...)` 的循环依赖。

### `F2` [MINOR] `DrainRelaysCmd` 与 `SwitchScopeAndDrainCmd` 未直接断言失效 `queued` 中继被 `drain` 标记为 `cancelled`

- **file**: `apps/im-server/tests/messaging-model-oracle.ts`
- **line**: `349-352, 386-390`
- **severity**: `MINOR`（建议随 `F1` 一并修补）
- **status**: `CONFIRMED`
- **summary**: `design.md:32` 要求 `RelayDelivery.drain(node)` 必须将同节点上所有不再合法的 `queued` 中继自动标记为 `cancelled`，并将后续合法中继推进至 `sent`。但 `DrainRelaysCmd`（`389`）以 `stuck.filter(r => sut.ctx.messaging.relayEligible(r))` 过滤 `queued` 行，反而排除了“失效但未被取消、滞留 `queued`”的回归；`SwitchScopeAndDrainCmd`（`349-352`）仅断言 `validOwnerMsgId` 变为 `sent`，未同时断言前置 `taskMsg` 针对 `pa` 的中继已变为 `cancelled`。
- **failure_scenario**: 若 `RelayDelivery.drain` 在遇到 `relayEligible === false` 时只 `continue` 而遗漏 `UPDATE relay_tasks SET status='cancelled'`（或 `cancelChatRelay`），`validOwnerMsgId` 仍会被发送且 `stuck.filter(relayEligible)` 返回空数组，I3 无法捕获失效队列滞留泄漏。
- **fix_direction**:
  1. 在 `DrainRelaysCmd`（`inFlight < 32` 且节点在线、无重试退避的条件下）直接断言 `expect(stuck, "I3 queued relays must be sent or cancelled after drain").toHaveLength(0)`。
  2. 在 `SwitchScopeAndDrainCmd` 中同步断言 `taskMsg` 对应 `pa` 的 `relay_tasks.status === "cancelled"`。

## 验收证据

独立在 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/refactor-919-messaging-delivery-pipeline-unification`（`HEAD=0c0726bddbc1c7737f478fa6e1ed5cd1a2607a58`）复核以下命令，均退出码 `0`：

1. `! grep -rnE "groupReply[[:space:]]*=[[:space:]]*(vi\.fn|\(\)[[:space:]]*=>)" apps/im-server/tests/` → 零命中（`GREP_CLEAN_OK`）。
2. `git diff --stat e6e92c104..0c0726bdd -- apps/im-server/src/ packages/` → 空（零生产代码残留）。
3. `pnpm exec vitest run apps/im-server/tests/messaging-model-invariants.test.ts` → `2/2 passed`（661ms）；压测 `FC_NUM_RUNS=100` → `2/2 passed`（2.36s）。
4. 12 个清理后的 `apps/im-server/tests/*.test.ts` → `12/12 files, 90/90 tests passed`（3.67s）。
5. `pnpm exec vitest run apps/im-server/tests/ --maxWorkers=4` → `135/135 files, 677/677 tests passed`（144.80s）。
6. `scripts/e2e-critical.sh -k test_agent_dm_and_attachment_roundtrip` → `1 passed, 25 deselected in 23.56s`，进程与隔离目录清理干净。
7. `ruff check tests/e2e/critical_paths/ scripts/fixtures/` & `ruff format --check` → `All checks passed! / 3 files already formatted`。
8. `python3 scripts/docs_check.py` → `documentation integrity passed: 251 maintained Markdown sources, 75 required routes`。
9. `python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/refactor-919-messaging-delivery-pipeline-unification` → `66 changed file(s) verified`。
10. `pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py` → `17 passed in 0.73s`。
11. `pnpm typecheck && pnpm inventory:contracts && pnpm check:client-contracts` → 全部通过（`imInvariantErrors: []`, `missingFromServer: []`, `missingFromContract: []`）。

## 流程收口

- **Reviewed HEAD**: `0c0726bddbc1c7737f478fa6e1ed5cd1a2607a58`
- **Verdict**: `Changes Requested`
- **开放问题**: `F1`（`messaging-model-oracle.ts` I1 上界缺失与 `eligibleCandidates` 循环依赖生产函数）、`F2`（`DrainRelaysCmd`/`SwitchScopeAndDrainCmd` 未断言失效 `queued` 行转为 `cancelled`）
