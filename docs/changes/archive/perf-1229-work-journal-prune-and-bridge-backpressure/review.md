# perf-1229-work-journal-prune-and-bridge-backpressure: Review

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- executed_base：`origin/develop`（`b569c5311`）
- Reviewed HEAD：`b63b274a1`
- validated_at：`b63b274a1`
- effective_base / effective_through：`origin/develop`（`b569c5311`） / `b63b274a1`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| R2-P09：Work journal 标量 `observed_at` 迁移、O(1) 稳态 barrier 定位、`maxJournalDeleteRows` 限流与 `node_work_event_dedup` 部分索引 | 代码核对与回归实测（`bfc1d6556`） | `pass` | `packages/personal-assistant/src/inbox.ts` 与 `node-work-store.ts` 完成旧库自动迁移回填（安全跳过非文本/损坏 JSON）、显式列插入与 `purgeAgent` 置空、`LIMIT 1` O(1) 稳态剪枝及 `node_work_event_dedup_ephemeral` 索引；`node-work-store-prune.test.ts`、`node-work-store.test.ts`、`work-sync.test.ts` 与 `work-registration-recovery.test.ts` 全部通过，`EXPLAIN QUERY PLAN` 实证命中部分索引 |
| R2-P11：本地桥接有界 FIFO 写队列、原子 `sendChunked` 防交错、软/硬背压退订销毁与健康观察者隔离（决策 D4） | 代码核对与回归实测（`b63b274a1`） | `pass` | `apps/node/src/local-bridge-writer.ts`（独立拆出 230 行）、`apps/node/src/local-bridge.ts`（621 行，符合 800 行上限并 re-export 兼容）与 `local-bridge-streams.ts` 实现 `createBridgeFrameWriter` 有界 FIFO 队列（默认 `512` 帧 / `4 MiB`），空闲连接保留 18 MiB 大轨迹流畅传输（`desktop-local-bridge.test.ts` 通过），软水位跳过 `stream`/`progress`，硬上限同步清理队列、退订 `activeWorkObservers` 并 `socket.destroy()`；`local-bridge-backpressure.test.ts` 4/4 与 `local-work-direct.test.ts` 全绿 |
| 构建、类型检查、源码规模门禁与多包边界回归 | `pnpm build` / `typecheck` / `vitest` / 仓库门禁脚本 | `pass` | `@nano/personal-assistant`、`@nano/node`、`@nano/im-server` 构建与类型检查通过；11 个相关测试文件 60/60 通过（拆出 `local-bridge-writer.ts` 后桥接 3 个单测文件 10/10 复验通过）；`python scripts/check_source_size.py --base origin/develop` 阻断 0 份；新增 2 个测试文件分别为 326 行与 300 行，均满足 400 行合约上限；架构依赖边界无违规 |
| 多端一致性与 `Platform-Parity-Exempt` 核查 | 门禁与影响范围核查 | `pass` | 仅涉及 Node 与 `@nano/personal-assistant` 内部存储及本地 IPC 写背压，无共享协议或前端变更；Desktop / Web 既有 `onClose -> fallbackToIm()` 自动无损回退，符合 `Platform-Parity-Exempt` 条件 |
| Canonical spec 一致性校对 | 契约对照核查 | `no spec delta` | 保持 Work journal 连续前缀裁剪语义、单调 `journal_seq`/`journal_floor` 及本地 IPC 线协议完全不变，无产品契约变更 |

## Findings 与关闭

- 本次核查在实现验证过程中发现并即时修正两处边界：
  1. 跨仓定位发现 `apps/im-server/tests/e2e/work-registration-recovery.test.ts:86,133` 存在位置式 `INSERT INTO journal VALUES(...)`，已同步改为显式列名并通过端到端回归；
  2. 核实 `desktop-local-bridge.test.ts` 需在空闲连接上传输 18 MiB 大轨迹分片响应，因此在 `createBridgeFrameWriter` 中采用“有积压时严格执行硬水位、空闲连接允许单个大响应流式写出”策略，兼顾慢消费背压保护与大轨迹零回归。
- **当前存活 Findings**：无。

## 流程收口

- 重要目标和关键修复覆盖：R2-P09（Work journal O(1) 稳态清理 + 迁移 + 局部索引 + 定时批控）与 R2-P11（决策 D4 有界 FIFO 背压 + 原子分片 + 慢消费同步退订销毁）全部落地并获定向与全量相关回归测试覆盖。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`no spec delta`
- 测试资源回收结果：本轮仅使用临时目录与内存/可控 Duplex 单测，测试结束自动清理，无后台服务或残留进程。
- 交付范围与剩余事项：归档至 `docs/changes/archive/perf-1229-work-journal-prune-and-bridge-backpressure/`，推送分支 `unit/perf-1229-work-journal-prune-and-bridge-backpressure` 并创建指向 `develop` 的 PR，保留开发 worktree 等待审阅与合入。
