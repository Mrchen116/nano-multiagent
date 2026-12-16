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
| `product-journey-review` | 全链路真实 HTTP + WebSocket 多节点隔离 E2E 旅程（`apps/im-server/tests/e2e/pa-settings-management-journey.test.ts`）与隔离双端副本迁移演练（`apps/im-server/tests/e2e/pa-settings-migration-dryrun.test.ts`）：端到端覆盖多节点在线/离线列表与设置页回读、离线改别名持久化、在线 `get` 实时配置、刷新引擎目录、更新后台引擎/审批模型、自定义 ACP 新增/脱敏/占用保护/删除、`set_enabled` 启停（含离线 `pending_confirmation`、`applied`、`unchanged`、`retry_stop`）、`reconnect` 验通/硬失败不可绕过/`unsupported` 归一化/`force_unverified` 跨轮确认/`busy`/`config_operation_pending`/SingleThread 拒绝、以及 `deployment-prompt.md` 5 类样本、快照清理、在途门禁、`candidateFingerprint` 一致、幂等二次运行与备份回滚。 | Pass |
| Delta-Spec 与多端契约对齐 | 4 份 delta-spec（`im/personal-agent.md`、`gateway/personal-agent.md`、`gateway/agent-capabilities.md`、`gateway/global-agent.md`）已与实现及 `im-gateway-results.ts`（含 `runtime_error`、`lifecycle_request_id`、`verification`/`can_force`）1:1 对齐；`check:client-contracts`、`check:ios-runtime`、`check_platform_parity.py`、`test_runtime_dependency_contract.py`、`test_test_naming_and_size_contract.py`、`docs_check.py` 与工作区 `build`/`typecheck`/测试均通过。 | Aligned |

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

## 流程收口

- **开放问题**：无
- **Canonical Spec 合并**：已完成（`docs/specs/im/personal-agent.md`、`docs/specs/gateway/personal-agent.md`、`docs/specs/gateway/agent-capabilities.md`、`docs/specs/gateway/global-agent.md`）
- **归档位置**：`docs/changes/archive/feat-995-pa-settings-management/`
- **关联跟踪**：保留 Issue `#770`（后续按需工具搜索）独立且未关闭；未改动生产环境或执行生产迁移。

## 整体结论

- **整体结论**：Approved
