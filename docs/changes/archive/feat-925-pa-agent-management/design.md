# feat-925: PA 查看与修改主人名下已有 Agent — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **共享契约层（`packages/product-contracts`）**：
  - `src/runtime-product-call.ts`：定义 DSH integration 到 PA 宿主的反向产品调用契约（`productCalls`），当前已有 `agent_creation`，新增 `agent_management`（其中 `content` 使用 `text.optional()` 允许空字符串清空 `ROLE.md`）。
  - `src/im-gateway-inputs.ts` 与 `src/im-gateway-results.ts`：定义 Gateway 与 IM Server 之间的 WebSocket RPC 请求与结果 Zod 契约（并由 `src/im-chat-frames.ts` 编译期闭环校验），当前已有 `pa.agent.creation`，新增 `pa.agent.management`。
- **Node 装配与能力投影层（`apps/node`）**：
  - `src/capabilities.ts`：在 `isDefaultOnBuiltinSkill` 中将 PA 专属内置 Skill `nano-agent-management` 与 `nano-pa-ecosystem` 同口径设为仅 PA 默认启用（`return !!agent?.personal`）；`src/configuration.ts` 已有 `builtin-skills/personal/` 按 `Boolean(canonical.personal_agent)` 门控并带 `audience: 'root_only'`，无需新增目录根。
- **DSH 执行集成层（`packages/dsh-integration`）**：
  - `src/personal-security.ts`：仅向主 PA 根会话注册 PA 专属工具（`personal_sources`、`agent_creation`），新增 `agent_management`。
  - `src/product-bridge.ts`：在反向调用边界拦截非 root PA 会话调用。
  - `src/capabilities.ts`：维护 `MAIN_AGENT_EXCLUSIVE_TOOLS` 与子 Agent/Worker `disabled` 集合，确保 `agent_management` 严格限于主 PA 根会话且在设置页工具目录中独立可开关。
  - `src/global-mode.ts`：在 PA 系统提示词的 `paExclusiveNote` 中纳入 `agent_management`。
  - `src/policy/approval.ts`：对 `agent_management` 只读动作（`list` / `get` / `get_role`）免审快速放行（`allow('owner_agent_query')`）；写动作（`update` / `update_role`）在 `isExternalEventTurn(agent)` 轮次直接 fail-closed 拒绝（`agent_management_mutation_forbidden_in_external_event_turn`），并将 `agent_management` 排除在 `alwaysAllowTools` 之外，其余走既有写操作审批链。
  - `src/evaluation/halo.ts`、`src/evaluation/halo-runtime.ts`：离线评测宿主工具集合同步包含 `agent_management`。
- **PA 宿主路由与随包 Skill 层（`packages/personal-assistant`）**：
  - `src/global-agent.ts`：校验仅绑定主 PA 根会话可调用 `agent_management` 并分发到 `PersonalAssistant`。
  - `src/personal-assistant.ts`：校验本地 `toolAllowlist` 包含 `agent_management`，将参数 `agent_id` 映射为 `target_agent_id` 后发起 `pa.agent.management` RPC，并透传 `lifecycle_revision`；仅对写动作（`update` / `update_role`）捕获 `RelayDeliveryError(unknown)` 返回 `{ status: 'unknown', agent_id, message }`，只读查询断线直接抛错。
  - `src/tool-references.ts`：对 `agent_management` 参数中的 `source_message_id` 执行短引用到真实消息 ID 的还原。
  - `assets/personal-skills/nano-agent-management/SKILL.md`：新增 PA 专属随包 Skill（由既有 `builtin-skills.ts` 的 `personalSkillsRoot` 同步至 `builtin-skills/personal/`，天然对普通 Agent 与所有 Worker 隐藏，不改动 `ROOT_ONLY_BUILTIN_SKILLS` 7 个通用管家类清单）。
  - `assets/skills/`：同步更新 `nano-agent-creation/SKILL.md`、`nano-ongoing-work/SKILL.md`、`nano-role-agreement/SKILL.md` 与 `nanoassistant-docs/references/{overview.md,skills-tools-memory.md,web-im-and-agents.md}`。
- **IM 中心服务层（`apps/im-server`）**：
  - 新增 `src/personal-agent-management.ts`：承载 `PersonalAgentManagement` 领域服务，处理 `list` / `get` / `update` / `get_role` / `update_role`。
  - `src/personal-agent.ts`：在 `handle()` 中接入 `pa.agent.management`（含排队内写前/返回后复核 `authority`/`requireLifecycle`/`ownerMessage`），在新建 PA 默认工具集加入 `agent_management`。
  - `src/gateway.ts`：将 `pa.agent.management` 的写动作（`update` / `update_role`）纳入 `effect` 门禁，确保写入时校验 `lifecycle_revision`。
  - `src/control-routes.ts` / `src/control.ts` / `src/agent-settings.ts`：复用既有 `ConfigOperations`、`CatalogReads`、离线快照读取和 `node.agent.role.request` 读写逻辑，抽离可复用辅助函数供 HTTP 路由与 `PersonalAgentManagement` 共享，避免双份逻辑漂移。

### 既有约束

- **架构边界（[SPEC.md](../../../SPEC.md)、[AGENTS.md](../../../AGENTS.md)）**：`packages/personal-assistant` 与 `apps/im-server` 不 import DSH；节点与 DSH 通信走既有 stdio/RPC；跨包协议走 `@nano/product-contracts`。
- **工作目录与工作模式不可变（[docs/specs/im/agents-nodes.md](../../specs/im/agents-nodes.md)）**：`workspace_root` 与 `work_mode` 仅在创建时确定，创建后不可经配置更新修改。
- **能力依赖与禁用名单契约（[docs/specs/gateway/agent-capabilities.md](../../specs/gateway/agent-capabilities.md)、[docs/specs/im/agents-nodes.md](../../specs/im/agents-nodes.md)）**：`ConfigOperations.insert()` 在发往节点前执行 `validateCapabilities(candidate)`，静态 Feature 依赖不可绕过；`skills` 统一为单一禁用名单语义（`skills_selection_mode = 'explicit_denylist'`）。
- **职责文档边界（[docs/specs/im/agents-nodes.md](../../specs/im/agents-nodes.md)）**：`ROLE.md` 位于目标节点 `~/.nanoassistant/agents/<agentId>/ROLE.md`，上限 2,000 UTF-16 码元，受文件版本乐观锁保护（冲突返回 `role_conflict`），共用同一 workspace 的多个 Agent 各自独立读写；`legacy` 记忆模式 Agent 不支持 `ROLE.md` 读写。
- **权限与防越权边界（[docs/specs/im/personal-agent.md](../../specs/im/personal-agent.md)、[docs/specs/gateway/personal-agent.md](../../specs/gateway/personal-agent.md)）**：PA 工具管理动作必须绑定主 PA 根会话；目标须满足归属当前主人、有效空间权限（`canAccessSpace`）、非 stale、非删除中且非 PA 自身；写操作必须提供经服务端验证的主人原始直接消息（`ownerMessage`），观察消息、他人消息、PA 代发消息不可作为授权依据；普通 Agent、子 Agent 与 Worker 均不可见该工具与专属 Skill。
- **无多余确认状态机（spec.md 用户定稿明确约束）**：高影响改动前的“简述影响并确认”通过 Skill 与工具说明做行为引导，不在服务端堆砌硬编码的二次确认状态机或额外拦截字段。
- **无冗余启动迁移（[docs/changes/README.md](../README.md#一次性部署提示词)）**：老 PA 历史 `tool_allowlist` 补齐交由停服双端原子迁移 `deployment-prompt.md`，不写入产品启动兼容迁移代码。

### 可复用能力

- **`ConfigOperations`（`apps/im-server/src/control.ts` + `configuration-assembly.ts`）**：**直接复用**。已实现按 `agent_id` 串行队列（`ops.serialized`）、在途编辑恢复（`ops.recoverEdit`）、`validateCapabilities`、`profile_version` 乐观锁、向目标在线节点派发 `agent.config.apply` 校验并落盘、以及提交后的 `deliverLifecycle` 和 `publishScopeTransition`。
- **设置页读取与离线快照机制（`apps/im-server/src/agent-settings.ts` + `catalog-reads.ts`）**：**直接复用**。`settingsConnection` 判断目标节点实时在线状态，`readSettingsSnapshot(ctx, profile, 'configuration')` 读取离线只读快照，`requireSettingsNodeOnline` 拦写离线或升级中的节点。
- **`node.agent.role.request` Gateway RPC（`apps/im-server/src/control-routes.ts`）**：**抽取共享函数复用**。已完整实现 `ROLE.md` 读取（`{ content, version }`）与乐观锁写入（校验 `<= 2000` UTF-16 码元、节点在线与未更新、`settingsBindingCurrent` 防竞态、`role_conflict` / `role_too_long` 错误映射）。
- **PA 专属内置 Skill 托管分区（`packages/personal-assistant/src/builtin-skills.ts` + `apps/node/src/configuration.ts`）**：**直接复用**。`assets/personal-skills/` -> `builtin-skills/personal/` 已经具备 `Boolean(canonical.personal_agent)` + `audience: 'root_only'` 双重隔离，天然对普通 Agent 与所有 Worker 同时隐藏。
- **`PersonalAgents.ownerMessage` 与 `authority`（`apps/im-server/src/personal-agent.ts`）**：**直接复用**。统一校验绑定主 PA 身份、代际、以及 `source_message_id` 是否为主人直接发给 PA 的合法消息。
- **`ToolReferenceStore.arguments`（`packages/personal-assistant/src/tool-references.ts`）**：**直接复用**。复用现有 `source_message_id` 短引用还原通道。
- **Work 视图对 `agent_creation` 的已创建卡片渲染（`apps/im-server/src/work-execution-links.ts`、`agent-work-panel.tsx`、`AgentWorkModels.swift`）**：**保持不动**。新增独立工具 `agent_management` 后，原有 `agent_creation` 渲染链完全不受影响。

### 相关历史

- `feat-616-personal-agent`：奠定主 PA 固定绑定、双身份历史、主人原始消息校验（`ownerMessage`）与聊天创建独立 Agent 基础。
- `feat-805-global-agent-proactivity`：明确 PA 角色边界、主动筹划开关及独立 `ROLE.md` 管理边界。
- `perf-832-agent-creation`：引入 `CatalogReads` 热缓存，降低节点能力目录查询延迟（本 unit 的 `get` 可复用同一实时目录缓存）。
- `refactor-881-skill-denylist-only` 与 `feat-908-align-dsh-schedule-tools`：确立 `explicit_denylist` 单一 Skill 语义及 IM SQLite + 节点 `config.yaml` 停服双端原子迁移口径（避免 `agentConfigurationFingerprint` 漂移触发 `operation_conflict`）。

## 架构总览

本设计在既有 PA 反向产品调用链路（`DSH Tool -> ProductBridge -> GlobalAgent -> PersonalAssistant -> Gateway WS RPC -> IM Server PersonalAgents`）上，平行于 `agent_creation` 新增一条独立、职责清晰的 `agent_management` 通道，并复用 IM 服务端既有配置操作与角色读写核心：

```mermaid
flowchart LR
  subgraph DSH["packages/dsh-integration (Root PA Only)"]
    Tool["agent_management tool"]
    Approval["ToolApproval<br/>read: fast-allow<br/>write: ext-event fail-closed + policy"]
    Bridge["ProductBridge<br/>root PA guard"]
    Tool --> Approval --> Bridge
  end

  subgraph PA["packages/personal-assistant + apps/node"]
    GA["GlobalAgent<br/>root PA guard + toolReferences"]
    PAHost["PersonalAssistant<br/>toolAllowlist check"]
    Skill["builtin-skills/personal/<br/>nano-agent-management (PA root only)"]
    GA --> PAHost
  end

  subgraph IM["apps/im-server"]
    GW["Gateway WS<br/>effect + lifecycle_revision gate"]
    PAM["PersonalAgentManagement<br/>list / get / update / get_role / update_role"]
    Ops["ConfigOperations &<br/>agent-settings / CatalogReads"]
    RoleRPC["node.agent.role.request"]
    GW --> PAM
    PAM --> Ops
    PAM --> RoleRPC
  end

  subgraph TargetNode["Owner's Target Node (may differ from PA node)"]
    TargetGW["Target Gateway<br/>agent.config.apply & ROLE.md"]
  end

  Bridge -- "product.call(agent_management)" --> GA
  PAHost -- "pa.agent.management" --> GW
  Ops -- "agent.config.apply / catalog" --> TargetGW
  RoleRPC -- "node.agent.role.request" --> TargetGW
```

**Before**：主 PA 仅有 `agent_creation`（仅支持 `options`/`create`/`status`），看不到主人名下其他机器上已有 Agent 的节点、`workspace_root`、配置与 `ROLE.md`，也无法按主人要求修改；只能通过共同原生群聊间接看到成员 `execution_node`（且无路径）。

**After**：主 PA 拥有独立的 `agent_management` 工具与 PA 根会话专属内置 Skill `nano-agent-management`（托管于 `builtin-skills/personal/`，对普通 Agent 与 Worker 完全不可见），可随时查询主人名下所有非 PA 独立 Agent 的节点、在线状态、启停状态、工作目录、紧凑配置与 `ROLE.md`（跨机器、无需共同群、离线可查只读快照），并在主人直接指令下按局部 patch 与版本乐观锁更新常规配置或 `ROLE.md`；`agent_creation` 继续保持单一创建职责，与 `agent_management` 自然协作。

## 关键决策

### 1. 新增独立工具 `agent_management` 与 PA 专属内置 Skill `nano-agent-management`（托管于 `builtin-skills/personal/`），保持 `agent_creation` 职责纯粹
- **理由**：用户明确提出“如果有各种功能，不应该还叫 `agent_creation`”。将“已有 Agent 的查看与修改”独立为 `agent_management`，工具名、设置页开关与语义完全一致，且不触碰 Web/iOS Work 视图对 `agent_creation` 的既有渲染。同时，将 `nano-agent-management` 放入既有 `assets/personal-skills/` -> `builtin-skills/personal/`（并在 `apps/node/src/capabilities.ts` 的 `isDefaultOnBuiltinSkill` 中设为 `!!agent?.personal`），利用现有的 `Boolean(canonical.personal_agent)` + `audience: 'root_only'` 双重门控，彻底隔离普通 Global/SingleThread Agent 与所有 Worker，零泄漏。
- **拒绝备选**：
  - *把 `nano-agent-management` 放入 `builtin-skills/root/`*：`apps/node/src/configuration.ts` 会把 `root/` 挂载给所有普通 Global/SingleThread Agent，导致没有 `agent_management` 工具的普通 Agent 暴露该 Skill。
  - *扩展 `agent_creation` 或将其整体改名*：前者违背用户明确意见，后者破坏历史 Work 卡片与持久化白名单。
- **风险与缓解**：老 PA 持久化 `tool_allowlist` 尚不含 `agent_management`；通过新建 PA 默认纳入 + 停服双端原子 `deployment-prompt.md` 一次性补齐解决。

### 2. 配置更新采用显式白名单局部 patch（`changes`）+ `expected_profile_version` 乐观锁，复用 `ConfigOperations` 并严格遵守静态 Feature 依赖
- **理由**：独立 Agent 配置字段多，局部 patch 能避免模型漏传或误清空未提及字段。服务端在 `ops.serialized(agent_id)` 内加载当前 `profile`，校验 `expected_profile_version === profile.profile_version`，按显式白名单解析并合并 `changes` 后构造标准 `ConfigurationCandidate` 交给 `ops.update()`，完整继承 `validateCapabilities`、节点在线检查、目标节点模型/能力校验、生命周期分发与并发串行化。
- **精确字段白名单与拒绝边界**：
  - **允许字段**（用 `Object.hasOwn(changes, key)` 严格区分“省略=保持原值”与“显式 `null`=清空覆盖”）：
    - `display_name`: 非空字符串（trim 后非空）
    - `description`: 字符串
    - `default_model`: `string | null`（`null` 表示继承 `platform_default_model`）
    - `model_fallbacks`: `string[]`
    - `reasoning_effort`: `string | null`（`null` 表示模型默认）
    - `approval_mode`: `'cc' | 'codex' | null`（`null` 表示继承节点）
    - `collaboration_scope`: `'team' | 'project' | 'owner_only'`
    - `skills`: `string[]`（禁用名单；服务端自动固定 `skills_selection_mode = 'explicit_denylist'`，不要求模型重复传 `skills_selection_mode`；若调用方显式传了 `skills_selection_mode` 且不为 `'explicit_denylist'` 则报 `422`）
    - `tool_allowlist`: `string[]`（按 `sanitizeStaticToolAllowlist(list, profile.work_mode, 'root', workspaceToolNames)` 清洗，与 `agent_creation` 同口径）
    - `features`: `Record<string, boolean>`（按 key 合并至现有 `features`；仅接受布尔值，拒绝已退役键 `memory_curation`/`skill_creation`）
    - `worker_policy`: `AgentWorkerPolicy | null`（经 `normalizeAgentWorkerPolicy` 校验；目标 `work_mode === 'single_thread'` 且传非空值时直接报 `422 invalid_worker_policy`）
    - `heartbeat`: `Record<string, unknown> | null`（`null` 清空，对象规范化写入 `heartbeat_json`）
  - **显式拒绝字段（均返回 `422`，绝不静默忽略）**：
    - `workspace_root` -> `workspace_root_immutable`
    - `work_mode` -> `work_mode_immutable`
    - `initial_role` -> `initial_role_creation_only`（提示使用 `update_role`）
    - `knowledge` / `memoryMode` / `memory_mode` / `legacyMemory` / `dreaming` -> `file_only_memory_settings`
    - 身份/归属/元数据字段（`agent_id`、`owner_id`、`space_id`、`node_id`、`profile_version`、`avatar_variant`、`personal_agent`）及任何其他未知 key -> `invalid_configuration_field`
    - 空对象 `{}` -> `empty_changes`
- **Feature 依赖策略（与 `validateCapabilities` 一致）**：
  - 服务端坚持 `ConfigOperations.insert -> validateCapabilities` 强依赖校验，**不静默猜测或自动增删依赖工具/Skill**（严格遵守 `docs/specs/gateway/agent-capabilities.md`“静态依赖不能被任意配置入口绕过”）。
  - `get` 返回紧凑 `capabilities.features`（包含每个 Feature 的 `key`、`default_on`、`available` 与 `requires: { features, tools, skills }`）。工具 description 与 `nano-agent-management` Skill 明确指导：开启带依赖的 Feature（如 `cron_scheduling` 依赖 `schedule_create/list/view/edit`，`task_graph` 依赖 `cron_scheduling` 与 `task_graph` 工具，`computer_use` 依赖 `computer_use` 工具且不禁用 `nano-computer-use` Skill）时，在同一次 `changes` 中一并传入所需 `features`、`tool_allowlist` 并确保依赖 Skill 不在 `skills` 禁用名单中；若缺少依赖或目标电脑能力不可用，IM / 目标节点返回结构化 `blocks` 报错，原配置保持不变。
- **拒绝备选**：
  - *要求模型每次传全量配置*：出错率高、极易覆盖无关配置。
  - *仅传 `features` 由服务端静默自动展开修改 `tool_allowlist`/`skills`*：绕过既有配置显式依赖契约，且在用户意图关闭某工具或目标节点缺失能力时容易产生隐式提权。

### 3. `ROLE.md` 读写复用 `node.agent.role.request` 与文件版本乐观锁，`get` 对 `catalog` 与 `role` 独立容错降级
- **理由**：复用 `control-routes.ts` 抽离的共享角色读写 helper，保证与 Web/iOS 设置页一致的 2,000 UTF-16 码元上限、节点在线/升级门禁、`settingsBindingCurrent` 防竞态和 `role_conflict` 冲突保护。在 `get` 中分别容错结算 `catalog` 与 `role`：任一单侧失败（如 `legacy` 记忆模式返回 `role_unavailable`、目标 `workspace_root` 待注册、节点升级中、目录超时）均优雅降级而不阻断返回持久化的 `agent` 与 `workspace_root`。
- **拒绝备选**：`Promise.all` 整体报错（会导致 legacy 记忆模式 Agent 或目录瞬时超时连已知路径都查不到）。

### 4. 高影响改动确认走 Skill 与工具说明行为引导，服务端不增设二次确认状态机；坚守既有授权与安全硬边界
- **理由**：用户定稿明确指示“确认大概有引导就行，不用真的又写一堆逻辑来约束”。高影响改动（放宽协作范围如 `owner_only`→`team`、修改审批模式/高敏能力、大改或清空 `ROLE.md`）的确认由 `nano-agent-management` Skill 与 `agent_management` 工具 description 引导 PA 完成，服务端不增设二次确认字段或状态机。
- **服务端坚守的统一硬边界（复用既有机制）**：
  1. 仅绑定主 PA 根会话可调用；本地 `toolAllowlist` 未含 `agent_management` 时拒绝；
  2. **统一目标守卫**：目标 `agent_id` 必须同时满足 `owner_id = binding.owner_id`、`is_stale = 0`、`canAccessSpace(ownerAccount(db, binding.owner_id), profile.space_id)`、绑定节点归属 `n.owner_id = binding.owner_id`、`!isPersonalAgent(db, agent_id)`，且不在 `agent_deletions` 中（排除删除中/已删除记录）；`list` 使用完全相同的过滤条件；
  3. **写操作队列内双阶段复核（对标 `personal-agent.ts:521-529`）**：`update` 与 `update_role` 在进入 `ops.serialized` 真实节点写入前及 `await` 返回后，均复核 `this.authority(principal, args)`、`requireLifecycle(db, current.agent_id, args.lifecycle_revision)` 与 `this.ownerMessage(current, args.source_message_id)`，消除排队期间解绑/换代/撤回的 TOCTOU 竞争；
  4. **外部事件写拦截**：`approval.ts` 对 `agent_management` 写动作在 `isExternalEventTurn(agent)` 轮次直接 fail-closed 拒绝，并排除在 `alwaysAllowTools` 之外；
  5. **纯只读 `urls.chat`**：查询结果附带 `urls.chat` 时只执行只读 SQL 查询主人与目标 Agent 之间既有的未解散 `direct` 会话，查不到则省略 `chat` 字段，绝不调用 `createConversation` 产生写库副作用。

### 5. 老 PA 升级通过停服双端原子迁移 `deployment-prompt.md` 补齐 `agent_management`
- **理由**：IM Server 的 `PATCH /im/v1/agents/:id/config` 强制单用户认证，无跨用户管理员写入接口；且重连 `node.register` 不会把 IM SQLite 的 `tool_allowlist_json` 覆盖下发给已存在的节点 `config.yaml`，单改 IM 库必然引起 `agentConfigurationFingerprint` 漂移导致后续设置页保存报 `operation_conflict`。因此沿用 `feat-908` / `refactor-881` 已验证的**停服双端原子迁移**口径（同时更新 IM SQLite、清理受影响 `agent_settings_snapshots` 并按相同顺序更新各节点 `OWNER_ROOT/config.yaml`），不引入任何运行时兼容逻辑。

## 接口与数据流

### 1. 工具定义（`packages/dsh-integration/src/personal-security.ts`）

工具名：`agent_management`（仅在 `config.personal` 为真时注册；参数 schema 保持静态以稳定 prompt cache 前缀）。

- **工具 description（自带未加载 Skill 时的最小兜底）**：
  > Main PA only: list, inspect, or update your owner's other persistent Agents (configuration and ROLE.md; never modifies the PA itself, never deletes, migrates nodes, or changes workspace_root/work_mode). Load `nano-agent-management` when available. Use `list`/`get` freely; for `update`/`update_role`, pass `source_message_id` from the owner's direct request plus `expected_profile_version` or `expected_role_version`. `changes.skills` is an explicit denylist (disabled skill names only); when enabling a Feature, include its required `features`/`tool_allowlist` and avoid disabling required skills. Execute clear routine edits directly, and briefly confirm impact with the owner before widening collaboration scope, changing approval/permission boundaries, or heavily rewriting/clearing `ROLE.md`.

```ts
// 参数 Schema（静态，不随节点/Agent 数量动态变化）
{
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['list', 'get', 'update', 'get_role', 'update_role'] },
    agent_id: { type: 'string', description: 'Target owned non-PA Agent ID. Required for get, update, get_role, update_role.' },
    source_message_id: { type: 'string', description: 'Original direct owner message ID authorizing the change. Required for update and update_role.' },
    expected_profile_version: { type: 'integer', minimum: 1, description: 'Current profile_version from get. Required for update.' },
    changes: {
      type: 'object',
      description: 'Partial configuration patch (omit unchanged fields; pass null only to clear nullable fields like default_model/reasoning_effort/approval_mode/worker_policy/heartbeat). Allowed keys: display_name, description, default_model, model_fallbacks, reasoning_effort, approval_mode, collaboration_scope, skills (explicit denylist), tool_allowlist, features, worker_policy, heartbeat. workspace_root and work_mode are immutable.',
      additionalProperties: true,
    },
    expected_role_version: {
      anyOf: [{ type: 'string' }, { type: 'null' }],
      description: 'Current role version from get or get_role (null when ROLE.md is loaded as unset). Required for update_role.',
    },
    content: { type: 'string', description: 'New ROLE.md content (at most 2,000 UTF-16 code units; empty string clears ROLE.md). Required for update_role.' },
  },
  required: ['action'],
  additionalProperties: false,
}
```

### 2. 跨层协议契约（`packages/product-contracts`）

- **`runtime-product-call.ts`**：新增 `agent_management` RPC 入口（其中 `content: text.optional()` 允许空字符串 `""` 清空 `ROLE.md`）。
- **`im-gateway-inputs.ts`**：新增 `'pa.agent.management'` discriminatedUnion（以 `action` 区分；沿用文件既有本地 schema 命名如 `number.int().positive()`）：
  - `list`: `personal.extend({ action: z.literal('list') })`
  - `get`: `personal.extend({ action: z.literal('get'), target_agent_id: id })`
  - `update`: `personal.extend({ action: z.literal('update'), target_agent_id: id, ...source, expected_profile_version: number.int().positive(), changes: record })`
  - `get_role`: `personal.extend({ action: z.literal('get_role'), target_agent_id: id })`
  - `update_role`: `personal.extend({ action: z.literal('update_role'), target_agent_id: id, ...source, expected_role_version: text.nullable(), content: z.string() })`
  > 注：与 `pa.agent.creation` 映射 `target_node_id` 相同，`PersonalAssistant.manageAgent()` 将调用参数的 `agent_id` 映射为 `target_agent_id`，避免覆盖 `personal` 信封中的调用者 `agent_id`（主 PA 自身 ID）。
- **`im-gateway-results.ts`**：在 `selectedResults` 中新增 `'pa.agent.management'`，面向模型设计去冗余投影结构：
  - **`list`**：
    `{ agents: Array<{ agent_id, display_name, description, node_id, node_name, node_online, lifecycle_desired, workspace_root, workspace_is_default, work_mode, collaboration_scope, default_model, profile_version, updated_at, urls: { settings, chat? } }> }`
    - `node_name` 规范为 `alias?.trim() || node_name?.trim() || node_id`；`lifecycle_desired` 标识该助手当前期望启停态（如 `active` / `disabled`）；`urls.chat` 仅只读查询既有 1:1 私聊。
  - **`get`**：
    `{ agent, node: { node_id, node_name, online, updating }, config_source: 'current' | 'last_known' | 'saved_only', pending_operation: { operation_id, status } | null, capabilities?: CompactCapabilities, last_known_summary?: LastKnownSummary, catalog_error?: { code, message } | null, role: { status: 'loaded', content: string, version: string | null } | { status: 'unavailable', reason: 'node_offline' | 'node_updating' | 'legacy_memory_mode' | 'role_unavailable' }, urls: { settings, chat? } }`
    - **`agent`（精简投影）**：保留 `agent_id`, `display_name`, `description`, `node_id`, `workspace_root`, `workspace_is_default`, `work_mode`, `collaboration_scope`, `default_model`, `model_fallbacks`, `reasoning_effort`, `approval_mode`, `worker_policy`, `skills`（明确为禁用名单）, `skills_selection_mode: 'explicit_denylist'`, `tool_allowlist`, `features`, `heartbeat_json`, `profile_version`, `updated_at`（省略无用的 `owner_id`/`space_id`）。
    - **去冗余原则**：在线时返回 `agent` + 紧凑 `capabilities`（`models`［`name`, `display_name?`, `provider`, `reasoning`］、`platform_default_model`、`inherited_approval_rules`、`features`［`key`, `default_on`, `available`, `requires: { features, tools, skills }`，**剔除 `label_i18n`/`help_i18n`**］、`tools`［`name`, `source_group?` 紧凑列表］、`skills`［`name`, `source_group?` 紧凑列表，**不混出与禁用名单相反的 `enabled` 布尔值**］、`worker_runtimes?`）+ `role`；**在线不再附带整份 `display`**。仅当节点离线或 `catalog` 降级且存在离线快照时，附带紧凑 `last_known_summary`（`config_source: 'last_known'`），否则 `config_source: 'saved_only'`。
    - **独立容错结算**：若在线且存在 `pending_operation`，先尝试非阻塞恢复并透出最新 `pending_operation`；`catalog` 与 `role` 独立执行并各自降级（例如 `legacy` 记忆模式 `role` 返回 `{ status: 'unavailable', reason: 'legacy_memory_mode' }`，空 `workspace_root` 或节点升级中时 `catalog_error` 明确标出，仍完整返回持久化 `agent` 与已知 `workspace_root`）。
  - **`update`**：`{ status: 'updated', agent, urls: { settings, chat? } }`（节点断线回执不确定时由 `PersonalAssistant.manageAgent()` 兜底返回 `{ status: 'unknown', agent_id, message }`）。
  - **`get_role`**：`{ agent_id, content, version, urls: { settings } }`（先按 `settingsConnection` / `updates.gate` 区分返回 `503 agent_node_offline`、`503 node_updating` 或 `503 role_unavailable`）。
  - **`update_role`**：`{ status: 'updated', agent_id, content, version, urls: { settings } }`（冲突返回 `409 role_conflict`，超 2,000 UTF-16 码元返回 `422 role_too_long`，离线/升级中明确返回对应 `503`）。

### 3. 主流程时序图（查询与更新）

```mermaid
sequenceDiagram
  actor Owner as 主人 (Feishu / Web / iOS)
  participant PA as 主 PA (DSH Root)
  participant PAHost as PA Host (Node A)
  participant IM as IM Server
  participant Target as 目标电脑 (Node B)

  Note over Owner,Target: 场景 A：跨电脑查看已有 Agent 的节点与 workspace
  Owner->>PA: 建个 Nano Growth，工作目录和禅一样
  PA->>PAHost: agent_management(action="list")
  PAHost->>IM: pa.agent.management(action="list")
  IM-->>PAHost: agents:[{agent_id:"nano-manager", node_id:"macbook", workspace_root:"/Users/.../nano-multiagent", ...}]
  PAHost-->>PA: 返回名下独立 Agent 紧凑列表（不含 PA 自身与他人 Agent）

  Note over Owner,Target: 场景 B：查看详情并执行常规配置修改
  Owner->>PA: 给禅开启定时任务特性
  PA->>PAHost: agent_management(action="get", agent_id="nano-manager")
  PAHost->>IM: pa.agent.management(action="get", target_agent_id="nano-manager")
  IM->>Target: 独立容错并行：CatalogReads + node.agent.role.request (read)
  Target-->>IM: 紧凑实时目录(含 features.requires) + ROLE.md(content, version)
  IM-->>PA: agent(profile_version=5) + compact capabilities + role
  PA->>PAHost: agent_management(action="update", agent_id="nano-manager", source_message_id="m_1", expected_profile_version=5, changes={features:{cron_scheduling:true}, tool_allowlist:[..., "schedule_create","schedule_list","schedule_view","schedule_edit"]})
  PAHost->>PAHost: toolReferences 还原 source_message_id + 校验 toolAllowlist
  PAHost->>IM: pa.agent.management(action="update", target_agent_id="nano-manager", ...)
  IM->>IM: 统一目标守卫 + ops.serialized 队列内双阶段复核(authority/lifecycle/ownerMessage) + profile_version + validateCapabilities
  IM->>Target: agent.config.apply(合并后的完整 candidate)
  Target-->>IM: applied (校验通过并生效)
  IM-->>PA: {status:"updated", agent(profile_version=6), urls:{settings, chat?}}
  PA-->>Owner: 已为禅开启定时任务特性（附设置页链接）
```

### 4. Agent Context 影响分析

本变更向主 PA 根会话引入新的常驻工具定义与 PA 专属随包 Skill，属于模型可见工具与指令变更，按 [Agent Context Engineering](../../development/agent-context-engineering.md) 说明：

- **Consumer**：仅绑定主 PA 的根会话（`config.personal === true` 且非子会话/非 Worker）。普通 Global/SingleThread Agent、内部子 Agent 与外部 CLI Worker 均不可见 `agent_management` 工具（由 `personal-security.ts`、`MAIN_AGENT_EXCLUSIVE_TOOLS` 与 `ToolSelection` 隔离），且不可见 `nano-agent-management` Skill（托管于 `builtin-skills/personal/`，受 `Boolean(canonical.personal_agent)` + `audience: 'root_only'` 双重门控）。
- **Context Lifecycle**：
  - **常驻面（System Prompt + Tools Schema）**：
    - `global-mode.ts` 的 `paExclusiveNote` 增加 `agent_management`；
    - `personal-security.ts` 注册静态参数 schema 的 `agent_management`（与 `agent_creation` 紧邻，不随节点/Agent 数量变化，**不破坏 prompt cache 前缀**）；description 凝练内置 `skills` 禁用名单、Feature 依赖及高影响改动确认的最小兜底，避免未加载 Skill 时出错；
    - 仅 PA 根会话的 `builtin-skills/personal/` 索引清单新增 `nano-agent-management` 一行 description（普通 Agent 索引零变化）。
  - **按需加载面（Skill + Tool Outputs）**：
    - `nano-agent-management/SKILL.md` 仅在主人提出查看或修改已有 Agent 时按需加载，承载操作步骤、局部 patch 与 Feature 依赖组合方法、分级确认引导与不可变项边界说明。
    - `list` 输出保持紧凑摘要（不含各 Agent 的全量工具/技能列表与 `ROLE.md` 正文）；`get` 输出采用去冗余紧凑投影（去除前端 `label_i18n`/`help_i18n`、内部 `owner_id`/`space_id` 与重复 `display`，不混出与禁用名单相反的 `enabled` 布尔值）。
- **Before / After**：
  - *Before*：PA 根会话仅有 `agent_creation` 工具与 `nano-agent-creation` Skill；被问及跨机器已有 Agent 的电脑或工作目录时无工具可查。
  - *After*：PA 根会话拥有 `agent_management` 工具与 `personal/` 专属 `nano-agent-management` Skill；`nano-agent-creation` 同时引导新建沿用已有 Agent 电脑/目录时先调 `agent_management(list/get)` 取得真实 `node_id` 与 `workspace_root`；普通 Agent 与 Worker 的可见上下文零污染。
- **Interactions**：
  - 与 `agent_creation` 协同：`list` 返回真实 `node_id` 与 `workspace_root` 后，可直接填入 `agent_creation(options/create)`，既有 `confirm_existing_workspace` 流程仍由 `agent_creation` 守门。
  - 与审批模型互动：`list`/`get`/`get_role` 走 `allow('owner_agent_query')` 直接放行；`update`/`update_role` 在 `external_event` 轮次直接 fail-closed 拦截，且排除在 `alwaysAllowTools` 之外，其余经既有审批策略并由 IM 服务端复核 `ownerMessage`。
  - 与权限开关互动：主人在 PA 设置页关闭 `agent_management` 后，工具从模型可见工具集中移除且宿主与服务端拒绝调用，即使历史上下文残留过 `nano-agent-management` Skill 正文也无法绕过。
- **Validation**：
  - 单测验证 `agent_management` 工具 schema 静态性与缓存前缀稳定性、普通 Agent / Worker 对 `agent_management` 与 `nano-agent-management` 的零可见性；
  - 实施后由 Group 1 `agent-context-review` 亲读核实真实出站请求与工具输出载荷（详见 `## 本次审查安排`）。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `shared` | PA 设置页工具目录自动消费 Gateway 上报的 `agent_management` 工具并支持独立开关；Agent 设置页复用既有配置与 `ROLE.md` 展示，PA 修改后页面读取一致结果；无需新增专用 Web UI 控件。 |
| `Desktop (macOS)` | `shared` | 复用 Web 主界面与本机 Node 节点能力；本机 Node 同步搭载新工具与 `builtin-skills/personal/nano-agent-management`，无额外桌面原生外壳改动。 |
| `Desktop (Windows)` | `shared` | 同 Desktop (macOS)，复用 Web 主界面与本机 Node 节点能力，无平台特有路径或 IPC 改动。 |
| `iOS` | `platform-exempt` | 原生 iOS 的 PA 设置页工具开关与目标 Agent 配置/`ROLE.md` 查看页已通过既有共享配置协议动态渲染，本次不变更任何客户端 HTTP/WS 协议或原生界面（`agent_management` 仅为主 PA 后端工具）；验证时确认 Web/共享协议层无破坏即可。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 承载 `apps/node`（`capabilities.ts` 的 `isDefaultOnBuiltinSkill` 投影）、`packages/dsh-integration`（工具注册、权限隔离、审批边界）、`packages/personal-assistant`（宿主路由、短引用解析、`assets/personal-skills/nano-agent-management` 同步）并在三系统上统一通过单测与隔离集成验证。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Group 1：实现、契约与模型上下文审查 | 1. 跨包契约、IM 服务端安全边界（统一目标守卫、`canAccessSpace`、`agent_deletions`、非 PA 过滤、写队列内双阶段复核、局部 patch 白名单、Feature 依赖校验、离线降级/拒写、版本乐观锁、`urls.chat` 纯只读）与 `ConfigOperations`/role 复用是否准确无遗漏？<br/>2. 主 PA 专属工具/Skill 隔离、Prompt 缓存前缀稳定性、工具输出去冗余性以及随包 Skills（`nano-agent-management`/`nano-agent-creation`/`nano-ongoing-work`/`nano-role-agreement`/`nanoassistant-docs` 含 `overview.md`）是否一致无漂移？<br/>3. 最终 delta-spec 是否与实现完全匹配？ | `change-code-review` + `agent-context-review`（实施完成后单编组联合审查） | 核对 diff、单测/集成测试输出与随包 Skill；`agent-context-review` 必须亲读验证：① 主 PA 首次模型请求的 `agent_management` tool schema 与 `personal/` Skill 索引；② 在线/离线 `get` 返回注入下一轮模型请求时的实际去冗余载荷（无 `label_i18n`、无冲突 `enabled` 布尔值）；③ 普通 Global/SingleThread Agent 与 DSH/外部 CLI Worker 实际请求中完全不含 `agent_management` 工具与 `nano-agent-management` Skill。证据归档于 `docs/changes/feat-925-pa-agent-management/review.md`。 |
| Group 2：真实产品旅程验收 | 在隔离真实双节点/多 Agent 栈中，主 PA 能否跨机器查到已有独立 Agent 的电脑与 `workspace_root`、查看配置与 `ROLE.md`、执行常规小改动并在设置页生效、离线只读/拒写、处理并发冲突、以及拒绝越权/非主人/PA 自身修改？双端停服迁移在隔离副本上是否幂等、保指纹一致且可回滚？ | `product-journey-review`（实施完成后基于隔离真实栈验收） | 使用 `./scripts/e2e-up.sh` 启隔离栈并验证真实端到端旅程（含跨节点/离线模拟、设置页读回校验与权限开关关闭验证）；同时验收 `deployment-prompt.md` 在隔离 IM SQLite + 节点 `config.yaml` 双端副本上的迁移、指纹一致性、幂等性与回滚恢复。 |

## 契约层增量 (delta-spec)

- **`docs/specs/im/personal-agent.md`**：新增 Requirement「PA 查看与修改主人名下其他独立 Agent 遵守主人来源与既有配置边界」，定义 IM 服务端对 `list`/`get`/`update`/`get_role`/`update_role` 的归属与空间过滤、离线只读/拒写、版本乐观锁与不可变字段保护。详见 [`specs/im/personal-agent.md`](specs/im/personal-agent.md)。
- **`docs/specs/gateway/personal-agent.md`**：新增 Requirement「主 PA 按主人明确指令查看与修改名下其他独立 Agent」，定义独立工具 `agent_management`、随包 PA 专属 `nano-agent-management` 引导（含分级确认节奏）、短消息引用还原与配置页独立开关。详见 [`specs/gateway/personal-agent.md`](specs/gateway/personal-agent.md)。
- **`docs/specs/gateway/agent-capabilities.md`**：更新 `PA 内置 skill 启动自举`（`personal/` 托管目录新增 PA 专属 `nano-agent-management`，`root/` 保持 7 个不变，完整保留所有既有 Scenarios）与 `Global 的一级执行者获得独立工作能力，二级沿用原生子 agent`（主 Agent 专属工具边界纳入 `agent_management`，完整保留所有既有 Scenarios）。详见 [`specs/gateway/agent-capabilities.md`](specs/gateway/agent-capabilities.md)。
- **`docs/specs/gateway/global-agent.md`**：更新 `主 Agent 将完整独立事项交给单一内部执行者负责`（PA 专属能力提示词新增 `agent_management`，完整保留所有既有 Scenarios）。详见 [`specs/gateway/global-agent.md`](specs/gateway/global-agent.md)。
- **`docs/specs/gateway/tool-approval.md`**：`no spec delta`。`agent_management` 的只读查询复用既有只读快速放行策略，写操作复用既有 `external_event` fail-closed 拦截与标准写审批边界，未改变审批模型或用户可见审批规则契约。

## 风险与回退

- **局部 patch 误合并风险**：若 `changes` 中某字段显式传 `null`（如清空 `default_model` 回到平台默认、清空 `reasoning_effort`、清空 `approval_mode`）与“省略该字段”混淆，可能导致无法清空或意外清空。
  - *缓解*：严格用 `Object.hasOwn(changes, key)` 区分“未提供（沿用原值）”与“显式设为 `null`（清除覆盖）”，并针对每个可空字段编写单测。
- **目标节点离线/半途断线回执不确定**：`update` 或 `update_role` 在目标节点执行期间网络抖动，可能返回未知状态。
  - *缓解*：`PersonalAssistant.manageAgent()` 仅对写动作捕获 `RelayDeliveryError(unknown)` 返回 `{ status: 'unknown', agent_id, message }`，引导 PA 通过 `get`/`get_role` 复查当前真实状态而非宣称成功；`ConfigOperations` 既有 `ops.recoverEdit` 自动处理未完结配置回执。
- **离线评测与线上行为漂移**：`evals/halo` 等离线底座若未纳入 `agent_management`，可能导致评测脚本断言工具集合不一致。
  - *缓解*：在 M1 中同步更新 `packages/dsh-integration/src/evaluation/halo.ts` 与 `halo-runtime.ts` 并跑相关单测。
- **回退方案**：本次变更均为增量独立工具与 PA 专属 Skill，不改动已有数据库 schema，也不修改已有 `agent_creation` 行为；如需回退，直接 revert 代码提交即可，既有 PA 的 `tool_allowlist` 中即便残留 `"agent_management"` 也会被 `ToolSelection` 的 `known.has(name)` 自动忽略（如已执行迁移，可按 `deployment-prompt.md` 备份双端还原）。

## 一次性部署迁移

存在一次性历史配置整理需求：已部署的老 PA 在 IM SQLite 与对应节点 `OWNER_ROOT/config.yaml` 中持久化的 `tool_allowlist` 尚未包含新工具 `"agent_management"`。详见 [deployment-prompt.md](deployment-prompt.md)。

- **概述**：采用与 `feat-908` / `refactor-881` 一致的**停服双端原子迁移**——停服前完成只读盘点、跳过判据与两侧在途操作清零检查；停服后完成仓外完整备份，对 `personal_agent_bindings.status = 'active'` 且当前启用 `"agent_creation"` 的已有 PA，按完全一致的确定性追加规则同时更新 IM `agent_profiles.tool_allowlist_json`（并清理受影响 `agent_settings_snapshots` 的 `configuration` 快照）与对应节点 `OWNER_ROOT/config.yaml` 的 `agents[].tool_allowlist`，确保双端 `agentConfigurationFingerprint` 完全一致、绝不引发 `operation_conflict`；保留已主动关闭 `"agent_creation"` 的 PA 不动，不写入任何产品启动期兼容迁移代码。
- **验证要求**：功能、双端指纹一致性、幂等性与失败恢复验证在 M1 隔离双端副本（IM SQLite + 节点 `config.yaml`）中完成，不转交上线后补测；生产执行仅做迁移必需修改与有限只读核对。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM Server + 本地 Node Gateway） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh --profile daily` | `curl -fsS "$(jq -r .im_url .e2e-daily.json)/healthz"` |

**Review 驱动方式**：
- 代码与上下文审查（Group 1）：运行受影响包的 Vitest / contract 测试与 `python3 scripts/docs_check.py`，核对协议契约、服务端边界、Skill 同步、缓存前缀单测以及实际模型请求/工具返回载荷。
- 真实产品旅程验收（Group 2）：使用隔离 E2E 栈及隔离测试/双节点夹具，核实跨机器查 workspace、常规小改动落盘与设置页读回、离线只读/拒写、并发版本冲突、权限边界，以及 `deployment-prompt.md` 在隔离 IM SQLite + 节点 `config.yaml` 双端副本上的迁移、指纹一致性与幂等恢复。

**验收前置**：本机 Node.js / pnpm / Python 3 环境可用（`python3 scripts/dev_host.py check` 通过）；隔离 E2E 栈无需外部收费账号或生产凭据。

## Milestones

> 拆分为单 Milestone（M1）：本需求为一条端到端垂直闭环（共享契约 → IM 领域服务 → Node/PA/DSH 工具与 Skill 接线 → 测试与文档），各层紧密耦合同一协议与行为契约，无独立可交付子阶段，按流程默认单 M1 交付。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | PA 查看与修改主人名下已有独立 Agent 端到端闭环 | 无 | P0 | `packages/product-contracts/src/{runtime-product-call,im-gateway-inputs,im-gateway-results}.ts`<br/>`apps/im-server/src/{personal-agent-management,personal-agent,gateway,control-routes,control,agent-settings}.ts`<br/>`apps/node/src/capabilities.ts`<br/>`packages/personal-assistant/src/{global-agent,personal-assistant,tool-references}.ts`<br/>`packages/personal-assistant/assets/personal-skills/nano-agent-management/`<br/>`packages/personal-assistant/assets/skills/{nano-agent-creation,nano-ongoing-work,nano-role-agreement,nanoassistant-docs}/`（含 `overview.md`、`skills-tools-memory.md`、`web-im-and-agents.md`）<br/>`packages/dsh-integration/src/{personal-security,product-bridge,capabilities,global-mode,policy/approval,evaluation/halo,evaluation/halo-runtime}.ts`<br/>对应单测、集成测试与 `deployment-prompt.md` 双端隔离验证 | **`[reviewer]`**<br/>1. 主 PA 在跨电脑、无共同群的场景下，可直接查出主人名下已有独立 Agent 的运行电脑、在线状态、启停状态与真实 `workspace_root`；无其他独立 Agent 时如实回报空态，不混入 PA 自身。<br/>2. 主 PA 可随时查看单个已有独立 Agent 的紧凑常规配置与 `ROLE.md`（未设置与离线/升级中/legacy 不可读清晰区分；离线或单侧故障时仍返回已知持久化配置与 `workspace_root`，不伪装在线或未设置）。<br/>3. 在主人直接明确指令下，常规小改动（如改名、换模型、开关技能/工具/特性及其依赖、调 Worker 策略）直接生效并回报摘要与设置页链接，设置页读回一致；`ROLE.md` 可正常更新或清空（超 2,000 UTF-16 码元明确拒绝），不污染共用工作区其他 Agent。<br/>4. 离线拒写、并发版本冲突（配置 `profile_version` 与 `ROLE.md` `version`）不静默覆盖、非法模型/缺失特性依赖与不可变/受限字段（`workspace_root`、`work_mode`、`initial_role`、未知字段）明确 422/409 报错；不查看/修改他人 Agent、无空间权限 Agent、删除中 Agent 或 PA 自身；非主人/旁观/PA 代发消息及 `external_event` 轮次不可触发修改；在 PA 设置页关闭 `agent_management` 后无法调用或绕过。<br/>5. 模型可见上下文与随包 Skill 符合预期：PA 根会话可见静态 `agent_management` 与 `builtin-skills/personal/nano-agent-management`，`get` 返回去冗余且无相反 `skills` 布尔冲突；普通 Global/SingleThread Agent 与所有 DSH/外部 CLI Worker 均完全不可见 `agent_management` 工具与 `nano-agent-management` Skill。<br/>**`[worker]`**<br/>1. `packages/product-contracts`、`apps/im-server`、`apps/node`、`packages/personal-assistant`、`packages/dsh-integration` 全量新增/受影响单测、集成测试及 `tests/contract/test_runtime_dependency_contract.py`、`tests/contract/test_evaluation_worker_wire.py` 全部通过。<br/>2. 补齐局部 patch 边界测试（白名单字段省略 vs 显式 `null`、`features` 按 key 合并与 `validateCapabilities` 强依赖校验、`skills` 自动固定 `explicit_denylist`、`tool_allowlist` 清洗、`single_thread` 拒非空 `worker_policy`、`workspace_root`/`work_mode`/`initial_role`/未知键 422 拒改）、安全与权限测试（他人 Agent、`canAccessSpace` 拒绝、`agent_deletions` 排除/拒写、PA 自身、非主人/观察/代发消息、队列内双阶段复核、`external_event` fail-closed、`alwaysAllowTools` 排除、工具关闭、`urls.chat` 纯只读）、离线/单侧降级/并发冲突测试、`source_message_id` 短引用还原测试及 prompt 缓存前缀/非 PA 与 Worker 隔离测试。<br/>3. 完成 PA 专属 Skill（`assets/personal-skills/nano-agent-management`）与随包文档（`nano-agent-creation`、`nano-ongoing-work`、`nano-role-agreement`、`nanoassistant-docs` 含 `overview.md`）同步，`evals/halo` 接线同步，并通过 `python3 scripts/docs_check.py`。<br/>4. 在隔离双端副本（IM SQLite + 节点 `OWNER_ROOT/config.yaml` + `configuration.sqlite3`）上实测 `deployment-prompt.md` 的盘点、跳过判据、在途操作门禁、双端一致追加（验证 `agentConfigurationFingerprint` 完全一致且后续设置页保存不触发 `operation_conflict`）、快照清理、已关闭 `agent_creation` PA 与普通 Agent 不被误改、重复运行幂等性以及仓外备份回滚恢复，留存验证证据。 |
