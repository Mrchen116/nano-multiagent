# Code Review: feat-920-messaging-model-based-invariant-testing

## 范围与版本

- **Unit**: `feat-920-messaging-model-based-invariant-testing`
- **Branch**: `unit/refactor-919-messaging-delivery-pipeline-unification`
- **Reviewed Range**: `e6e92c104..7f5745bab3626d02cd8a695c8b7d309aae1f2d2a`（实现 diff：`bad931159..7f5745bab3626d02cd8a695c8b7d309aae1f2d2a`；Round 2 closure patch：`0c0726bdd..7f5745bab3626d02cd8a695c8b7d309aae1f2d2a`）
- **Reviewed HEAD**: `7f5745bab3626d02cd8a695c8b7d309aae1f2d2a`
- **Review Mode**: `closure`（Round 2 复审，核实 Round 1 提出的 `F1` 与 `F2` 完整闭环，未改部分沿用 Round 1 全量核验）
- **整体结论**: **Approved**（`0 CRITICAL / 0 MAJOR / 0 MINOR`）

## 审查结果

| 审查维度 | 覆盖范围与依据 | 判断 |
|---|---|---|
| Reference Oracle 与 `fast-check` 属性测试（I1–I5） | Round 2 核验 `7f5745bab`：`eligibleCandidates(model, ...)` 已完全脱离 `sut.db` 与生产 `canAgentAccessConversation`，纯基于 `OracleModel` 与 `CONVERSATION_TOPOLOGY` 独立计算；I1 改为精确集合相等校验（`allRelayAgents === expectedRelayAgents`）同时阻断漏中继与越权/`NO_REPLY`/屏蔽/退群/自回环中继；`DrainRelaysCmd` 直接断言 `stuck` 长度为 0，`SwitchScopeAndDrainCmd` 同步断言失效 `taskMsg` 转为 `cancelled` 且合法 `ownerMsg` 推进至 `sent`。默认 25 runs（606ms）与压测 100 runs（2.31s）均稳定绿灯 | `pass` |
| 基线证伪证据与零生产代码残留 | `evidence/falsification.md` 完整记录 3 类真实缺陷变异与 `fast-check` 收缩反例；Round 2 复核 `git diff --stat e6e92c104..7f5745bab -- apps/im-server/src/ packages/` 为空，零生产代码残留 | `pass` |
| 确定性 E2E 必保活 `#21` / `#22` | 沿用 Round 1（`0c0726bdd` 后未变更）：`test_agent_dm_and_attachment_roundtrip_critical_path.py`（118 行）、`anthropic_sse_agent_dm_attachments_recording.py`（219 行）、`_im_client.py`、`scripts/fixtures/README.md`、`docs/development/e2e-critical-paths.md` 完整覆盖上传 → 跨会话转发 → `download_attachment` + `read` 真实读字节 → 流式回复经 Inbox 返回 → 原会话带复制附件回传；`scripts/e2e-critical.sh -k test_agent_dm_and_attachment_roundtrip` 23.56s 实测通过且进程干净回收 | `retained` |
| `groupReply` Mock 样板清理与夹具对齐 | 沿用 Round 1（`0c0726bdd` 后未变更）：`control-fixture.ts`、`personal-fixture.ts`（含 `:${agent_id}` 归一化）及 12 个测试文件全部清理完毕；`grep` 零命中；12 个清理文件（90 tests）与全量 `apps/im-server/tests/`（135 files / 677 tests）通过 | `retained` |
| 契约、规范、体积与文档门禁 | Round 2 复跑 `pnpm --filter @nano/im-server typecheck` 与 `pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py`（17 passed）；其余门禁（`pnpm typecheck`、`pnpm inventory:contracts`、`pnpm check:client-contracts`、`ruff check`、`ruff format --check`、`python3 scripts/docs_check.py`、`python3 scripts/check_platform_parity.py`）均已于 Round 1 通过且未受 `7f5745bab` 影响 | `pass` |
| 契约层增量（`delta-spec`） | 本 unit 为纯测试基础设施、E2E 必保活登记与测试夹具清理，无 `docs/specs/` 产品契约变更，与 `design.md` 声明一致 | `no spec delta` |

## 历史问题闭环

| Issue ID | 级别 | 位置 | 修订与 Round 2 核验依据（`7f5745bab`） | 状态 |
|---|---|---|---|---|
| `F1` | `MAJOR` | `apps/im-server/tests/messaging-model-oracle.ts:22-30, 159-165, 198-211, 327-356` | 移除 `canAgentAccessConversation` 导入与 `sut.db` 查询，改为纯 `OracleModel` + `CONVERSATION_TOPOLOGY` 独立计算 `eligibleCandidates(model, ...)`，并在 `SwitchScopeAndDrainCmd` 同步记录退群状态；I1 改为 `expect(allRelayAgents).toEqual([...tracked.expectedRelayAgents].sort())` 严格双向相等断言，同时覆盖漏发与非法多发 | `closed` |
| `F2` | `MINOR` | `apps/im-server/tests/messaging-model-oracle.ts:359-363, 400` | `DrainRelaysCmd` 移除 `relayEligible` 过滤直接断言 `expect(stuck).toHaveLength(0)`；`SwitchScopeAndDrainCmd` 显式断言 `revokedTaskMsgId` 对应 `pa` 的 `relay_tasks.status === "cancelled"` 且 `validOwnerMsgId` 变为 `"sent"` | `closed` |

## Findings

无存活问题（`0 CRITICAL / 0 MAJOR / 0 MINOR`）。

## 验收证据

独立在 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/refactor-919-messaging-delivery-pipeline-unification` 复核以下实测命令（均退出码 `0`）：

### Round 2（`HEAD=7f5745bab3626d02cd8a695c8b7d309aae1f2d2a`）
1. `git diff --stat e6e92c104..7f5745bab -- apps/im-server/src/ packages/` → 空（零生产代码残留）。
2. `pnpm exec vitest run apps/im-server/tests/messaging-model-invariants.test.ts` → `2/2 passed`（606ms）。
3. `FC_NUM_RUNS=100 pnpm exec vitest run apps/im-server/tests/messaging-model-invariants.test.ts` → `2/2 passed`（2.31s）。
4. `pnpm --filter @nano/im-server typecheck` → 通过。
5. `pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py` → `17 passed in 0.70s`。

### Round 1（`HEAD=0c0726bddbc1c7737f478fa6e1ed5cd1a2607a58`，对应文件在 Round 2 未变更，沿用有效）
6. `! grep -rnE "groupReply[[:space:]]*=[[:space:]]*(vi\.fn|\(\)[[:space:]]*=>)" apps/im-server/tests/` → 零命中（`GREP_CLEAN_OK`）。
7. 12 个清理后的 `apps/im-server/tests/*.test.ts` → `12/12 files, 90/90 tests passed`（3.67s）。
8. `pnpm exec vitest run apps/im-server/tests/ --maxWorkers=4` → `135/135 files, 677/677 tests passed`（144.80s）。
9. `scripts/e2e-critical.sh -k test_agent_dm_and_attachment_roundtrip` → `1 passed, 25 deselected in 23.56s`，进程与隔离目录清理干净。
10. `ruff check tests/e2e/critical_paths/ scripts/fixtures/` & `ruff format --check` → `All checks passed! / 3 files already formatted`。
11. `python3 scripts/docs_check.py` → `documentation integrity passed: 251 maintained Markdown sources, 75 required routes`。
12. `python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/refactor-919-messaging-delivery-pipeline-unification` → `66 changed file(s) verified`。
13. `pnpm typecheck && pnpm inventory:contracts && pnpm check:client-contracts` → 全部通过（`imInvariantErrors: []`, `missingFromServer: []`, `missingFromContract: []`）。

## 流程收口

- **Reviewed HEAD**: `7f5745bab3626d02cd8a695c8b7d309aae1f2d2a`
- **Verdict**: `Approved`
- **开放问题**: 无
