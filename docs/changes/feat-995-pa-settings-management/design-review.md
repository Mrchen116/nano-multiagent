# feat-995 Gate 2 Design Review & Agent Context Review

- 受审文档：`docs/changes/feat-995-pa-settings-management/{spec.md,design.md,deployment-prompt.md,specs/*}`
- 对照基线：`origin/develop` (`502acbe22`)
- 审查方式：独立只读审查者（`research` subagent，角色 `Independent Design & Context Reviewer`，覆盖 `change-design-reviewer` 与 `agent-context-review`）逐项核对真实代码与契约

## Round 1

### Verdict
Changes Requested

### 发现与依据
1. **[Blocking] `WebRelayConnection` 10 秒 `ackTimeoutMs` 会提前截断慢 RPC**：`packages/channels/src/index.ts:126,258-263` 默认 10s 超时且不支持按请求覆盖，而 `agent_management(reconnect)`（30s/40s 验证 + 45s 重连）、`node_management(refresh_workers | upsert_acp_worker)`（60s）与冷 `node_management(get)`（29s+）均超过 10s，会导致 `verification_uncertain`（30s 超时返回）永远无法到达 PA 模型。
2. **[Blocking] `agent_management(set_enabled)` 状态推导与参数校验与 `AgentLifecycles.change()` 存在冲突**：幂等重放与 `stopping`/`enabling` 异步态下仅看 `before.desired` 或 `applied_revision === revision` 会误判 `unchanged`/`applied`；未显式禁止 `{ retry_stop: true, enabled: true }` 及非 `stop_unconfirmed` 误传 `retry_stop`；未明确传 `binding.owner_user_id` 及离线节点支持语义。
3. **[Blocking] `agent_management(reconnect)` 4 项真实边界未闭合**：`apps/node/src/runtime-verification.ts:85-86` 在 `status === 'unsupported'` 时仍写入 `connection_failed` 需归一化为 `unsupported`；未涵盖 `agent_unavailable` / `runtime_verification_expired` / `recovery_failed` 与在途 `agent_config_operations` 恢复检查；`requireSettingsNodeOnline` 抛纯字符串需显式先查 `ctx.updates?.gate` 返回 `{ code: 'node_updating' }`；外部 CLI `security-gate.ts:251-257` 要求第二轮 `force_unverified: true` 重试必须传入主人新确认消息 ID 作为 `source_message_id`，且需写死 `force_unverified: true` 绝不绕过 `verification_failed`。
4. **[Blocking] Agent Context 与 schema 缺口**：缺少更新后的 `agent_management` 工具 description（DSH 与 CLI）；`acp_worker` 未警示省略 `mode` 会清空既有 `mode`（`apps/node/src/configuration.ts:885`）；`node_management` 中 `agent_count` 需等于过滤后 `agents.length`，`degraded` 时按主人私域规则补 `failure_category`。
5. **[Non-blocking]**：`acp_worker.env_updates[*].value` 轨迹脱敏、`NativeHTTPValidation.js` 同步检查、`rename` 80 字符与控制字符限制、`worker_runtimes[].source` 归一化、DSH 与 CLI 外部事件只读策略差异说明。

## Round 2

### Verdict
Approved

### 复审核验
- Round 1 全部 4 项阻塞问题与全部非阻塞建议均已在 `design.md`、`specs/im/personal-agent.md` 与 `specs/gateway/personal-agent.md` 中完整修正并核对无新冲突：
  1. `packages/channels` 与 `PersonalAssistant.request()` 已纳入按请求 `timeoutMs` 覆盖（`90s` / `70s` / `35s`，默认仍为 `10s`）。
  2. `set_enabled` 的 `unchanged` / `applied` / `pending_confirmation` 精确状态规则、输入互斥校验、`binding.owner_user_id` 传递与离线待确认语义均已补齐。
  3. `reconnect` 的 `unsupported` 归一化、在途配置操作检查（`activeConfigOperation(ctx.db, targetAgentId, ownerId)`）、显式 `node_updating` 错误码、全量失败码映射、`force_unverified` 不绕过硬失败以及外部 CLI 跨轮新 `source_message_id` 约束均已补齐。
  4. DSH 与 CLI 的更新后 `agent_management` description、`acp_worker` 全量对象替换说明与轨迹脱敏、`agent_count === agents.length`、`degraded` `failure_category` 仅主人私域披露、`rename` 边界、`source` 归一化与 `NativeHTTPValidation.js` 同步检查均已落盘。
- 注：本审查为技术设计与 Agent Context 独立审查通过，**不代表用户已验收技术方案**；进入实施前仍须先获得用户对工具规划与方案的明确确认。

## Round 3

### Verdict
Approved

### 复审核验（主人明确要求边界收紧与 DSH/CLI 对齐）
- 审查方式：独立只读审查者（`research` subagent，角色 `Round 3 Design & Context Reviewer`）逐项核对 `spec.md`、`design.md`、`specs/gateway/personal-agent.md`、`specs/im/personal-agent.md` 及真实源码（`approval.ts`、`security-gate.ts`、`cli-main-runtime.ts`、`host-gateway.ts`、`personal-agent.ts`、`personal-security.ts`）。
- 核验结果：
  1. 已彻底移除 `node_management` / `agent_management` description 中的宽泛只读放行表述（`"Use list/get freely"`），收紧为仅响应当前主人明确管理查询或执行该主人明确管理操作所必需的定位与前置查询，严禁主动巡检及后台/定时/心跳/外部事件/群旁观/非主人轮次查询，且前置查询不增加逐步请示或逐次只读审批。
  2. DSH `approval.ts`（`isExternalEventTurn || route === 'unattended'` 前置于只读放行）与外部 CLI `security-gate.ts`（`isExternalEvent || !interactive`）与真实源码完全对齐，均对 `node_management` 与 `agent_management` 的全部动作（只读+写入） fail-closed 拦截。
  3. 准确区分硬门禁、消息溯源保证（`ownerMessage` / `directOwnerMessage` 证明发信人与渠道溯源且来源未排除/仍可读，不宣称机器校验自然语言意图）与行为约束；未扩大现有 `agent_management` 重构或 `agent_creation` 范围。
  4. 实施备忘（非阻塞）：M1 同步修订 `nano-agent-management/SKILL.md` 第 10 行小标题，并在 `security-gate.ts` 中保持 `agent_creation` 既有行为不变。
