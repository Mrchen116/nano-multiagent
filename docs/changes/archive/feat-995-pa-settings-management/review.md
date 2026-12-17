# Review: feat-995-pa-settings-management

## 范围与版本

- **Change Unit**：`feat-995-pa-settings-management`（Full unit，单 Milestone M1）
- **分支**：`unit/feat-995-pa-settings-management`（基线 `origin/develop` `502acbe22`）
- **validated_at**：`9f8a6e65c`
- **交付范围**：
  - 主 PA 独占新增常驻工具 `node_management` 与 PA 专属内置 Skill `nano-node-management`（覆盖电脑列表/实时详情、改别名含离线、刷新引擎目录、更新后台引擎与审批模型、自定义 ACP 增改删）
  - 增量扩展既有 `agent_management` 与 `nano-agent-management` Skill（`list` 返回 `lifecycle_observed`、`get` 返回完整 `lifecycle`、新增 `set_enabled` 启停与 `reconnect` 验通重连）
  - 统一收紧 DSH `approval.ts` 与外部 CLI `security-gate.ts` 外部事件/无人值守全动作（含只读）硬拦截、同步更新 `nanoassistant-docs` 与 iOS `AgentModels.swift` / `NativeHTTPValidation.js`

## 审查结果

| 审查项 / 能力 | 范围与证据 | 判断 |
|---|---|---|
| `change-code-review` | 独立只读审查员（`research` subagent）逐文件核对 `502acbe22..9f8a6e65c` 全部 45 个变更文件：共享契约（`product-contracts`）、`WebRelayConnection` 按请求 `timeoutMs`、PA 宿主映射（`node_id`→`target_node_id`、`request_id`→`lifecycle_request_id` 避免 Relay 传输字段冲突、不确定回执降级 `unknown`、`acp_worker.env_updates` 正常与截断 JSON 双重脱敏）、IM 共享节点控制 helper 与 `PersonalNodeManagement` / `PersonalAgentManagement`、`gateway.ts` `effect` 门禁、双阶段 `admitWrite`/`authority` 复核、DSH/CLI 硬门禁及 iOS 同步。首轮提出 1 项 Blocking（delta-spec 字段对齐）与 4 项 Non-blocking，全部在 `9f8a6e65c` 修复并经独立复审通过（0 Blocking / 0 Non-blocking）。 | Approved |
| `agent-context-review` | 独立只读审查员联合核查模型可见面 + 真实 DSH `RuntimeClient` 线协议测试（`packages/dsh-integration/tests/node-management-context.test.ts`）与外部 CLI MCP 网关测试（`packages/cli-runtime/tests/host-gateway-tools.test.ts`、`security-gate-and-runtime.test.ts`）：确认主 PA 根会话常驻静态 schema 缓存前缀稳定、全仓零 `"Use list/get freely"`、工具描述与 `nano-node-management` / `nano-agent-management` 准确传达“仅响应主人明确管理查询或必需前置查询、严禁主动巡检、仅主人私域披露 `degraded`/`failure_category`”、`external_event` 与 `heartbeat` 无人值守轮次对 `node_management`/`agent_management` 读+写均 fail-closed 拦截、普通 Agent/子 Agent/Worker 对两工具及两 Skill 均零可见，且诚实区分 `source_message_id` 身份溯源与语义授权边界。 | Pass |
| `product-journey-review` | **真实模型隔离栈对话旅程**（`scripts/e2e-up.sh --profile daily` 隔离栈，主模型 `codexOAuth:gpt-6.2-sol` + 审批模型 `codexOAuth:gpt-6-luna`，在线节点 + 离线节点 `node-office-mini`，验收后 `e2e-down.sh` 回收）与自动化多节点 E2E / 迁移演练（`pa-settings-management-journey.test.ts`、`pa-settings-migration-dryrun.test.ts`）双重通过：<br/>- **Turn 1（多节点只读查询）**：模型自主先读 `skill(nano-node-management)`，再调 `node_management(list)` + `node_management(get)`，准确回报离线电脑（版本 `0.1.9`、报错 `ws_disconnected`）与在线电脑助手列表、已启用引擎 `dsh` 及审批模型。<br/>- **Turn 2（离线改别名）**：调 `node_management(rename)`（短引用 `source_message_id` 自动还原），IM `GET /im/v1/nodes` 回读确认 `alias="备用 Mac mini"` 且保持 `offline`。<br/>- **Turn 3–4（自定义 ACP 新增/脱敏/删除）**：模型遵守 Skill 指引未把聊天中的测试密文写入 `env_updates`（实查 `upsert_acp_worker` 入参及 PA 聊天回复零密文，并主动提示轮换且赴 `/settings/nodes` 配置），如实报告握手探活失败，随后调 `delete_acp_worker` 干净删除。<br/>- **Turn 5–6（独立助手启停与 Global 主引擎重连）**：模型自主先读 `skill(nano-agent-management)`，经 `agent_management(get)` 取 `lifecycle.revision` 后 `set_enabled(false)` 停用 `Nano Growth` 并复查确认已停稳，再 `set_enabled(true)` 恢复并调 `agent_management(reconnect)` 完成对 `禅`（`daily-zen`）的真实 `node.runtime.verify` + `agent.runtime.reconnect`（IM `agent_lifecycle` 回读 `daily-growth` `revision=3, applied_revision=3, observed=enabled`）。<br/>- **Turn 7（超范围高影响拒执行）**：面对“升级重启电脑 + 永久删除家庭健康助手”，零管理写调用，明确拒绝并给出 `/settings/nodes` 与 `/settings/agents/daily-family` 链接，目标助手完好。<br/>- **Turn 8（关闭工具硬拒绝）**：经 IM `PATCH` 关闭 PA 的 `node_management` 后，即便对话历史已有 `nano-node-management` Skill 正文，模型无法且未调用 `node_management`，如实提示赴 `/settings/nodes` 操作。<br/>- **隔离迁移演练**：覆盖 `deployment-prompt.md` 5 类样本、快照清理、在途门禁、`candidateFingerprint` 一致、幂等二次运行与备份回滚。 | Pass |
| Delta-Spec、iOS 原生与多端契约对齐 | 4 份 delta-spec（`im/personal-agent.md`、`gateway/personal-agent.md`、`gateway/agent-capabilities.md`、`gateway/global-agent.md`）与实现及 `im-gateway-results.ts` 1:1 对齐；原生 iOS 在本机 `Xcode 26.4.1` 独立临时模拟器执行 `NanoIMTests/CapabilitySelectionTests`（含新增 `externalCliPreservesNodeManagementOnlyForPersonalAgent()`）与 `AgentContractsTests` 共 **33/33 通过**（`TEST SUCCEEDED`，临时模拟器已销毁），GitHub Actions `iOS archive` 通过；`check:client-contracts`、`check:ios-runtime`、`check_platform_parity.py`、`test_runtime_dependency_contract.py`、`docs_check.py` 与工作区 `build`/`typecheck` 均通过。 | Aligned |

## 端对齐核对

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/Web | retained | src/IM/frontend/src/features/settings/agents/cli-main-runtime.test.tsx | Web 创建页经 `agent-draft-fields.ts` 直接消费 `@nano/product-contracts/capabilities` 中的 `filterToolsForMainRuntime` / `sanitizeStaticToolAllowlist`，已自动同步 `node_management` 且不硬编码工具白名单；本次仅因 iOS Swift 无法直接导入 TS 而在 `AgentModels.swift` 同步镜像集合。 |
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | Web 配置页同样经 `agent-draft-fields.ts` 与 `capability-editor.tsx` 直接消费 `@nano/product-contracts/capabilities` 及 Gateway 能力目录，自动呈现与保存 PA 专属 `node_management` 开关并对普通 Agent 保持不可见，无需新增 Web 前端代码改动。 |

## 问题与关闭

1. **传输层 `request_id` 与 `set_enabled` 业务幂等键碰撞（实施期自检发现并关闭）**：`PersonalAssistant.request()` / `WebRelayConnection.request()` 会覆盖顶层 `payload.request_id` 为传输关联 UUID。已将 `pa.agent.management(set_enabled)` 的业务幂等键独立为网关线字段 `lifecycle_request_id`（模型侧仍传可选 `request_id`，缺省补 `pa-lifecycle:${call.callId}`），结果与 `unknown` 兜底均回传 `request_id`，并同步更新 `design.md` 与单测。
2. **Delta-spec `pa.node.management(get)` 不可用字段命名不一致（独立审查 Blocking，已在 `9f8a6e65c` 关闭）**：原 `specs/im/personal-agent.md:12` 写作 `capabilities_status: "unavailable"`，而实现、Zod 契约、Skill 与测试统一使用 `runtime_error`（`{ code: "node_offline" | "node_updating" | "timeout" | "runtime_settings_unavailable", message }`，与 `agent_management(get)` 的 `catalog_error` 对称）。已修正 delta-spec 与 `design.md` 并经独立复审确认。
3. **`verification_uncertain.message` 跨轮新 `source_message_id` 提示补齐（独立审查 Non-blocking，已在 `9f8a6e65c` 关闭）**：在 `apps/im-server/src/personal-agent-management.ts` 的 `verification_uncertain.message` 中显式提醒外部 CLI / DSH 使用主人新一轮确认消息 ID 作为 `source_message_id` 重试 `force_unverified=true`，并补单测断言。
4. **损坏/截断 JSON 参数的 `env_updates` 脱敏兜底（独立审查 Non-blocking，已在 `9f8a6e65c` 关闭）**：在 `packages/personal-assistant/src/presentation.ts` 对 `typeof input.raw === 'string' && input.raw.includes('env_updates')` 脱敏为 `'[REDACTED]'`，并补单测验证。
5. **迁移演练补全 5 类样本、快照清理与在途门禁 + `reconnect` `config_operation_pending` 覆盖（独立审查 Non-blocking，已在 `9f8a6e65c` 关闭）**：扩展 `pa-settings-migration-dryrun.test.ts` 与 `personal-agent-lifecycle-reconnect.test.ts` 完整覆盖并跑通。
6. **内置 PA Skill 目录回归断言同步（PR #783 CI Shard 2/6 捕获并关闭）**：`packages/personal-assistant/tests/sync-builtin-skills.test.ts:31` 仍断言旧 2 项 `personal/` 清单（不含 `nano-node-management`），已同步更新并本地复跑 2/2 通过；同时补充原生 iOS `CapabilitySelectionTests.externalCliPreservesNodeManagementOnlyForPersonalAgent()` 并在 Xcode 26.4.1 跑通。
7. **同基线既有 CI 红灯核对（`origin/develop` `502acbe22` run `49760004999` 实证对照，未越界改动）**：`Documentation, parity and Python tooling` 中 `ruff format --check .`（`tests/contract/test_client_contract_parity.py`，最近改动 `b64782d63`）、`TypeScript backend tests (5/6)` 中 `apps/im-server/tests/node-connection.test.ts:77`、以及 `Frontend checks` 中 `agent-edit.test.tsx` 3 项，均经对照基线提交 `502acbe22` 对应 CI job 日志证实为完全一致的既有失败；`packages/dsh-integration/tests/approval.test.ts` 在 Ubuntu CI 正常通过。

## 流程收口

- **开放问题**：无
- **Canonical Spec 合并**：已完成（`docs/specs/im/personal-agent.md`、`docs/specs/gateway/personal-agent.md`、`docs/specs/gateway/agent-capabilities.md`、`docs/specs/gateway/global-agent.md`）
- **归档位置**：`docs/changes/archive/feat-995-pa-settings-management/`
- **关联跟踪**：保留 Issue `#770`（后续按需工具搜索）独立且未关闭；未改动生产环境或执行生产迁移。

## 整体结论

- **整体结论**：Approved
