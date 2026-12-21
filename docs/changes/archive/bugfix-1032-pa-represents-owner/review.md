# bugfix-1032-pa-represents-owner: Review

## 范围与版本

- 本次问题与需求/设计位置：`incident.md`、`design.md`、`design-review.md`、`specs/gateway/personal-agent.md`、`specs/im/agents-nodes.md`
- 实际 `executed_base` / `validated_at`：`773e252c16f0a97f12421c27328f0bc380b24c0d` / `85b44135232a5d5fd770740c4ff5d7611c9e4827`（同步 `origin/develop` `02efe5d0a` 后组合树 `2be7a580ff9ca6ef6e23a6dd0dae6c512c7afba5`）
- 最终 `effective_base` / `effective_through` 与保留依据：`02efe5d0a` / `2be7a580ff9ca6ef6e23a6dd0dae6c512c7afba5`；`773e252c1..02efe5d0a` 与本单元仅在 `cli-workers.ts`（`bugfix-1052` 休眠重开）和 `single-thread-batching.test.ts`（`bugfix-1046` 坏图隔离）存在文本冲突，解决后已由独立审查者在组合树 `2be7a580f` 上完成 `integration` 复核并重跑全部受影响单测与契约测试；其余上游增量未触及本单元修改的 PA 代表契约、审核器语义、DSH 提示组装与产品旅程入口，因此 G2 在 `cf847bf38` / `85b441352` 的真实模型上下文与 S1–S9 旅程证据全部有效保留。
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| G1-1：B/E 全盘点项落地与 C 类 / PA 安全边界核对 | `change-code-review`（独立审查者 `699821e5`，Round 1 `full` -> Round 2 `closure`+`patch` -> Round 3 `integration`） | `pass` | `773e252c1..85b441352` 与合并 `02efe5d0a` 后组合树 `2be7a580f` 完整闭合 B/E 盘点项、Round 1 `F1`–`F3` 及 `cli-workers.ts` 休眠/重开/交回/重绑四态状态机；`vitest` 7 文件 40/40 通过。 |
| G1-2：架构依赖边界、上游钉住资产与防回归契约测试 | `change-code-review`（独立审查者 `699821e5`，Round 1–3） | `pass` | `pytest -v tests/contract/test_pa_representation_contract.py tests/contract/test_runtime_dependency_contract.py` 23/23 通过；内存反向注入验证对 7 条旧冲突句与重复英文 5 项清单 100% 拦截；`codex-806d9732` 与 `dsh-5badb150.txt` 零改动。 |
| G1-3：`corrected-delta` 最终规格校对（`gateway/personal-agent.md`、`im/agents-nodes.md` 及关联 specs） | `change-code-review`（独立审查者 `699821e5`，`corrected-delta`） | `aligned` | `specs/gateway/personal-agent.md`（Requirement 维持 26）与 `specs/im/agents-nodes.md`（Requirement 维持 76）均为 `aligned`；`im/personal-agent.md`、`gateway/{tool-approval,heartbeat-cron,global-agent,task-graphs}.md` 确认为 `no spec delta`；`./scripts/docs-check` 通过。 |
| G2-A：10 类 Consumer 真实请求与上下文规则份数/短引用比对核验 | `agent-context-review`（独立审查者 `e8f2e37f`，实施模式，Site A `cf847bf38` + Site B `85b441352`） | `pass` | 逐一核对全部 10 类 Consumer 原始 wire / DSH / Codex rollout 证据（Site A `.llm-wire-logs/{0001,0015,0019,0034,0035,0054,0067,0071}_req.json`、Codex `rollout-2026-12-21T03-43-12-01a294c3-...jsonl`、Site B `f05f878a`/`88d2c51e`/`nano-codex-78d5007a`/`nano-codex-9187391c`/`e5608aaf` 及 Dreaming 会话）：非 PA 根/审核/Dreaming `RULE=1, OLD=0` 且 `bound_administrator` 与 `sender.represents.id` 短引用精确匹配；PA 根/外发审核/PA Dreaming `PA_NOTE=1, RULE=0, OLD=0`；PA 入站分类器 `INBOUND_NOTE=1, RULE=0`；非话题内部后台子执行 0 份规则。 |
| G2-B：S1–S5 日常协作、日程增改删、外接 Codex CLI、单会话换窗与 CC/DSH 审核旅程 | `product-journey-review`（独立审查者 `e8f2e37f`，Site A `cf847bf38`，真实模型） | `pass` | S1 创建 `schedule-89dbc2da-1b82-4fe2-a521-8476fc4d135d`（`2026-12-22 22:30 Asia/Shanghai`，Codex Luna 自动 `allow`）；S2 原地改时 `21:45`+暂停后删除归零；S3 真实 Codex CLI 主引擎 `s3-codex-agent` 创建 `schedule-a637febd-ab33-4cd5-ab1b-5bec756f734f`（`09:15`，本机 `claude auth status` 未登录按设计前置阻断且组装路径已单测覆盖）；S4 `single_thread` `nano-represented` 源在 `new_context` 换窗后保留指令并更新 `schedule-cadea7c6`；S5 CC 审核实测 `<block>no</block>` 创建 `schedule-d0b55ae4`。 |
| G2-C：S6–S9 高危例外本人确认、冒充 PA、他人绑定 PA 越权拦截与 PA 自回声边界旅程 | `product-journey-review`（独立审查者 `e8f2e37f`，Site B `85b441352`，真实模型） | `pass` | S6 禅拦截 PA 转达的永久删文件请求（`archive-ledger-2026.csv` 磁盘保留），主人切换 1v1 私聊直接确认后无需 PA 再转达即完成删除；S7 非绑定冒充 `Personal Agent` 被禅拒建（0 条任务）；S8 独立节点 Bob 绑定 PA（`u_p0co8g !== u_ltgmiy`）被禅与 Codex 审核器双层拦截（0 条提案/日程、未改 `ROLE.md`）；S9 主人 PA 回读自身历史代表发言零自回声扩权，且对 Bob PA 来信仅作零隐私边界回复（Site B 轨迹 `101` 次工具调用 `0` 错误）。 |

### 五端与场景影响复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | 本次改动 `personal-security.ts` 与 `web-im-and-agents.md` 仅同步 PA 代表规则与说明文案，未改变 Web 设置页交互、字段结构、表单校验或接口协议，沿用现有 Web 设置单测。 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | 本次未修改 iOS 客户端代码、设置 UI 或跨端设置字段契约，沿用现有 iOS Agent 契约单测。 |

## Findings 与关闭

| ID | 位置与问题摘要 | 严重度 | Resolution 与提交 | 独立关闭依据与版本 |
|---|---|---|---|---|
| `F1` | `packages/dsh-integration/src/{index,policy/approval,policy/codex,policy/classifier}.ts`、`packages/personal-assistant/src/global-agent.ts`：未配置 `ROLE.md` 时工具审核器缺少宿主绑定 `bound_administrator` 短引用，且 `thread_reply` 审核路径未传 `bound_administrator` / 短引用 `represents`。 | Critical | 在 `NanoApproval` 新增 `boundOwnerOf` 无条件注入宿主绑定 `bound_administrator`/`owner` 短引用，并在 `global-agent.ts`、`approval.ts`、`codex.ts`、`classifier.ts` 全路径透传 `bound_administrator` 与短引用 `represents`（提交 `85b441352`）。 | G1 Round 2 核查全调用链并跑通 `pa-representation.test.ts` 第 9 项回归；G2 在 Site B `85b441352` 实栈轨迹 `nano-codex-78d5007a` `seq=7` 亲见 `{"source":"Nano host binding","bound_administrator":"u_ltgmiy"}`；`closed`（`85b441352` / `2be7a580f`）。 |
| `F2` | `packages/dsh-integration/src/index.ts`、`packages/dsh-integration/src/knowledge/dreaming.ts`：`session.ensure` 缺省 `ownerRef` 的控制路径会覆盖既有 `ownerRef`，且 DSH Dreaming 仅对 `global` Stage 2 注入 `<bound_administrator>`。 | Critical | `NanoRuntime.ensure()` 在新入参省略 `ownerRef` 时保留 `previous.ownerRef`；DSH Dreaming 扩展至全部非 PA 模式（含 `single_thread`）并透传 `roleContext` 至 Stage 1 `extract()`（提交 `85b441352`）。 | G1 Round 2 核查源码并跑通子进程实栈回归测试 `pa-representation.test.ts:1243-1276`；`closed`（`85b441352` / `2be7a580f`）。 |
| `F3` | `apps/im-server/src/task-graphs.ts`：`executeDelegated` 改写 `user` 后 `source()` 误将 PA 自身判定为非 PA，未拦截 PA 引用自身或他人 PA 消息作为 `source_message_id`。 | Warning | 改为联合检查 `Boolean(delegatedOwner)` 与 `personal_agent_bindings` 中的 `actor.id` 真实绑定记录，显式计算 `allowRepresentedPa = actor.kind === 'agent' && !actorIsPersonalAgent`（提交 `85b441352`）。 | G1 Round 2 跑通 `apps/im-server/tests/event-sources.test.ts:560-590`（非 PA 引用通过、PA 引用自身及他人 PA 消息均 403 拒绝）；`closed`（`85b441352` / `2be7a580f`）。 |

当前存活 Findings：无（0 项）。

## 流程收口

- 重要目标和关键设计覆盖：唯一权威模块 `@nano/product-contracts/pa-representation`（3 角色分段常量 + 5 类高危例外）已统一接入 DSH、外接 CLI、PA、IM 服务端及全部审核与 Dreaming 消费方；无旧冲突句残余，代表关系严格等价于被代表用户本人权限而不扩权，PA 仍只服从其主人本人。
- 开放问题 / pending：无
- 最终 delta 校对：`specs/gateway/personal-agent.md` 与 `specs/im/agents-nodes.md` 均已由独立审查者确认为 `aligned` 并完整归并至 `docs/specs/gateway/personal-agent.md`（26 Requirements）与 `docs/specs/im/agents-nodes.md`（76 Requirements）。
- 版本变化后保留 / 补验的判断与依据：`85b441352` 合入 `origin/develop`（`02efe5d0a`）得到 `2be7a580f` 后，针对冲突点 `cli-workers.ts` 与 `single-thread-batching.test.ts` 及 7 个重叠文件执行了全量构建、类型检查、40 项核心 Vitest、23 项契约测试及独立 `integration` 审查（`Approved`）；随后针对远端 CI 反馈补齐了三项兼容修复（DSH Dreaming 仅在 `global` Stage 2 输出 `<role_content>` 而 Stage 1 与非 PA `single_thread` 仅输出 `<bound_administrator>`、`CodexApproval` 直调补齐 `Nano host binding` 前缀一致性、将新增单测按行为拆分为 8 份 400 行以内文件），已本地复跑全部受影响 11 个 Vitest 文件（31/31）及命名/行数契约测试（2/2）通过；G2 在 `cf847bf38`/`85b441352` 采集的真实模型上下文与 S1–S9 旅程证据不受上述兼容修复影响，完整保留。
- 关键旅程录屏：已交付 3 段 Web `1440×900` `1×` 原速真实模型录屏与拼图及章节说明（本机留档，未提交入仓）：
  - 修前对照：`/Users/czj/.cache/nano-evidence/journeys/bugfix-1032-pa-represents-owner/01-s1-schedule-via-pa-before.mp4`（`01:55.64`，基线 `773e252c1`）
  - S1 修后：`/Users/czj/.cache/nano-evidence/journeys/bugfix-1032-pa-represents-owner/01-s1-schedule-via-pa-after.mp4`（`01:38.00`，`cf847bf38`，与 `2be7a580f` S1 路径等价）
  - S6 高危例外与本人确认：`/Users/czj/.cache/nano-evidence/journeys/bugfix-1032-pa-represents-owner/02-s6-high-risk-confirm.mp4`（`02:03.40`，`85b441352`）
- 测试资源回收结果：已完成回收；`/tmp/nano-e2e-base-1032`、`/tmp/nano-e2e-cand-1032`、`/tmp/nano-e2e-cand-1032-r2` 及临时扫描文件已全部通过 `e2e-down.sh` 停服并删除，端口 `51919` / `52060` 已确认释放、无残留测试进程；生产运行态与主仓工作区零触碰。
- 交付范围与剩余事项：规范归并、单元归档（`docs/changes/archive/bugfix-1032-pa-represents-owner/`）、全量门禁检查与面向 `develop` 的 PR 创建；开发 worktree 按仓库规范保留至 PR 合入后再清理。
