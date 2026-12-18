# bugfix-1012-config-drift-local-authority: Review

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- executed_base：`origin/develop`（`a4f71dd23`）
- validated_at：`3cae235b35909853dea81a97888dc07fdbd154bc`（独立代码审查 Round 2 闭环验证基于该提交完成）
- effective_base / effective_through：`origin/develop`（`a4f71dd23`） / `3cae235b35909853dea81a97888dc07fdbd154bc`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码实现正确性、双边规范化一致性、重连与 `source=live` 本地权威收敛、权限/范围/PA 投影及 409 冲突诊断 | `change-code-review`（独立只读 subagent `3efaac83-4b43-4b61-bc69-c175cc6eeee8`，R1 `full` @ `95c397400` → R2 `closure` @ `3cae235b3`） | `pass` | R2 裁决 `Approved — 0 CRITICAL / 0 WARNING`；R1 全部 3 项（重连收窄 `collaboration_scope` 重复撤回、PA 名称/范围与非自定义会话标题投影同步、`onConflict` 回调异常隔离）均已核实关闭；独立复跑 7 个核心测试文件 75/75 通过、`test_runtime_dependency_contract.py` 16/16 通过、`git diff --check` 零问题 |
| `NodeConfiguration.read()` 去掉隐式 `dreaming: true` 注入后的全仓调用者安全与运行时默认兼容 | `change-code-review`（独立只读 subagent `3efaac83-4b43-4b61-bc69-c175cc6eeee8`） | `pass` | 审计 `main.ts`、`capabilities.ts`、`solo-bridge.ts`、`local-admin.ts`、`evaluation-archive.ts` 确认运行时仍通过 `runtime()` 默认 `dreaming: true`，且既有指纹公式零变更、SQLite 在途回执完全兼容 |
| 多端对齐与豁免边界（服务端 / 节点侧配置镜像收敛与诊断，不改客户端源码或共享契约） | `change-code-review`（独立只读 subagent `3efaac83-4b43-4b61-bc69-c175cc6eeee8`） | `pass` | 仅触及 `apps/im-server`、`apps/node`、`packages/personal-assistant`，所有客户端共享既有配置接口与 409 语义，按 `Platform-Parity-Exempt` 豁免多端源码同步 |
| Canonical spec 一致性校对 | `change-code-review`（独立只读 subagent `3efaac83-4b43-4b61-bc69-c175cc6eeee8`） | `no spec delta` | 对齐 `SPEC.md` 既有“节点持有真实配置，IM 镜像非敏感投影”权威契约，修复实现漂移与死锁，无需修改 canonical spec |

## 关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | 本次仅修服务端镜像收敛与节点指纹规范化，未改 `/im/v1/agents/:id/config` 请求/响应结构与 409 状态码契约；已核对 `agent-edit.test.tsx`（L414-L524）既有 `profile_version` 与 409 刷新重试流程继续适用，且服务端在 409 后自动刷新镜像使 Web 刷新一次即可干净重试 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | 本次未改任何配置 DTO 字段或 `profile_version` / 409 错误码契约；已核对 `AgentContractsTests.swift`（L11-L42、L208-L224）的 `AgentConfig` 编解码与 `isAgentStateConflict` 处理完全适用，iOS 原生设置页无需改动即可直接受益于服务端本地权威收敛 |

## Findings 与关闭

- **R1 CRITICAL（已关闭）**：`node.register` 重连收窄 `collaboration_scope` 时，`applyCollaborationScopeTransitionInTx` 与 `gateway.ts:713` 重复执行 `revokeLostTaskContextAccess` 导致双份撤回消息 → `3cae235b3` 在 `gateway.ts` 过滤掉 `scopeTransitions` 已处理的 Agent 并补齐单次撤回回归测试，R2 核实关闭。
- **R1 WARNING（已关闭）**：`convergeAgentProfileFromNode()` 未同步 `personal_agent_bindings.display_name`、`pa_binding_scopes.collaboration_scope` 与非自定义 `conversations.title` → `3cae235b3` 抽出事务共享函数 `syncMirroredIdentityAndTitleProjectionsInTx` 供 `commit()` 与 `convergeAgentProfileFromNode()` 共用，并补齐 PA 本地收敛回归测试，R2 核实关闭。
- **R1 NIT（已关闭）**：`onConflict` 回调置于 `this.save(receipt)` 之前且无异常保护 → `3cae235b3` 移至 `this.save(receipt)` 之后并用 `try/catch` 隔离，补齐回归测试，R2 核实关闭。
- **当前存活 Findings**：无。

## 流程收口

- 重要目标和关键修复覆盖：根除 `features.dreaming` 双边指纹漂移与 `node.register` 首次种子缺字段问题，在无在途配置操作时闭环“节点本地配置为权威”的 IM 镜像收敛（覆盖重连、`source=live` 及 409 后刷新自愈），并在 409 时输出非敏感差异字段诊断。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`no spec delta`
- 测试资源回收结果：全部验证在 Vitest 临时目录内运行并自动回收，未遗留常驻进程或临时运行目录。
- 交付范围与剩余事项：分支 `unit/bugfix-1012-config-drift-local-authority` 已按 Bugfix lite 归档至 `docs/changes/archive/bugfix-1012-config-drift-local-authority/`，创建目标为 `develop` 的 PR，保留开发 worktree 交棒审查与合并。
