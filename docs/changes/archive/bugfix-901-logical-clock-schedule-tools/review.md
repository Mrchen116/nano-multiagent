# bugfix-901-logical-clock-schedule-tools: Review

## 范围与版本

- 本次问题与需求/设计位置：[fix.md](fix.md)（Bugfix lite，单包 `packages/dsh-integration`）
- 实际 `executed_base` / `validated_at`：`51173e84825e26b3164e0c6b4eb454d6c8b98b36` / `00f74bac37afca9e9f1fbbe95a70a6a440d1ff04`
- 最终 `effective_base` / `effective_through` 与保留依据：`51173e84825e26b3164e0c6b4eb454d6c8b98b36` / `00f74bac37afca9e9f1fbbe95a70a6a440d1ff04`（Round 2 补丁仅改动 `cron-owners.ts` 与 `logical-clock-schedule-tools.test.ts`，未触及 `features/cron.ts`、`agent-config.ts`、`index.ts` 或模型提示词/工具注册路径，故 Q2 `agent-context-review` 沿用 Round 1 直接原始轨迹审查结论并经 Round 2 测试复跑确认；后续归档提交仅更新 `docs/changes/archive/` 文档）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| Q1：逻辑时钟与墙上时钟的 `CronOwners` / `features/cron.ts` / `agent-config.ts` / `index.ts` 解耦正确性、完整 CRUD/时钟/启停对称性与 DSH 公开导出边界 | `change-code-review`｜独立审查者（subagent `1099e23a-f498-4c1e-a0cf-1698157d5853`）｜Round 1 `full`（`dc2258b2d`）→ Round 2 `closure` + `patch`（`00f74bac3`） | pass | 独立审查者核对 `51173e848..00f74bac3` 全量 diff；验证 `tsc --noEmit` 0 错误、`test_runtime_dependency_contract.py` 15/15 通过（全部 `@deepseek-ai/dsh-schedule` 导入均为公开导出）、Round 1 7 个 Vitest 套件 21/21 与 Round 2 4 个 Vitest 套件（`logical-clock-schedule-tools` / `proactive-dreaming-clock` / `cron` / `update-barrier-native`）7/7 全部通过；Round 1 两项 findings（`F1`、`F2`）已在 `00f74bac3` 确认关闭 |
| Q2：历史/未来逻辑时钟下连续及并行调用 `schedule_*` 与 `runtime.clock.advance` 时模型实际可见 `tools`、`tool:schedule` 系统提示与 `messages` 零 `tool-removal` 抖动，且禁用/停用时干净卸载 | `agent-context-review`｜独立审查者（subagent `1099e23a-f498-4c1e-a0cf-1698157d5853`）｜Round 1 实跑原始 `llm/stream` 载荷观察（`dc2258b2d`）→ Round 2 增量复核（`00f74bac3`） | retained | Round 1 独立审查者亲自运行隔离探针并检查原始 `llm/stream` 请求的完整 `tools` schema、`system`、`messages` 与 `session.capabilities` `prompt.sections`：历史逻辑时钟（`2026-06-01`）5 次调用与未来逻辑时钟（`2027-06-01`）5 次调用均全程包含全部 6 个 `schedule_*` 工具 schema 与 `tool:schedule` 提示段，0 `tool-removal` / 0 `tool-addition`；禁用（含既有会话与新会话）后 0 `schedule_*` 工具且移除 `tool:schedule`，重新启用、`update.prepare/release`、`agent.disable/enable` 均干净恢复。Round 2 仅改 `cron-owners.ts` 与测试，无工具注册/提示词变更且 `logical-clock-schedule-tools.test.ts` 复跑通过，沿用 `dc2258b2d` 通过结论 |
| 最终契约校对（canonical spec delta） | `change-code-review`｜独立审查者（subagent `1099e23a-f498-4c1e-a0cf-1698157d5853`）｜Round 1 + Round 2 | no spec delta | 核对 `docs/specs/gateway/heartbeat-cron.md` 既有契约已完整定义定时工具可见性、禁用边界与运行语义，无需修改 canonical spec |

## Findings 与关闭

### F1（Blocking，`CONFIRMED` → `closed`）

- **位置**：`packages/dsh-integration/src/cron-owners.ts`（`createAtLogicalClock`、`listAtLogicalClock`、`updateAtLogicalClock`、`deleteAtLogicalClock`、`advanceClock`）
- **问题与影响**：`dc2258b2d` 中上述逻辑时钟方法未检查 `owner.availabilityFiber`，导致 `setEnabled(agentId, false)` 或 `pause()` 卸载 schedule owner 后，`schedule.command` 仍可执行读写且 `advanceClock` 仍会扫描投递，破坏与墙上时钟 `withSchedule` 的对称性；`listAtLogicalClock` 还残留不可达的 `if (owner.fiber)` 分支。
- **严重度 / 证据状态**：`high` / `CONFIRMED`（独立审查者通过真实 RPC 探针复现）
- **Resolution**：提交 `00f74bac3` 在 `createAtLogicalClock`（`:429`）、`listAtLogicalClock`（`:452`，并删除死分支）、`updateAtLogicalClock`（`:476`）、`deleteAtLogicalClock`（`:549`）中统一增加 `if (!owner.availabilityFiber) throw new Error('Schedule service is unavailable')`，在 `advanceClock`（`:577`）增加 `!owner.availabilityFiber` 守卫，并在 `logical-clock-schedule-tools.test.ts:218-232` 补充禁用后 4 项 CRUD RPC 均拒绝的回归断言。
- **独立关闭依据**：Round 2 审查者核对 `dc2258b2d..00f74bac3` diff 并独立复跑 Vitest 与 `tsc --noEmit` 确认 `closed`。

### F2（Non-blocking，`CONFIRMED` → `closed`）

- **位置**：`packages/dsh-integration/src/cron-owners.ts`（`updateAtLogicalClock`）
- **问题与影响**：对活跃任务传入与当前规则语义相同的 `change` 时，无条件基于 `nowMs` 重算 `scheduledAt` 并置 `changedRule = true`，与 DSH 原生 `updateScheduleRecord` 保留原 `scheduledAt` 的语义存在细微差异。
- **严重度 / 证据状态**：`low` / `CONFIRMED`
- **Resolution**：提交 `00f74bac3` 新增 `sameScheduleRule`（`:189-201`），对活跃任务传入语义相同规则时保留原 `scheduledAt` 并保持 `changedRule = false`，并在 `logical-clock-schedule-tools.test.ts:243-253` 补充回归断言。
- **独立关闭依据**：Round 2 审查者核对 diff 并独立复跑测试确认 `closed`。

**当前存活 findings**：无。

## 流程收口

- 重要目标和关键设计覆盖：逻辑时钟模式下历史/未来时间并行与连续调用 `schedule_*` 工具、`runtime.clock.advance`、禁用/重启用、`pause`/`resume`、`freshCatalog` 屏障及墙上时钟零回归均已覆盖并验证。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`no spec delta`（独立审查者 Round 1/2 确认）
- 版本变化后保留 / 补验的判断与依据：`00f74bac3` 经 Round 2 独立复审闭环通过；本归档提交仅更新 `docs/changes/archive/bugfix-901-logical-clock-schedule-tools/{fix.md,review.md}`，不改变任何代码与运行行为。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：临时探针脚本与隔离 `$TMPDIR` runtime 目录均已清理，无遗留进程；开发 worktree `.worktrees/bugfix-901-logical-clock-schedule-tools` 按 PR 合入前保留规则保留，待 PR 合入后由接手/合并 Agent 清理。
- 交付范围与剩余事项：分支 `unit/bugfix-901-logical-clock-schedule-tools` 推送远端并向 `develop` 发起 PR，等待远端 CI 绿灯与人工审阅合并（不自动 merge）。
