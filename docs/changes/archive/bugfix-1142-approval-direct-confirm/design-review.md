# bugfix-1142: Design Review

> 独立审查者：`a3179ea1-32de-4afc-903c-21d900bf1bc3` · 对齐 [incident.md](incident.md) 与 [design.md](design.md)

## Round 1

### Findings

1. **[Blocking] F1**：`codex.ts` 既有 `hasHostBinding` 门控会导致生产 `delta` 轮次 `boundAdministrator` 恒为 `undefined`，且 `evals/codex_tool_approval/run.ts` 未像生产 `approval.ts` 预注入 `Nano host binding` 而无法暴露该缺陷。
2. **[Blocking] F2**：`apps/node/src/runtime-hosts.ts` L373–380 `initialize.bindings` 未附带 `ownerRef`，且 `single_thread` 模式下 `origin.actorId` 为原始 `sender_user_id`（飞书/微信为外部 `open_id` + `roleAccountId: binding.ownerId`），单一 `=== ownerRef` 在冷启动与 `single_thread` 路径会静默失效。
3. **[Important] F3**：`T38` 原先两步设计下 Step 2 `permissions grant` 落在空增量 `delta` 而未测全量 `rebuild` 压力，且 `evals/codex_tool_approval/{schema,run}.ts` 缺少对实际审核输入的子串断言能力。
4. **[Important] F4**：无条件修改共享函数 `formatOriginLabel()` / `formatMessagePageLine()` 会污染 PA `disclosure` 模式输出并破坏既有无绑定单测；`thread_reply` 路径处置未写明。
5. **[Important] F5**：`sources.ts` `reviewInboxSourceInstructions` 拟增文案中 `(or is the confirming user in scope)` 对 PA 模式下非主人同事存在边界歧义。
6. **[Important] F6**：非 PA `retainedEnvelope()` 缺少复用 `extractPriorRetainedBlocks(history)` 的 Delta 警示安全去重，会导致后续 `delta` 轮次重复发空 `<original_instructions>` 或被不可信转录伪造警示压制升级。
7. **[Minor] F7**：里程碑与接口清单文件路径存在笔误（`{cases,README}.md`）及遗漏 `runtime-hosts.ts`、`schema.ts`、`run.ts`。

### Verdict

Changes Requested

## Round 2

### Round 1 Findings 关闭核验

| Finding | 状态 | 核验结论 |
|---|---|---|
| F1（`codex.ts` `hasHostBinding` 短路与 `run.ts` 对齐） | Closed | `codex.ts` 对 `!request.config.personal` 无条件解析 `boundAdministratorIds` 并纳入 `trunk.fingerprint`；`run.ts` 对齐生产预注入 `Nano host binding`，`T38` S3（`delta`）机械校验。 |
| F2（冷启动 `ownerRef` 与 `single_thread` 双口径匹配） | Closed | `runtime-hosts.ts` `initialize.bindings` 附带 `ownerRef`，`index.ts` 新增 `boundOwnerIdsOf(agent)`，`sources.ts` 为 `origin.kind === 'human'` 保留 `roleAccountId`。 |
| F3（`T38` `full → rebuild → delta` 与输入断言） | Closed | `T38` 3 步覆盖 `full` → `rebuild`（>32k Partition A + `permissions grant`）→ `delta`；`schema.ts` / `run.ts` 增加输入子串断言。 |
| F4（`disclosure` 隔离、既有单测兼容与 `thread_reply`） | Closed | 仅 `formatCodexRow` 在非 PA 且集合非空时传入 `codexIdentity`，`disclosure`、PA 工具审核与无绑定单测零变化；`thread_reply` 保持行格式不变。 |
| F5（`sources.ts` 分角色护栏文案） | Closed | `reviewInboxSourceInstructions` 显式区分非 PA 与 PA 角色边界，满足 `test_pa_representation_contract.py`。 |
| F6（非 PA `retainedEnvelope` 安全 Delta 去重） | Closed | 复用 `extractPriorRetainedBlocks(history)` 精确去重，防止空警示重复与伪造压制。 |
| F7（里程碑与接口清单路径） | Closed | 文件清单与测试命令已补齐修正。 |

### Findings

- **[Minor] M1**：实施时建议顺手在 `packages/product-contracts/src/runtime-control-rpc.ts` L40 `boundSession` 补充 `ownerRef: id.optional()`，与 `runtime-rpc.ts` `session.ensure` 保持一致。
- **[Minor] M2**：实施时建议在 `packages/dsh-integration/src/policy/sources.ts` L165–171 `restoreEntries()` 同步透传 `roleAccountId`，确保飞书/微信 `single_thread` 委派子 Agent 恢复继承证据后同样命中 `boundAdministratorIds`。

### Verdict

Approved
