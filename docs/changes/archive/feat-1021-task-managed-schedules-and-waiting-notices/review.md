# feat-1021-task-managed-schedules-and-waiting-notices: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)（Gate 2 Round 3 `Approved`）
- 实际 `executed_base` / `validated_at`：`e1eeb4ff8a493b25daa81c84a77f1b594d0c02be` / `005df7b4021ce1fdb91a544641c4741484bd05b1`（Group 2 实测基准提交 `f998f821b59bc8557f138b9af35c73ee714e544e`）
- 最终 `effective_base` / `effective_through` 与保留依据：`e1eeb4ff8a493b25daa81c84a77f1b594d0c02be` / `005df7b4021ce1fdb91a544641c4741484bd05b1`；`origin/develop` 无上游前进；`f998f821b..005df7b40` 仅修复后端 PA 回滚/重放幂等、热切换 session 对齐、`executeTransaction` 强制等待校验、删除子树同步清理与 delta-spec 相对链接，零 Context/Prompt/Skill/工具 Schema/UI 改动，Group 2 结论有效保留
- 整体结论：Approved

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码实现、PA 审核顺序、DSH/CLI 双运行时守卫、回滚/幂等与 3 份 delta-spec 校对 | `change-code-review` · 独立子代理 (`7a0b41ce`) · Round 1 `full` → Round 2 `closure` + `patch` (`005df7b40`) | pass | Round 2 关闭全部 6 项发现（`CR-C1`、`CR-C2`、`CR-W1`、`CR-W2`、`CR-W3`、`CR-I1`）；3 份 delta-spec 均为 `aligned`；独立执行 targeted Vitest (5 files / 13 tests)、`./scripts/docs-check`、`check_platform_parity.py`、`pnpm run typecheck`、`check:client-contracts`、33 项 Python 架构/契约测试全部通过 |
| 模型可见工具契约、Skill/Prompt 对齐与真实模型单入口创建/改期/取消/守卫轨迹 | `agent-context-review` · 独立子代理 (`e9db4f0b`) · 独立活栈实测 (`f998f821b`，沿用至 `005df7b40`) | retained | 独立解压核验 PA 原始 `.zstd` 会话轨迹（Turns 1–5 + 独立实时探针 Turns 6–10，真实模型 `codexOAuth:gpt-6.2-sol`）：证实一步 `task_graph(create, wait.schedule)` 零前置 `schedule_create`、原地改期、纯文本更新保留定时、`wait.schedule: null` 取消定时、独立 `schedule_*` 不受守卫影响及人工编辑/关闭静默响应；`f998f821b..005df7b40` 无任何 Context/Prompt/Skill/Schema 变化，有效沿用 |
| 真实 Web `1280×800` 端到端旅程、等待实质编辑 @ 通知与关闭自动清理 | `product-journey-review` · 独立子代理 (`e9db4f0b`) · 独立活栈与 Playwright 实测 (`f998f821b`，沿用至 `005df7b40`) | retained | 在同一隔离 `--profile daily` 活栈 (`http://127.0.0.1:64063`) 独立核查 SQLite (`im_service.sqlite3`、`node.sqlite3`、`host-schedules.sqlite3`) 并亲跑 Playwright `1280×800`：确认卡片与抽屉 `Next check` 实时一致、编辑弹窗无底层定时控件、仅改标题不 `@Personal Agent`、改 `wait.reason` 附 `@Personal Agent` 并唤醒 PA、关闭任务自动清理托管提醒（0 残留）；Native iOS / Desktop 未录屏（无 UI 组件变更，`NativeHTTPValidation.js` 经 `check:client-contracts` 校验） |

## Findings 与关闭

### 已关闭项（Round 1 → Round 2 独立复验关闭）

- **`CR-C1` (`CRITICAL`, `confirmed`, `closed` at `005df7b40`)**：`apps/im-server/src/personal-actions.ts` `commitChecked` 未捕获 `TaskGraphError` 导致返回 `personal_operation_failed` 且 `PersonalAssistant.commitAllowedProposal` 误走 `unknown()` 而未回滚本地托管定时。已在 `personal-actions.ts` 显式转换 `TaskGraphError` 为 `{ state: 'not_sent', changed_reason: error.code, ... }` 并在 `personal-assistant.ts` 对带 `.detail` 的明确拒收调用 `rollback()`，补齐 IM 与 PA 回归测试；独立审查者 `7a0b41ce` Round 2 核验关闭。
- **`CR-C2` (`CRITICAL`, `confirmed`, `closed` at `005df7b40`)**：PA `proposal.state === 'confirmed'` 重放与已提交 `request_key` 重试会误新建重复定时并覆盖归属。已在 `task-managed-schedules.ts` 让 `materialize()` 复用 `'prepared' | 'committed'` 台账并设 `reusedCommittedOp` 保护已提交定时不被误回滚，新增只读 `materializeForConfirmedReplay()` 供 `global-agent.ts` 确认重放调用，补齐回归测试；独立审查者 `7a0b41ce` Round 2 核验关闭。
- **`CR-W1` (`WARNING`, `confirmed`, `closed` at `005df7b40`)**：`apps/node/src/main.ts` 主引擎热切换时调用 `hostScheduler.rebindAgentSessions` 但未同步更新 `task_managed_schedules.session_id`。已在 `store.ts` 新增 `rebindAgentManagedSchedules(agentId, toSessionId)` 并在 `main.ts` 两处热切换/崩溃恢复路径紧邻调用，补齐多会话与 `history:*` 回归测试；独立审查者 `7a0b41ce` Round 2 核验关闭。
- **`CR-W2` (`WARNING`, `confirmed`, `closed` at `005df7b40`)**：`apps/im-server/src/task-graphs.ts` `executeTransaction` 在 `sortedJsonUtf8(old.wait) === sortedJsonUtf8(n.wait)` 时可能跳过强制刷新的 `CheckedWait`。已增加 `!hasForcedCheck` 守卫并在 `applyToDirectArgs` 与 `applyResolvedManagedSchedules` 剥离服务端字段，补齐回归断言；独立审查者 `7a0b41ce` Round 2 核验关闭。
- **`CR-W3` (`WARNING`, `confirmed`, `closed` at `005df7b40`)**：两份 active delta-spec 相对链接未指向 `docs/specs/gateway/routing-delivery.md` 导致 `./scripts/docs-check` 失败。已修正相对链接并在归档时同步规范化，`./scripts/docs-check` 通过；独立审查者 `7a0b41ce` Round 2 核验关闭。
- **`CR-I1` (`INFO`, `confirmed`, `closed` at `005df7b40`)**：按父节点删除子树时同步清理 `imResult.deleted_ids` 覆盖的后代托管定时并反映于 `managed_schedules`。已在 `task-managed-schedules.ts` 补齐并加单测；独立审查者 `7a0b41ce` Round 2 核验关闭。

### 非阻塞润色记录（未阻断交付）

- **`CTX-1` (`INFO`, `confirmed`, non-blocking)**：`packages/personal-assistant/assets/skills/nano-ongoing-work/SKILL.md` 末尾保留一句泛化清理措辞（同文件上方已写明托管提醒自动清理，真实模型未出现误解）；为保持已独立审过的 Context 面零漂移，本轮保持不改。
- **`CTX-2` (`INFO`, `confirmed`, non-blocking)**：`packages/dsh-integration/src/features/cron.ts` `schedule_create` 描述未再次重复限定"仅独立提醒"（`schedule_edit`/`task_graph`/Skill 已明确且实测未误调）。

当前无存活阻塞 findings（0 CRITICAL / 0 WARNING）。

## 流程收口

- 重要目标和关键设计覆盖：单入口 `task_graph(wait.schedule)` 创建/原地改期/显式取消与 `managed_schedules` 回执、DSH/CLI 双运行时 `schedule_edit` 强单入口守卫、PA 多人共享群先审后建与非自聊纯私密直通提交、全路径（含真人 Web/iOS 及 `single_thread`）自动清理托管提醒、详情实时 `next_check_at` 投影及真人 `waiting` 实质编辑 `@Agent` 通知已全部落地并通过单测、集成测试、契约测试与真实模型活栈实测。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：3 份 delta-spec（`specs/gateway/task-graphs.md`、`specs/gateway/heartbeat-cron.md`、`specs/im/task-graphs.md`）均经独立代码审查者 Round 2 核验为 `aligned`，已合入 `docs/specs/` 对应正式规范并更新 `> 对齐: feat-1021`。
- 版本变化后保留 / 补验的判断与依据：`f998f821b..005df7b40` 无 Context/Prompt/Skill/Schema/UI 变动，Group 2 (`agent-context-review` + `product-journey-review`) 结论有效沿用；Group 1 (`change-code-review`) 已在 `005df7b40` 完成 Round 2 独立闭环复验；归档提交仅含规范合入、review.md 与目录归档，不改变代码行为。
- 关键旅程录屏（适用时）：已于 `f998f821b` 隔离 `--profile daily` 活栈 + 真实模型 `codexOAuth:gpt-6.2-sol` + Web `1280×800` 录制并转码交付至本机 `/Users/czj/.cache/nano-evidence/journeys/feat-1021-task-managed-schedules-and-waiting-notices/`（`01-create-reschedule-guard.mp4` 01:33，`02-human-waiting-edit-and-close-cleanup.mp4` 00:43，附 `README.md` 与关键帧拼图）。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：已于全部独立审查收口后执行 `./scripts/e2e-down.sh --wt /tmp/nano-e2e-feat1021-live && rm -rf /tmp/nano-e2e-feat1021-live`，核实端口 `64063` 及相关进程已彻底退出；开发 worktree `.worktrees/feat-1021-task-managed-schedules-and-waiting-notices` 按规范保留至 PR 合入后清理。
- 交付范围与剩余事项：推送 `unit/feat-1021-task-managed-schedules-and-waiting-notices` 并向 `develop` 发起 PR，等待用户审阅与合入（不自动合入）。
