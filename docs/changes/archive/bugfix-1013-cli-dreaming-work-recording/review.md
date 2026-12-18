# bugfix-1013-cli-dreaming-work-recording: Review

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- executed_base：`origin/develop`（`a4f71dd23`）
- validated_at：`eb2361b270497815e0d396935a6e88fa09499e9d`（独立代码审查 Round 2 闭环验证基于该提交完成）
- effective_base / effective_through：`origin/develop`（`a4f71dd23`） / `eb2361b270497815e0d396935a6e88fa09499e9d`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码实现正确性、多阶段无状态 ID 作用域隔离、瞬态失败门禁、多分页顺序、脱敏与沙箱/删除不变量 | `change-code-review`（独立只读 subagent `33033653-463a-4e55-811d-1be7d110f96f`，R1 `full` @ `324302aef` → R2 `closure` @ `eb2361b27`） | `pass` | R2 裁决 `Approved — 0 CRITICAL / 0 WARNING`；R1 全部 4 项（跨阶段 ID 碰撞、`session.work.child` 瞬态失败过早封口、多分页 `modelRuns` 提前输出、`catch` 丢弃已提交 `facts`）已核实关闭；独立复跑 4 个核心测试集 17/17 通过、`test_runtime_dependency_contract.py` 16/16 通过、三包 typecheck 与 `git diff --check` 零问题 |
| 归档与非侵入范围（仅 Node / `cli-runtime` / `personal-assistant`，不改客户端源码与共享契约，DSH 路径零回归） | `change-code-review`（独立只读 subagent `33033653-463a-4e55-811d-1be7d110f96f`） | `pass` | 仅修改 `packages/cli-runtime`、`packages/personal-assistant`、`apps/node` 及对应测试；`KnowledgeUpdates` 仅对外部 CLI 主引擎拉取 `session.work.child`，DSH 主路径行为不变；`dreaming-*` 不污染 `sessions`、`dreamingBatch` 与 `session.work.children` |
| Canonical spec 一致性校对 | `change-code-review`（独立只读 subagent `33033653-463a-4e55-811d-1be7d110f96f`） | `no spec delta` | 补齐外部 CLI 主引擎 Dreaming 的工作记录实现缺口，使其与既有普通 CLI 工作记录及 DSH Dreaming 契约一致，无需变更 canonical spec |

## Findings 与关闭

- **R1 CRITICAL（已关闭）**：多阶段无状态 CLI 进程（`extract` / `consolidate` / `repair`）复用原始 `call_id` / `message_id` / `notice.id` 导致工具配对错乱与 `agent_work_items` 覆盖 → `eb2361b27` 在 `runStatelessCliTurn` 按 `t${turn}:${rawId}` 隔离并补齐同 ID 碰撞回归测试，R2 核实关闭。
- **R1 WARNING 1（已关闭）**：`session.work.child` 瞬态失败后仍追加 `host_receipt` / `turn_end` → `eb2361b27` 将 `projectCliDreamingEvents` 改为返回 `Promise<boolean>` 并门控终态写入，补齐瞬态失败+恢复回归测试，R2 核实关闭。
- **R1 WARNING 2（已关闭）**：多分页（>500 事件）在第 1 页即提前输出 `modelRuns` 报错 → `eb2361b27` 收口为仅在 `!more` 末页输出，补齐 2 分页回归测试，R2 核实关闭。
- **R1 nit（已关闭）**：`catch` 分支在部分写回失败时丢弃已提交 `facts` → `eb2361b27` 将 `facts` 提升至外层传入 `finalizeRun`，R2 核实关闭。
- **当前存活 Findings**：无。

## 流程收口

- 重要目标和关键修复覆盖：外置 CLI 主引擎（Codex / Claude Code / Antigravity / Custom ACP）的 Dreaming 执行过程（思考、工具调用与结果、校验反馈、宿主回执与失败详情）现完整脱敏落盘到 `HostEventLedger`，成败均以 `childSessionId` 上报 `knowledge.changed` 并投影至 Work，便于直接回放诊断。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`no spec delta`
- 测试资源回收结果：全部验证在 Vitest 临时目录内执行并自动清理，未启动常驻后台服务或隔离栈。
- 交付范围与剩余事项：分支 `unit/bugfix-1013-cli-dreaming-work-recording` 已按 Bugfix lite 归档至 `docs/changes/archive/bugfix-1013-cli-dreaming-work-recording/`，创建目标为 `develop` 的 PR，保留开发 worktree 交棒审查与合并。
