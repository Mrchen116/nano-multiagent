# bugfix-1069-node-worksync-model-timeout-and-inspector-recovery 审查与验证记录

## 范围与版本

- **Change Unit**：`bugfix-1069-node-worksync-model-timeout-and-inspector-recovery`（Bugfix lite）
- **基线**：`origin/develop`
- **Reviewed HEAD**：`04eb9da55d7bf22953e825a00a3d4c507f7c3fbc`
- **审查方式**：独立 `research` 子代理按 `change-code-review` 对 `origin/develop...d417936a52ed3a2ac8d3b1a8cfa83d22d2316e09` 执行全量审查，并对收敛 3 项非阻塞改进后的补丁提交 `d417936a52ed3a2ac8d3b1a8cfa83d22d2316e09..04eb9da55d7bf22953e825a00a3d4c507f7c3fbc` 执行复审。

## 独立审查结果

| 检查项 | 判断 | 依据与说明 |
|---|---|---|
| WorkSync 写侧校验与坏行隔离滚动（Intranet #2 / A6） | pass | `InboxStore.append` / `appendAfterWork` 先序列化再 `decodeWorkEvent`；`journal()` 抛出 `WorkJournalCorruptError`；`quarantineCorruptJournal` 原子转存 `work_journal_quarantine` 并滚动 `journal_id`、重播有效会话与未确认事件，对齐 IM `resolveSeqOffset`/`canonical_seq` 契约；`WorkSync.synchronize` 覆盖本地坏行、批量 400 收缩及大事件单传 400 隔离，保留 `409`/`413`/`local_journal_gap`/`invalid_cursor` 暂停契约；`purgeAgent` 同步清理已删 Agent 的隔离记录。 |
| 模型连接有界重试、`model.check` 路由与 RPC/Fallback 超时预算（Intranet #3 / A7） | pass | `attachModelConnectionRetry` 约束最大次数（8）与总时长（5 分钟）并耗尽返回 `undefined` 令 turn 正常报错收口；`apps/node/src/main.ts` 与 `SingleThread.modelCheck` 对 subagent / Global / history 会话直接返回 `{ published: false }`；`RpcPeer.request` 支持 `timeoutMs` 且清理 timer；`ModelFallback.checkPublished`（15s）与 `schedule` 重试循环（5 次 / 120s）均有界收口。 |
| `ConfigurationInspector.recover()` 孤儿目录与 PID 复用识别（Intranet A2） | pass | `activeHomes` 保护活跃目录；缺 `inspection.json`（`ENOENT`）安全回收并记 `orphan.reclaimed`，损坏 `inspection.json` 保持 fail-closed；Windows `processInfo()` 在 `CommandLine` 为 `$null` 时仍返回 `startMs` 供启动时间比对；POSIX `processInfo()` 通过 `LC_ALL=C ps` 下取整启动时间与 `otherGroupMemberAlive` 判定复用。 |
| 架构边界与跨包契约 | aligned | 无新增跨包越界依赖，未引入 DSH private import 或运行时 fork。 |
| 契约规格变更核对 | no spec delta | 均为既有运行稳定性与恢复语义缺陷修复，不改变产品外部协议或电流规格。 |

## 问题与关闭

- 阻塞/确认问题：无。
- 首轮审查（`d417936a52ed3a2ac8d3b1a8cfa83d22d2316e09`）3 项非阻塞改进建议均已在 `04eb9da55d7bf22953e825a00a3d4c507f7c3fbc` 收口并通过复审确认：
  1. `InboxStore.purgeAgent` 同步清理 `work_journal_quarantine` 中属于被删除 Agent 的记录；
  2. `InboxStore.rolloverJournalLocked` 将 `this.journalId = nextJournalId` 移至 SQLite 写入完成后赋值；
  3. `WorkSync.synchronize` 对 `uploadEvent` 路径的 `400 invalid_event` / `invalid_scope` 同样执行单事件隔离恢复。

## 验证证据

- 构建：`pnpm --filter @nano/node... build` — 通过（6/6 workspace projects）。
- 回归与集成测试（全部通过）：
  - `npx vitest run packages/personal-assistant/tests/work-sync.test.ts`（13/13）
  - `npx vitest run packages/personal-assistant/tests/model-fallback.test.ts`（8/8）
  - `npx vitest run packages/personal-assistant/tests/node-work-store.test.ts`（6/6）
  - `npx vitest run packages/dsh-integration/tests/rpc.test.ts`（5/5）
  - `npx vitest run packages/dsh-integration/tests/model-timeout-recovery.test.ts`（2/2）
  - `npx vitest run packages/dsh-integration/tests/configuration-inspector-recovery.test.ts`（4/4）
  - `npx vitest run packages/dsh-integration/tests/configuration-inspector.test.ts`（14/14）
  - `npx vitest run packages/dsh-integration/tests/model-fallback-network.test.ts`（6/6）
  - `npx vitest run packages/dsh-integration/tests/model-connection-retry.test.ts`（9/9）
  - `npx vitest run apps/node/tests/single-thread-recovery-native.test.ts apps/node/tests/single-thread-chat-delivery-native.test.ts`（3/3）
  - `npx vitest run apps/im-server/tests/e2e/work-registration-recovery.test.ts`（1/1）

## 流程收口

- 最终结论：Approved
- 开放问题：无
