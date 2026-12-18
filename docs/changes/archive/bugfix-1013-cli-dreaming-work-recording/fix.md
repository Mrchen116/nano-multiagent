# bugfix-1013-cli-dreaming-work-recording: 外部 CLI 主引擎 Dreaming 执行记录与 Work 展示缺失

## Relations

- Related: `feat-932-cli-main-agent-runtimes`, `feat-948-cli-main-parity`

## 原始报告

现场反馈（#11）：

> 11. [P2] dreaming 失败不留可回放轨迹（应像普通工作一样保留日志）…… 用户要求：dreaming 应和普通工作一样保留日志。

用户确认：

> 这个问题是普通的 cli 主引擎工作记录会记录对吧，那 dreaming 为啥不记

确认将外部 CLI 主引擎的 Dreaming 执行记录修复到与普通 CLI 工作记录一致的留痕与 Work 展示能力。

## 现象 / 复现

当 Agent 使用外部 CLI 作为主运行引擎（`codex` / `claude` / `antigravity` / `acp:<slug>`）并触发 Dreaming（无论是定时 `tick()` 还是手动 `memory_maintenance(action="run")`）：

1. **执行过程完全不留痕**：`CliDreamingRunner` 在 `extract` / `consolidate` / `repair` 阶段启动 `openCliWorker` 时，传入空回调 `onReport: async () => {}` 与 `onDetail: async () => {}`，所有工具调用、工具结果、CLI 文本输出、权限拒答、主机校验问题与失败报错均被直接丢弃，未写入 `HostEventLedger`。
2. **成功与失败的 Dreaming 均不进入 Work 视图**：
   - `CliDreamingRunner` 仅在 `changedPaths.length > 0` 时调用 `onMemoryUpdated`，因此失败（`extract_failed` / `consolidate_failed` / `repair_failed` / `validation_failed_after_repairs` / `apply_failed` / `custom_acp_unconfigured`）、冲突（`conflict`）以及 0 变更完成（含 `nothing_to_retain`）的运行完全不可见。
   - 构造的 `review` 缺少 `childSessionId`（如 `dreaming-${runId}`）与 `workMetrics`，导致 `packages/personal-assistant/src/knowledge.ts` 中 `if (!review.childSessionId) continue;` 无条件跳过该 review。
   - `CliMainRuntime.notifyMemoryUpdated` 仅把 `review` 推入内存数组，从未 `emit('knowledge.changed', {})`，`KnowledgeUpdates` 无法被唤醒同步；且重启后内存队列丢失。
3. **Dreaming 子会话无法通过 Work RPC 回放**：`CliMainRuntime` 的 `session.work.child` 与 `session.work.targets` 仅查询内存中的 `LocalCliWorkers`，无法读取持久化在 `HostEventLedger` 中的 `dreaming-${runId}` 事件，且 `KnowledgeUpdates` 未将外部 CLI 的 Dreaming 执行事件投影到对应 Dreaming turn 下。

对比 DSH 主引擎：DSH Dreaming 会为每次运行创建独立 `dreaming-<runId>` 会话并完整落盘，失败与成功都会发出 `knowledge.changed` 与含 `childSessionId` / `workMetrics` 的 review 在 Work 时间线中展示。

## 根因

### 原始设计意图与引入追溯

- **功能引入 unit**：`feat-932-cli-main-agent-runtimes`（`ad74c8f63 feat(cli-runtime): implement M2 HostScheduler, sandbox Dreaming, hot switching, and health pause`）与 `feat-948-cli-main-parity`（`c9638eff6`）。
- **原始设计目标**：在零 DSH 依赖前提下，为外部 CLI 主 Agent 提供隔离沙箱版两阶段（`extract` → `consolidate` + 最多 2 轮 `repair`）Dreaming，通过 `MemoryDocuments` 校验与乐观并发检查后原子回写正式记忆，并向主会话及 `KnowledgeUpdates` 同步更新。
- **为什么错能进来**：
  1. `ad74c8f63` 初版将 `runStatelessCliTurn` 实现为极简无状态封装，把 `onReport` / `onDetail` 留空，只取最终 `onEnd` 文本；
  2. `CliDreamingRunner` 与 `CliMainRuntime` 仅围绕“有文件变更时写入 `knowledgeFactsQueue` 并挂上 `memoryNotice`”联调，缺少对 `KnowledgeUpdates` 契约（`knowledge.changed` 通知、`childSessionId` 必填、`workMetrics` 结构、`session.work.child` 回放）的端到端校验，导致失败及无变更路径与详细轨迹整段缺失。

### 修复必须保住的不变量

1. **沙箱与权限隔离不变**：仍仅复制 `<agentHome>/memory/` 到临时 stage 目录并物理剔除 `knowledge/proactivity-signals.md`、`_index.md` 与 `.git`；`finally` 必须清理临时目录；`onPermission` 仍 fail-closed 拒绝所有提权请求；禁用原生子 Agent（`prohibitNativeSubagents: true`、`disallowedTools: ['Agent', 'Task']`）。
2. **敏感信息脱敏不变**：所有写入 `HostEventLedger`、`model_runs`、`dreaming_runs` 与 `review` 的工具入参/出参、文本、通知、校验原因与错误信息均须经过 `options.redact` 脱敏。
3. **Dreaming 源数据不自激污染**：`dreaming-${runId}` 的执行轨迹不得进入 `HostEventLedger.sessions` 主会话表，确保 `dreamingBatch()` 永不把 Dreaming 自身日志当作下一轮输入，且 `listSessionsForAgent()` 不受污染（不影响热切换 handoff 与主会话计数）。
4. **维护会话不污染普通子执行目录**：`session.work.children` 不暴露 `dreaming-*` 维护会话（保持与 DSH `knowledge-review.test.ts` 及 `GlobalAgent.projectChild` 一致，不覆盖 `maintenance_kind: 'dreaming'`）；外部 CLI Dreaming 详细事件经由 `session.work.child`（及按目标查询 `session.work.targets`）读取并由 `KnowledgeUpdates` 归属到对应 `dreaming` turn 下；DSH 主引擎的 `KnowledgeUpdates` 行为完全不变。
5. **失败不推进消费游标、无变更不伪造内存更新提示**：失败/冲突/取消不调用 `confirmDreamingBatch`，且仅 `facts.length > 0` 时才向活跃主会话设置 `slot.memoryNotice`。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与契约审查 | CLI Dreaming 的全阶段事件落盘、脱敏、`knowledge.changed`、`knowledge.facts` schema、`session.work.child`/`targets` 与 `KnowledgeUpdates` 投影是否正确且保住所有不变量？ | `change-code-review` | `packages/cli-runtime`、`packages/personal-assistant`、`apps/node` 回归单测与契约解码校验（`decodeRuntimeResult`） |

**关键旅程录屏**: 不录；本次修复位于 `packages/cli-runtime`、`packages/personal-assistant` 与 `apps/node` 的事件持久化、RPC 回放与 Work 投影链路，未修改前端渲染组件，现有 `agent-work-panel.tsx` 已按 `origin: 'dreaming'`、`workMetrics` 与 turn items 渲染工作记录。

## 修复

1. **持久化 Dreaming 维护记录与子会话事件页**（`packages/cli-runtime/src/ledger/event-ledger.ts`）：
   - 在 `HostEventLedger`（`cli-ledger.sqlite3`）新增独立的 `dreaming_runs` 与 `knowledge_facts` 表，不污染前台 `sessions` 表，保证 `dreamingBatch()` 与 `listSessionsForAgent()` 永不把 Dreaming 轨迹误当成对话输入或前台会话。
   - 新增 `upsertDreamingRun`、`getDreamingRunByChild`、`listDreamingRuns`、`putKnowledgeFact`、`listKnowledgeFacts`、`acknowledgeKnowledgeFact` 与 `workChildPage` 方法，支持跨重启保留 Dreaming review 与按 `afterSeq` 分页回放。
2. **完整记录 CLI Dreaming 各阶段执行过程并脱敏**（`packages/cli-runtime/src/knowledge/cli-dreaming-runner.ts`）：
   - 改造 `runStatelessCliTurn`，接入 `onDetail` / `onReport` / `onEnd`（含 usage）与异常兜底，按 turn 将 `extract`、`consolidate` 与 `repair` 阶段的 `request/context`、`turn/start`、`user/message`、`tool/call`、`tool/result`、`assistant/message`（含 reasoning）、`system/notice`（`kind: 'dreaming_notice'`，对权限拒答与主机校验问题去重留痕）、`turn/end`、`model_runs` 及最终 `dreaming-receipt` 全部经 `options.redact` 脱敏后写入 `HostEventLedger`（`session_id = dreaming-${runId}`）；同时为各无状态子进程的 `callId`、`message.id` 与非空通知 `id` 加上 `t${turn}:` 前缀隔离，防止跨阶段（`extract` / `consolidate` / `repair`）进程复用同类局部 ID 引发工具配对错位或 `agent_work_items` 覆盖。
   - 无论运行成功、0 变更完成（含 `nothing_to_retain`）、冲突（`conflict`）、取消还是失败（含 `custom_acp_unconfigured` / `extract_failed` / `consolidate_failed` / `repair_failed` / `validation_failed_after_repairs` / `apply_failed` / `delete_failed` / 未捕获异常），均生成带 `childSessionId = dreaming-${runId}`、`stage: 'consolidate'`、`title`、`summary`、`endedAt` 与 `workMetrics`（`tool_count`、`model_request_state`、`model`、`usage`）的 schema-valid review 并调用 `onMemoryUpdated`；并将 `facts` 提升至 `execute` 顶层，使部分回写异常进入 `catch` 时仍能保留已提交页面的 `facts`；新增可选 `onDreamingProgress` 在运行启动时上报 `running` 状态。
   - 完整保留沙箱目录隔离、禁写宿主文件、`onPermission` 拒绝提权、禁用原生子 Agent 与 `finally` 清理临时目录，以及失败不推进 `confirmDreamingBatch`。
3. **打通 `CliMainRuntime` 通知、持久查询与子会话回放**（`packages/cli-runtime/src/runtime/cli-main-runtime.ts`、`apps/node/src/main.ts`）：
   - 新增 `notifyDreamingProgress` 并更新 `notifyMemoryUpdated`：将 `facts` / `review` 持久化到 `HostEventLedger`，仅在 `facts.length > 0` 时设置主会话 `slot.memoryNotice`，并统一 `emit('knowledge.changed', {})`。
   - `knowledge.facts` 合并读取持久化 `knowledge_facts` 与 `dreaming_runs`；`knowledge.acknowledge` 仅确认 `fact`、保留 `dreaming` review 以保证 Work 重启幂等。
   - `session.work.child` 与按目标查询的 `session.work.targets` 支持从 `HostEventLedger` 读取 `dreaming-${runId}`（冷启动未 `session.ensure` 前亦可回放）；`session.work.children` 保持仅返回普通委派 worker，不污染普通子执行目录；`agent.deletion.plan` / `agent.deletion.purge` 纳入 `dreaming_runs` 子会话 ID。
   - `apps/node/src/main.ts` 接入 `onDreamingProgress` 回调。
4. **Work 投影支持外部 CLI Dreaming 执行步骤**（`packages/personal-assistant/src/work-projection.ts`、`packages/personal-assistant/src/knowledge.ts`）：
   - `work-projection.ts` 支持将 `system/notice`（`kind: 'dreaming_notice'`）投影为系统消息。
   - `KnowledgeUpdates` 对外部 CLI 主引擎（`isExternalCliMainRuntime(agent.mainRuntime)`）的 `dreaming` review 拉取 `session.work.child`，将工具调用、结果、正文、系统提示与模型失败记录幂等投影到对应的 `(session_id: childSessionId, turn_id: review.id)` Dreaming turn 内（位于 `host_receipt` 与 `turn_end` 之前）；`projectCliDreamingEvents` 返回 `boolean`，仅在全部页可靠落盘（`!more`）时才输出 `modelRuns` 失败提示并允许追加 `host_receipt` 与 `turn_end`，瞬时失败时不会提前封口；DSH 主引擎路径完全不变。

## 验证

- **TDD 红绿验证**：先新增 `packages/cli-runtime/tests/cli-dreaming-work-recording.test.ts` 与 `packages/personal-assistant/tests/knowledge.test.ts` 新用例确认修前失败（4 项断言红测），修复后全部转绿；并根据独立 Gate 4 审查意见补充跨阶段同原始 ID 隔离、瞬时 `session.work.child` 失败延迟封口恢复、以及多页分页 `modelRuns` 失败提示排序 3 项回归测试。
- **全量相关测试通过**：
  - `pnpm exec vitest run packages/cli-runtime/tests packages/personal-assistant/tests apps/node/tests/cli-main-node-bootstrap.test.ts apps/node/tests/runtime-partitions.test.ts apps/node/tests/custom-acp-main-agent.test.ts apps/node/tests/work-progress.test.ts`：**83 test files / 674 tests 全部通过**（含失败/成功/无变更/重启恢复/脱敏/跨阶段 ID 隔离/瞬时失败恢复/多页分页回归测试，以及 `RuntimePartitions` + `KnowledgeUpdates` + `InboxStore` 端到端集成测试）。
  - `pnpm --filter @nano/cli-runtime --filter @nano/personal-assistant --filter @nano/node typecheck`：全部通过。
  - `python3 -m pytest tests/contract/test_runtime_dependency_contract.py`：**16 passed**（架构依赖边界零破坏）。
  - `git diff --check`：0 告警。
