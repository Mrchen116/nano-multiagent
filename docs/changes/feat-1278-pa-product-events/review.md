# feat-1278-pa-product-events: Review

## 范围与版本

- 本次问题与需求/设计位置：[`spec.md`](spec.md)、[`design.md`](design.md)、[`design-review.md`](design-review.md)（关联 Issue #1072）
- 实际 `executed_base` / `validated_at`：`7ef65066ddc48bf23fc363fd5f0055a0026a16ee` / `4c880a94319a31e8f4856f941fe271be0f390b36`
- 最终 `effective_base` / `effective_through` 与保留依据：`7ef65066ddc48bf23fc363fd5f0055a0026a16ee` / `4c880a94319a31e8f4856f941fe271be0f390b36`（已完成外部 PR 审查全部 5 项阻断与 4 项次级缺陷修复及 17/17 回归测试与全仓 typecheck，仍因缺真实 LLM 凭据保留 `G4-B1` 与 active Draft PR 状态）
- 整体结论：`Blocked (Inconclusive)`（0 个存活代码、契约或受控 Context 缺陷；仅因当前 Windows 开发机未配置真实 LLM API 凭据，真实模型端到端交互证据 `G4-B1` 保持 `inconclusive`，按规则保持 active Draft PR，不提前归档）

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码正确性、边界、安全、跨引擎一致性与回归测试 | `change-code-review`（独立审查者 `Gate 4 Reviewer feat-1278`，`full` R1 `47e2e08cb` + `patch`/`closure` R2 `9fcc7dd24` + R3 `16cbac6f6`） | `pass` | R1 全部 7 项可修发现（`G4-C1`/`G4-C2`/`G4-W1`/`G4-W2`/`G4-W3`/`G4-W5`/`G4-M1`）与 R2 新发现 `G4-R2-W1` 均已修复并经独立复验关闭；10 组 Vitest（42/42）、19/19 Pytest 契约测试、`pnpm typecheck`、`check:client-contracts`、`check_source_size.py`（0 阻断）、`docs_check.py` 与 `check_platform_parity.py` 全部通过 |
| 最终 Canonical Spec Delta 校对 | `change-code-review`（独立审查者 `Gate 4 Reviewer feat-1278`，`corrected-delta` R2/R3） | `aligned` | `docs/specs/gateway/personal-agent.md`、`docs/specs/gateway/spec.md`（28 Requirements，`> 对齐: feat-1278`）、`docs/specs/im/personal-agent.md`、`docs/specs/im/spec.md`（14 Requirements，`> 对齐: feat-1278`）与 DSH + 外部 CLI 实现完全一致 |
| 模型可见 Context（受控出站请求、CLI 提示词与内置 Skill） | `agent-context-review`（独立审查者 `Gate 4 Reviewer feat-1278`，实施模式 R1–R3） | `inconclusive`（受控装配 `pass`，真实模型 E2E `inconclusive`） | 独立捕获并通读了真实 DSH 运行时 + `scripted-llm.mjs` 输出的 `requests.jsonl`（确认 `owner_target="c_owner_dm"`、`task_graph` 关闭时省略 `task.nodes` 查询提示、0 未读聊天时正常递送 `piggyback_schedule`）、`buildCliMainSystemPrompt()` 输出及加载后的 `nano-proactive-care/SKILL.md` / `nanoassistant-docs/references/skills-tools-memory.md`；因本机无真实 LLM API 凭据（`dev_host.py check` -> `configured: false`），真实模型端到端交互未执行（`G4-B1`） |
| 端到端产品旅程（离线影响、入队申请聚合、静默恢复、断连恢复） | `product-journey-review`（独立审查者 `Gate 4 Reviewer feat-1278`，R1–R3） | `inconclusive`（受控跨层链路 `pass`，真实模型实跑 `inconclusive`） | IM Server SQLite -> Gateway WS -> Node/PA `ProductSignalStore` / `GlobalAgent` / `ProactiveCoordinator` / `HostScheduler` -> DSH / CLI 全链路确定性场景全部通过；缺少带真实 LLM 凭据的隔离实机旅程运行（`G4-B1`） |

## 平台对齐保留声明

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/Web | retained | src/IM/frontend/src/features/settings/agents/cli-main-runtime.test.tsx | 仅在 `packages/product-contracts/src/capabilities.ts` 新增 PA 系统提示词常量 `productEventCluesGuidance`，未改变 Agent 创建接口或 Web UI 表单 |
| creation/iOS | retained | src/IM/ios/Tests/AssistantCreationRecoveryTests.swift | 仅新增后台产品事件线索系统提示词与 RPC 协议，未改变 iOS 创建流程或契约 |
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | 无新增设置项、无 Web 设置页交互变更 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | 无新增设置项、无 iOS 设置页契约变更 |

## 随包内置 Skill 同步验证

- 用户问题：「我的电脑离线了，PA 怎么判断要不要提醒我？团队有人申请加入时 PA 会直接批吗？」
- 已同步随包文档：`packages/personal-assistant/assets/skills/nano-proactive-care/SKILL.md`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md`
- 验证命令：`pnpm exec vitest run packages/personal-assistant/tests/sync-builtin-skills.test.ts`（通过）

## Findings 与关闭

| ID | 位置 | 触发条件与影响 | 严重度 / 证据状态 | Resolution | 独立关闭依据与版本 |
|---|---|---|---|---|---|
| `G4-C1` | `apps/im-server/src/pa-product-signals.ts`, `personal-agent.ts`, `gateway.ts` | 已唤醒离线周期新增任务引发心跳唤醒风暴；PA 离线时过早推进 `notified_version`；已离线节点吊销未立即置 `resolved` | `CRITICAL` / `CONFIRMED` | `wake()` 返回布尔值并仅在发送成功后推进 `notified_version`；新增 `acked_episode_id` 避免同周期风暴；新增 `recordNodeRevoked()` 接入 `gateway.revokeNode()` | `closed`（独立 R2 复验 `9fcc7dd24`） |
| `G4-C2` | `packages/dsh-integration/src/task-execution.ts`, `global-mode.ts` | `product-signal` 紧急唤醒未排除出 `externalWake` 导致冲破 `state.stoppedAt` 暂停围栏，且未封禁 `propose_event_source` | `CRITICAL` / `CONFIRMED` | 将 `'product-signal'` 加入 `externalWake` 排除列表与 `propose_event_source` 禁写守卫 | `closed`（独立 R2 复验 `9fcc7dd24`） |
| `G4-W1` | `packages/personal-assistant/src/product-signals.ts`, `global-agent.ts` | `task_graph` 禁用时仍向模型输出 `crewden(operation="task.nodes")` 导致 IM 返回 `tool_disabled` | `WARNING` / `CONFIRMED` | 按 `hasTool('task_graph') && taskGraphEnabled !== false` 过滤 `task.nodes` 核实提示 | `closed`（独立 R2 实抓 DSH `requests.jsonl` 验证 `9fcc7dd24`） |
| `G4-W2` | `packages/personal-assistant/src/global-agent.ts:1090` | `urgent_wake` 的 `owner_target` 使用 `user:<ownerId>` 而非规范私聊 `conversationRef` | `WARNING` / `CONFIRMED` | 改为 `toolReferences.conversationRef(config.agentId, config.personal!.conversationId)` | `closed`（独立 R2 实抓 DSH `requests.jsonl` 验证 `9fcc7dd24`） |
| `G4-W3` | `apps/node/src/runtime-product-bridge.ts` | 外部 CLI PA 经 `HostScheduler.deliver()` 触发定时提醒时未顺带注入 `<product-event-clues>` | `WARNING` / `CONFIRMED` | 在 `HostScheduler.deliver()` 中为 `mode === 'global' && personal` 采集 `piggyback_schedule` 线索并在持久化入队后 ack，补 `pa-product-signals-cli-schedule.test.ts` | `closed`（独立 R2 复验 `9fcc7dd24`） |
| `G4-W4` | `docs/changes/feat-1278-pa-product-events/review.md` | `check_platform_parity.py` 要求对 `capabilities.ts` 变更给出 4 项 `retained` 声明 | `WARNING` / `CONFIRMED` | 已在本文《平台对齐保留声明》补齐并通过 `check_platform_parity.py` | `closed`（本提交实跑 `check_platform_parity.py` 退出 0） |
| `G4-W5` | `global-agent.ts`, `proactive-coordinator.ts`, `pa-product-signals.ts` | `recoverPersonalObservations` 重复 RPC；`prior.accepted` 崩溃恢复漏 ack；`resolved_object_keys` 持续回显 | `INFO` / `CONFIRMED` | 引入 `{ skipSync: true }`、补全崩溃恢复 ack、`read()` 投影已解决键时推进 `acked_version` | `closed`（独立 R2 复验 `9fcc7dd24`） |
| `G4-M1` | `apps/im-server/tests/`, `packages/personal-assistant/tests/` | 缺少 `changeMember(..., 'suspend')`、`ON DELETE CASCADE`、心跳防风暴与禁用 `task_graph` 回归断言 | `INFO` / `CONFIRMED` | 已全部补齐对应回归测试并全部通过 | `closed`（独立 R2 复验 `9fcc7dd24`） |
| `G4-R2-W1` | `apps/im-server/src/schema.sql`, `pa-product-signals.ts` | 旧离线周期 `ep-1` 迟到 `ack(v1)` 在 `online -> ep-2` 之后到达会误把 `acked_episode_id` 标成 `ep-2` | `WARNING` / `CONFIRMED` | 新增 `episode_start_version` 列，仅当 `clamped >= episode_start_version` 时才标记当前周期已确认，补回归测试 | `closed`（独立 R3 复验 `16cbac6f6`） |
| `PR-B1`–`PR-B5` & `PR-S1`–`PR-S4` | `approval.ts`, `computer/host.ts`, `sources.ts`, `cli-main-runtime.ts`, `security-gate.ts`, `product-signals.ts`, `pa-product-signals.ts`, `global-agent.ts`, `proactive-coordinator.ts`, `runtime-assembly.ts`, `runtime-product-bridge.ts`, `dsh-integration/src/index.ts`, `evals/owner-chat-product.ts` | 外部 PR 审查指出的 5 项阻断（DSH `NanoApproval`/`ComputerHost` 漏 `'product-signal'`、CLI `propose_event_source` 绕过、IM 静默/新宽限期未清理 Node 缓存、同周期二次紧急唤醒与 `proactive_nightly` 吞告警、DSH Inbox steer 合并丢 `<product-event-clues>`）与 4 项次级缺陷（多机崩溃恢复误 ack、评测宿主缺 RPC、XML 闭合标签未转义与 `ApprovalSources` 非受信标记、心跳 3-RPC 节流） | `BLOCKING` / `CONFIRMED` | 全部 9 项已修复并补充针对性跨包回归测试（4 套件 17/17 + 全仓 `pnpm typecheck` 通过） | `closed`（提交 `4c880a943`，待随 `G4-B1` 一并做最终归档复核） |
| `G4-B1` | 宿主环境（无真实 LLM API 凭据） | 无法在本机以真实模型跑隔离栈实测验证模型决策、静默与工具调用 | `BLOCKING` / `INCONCLUSIVE` | 需在配置真实 LLM API 凭据的环境补跑真实模型 E2E 审查，或由用户明确授予 `User-Waived` | `still_open (inconclusive)` — 阻断归档与 Ready for Review |

## 流程收口

- 重要目标和关键设计覆盖：已覆盖 `spec.md` 与 `design.md` 的全部目标（`node.offline` 3 态判定与 5 分钟静默宽限 + 1 次紧急唤醒、`team.join_requests` 管理员聚合与集合指纹变更感知、已恢复/已处理/撤权自动静默、无影响静默、`proactive_review`/`proactive_nightly`/DSH 与外部 CLI `schedule`/Inbox 顺带注入、PA 离线断连恢复、单调确认、删 PA 级联清理与零越权边界）。
- 开放问题 / pending / inconclusive：`G4-B1`（`inconclusive` — 本机无真实 LLM API 凭据，待在带凭据环境补跑真实模型 E2E 验证或用户明确 `User-Waived`）。其余全部代码、契约与受控 Context 缺陷为 0 项。
- 最终 delta 校对：`aligned`（独立审查者 R2/R3 确认）。
- 版本变化后保留 / 补验的判断与依据：R1 (`47e2e08cb`) -> R2 (`9fcc7dd24`) -> R3 (`16cbac6f6`) 均经独立复验关闭；当前仅追加 `review.md`，全部代码与测试结论沿用 `16cbac6f6`。
- 关键旅程录屏：不适用（本单无 Web / Desktop / iOS 前端 UI 变更，纯后端 IM / Node / PA / Runtime Context 能力）。
- 测试资源回收结果：无遗留常驻进程或临时运行目录（临时抓取脚本已清理，所有 Vitest 临时目录在 `finally` 中回收）。
- 交付范围与剩余事项：保持 `docs/changes/feat-1278-pa-product-events/` 为 active 状态并提交 Draft PR（目标 `develop`）运行完整远端 CI；待带凭据环境补完真实模型 E2E 复核（或用户明确批准豁免）后归档至 `docs/changes/archive/feat-1278-pa-product-events/` 并转为 Ready for Review。
