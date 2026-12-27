# bugfix-1080-close-orphan-unknown-work-turns: Review

## 范围与版本

- 本次问题与修复记录：[fix.md](fix.md)
- Reviewed HEAD：`4620f06f8e95733e98ac0f3a6b15bb8fccfe8080`
- 基线范围：`origin/develop`（`9088db43e`）.. `4620f06f8e95733e98ac0f3a6b15bb8fccfe8080`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| IM 服务端孤儿 `unknown` 回合基于 `node_epoch` + `current` 同步追平收口与 24h TTL 兜底收口、不误杀 `catching_up`/`main_only`/同代次与缺 `node_epoch` 存量行、`agent_work_active_turns`/`agent_work_sessions`/`agent_work_lifetime_usage`/ring-buffer 一致性、消除 `slimLegacyBatch` 未过滤 `LIMIT` 队头阻塞及无动作写事务锁、内部字段脱敏剥离与回归单测 | `change-code-review`（独立只读 subagent `cd9495e9-4a30-4812-b258-a8558e143754`，第 2 轮复审 Reviewed HEAD `4620f06f8e95733e98ac0f3a6b15bb8fccfe8080`） | `pass` | 第 1 轮（`05d698fb1`）发现 `closeOrphanUnknownTurnsInTx` 对未过滤候选集施加 SQL `LIMIT` 可能造成 `slimLegacyBatch` 队头阻塞；第 2 轮（`4620f06f8`）通过 `selectUnknownTurnCandidates()` + `classifyUnknownTurnCandidate()` 将 `options.limit` 严格作用在已收口计数 `closedTurns` 上并加入只读预筛跳过无动作写锁，同时补充 `view()`/`activity()` 收口通知与 `recordSyncState()` 去重、补齐 60 条未过期行队头阻塞回归测试、`work.activity()` 推送测试与 `'not-a-date'` 锚定测试，复审确认问题已彻底关闭且无新回归。构建与测试全绿：第 1 轮 14 文件 56/56 + 契约测试 16/16；第 2 轮定向单测 5 文件 13/13 + E2E/同步回归 8 文件 41/41。 |
| Current Spec 核对（`docs/specs/im/agent-work.md`） | `change-code-review`（独立只读 subagent `cd9495e9-4a30-4812-b258-a8558e143754`） | `no spec delta` | 仅复用既有 `'interrupted'` 终态与 `node_binding_state.node_epoch` / WorkSync `current` 语义，不新增状态枚举或修改线缆契约，`turnView()` 剥离内部字段 `node_epoch` 与 `last_progress_at`，`docs/specs/im/agent-work.md` 无需修改；`Platform-Parity-Exempt` 理由核实一致。 |

## Findings 与关闭

- **第 1 轮 Finding #1（阻塞）**：`closeOrphanUnknownTurnsInTx` 在 SQL 层对未过滤 `status='unknown'` 行施加 `LIMIT ?`，若前 50 行为未过期回合会导致 `slimLegacyBatch(10)` 无法触及第 51+ 行的超时孤儿。**已于 `4620f06f8` 关闭**并由第 2 轮独立复审确认，且已补充 60 条未过期行后跟随 1 条超时孤儿的回归测试。
- **第 2 轮剩余阻塞 findings**：0 项。
- **非阻塞说明**：直接读取 `/sessions/:id/turns` 不触发收口（符合 `fix.md` 范围）；被 TTL 收口并经 ring-buffer 淘汰后才迟到的真实 `turn_end` 沿用既有 `prior = undefined` 投影语义；`slimLegacyBatch` 作为启动后存量清理入口，持续的 24h TTL 兜底由 `reportProgress()` / `activity()` / `view()` / `pruneAgentRingBuffer()` 承担。

## 流程收口

- 重要目标和关键修复覆盖：主回合与一次性子 Agent 的孤儿 `'unknown'` 回合均可在新 `node_epoch` 追平至 `'current'` 或超过 24h 无进展后自动收口为 `'interrupted'`，`/activity` 的 `running_count` 恢复数值且不再永久阻塞 ring-buffer 淘汰。
- 开放问题：无
- 临时测试资源回收：未起长期后台服务或 `.dsh-runtime`，仅使用临时目录 SQLite 测试库并在 `afterEach` 自动删除。
- 交付范围与剩余事项：归档至 `docs/changes/archive/bugfix-1080-close-orphan-unknown-work-turns/`，提交并推送分支 `unit/bugfix-1080-close-orphan-unknown-work-turns`，创建目标为 `develop` 的 PR；worktree 按合入后清理规则保留至 PR 合入。
