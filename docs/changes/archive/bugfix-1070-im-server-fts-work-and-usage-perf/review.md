# bugfix-1070-im-server-fts-work-and-usage-perf: Review

## 范围与版本

- 关联修复文档：[fix.md](fix.md)
- Reviewed HEAD：`d2e5ba96dc791e1f47d0f34e81864cefe42b64c4`（基线 `origin/develop`）
- 整体结论：`Approved`

## 审查结果

| 审查项 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| A4：移除 `appendDelta()` 每包全量 FTS 重建并确保全部终态/编辑路径 FTS 一致性 | `change-code-review`（独立 `research` subagent `715d15fa-03d9-4c22-ae79-384fab98cb28` 审阅 `d2e5ba96dc791e1f47d0f34e81864cefe42b64c4`） | `pass` | 逐处核查 `apps/im-server/src/` 全部 `UPDATE messages` 与流式终态转换路径：`appendDelta()` 仅执行 `SELECT`+`UPDATE`（40 delta = 80 SQL，0 次 FTS 重建），`insert()` / `complete()` / `discard()` / watchdog / `AgentLifecycles.interruptMessages()` / `cleanupRevokedConversationsInTx()` / `gateway.ts` 失败提示更新全部同步 FTS；`lexical-message-search.test.ts`、`im-sqlite-fts-and-pa-guard-perf.test.ts` 与 `im-fts-work-and-usage-perf.test.ts` 全部通过。 |
| B2：`Work.append()` 按 root 节流 ring-buffer 裁剪与 `WorkRecords.revision()` 水位 O(1) 读取 | `change-code-review`（独立 `research` subagent `715d15fa-03d9-4c22-ae79-384fab98cb28` 审阅 `d2e5ba96dc791e1f47d0f34e81864cefe42b64c4`） | `pass` | `WorkRecords.append()` 同事务更新 `agent_work_revisions` 并返回 `appliedCountsByRoot`/`terminalRoots`；`Work.shouldPruneRingBuffer()` 按 root 保留 `edgeRingBuffer` 标记并在终态/64 条/30s 时合并裁剪；`revision()` 单次主键查水位并安全回填旧库；`work-ring-buffer.test.ts`（含 4k 容量基准）与 `im-fts-work-and-usage-perf.test.ts` 全部通过。 |
| B3：`workExecutionLinks()`、`WorkRecords.items()`/`enrichNodeItems()` 与 PA `Work.query()` 消除 N+1 SQL 且保持输出等价 | `change-code-review`（独立 `research` subagent `715d15fa-03d9-4c22-ae79-384fab98cb28` 审阅 `d2e5ba96dc791e1f47d0f34e81864cefe42b64c4`） | `pass` | `preloadWorkExecutionLinks()` 整页批查事件、子会话、deferred 证据与 turn（30 个工具项 `<=15` SQL 且与 `work.item()` 逐项等价）；`Work.query()` 使用 `messagesByIds()` + `agentMessageSourcesBatch()` + 批查会话/缓存 `owner_can_read`/`createQuerySourceFactsResolver()` + 批量 `pa_source_reads`（4→24 条消息增量 SQL `<=5`）；`work-sync` / `work-edge-relay` / `work-item-preview` / `work-summaries` / `personal-*` 套件全绿。 |
| B4：`usage.ts` 消除 `../lib/usage-worker.js` 静默回退与 `usage-team.ts` 无文件源状态一致性 | `change-code-review`（独立 `research` subagent `715d15fa-03d9-4c22-ae79-384fab98cb28` 审阅 `d2e5ba96dc791e1f47d0f34e81864cefe42b64c4`） | `pass` | `resolveUsageWorkerSpec()` 在 `lib/` 用 `./usage-worker.js`、在 `src/` 用 `tsx` loader 加载 `./usage-worker.ts`、缺失时 fail-closed 抛出 `usage_worker_not_found`；`TeamUsage` 统一 `hasSource`，`source` 为 `undefined`/`:memory:` 时个人同意仍成功而 `team_enabled=false`、`sample()=undefined`；`usage-http.test.ts`（21/21）、`usage-telemetry.test.ts`（10/10）、`windows-sqlite-and-loopback.test.ts`（3/3）全绿。 |
| 规格与多端契约影响校对 | `change-code-review`（同上） | `no spec delta` | 仅涉及 `apps/im-server/src/` 内部 SQLite 查询、批处理、节流与 Usage worker 加载一致性，无公开 HTTP/WS 契约或客户端行为变更，已在 `fix.md` 声明 `Platform-Parity-Exempt`。 |

### 客户端受影响旅程沿用说明

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| usage/Web | retained | `src/IM/frontend/src/features/usage/usage.test.tsx` | 仅修复 IM Server 侧 Usage worker 路径解析与无文件源时 `TeamUsage` 内部状态一致性，未改变 HTTP 契约、响应字段或 Web 端交互，既有测试保持有效。 |
| usage/iOS | retained | `src/IM/ios/Tests/UsageTelemetryTests.swift` | 仅修复 IM Server 侧 Usage worker 路径解析与无文件源时 `TeamUsage` 内部状态一致性，未改变 HTTP 契约、响应字段或 iOS 端行为，既有测试保持有效。 |

## Findings 与关闭

无 CRITICAL 或 WARNING 级别发现；仅 3 条非阻塞 INFO 记录：

- **INFO-1**（`closed`）：`fix.md` 第 16 行将 `collaboration.ts` 内的函数误写为 `cleanupInFlightAndRelaysInTx()`，已更正为实际函数名 `cleanupRevokedConversationsInTx()`。
- **INFO-2**（非阻塞备注）：`apps/im-server/src/work.ts:997` 在 `if (target)` 时预先写入 `conversationTitleById` 虽会被下两行 `if (target) return target.title` 短路，无功能与性能影响，保留待后续顺带清理。
- **INFO-3**（非阻塞备注）：`im-fts-work-and-usage-perf.test.ts` 已覆盖全部 4 项核心回归与等价校验，64 条/30s 非终态阈值与 `collaboration.ts`/`gateway.ts` 单行 FTS 同步未单独加专项用例，不阻塞交付。

## 流程收口

- 重要目标和关键修复覆盖：完整修复 A4、B2、B3、B4 四项已核实的 IM Server 性能与一致性问题，并补齐回归测试与现有 FTS 测试对齐。
- 开放问题：无
- 构建与测试验证：`pnpm --filter @nano/im-server... build`、`pnpm --filter @nano/im-server typecheck`，以及 18 个 IM Server Vitest 套件与 5 项仓库门禁脚本全部通过。
