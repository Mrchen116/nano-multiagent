# 前瞻记忆提醒可靠性审查

## 范围与版本

- 变更单元：`feat-1018-prospective-reminder-problems`（由 PR #771 原 `feat-986-prospective-reminder-problems` 改号以避免与上游已归档 `feat-986-task-notices-inbox` 冲突，保留全部原作者提交与历史）。
- 需求见 [spec.md](spec.md)，设计与边界见 [design.md](design.md)。
- `effective_base`：`27b707d9b6a3700c55cadfc68023d9535db96550`（`origin/develop`）
- `validated_at` / `effective_through`：`89da899b2259f0a7a17774dd79536856d77917fe`
- 整体结论：Approved

## 审查结果

| 问题 | 能力 | 判断 | 证据 |
| --- | --- | --- | --- |
| 原会话投递、拒收/丢回执重试、并发删除、改期复查及新增 4 项加固修复 | change-code-review 独立复核 | pass | 独立代码与集成审查 Approved（0 存活 finding）。覆盖原 4 项修复、维护者追加 3 项场景及 `89da899b2` 修复（CLI 冷重启 ledger 回查、周期未确认跨会话推进、SingleThread `/new`+切引擎重绑、DSH/CLI 运行中提醒保护、同图兄弟节点预期版本追踪）。15 个定向 Vitest 文件 136/136、7 个上游集成 Vitest 文件 103/103、35/35 Python 契约通过。 |
| 契约与规范一致性 | change-code-review (corrected-delta) | no spec delta | 核对 `docs/specs/gateway/heartbeat-cron.md` 与 `docs/specs/gateway/task-graphs.md`，本次全部改动均恢复既有规范承诺，无公开协议或模型契约增量。 |
| 定时触发的真实模型请求上下文与跨聊天隔离 | agent-context-review 独立复核 | pass | 独立审查者亲读隔离栈（`89da899b2`，真实模型 `codexOAuth:gpt-6.2-sol`）解压缩的 DSH `session.v4.jsonl.zstd`（群会话 `70d52652-...` Turn 1–7、DM 会话 `20989587-...`）及 `host-schedules.sqlite3`：Turn 2 定时输入完整保留标题/时间/提示词与群上下文且零 `DM_SECRET_ALPHA` 泄露；Turn 4 静默提醒真实执行并输出 `NO_REPLY`；Turn 5–7 创建/改期/触发工具轨迹清晰、0 错误。 |
| 群聊提醒归属、静默屏蔽及改期后等待状态对照 | product-journey-review 独立复核 | pass | 独立审查者核对活栈 IM API、SQLite、`1280×800` Web 浏览器截图与修前（`27b707d9b`）vs 修后（`89da899b2`）Web `1280×800` 对照录屏与关键帧：DM 零提醒泄露、群聊准确收到提醒、静默提醒零 `NO_REPLY`/空气泡；同 ID 改期后修前 `tg_4325594f` 在原到期点后误关（`closed`），修后 `tg_15491eac` 保持 `waiting`，且 `tg_ebb6f91a` 完整验证了改期触发、Turn 7 运行中保护与窗口结束后自动收口。 |

## Findings 与关闭

### 原 PR #771 阶段关闭项
- **R1–R4**：原四轮独立审查发现的引擎切换跨会话归属、跨周期重启保持发生点、同批检查改期复核与原生 schedule 来源均在原分支 `e2fed44a0` 关闭。
- **PR #771 复审增量（`efd39b784` → `4cafa4b0e`）**：覆盖维护者追加的丢回执跨会话不重复执行、CLI 队列待消费凭据（取消与冷重启清除）、群聊 `NO_REPLY` 静默屏蔽。

### 接手集成审查新增 Findings 与关闭（`89da899b2`）
| 编号 | 触发条件与影响 | 关闭证据 |
| --- | --- | --- |
| F1 | 丢回执后换会话/换引擎且原会话无法证实时，周期安排后续周期永久卡死；且 CLI 冷重启后 `session.lookup` 仅查内存未查磁盘 `cli-ledger.sqlite3` | `packages/cli-runtime/src/runtime/cli-main-runtime.ts`、`packages/cli-runtime/src/scheduler/host-scheduler.ts`、`apps/node/src/schedule-delivery.ts`；红转绿回归 `cli-main-contracts.test.ts` 与 `schedule-delivery.test.ts` 通过 |
| F2 | SingleThread 先执行 `/new` 再切换主引擎时，`rotateAgentSessions` 漏掉 `/new` 保留会话，导致旧日程未重绑至新引擎会话 | `packages/personal-assistant/src/store.ts`、`apps/node/src/main.ts`；红转绿回归 `packages/personal-assistant/tests/task-execution.test.ts` 通过 |
| F3 | 一次性兜底提醒已出队并正在执行轮次期间（未到 `turn/end`），DSH 与 CLI 的 `schedule.wait.inspect` 未报告在途凭据，存在早关窗口 | `packages/dsh-integration/src/index.ts`、`packages/cli-runtime/src/runtime/cli-main-runtime.ts`；红转绿回归 `schedule-delivery-native.test.ts` 与 `cli-main-contracts.test.ts` 通过，并在真实隔离栈 Turn 7 中段实测确认 `wait_health.state = valid` |
| F4 | 同一任务图含两个到期复合 `event_cue` 时，前项延期缓存因后项关闭升版本而失配退回 60s 重扫 | `apps/im-server/src/task-graphs.ts`；红转绿回归 `apps/im-server/tests/prospective-waiting.test.ts` 通过 |

## 流程收口

- 开放问题：无
- 构建与检查：工作区构建、`pnpm run check:client-contracts`、全仓 `pnpm run typecheck`、定向 Vitest 15 文件 136/136、上游集成 Vitest 7 文件 103/103、Python 契约 35/35、五端对齐检查、`./scripts/docs-check` 与归档检查全部通过。
- 关键旅程对照录屏（仅交付本机路径，不提交仓库）：`~/.cache/nano-evidence/journeys/feat-1018-prospective-reminder-problems/01-reschedule-waiting-before.mp4`（`27b707d9b`，4:14）与 `01-reschedule-waiting-after.mp4`（`89da899b2`，4:28），同目录附 `README.md` 与抽检关键帧。
- 已知非阻塞边界：同 ID 改期不改写任务卡片上原先缓存的 `wait.next_check_at` 显示值（仅保证到期复核不早关）；远端检查与 IM 写入之间不构成跨服务原子锁；单次一次性提醒在跨引擎且原接收证据永久不可读时为防重复执行保持保守不重放。
- 资源回收：修前与修后两套隔离 E2E 栈（`/tmp/nano-e2e-prefix-1018.Mt2Bec`、`/tmp/nano-e2e-feat1018.PEvQi8`）及临时修前 worktree 均在全部独立审查收口后按 `e2e-down.sh` 停止并删除，端口与进程核实释放；开发 worktree `.worktrees/feat-1018-prospective-reminder-problems` 保留供 PR 评审与合入后清理。
