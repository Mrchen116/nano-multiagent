# bugfix-906-eval-infra-clock-and-sandbox: Review

## 范围与版本

- 本次问题与需求/设计位置：[incident.md](incident.md)、[design.md](design.md)、[design-review.md](design-review.md)
- 实际 `executed_base` / `validated_at`：`683df70d6d638ec2068d89093848a3d226f3890b` / `0b03915a1ce9ca424d1c6d1b7760ebb91dabf229`
- 最终 `effective_base` / `effective_through` 与保留依据：`683df70d6d638ec2068d89093848a3d226f3890b` / 本次归档提交（相对 `validated_at` 仅包含 `review.md` 归集、unit 目录移入 `docs/changes/archive/` 及归档后相对链接层级调整，零代码或行为变更，G1 审查结论完整保留）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 1a. 宿主离散事件步进、边界保护与无条件 `idle()` 结算（严格 `< targetMs`、下界钳制、分源防停滞、`maxIntermediateSteps`、中间停靠固定 `runProactive: false`、无条件 `idle()`、`sendOwnerMessage` 预算复位） | `change-code-review`（独立审查者 `60f64cc8`，`full`） | `pass` | `evals/pa-eval-rig.ts:853-956,970-991` 逐行核对闭合；独立复跑 `evals/pa-eval-rig.test.ts` 4/4 通过。 |
| 1b. `nextDreamingAt` 可激活守卫与 `evaluationControl` 登记 | `change-code-review`（独立审查者 `60f64cc8`，`full`） | `pass` | `packages/dsh-integration/src/evaluation/halo-runtime.ts:553-567` 与 `Dreaming.tick` 对齐；`halo.ts:630-660` 守卫完备；`packages/product-contracts/src/runtime-control-rpc.ts:217` 仅扩展隔离 UDS `evaluationControl`。独立复跑 `runtime-wire-contract.test.ts` 7/7 通过。 |
| 1c. `evals/prospective/service.ts` 全收口与 `evals/halo/service.ts` `dayGap >= 3` `idle_day` 锚点修复 | `change-code-review`（独立审查者 `60f64cc8`，`full`） | `pass` | 全仓 `evals/` 除 `pa-eval-rig.ts:878` 外零 `sandbox.advanceClock` 直调；`evals/halo/service.ts:580-610,752-766` 抽出 `resolveHaloIdleDayWindow` 消除既有死代码并在 `09:00` 清算前日游标。独立复跑 `evals/prospective/service.test.ts` 7/7、`evals/pa-eval-rig.test.ts` 4/4 通过。 |
| 1d. DSH 公开导出边界、生产零回归、delta-spec 校对与 6 份评测集 `README.md` 同步 | `change-code-review`（独立审查者 `60f64cc8`，`full` + `corrected-delta`） | `pass` | `control.ts:48-115` 仅使用公开 `agent.ctx.tools.restrict({ deny })`，生产 `ToolSelection`/`fixedTools`/`ScheduleService`/`Dreaming` 零改动；delta-spec `no spec delta` 对齐；6 份评测集 README 同步完整；独立复跑 `pnpm typecheck`、12 组 Vitest（44 tests）、`pytest tests/contract/` 与 `./scripts/docs-check` 全绿。 |
| 2a. 三套评测沙盒模型可见 `tools[]`（不含 `external_credential` / `dynamic_mcp`、零 `tool-removal`）及生产对照保留 `fixedTools` | `agent-context-review`（独立审查者 `60f64cc8`，实施模式） | `pass` | 独立亲读冻结版本捕获的 4 份原始请求轨迹（`halo-requests.jsonl` 32 工具、`dolphinbench-requests.jsonl` 23 工具含动态挂载 `stub_ping`、`memory-answer-requests.jsonl` 21 工具，均零出现两项禁用工具与 `tool-removal`；`production-calls.jsonl` 20 工具完整保留两者）。限制：基于确定性 mock LLM fixture 捕获。 |
| 2b. 跨夜 `18:00` → `03:05` 原始轨迹与回执核验（`21:00` 定时准点 + `03:00` Dreaming 当夜完成） | `agent-context-review`（独立审查者 `60f64cc8`，实施模式） | `pass` | 独立亲读 `overnight-requests.jsonl`（`req#0`–`req#8`）与 `overnight-receipts.json`：根会话 `tools[]` 5 轮严格稳定、`history[0].deliveredAt === asthmaOutbound[0].createdAt === 2026-06-03T13:00:00.000Z`（`21:00+08:00`），Dreaming 在 `2026-06-03T19:00:00Z`（`2026-06-04T03:00+08:00`）完成且 `lastCompletedCycle = "2026-06-04"`。限制：基于确定性 mock LLM fixture 捕获。 |

## Findings 与关闭

无存活 findings（0 CRITICAL / 0 WARNING）。

## 流程收口

- 重要目标和关键设计覆盖：全部覆盖（离散事件逐点时钟步进与边界守卫、共享 `pa-eval-rig.ts` 无条件 `idle()` 结算与调用方收口、三套评测沙盒工具可见面隐藏与生产 `fixedTools` 零回归）。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`no spec delta`（经独立审查者确认 `gateway` 与 `im` 均无需修改生产 canonical spec）。
- 版本变化后保留 / 补验的判断与依据：归档提交仅移动 `docs/changes/bugfix-906-eval-infra-clock-and-sandbox/` 至 `docs/changes/archive/`、写入本 `review.md` 并调整文档相对链接深度，未改动任何代码或测试，G1 审查结论完整保留。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：独立审查收口后已删除临时原始轨迹证据目录 `/tmp/bugfix-906-g1-evidence` 并核实不存在；本任务无常驻服务。开发 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-906-eval-infra-clock-and-sandbox` 按仓库规范保留至 PR 合入后清理（owner：接手合入的 Agent）。
- 交付范围与剩余事项：推送 `unit/bugfix-906-eval-infra-clock-and-sandbox` 并创建目标为 `develop` 的 PR，交由用户复审与合并。
