# feat-1169: Review

## 范围与版本

- **本次问题与需求/设计位置**：`spec.md`、`design.md`、`design-review.md`（Round 2 Approved）、`specs/gateway/event-sources.md`、`specs/im/agents-nodes.md`
- **实际 `executed_base` / `validated_at`**：`f8b010ddc` (`origin/develop`) / `d0e16b8e3`
- **最终 `effective_base` / `effective_through` 与保留依据**：`d09e4bf7b` (`origin/develop`) / `f8eb5dbfe`（`f8b010ddc..d09e4bf7b` 仅含 `bugfix-1167` 的桌面/网页登录刷新修复，与本单触及的 21 个文件及外部事件源链路零交集、零冲突；无代码语义变化，保留 G1 与 G2 全部审查结论并复跑全量构建、测试与 CI 门禁）
- **整体结论**：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| IM 不再直插聊天原始系统报错、保留设置页实时状态与历史兼容（M1-R1 / M1-R2 / `im/agents-nodes`） | `change-code-review`（独立 subagent `372fc755-d801-4342-8c78-feeb503b0f32`，full） | `pass` | `apps/im-server/src/event-sources.ts` 移除 `notifyOwnerFailure`，保留 `agent_event_source_status` 落库与 `broadcastStatusChanged`；`apps/im-server/tests/event-sources.test.ts` (3/3) 与 `messaging-pipeline-unification.test.ts` (7/7) 通过；真栈 `im_service.sqlite3` `messages` 0 条 `event_source_alert`。 |
| 节点 `alert_state` 持久化去重、恢复重置、停用清空与冷启动 `restoreRoot` 排空（M1-R1 / M1-R3 / M1-W1） | `change-code-review`（独立 subagent `372fc755-d801-4342-8c78-feeb503b0f32`，full） | `pass` | `packages/personal-assistant/src/event-sources.ts`、`global-agent.ts` 与 `apps/node/src/channel-host.ts` 实现持久化 `alert_state`、`restoreRoot` `obligations`、`GlobalAgent.busy`、`submitted.accepted && submitted.durable` 确认与 `scheduleAgentRecovery` 兜底；`packages/personal-assistant/tests/event-sources.test.ts` (11/11) 与 `apps/node/tests/event-plugin-host.test.ts` (3/3) 通过。 |
| Gmail 后台瞬时错误阈值消化、手动 `retry()` 即时上报与 `auth_expired` 立即通知（M1-R3 / M1-W1） | `change-code-review`（独立 subagent `372fc755-d801-4342-8c78-feeb503b0f32`，full） | `pass` | `packages/personal-assistant/src/gmail-event-source.ts` 默认 `transientErrorThreshold=3`、`retry()` 置一次性 `immediateErrorReport=true`、`handleAuthExpired` 立即停轮询并上报；隔离 mock HTTP 单测验证全部 4 条分支通过。 |
| DSH（主会话/派生 Worker/Computer/PA 披露）与外部 CLI 全防线 fail-closed 安全边界（M1-R4 / M1-W2） | `change-code-review`（独立 subagent `372fc755-d801-4342-8c78-feeb503b0f32`，full） | `pass` | 逐处核验 `approval.ts`（含 `classifyDispatchTurn`）、`global-mode.ts:335`、`computer/host.ts`、`sources.ts`（含 `disclosure: true`）、`task-execution.ts` 及外部 CLI `cli-main-runtime.ts`/`HostToolSecurityGate`/`dreaming-sources.ts`；`external-event-security.test.ts` (3/3)、`dsh-worker-computer-use-and-isolation.test.ts` (1/1)、`codex-approval-context-hardening.test.ts` (9/9)、`disclosure-dirty-context.test.ts` (4/4)、`security-gate-and-runtime.test.ts` (6/6)、`pa-representation-gate.test.ts` (3/3) 全绿。 |
| 模型可见上下文（常驻提示、双引擎工具描述、诊断唤醒载荷、Skill、审批投影与缓存前缀）及真实模型决策质量（M1-R4 / M1-W2） | `agent-context-review`（独立 subagent `372fc755-d801-4342-8c78-feeb503b0f32`，full，亲读真实 `.dsh-runtime` 轨迹与受控测试） | `pass` | 亲读 `--profile daily` 隔离真栈 `.dsh-runtime` 中 `daily-zen`、`pa_b71484a862ea` 与 `nano-codex-reviewer` 真实 `session.v4.jsonl.zstd` 轨迹（`codexOAuth:gpt-6.2-sol` / `codexOAuth:gpt-6-luna`，0 工具错误）：诊断载荷含非敏感启动路径、`owner_target` 短引用与 `settings_url`，`daily-zen` 加载 `nano-event-source-development` 并原位修复脚本，`pa_b71484a862ea` 核查历史后发送清晰自然语言消息并附可点击 `[事件源设置页]` 链接，审批器如实将其渲染为 `system_event`（非 `user`）；`context-cache-prefix-provider.test.ts` (2/2) 与真实轨迹缓存前缀单调递增（`28438→28570→28652`、`27046→…→31562`）。 |
| 真实 Web IM 端到端产品旅程验收（自写脚本原位自修、Gmail `auth_expired` 与缺失外链路径自然语言通知+点击跳转设置页、持续崩溃去重、恢复后再崩重唤醒、停用静默）（M1-R1 / M1-R2 / M1-R3） | `product-journey-review`（独立 subagent `cc1ba86a-fb2b-4364-b0ac-7212cd862bab`，在活着的 `--profile daily` 隔离真栈 Playwright 实测） | `pass` | 在真实 Web IM（`1440x900`，`nano`/`nano1234`）独立实测：① `daily-growth` 新建故障本地监听，设置页实时 `Error`、聊天 0 灰字报错，Agent 自主原位修复并恢复 `running`；恢复后再注第 2 次缺陷，22.6s 内再次被唤醒自修恢复；② `pa_b71484a862ea` Gmail `auth_expired` 与 `daily-family` 不存在外部路径均无聊天灰字、Agent 主动发易懂说明并附可点击 `[事件源设置页]` 链接，点击直达设置页，追问「怎么没提醒我那封机票邮件？」11s 内准确回答；③ `daily-family` 崩溃循环（`status_sequence: 5→11→13`）去重仅发 1 条；④ Web 停用 `daily-family` 后挂载故障源 0 唤醒；`e2e-inspect-trace.py --fail-on-tool-error --fail-on-pending-wakeups` 通过（7 sessions / 44 tool calls / 0 errors / 0 pending）。 |
| Delta-Spec 对齐（`docs/specs/gateway/event-sources.md`、`docs/specs/im/agents-nodes.md`） | `change-code-review`（独立 subagent `372fc755-d801-4342-8c78-feeb503b0f32`，corrected-delta） | `aligned` | 两份 delta 锚点、既有保留条款及新增行为与实现和测试逐条对应，并已归并至 canonical specs；`docs_check.py`、`check_platform_parity.py`、`pytest tests/contract/test_runtime_dependency_contract.py` (16/16) 全绿。 |

## Findings 与关闭

无存活 findings（G1 与 G2 均未发现阻塞或警告项）。

## 流程收口

- **重要目标和关键设计覆盖**：`spec.md` 全部 3 个 Requirement / 8 个 Scenario 及 `design.md` 全部 `M1-R1..R4`、`M1-W1..W4` 均已由代码、单测、上下文审计与真实模型隔离真栈旅程覆盖并由独立审查者判 `pass`。
- **开放问题 / pending / inconclusive**：无
- **最终 delta 校对**：`specs/gateway/event-sources.md` 与 `specs/im/agents-nodes.md` 已独立校对为 `aligned` 并完整归并到 `docs/specs/gateway/event-sources.md`（`> 对齐: feat-1169`）与 `docs/specs/im/agents-nodes.md`（`> 对齐: feat-1169`）。
- **版本变化后保留 / 补验的判断与依据**：基于最新 `origin/develop`（`d09e4bf7b`）无冲突变基至 `f8eb5dbfe`；上游新增的 `bugfix-1167` 仅触及桌面/网页会话刷新，与本单外部事件源改动零交集，故保留 G1/G2 独立审查结论，并在变基后复跑构建、全量受影响测试与 CI 门禁脚本确认通过。
- **关键旅程录屏**：已于受审版本 `d0e16b8e3` 在 `--profile daily` 隔离真栈（Desktop `1440x900`，真实模型 `codexOAuth:gpt-6.2-sol`）录制并逐帧自检完成，保存于本机 `~/.cache/nano-evidence/journeys/feat-1169/`（含 `01-local-plugin-self-heal.mp4` 63.7s、`02-gmail-auth-expired-agent-notice-and-link.mp4` 37.6s 与 `README.md` 章节说明），随最终回复交付用户。
- **测试资源回收结果**：全部独立审查（G1 与 G2）收口后已对隔离真栈目录 `/private/var/folders/mf/fxm1x6xs7pbf34h6rnmvjz1c0000gn/T/nano-e2e-feat-1169-final.LZRuOO` 执行 `scripts/e2e-down.sh` 并删除目录，已核实 `.im.pid` / `.gateway.pid` 移除、端口 `61704` 释放且临时目录彻底清除；开发 worktree 按规则保留至 PR 合入后清理。
- **交付范围与剩余事项**：已归档至 `docs/changes/archive/feat-1169-event-source-failure-agent-awareness/`，推送分支 `unit/feat-1169-event-source-failure-agent-awareness` 并创建目标为 `develop` 的 PR，待人审阅与合并（不自动合并）。
