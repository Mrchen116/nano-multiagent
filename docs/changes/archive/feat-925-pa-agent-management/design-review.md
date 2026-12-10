# Design Review: feat-925-pa-agent-management

## Round 1

### Metadata

- **reviewer_target**: `change-design-reviewer`（独立设计审查 subagent `c7be0906-9c41-4cd0-9521-b4c541727854`，结合 `agent-context-review` 设计模式）
- **review_mode**: `full`
- **mode_reason**: Gate 2 首轮完整审查（R1），覆盖 `spec.md`、`design.md`、`deployment-prompt.md`、4 份 delta-spec 及 `M1` 计划，并从真实产品装配入口独立核查 4 个受影响包与现有 canonical specs。
- **started_at**: `2026-12-10T17:29:45+09:00`
- **completed_at**: `2026-12-10T17:37:28+09:00`
- **duration**: `7m 43s`

### Verdict

**Issues Found** — **3 CRITICAL / 4 WARNING / 2 Recommendations**

---

### Coverage 与证据

本轮按 `full` 模式核查以下受审产物与真实代码入口：

1. **受审产物**：
   - `docs/changes/feat-925-pa-agent-management/{spec.md,design.md,deployment-prompt.md,M1/.gitkeep}`
   - `docs/changes/feat-925-pa-agent-management/specs/{im/personal-agent.md,gateway/personal-agent.md,gateway/agent-capabilities.md,gateway/global-agent.md}`
2. **实际产品装配入口与现状核实**：
   - **共享契约层（`packages/product-contracts`）**：核实 `src/runtime-product-call.ts`、`src/runtime-rpc-schema.ts`、`src/im-gateway-inputs.ts`、`src/im-gateway-results.ts`、`src/im-chat-frames.ts`（`CompleteOperations` 编译期双向闭环与 `checkNodeChatOperation` / `checkGatewayReply`）及 `src/capabilities.ts`（`featureDependencies`、`fixedTools`、`validateCapabilities`、`sanitizeStaticToolAllowlist`）。
   - **Node 装配与能力投影层（`apps/node`）**：核实 `src/configuration.ts:122-178`（`sharedSkillRoots`、`runtime` 中 `root/` 与 `personal/` 挂载条件、`toolAllowlist` 加载来源）、`src/capabilities.ts:5-144`（`isDefaultOnBuiltinSkill`、`projectCapabilities` 对工具与 Skill 的 `default_on` 投影）及 `src/main.ts:630-706`（`agent.config.apply`、`agent.capabilities.resolve`、`node.agent.role.request`）。
   - **DSH 执行集成层（`packages/dsh-integration`）**：核实 `src/personal-security.ts:444-498`（PA 专属工具仅在 `config.personal` 为真时注册）、`src/product-bridge.ts:10-40`、`src/capabilities.ts:16-293`（`MAIN_AGENT_EXCLUSIVE_TOOLS`、`ToolSelection`、`skillCatalog`、`allowed`）、`src/global-mode.ts:112-151`、`src/policy/approval.ts:217-326`、`src/index.ts:775-806`（`configuration.catalog` 与 `configuration.role`）及 `src/evaluation/{halo,halo-runtime}.ts`。
   - **PA 宿主与随包 Skill 层（`packages/personal-assistant`）**：核实 `src/global-agent.ts:1145-1244`、`src/personal-assistant.ts:376-395`、`src/tool-references.ts:290-373`、`src/builtin-skills.ts:14-200`（`ROOT_ONLY_BUILTIN_SKILLS` 与 `personalSkillsRoot` -> `builtin-skills/personal/`）、`src/configuration.ts:52-75`（Node 侧 `expected_previous_fingerprint` 校验与 `operation_conflict`）及 `assets/skills/{nano-agent-creation,nano-ongoing-work,nano-role-agreement,nanoassistant-docs}/`、`assets/personal-skills/nano-pa-ecosystem/`。
   - **IM 中心服务层（`apps/im-server`）**：核实 `src/personal-agent.ts:516-693`、`src/personal-agent-creation.ts`、`src/gateway.ts:500-651, 1147-1160`、`src/control-routes.ts`、`src/control.ts`（`ConfigOperations`、`validateCapabilities`、`recoverEdit`）、`src/configuration-input.ts`、`src/agent-settings.ts`、`src/agent-creation.ts`、`src/identity.ts:65-120`、`src/agent-deletion.ts:100-110`。
   - **Canonical Specs 与部署迁移基准**：核实 `docs/specs/{im/personal-agent.md,im/agents-nodes.md,gateway/personal-agent.md,gateway/agent-capabilities.md,gateway/global-agent.md}`、`docs/changes/README.md#一次性部署提示词` 及近期同类型归档迁移 `docs/changes/archive/{feat-908-align-dsh-schedule-tools,refactor-881-skill-denylist-only}/deployment-prompt.md`。
3. **架构、复用与边界判断**：
   - **总体架构方向成立**：平行于 `agent_creation` 独立新增 `agent_management` 工具与 `pa.agent.management` RPC，保持 `agent_creation` 单一创建职责，避免破坏 Web/iOS Work 视图既有已创建卡片；跨包依赖严格遵守 `AGENTS.md` / `SPEC.md` 红线（PA/IM 不 import DSH，跨包契约收敛于 `@nano/product-contracts`）；高影响改动确认按用户明确裁决走 Skill/工具引导而不叠服务端二次确认状态机；IM 端复用 `ConfigOperations`、`CatalogReads`、`readSettingsSnapshot` 与 `node.agent.role.request` 的职责归属合理。
   - **三处核心落点存在实质缺陷（CRITICAL）**：① `nano-agent-management` 放错托管目录（`root/` 而非既有 `personal/`），会泄漏给所有普通 Global/SingleThread Agent（`R1-C1`）；② `changes` 局部更新与 `ConfigOperations.insert` -> `validateCapabilities` 特性依赖校验直接冲突且字段白名单未闭合（`R1-C2`）；③ `deployment-prompt.md` 指定的“通过 IM 管理配置更新路径提交”在生产无多用户态凭据不可执行，且“离线节点先写库待重连同步”与 `gateway.ts:514-519` / `packages/personal-assistant/src/configuration.ts:66-67` 冲突，会导致双端配置指纹漂移与 `operation_conflict`（`R1-C3`）。
4. **原型边界判断**：
   - 本次变更为纯主 PA 工具与服务端管理通道，五端设置页均复用既有工具目录与配置/ROLE 展示协议，无新增视觉或交互设计决策，不生成 `prototype.html` 符合原型边界要求。
5. **Agent Context 设计模式审查**：
   - **常驻面**：`agent_management` 仅向主 PA 根会话注册且参数 Schema 静态，有利于保持 Prompt Cache 前缀稳定；但 `nano-agent-management` 若放入 `root/` 会直接污染普通非 PA Agent 的 Skill 索引（见 `R1-C1`）。
   - **工具返回面与自包含性**：`list` 紧凑返回设计合理；但 `get` 在线同时返回 `agent` + `capabilities` + `display` 会造成 2–3 倍重复（含全部 40+ 个 Skill/Tool 描述与前端 `label_i18n` 噪声）且在同一结果中混出“禁用名单 `agent.skills`”与“启用布尔 `display.skills[].enabled`”，易诱发模型反向禁用全部技能；同时 `changes` 无结构化字段约束，在 Skill 未加载时容易错传字段或漏传特性依赖（见 `R1-C2`、`R1-W2`）。
   - **实现后必须观察的运行时输入/行动**：见 `R1-W4` 要求补入 Group 1 审查安排。
6. **Delta-spec 与 Milestone 检查**：
   - 4 份 delta-spec 均锚定正确的 canonical target；但 `specs/gateway/agent-capabilities.md` 与 `specs/gateway/global-agent.md` 的 3 个 `MODIFIED Requirements` 丢弃了原规范中仍适用的大量 Scenarios（见 `R1-W1`）。
   - 单 Milestone（M1）切分合理，但范围清单漏列 `apps/node/src/capabilities.ts`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/overview.md` 及双端迁移验证（受 `R1-C1`、`R1-C3`、`R1-W4` 联动调整）。

---

### 历史问题闭环

N/A（R1 首轮审查）。

---

### Issues

#### `R1-C1` [CRITICAL] `nano-agent-management` 放入 `builtin-skills/root/` 会向普通 Global/SingleThread Agent 泄漏 PA 专属 Skill，与设计隔离目标及 M1 退出标准自相矛盾

- **位置**：
  - `design.md`（涉及范围 L25-26、Agent Context 影响分析 L222/L227、M1 范围与退出标准 #5 L302）
  - `specs/gateway/agent-capabilities.md`（L10、L14、L22）
- **证据**：
  - `design.md` L222 与 M1 退出标准 #5 均明确要求：“普通 Global/SingleThread Agent、内部子 Agent 与外部 CLI Worker 均不可见 `agent_management` 工具与 `nano-agent-management` Skill”。
  - 核查真实 Node 装配入口 `apps/node/src/configuration.ts:122-132, 175`：
    - `{ path: join(builtinRoot, 'root'), source: 'builtin', audience: 'root_only' }` 对**所有** Agent（含普通 `global` 与 `single_thread` Agent）均挂载；
    - 仅 `{ path: join(builtinRoot, 'personal'), source: 'builtin', audience: 'root_only' }`（L130）受 `Boolean(canonical.personal_agent)` 门控，同时具备 `audience: 'root_only'` 以对所有 DSH / 外部 CLI Worker 隐藏。
  - `packages/personal-assistant/src/builtin-skills.ts:17-19, 175-187` 已有现成的 `assets/personal-skills/` -> `builtin-skills/personal/` 同步机制（`nano-pa-ecosystem` 即托管于此），`packages/dsh-integration/src/capabilities.ts:190-204, 251-267` 对 `root/` 下的 Skill 并不按 `config.personal` 过滤。
- **未修后果**：按当前方案落地后，每个普通 Global 和 SingleThread Agent 的系统提示 Skill 目录及配置页 Skill 列表都会暴露并默认启用 `nano-agent-management`（尽管这些 Agent 根本没有 `agent_management` 工具），直接违反 `design.md` L222 与 M1 退出标准 #5，并对非 PA Agent 造成模型上下文干扰与配置页误导。
- **修订方向**：
  1. 将 `nano-agent-management` 放入既有 PA 专属托管源码目录 `packages/personal-assistant/assets/personal-skills/nano-agent-management/`，由 `syncBuiltinSkills` 同步至 `builtin-skills/personal/`（无需改 `ROOT_ONLY_BUILTIN_SKILLS`，天然对普通 Agent 与所有 Worker 同时隐藏）。
  2. 在 `apps/node/src/capabilities.ts:5-11` 的 `isDefaultOnBuiltinSkill` 中与 `nano-pa-ecosystem` 同口径处理 `nano-agent-management`（`return !!agent?.personal`），并将 `apps/node/src/capabilities.ts` 纳入 M1 范围。
  3. 同步更新 `design.md`、`specs/gateway/agent-capabilities.md`（`root/` 保持 7 个，`personal/` 包含 `nano-pa-ecosystem` 与 `nano-agent-management`）与 `nanoassistant-docs`。

#### `R1-C2` [CRITICAL] `changes` 局部更新与 `ConfigOperations` 的 Feature 依赖校验冲突，且允许/拒绝字段契约未收口

- **位置**：
  - `design.md`（关键决策 #2 L111-116、接口与数据流 L149-153/L171/L177-178、风险与回退 L269-270）
- **证据**：
  - `design.md` L116 明确举例：“采用按 key 合并到现有 `features`（例如只传 `{"cron_scheduling": true}` 只改该特性，不影响其他特性开关），并校验最终依赖闭包由目标节点 `agent.config.apply` 权威验收”。
  - 核查真实配置提交流程 `apps/im-server/src/control.ts:231-236` 与 `packages/product-contracts/src/capabilities.ts:57-66, 241-269`：`ConfigOperations.insert()` 在向节点发送 `agent.config.apply` **之前**就运行 `validateCapabilities(candidate)`；`cron_scheduling` 强制依赖 `tool_allowlist` 包含 `schedule_create/list/view/edit`，`computer_use` 强制依赖 `computer_use` 工具与未禁用 `nano-computer-use` Skill，`task_graph` 强制依赖 `cron_scheduling` 与 `task_graph` 工具，`proactive_planning` 强制依赖 `task_graph`。若目标 Agent 原先未开启 `cron_scheduling` 且白名单无定时工具，按 `design.md` L116 示例仅传 `changes: { features: { cron_scheduling: true } }` 会在 IM 端直接被 `422 invalid_capability_dependencies` 拒绝，导致 `spec.md` 场景 3（“给禅开启定时任务特性”）无法按预期完成。
  - 同时，现有 `apps/im-server/src/configuration-input.ts:47-97` 的 `parseConfigurationInput` 强制要求顶层含 `display_name` 与 `profile_version`、静默忽略未知 key（不会拒绝 `workspace_root`），且传入非空 `skills` 时若未同时传 `skills_selection_mode: 'explicit_denylist'` 会报 `422 invalid skills_selection_mode`（L69）。`design.md` 未给出 `changes` 的完整允许字段白名单、各字段类型/可空规则、拒绝字段集合（如 `initial_role`、`skills_selection_mode` 非法值、未知 key、`single_thread` 下的非空 `worker_policy`、`heartbeat`/`heartbeat_json` 与 `avatar_variant` 是否允许）以及 `tool_allowlist` 的 `sanitizeStaticToolAllowlist` 口径。
- **未修后果**：下游实施者在“开启特性是否自动展开依赖”与“哪些 `changes` 字段合法/可空/应 422 拒绝”上必然猜测分叉；若按当前文档字面实现，开启 `cron_scheduling`/`computer_use`/`task_graph` 将直接撞 `422 invalid_capability_dependencies`，或误把 `skills` 省略 `skills_selection_mode` 判为非法。
- **修订方向**：
  1. 明确收口 Feature 依赖交互策略（推荐与 `agent_creation` 及 `docs/specs/gateway/agent-capabilities.md:948`“静态依赖不能被任意配置入口绕过”保持一致：服务端坚持 `validateCapabilities` 严格校验不静默猜测，修正 `design.md` L116 的错误示例，在 `get` 的 `capabilities.features` 中稳定返回 `requires: { features, tools, skills }` 与 `available`，并由工具说明和 `nano-agent-management` 明确指导 PA 开启 Feature 时同时在 `changes` 提交所需 `features`/`tool_allowlist` 且确保依赖 Skill 不在 `skills` 禁用名单中；若另选自动展开策略，则须明确区分“自动展开目标节点可用依赖”与“目标节点缺失能力时拒绝”，并与 `spec.md` L136 及 `agent-capabilities.md:948` 对齐）。
  2. 明确写出 `changes` 局部 patch 解析器的精确白名单字段（`display_name`、`description`、`default_model`、`model_fallbacks`、`reasoning_effort`、`approval_mode`、`collaboration_scope`、`skills`［自动保持 `skills_selection_mode: 'explicit_denylist'`，显式传入其他模式报 422］、`tool_allowlist`［按 `sanitizeStaticToolAllowlist` 处理］、`features`、`worker_policy`［`single_thread` 传非空报 422］，并明确 `heartbeat`/`avatar_variant` 是否在列）与显式拒绝项（`workspace_root`、`work_mode`、`initial_role`、身份/归属字段、文件受限项 `knowledge`/`memory_mode`/`dreaming` 及未知字段）。

#### `R1-C3` [CRITICAL] `deployment-prompt.md` 生产迁移路径缺少可行入口，且离线节点先写库指令与真实同步机制冲突并将造成 `operation_conflict` 指纹漂移

- **位置**：
  - `deployment-prompt.md`（L15、L16、L21-30、L34-41、L45-47）
  - `design.md`（L281-282、M1 退出标准 #4 L302）
- **证据**：
  - `deployment-prompt.md` L28 要求“优先通过已上线的 IM 管理配置更新路径（携带当前 `profile_version`，仅向 `tool_allowlist` 追加 `"agent_management"`），逐个 PA 提交更新”。核查 `apps/im-server/src/control-routes.ts:113-120, 443-501`，`PATCH /im/v1/agents/:agent_id/config` 强制经 `ctx.identity.authenticateRequest(req)` 校验**每个 PA 所属用户本人的会话/令牌**；IM Server 中并不存在跨用户触发 `ConfigOperations.update()` 的管理员接口或 CLI，部署 Agent 在生产中无法执行该步骤。
  - `deployment-prompt.md` L15 称“离线节点的 PA 可先落库待其重连同步”，既与 L29-30 自相矛盾，又与真实代码相悖：
    - `apps/im-server/src/gateway.ts:514-519` 中 `node.register` 重连**不会**把 IM SQLite 中的 `tool_allowlist_json` 覆盖下发给已存在的节点本地配置；节点实际运行从本机 `OWNER_ROOT/config.yaml` 加载 `toolAllowlist`（`apps/node/src/configuration.ts:169`）。
    - 一旦仅改 IM SQLite 而节点 `config.yaml` 未同步修改，双端 `agentConfigurationFingerprint` 立即失配；主人下一次在设置页保存 PA 配置时，节点将在 `packages/personal-assistant/src/configuration.ts:66-67` 直接以 `operation_conflict`（`Node configuration no longer matches the expected previous state`）拒绝保存。
  - 对照 `docs/changes/README.md#一次性部署提示词` 与近期同类型已验证迁移（`docs/changes/archive/feat-908-align-dsh-schedule-tools/deployment-prompt.md`、`refactor-881-skill-denylist-only/deployment-prompt.md`），当前文档还缺少：
    1. 两侧在途配置操作清零检查（IM `agent_config_operations WHERE status IN ('pending','gateway_applied','compensating')` 与节点 `<dirname(config.yaml)>/.dsh-runtime/<node_id>/configuration.sqlite3`）；
    2. 明确跳过判据（IM DB 与各节点 `config.yaml` 待迁移计数均为 0 时跳过）；
    3. `personal_agent_bindings.status = 'active'` 过滤（避免触碰未完成 `pending` 绑定）；
    4. 对已迁移 PA 清理或刷新 `agent_settings_snapshots` 中 `section = 'configuration'` 缓存快照；
    5. 明确仓外备份目录规范（如 `$OWNER_ROOT/deploy-backups/feat-925-<timestamp>`）及同时备份/更新/回滚 IM SQLite 与各节点 `OWNER_ROOT/config.yaml` 的完整闭环。
- **未修后果**：生产发版时部署 Agent 无法调用用户态 `PATCH` 接口；若被迫只改 IM SQLite（或按 L15 对离线节点先写库），将直接造成 IM 与节点配置指纹漂移，导致线上 PA 后续无法保存配置。
- **修订方向**：将 `deployment-prompt.md` 改为与 `feat-908` / `refactor-881` 一致的停服双端原子迁移流程（停服前只读盘点与跳过判据 + 两侧在途操作为 0 检查 + `b.status = 'active'` 过滤 -> 停各节点与 IM 并执行仓外完整备份 -> 单事务更新 IM `agent_profiles.tool_allowlist_json` 并清理受影响 `agent_settings_snapshots` + 以完全一致的追加顺序原子更新各节点 `OWNER_ROOT/config.yaml` 的 `agents[].tool_allowlist` 保证 `agentConfigurationFingerprint` 一致 -> 启服并执行有限只读核对），并同步更新 `design.md` M1 退出标准 #4 覆盖隔离 IM SQLite + 节点 `config.yaml` 双端副本与指纹一致性验证。

#### `R1-W1` [WARNING] `specs/gateway/agent-capabilities.md` 与 `specs/gateway/global-agent.md` 的 `MODIFIED Requirements` 丢弃了原 canonical spec 中仍适用的其余 Scenarios

- **位置**：
  - `specs/gateway/agent-capabilities.md`（L6-22）
  - `specs/gateway/global-agent.md`（L6-15）
- **证据**：
  - `docs/specs/gateway/agent-capabilities.md:321-399` 中 `PA 内置 skill 启动自举` 原有 12 个仍适用的 Scenarios（含 `内置 Computer Use Skill`、`升级刷新全部随包内置 skills`、`7 个管家类内置 Skill 与 PA 专属生态入口均自动对所有 Worker 隐藏且独立目录可执行脚本` 等），delta-spec 仅保留了 1 个新 Scenario；同文件 L1281-1313 `Global 的一级执行者获得独立工作能力，二级沿用原生子 agent` 原有需求正文与 5 个 Scenarios，delta-spec 丢弃了需求正文与前 4 个 Scenarios。
  - `docs/specs/gateway/global-agent.md:420-471` 中 `主 Agent 将完整独立事项交给单一内部执行者负责` 原有需求正文与 9 个 Scenarios，delta-spec 仅保留了 `派工与续派保留原话和可读材料` 1 个 Scenario。
- **未修后果**：按 delta-spec 归并回 canonical specs 时会覆盖丢失既定产品契约，导致后续回归核对或归档产生偏差。
- **修订方向**：在 `MODIFIED Requirements` 中完整保留对应 Requirement 的正文与全部仍适用的既有 Scenarios（同步更新相关条款中的 `personal/` 与 `agent_management` 措辞）。

#### `R1-W2` [WARNING] `get` 在线读取的局部降级、模型可见输出去冗余及未加载 Skill 时的参数自包含性未闭合（含 Agent Context 设计审查）

- **位置**：
  - `design.md`（工具 Schema L140-162、接口与数据流 L176-182、Agent Context 影响分析 L228-230）
- **证据**：
  - **局部故障降级缺失**：`design.md` L178 在 `node.online === true` 时并行拉取 `readAgentCatalog` 与 `node.agent.role.request`，未定义单侧失败处理。核查真实代码：
    - 若目标 Agent 使用 `legacy` 记忆模式，`packages/dsh-integration/src/index.ts:799` 返回 `{ error: 'role_unavailable' }`；
    - 若目标 Agent 尚无 `workspace_root`（`apps/im-server/src/control-routes.ts:81-84` `requiredWorkspace` 抛 `409`）、目标节点正在升级（`ctx.updates?.gate(node)`）或目录检查超时，朴素 `Promise.all` 会令整个 `get` 失败，连已知 `workspace_root` 与持久化配置都无法返回。
    - `control-routes.ts:602` 对离线、升级中与角色不可读统一返回 `role_unavailable`，未按 `spec.md` 要求清晰区分 `agent_node_offline` 与 `node_updating` / `role_unavailable`。
    - 若目标 Agent 存在在途 `agent_config_operations`（`pending`/`gateway_applied`，如 `RelayDeliveryError(unknown)` 之后），`get` 未说明参考 `control-routes.ts:352-353` 暴露 `pending_operation` 或触发恢复。
  - **模型可见面冗余与语义混淆（Agent Context 设计判断）**：
    - `design.md` L177 在线 `get` 同时返回 `agent`、`capabilities` 与 `display`。对照 `apps/im-server/src/agent-settings.ts:99-121` 与 `apps/im-server/src/agent-creation.ts:31-90`，三者高度重复：在线时 `capabilities` 与 `display` 会重复返回全部 40+ 个 Skill（含整个 Lark bundle）和 20+ 个 Tool 的完整描述，并夹带前端 `label_i18n`/`help_i18n` 原始键、`location` 绝对路径及 `space_id`/`owner_id` 等无用内部字段；更重要的是，`agent.skills` 是**禁用名单**而 `display.skills[].enabled` 是**启用布尔值**，两者并列呈现极易诱发模型把已启用列表写入 `changes.skills` 造成反向全禁。
    - 工具 Schema 中 `changes` 仅为无结构说明的 `additionalProperties: true`，且未在工具 description 或 `get` 中提供字段语义兜底；一旦用户关闭 `nano-agent-management` Skill 或上下文换窗后未重读 Skill，模型缺乏字段名、禁用名单语义及高影响确认规则的最小兜底指引。
- **未修后果**：legacy 记忆模式 Agent 或目录瞬时超时会让 `get` 整体报错；在线 `get` 单次向主 PA 注入过量重复噪声并增加误用 `skills` 禁用名单的高危风险。
- **修订方向**：
  1. 明确 `get` 对 `catalog` 与 `role` 独立容错结算（单侧失败/更新中/legacy/空 `workspace_root` 分别降级，不影响返回持久化 `agent` 与 `workspace_root`），并透出可选 `pending_operation`；`get_role`/`update_role` 先按 `settingsConnection` 与 `updates.gate` 区分 `agent_node_offline`、`node_updating` 与 `role_unavailable`。
  2. 为 `get` 定义面向模型的去冗余投影契约：在线时返回精简 `agent` + 面向修改的紧凑 `capabilities`（保留 `models`［含 `reasoning`］、`platform_default_model`、`inherited_approval_rules`、`features`［含 `key`/`default_on`/`available`/`requires`，去除 `label_i18n`/`help_i18n`］、紧凑 `tools`/`skills`、`worker_runtimes`）+ `role`，不再在线重复附带整份 `display`（`display` 仅在离线 `last_known` 时作为上次确认只读摘要提供）；并在 `agent_management` 工具 description 中用极简一句话写明 `skills` 为禁用名单及高影响改动（放宽协作范围/改审批/大改或清空 `ROLE.md`）先确认的兜底规则。

#### `R1-W3` [WARNING] `PersonalAgentManagement` 服务端授权、空间隔离、删除态、只读 `urls.chat` 及写前二次复核需补齐

- **位置**：
  - `design.md`（关键决策 #4 L126-129、接口与数据流 L176-182、主流程时序图 L211）
- **证据**：
  - 核查 `apps/im-server/src/control-routes.ts:25, 315-318` 与 `apps/im-server/src/identity.ts:73-76, 82-84`：IM 对 Agent 的访问除 `owner_id` 与 `is_stale=0` 外，还强制校验 `canAccessSpace(ownerAccount(db, owner_id), profile.space_id)`（例如用户公司成员资格被暂停后不得读写 `company:default` 空间下的 Agent）及节点归属 `n.owner_id = owner_id`；且正在删除中的 Agent（`agent_deletions`）在 `is_stale=1` 前仍存在行，需与 `control.ts:222` 一致在读写边界明确排除或拒写（尤其是 `get_role`/`update_role`）。
  - 核查 `apps/im-server/src/personal-agent.ts:521-529`：`pa.agent.creation` 在 `ops.serialized` 排队进入真实写入前复核 `this.authority`、`requireLifecycle` 与 `this.ownerMessage`，且在 `await` 返回后再复核一次 `this.authority`，防止排队期间解绑/换代/撤回的 TOCTOU 竞争；`design.md` 未在 `update`/`update_role` 中明确同等二次复核。
  - `design.md` L176/L177/L180 包含 `urls: { settings, chat? }`，未说明 `chat` 必须为纯只读查询既有 1:1 私聊，防止实施者仿照 `personal-agent-creation.ts:100` 在 `list`/`get` 中误调用 `createConversation` 产生写库副作用。
- **未修后果**：存在公司空间资格暂停后越权访问、删除中 Agent 被修改 `ROLE.md`、写排队期间 TOCTOU 越权或只读查询意外新建会话的风险。
- **修订方向**：在 `design.md` 中明确 `PersonalAgentManagement` 的统一目标守卫（`owner_id` + `is_stale=0` + `canAccessSpace` + 节点归属 + `!isPersonalAgent` + `agent_deletions` 排除/拒写）、写操作串行队列内写前与返回后复核 `authority` / `requireLifecycle` / `ownerMessage`，以及 `urls.chat` 纯只读查询约束。

#### `R1-W4` [WARNING] `approval.ts` 外部事件写操作 fail-closed 边界、`nanoassistant-docs/references/overview.md` 同步与 Group 1 运行时 Context 观察点漏列

- **位置**：
  - `design.md`（涉及范围 L19/L26、本次审查安排 L256、M1 范围 L302）
- **证据**：
  - 核查 `packages/dsh-integration/src/policy/approval.ts:258-266, 271-275, 298-308`：`propose_event_source`、`external_credential` 与 `dynamic_mcp` 均在 `external_event` 轮次直接 fail-closed 拒绝写动作，且高敏工具被排除在 `alwaysAllowTools`（L304）之外；`design.md` L19 仅说明 `agent_management` 写动作沿用既有审批链，未明确在 `external_event` 轮次直接拒绝（防止外部事件夹带历史 `source_message_id` 进入分类器）与排除 `alwaysAllowTools`。
  - 核查 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/overview.md:11, 21`：该文件列举随包专项内置 Skill 及 PA 核心能力概述（目前仅写“聊天创建独立 Agent”），未纳入 `design.md` L26 与 M1 的同步清单。
  - 按 `agent-context-review`（设计模式）要求，Group 1 的 `agent-context-review` 须明确实现后需亲自读取验证的出站请求与工具结果观察面（而非仅写“上下文快照断言”）。
- **未修后果**：`external_event` 轮次下少一层审批前硬防线；随包产品手册 `overview.md` 与其他参考页不一致；实施后 Context 审查缺少明确的真实请求/工具输出观察清单。
- **修订方向**：在 `design.md` 补充 `approval.ts` 的 `external_event` 写拦截与 `alwaysAllowTools` 排除；将 `nanoassistant-docs/references/overview.md` 加入同步范围；在 Group 1 审查安排中明确实现后必须亲读检查：① 主 PA 首次请求的 tool schema 与 `personal/` Skill 索引；② 在线/离线 `get` 返回注入下一轮模型请求时的实际载荷；③ 普通 Global/SingleThread Agent 与 Worker 请求中完全不含 `agent_management` 和 `nano-agent-management`。

---

### Recommendations

- **`R1-R1`（契约与错误兜底细节）**：
  - `PersonalAssistant.manageAgent()` 建议仅对写动作（`update`/`update_role`）捕获 `RelayDeliveryError(unknown)` 并返回 `{ status: 'unknown', agent_id, message }`，只读查询（`list`/`get`/`get_role`）断线直接报错重试即可。
  - `packages/product-contracts/src/runtime-product-call.ts` 中 `content` 必须使用 `text.optional()`（不可使用 `id.optional()`，因空串 `""` 用于清空 `ROLE.md`）；`im-gateway-inputs.ts` 中沿用该文件既有本地 schema 名称 `number.positive()`（而非文档草拟的 `integer`）。
- **`R1-R2`（`list` 信息完整度）**：
  - `list` 返回建议补充 `node_alias`（或将 `node_name` 规范为 `alias ?? node_name ?? node_id`）及 `lifecycle_desired`（标识已停用助手），帮助 PA 在盘点场景一次说清每个助手的电脑名称与启停状态，减少逐个追查 `get` 的调用次数。


### Author Resolutions

- **`R1-C1` — `accepted`**：已核实 `apps/node/src/configuration.ts:122-132` 与 `apps/node/src/capabilities.ts:5-11`。将 `nano-agent-management` 移至既有 PA 专属托管分区 `packages/personal-assistant/assets/personal-skills/nano-agent-management/` -> `builtin-skills/personal/`（`ROOT_ONLY_BUILTIN_SKILLS` 保持 7 个不变），并在 `apps/node/src/capabilities.ts` 的 `isDefaultOnBuiltinSkill` 中与 `nano-pa-ecosystem` 同口径设为 `!!agent?.personal`。已同步更新 `design.md`（涉及范围、架构总览、关键决策 #1、Agent Context、五端矩阵、M1 范围与退出标准）及 `specs/gateway/agent-capabilities.md`。
- **`R1-C2` — `accepted`**：已核实 `apps/im-server/src/control.ts:231-236` 与 `configuration-input.ts:47-97`。修正 `design.md` 关键决策 #2 与接口契约：服务端坚持 `validateCapabilities` 严格静态依赖校验，修正时序图与说明中仅传 `features` 的错误示例，要求开启带依赖 Feature 时同次在 `changes` 提交所需 `features`/`tool_allowlist` 且不禁用依赖 Skill；同时精确收口 `changes` 12 个允许字段（含 `skills` 自动固定 `explicit_denylist`、`tool_allowlist` 经 `sanitizeStaticToolAllowlist` 清洗、`single_thread` 拒非空 `worker_policy`）与显式 `422` 拒绝清单（`workspace_root`/`work_mode`/`initial_role`/file-only 记忆项/身份元数据与未知键/空对象）。
- **`R1-C3` — `accepted`**：已核实 `control-routes.ts:113-120`、`gateway.ts:514-519`、`packages/personal-assistant/src/configuration.ts:66-67` 及 `feat-908` 归档迁移范式。重写 `deployment-prompt.md` 为停服双端原子迁移流程（停服前 3 项只读盘点含 `b.status='active'` + 跳过判据 + 两侧在途操作清零检查 -> 停服并仓外备份 IM SQLite 与节点 `config.yaml` -> 单事务更新 IM `tool_allowlist_json` 并清理受影响 `agent_settings_snapshots` + 确定性一致顺序原子更新节点 `OWNER_ROOT/config.yaml` 保 `agentConfigurationFingerprint` 一致 -> 启服有限只读核对），并同步更新 `design.md` 的一次性部署迁移与 M1 退出标准 #4。
- **`R1-W1` — `accepted`**：已在 `specs/gateway/agent-capabilities.md` 与 `specs/gateway/global-agent.md` 的 3 个 `MODIFIED Requirements` 中完整保留原 canonical spec 的需求正文与全部仍适用的既有 Scenarios。
- **`R1-W2` — `accepted`**：已在 `design.md` 接口与数据流及 Agent Context 中明确 `get` 对 `catalog` 与 `role` 独立容错结算、`pending_operation` 透出、`get_role`/`update_role` 精确区分 `agent_node_offline`/`node_updating`/`legacy_memory_mode`/`role_unavailable`；定义在线去冗余投影（精简 `agent` + 紧凑 `capabilities`，剔除前端 `label_i18n`/`help_i18n` 与在线重复 `display`，不混出与禁用名单相反的 `enabled` 布尔值）；并在工具 `description` 补齐 `skills` 禁用名单、Feature 依赖与高影响改动确认的最小兜底说明。
- **`R1-W3` — `accepted`**：已在 `design.md` 关键决策 #4 与 M1 退出标准补齐 `PersonalAgentManagement` 统一目标守卫（`owner_id` + `is_stale=0` + `canAccessSpace` + 节点归属 + `!isPersonalAgent` + `agent_deletions` 排除/拒写）、写操作串行队列内写前/返回后双阶段复核（`authority`/`requireLifecycle`/`ownerMessage`）以及 `urls.chat` 纯只读查询约束。
- **`R1-W4` — `accepted`**：已在 `design.md` 补齐 `approval.ts` 的 `external_event` 写拦截与 `alwaysAllowTools` 排除；将 `nanoassistant-docs/references/overview.md` 纳入同步范围与 M1 范围；在 Group 1 审查安排中补齐实现后必查的真实模型请求与工具返回载荷观察清单。
- **`R1-R1` — `accepted`**：已采纳。`PersonalAssistant.manageAgent()` 仅对写动作捕获 `RelayDeliveryError(unknown)`；`runtime-product-call.ts` 中 `content` 采用 `text.optional()`；`im-gateway-inputs.ts` 中 `expected_profile_version` 采用 `number.int().positive()`。
- **`R1-R2` — `accepted`**：已采纳。`list` 返回已规范 `node_name`（`alias?.trim() || node_name?.trim() || node_id`）并补充 `lifecycle_desired`。


---

## Round 2

### Metadata

- **reviewer_target**: `change-design-reviewer`（独立设计审查 subagent `c7be0906-9c41-4cd0-9521-b4c541727854`，结合 `agent-context-review` 设计模式）
- **review_mode**: `delta`
- **mode_reason**: 本轮为 R1 缺陷修复复审；需求（`spec.md`）、整体架构分层、`specs/im/personal-agent.md` 与 `specs/gateway/personal-agent.md` 均未改动，改动聚焦于 `design.md` 的 Skill 托管分区 / `changes` 白名单与依赖契约 / `get` 容错与去冗余投影 / 安全守卫与审批边界、`deployment-prompt.md` 停服双端迁移重写，以及 `specs/gateway/{agent-capabilities,global-agent}.md` 的既有 Scenarios 恢复，故按 `delta` 模式核验所有历史问题闭环与新增条款的无回归性。
- **started_at**: `2026-12-10T17:42:36+09:00`
- **completed_at**: `2026-12-10T17:43:40+09:00`
- **duration**: `1m 04s`

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING / 1 Recommendation**

---

### Coverage 与证据

1. **本轮展开核查的变化与波及范围**：
   - `design.md` 全文（含 L11-33 涉及范围、L108-160 关键决策 #1–#5、L163-250 工具定义/跨层协议/时序图、L252-274 Agent Context 影响分析、L286-291 审查安排、L311-316 一次性部署迁移、L334-336 M1 范围与退出标准）。
   - `deployment-prompt.md` 全文（L1-111）：对照 `docs/changes/README.md#一次性部署提示词`、`apps/im-server/src/gateway.ts:514-519`、`apps/node/src/configuration.ts:169`、`packages/personal-assistant/src/configuration.ts:66-67` 及 `feat-908` / `refactor-881` 归档范式逐条核对路径解析、前置条件、3 项只读盘点与跳过判据、两侧在途操作清零、停启顺序、仓外备份、确定性双端一致追加、中断继续/回滚及隔离与生产验证边界。
   - `specs/gateway/agent-capabilities.md`（L1-108）与 `specs/gateway/global-agent.md`（L1-58）：逐条对照 canonical specs（`docs/specs/gateway/agent-capabilities.md:321-399, 1281-1313` 与 `docs/specs/gateway/global-agent.md:420-471`），确认所有仍适用正文与 Scenarios 均完整保留，且 `personal/` 与 `agent_management` 增量条款一致。
   - Agent Context 设计模式复核：`nano-agent-management` 移入 `builtin-skills/personal/` 彻底消除对非 PA Agent 的索引污染；`get` 在线输出已剔除 `owner_id`/`space_id`、`label_i18n`/`help_i18n` 与重复 `display` 且不再混出反向 `enabled` 布尔值；工具 `description` 自带未加载 Skill 时的禁用名单/Feature 依赖/高影响确认兜底；Group 1 已补齐 3 项实现后必读的真实模型请求与工具返回检查点。
2. **未受影响项（`retained_from: Round 1`）**：
   - `spec.md` 需求覆盖与用户定稿约束（未变更，`retained_from: Round 1`）。
   - 跨包依赖边界（`AGENTS.md` / `SPEC.md` 红线）、独立工具 `agent_management` 拆分方向、单 Milestone（M1）切分与五端原型边界判断（`retained_from: Round 1`）。
   - `specs/im/personal-agent.md` 与 `specs/gateway/personal-agent.md` 锚定与条款核对（未变更，`retained_from: Round 1`）。

---

### 历史问题闭环

| Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted`：移至 `assets/personal-skills/nano-agent-management/` -> `builtin-skills/personal/`，对齐 `apps/node/src/capabilities.ts` 的 `isDefaultOnBuiltinSkill` | 已核实 `design.md:15, 27, 50, 78, 108-112, 256, 284, 336` 与 `specs/gateway/agent-capabilities.md:10, 69, 74, 108`：`root/` 保持 7 个不变，`personal/` 含 `nano-pa-ecosystem` 与 `nano-agent-management`，复用 `apps/node/src/configuration.ts:130` 的 `personal` + `audience: 'root_only'` 双重门控，并在 `apps/node/src/capabilities.ts` 对齐 `default_on` | **closed** |
| `R1-C2` | `accepted`：坚持 `validateCapabilities` 强静态依赖校验，精确收口 `changes` 12 字段白名单与显式 422 拒绝清单 | 已核实 `design.md:115-143, 181, 242`：修正了 `cron_scheduling` 示例与时序图（同次携带所需 `tool_allowlist`），完整列明 12 个允许字段（含 `skills` 自动固定 `explicit_denylist`、`tool_allowlist` 清洗、`single_thread` 拒非空 `worker_policy`）与不可变/受限/未知字段显式 422 拒绝规则 | **closed** |
| `R1-C3` | `accepted`：重写 `deployment-prompt.md` 为停服双端原子迁移并同步 `design.md` 与 M1 退出标准 #4 | 已核实 `deployment-prompt.md:1-111` 与 `design.md:311-316, 336`：去除不可执行的在线用户态 `PATCH` 与危险的“离线先写库待重连同步”，补齐 `b.status='active'` 3 项只读盘点、跳过判据、两侧在途操作清零、仓外备份、IM 单事务更新+快照清理与节点 `config.yaml` 同序原子更新及双端指纹一致性隔离验证 | **closed** |
| `R1-W1` | `accepted`：恢复 3 个 `MODIFIED Requirements` 的原正文与全部仍适用 Scenarios | 已核实 `specs/gateway/agent-capabilities.md:8-108`（完整保留 12 + 5 个 Scenarios 与原正文）与 `specs/gateway/global-agent.md:8-58`（完整保留原正文与全部 9 个 Scenarios），增量修订准确 | **closed** |
| `R1-W2` | `accepted`：补齐 `get` 单侧降级、`pending_operation`、错误细分、在线去冗余投影与工具 `description` 兜底 | 已核实 `design.md:145-147, 167-168, 209-216, 260-264`：`catalog`/`role` 独立结算降级、`get_role`/`update_role` 区分 `agent_node_offline`/`node_updating`/`role_unavailable`、在线不重复附带 `display` 且去除 `label_i18n`/`help_i18n` 与冲突 `enabled` 布尔值，工具 `description` 自包含兜底规则 | **closed** |
| `R1-W3` | `accepted`：补齐统一目标守卫、写队列内双阶段复核与 `urls.chat` 纯只读约束 | 已核实 `design.md:151-156, 208, 245, 336`：明确涵盖 `canAccessSpace`、节点归属、`agent_deletions` 排除/拒写、写前与返回后复核 `authority`/`requireLifecycle`/`ownerMessage` 及 `urls.chat` 纯只读 SQL 查询 | **closed** |
| `R1-W4` | `accepted`：补齐 `approval.ts` 外部事件写拦截与 `alwaysAllowTools` 排除、`overview.md` 同步与 Group 1 运行时观察点 | 已核实 `design.md:21, 28, 155, 270, 290, 336`：各项均已明确落位并同步至 M1 范围与退出标准 | **closed** |
| `R1-R1` / `R1-R2` | `accepted`（可选建议均已采纳） | 已核实 `design.md:12, 25, 197, 201, 207-208, 306` 均已合入 | **closed** |

---

### Issues

无（0 CRITICAL / 0 WARNING）。

---

### Recommendations

- **`R2-R1`（实施期两处字面符号对齐提示，不阻断）**：
  1. `design.md` L208 中 `lifecycle_desired` 举例写成 `active / disabled`，实施时请直接沿用中心 `agent_lifecycle` 真实枚举值 `'enabled' | 'disabled'`（见 `apps/im-server/src/gateway.ts:541, 1025`），避免再引入一层同义词映射。
  2. `design.md` L201 中 `im-gateway-inputs.ts` 的局部辅助 `number` 已定义为 `z.int()`（`packages/product-contracts/src/im-gateway-inputs.ts:12`），实施时直接写 `number.positive()` 即可（同文件 L77 `seq: number.positive()`）。


### Author Resolutions

- **`R2-R1` — `accepted`**：采纳为实施期约束（不修改已通过 R2 审批的设计文档）：M1 实施时 `lifecycle_desired` 直接沿用 `agent_lifecycle.desired` 既有枚举 `'enabled' | 'disabled'`，`im-gateway-inputs.ts` 直接沿用局部 `number.positive()`。
