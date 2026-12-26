# bugfix-1172 本机工作记录清理被僵尸 Dreaming 轮次挤空修复

## Relations

- Related: refactor-1025-edge-first-work-storage-and-relay
- Related: bugfix-1132-dream-history

## 原始报告

- 用户原话（2026-12-25，附 Crewden Desktop 右侧栏截图，显示 `禅` / `DSH` / `本机直连` 下「暂时还没有工作记录」）：「为什么看不到工作记录？难道是因为当前空闲就看不到了吗？」
- 用户追问（2026-12-25）：「是昨天的吗，意思是dreaming也有问题吗？」「说人话，要修什么」
- 用户确认体验、清理规则与数据边界后拍板开工（2026-12-26）：
  - 「在用户体验侧，改后是什么体验」
  - 「新的清理逻辑变成咋样」
  - 「我理解下，这个删除是删除哪里的数据」
  - 「现在我在其他机器的desktop看本机的agent的work，数据是从哪里读的」
  - 「好的，开始做吧」
- **Agent 解读**：目标是在不触碰聊天记录、长期记忆、会话上下文与 DSH 原生轨迹的前提下，根治本机工作记录明细表（`NodeWorkStore`）被升级回填产生的孤儿 `unknown` Dreaming 轮次撑爆 25 MiB 配额、每 10 分钟清空全部已完成主工作记录的问题，并在老节点升级后自动自愈。

## 现象 / 复现

2026-12-25 16:57+09:00 在 `macbook-air` 节点的 Crewden Desktop 右侧栏打开 `禅`（`nano-manager`，`DSH`、`本机直连`）工作记录，尽管 `禅` 刚刚结束第 932 轮对话且正在运行 1 个子 Agent，右侧栏仍显示「暂时还没有工作记录」。

现场只读核查 `macbook-air` 本机 `global.sqlite3`（1.49 GB）证实：

1. `node_work_turns` 中 `nano-manager` 滞留了 **220 条** `dreaming-*` 轮次，全部无 `node_work_sessions` 对应行、`status = 'unknown'`、`started_at = NULL`、`finished_at = NULL`，合计占用 **141,374,849 bytes（~135 MiB）**，约为单 Agent 本地配额（`nodeMaxBytesPerAgent = 25 MiB`）的 **5.4 倍**。
2. 这 220 条记录对应 `2026-11-04` ~ `2026-12-23` 期间早已结束并被正常淘汰的历史 Dreaming 轮次，在 `2026-12-24 06:25+09:00`（`seq 273989..286744`）升级至带 `KnowledgeUpdates.projectDreamingEvents()` 的版本后，一次性灌入 12,745 条 `dreaming:<id>:runtime:<seq>` 工具与消息事件。
3. 每 10 分钟执行一次的 `inbox.pruneWorkStorage()` 运行后，`nano-manager` 所有已完成的 `global_main` 轮次（如 16:51 刚结束的第 932 轮）被 100% 删空，只剩运行中的 `running` 轮次幸免；因在线时跨机 Desktop / Web / iOS 经 IM 中心代理 `node.work.query` 同样读取该本机库，所有端在线查看均变空。

## 根因

1. **升级回填复活已淘汰历史 Dreaming 轮次（`packages/personal-assistant/src/knowledge.ts`）**：
   - `b08239fe3` 引入 `KnowledgeUpdates.projectDreamingEvents()` 为 DSH Dreaming 补充运行时工具/消息明细（`dreaming:<id>:runtime:<seq>`）。
   - 老节点升级后，`KnowledgeUpdates.reconcile()` 遍历所有历史已结束 `dreaming` review：原本记录过的 `dreaming:<id>:start` 与 `dreaming:<id>:<endedAt>:end` 命中永久去重（`node_work_event_dedup`）被跳过，但新格式的 `:runtime:<seq>` 未命中去重，被全量写入 `journal` 并投影进 `NodeWorkStore`。
   - 由于这些旧 Dreaming 轮次早已被 `prune()` 淘汰，`NodeWorkStore.project()` 在找不到已有轮次行时以默认 `status = 'unknown'` 重新建行，且再也不会收到 `turn_end`，形成永久残缺的孤儿 `unknown` 轮次。
2. **本机清理把 `unknown` 当活跃免删且无主执行保底（`packages/personal-assistant/src/node-work-store.ts`）**：
   - `ACTIVE_TURN_STATUSES` 包含了 `'unknown'`，导致 220 条孤儿 `unknown` 轮次在 `prune()` 中被当作永不淘汰的活跃轮次，且其 ~135 MiB 体积先从 `maxBytes = 25 MiB` 预算中扣除。
   - 后续循环为已完成轮次分配空间时 `keptBytes + row.total_bytes <= maxBytes` 恒为 `false`，且未对 `global_main` 设置保底配额，导致全部已完成 `global_main` 轮次被清空。
3. **IM 侧离线骨架清理同类保底缺口（`apps/im-server/src/work-records.ts`）**：
   - IM 服务端已具备按 `node_epoch` 与 24h TTL 关闭孤儿 `unknown` 轮次的 `closeOrphanUnknownTurnsInTx()`，因此 `activeTurnStatuses` 仍需保留 `'unknown'` 以兼容 IM 重启恢复契约；但 `pruneAgentRingBuffer()` 中 `remainingBudget = Math.max(0, maxTurnsCap - keepKeys.size)` 会在非主会话活跃/待恢复轮次数量达到 `maxTurnsCap`（30）时把 `global_main` 已完成轮次的 `mainTurnsCap`（20）保底预算压缩到 0。

## 多端说明

Platform-Parity-Exempt: 本次修复仅涉及 Node 本地工作记录存储与 Dreaming 投影（`packages/personal-assistant`）及 IM 服务端离线骨架环形缓存主执行保底逻辑（`apps/im-server/src/work-records.ts`），不变更任何 HTTP/WS/RPC 协议契约、前端共享代码或桌面/iOS 原生客户端行为；Web、Desktop（macOS / Windows）与 iOS 自动通过既有本机直连与在线代理通路受益，无需多端同步代码改动。

## 本次审查安排

- 独立 `change-code-review`（只读独立 subagent）：审查完整 diff、状态边界（运行中 / 等审批 / `unknown` / 孤儿轮次 / `maintenance_kind='dreaming'` 已关联会话僵尸轮次 / `global_main` 20 轮保底 / 大体积活跃子任务 / 已淘汰历史 Dreaming 升级回填 / 多页重试与在途 Dreaming 兼容 / IM 服务端 `work-orphan-unknown-turns` 兼容）、回归单测与 `Platform-Parity-Exempt` 边界。

## 修复

1. **收窄本机活跃免删集合、建立主执行保底并自愈存量僵尸轮次（`packages/personal-assistant/src/node-work-store.ts`）**：
   - 将 `ACTIVE_TURN_STATUSES` 收窄为 `new Set(['running', 'waiting_permission'])`，移除 `'unknown'`，防止无 `turn_started` 的残缺轮次永久免删。
   - 重写 `NodeWorkStore.prune()` 为四段分层保留：
     1. 始终保留真正活跃的 `running` / `waiting_permission` 轮次；
     2. 优先保底保留 `global_main` 最新有效已完成轮次（默认 `minMainTurnsPerAgent = Math.min(20, maxTurns)`，至少保留最新 1 轮主执行），即使活跃子任务体积超过 25 MiB 也不会把主执行历史挤空；
     3. 剩余 500 轮 / 25 MiB 预算按 `seq DESC` 优先保留合法已完成轮次（主执行、子助手、Dreaming）；
     4. 仅在剩余预算充足时才保留仍有合法会话归属且非 Dreaming 残片的普通 `unknown` 轮次；无会话归属的孤儿 `unknown` 轮次及已关联 `maintenance_kind='dreaming'` 会话但 `origin/started_at/finished_at` 全空的复活残片一律直接淘汰。
   - 新增 `NodeWorkStore.hasTurn(sessionId, turnId)` 与构造期 `purgeOrphanUnknownTurns()`：老节点升级重开数据库时自动在事务内回收所有无会话归属或 `maintenance_kind='dreaming' AND origin IS NULL` 的无时间戳 `unknown` 僵尸轮次、对应条目与单趟孤儿回复锚点，无需手工清理即可立即自愈。
2. **源头拦截已淘汰历史 Dreaming 的升级回填（`packages/personal-assistant/src/inbox.ts`、`packages/personal-assistant/src/knowledge.ts`）**：
   - 在 `InboxStore` 提取公共只读查询 `hasWorkEvent(eventId)`（同时检查 `journal` 与永久去重表 `node_work_event_dedup`）。
   - 在 `KnowledgeUpdates.reconcile()` 处理 `review.kind === 'dreaming'` 时，若 `review.endedAt` 已存在、`dreaming:${review.id}:start` 已命中去重且 `workStore.hasTurn(review.childSessionId, review.id)` 为 `false`（说明该历史 Dreaming 轮次早前已落盘并被正常淘汰），直接跳过，不再重复发 `session_linked` 或调用 `session.work.child` 回灌 `:runtime:<seq>` 复活为 `unknown`。
3. **IM 服务端离线骨架主执行保底防饿死（`apps/im-server/src/work-records.ts`）**：
   - 保持 IM 服务端既有的 `closeOrphanUnknownTurnsInTx()` 与重启恢复语义不变，将 `mainTurnsCap` 钳位至 `[0, maxTurnsCap]`，并在 `pruneAgentRingBuffer()` 分配 `global_main` 预算时确保最新 `mainTurnsCap`（默认 20 轮）不受非主会话活跃/待恢复 `unknown` 轮次数量达到 `maxTurnsCap`（30）时的 `remainingBudget = 0` 饿死。

## 验证

在独立 worktree（`unit/bugfix-1172-work-store-prune-and-dreaming-backfill`，基于最新 `origin/develop` `363c904e1`，代码提交 `17556ea94`）完成以下验证：

- **构建与类型检查**：`tsc -b`（`product-contracts` / `channels` / `personal-assistant` / `cli-runtime` / `dsh-integration` / `im-server` / `node`）及 `tsc --noEmit`（`personal-assistant` / `im-server` / `node`）全部 0 错误。
- **核心单元与回归测试（5 文件 61/61 通过）**：
  - `packages/personal-assistant/tests/node-work-store.test.ts`（7/7）：覆盖 10 条 >200 KiB 孤儿 `unknown` Dreaming 轮次淘汰、大体积运行中 worker 下 `global_main` 20 轮保底、`maintenance_kind='dreaming'` 已关联会话僵尸轮次无条件淘汰、升级重开立即自愈（含条目与回复锚点清理）、`minMainTurnsPerAgent: 0`、单条超大 `global_main` 轮次至少保底 1 轮，以及非孤儿 `unknown` 在宽裕配额下保留。
  - `packages/personal-assistant/tests/knowledge.test.ts`（9/9）：覆盖已淘汰历史 Dreaming（含 4 天 journal 清理后仅剩 `node_work_event_dedup` 以及重开前存在已关联僵尸行且带新 `workMetrics`）升级重放不调用 `session.work.child`、不复活为 `unknown`，同时全新 Dreaming 与多页重试仍正常投影。
  - `packages/personal-assistant/tests/inbox.test.ts`（34/34）。
  - `apps/im-server/tests/work-ring-buffer.test.ts`（5/5）：覆盖 35 条未过期非主 `unknown` 轮次下 IM 服务端仍保底保留最新 20 轮 `global_main`，且 4,000-agent 容量基准与 7 项跨特性不变量全绿。
  - `apps/im-server/tests/work-orphan-unknown-turns.test.ts`（6/6）：确认 IM 重启降级与 `node_epoch` / 24h TTL 收口语义零回归。
- **本机直连 IPC 与在线代理集成测试（3 文件 20/20 通过）**：
  - `apps/node/tests/local-work-direct.test.ts`（5/5）、`apps/node/tests/local-node-service.test.ts`（9/9）、`apps/im-server/tests/work-edge-relay.test.ts`（6/6）。
- **架构与静态契约门禁**：`test_runtime_dependency_contract.py`、`test_source_file_size_contract.py`、`test_test_naming_and_size_contract.py`（`NANO_TEST_BASE_REF=origin/develop`）、`check_source_size.py`、`check_platform_parity.py`、`check_change_unit_archived.py` 与 `./scripts/docs-check` 均通过。
- **独立代码审查**：只读独立审查 subagent（`8b61357c-e926-4f7e-8390-dd0d12ebe96d`）经 R1（检出 1 项 `WARNING` 与 3 项 `SUGGESTION`）→ 修复补测 → R2 复审全部关闭，最终裁决 `Approved`。
