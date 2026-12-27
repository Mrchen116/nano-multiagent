# bugfix-1186: 首次 Dreaming 跨运行时交接被当天周期覆写

## Relations

- Related: `feat-1176-unified-harness-dreaming`

## 原始报告

> 顺带发现的一处 `develop` 既有 CI 隐患：`apps/node/tests/dreaming-hotswitch-handoff.test.ts:82` 在 `2026-12-27` 稳定失败（期望 `lastConsolidatedCycle: '2026-12-26'`，实际 `'2026-12-27'`）。
> 用户确认：「那你修一下，做根因修复。」

## 现象 / 复现

- 自 `2026-12-27` 起，运行 `pnpm vitest run apps/node/tests/dreaming-hotswitch-handoff.test.ts` 必现失败：
  - 测试向全新的 `CliMainRuntime`（ledger 中尚无该 Agent 的 `dreaming_state`）导入 `DSH → CLI` 交接快照 `{ lastCompletedCycle: '2026-12-27', lastConsolidatedCycle: '2026-12-26' }`。
  - 紧接着 `knowledge.dreaming.handoff.export` 读回的 `lastConsolidatedCycle` 变成了 `'2026-12-27'` 而非 `'2026-12-26'`。

## 根因

- **功能引入与坏行为落点**：均引入自 `cb0e91470`（`feat-1176/M1: unify DSH and external CLI Dreaming scheduling, boundary resilience, and handoff`，2026-12-26 18:41）。
- **原始设计意图与必须保住的不变量**（追溯自 `docs/changes/archive/feat-1176-unified-harness-dreaming/design.md`）：
  1. `lastCompletedCycle` 与 `lastConsolidatedCycle` 有意分离：低增量静默延后（`< 2000 tokens` 且 `< 3 天` 且无人类拍板）时只推进 `lastCompletedCycle`，**必须保持 `lastConsolidatedCycle` 不动**，以便 3 天陈旧阈值继续累计并按期触发真正巩固。
  2. `DSH ↔ CLI` 双向热切换（含 `CLI → DSH` 冷启动 `maintenance/dreaming-handoff.json`）必须无损延续 `lastCompletedCycle`、`lastConsolidatedCycle`、`lastSuccessAutomatic` 与 `integratedTaskContextIds`。
  3. **既有持久化状态不倒退**：若目标运行时（CLI SQLite `dreaming_state` 或 DSH `owners` 表 / 旧 `dreaming-state.json`）**已经存在**该 Agent 的调度状态，再合入交接快照时仍须通过 `mergeDreamingScheduleHandoff` 取较晚周期（`laterDateKey`），不得回退已推进的进度。
- **为什么这种错能进来**：
  1. **CLI 侧 `importDreamingHandoff`（`packages/cli-runtime/src/runtime/cli-main-runtime.ts:689-700`）**：当 `ledger.getDreamingState(agentId)` 为 `null`（首次从 DSH 切入外部 CLI）时，代码先用当前系统时间 `cycleSlotKey(nowMs, tz, anchorHour)` 构造了一个占位 `existing`（含 `lastCompletedCycle = 今天`、`lastConsolidatedCycle = 今天`），再交给 `mergeDreamingScheduleHandoff(existing, snapshot)` 做 `laterDateKey(今天, incoming)`。结果传入的任何早于「今天」的 `lastCompletedCycle` / `lastConsolidatedCycle` 都会被「今天」吞掉。2026-12-26 写测当天 `cycleSlotKey(nowMs)` 恰好等于 `'2026-12-26'`，掩盖了该缺陷；2026-12-27 跨天后立刻暴露。
  2. **DSH 侧对称隐患（`packages/dsh-integration/src/knowledge/dreaming.ts:310-318, 378-405`）**：当一个原本只在外部 CLI 运行过的 Agent **首次**从 `CLI → DSH` 切换（经 `importHandoff` 或冷启动 `maintenance/dreaming-handoff.json`）时，`owner(config)` 在 `owners` 表与旧 `dreaming-state.json` 均不存在的情况下，同样先用 `cycleSlotKey(this.now())` 初始化了「今天」，随后 `mergeDreamingScheduleHandoff` 也会用「今天」吞掉传入的较早 `lastCompletedCycle` / `lastConsolidatedCycle`。
  3. **测试未注入固定时钟**：`apps/node/tests/dreaming-hotswitch-handoff.test.ts` 硬编码 `'2026-12-26'` / `'2026-12-27'` 且未给 `CliMainRuntime` 传确定性 `now` 时钟。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与根因回归审查 | 首次交接（CLI 与 DSH 两侧含冷启动）是否完整保留早于 `nowMs` 的 `lastCompletedCycle`/`lastConsolidatedCycle`，同时二次往返切换仍保持 `laterDateKey` 单调不回退，且测试完全摆脱墙钟依赖 | `change-code-review` | 独立审查 diff，核验 `dreaming-schedule.ts`、`cli-main-runtime.ts`、`dreaming.ts` 与新增回归测试实跑结果 |

**关键旅程录屏**: 不录。本次为纯后台 Node / DSH / CLI Dreaming 交接调度状态合并逻辑与单元测试修复，不涉及任何前端或桌面 UI 可观察交互界面。

## 修复

1. **共享首次交接周期解析函数（`packages/cli-runtime/src/knowledge/dreaming-schedule.ts`）**：
   - 新增纯函数 `resolveInitialDreamingCycles({ nowMs, timeZone, anchorHour, handoff })`：当目标运行时首次建账且存在传入交接快照时，优先保留 `handoff.lastCompletedCycle` 与 `handoff.lastConsolidatedCycle`（缺失字段才回退至 `cycleSlotKey(handoff.lastSuccessAutomatic ?? nowMs)` 与 `lastCompletedCycle`），避免用当天周期先占位再 `laterDateKey` 吞掉较早的未巩固周期。
2. **外部 CLI 侧首次交接修复（`packages/cli-runtime/src/runtime/cli-main-runtime.ts`）**：
   - `importDreamingHandoff` 区分「ledger 已有持久化状态」与「首次进入 CLI」：已有状态仍经 `mergeDreamingScheduleHandoff(saved, snapshot)` 单调合并；首次进入时直接通过 `resolveInitialDreamingCycles` 落账，保留传入的 `lastCompletedCycle`、`lastConsolidatedCycle`、`lastSuccessAutomatic` 与去重截断后的 `integratedTaskContextIds`。
3. **DSH 侧对称根因修复（`packages/dsh-integration/src/knowledge/dreaming.ts`）**：
   - 抽取 `readColdHandoff(agentHome)`，使 `owner(config, incomingHandoff?)` 在 `owners` 表与旧 `maintenance/dreaming-state.json` 均不存在的首次建账路径中，先读取冷启动 `maintenance/dreaming-handoff.json` 并结合 `incomingHandoff` 通过 `resolveInitialDreamingCycles` 初始化周期，再在存在双方交接时合并，避免冷/热首次 `CLI → DSH` 交接被 `this.now()` 覆写；已有 `owners` 或 `dreaming-state.json` 路径仍保持 `mergeDreamingScheduleHandoff` 单调不回退。
4. **消除测试墙钟耦合与补齐回归覆盖**：
   - `apps/node/tests/dreaming-hotswitch-handoff.test.ts`：注入严格晚于交接周期的确定性时钟 `now: () => Date.parse('2026-12-28T09:00:00Z')`，验证首次 `DSH → CLI` 完整保留早于当天的 `lastConsolidatedCycle`（`'2026-12-26'`），同时补充陈旧二次导入不回退断言。
   - `packages/dsh-integration/tests/dreaming-prelaunch-and-handoff.test.ts`：新增确定性时钟 `2027-01-05` 回归用例，覆盖首次 `CLI → DSH` 实时 `importHandoff`、陈旧二次导入不回退，以及空 DSH 首次冷启动消费 `maintenance/dreaming-handoff.json`。

## 验证

- 修前复现：`2026-12-27` 在基线运行 `pnpm vitest run apps/node/tests/dreaming-hotswitch-handoff.test.ts` 稳定失败（期望 `lastConsolidatedCycle: '2026-12-26'`，实际 `'2026-12-27'`）。
- 修后验证：
  - `pnpm --filter @nano/product-contracts build && pnpm --filter @nano/cli-runtime build && pnpm --filter @nano/dsh-integration build`：PASS
  - `pnpm typecheck`：PASS
  - `pnpm vitest run apps/node/tests/dreaming-hotswitch-handoff.test.ts packages/dsh-integration/tests/dreaming-prelaunch-and-handoff.test.ts packages/dsh-integration/tests/dreaming-boundary-resilience.test.ts packages/dsh-integration/tests/memory-capacity-and-gating.test.ts packages/cli-runtime/tests/cli-dreaming-schedule-and-retry.test.ts packages/cli-runtime/tests/cli-dreaming-timeout-watchdog.test.ts`：全部 PASS
