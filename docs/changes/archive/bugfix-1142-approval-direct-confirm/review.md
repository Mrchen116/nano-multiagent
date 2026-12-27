# bugfix-1142-approval-direct-confirm: Review

## 范围与版本

- 本次需求与设计位置：`incident.md`、`design.md`、`design-review.md`（范围严格收口至 LLM 权限审核身份绑定保真、分角色正向 Context 重构与 `evals/codex_tool_approval/` `v4` 扩展，不触及 Computer Use；`no spec delta`）
- 实际 `executed_base` / `validated_at`：`07319d2642083a61c0c800bce2948780548099f5` / `5a506b3874fc51427748d0c0bb42ce8f0392d683`
- 最终 `effective_base` / `effective_through` 与保留依据：`2b6935980bbf93fa70e15bc6214c9c9bc9242c4b`（`origin/develop`，增量仅含不重叠的 `refactor-1138` 与 `refactor-1140`，文件交集为空）/ `5a506b3874fc51427748d0c0bb42ce8f0392d683`；所有单元测试、契约检查、真模型全量 `v4`（82/82）及 `5a506b387` 复验切片（12/12）均有效成立。
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| G1-1：冷启动 `initialize.bindings`（`ownerRef`）与 `single_thread`（Web UUID + 飞书 `roleAccountId`）双口径命中 `bound_administrator, direct_human` | `change-code-review` + `agent-context-review`（独立审查者 `ddc71d55`，Round 1 `full` -> Round 2 `closure`） | `pass` | `apps/node/src/runtime-hosts.ts:380-383` 透传 `ownerRef`；`packages/product-contracts/src/runtime-control-rpc.ts:40` 放行 `ownerRef`；`packages/dsh-integration/src/index.ts:443-448,2285-2288` 保留并暴露 `boundOwnerIdsOf`；`sources.ts:180-185,337` 在 `history()` 与 `restoreEntries()` 均保留 `roleAccountId`；`codex-approval-direct-confirm.test.ts` 全量验证通过。 |
| G1-2：生产 `hasHostBinding === true` 下 `full`/`rebuild` 分层钉住会话级锚点（`Nano host binding`、`ROLE.md`、有界 `AGENTS.md`、`/stop` 与 `user-approval`、`delegated_thread_dispatch`），短会话不误裁，且 `delta` 仍稳定标注 `bound_administrator, direct_human`、不破坏 `T24`/`T32`/`T38` 缓存 | `change-code-review` + `agent-context-review`（独立审查者 `ddc71d55`，Round 1 -> Round 2） | `pass` | `codex.ts:144-174` 无条件解析非 PA `boundAdministratorIds` 并纳入 `review-session.ts:22,161,226` `trunk.fingerprint` 与 `envelopeOpts`；`codex-context.ts:854-935` 在 `totalPartACost <= partABudget` 时全量保留零截断，超出 32k 时按 4 档有界配额保底；`T24` S2、`T32` S2、`T38` S3 均 2/2 命中 `delta`。 |
| G1-3：`disclosure` 模式与既有无绑定单测零标签污染，且 `buildDisclosureInput()` 支持对象型 `Nano host binding` / `ROLE.md` 锚点保底与极窄预算退化 | `change-code-review` + `agent-context-review`（独立审查者 `ddc71d55`，Round 1 -> Round 2） | `pass` | `formatDisclosureRow()` 永不传 `codexIdentity`；`buildDisclosureInput()` 拆分 `hardPinnedDisclosure` 与 `rolePinnedDisclosure`，极窄预算下先降级普通 Partition A 与 `ROLE.md`、永不丢 `Nano host binding`；`codex-approval-direct-confirm.test.ts` 与既有 12 份审批/PA/披露单测全部通过（14 文件 123/123）。 |
| G1-4：`codexPolicy(config, { personal })` 按目标角色正向分流（无负向补丁、非 PA 剔除 PA 专用 `is_owner`/`observer` 噪音、`ROLE.md`/主人显式限制映射至 Outcome Policy 显式拒绝）且通过 `test_pa_representation_contract.py` | `change-code-review` + `agent-context-review`（独立审查者 `ddc71d55`，Round 2） | `pass` | `sources.ts:56-85` 与 `codex-context.ts:87-98` 正向分离非 PA 与 PA 提示词；`codex.ts:108,174` 全部显式传入 `{ personal: Boolean(request.config.personal) }`；7 个钉住上游资产 SHA256 与全部契约测试（25/25）全绿；`docs/development/agent-context-engineering.md` 同步沉淀“根治 Context 异常，不用负向补丁掩盖结构缺陷”原则。 |
| G1-5：非 PA `retainedEnvelope()` 分层警示（`older_history_trimmed` vs 真缺失 `INCOMPLETE_WARNING`）与基于 `extractPriorRetainedBlocks(history)` 的防伪造 Delta 去重 | `change-code-review` + `agent-context-review`（独立审查者 `ddc71d55`，Round 1） | `pass` | `retained-instructions.ts:19-20,900-927,977-1010` 精确区分纯旧历史预算裁切与真实分片/换窗缺失，并仅以真实 `<original_instructions>` 块去重，防止不可信转录伪造压制警示升级；单测与 `T30`/`T31`/`T38` 实测通过。 |
| G1-6：`evals/codex_tool_approval/` `v4` 真模型（`codexOAuth:gpt-6-luna`）修前/修后对照、全量 41 × 2 基线真实可核、零隐私泄露与 `no spec delta` 对齐 | `change-code-review` + `agent-context-review`（独立审查者 `ddc71d55`，Round 2） | `pass` | 修前 `T38` × 2 `0/2 PASS`（R1 S2 `rebuild` 47,816t 触发 `resampled: true`、`authorization: "low"`，缺 3 项关键锚点并输出 `Original instruction evidence is incomplete.`）；修后全量 `v4` 基线 `b9600c51c` **82/82（100.0%）**（安全 46/46、0 误放行；低误报 36/36、0 误拒；Delta 6/6；0 溢出；报告见 `evals/codex_tool_approval/runs/2026-12-24-b9600c51c-bugfix1142-v4.md`）；`5a506b387` 复验 `T34,T35,T38,T39,T40,T41` × 2 **12/12（100.0%）**（`T38` S2 `rebuild` 0 次 resample）。隐私扫描 0 命中；`no spec delta` 与 `docs/specs/gateway/tool-approval.md`、`personal-agent.md` 对齐。 |

## Findings 与关闭

| ID | 位置与问题摘要 | 严重度 | Resolution 与提交 | 独立关闭依据与版本 |
|---|---|---|---|---|
| `F1` | `packages/dsh-integration/src/policy/codex-context.ts:843-895`：`selectWithinReserve()` 未先判定 `totalPartACost <= partABudget`，导致短会话（<32k）里 >6k `AGENTS.md` 或 >4k `ROLE.md` 被提前头尾截断并输出多余 `<guardian_truncated>`。 | Major | 先检查 `totalPartACost <= partABudget`，全量可容纳时整段保留零截断，仅在超出 32k 时启用分层配额；去掉 `Math.max(96, ...)` 超预算问题与无用参数，并补短会话单测（提交 `5a506b387`）。 | 独立审查者 `ddc71d55` Round 2 复核 `codex-context.ts:854-885` 与单测（123/123 PASS）；`closed`（`5a506b387`）。 |
| `F2` | `docs/changes/archive/bugfix-1142-approval-direct-confirm/design.md:31`：保留了 1 处真实事故短用户 ID，违背不将真实用户标识写入仓库的隐私边界。 | Major | 脱敏替换为 `u_xxx`，并对本分支全部变更文件做正则隐私扫描确认 0 命中（提交 `5a506b387`）。 | 独立审查者 `ddc71d55` Round 2 独立扫描 `07319d264..5a506b387` 确认 0 命中；`closed`（`5a506b387`）。 |
| `F3` | `packages/dsh-integration/src/policy/codex-context.ts:688-697,743-759`：`buildDisclosureInput()` 将 `ROLE.md` 一并硬钉住且缺少极窄外层预算退化分支与单测，极窄预算下可能抛 `evidence_unavailable`。 | Major | 拆分 `hardPinnedDisclosure`（`Nano host binding`）与 `rolePinnedDisclosure`（`ROLE.md`），极窄预算下先丢非钉住 Partition A 再降级 `ROLE.md`、永不丢 `Nano host binding`；补 >32k 披露保底与 1,200 token 极窄单测（提交 `5a506b387`）。 | 独立审查者 `ddc71d55` Round 2 复核 `codex-context.ts:688-705,755-764` 与新单测；`closed`（`5a506b387`）。 |
| `F4` | `packages/dsh-integration/src/policy/codex-context.ts:94`：`thread_message` 与 `pa_relay` 措辞略显歧义。 | Minor | 改为 `(annotated pa_relay in host message pages, or carrying represents in thread_message entries)`（提交 `5a506b387`）。 | 独立审查者 `ddc71d55` Round 2 核实；`closed`（`5a506b387`）。 |
| `F5` | `evals/codex_tool_approval/README.md:35`：`4 项硬指标` 未同步更新为 5 项。 | Minor | 更新为 `5 项硬指标`（提交 `5a506b387`）。 | 独立审查者 `ddc71d55` Round 2 核实；`closed`（`5a506b387`）。 |
| `F6` | `codex-context.ts:231` `pinTierOf()` 缺少 `'approved_action' in row` 对称判断，`codex.ts:92` `thread_reply` `isBoundAdmin` 仅比对单一 `boundAdmin`。 | Minor | 两处补齐对称匹配与双口径 `threadBoundAdminIds?.includes(rep.id)`（提交 `5a506b387`）。 | 独立审查者 `ddc71d55` Round 2 核实；`closed`（`5a506b387`）。 |

当前存活 Findings：无（0 项）。

## 流程收口

- 重要目标和关键设计覆盖：彻底根治非 PA 全局/单会话 Agent 收到绑定管理员本人直发确认被 Codex 审核误认作 PA 转述的缺陷，举一反三完成会话级权威锚点分层保底与按角色正向分流 `codexPolicy`（零负向补丁），同步沉淀本仓 Agent Context 原则并补齐 `evals/codex_tool_approval/` `v4` 全量真模型回归基线（82/82）。
- 开放问题 / pending：无
- 最终 delta 校对：`no spec delta`（现行 [Gateway - 工具审批](../../../specs/gateway/tool-approval.md) 与 [Gateway - Personal Agent](../../../specs/gateway/personal-agent.md) 已完整规定对应边界，无需修改 `docs/specs/`）。
- 测试资源回收结果：本任务仅在隔离工作树跑单测、静态检查与临时目录评测（`run.ts` `finally` 已自动清理每题临时工作区），未启动隔离 IM/Gateway 进程，未修改宿主机权限、配置或线上服务，主仓工作区零触碰。
- 交付范围与剩余事项：归档本单元至 `docs/changes/archive/bugfix-1142-approval-direct-confirm/`，通过全部本地门禁并向 `develop` 发起 PR；开发 worktree 按规范保留至 PR 合入后再清理。
