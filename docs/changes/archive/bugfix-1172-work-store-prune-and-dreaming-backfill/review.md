# Review Record: bugfix-1172-work-store-prune-and-dreaming-backfill

## 范围与版本

- Change Unit：`bugfix-1172-work-store-prune-and-dreaming-backfill`（Bugfix lite）
- 目标分支：`develop`（基线 `origin/develop` @ `363c904e1`）
- 受审版本：`17556ea94`
- 独立审查者：只读 `research` subagent（`8b61357c-e926-4f7e-8390-dd0d12ebe96d`）
- 整体结论：`Approved`（R2 独立复审通过，`0 CRITICAL / 0 WARNING`）

## 审查结果

| 审查项 | 执行方式 | 判断 | 依据 |
|---|---|---|---|
| 代码正确性、状态机与边界回归测试 | 独立 `change-code-review`（`8b61357c-e926-4f7e-8390-dd0d12ebe96d`，R1 → R2 @ `17556ea94`） | `pass` | R1 检出 `WARNING #1`（已关联 `maintenance_kind='dreaming'` 会话的复活僵尸 `unknown` 轮次绕过 `purgeOrphanUnknownTurns()`、`prune()` Pass 4 与 `reconcile()` 守卫）及 3 项 `SUGGESTION`（单趟孤儿锚点清理、`mainTurnsCap` 钳位、docstring 与边界单测）；全部在 `17556ea94` 修复并经 R2 独立复审关闭；`tsc -b`、`tsc --noEmit` 与 8 个测试文件 81/81 全绿 |
| 本机直连与跨机在线代理一致性 | `local-work-direct.test.ts`、`local-node-service.test.ts`、`work-edge-relay.test.ts`（20/20） | `pass` | `NodeWorkStore` 权威查询、本机直连 IPC 通道与 IM Gateway `node.work.query` 代理均无回归，保持统一序列坐标与离线骨架回退语义 |
| IM 服务端重启降级与离线骨架环形缓存 | `work-ring-buffer.test.ts`、`work-orphan-unknown-turns.test.ts`（11/11） | `pass` | 保留 `closeOrphanUnknownTurnsInTx()` 的 `node_epoch` / 24h TTL 契约，并新增 35 条非主 `unknown` 突发下 20 轮 `global_main` 保底回归验证；4,000-agent 容量基准保持绿灯 |
| 多端一致性与 `Platform-Parity-Exempt` 边界 | 独立 `change-code-review` + `check_platform_parity.py` | `pass` | 改动严格限定在 `packages/personal-assistant` 与 `apps/im-server/src/work-records.ts`，未修改任何 HTTP/WS/RPC 契约、前端共享代码、Desktop 原生宿主或 iOS Swift 代码，`Platform-Parity-Exempt` 边界成立 |
| Canonical spec 一致性校对（`docs/specs/im/agent-work.md`） | 独立 `change-code-review`（`8b61357c-e926-4f7e-8390-dd0d12ebe96d`） | `no spec delta` | `docs/specs/im/agent-work.md:255` 已明确声明节点 `500 轮 / 25 MiB` 有界保留（绝不淘汰活跃轮次）与 IM 离线骨架约 20 轮主执行窗口；本次修复恢复既有契约保证，不改变外部语义，无需修改 canonical spec |

## Findings 与关闭

- **`WARNING #1`**（`packages/personal-assistant/src/node-work-store.ts:182-188, 684-695`、`packages/personal-assistant/src/knowledge.ts:50-57`，R1 检出，已关闭）：若历史 Dreaming 轮次曾在 `node_work_sessions` 留有 `maintenance_kind='dreaming'` 永久记录，被 `b08239fe3` 复活成的 `status='unknown', origin=NULL, started_at=NULL, finished_at=NULL` 僵尸行会绕过仅查 `s.session_id IS NULL` 的 `purgeOrphanUnknownTurns()` 与 `prune()` Pass 4，进而使 `KnowledgeUpdates.reconcile()` 误判 `hasTurn() === true`。
  - **Resolution**：在 `17556ea94` 扩展 `purgeOrphanUnknownTurns()` 与 `prune()` 的 `isOrphanUnknown` 判定，将 `maintenance_kind='dreaming' AND origin IS NULL AND started_at IS NULL AND finished_at IS NULL` 的 `unknown` 残片一并纳入启动自愈与无条件淘汰；在 `node-work-store.test.ts` 与 `knowledge.test.ts` 补充对应回归用例，经独立审查者 R2 复验确认 `Closed`。
- **`SUGGESTION #2`**（`packages/personal-assistant/src/node-work-store.ts:193-198`，R1 检出，已关闭）：`purgeOrphanUnknownTurns()` 在循环内逐条删除 `node_work_reply_anchors` 会触发 `O(orphans * anchors)` 扫描。
  - **Resolution**：改为循环后单条 `DELETE FROM node_work_reply_anchors WHERE NOT EXISTS (...)`（与 `prune()` 一致）并补充孤儿锚点自愈断言，R2 确认 `Closed`。
- **`SUGGESTION #3`**（`apps/im-server/src/work-records.ts:1471-1473, 1555`，R1 检出，已关闭）：`mainTurnsCap` 未相对 `maxTurnsCap` 钳位。
  - **Resolution**：钳位为 `Math.max(0, Math.min(options?.mainTurns ?? WORK_STORAGE_BOUNDS.imSkeletonMainTurns, maxTurnsCap))`，R2 确认 `Closed`。
- **`SUGGESTION #4`**（`node-work-store.ts` docstring 与边界测试，R1 检出，已关闭）：补充 `prune()` Google 风格 `Args:`/`Returns:` 文档，以及 `minMainTurnsPerAgent: 0`、单条超大 `global_main` 轮次保底、宽裕预算下非孤儿 `unknown` 保留与孤儿回复锚点清理测试，R2 确认 `Closed`。
- **当前存活 Findings**：无。

## 流程收口

- 重要目标和关键修复覆盖：本机工作记录清理不再把 `unknown` 残缺轮次视作活跃免删，启动与定时清理均自动回收无会话孤儿与复活 Dreaming 僵尸残片，主执行保底最新 20 轮（本机与 IM 侧均防饿死），且 `KnowledgeUpdates.reconcile()` 从源头拦截已淘汰历史 Dreaming 的重复细节回填。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`no spec delta`
- 测试资源回收结果：所有测试均使用内存或 `mkdtemp` 临时目录并在 `finally` / `afterEach` 中自动关闭与删除，未启动长驻隔离服务或修改生产数据目录，无残留进程或端口。
- 交付范围与剩余事项：分支 `unit/bugfix-1172-work-store-prune-and-dreaming-backfill` 已归档至 `docs/changes/archive/bugfix-1172-work-store-prune-and-dreaming-backfill/`，保留开发 worktree 待 PR 审查合入后再按规则清理；生产节点 `macbook-air` 未直接改动，待 PR 合入并按授权发版/部署后自动自愈。
