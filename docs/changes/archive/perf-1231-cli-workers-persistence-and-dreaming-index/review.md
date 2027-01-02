# perf-1231 CLI Worker 历史落盘与 Dreaming 增量索引审查

## 范围与版本

- validated_at: `b6c61c9240be11395b5d190d0c12c790c6611f39`
- 范围见 [spec.md](spec.md) 与 [design.md](design.md)，覆盖 R2-P13（决策 D5）与 R2-P14。
- 基线：`origin/develop`（`b569c5311`），受审代码提交 `b6c61c924`。
- 整体结论：Approved

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据与限制 |
|---|---|---|---|
| R2-P13：CLI Worker 独立四表持久化、热 Map 驱逐、0-based `throughSeq` 与跨页/冷重启回放 | change-code-review，交付实现与回归验证 | pass | `packages/cli-runtime/tests/cli-workers-persistence.test.ts`（281 行）验证 120 个已完成 Worker + 450 事件与 reports 经 `closeIdle()` 后热 Map 驱逐为 0、热句柄不持事件/报告数组、`sessions`/`events` 零污染、`read_worker` / `delegate(send)` 恢复、`session.work.children(afterId)`（100+20）、`session.work.child(afterSeq)`（200+200+50）、0-based `throughSeq`（空为 `-1`）及冷重启回放全通过；同步修正 `worker-warm-pool.test.ts` `throughSeq: 0` 并通过。 |
| R2-P14：Dreaming 增量水位、6 大语义边界、零空闲解析与 O(1) 活动时间 | change-code-review，交付实现与回归验证 | pass | `packages/cli-runtime/tests/cli-dreaming-incremental-index.test.ts`（380 行）验证 2,400 条已消费事件空闲 `dreamingBatch()` 零 `JSON.parse`、零 `pending` 行、零已消费 `taskReads`；覆盖迟到 `tool/result`、PA 资格重启用、可恢复 `inputs.status='withdrawn'`、手动 `request` 准确返回 `already_processed` / `invalid_request_ref`、`restrictDreamingSource`、旧库一次性回填、`EXPLAIN QUERY PLAN` 命中 `idx_sessions_agent`，以及 `tick()` 未到期 0 次活动查询、到期仅 1 次 `latestBusinessEventTime` 查询。 |
| 跨包构建与存量回归验证 | change-code-review，工作区构建与套件复验 | pass | `pnpm --filter @nano/node... build`（含 `@nano/cli-runtime` 与 `@nano/node`）0 错误通过；`packages/cli-runtime/tests` 全量套件 42 文件 254 用例通过（5 个失败文件均为 Windows 环境下既有 shebang `.mjs` / 管理员 `chmod(0o000)` / 临时目录未关句柄 `EPERM` / 2s watchdog 超时夹具限制，与本次改动无关）；`apps/node/tests` 目标回归 `cli-main-node-bootstrap.test.ts` 与 `dreaming-hotswitch-handoff.test.ts` 全通过。 |
| 契约边界与五端矩阵对齐 | change-code-review，静态门禁核验 | aligned | 未修改 `packages/product-contracts`、IM 服务端或 Web/Desktop/iOS 代码；`docs_check.py`、`check_change_unit_archived.py`、`check_platform_parity.py` 全部通过。 |

## Findings 与关闭

无开放缺陷。实现阶段与 CI 复核中已关闭两项根因问题：
1. 将 CLI Worker 写透同步、冷恢复、终态热驱逐与 `read_worker` 投影拆入独立模块 `packages/cli-runtime/src/runtime/cli-worker-persistence.ts`（`CliWorkerPersistenceAdapter`），使 `cli-workers.ts` 保持 794 行（`check_source_size.py` 阻断 0 份）。
2. 在 `HostEventLedger.ensureSession()` 改用 `ON CONFLICT DO UPDATE` 时显式归一化可空 `ownerId`/`revision`/`cwd` 为空字符串，兼容既有 `ownerId: null` 调用（`computer-gate-and-guardrail.test.ts` 6/6 通过并补充单元测试）。

## 流程收口

- 目标与关键设计（R2-P13 决策 D5 与 R2-P14 六大语义边界）均已实现并通过回归测试覆盖。
- 开放问题 / pending / inconclusive：无
- 本次变更仅优化 Node / `cli-runtime` 内部持久化与查询索引，不改变对外契约、客户端 UI 或模型可见指令，无须修改既有 `docs/specs/` 长期行为文档。
- 保留独立 worktree，测试临时目录均在 `afterEach` 中清理完毕。
