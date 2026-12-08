# bugfix-901: 修复逻辑时钟模式下 `schedule_*` 工具被运行时卸载移除的缺陷

## Relations

- Related: [feat-785-pa-proactivity](../feat-785-pa-proactivity/design.md)
- Related: [bugfix-660-shared-agent-lifecycle](../bugfix-660-shared-agent-lifecycle/design.md)
- Related: [PR #675](https://github.com/Mrchen116/nano-multiagent/pull/675)（`feat-896-prospective-proactivity-bench` 实跑冒烟定位到该缺陷）

## 原始报告

用户原话：

> [Thread: 评测集衡量Agent主动性升级; ref=thread_13a45818-053b-4218-bec6-2fb5f1e79e50] 找出来了平台既有 Bug，修下

关联线程 [评测集衡量Agent主动性升级](t3-thread://v2/87a288c3-131e-4aa8-97b2-ce13395f3e9e/13a45818-053b-4218-bec6-2fb5f1e79e50) 中定位的问题摘要：

> 在实跑冒烟轨迹与最小复现中定位到一处 **Nano 生产运行时缺陷**（超出本评测 unit 范围，本 PR 未改生产代码）：
> - 当逻辑时钟模式下首次调用 `schedule_create` 成功后，`packages/dsh-integration/src/features/cron.ts` 的 `scoped.inject(['schedule', ...])` 会因底层 `cron-owners` 切换/对齐导致 `schedule` 服务短暂卸载，同轮立即下发 `role=developer` `tool-removal` 移除了全部 6 个 `schedule_*` 工具（同轮第二个 `schedule_create` 直接报 `Error: unknown tool "schedule_create"`）。这也是冒烟中 `chk_d1_library_email_1150` 漏发以及 PA 借 12:45 唤醒顺带补发 11:50 诊所门户与图书馆提醒的根因。

## 现象 / 复现

### 实跑证据

在 `feat-896` 2 天真模型冒烟归档 `~/.cache/nano-evals/runs/prospective-smoke-feat-896-r2/archive/audit/requests.jsonl`（逻辑时钟起点位于历史时间 `2026-06-01`，早于宿主机墙上时钟 `2026-12-08`）：

1. `req#1` ~ `req#3`：PA 主会话上下文 `tools` 列表包含全部 6 个 `schedule_*` 工具（`schedule_create` / `schedule_list` / `schedule_update` / `schedule_delete` / `schedule_run` / `schedule_history`）。
2. `req#3` 中 PA 首次调用 `schedule_create`（创建每天 `11:00, 21:00` 的哮喘用药提醒，`scheduledAt = 2026-06-01T11:00:00+08:00`），工具调用本身返回成功。
3. 紧接着同一轮的 `req#12` 起，DSH `tool-registry` 立即注入 `role="developer"` 消息，包含全部 6 个 `tool-removal` 块：
   `[{"type":"tool-removal","toolName":"schedule_create"}, ..., {"type":"tool-removal","toolName":"schedule_update"}]`。
4. 从 `req#12` 直到整个 2 天冒烟结束（`req#293`），PA 主会话的 `tools` 列表彻底丢失全部 6 个 `schedule_*` 工具（`sched_count=0`），且后续任何同轮或跨轮的 `schedule_create` / `schedule_update` / `schedule_delete` 都无法再调用。

### 最小复现路径

启动启用逻辑时钟（`initialLogicalNowMs`）的 `NanoRuntime`，加载启用 `cron_scheduling: true` 的 Agent：
- 场景 A（逻辑时钟早于宿主机墙上时钟，如 `2026-06-01T08:00:00+08:00`）：Agent 在同一轮内连续或并行调用两次 `schedule_create`，或调用 `schedule_create` 后继续调用 `schedule_list` / `schedule_update` / `schedule_delete`。首次 `schedule_create` 后全部 6 个 `schedule_*` 工具被永久移除并产生 `tool-removal` developer 消息，第二次调用直接失败（`unknown tool`）或 RPC 报 `Schedule service is unavailable`。
- 场景 B（逻辑时钟晚于宿主机墙上时钟，如 `2027-03-15T14:00:00+08:00`）：即便 `Date.parse(record.scheduledAt) > Date.now()` 为真，每次 `createAtLogicalClock` / `alignToLogicalClock` / `advanceClock` 都会先调用 `unmountService(owner)` 再 `mountService(owner)`，导致 `scoped.inject(['schedule', ...])` 在异步窗口内反复拆解并重装全部 6 个工具与 `tool:schedule` 提示段，引发同轮并行调用竞态或 `tool-removal` / `tool-addition` 抖动。

## 根因

### 直接原因

1. **工具注册强绑定于底层 DSH `ScheduleService` 的挂载生命周期**：
   `packages/dsh-integration/src/features/cron.ts` 使用 `scoped.inject(['schedule', 'tools', 'systemPrompt', 'nanoProduct'], ...)` 注册 6 个 `schedule_*` 工具与 `tool:schedule` 系统提示段。每当 `CronOwners` 卸载该 Agent 的 `ScheduleService` fiber，Cordis 会立刻清理该注入作用域并注销全部 6 个工具。
2. **逻辑时钟模式错误复用墙上时钟 `ScheduleService` 并通过卸载/重挂抢占 `scheduleDomain` 句柄**：
   - `feat-785`（引入提交 `4ba42c8e6`，`feat(feat-785): implement proactive coordinator, 03:00 dreaming anchor and logical clock runtime`）在 `packages/dsh-integration/src/cron-owners.ts` 中为逻辑时钟新增了 `createAtLogicalClock`、`alignToLogicalClock` 与 `advanceClock`。
   - 由于 DSH 原生 `ScheduleService` 持有 `scheduleDomain` 的独占句柄并运行基于墙上时钟 `Date.now()` 的 `ScheduleRuntime` 定时器，上述三个方法在读写 `scheduleDomain` 前都调用了 `await this.unmountService(owner)`，直接触发 Cordis 拆除 `features/cron.ts` 的 6 个 `schedule_*` 工具。
   - 更致命的是，`createAtLogicalClock` 在 `finally` 中仅在 `Date.parse(record.scheduledAt) > Date.now()` 时才重新 `mountService(owner)`（为了防止墙上时钟 `ScheduleService` 立刻抢跑历史逻辑时间的任务）。当逻辑时钟设在早于墙上时钟的日期（例如 2026-06-01 评测场景）时，该条件恒为 `false`，`ScheduleService` 被**永久卸载**，全部 6 个 `schedule_*` 工具随之中途永久消失；`update` / `delete` RPC 走 `withSchedule` 也会因 `!owner.fiber` 报 `Schedule service is unavailable`。
   - 此外，逻辑时钟模式下 `schedule_update` 仍调用依赖墙上时钟 `Date.now()` 的 `ScheduleService.edit`（`updateSessionSchedule`），历史逻辑时间更新目标会被 DSH `not_future` 拒绝；`schedule_delete` 也依赖 `withSchedule`；`history` 离线分支在查无任务时抛 `Error('Unknown schedule')` 而非按契约返回 `{ id, code: 'schedule_not_found' }`；`advanceClock` 之前还会无条件 `mountService`，若存在历史逻辑时间待触发任务会导致墙上时钟定时器提前抢跑。

### 为什么这种错误能溜进来

`feat-785` 的回归测试（`packages/dsh-integration/tests/proactive-dreaming-clock.test.ts`）把逻辑时钟锚定在 `2027-03-15`（严格大于 2026 墙上时钟），且该轮只调用了一次 `schedule_create`，既未触发 `scheduledAt <= Date.now()` 的永久卸载分支，也未断言 LLM 请求流中是否出现 `tool-removal` 或同轮连续/并行调用 `schedule_*` 工具。

### 原始设计意图与必须保住的不变量

- **来源 1（`bugfix-660-shared-agent-lifecycle`）**：每个 Agent 通过独立隔离域 `scheduleRealm(agentId)` 与独立 `storageDomain` 持有各自的 schedule 表与生命周期，停用/删除 Agent 或 `pause()/resume()` 升级屏障时按 owner 启停，互不干扰。
- **来源 2（`feat-785-pa-proactivity`）**：
  1. 墙上时钟生产路径（未传 `initialLogicalNowMs`）必须继续完全由 DSH 原生 `ScheduleService` 驱动（包括 `rrule`、原生定时器和崩溃恢复），行为零回归；
  2. 逻辑时钟模式（传入 `initialLogicalNowMs`）必须严格通过 `@deepseek-ai/dsh-schedule` 公开导出（不 fork/patch/private import DSH）按 `logicalNow` 确定性创建、列出、更新、删除、推进并投递 `source: { kind: 'schedule' }`，并维持 `lastDelivery` 与 `deliveryHistory.records` 收据不变量；
  3. 逻辑时钟模式下，不论 `logicalNow` 早于、等于还是晚于宿主机墙上时钟，只要 Agent 的 schedule 能力处于启用状态，6 个 `schedule_*` 工具与 `tool:schedule` 提示段都必须保持稳定注册，严禁在工具调用或 `runtime.clock.advance` 期间卸载/重装或下发 `tool-removal`，也严禁墙上时钟定时器抢跑逻辑时钟任务；
  4. `setEnabled(agentId, false)`、`pause()` / `resume()`、`configuration.catalog`（`freshCatalog` 屏障）与 `disposeAgent` 的启停对称性在两种模式下均须保住。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| G1 代码与模型可见上下文审查 | 1. 逻辑时钟模式与墙上时钟模式的 `CronOwners` / `features/cron.ts` / `agent-config.ts` / `index.ts` 解耦是否正确、完整覆盖 `create`/`list`/`update`/`delete`/`history`/`run`/`advanceClock`/`pause`/`resume`/`disposeAgent` 且遵守 DSH 公开导出边界？<br>2. 在逻辑时钟（早于与晚于墙上时钟）下连续及并行调用 `schedule_*` 与推进时钟时，模型实际可见 `tools` schema、`tool:schedule` system prompt 与消息历史是否完全无 `tool-removal` 抖动，且禁用/停用 Agent 时仍正确卸载？ | `change-code-review` + `agent-context-review` | 独立审查者核对冻结提交 diff、新旧 Vitest 测试结果及测试生成的原始 LLM 请求轨迹（`llm-calls.jsonl`）中的 `tools` 与 `messages` 字段 |

## 修复

- **引入独立的 `nanoScheduleOwner` 隔离服务与 `scheduleOwnerRealm(agentId)`**（`packages/dsh-integration/src/features/cron.ts`、`packages/dsh-integration/src/cron-owners.ts`、`packages/dsh-integration/src/agent-config.ts`）：
  - 区分 `scheduleRealm(agentId)`（承载 DSH 原生 `schedule` 服务）与 `scheduleOwnerRealm(agentId)`（承载 `ScheduleOwnerHandle`：`{ mode: 'native', schedule }` 或 `{ mode: 'logical' }`），避免同 Symbol 槽位冲突。
  - `features/cron.ts` 改为注入 `nanoScheduleOwner`；`agent-config.ts` 的 `freshCatalog` 同步改为等待 `nanoScheduleOwner`。
- **逻辑时钟模式下彻底不挂载墙上时钟 `ScheduleService`**（`packages/dsh-integration/src/cron-owners.ts`、`packages/dsh-integration/src/index.ts`）：
  - `CronOwners.mountService` 在 `this.logicalClock` 下仅挂载轻量 `availabilityFiber` 提供 `{ mode: 'logical' }`，不再启动 DSH 墙上时钟 `ScheduleService`（消除历史逻辑时间任务被墙上时钟定时器抢跑，以及每次读写 `scheduleDomain` 前卸载/重挂导致的工具丢失）。
  - 移除 `createAtLogicalClock` 与 `advanceClock` 中的 `unmountService` / `mountService` 切换与 `alignToLogicalClock` 补丁路径。
  - 补全逻辑时钟原生 domain 路径的 `updateAtLogicalClock`（含乐观并发 `expected`、`schedule_ended`、传入 `change` 激活已结束任务、传入相同规则保留原 `scheduledAt`、以及 `rrule` 返回结构化 `invalid_rule`）与 `deleteAtLogicalClock`，并在 `index.ts` `schedule.command` 与 `LogicalCronClock` 完整接入。
  - 修复 `history` 离线分支缺省记录时抛错的问题，统一按契约返回 `{ id, code: 'schedule_not_found' }`。
  - 保持与墙上时钟 `withSchedule` 严格对称：逻辑时钟 `create`/`list`/`update`/`delete` 均校验 `owner.availabilityFiber`，`advanceClock` 校验 `!owner.availabilityFiber`，`pause()` / `resume()` / `disposeAgent()` 统一覆盖 `availabilityFiber`。
- **提交记录**：
  - `dc2258b2d` — `fix(dsh-integration): keep schedule_* tools mounted in logical clock mode (bugfix-901)`
  - `00f74bac3` — `fix(dsh-integration): guard logical-clock schedule RPCs on availabilityFiber and preserve unchanged rule timing`

## 验证

1. **修前红测复现**（`packages/dsh-integration/tests/logical-clock-schedule-tools.test.ts`）：
   - 历史逻辑时钟（`2026-06-01T08:00:00+08:00`）用例失败：同轮并行调用两次 `schedule_create` 仅写入 1 条（预期 2 条，实际 1 条），6 个 `schedule_*` 工具被永久移除。
   - 未来逻辑时钟（`2027-06-01T08:00:00+08:00`）用例失败：同轮第二次 `schedule_create` 直接返回 `Error: unknown tool "schedule_create"`。
2. **修后全绿验证（`00f74bac3`）**：
   - `pnpm build`（8/8 workspace projects）与 `pnpm typecheck`（含 `evals/tsconfig.json`、`scripts/contract-inventory`）：**0 errors**。
   - 新增回归测试 `pnpm vitest run packages/dsh-integration/tests/logical-clock-schedule-tools.test.ts`：**2/2 passed**（验证历史/未来逻辑时钟并行与连续 `schedule_create`/`list`/`update`/`delete`/`history`/`runtime.clock.advance` 全程 0 `tool-removal` / 0 `tool-addition` / 0 `unknown tool`、6 个工具与 `tool:schedule` 稳定可见、历史逻辑任务无墙上时钟抢跑、`rrule`/`schedule_not_found`/`schedule_conflict`/`schedule_ended`/重新激活/同规则保留 `scheduledAt`、禁用卸载后 RPC 拒绝 `Schedule service is unavailable` 及重新启用恢复）。
   - 既有回归套件：`cron.test.ts`（2/2）、`capabilities.test.ts`（7/7）、`proactive-dreaming-clock.test.ts`（1/1）、`subagent-recovery-and-model-cascade.test.ts`（3/3）、`halo-runtime-e2e.test.ts`（1/1）、`global-proactivity-dreaming-approval.test.ts`（2/2）、`prospective-waiting-recovery.test.ts`（2/2）、`update-barrier-native.test.ts`（2/2）、`fresh-workspace-catalog.test.ts`、`schedule-deletion-native.test.ts`、`agent-disable-native.test.ts` 全部通过。
   - 契约与文档检查：`GITHUB_BASE_REF=develop python3 -m pytest tests/contract/` **133/133 passed**（含 `test_runtime_dependency_contract.py` 15/15 与 `test_new_test_files_under_400_lines`，新增测试 329 行）；`./scripts/docs-check` 通过。
