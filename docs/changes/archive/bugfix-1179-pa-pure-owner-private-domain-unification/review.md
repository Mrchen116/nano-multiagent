# bugfix-1179: Review

## 范围与版本

- 本次问题与需求/设计位置：[fix.md](fix.md)、[docs/specs/gateway/personal-agent.md](../../../specs/gateway/personal-agent.md)
- 实际 `executed_base` / `validated_at`：`3dbb2bb09fba971a0163576e54f7ad631888a597` / `6ee475636d0672807b17091f4d5f68ab50120165`（首轮 full 审查于 `75ae0e302438199ef643275ec1f692b352854518`，增量 patch 审查于 `6ee475636d0672807b17091f4d5f68ab50120165`）
- 最终 `effective_base` / `effective_through` 与保留依据：`3dbb2bb09fba971a0163576e54f7ad631888a597` / 当前交付提交（最终提交仅更新本 `review.md` 及 `task-graphs.ts` 一行 JSDoc 参数名注释，未改变任何运行时逻辑或测试断言，`6ee475636` 与 `75ae0e302` 独立审查结论完全有效）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| Q1：`PersonalActions` 目的地分类是否收敛到单一权威真源（`classifyDestination` / `pureOwnerPrivateDestination`）且跨调用方无遗漏分叉 | `change-code-review` + `potato-engineering`，独立审查者（subagent `5a080858-816c-4aee-93c0-93a30e682ce5`），retained（源自 `75ae0e302` full 审查） | retained | `apps/im-server/src/personal-actions.ts` 在 `75ae0e302..6ee475636` 未改动，原有 `PersonalDestinationDomain` + `classifyDestination` / `resolveTaskDestination` / `attachments()` 统一收口与 5 项测试在拆分后的文件中完整保留，原 `pass` 有效。 |
| Q2：五项核心不变量（`gateway-task-commands` fail-closed、Web 主人私聊契约、外部影子无 `transport` 不静默本地提交、事务内 TOCTOU 重验与幂等/409、跨圈强制独立审核）是否全部成立 | `change-code-review` + `potato-engineering`，独立审查者（subagent `5a080858-816c-4aee-93c0-93a30e682ce5`），retained（源自 `75ae0e302` full 审查） | retained | `personal-actions.ts` 与 `gateway-task-commands.ts` 直写护栏未改动；在 `6ee475636` 独立重跑拆分后的矩阵与 TOCTOU 测试全部通过。 |
| Q3：二维矩阵测试、`PersonalAssistant.task()` 短路测试与 400 行契约拆分是否形成有效防回归护栏且接入 CI | `potato-engineering` + `change-code-review`，独立审查者（subagent `5a080858-816c-4aee-93c0-93a30e682ce5`），patch（`75ae0e302..6ee475636`） | pass | 4 个新增测试文件均 <400 行（92/227/287/161 行）；独立运行 `NANO_TEST_BASE_REF=origin/develop pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py`（19/19 passed）与 7 个 Vitest 套件（49/49 passed）及 `pnpm typecheck`（exit 0）。 |
| Q4（增量同类修复 A）：`task.execution.expire_waiting` / `expireDueEventCues` 是否安全覆盖全部纯主人私有域并跳过跨圈与已排除会话 | `change-code-review` + `potato-engineering`，独立审查者（subagent `5a080858-816c-4aee-93c0-93a30e682ce5`），patch（`75ae0e302..6ee475636`） | pass | `gateway-task-commands.ts:52-65` 通过 `pa.authority` 校验并传入 `pureOwnerPrivateDestination && sourceAllowed(..., 'write')` 策略，`task-graphs.ts:1433-1439` 在变更/通知/计算 `nextExpiryMs` 前过滤非私有域，保留 string 参数向后兼容；失效绑定 fail-closed；`pa-pure-owner-private-messages-and-toctou.test.ts` 与 `prospective-waiting.test.ts` 全部通过。 |
| Q5（增量同类修复 B）：`GlobalAgent.ingestAdmitted` 的 `onProactiveActivity` 是否准确纳入服务端鉴权的飞书/微信主人 1:1 私聊且抗伪造 | `change-code-review` + `potato-engineering`，独立审查者（subagent `5a080858-816c-4aee-93c0-93a30e682ce5`），patch（`75ae0e302..6ee475636`） | pass | 核对 `global-agent.ts:772-780,903-909`、`personal-assistant.ts:114-146` 与 SQLite 视图 `owner_direct_agent_messages`（`schema.sql:609-637`）：`personal_is_owner`、`owner_direct`、`conversation_type` 均由 `pa.source.admit` 服务端覆写不可伪造；`pa-owner-direct-proactive-activity.test.ts` 正反例全通。 |

## Findings 与关闭

无存活 findings。

（非阻塞边界说明：1. `personal-actions.ts:509-534` 中 `previous` 查询位于 `await prepareWaits` 之前，为 `feat-803` 既有模式，并发重复 `request_key` 由 SQLite `UNIQUE(binding_id, request_key)` 回滚兜底防止双写；2. 独立审查者指出的 `task-graphs.ts:1407` JSDoc 参数名小瑕疵已在最终提交一并同步为 `restricted`；3. 线上飞书/微信真实通道回放未执行，由 IM 服务端 SQLite + Gateway + PA 契约层验证覆盖。）

## 流程收口

- 重要目标和关键设计覆盖：已完整覆盖 `fix.md` 原始 P1 缺陷、五项核心不变量以及全仓审计发现的两处同类遗漏，恢复并对齐 `feat-803` Key Decision #4 与 `docs/specs/gateway/personal-agent.md` 契约。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：no spec delta（现行 `docs/specs/gateway/personal-agent.md` 已明确定义纯主人私有域免审与跨圈强制审核）
- 版本变化后保留 / 补验的判断与依据：首轮 `75ae0e302` 的 Q1–Q2 沿用有效；`75ae0e302..6ee475636` 的测试拆分与两处同类修复经独立 patch 审查于 `6ee475636` 全部 `pass`（`Approved`）；最终仅更新 `review.md` 与一行 JSDoc 参数名注释，不使已审代码结论失效。
- 关键旅程录屏（适用时）：不适用 — 纯服务端 IM 与 PA 运行时鉴权/活跃判定收口，无前端 UI 或用户交互画面变更。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：本轮未启动隔离常驻服务，所有单测临时目录均在 `finally` 块自动清理；开发 worktree `.worktrees/bugfix-1179-pa-pure-owner-private-domain-unification` 按规范保留至 PR #969 合入后清理。
- 交付范围与剩余事项：推送最终提交至 PR #969（`unit/bugfix-1179-pa-pure-owner-private-domain-unification` -> `develop`），更新 PR 说明并等待远端 CI 全部通过；不自动 merge，不触碰生产环境。
