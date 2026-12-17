# feat-995: 主 PA 承接节点管理与独立助手启停/重连 — 工具规划与技术方案

> 对应 [spec](spec.md)，基线 `origin/develop` (`502acbe22`)
> 状态：设计定稿并已获主人确认进入实施（Round 3 独立 Agent Context & Design 复审已通过，离线改名默认与实施已授权）

## Changelog

- **用户边界收紧修订（Round 3）**：
  1. 收紧只读触发语义：删除 `node_management` 与 `agent_management` 工具 description 中 `"Use list/get freely"` 类宽泛表述，明确只读仅响应当前由主人明确提出的管理查询，或为执行该主人明确管理操作所必需的目标定位与前置查询（前置查询不增加逐步请示或逐次只读审批），严禁主动巡检、后台定时/心跳/主动筹划、群旁观或外部事件轮次读取私有配置。
  2. 对齐 DSH 与外部 CLI 硬门禁：在 DSH `approval.ts`（`isExternalEventTurn || route === 'unattended'`）与外部 CLI `security-gate.ts`（`isExternalEvent || !interactive`）中，均对 `node_management` 与 `agent_management` 的**全部动作（含只读与写入）**统一 fail-closed 拦截，消除此前 DSH 在 `external_event`/`unattended` 下仍放行只读的缝隙（不扩大既有 `agent_management` 重构，仅把判断前置到只读快速放行之前）。
  3. 明确区分**硬门禁**、**消息溯源的真实保证边界**（`source_message_id` / `ownerMessage` 证明直达主人的合法消息身份与渠道，不等于机器自动校验自然语言语义授权）与**行为约束**（Tool description + 专属 Skill），不夸大机器保证，不擅自加逐次只读审批。

- **Round 1 独立设计/上下文审查修订**：
  1. 纳入 `packages/channels/src/index.ts` 与 `packages/personal-assistant/src/personal-assistant.ts` 的按请求 `timeoutMs` 覆盖，消除 `WebRelayConnection` 默认 10s `ackTimeoutMs` 截断慢 RPC（`reconnect` / `refresh_workers` / `upsert_acp_worker` / 冷启动 `get`）的问题。
  2. 精确化 `agent_management(set_enabled)` 的 `unchanged` / `applied` / `pending_confirmation` 判定、参数校验（禁止 `{ retry_stop: true, enabled: true }` 等冲突组合）、`binding.owner_user_id` 传递与离线节点支持说明。
  3. 补齐 `agent_management(reconnect)` 边界：`verify.status === 'unsupported'` 归一化 `verification_code: 'unsupported'`、`ops.serialized` 内在途配置操作检查与显式 `node_updating` 错误码、`agent_unavailable` / `runtime_verification_expired` / `recovery_failed` 映射、`force_unverified: true` 绝不绕过硬失败，以及外部 CLI 跨轮重试必须使用主人新确认消息 ID 作为 `source_message_id`。
  4. 补齐 `agent_management` 更新后工具描述（DSH & CLI）、`acp_worker` 全量对象替换说明（保留 `mode`）、`node_management` 中 `agent_count === agents.length` 与 `degraded` 时 `failure_category` 仅主人私域披露约束、`env_updates[*].value` 轨迹脱敏、`rename` 控制字符与 80 字符上限、`worker_runtimes[].source` 归一化及 M1 重生 `NativeHTTPValidation.js`。

## 现状分析

### 涉及范围

- **共享契约层（`packages/product-contracts`）**：
  - `src/capabilities.ts`：在 `externalCliSupportedTools` 与 `personalOnlyCliTools` 中纳入 `node_management`，与 `agent_creation`、`agent_management` 保持一致的外部 CLI 主运行引擎支持与主 PA 独占过滤。
  - `src/runtime-product-call.ts`：新增 `node_management` 反向产品调用契约；增量扩展 `agent_management`（新增 `set_enabled`、`reconnect` 动作参数）。
  - `src/im-gateway-inputs.ts` 与 `src/im-gateway-results.ts`：新增 `pa.node.management`（`list` / `get` / `rename` / `refresh_workers` / `update_runtime_settings` / `upsert_acp_worker` / `delete_acp_worker`）请求与紧凑结果 Zod 契约；增量扩展 `pa.agent.management`（新增 `set_enabled`、`reconnect`，并在 `list`/`get` 结果中增补 `lifecycle` 观测与版本字段）。
  - 实施后同步运行 `scripts/generate-client-contracts.ts` 刷新并核验 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` 契约产物。
- **Relay 传输层（`packages/channels`）**：
  - `src/index.ts`：`WebRelayConnection.request()` 扩展支持可选 `{ priority?: 'control' | 'normal'; timeoutMs?: number }`，在不改变既有默认 `10_000ms` 超时的前提下，允许长耗时控制类 PA RPC 按请求指定更大的确认超时，避免被 10s 提前截断为 `RelayDeliveryError('unknown')`。
- **DSH 执行集成层（`packages/dsh-integration`）**：
  - `src/personal-security.ts`：仅向 `config.personal === true` 的主 PA 根会话注册静态参数 schema 的 `node_management`，并增量更新 `agent_management` description 与 schema（增加 `set_enabled`、`reconnect`）。
  - `src/product-bridge.ts`：在反向调用边界拦截非绑定主 PA 根会话或子会话对 `node_management` 的调用。
  - `src/capabilities.ts`：将 `node_management` 纳入 `MAIN_AGENT_EXCLUSIVE_TOOLS` 与子 Agent/Worker 的 `disabled` 清单。
  - `src/global-mode.ts`：在 `paExclusiveNote` 中纳入 `node_management`。
  - `src/policy/approval.ts`：在 `isExternalEventTurn(agent) || this.route(agent, config) === 'unattended'`（覆盖 `external_event`、`schedule`、`heartbeat`、`proactive_review`、`proactive_nightly`）轮次，**先于只读快速放行**直接 fail-closed 拒绝 `node_management` 与 `agent_management` 的**全部动作（含只读 `list`/`get`/`get_role` 与全部写动作）**；在正常主人交互轮次，只读动作快速放行（`allow('owner_node_query')` / `allow('owner_agent_query')`，不增加逐次只读审批），所有写动作排除在 `alwaysAllowTools` 之外并走既有写审批链。
  - `src/evaluation/{halo,halo-runtime}.ts`：离线评测宿主工具清单同步纳入 `node_management`。
  - 轨迹/工作同步记录处对 `node_management` 参数中的 `acp_worker.env_updates[*].value` 统一脱敏为 `"[REDACTED]"`。
- **外部 CLI 主引擎层（`packages/cli-runtime`）**：
  - `src/mcp/host-gateway.ts`：仅向 `personal === true` 的主 PA 根暴露 `node_management` 与扩展后的 `agent_management`（对普通 Agent 与 Worker 隐藏），并在上报 `onToolTrace` 前对 `acp_worker.env_updates[*].value` 做 `"[REDACTED]"` 脱敏。
  - `src/mcp/security-gate.ts`：在 `effectiveTurn.isExternalEvent || !effectiveTurn.interactive`（覆盖外部事件及定时/心跳/主动筹划等无人值守轮次）统一 fail-closed 拒绝 `node_management` 与 `agent_management` 的**全部动作（含只读与写入）**；在正常交互轮次放行只读动作（不增加逐次只读审批），并强制所有写动作携带当轮 `ownerRequestRefs` 内的 `source_message_id`。
  - `src/runtime/{prompt-builder,catalog-inspector}.ts`：同步纳入 `node_management` 提示与工具目录声明。
- **PA 宿主路由与随包 Skill 层（`packages/personal-assistant` + `apps/node`）**：
  - `packages/personal-assistant/src/global-agent.ts`：校验仅绑定主 PA 根会话可调用 `node_management` 并分发到 `PersonalAssistant`。
  - `packages/personal-assistant/src/personal-assistant.ts`：扩展 `request()` 支持透传 `timeoutMs`；新增 `manageNode()`（校验本地 `toolAllowlist`、将 `node_id` 映射为 `target_node_id` 防覆盖调用者信封 `node_id`、按动作设置 `timeoutMs`、透传 `lifecycle_revision`、写动作断线返回 `{ status: 'unknown', node_id, message }`）；扩展 `manageAgent()`（将 `set_enabled`、`reconnect` 纳入写动作 `unknown` 兜底，为 `reconnect` 设置 `timeoutMs: 90_000`，在 `set_enabled` 省略 `request_id` 时使用稳定兜底 `pa-lifecycle:${call.callId}`，在 Gateway 线协议映射为 `lifecycle_request_id` 以避免与 `WebRelayConnection` 传输层 `request_id` 碰撞，并在结果与 `unknown` 兜底中回传 `request_id` 以便幂等重试）。
  - `packages/personal-assistant/src/tool-references.ts`：将 `node_management` 加入 `source_message_id` 短引用还原名单。
  - `packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md`：新增 PA 专属内置 Skill（托管于既有 `builtin-skills/personal/`，对普通 Agent 与 Worker 完全不可见）。
  - `packages/personal-assistant/assets/personal-skills/nano-agent-management/SKILL.md`：同步增补启用/停用与主引擎重连指引（含 `pending_confirmation` 如实汇报、`force_unverified` 必须使用主人新一轮确认消息 ID）。
  - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/{overview,skills-tools-memory,web-im-and-agents}.md`：同步文档说明。
  - `apps/node/src/capabilities.ts`：在 `isDefaultOnBuiltinSkill` 中将 `nano-node-management` 与 `nano-agent-management` 同口径设为 `!!agent?.personal`。
- **IM 中心服务层（`apps/im-server`）**：
  - 抽离共享节点控制 helper（供 `src/control-routes.ts` 与新 `src/personal-node-management.ts` 共用，避免 HTTP 路由与 PA 管理双份漂移）：复用节点查询、`alias` 更新、`node.workers.refresh`、`node.runtime_settings.update`、`node.acp_workers.upsert`、`node.acp_workers.delete`、以及 `node.runtime.verify` → `agent.runtime.reconnect` 编排。
  - 新增 `src/personal-node-management.ts`：承载 `PersonalNodeManagement` 领域服务，处理 `pa.node.management` 的 7 个动作。
  - 扩展 `src/personal-agent-management.ts`：在 `list`/`get` 增补 `lifecycle` 状态与版本；新增 `set_enabled`（复用 `AgentLifecycles.change`，传入 `binding.owner_user_id`）与 `reconnect`（服务端在 `ops.serialized` 内编排在途恢复校验 + `node.runtime.verify` → `agent.runtime.reconnect`，不向模型泄漏一次性 `ticket`）。
  - `src/personal-agent.ts`：在 `handle()` 中接入 `pa.node.management`（含写前与返回后双阶段复核 `authority` / `requireLifecycle` / `ownerMessage`），新建 PA 默认 `tool_allowlist` 加入 `node_management`。
  - `src/gateway.ts`：将 `pa.node.management` 写动作（`rename` / `refresh_workers` / `update_runtime_settings` / `upsert_acp_worker` / `delete_acp_worker`）与 `pa.agent.management` 新增写动作（`set_enabled` / `reconnect`）纳入 `effect` 生命周期门禁。
- **原生 iOS 客户端契约对齐（`src/IM/ios`）**：
  - `NanoIM/Features/Agents/AgentModels.swift`：在 `externalCliSupportedTools` 与个人助手专属工具过滤中同步加入 `"node_management"`，避免在 iOS 上编辑外部 CLI 主引擎的 PA 时误剥离 `node_management`。

### 既有约束与可复用能力

- **架构边界（[SPEC.md](../../../../SPEC.md)、[AGENTS.md](../../../../AGENTS.md)）**：`packages/personal-assistant` 与 `apps/im-server` 不 import DSH；节点控制通过既有 Gateway WS RPC 完成；跨包协议走 `@nano/product-contracts`。
- **既有后端能力直接复用**：
  - `nodes` 表与 `ctx.updates.view(node)`（只读更新状态）、`ctx.updates.gate(nodeId)`（升级中写门禁）、`settingsConnection`（实时连接态）；
  - `node.capabilities.resolve`（经 `readNodeCapabilitiesRaw` / `CatalogReads`）、`node.workers.refresh`、`node.runtime_settings.update`、`node.acp_workers.upsert`、`node.acp_workers.delete`（Node 端已完整实现且自带 `acp_worker_in_use_by_main_agent`、`cannot_delete_last_enabled_runtime`、`unregistered_approval_model` 防护，且 `customAcpWorkerMetadataSchema` 返回结构天然只含 `env_keys` 不回显环境变量值）；
  - `AgentLifecycles.change()`（`apps/im-server/src/agent-lifecycle.ts`，已有 `expected_revision` 乐观锁、`request_id` 幂等、停用冻结任务/中断消息、异步确认状态机 `stopping`/`disabled`/`stop_unconfirmed` 与 `retry`）；
  - `node.runtime.verify` + `agent.runtime.reconnect`（`apps/node/src/runtime-verification.ts` + `apps/node/src/main.ts`，已有一套 90 秒一次性试答验证与 `agent_busy` 非中断保护）。
- **无冗余启动迁移（[docs/changes/README.md](../../README.md#一次性部署提示词)）**：老 PA 存量 `tool_allowlist` 补齐沿用 `feat-925` 的停服双端原子迁移 `deployment-prompt.md`，不写产品启动期兼容代码。

## 工具规划与架构总览

### 核心规划原则（回应用户“做好工具规划，不要零零散散，让 Agent 好理解、好调用”）

主 PA 的平台管理面按**稳定资源对象域**收敛，不按零散动词平铺，也不合并成无边界超级工具：

| 主 PA 管理工具 | 负责对象域 | 与配置页对应 | 配套 PA 专属 Skill | 本次变化 |
|---|---|---|---|---|
| `node_management` | 主人名下**电脑 / 节点**的在线态、版本、报错、所载助手、可用更新（只读）与节点级运行配置 | `/settings/nodes` | `nano-node-management`（新建） | **新增（本次唯一新增常驻工具）** |
| `agent_management` | 主人名下**其他已有独立 Agent** 的状态、配置、`ROLE.md`、**启停与主引擎重连** | `/settings/agents/:id` | `nano-agent-management`（更新） | **增量补齐 2 个动作，不重写既有 5 个动作** |
| `agent_creation` | 新建持久化独立 Agent | `/settings/agents/new` | `nano-agent-creation`（不变） | 保持不变 |
| `personal_sources` | PA 自身聊天观察来源排除 | PA 设置来源区 | 内置规则 | 保持不变 |

### 备选方案对照与取舍

| 方案 | 工具数量与边界 | 为什么选 / 不选 |
|---|---|---|
| **方案 1（采用）：按资源对象域收敛为 `node_management`（新增 1 个）+ `agent_management`（增量扩展）** | 新增仅 1 个常驻工具；2 个管理域共享统一心智（`list` → `get` → 写动作；只读免来源 ID，写入必带 `source_message_id`） | **选中**：对象界限与产品页面 1:1 对齐，零重叠；不破坏现有 `agent_management`；常驻 token 增量仅 1 个静态 schema；详细指引下沉至按需加载的专属 Skill；未来接 [Issue #770](https://github.com/Mrchen116/nano-multiagent/issues/770) 按域懒加载时无需改名拆工具；PA 设置页可独立开关“节点管理”与“助手管理”。代价：单工具内用 `action` 区分动作，需靠清晰的 action 命名、参数注释与结构化报错消除误填。 |
| 方案 2：合并为 1 个超级工具（如 `settings_management`） | 14+ 个动作混在一个 schema 中 | **拒绝**：违背“不重写现有 `agent_management`”；`node_id`/`agent_id`/配置项混杂显著增加参数误填率；丧失节点与助手的独立工具开关；破坏既有测试与外部 CLI 契约。 |
| 方案 3：按动作拆成 8–10 个扁平工具（`list_nodes`、`rename_node`、`refresh_workers`、`upsert_acp_worker`、`delete_acp_worker`、`enable_agent`、`disable_agent`、`reconnect_agent`…） | 8–10 个独立常驻工具 | **拒绝**：违背“不要零零散散”；常驻 schema 数量膨胀 4–5 倍，增加误选与首轮 token 消耗，并放大 DSH/CLI/审批/设置页维护面。 |

### 三大承诺场景的工具路径检验

1. **场景一：「查哪台电脑离线」（单步直达，零猜测）**
   - 路径：`node_management(action="list")`
   - 返回直接包含每台电脑的 `node_id`、`display_name`、`status`（`online` / `offline` / `degraded`）、`connected`、`version`、`last_heartbeat_at`、`last_error`、`agent_count`（等于过滤后的 `agents.length`）、`agents`（所载助手摘要，若 `presence === 'degraded'` 附 `failure_category`，遵循仅主人私域披露规则）、`update`（只读可用更新）与 `urls.settings`。
   - 效果：1 次只读调用即可同时回答“哪台离线、有没有报错、版本号、是否有更新、上面跑着哪些助手”，无需先查 Agent 再反推节点。
2. **场景二：「改指定电脑的别名」（先定位消歧，再安全写入）**
   - 路径：`node_management(action="list")`（若本轮尚未获知 `node_id`；按别名/主机名定位唯一目标，重名或缺失则先澄清）→ `node_management(action="rename", node_id, alias, source_message_id)`
   - 离线与边界决策（见关键决策 #2）：`alias` 去除首尾空白后须非空、不含 `[\r\n\0]` 且长度 `<= 80` 字符；因 `alias` 仅存在 IM 数据库，允许对离线电脑改别名，同时在返回值中诚实回传该电脑当前 `status` 与 `connected`。
3. **场景三：「重连指定 Agent」（隐藏底层验证票据，保护忙碌任务与真实试答）**
   - 路径：`agent_management(action="list")`（必要时 `get` 核对 `work_mode="global"`、`lifecycle.desired="enabled"` 与电脑在线态）→ `agent_management(action="reconnect", agent_id, source_message_id)`
   - 服务端内部在 `ops.serialized(targetAgentId)` 内先处理在途配置操作检查，再编排 `node.runtime.verify` → `agent.runtime.reconnect`（Relay 确认超时设为 `90_000ms` 覆盖 30s/40s 验证 + 45s 重连）：
     - 试答成功并重连完成 → `status: "reconnected"`（说明已重置主执行连接，下次工作按需建立）；
     - 试答明确失败（`auth_failed` / `model_not_found` / `network_unreachable` / `quota_or_rate_limited` / `connection_failed` / `empty_response`）→ `status: "verification_failed"` + `verification_code` + 下一步建议，**不执行重连**（即使传 `force_unverified: true` 也绝不绕过）；
     - 试答超时或引擎不支持标准验证（`timeout` / `unsupported`，注意当 `verify.status === 'unsupported'` 时服务端强制归一化 `verification_code: 'unsupported'`）→ `status: "verification_uncertain"` + `verification_code`，**不自动强行重连**，由 PA 提示风险并待主人显式同意后，以**主人新的确认消息 ID 作为 `source_message_id`** 并传 `force_unverified: true` 重试；
     - 目标正忙 → `status: "busy"`（`code: "agent_busy"`）；重连执行异常（`recovery_failed` / `runtime_verification_expired` / `agent_unavailable`）→ 返回 `status: "failed"` 及对应 `code` 与下一步建议；目标为 `single_thread`、已停用、电脑离线或升级中 → 返回明确错误码与设置页链接。

### 系统数据流

```mermaid
flowchart LR
  subgraph MainPA["主 PA 根会话 (DSH 或外部 CLI 主引擎)"]
    NodeTool["node_management<br/>(list/get/rename/refresh/runtime/acp)"]
    AgentTool["agent_management<br/>(原有 5 动作 + set_enabled/reconnect)"]
    Skills["PA 专属 Skills<br/>nano-node-management<br/>nano-agent-management"]
    Gate["审批与安全门禁<br/>后台/定时/外部事件: 读写统一拦截<br/>交互轮次: 只读免逐次审, 写验来源"]
    NodeTool --> Gate
    AgentTool --> Gate
  end

  subgraph Host["PA 宿主 (packages/personal-assistant + channels)"]
    Ref["ToolReferences<br/>还原 source_message_id 短引用"]
    PAHost["PersonalAssistant<br/>manageNode / manageAgent<br/>toolAllowlist + 按动作 timeoutMs + unknown 兜底"]
    Gate --> Ref --> PAHost
  end

  subgraph IM["IM Server (apps/im-server)"]
    GW["Gateway WS<br/>effect + lifecycle_revision 门禁"]
    PNM["PersonalNodeManagement<br/>共享节点控制 helper"]
    PAM["PersonalAgentManagement<br/>复用 AgentLifecycles + verify→reconnect"]
    GW --> PNM
    GW --> PAM
  end

  subgraph Target["目标在线电脑 (apps/node)"]
    NodeRPC["node.capabilities.resolve<br/>node.workers.refresh<br/>node.runtime_settings.update<br/>node.acp_workers.upsert/delete<br/>node.runtime.verify / agent.runtime.reconnect<br/>agent.lifecycle.apply"]
  end

  PAHost -- "pa.node.management (timeoutMs)" --> GW
  PAHost -- "pa.agent.management (timeoutMs)" --> GW
  PNM --> NodeRPC
  PAM --> NodeRPC
```

## 关键决策

### 1. 节点管理独立建域 `node_management` + `nano-node-management`，独立助手启停/重连原地补齐进 `agent_management`
- **理由**：与产品信息架构（`/settings/nodes` vs `/settings/agents`）完全同构，不重写已有 `agent_management`，同时把常驻工具增量压到最小（仅 +1）。
- **协同与边界**：`node_management(list/get)` 附带该节点上的过滤后非 stale/非删除中 `agents` 摘要（`agent_count` 严格等于 `agents.length`，每项含 `agent_id`、`display_name`、`is_personal`、`presence`、`failure_category?`［仅 `degraded` 时提供］、`lifecycle_desired`），模型查电脑时一眼看到挂了哪些助手，需要修改/启停/重连其中某个非 PA 助手时可直接拿到 `agent_id` 切到 `agent_management`，无需来回反查。

### 2. `node_management(action="rename")` 允许修改离线电脑别名并做严格格式校验，其余 4 个节点写动作严格要求在线且未升级
- **理由**：`nodes.alias` 仅存在于 IM 数据库（保留既有 `relay_enabled` / `reporting_enabled` 不变），不向节点发 RPC；用户刚查到某台电脑离线时（如“把离线那台旧 Mac 改名叫备机”），直接完成改名体验最自然，且返回值如实附带当前 `status` 与 `connected` 不误导状态。`alias` 经 trim 后必须非空、不含 `[\r\n\0]` 且长度 `<= 80` 字符（非法返回 `422 invalid_alias`）。与之相对，`refresh_workers`、`update_runtime_settings`、`upsert_acp_worker`、`delete_acp_worker` 均须在目标节点落盘或探测，严格复用 `updates.gate(nodeId)`（升级中返回 `409 node_updating`）与 `settingsConnection`（离线返回 `503 node_offline`）。
- **说明**：Web 电脑详情页当前离线时会禁用改名按钮；本决策作为显式差异在汇报中向用户标明（若用户希望与 Web 按钮一致改为离线禁改，仅需在 `rename` 前加在线与升级门禁即可）。

### 3. 长耗时 PA 控制 RPC 在 `WebRelayConnection` 支持按请求 `timeoutMs` 覆盖
- **理由**：现有 `WebRelayConnection.request()` 固定 10s `ackTimeoutMs`，而 IM 内部对节点 RPC 的真实截止时间远大于 10s（`node.runtime.verify` 30s/40s + `agent.runtime.reconnect` 45s；`node.workers.refresh` / `node.acp_workers.upsert` 60s；冷 `node.capabilities.resolve` 29s+；`node.runtime_settings.update` / `node.acp_workers.delete` 15s）。若不按请求提高 Relay 确认超时，慢操作每次都会在 10s 提前断成 `unknown`，导致 `verification_uncertain`（30s 超时触发）永远无法到达模型。
- **具体超时配置**（严格大于 IM 内部超时，保留默认 10s 给普通 RPC）：
  - `pa.agent.management(reconnect)`：`90_000ms`
  - `pa.node.management(refresh_workers | upsert_acp_worker)`：`70_000ms`
  - `pa.node.management(get | update_runtime_settings | delete_acp_worker)`：`35_000ms`（Windows 受管环境冷目录探测若超限可沿用既有 `inspectionTimeouts` 口径）
  - 其余轻量动作（`list` / `rename` / `set_enabled`）：维持默认 `10_000ms`。

### 4. `agent_management(action="reconnect")` 由 IM 服务端原子编排「在途核查 → 真实试答验证 → 重连」，不暴露原始票据
- **理由**：底层 `agent.runtime.reconnect` 强制消费 `node.runtime.verify` 签发的 90 秒一次性 `ticket`。由 IM 服务端在 `ops.serialized(targetAgentId)` 内串行编排，避免与并发 `update` 竞争且不向模型泄漏原始 `verification_id` / `ticket`：
  1. **前置校验与双阶段复核**：进入队列前与每次异步等待返回后均复核 `admitWrite()`、目标归属、非 PA、`!profile.is_stale`、非删除中；显式检查：
     - `profile.work_mode !== 'global'` → `409 { code: 'single_thread_reconnect_unsupported' }`
     - `lifecycle.desired !== 'enabled'` → `409 { code: 'agent_unavailable' }`
     - `ctx.updates?.gate(profile.node_id)` → `409 { code: 'node_updating' }`（先于 `requireSettingsNodeOnline`，确保返回结构化错误码）
     - 离线 → `503 { code: 'agent_node_offline' }`
     - 若存在未完成 `activeConfigOperation(ctx.db, targetAgentId, ownerId)`，先尝试 `ops.recover(targetAgentId, ownerId)`；仍未完结则拒绝并返回 `409 { code: 'config_operation_pending' }`，防止 IM 已存配置与节点当前生效路由漂移导致 `verification.consume()` 失败。
  2. **试答验证（复用 `node.runtime.verify`）**：使用目标助手已保存的 `main_runtime`、`default_model`、`reasoning_effort` 发起验证（绝不修改配置）：
     - `verify.status === 'failed'` → **无论 `force_unverified` 是否为 `true`，一律拒绝重连**，返回 `{ status: 'verification_failed', agent_id, verification_code: verify.code ?? 'connection_failed', message, urls }`；
     - `verify.status === 'timeout' || verify.status === 'unsupported'` → 强制归一化 `verificationCode = verify.status === 'unsupported' ? 'unsupported' : 'timeout'`（修正 Node 端对 `unsupported` 返回 `connection_failed` 的字段偏差）；若 `force_unverified !== true`，拒绝重连并返回 `{ status: 'verification_uncertain', agent_id, verification_code: verificationCode, message, urls }`，明确说明需要主人显式同意后使用**主人新确认消息 ID 作为 `source_message_id`** 并传 `force_unverified: true` 重试；
     - `verify.status === 'verified'`（或 `timeout`/`unsupported` 且 `force_unverified === true` 且拿到 `verify.ticket`）→ 再次复核 `admitWrite()`、在线态与生命周期版本，然后调用 `agent.runtime.reconnect({ agent_id, lifecycle_revision: state.revision, runtime_verification: { ticket: verify.ticket, ...(verify.status !== 'verified' ? { allow_unverified: true } : {}) } })`。
  3. **重连结果完整映射**：
     - `{ ok: true }` → `{ status: 'reconnected', agent_id, main_runtime, verification: verify.status === 'verified' ? 'verified' : 'forced_unverified', message, urls }`
     - `{ ok: false, message: 'agent_busy' }` → `{ status: 'busy', code: 'agent_busy', agent_id, message, urls }`
     - `{ ok: false, message: 'agent_unavailable' | 'runtime_verification_expired' | 'recovery_failed' }` → `{ status: 'failed', code: result.message, agent_id, message, urls }`（附明确下一步指引，如稍后重试或检查设置页）。

### 5. `agent_management(action="set_enabled")` 完整复用 `AgentLifecycles.change` 的乐观锁、幂等键与离线异步语义
- **理由**：启用/停用助手涉及任务冻结、消息中断与跨进程确认，必须复用 `AgentLifecycles.change(targetAgentId, binding.owner_user_id, input, retry)`（注意传真实主人账号 `binding.owner_user_id` 而非 `owner_id` 供审计与任务冻结记录）：
  - **严格参数校验**：
    - `retry_stop === true` 且 `enabled === true` → `422 invalid_lifecycle_change`；
    - `retry_stop !== true` 时必须同时提供布尔值 `enabled` 与正整数 `expected_lifecycle_revision`；
    - `retry_stop === true` 时仅允许目标当前处于 `desired === 'disabled' && observed === 'stop_unconfirmed'`（非此状态返回 `409 retry_stop_not_applicable`，避免把已停稳的助手误发重试）。
  - **精确状态判定（处理幂等重放与半途异步态）**：
    - 调用 `change()` 前在同一事务或紧邻前置读中检查当前 `before = lifecycle(db, targetAgentId)` 及 `prior = agent_lifecycle_requests(agent_id, request_id)`；
    - 若 `!retryStop && !prior && before.desired === targetDesired && before.observed === targetDesired && before.applied_revision === before.revision` → 返回 `status: 'unchanged'`；
    - 否则执行 `change()` 后，若 `saved.applied_revision === saved.revision && saved.observed === saved.desired` → 返回 `status: 'applied'`；否则（含节点离线时下发 `stopping`/`enabling`，或异步确认中、或 `stop_unconfirmed`）→ 返回 `status: 'pending_confirmation'`（附明确提示，绝不谎报已停稳/已就绪）。
  - **离线支持**：与 Web/iOS 生命周期契约一致，目标电脑离线时仍允许提交 `set_enabled`（IM 立即持久化意图并冻结受管任务/拦截后续派送，返回 `pending_confirmation`，待电脑重连后同步应用）。
  - **幂等键兜底**：`request_id` 为可选参数，模型省略时由 `PersonalAssistant.manageAgent()` 补填 `pa-lifecycle:${call.callId}`，并在 `RelayDeliveryError(unknown)` 兜底结果中回传该 `request_id`。

### 6. 自定义 ACP 引擎的全量对象替换提示与环境变量脱敏边界
- **理由**：
  - Node 端 `apps/node/src/configuration.ts` 保存 `upsert_acp_worker` 时按完整对象写入 `display_name`/`command`/`args`/`mode`（省略 `mode` 会清空已有 `mode`），仅 `env_updates` 省略时保留既有环境变量。因此在参数 description 与 `nano-node-management` Skill 中明确要求：编辑已有自定义 ACP 引擎前必须先调用 `get` 读取完整现有配置并原样保留不想改动的 `display_name`/`command`/`args`/`mode`。
  - 返回结构严格复用 `customAcpWorkerMetadataSchema`（仅含 `env_keys: string[]`，绝不回显值）；同时在 DSH 轨迹/工作同步与外部 CLI `host-gateway` `onToolTrace` 中对 `acp_worker.env_updates[*].value` 统一脱敏为 `"[REDACTED]"`，错误详情亦不回显任何环境变量值；Skill 明确引导涉及 API Key/Token 等密钥型环境变量时提醒主人前往 `/settings/nodes` 填写。

### 7. 安全与触发边界分层（明确区分硬门禁、消息溯源保证与行为约束，不夸大机器保证）

为落实“仅在主人明确要求时才可调用（含只读查询与写操作）”，同时不引入繁琐的逐次只读审批弹窗、不扩大现有 `agent_management` 重构，方案严格区分以下三层及其**真实保证边界**：

| 层级 | 实施落点 | 真实保证范围 | 明确边界（不宣称能做到什么） |
|---|---|---|---|
| **硬门禁 1：身份与开关隔离** | DSH `personal-security`/`ToolSelection`/`product-bridge`、CLI `host-gateway`、PA 宿主 `toolAllowlist`、IM 服务端 `tool_allowlist` 与归属守卫 | 普通 Agent、子 Agent、Worker 零可见零调用；关闭设置页开关后宿主与服务端双重拒调（`403 node_management_disabled` / `agent_management_disabled`）；只能读写主人名下未吊销节点与非 PA 独立 Agent。 | 不判定交互轮次内主人自然语言的语义意图。 |
| **硬门禁 2：后台 / 定时 / 外部事件全动作拦截** | DSH `approval.ts`（`isExternalEventTurn \|\| route === 'unattended'` 前置于只读放行）；CLI `security-gate.ts`（`isExternalEvent \|\| !interactive`）；Gateway `effect` 生命周期门禁 | `external_event`、`schedule`、`heartbeat`、`proactive_review`、`proactive_nightly` 等无人值守与外部事件轮次下，**`node_management` 与 `agent_management` 的只读与写入动作均 fail-closed 拦截**，杜绝后台巡检或外部事件驱动读取私有配置。 | 不拦截正常真人消息交互轮次（如非主人私聊或主人普通闲聊）中的只读调用；前置定位查询不增加逐次只读审批。 |
| **硬门禁 3：写操作消息身份与渠道溯源** | DSH 排除 `alwaysAllowTools` + 既有写审批；CLI `security-gate` 校验当轮 `ownerRequestRefs`；IM 双阶段复核 `authority`/`requireLifecycle`/`ownerMessage(source_message_id)` | 机器证明存在一条主人本人直接发给 PA 的合法消息（非旁观群、非他人、非 PA 代发、绑定有效、来源未排除/仍可读），并防止异步排队期解绑/换代竞态。 | **消息身份校验仅证明发信人与渠道溯源，不等于机器自动校验主人自然语言原话的语义确实授权了本次具体写参数。** |
| **行为约束 + 对外披露兜底** | `node_management` / `agent_management` 工具 description、`nano-node-management` / `nano-agent-management` Skill、PA 既有独立对外披露审核 | 约束模型：只读仅用于响应主人当前明确提出的管理查询，或为执行该主人明确管理操作做必需定位/前置读取（无需逐步请示）；绝不主动巡检、绝不在群旁观或非主人对话中查询或泄露私有配置；每个写动作须与主人明确要求一一对应；对外消息受既有披露审核兜底。 | 依赖模型遵守上下文指令与对外披露审核，属于行为层与出站层约束而非交互只读硬锁。 |

- **老 PA 升级**：新建 PA 默认启用 `node_management`；存量激活且启用 `agent_management` 的 PA 通过 [deployment-prompt.md](deployment-prompt.md) 停服双端原子迁移补齐，不写启动期兼容代码。

## 接口与数据流

### 1. 新增工具 `node_management`（DSH `personal-security.ts` 与外部 CLI `host-gateway.ts` 同口径）

- **工具 description（自带未读 Skill 时的最小防错兜底）**：
  > Main PA only: list, inspect, or perform routine configuration on your owner’s computers/nodes (status, version, errors, hosted agents, read-only update availability, alias rename, worker runtime refresh, allowed background worker runtimes, tool approval model, and custom ACP workers). Never triggers or cancels node online updates/reboots, never binds/revokes nodes, and never touches model API keys or passwords. Load `nano-node-management` when available. Call `list`/`get` ONLY to answer an explicit management query from the owner or as a prerequisite lookup (`node_id`, live runtimes/models) strictly needed to carry out the owner’s explicit management request—never patrol proactively or query private node state during background, scheduled, heartbeat, external-event, group-observation, or non-owner turns. Prerequisite lookups need no extra confirmation; every write action requires explicit owner authorization plus `source_message_id` from the owner’s direct request. Clarify if the target computer is ambiguous. `upsert_acp_worker` replaces `display_name`/`command`/`args`/`mode` as a complete definition (load via `get` and preserve `mode` when editing; omit `env_updates` to keep existing env vars). Never ask for or echo secrets in `env_updates`; direct the owner to `/settings/nodes` for sensitive credentials or node updates. Report node errors and degraded agent `failure_category` only in owner-only chats.

```ts
// node_management 静态参数 Schema（不随节点数变化，保持 Prompt Cache 前缀稳定）
{
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: [
        'list',
        'get',
        'rename',
        'refresh_workers',
        'update_runtime_settings',
        'upsert_acp_worker',
        'delete_acp_worker',
      ],
    },
    node_id: {
      type: 'string',
      description: 'Target owned computer node_id from list. Required for all actions except list.',
    },
    source_message_id: {
      type: 'string',
      description: 'Original direct owner message ID authorizing the change. Required for rename, refresh_workers, update_runtime_settings, upsert_acp_worker, delete_acp_worker.',
    },
    alias: {
      type: 'string',
      description: 'New non-empty single-line display alias (max 80 chars, no control characters). Required for rename.',
    },
    worker_runtimes: {
      type: 'array',
      items: { type: 'string' },
      minItems: 1,
      description: 'For update_runtime_settings: complete non-empty list of enabled background worker runtimes (e.g. ["dsh", "codex", "acp:my-agent"]). Omit to keep current list unchanged.',
    },
    tool_approval_model: {
      anyOf: [{ type: 'string' }, { type: 'null' }],
      description: 'For update_runtime_settings: registered model ID from get for node tool approval, or null to follow default. Omit to keep unchanged.',
    },
    runtime_id: {
      type: 'string',
      description: 'Custom ACP runtime identifier matching acp:<slug>. Required for upsert_acp_worker and delete_acp_worker.',
    },
    acp_worker: {
      type: 'object',
      description: 'For upsert_acp_worker: complete launch definition (display_name, command, args, and mode are replaced as a full object—load via get and preserve mode when editing; omit env_updates to keep existing env vars, or pass [{key, value}] with value=null to delete a key; avoid secret tokens in chat).',
      properties: {
        display_name: { type: 'string' },
        command: { type: 'string' },
        args: { type: 'array', items: { type: 'string' } },
        mode: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        env_updates: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              key: { type: 'string' },
              value: { anyOf: [{ type: 'string' }, { type: 'null' }] },
            },
            required: ['key', 'value'],
            additionalProperties: false,
          },
        },
        enable: { type: 'boolean' },
      },
      required: ['display_name', 'command', 'args'],
      additionalProperties: false,
    },
  },
  required: ['action'],
  additionalProperties: false,
}
```

### 2. 增量扩展工具 `agent_management`（DSH `personal-security.ts` 与外部 CLI `host-gateway.ts` 同口径）

- **更新后工具 description（在原有说明基础上增量补齐 `set_enabled` 与 `reconnect` 最小兜底，并收紧只读触发口径）**：
  > Main PA only: list, inspect, update configuration/`ROLE.md`, enable/disable (`set_enabled`), or reconnect the main runtime (`reconnect`) of your owner’s other persistent Agents (never modifies the PA itself, never deletes, migrates nodes, or changes `workspace_root`/`work_mode`). Load `nano-agent-management` when available. Call `list`/`get`/`get_role` ONLY to answer an explicit management query from the owner or as a prerequisite lookup (target `agent_id`, `workspace_root`, current version, capabilities, or lifecycle revision) strictly needed to carry out the owner’s explicit request (including referencing an existing Agent during `agent_creation`)—never patrol proactively or inspect private Agent state during background, scheduled, heartbeat, external-event, group-observation, or non-owner turns. Prerequisite lookups need no extra confirmation; every write action (`update`, `update_role`, `set_enabled`, `reconnect`) requires explicit owner authorization plus `source_message_id` from the owner’s direct request (and on a second-turn retry such as `force_unverified: true`, use the owner’s new confirmation message ID). For `set_enabled`, call `get` first to read `lifecycle.revision` (`expected_lifecycle_revision`) and report `pending_confirmation` honestly instead of claiming completion; disabling freezes active tasks and interrupts running messages. `reconnect` applies only to enabled Global Agents on online computers and verifies the saved runtime first; never set `force_unverified: true` unless a prior call returned `verification_uncertain` and the owner explicitly accepted the risk. Keep existing `skills` denylist, Feature dependency, and owner-only `presence`/`failure_category` reporting rules.

- `action` 枚举扩展为：`['list', 'get', 'update', 'get_role', 'update_role', 'set_enabled', 'reconnect']`
- 新增参数（均为可选，不改变既有 5 个动作的任何字段语义）：
  - `enabled`: `boolean`（`set_enabled` 在非 `retry_stop` 时必填）
  - `expected_lifecycle_revision`: `integer >= 1`（`set_enabled` 在非 `retry_stop` 时必填，来自 `get` 的 `lifecycle.revision`）
  - `request_id`: `string`（`set_enabled` 可选幂等键，省略时由 PA 宿主自动生成稳定值 `pa-lifecycle:${call.callId}`）
  - `retry_stop`: `boolean`（`set_enabled` 可选；仅当目标处于 `observed === 'stop_unconfirmed'` 时重发停用命令，不可与 `enabled: true` 同传）
  - `force_unverified`: `boolean`（`reconnect` 可选，默认 `false`；仅在上一轮返回 `verification_uncertain` 且主人明确同意带风险重连时设为 `true`，且必须传入主人新一轮确认消息 ID 作为 `source_message_id`；绝不绕过 `verification_failed`）

### 3. 紧凑模型返回投影（`packages/product-contracts/src/im-gateway-results.ts`）

- **`pa.node.management` 返回**：
  - `list`：`{ nodes: Array<{ node_id, display_name, alias, node_name, status, connected, version, last_heartbeat_at, last_error, agent_count, agents: Array<{ agent_id, display_name, is_personal, presence, failure_category?, lifecycle_desired }>, update: { available, current_version, target_version, installation, in_progress, reason } | null }>, urls: { settings } }`
    - `agent_count` 严格等于过滤后的 `agents.length`；`failure_category` 仅在 `presence === 'degraded'` 时附带（复用 `managedPresence` 口径，离线时不输出）。
  - `get`：`{ node: <同 list 单项>, runtime_settings?: { enabled_worker_runtimes: string[], tool_approval_model: string | null, registered_models: Array<{ name, display_name?, provider }>, worker_runtimes: Array<{ runtime, display_name?, source: 'builtin' | 'custom_acp', enabled, available, ready_for_main?, unready_reason?, model_probe_status, default_model, models: Array<{ id, display_name?, is_default? }>, acp?: { command, args, mode?, env_keys } }> }, runtime_error: { code: 'node_offline' | 'node_updating' | 'timeout' | 'runtime_settings_unavailable', message } | null, urls: { settings } }`
    - `worker_runtimes[].source` 统一归一化为 `item.source ?? (isCustomAcpWorkerRuntime(item.runtime) ? 'custom_acp' : 'builtin')`。
  - `rename`：`{ status: 'updated', node: <同 list 单项>, urls: { settings } }`
  - `refresh_workers`：`{ status: 'refreshed', node_id, enabled_worker_runtimes, worker_runtimes: <同 get 紧凑列表>, urls: { settings } }`
  - `update_runtime_settings`：`{ status: 'updated', node_id, enabled_worker_runtimes, tool_approval_model, urls: { settings } }`
  - `upsert_acp_worker`：`{ status: 'saved', node_id, runtime_id, enabled_worker_runtimes, worker: <紧凑条目，含 env_keys 不含值>, urls: { settings } }`
  - `delete_acp_worker`：`{ status: 'deleted', node_id, runtime_id, enabled_worker_runtimes, urls: { settings } }`
- **`pa.agent.management` 增量返回**：
  - `list` 每项增量追加 `lifecycle_observed`；`get` 增量追加 `lifecycle: { desired, observed, revision, applied_revision, error_code }`。
  - `set_enabled`：`{ status: 'applied' | 'pending_confirmation' | 'unchanged', agent_id, request_id, lifecycle: { desired, observed, revision, applied_revision, error_code }, urls: { settings, chat? } }`
  - `reconnect`：`{ status: 'reconnected' | 'verification_failed' | 'verification_uncertain' | 'busy' | 'failed', agent_id, main_runtime, verification?: 'verified' | 'forced_unverified', verification_code?, can_force?: boolean, code?, message, urls: { settings, chat? } }`

### 4. Agent Context 影响分析

按 [Nano Agent Context Engineering](../../../development/agent-context-engineering.md) 逐项核对：

- **Consumer**：仅绑定主 PA 的根会话（DSH 主引擎与外部 CLI 主引擎一致）。普通 Global/SingleThread Agent、内部子 Agent 与所有 Worker 均完全不可见 `node_management`、扩展后的 `agent_management` 与 `nano-node-management`/`nano-agent-management` Skill。
- **常驻面与 Prompt Cache**：
  - 主 PA 根会话常驻面仅增加 **1 个静态 schema 工具 `node_management`** 与 **1 行 `builtin-skills/personal/` Skill 索引 `nano-node-management`**（以及 `agent_management` schema 增量 2 个动作字段与 `paExclusiveNote` 追加 `node_management`）。
  - Schema 完全静态，不随节点数或助手数动态拼装，**不破坏既有 Prompt Cache 前缀**。
- **按需披露面**：
  - 操作细节、歧义澄清节奏、自定义 ACP 全量替换与避敏指引、异步停用与重连跨轮确认消息 ID 规则、仅主人私域披露 `degraded`/`failure_category` 口径全部下沉在按需加载的 `nano-node-management/SKILL.md` 与更新后的 `nano-agent-management/SKILL.md` 中；两个工具的 description 均自带不读 Skill 时的最小防错兜底。
  - `list` 仅返回节点摘要与所载助手轻量列表，不灌入全量引擎模型数组；`get` 对 `worker_runtimes` 与 `registered_models` 去除了前端国际化标签与底层路径噪声，严禁透出环境变量值。
- **反例防范**：
  - 避免“读了 Skill 后设置页关了工具仍绕过”：关闭 `node_management` 后 DSH `ToolSelection` / CLI `host-gateway` 移出工具，PA 宿主与 IM 服务端双重拒调。
  - 避免“把 `pending_confirmation`、`verification_uncertain` 或 `failed` 误报为成功”：返回状态字段显式区分，不在笼统成功态下掩盖未确认或失败语义。
  - 避免“外部 CLI 第二轮 `force_unverified: true` 误用旧轮 `source_message_id` 触发 `security-gate` 拒放”：在 `force_unverified` schema 说明、`verification_uncertain.message` 及 `nano-agent-management/SKILL.md` 三处显式指明传入主人新的确认消息 ID。
  - 避免“主动巡检或在后台/定时/外部事件/旁观/非主人对话中读取私有配置”：DSH `approval.ts` 与 CLI `security-gate.ts` 对 `external_event` 与 `unattended`（定时/心跳/主动筹划）轮次统一硬拦截**全部读写动作**；交互轮次通过移除 `"Use list/get freely"`、在工具 description 与 `nano-node-management`/`nano-agent-management` 明确“仅响应主人明确管理查询或必需前置查询、严禁主动巡检与非主人泄露”落实行为约束，并由既有对外披露审核兜底；同时不擅自增加逐次只读审批弹窗。
  - 避免“误将 `source_message_id` 当成自然语言语义审批”：设计、Skill 与审查明确区分消息身份/渠道溯源硬校验与自然语言授权的行为约束，防止后续实现或评审错误高估机器保证。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| `Web` | `shared` | PA 设置页工具目录自动消费 Gateway 上报的 `node_management` 支持独立开关；`/settings/nodes` 与 `/settings/agents/:id` 复用既有读接口，PA 写入后页面回读一致；无需新增专用 Web UI 控件。 |
| `Desktop (macOS)` | `shared` | 复用 Web 主界面与本机 Node 节点能力；本机 Node 搭载 `node_management` 工具与 `nano-node-management` Skill，无桌面外壳专改。 |
| `Desktop (Windows)` | `shared` | 同 Desktop (macOS)，复用 Web 主界面与本机 Node 节点能力，无平台专有路径或 IPC 改动。 |
| `iOS` | `native-sync` | 同步更新 `src/IM/ios/NanoIM/Features/Agents/AgentModels.swift` 中的 `externalCliSupportedTools` 与个人助手专属工具过滤（加入 `"node_management"`），并按需同步 `NativeHTTPValidation.js` 契约产物，确保原生 iOS 编辑外部 CLI 主引擎的 PA 时保留 `node_management` 开关且不误露给普通 Agent；验证原生 Swift 测试与模型过滤逻辑。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 承载 `apps/node`（`capabilities.ts`）、`packages/channels`（按请求 `timeoutMs`）、`packages/dsh-integration`（工具注册/审批/隔离/脱敏/评测）、`packages/cli-runtime`（外部 CLI MCP 桥接/脱敏/安全门禁）、`packages/personal-assistant`（宿主路由/短引用/`personal-skills` 同步），在三系统统一走单测与隔离集成验证。 |

## 契约层增量 (delta-spec)

- **`docs/specs/im/personal-agent.md`**：新增「PA 查看与管理主人名下电脑日常配置」Requirement，并扩展「PA 查看与修改主人名下其他独立 Agent」覆盖启用/停用与主引擎重连。详见 [`specs/im/personal-agent.md`](specs/im/personal-agent.md)。
- **`docs/specs/gateway/personal-agent.md`**：新增主 PA 节点管理与独立 Agent 启停/重连的模型工具、Skill 引导、不放宽授权与 DSH/外部 CLI 一致约束。详见 [`specs/gateway/personal-agent.md`](specs/gateway/personal-agent.md)。
- **`docs/specs/gateway/agent-capabilities.md`**：更新 PA 专属内置 Skill 启动自举（纳入 `nano-node-management`）与主 Agent 专属工具边界（纳入 `node_management`）。详见 [`specs/gateway/agent-capabilities.md`](specs/gateway/agent-capabilities.md)。
- **`docs/specs/gateway/global-agent.md`**：更新 PA 专属提示词边界（纳入 `node_management`）。详见 [`specs/gateway/global-agent.md`](specs/gateway/global-agent.md)。
- **`docs/specs/im/agents-nodes.md`** / **`docs/specs/gateway/tool-approval.md`**：`no spec delta`（复用既有节点控制、生命周期、重连验证与只读/外部事件审批契约，未变更客户端页面或审批模型）。

## 风险与回退

- **慢 RPC 超时竞态**：`reconnect`、`refresh_workers`、`upsert_acp_worker` 与冷 `get` 均超过 Relay 默认 10s 超时。
  - *缓解*：在 `WebRelayConnection.request()` 与 `PersonalAssistant.request()` 增加按请求 `timeoutMs` 覆盖，确保外层 Relay 超时严格大于 IM 内部节点 RPC 截止时间，并补超时单测。
- **节点控制逻辑与 HTTP 路由漂移**：若在 `personal-node-management.ts` 重抄 `control-routes.ts` 里的校验与超时逻辑，后续字段调整容易失步。
  - *缓解*：先从 `control-routes.ts` 抽离共享 helper（`refreshNodeWorkers`、`updateNodeRuntimeSettings`、`upsertNodeAcpWorker`、`deleteNodeAcpWorker`、`verifyAndReconnectAgent`），HTTP 路由与 PA 领域服务共同调用。
- **外部 CLI 主引擎与 iOS 漏同步**：若漏改 `packages/cli-runtime` 或 `AgentModels.swift`，外部 CLI 模式的 PA 将看不到 `node_management` 或在 iOS 保存设置时被静默裁掉。
  - *缓解*：将 `cli-runtime` 与 `AgentModels.swift`（含 `NativeHTTPValidation.js` 刷新检查）列为 M1 必改项并配单测；五端对齐矩阵对 iOS 显式标为 `native-sync`。
- **老 PA 未自动获得 `node_management`**：沿用 `feat-925` 停服双端原子迁移（[deployment-prompt.md](deployment-prompt.md)），不写启动期兼容代码；如需回退，直接 revert 代码提交，既有 `tool_allowlist` 残留 `"node_management"` 会被 `known.has(name)` 安全忽略（已执行迁移则按仓外备份还原）。

## 一次性部署迁移

存在一次性历史配置整理需求：已激活且启用 `agent_management` 的存量 PA 在 IM SQLite 与节点 `OWNER_ROOT/config.yaml` 中持久化的 `tool_allowlist` 尚不含 `"node_management"`。详见 [deployment-prompt.md](deployment-prompt.md)。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Group 1：代码、契约与模型上下文审查 | 1. 工具规划是否收敛对称、Relay 按请求 `timeoutMs` 覆盖慢 RPC 无 10s 截断、IM 共享 helper 无漂移、双阶段复核与外部事件/无人值守全动作（含只读）及 Worker 隔离无漏洞、`set_enabled` 精确状态机与 `reconnect` 全部边界（含 `unsupported` 归一化、在途配置检查、`force_unverified` 不绕过硬失败、外部 CLI 新确认消息 ID）准确、ACP `env_updates` 返回与轨迹零回显？<br/>2. DSH 与外部 CLI 双主引擎下，主 PA 真实首轮工具 schema 静态且缓存前缀稳定、description 无 `"Use list/get freely"` 且准确传达“仅主人明确查询/必需前置查询、禁主动巡检、前置查免逐步请示”、返回紧凑无噪声、`nano-node-management`/`nano-agent-management`/`nanoassistant-docs` 一致且普通 Agent/Worker 零可见？<br/>3. iOS `AgentModels.swift`、`NativeHTTPValidation.js` 与最终 delta-spec 是否完整对齐？ | `change-code-review` + `agent-context-review`（实施完成后单编组联合审查） | 核对 diff、契约/单测/iOS 测试输出与随包 Skill；`agent-context-review` 须亲读主 PA 实际模型请求中的 `node_management`/`agent_management` schema、Skill 目录、在线/离线 `get` 返回载荷，以及普通 Agent/Worker 请求零泄漏与外部事件/无人值守轮次读+写拦截证据。证据写入 `review.md`。 |
| Group 2：真实产品旅程验收 | 在隔离真实栈中，用真实模型驱动主 PA 完成：① 查哪台电脑离线/版本/报错/助手/可用更新；② 改指定电脑别名（含离线与设置页读回）；③ 刷新引擎目录、调整后台引擎/审批模型及自定义 ACP（含占用拒绝、末引擎拒绝与 `mode` 保留）；④ 启停独立 Agent（含 `applied`/`pending_confirmation`/`unchanged`）与重连 Global Agent（含验证通过/失败/超时确认/忙碌/SingleThread 拒绝）；⑤ 非主人/外部事件/关开关拒写与 `deployment-prompt.md` 隔离副本双端迁移验证。 | `product-journey-review`（实施完成后基于隔离真实栈验收） | 使用 `./scripts/e2e-up.sh --profile daily` 隔离起栈，结合可控多节点/离线夹具与真实模型验证完整对话链路及设置页一致回读，验收后执行 `./scripts/e2e-down.sh` 回收。 |

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM Server + 本地 Node Gateway） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh --profile daily` | `curl -fsS "$(jq -r .im_url .e2e-daily.json)/healthz"` |

**Review 驱动方式**：
- 单元/契约与 iOS 核对：运行受影响包 Vitest（`product-contracts`、`channels`、`dsh-integration`、`cli-runtime`、`personal-assistant`、`im-server`、`node`）、`test_runtime_dependency_contract.py`、`test_evaluation_worker_wire.py`、`./scripts/docs-check` 及 iOS `AgentModels` 相关测试。
- 真实模型上下文与旅程：在隔离栈驱动主 PA 执行三项核心场景（查离线电脑、改别名、重连指定 Agent）及节点运行配置/启停/拒权场景，核对脱敏模型请求日志与设置页回读；并在隔离双端副本演练 `deployment-prompt.md`。

## Milestones

> 拆分为单 Milestone（M1）：本需求为一条高内聚垂直闭环（共享契约与 Relay 超时 → IM 共享控制 helper 与领域服务 → DSH/CLI/PA/Node/iOS 工具与 Skill 接线 → 隔离验证与迁移演练），无独立可交付中间版本。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 主 PA 节点管理与独立助手启停/重连端到端闭环 | 无 | 单组 | `packages/product-contracts`、`packages/channels`、`apps/im-server`、`apps/node`、`packages/personal-assistant`（含 `personal-skills` 与 `nanoassistant-docs`）、`packages/dsh-integration`（含 `evaluation`）、`packages/cli-runtime`、`src/IM/ios/NanoIM/Features/Agents/AgentModels.swift`（及契约产物 `NativeHTTPValidation.js`）、单测/集成测试与迁移演练 | [reviewer] Group 1（代码 + 模型上下文）与 Group 2（隔离真实产品旅程 + 双端迁移演练）全量通过，delta-spec 与实现一致。[worker] 全部受影响包测试、依赖红线测试、`docs-check`、iOS 测试及真实模型脱敏请求证据可复查。 |
