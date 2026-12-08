# feat-892: 通用安全凭据交接、动态 MCP 挂载与受控 CLI 凭据交付 — 技术方案

> 对齐: [spec.md](spec.md) v1

## Changelog

<!-- design 阶段保持空；仅实施阶段发现 design 需变更并影响后续里程碑时追加。 -->

## 现状分析

### 涉及范围

- **共享契约层（`packages/product-contracts/`）**：聊天消息上的 `credential_requests` 投影、IM HTTP 提交/取消契约、Gateway ↔ IM 通用凭据与唤醒帧、Node ↔ DSH 控制 RPC、运行时 `session.submit` 凭据续办来源、`fixedTools()`（补齐 `single_thread` 与 `global` 根角色）。
- **端到端加密与跨端向量（`packages/channels/src/channel-credentials.ts`、`src/IM/shared/credential-handoff-vectors.json`）**：沿用节点 X25519 密钥对与既有 6 字段 AAD（线协议键保持 `consumer_id`，对应逻辑 `target_id`）及 `fields[].key`，确保 Node、Web、iOS 三端共享加密测试向量 100% 兼容。
- **中心服务（`apps/im-server/`）**：`schema.sql`、`credential-requests.ts`、`gateway.ts`、`personal-agent.ts`、`message-records.ts`、`agent-deletion.ts`、`server.ts`、`db.ts`、`context.ts`——提供面向 **PA 与普通 Agent 一对一私聊** 的凭据请求生命周期、待验 `mount_spec_json` 持久化、密文中继、多端 422/409 收敛、活态鉴权、PA 外部通道回链、持久唤醒队列（PA 沿用 `pa_source_events`，普通 Agent 新增 `agent_credential_wakeups`）及 `purgeCenterExecution()` 永久删除清理。
- **节点网关与产品层（`apps/node/`、`packages/personal-assistant/`）**：
  - `apps/node/src/main.ts`、`runtime-partitions.ts`、`capabilities.ts`：解密 `node.credential.handoff`、按 `agentId` 路由到对应运行时分区（`personal:*` 或 `ordinary`）、转发普通 Agent 凭据唤醒拉取/确认、向所有分区传递 `nodeDshHome` 与 `channelKeyPath` 以启用文件/附件路径守卫。
  - `packages/personal-assistant/src/global-agent.ts`、`single-thread.ts`、`tool-references.ts`：在 PA、`ordinary global`、`ordinary single_thread` 三类会话上统一承接 `product.call` 凭据请求/清理与终态唤醒续办（其中 `single_thread` 通过合成 `RelayInput` 经 `store.receive` + `session.submit` + `reconcile` 保证回复完整发布到 IM）。
  - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md`：同步更新第 36 行固定工具面与第 68 行移除「MCP 尚未纳入当前开发入口的支持承诺」，准确说明通用安全凭据卡片、动态 MCP 按需挂载/卸载与 CLI 受控凭据交付边界。
- **DSH 集成层（`packages/dsh-integration/`）**：
  - 在 `packages/dsh-integration/package.json` 显式声明新增依赖 `@deepseek-ai/dsh-mcp-client: "0.2.2-rc.5"` 与 `@deepseek-ai/dsh-sandbox: "0.2.2-rc.5"`（严格仅使用公开 `exports`）。
  - `src/credentials/`：`keys.ts`、`handoff-service.ts`、`guard.ts`、`redaction.ts`、`resume.ts`、`cli-runner.ts`——按 `(agentId, consumerId, slotId)` 严格隔离的原子凭据槽存储、目标绑定校验、Layer 1 文件/附件路径守卫、`SecretRedactionRegistry`（覆盖 `tools/post-execute`、error `block` 重建、PTC `value` / `tools/ptc-dispatch-log` 与 `tool-presentation.ts` 出口）、续办活态校验器、受控 CLI 单次凭据执行器。
  - `src/mcp/dynamic-mcp.ts`：挂载在每 `agentId` 独立 `PresetScope`（`preset.ctx`）上的动态 MCP 管理器，配合独立隔离的每 `(agentId, targetBinding)` 内存 `credentials` 适配器完成无落盘 `probeServer` 探活、热挂载/卸载、跨重启/跨会话静默重连持久化（`nano_dynamic_mcp` storageDomain，不含明文）与撤销清理。
  - `src/index.ts`、`agent-config.ts`、`product-bridge.ts`、`capabilities.ts`、`tool-presentation.ts`、`policy/approval.ts`、`agent-deletion.ts`：挂载根会话专属工具 `external_credential` 与 `dynamic_mcp`、更新 `ToolSelection`（动态 MCP 纳入根 Agent 且显式排除所有子 Agent/Worker）、更新 `NanoApproval`（续办轮路由、`alwaysAllowTools` 排除、无人值守/外部事件独立 fail-closed）与 `agent.deletion.purge` 清理。
- **客户端（`src/IM/frontend/`、`src/IM/ios/`）**：Web/Desktop 与原生 iOS 均提供统一聊天内受保护凭据卡片（含请求方标识、`target_display` 窄屏清晰展示、按 `privacy_notice_kind` 分级的诚实隐私提示、密文输入、安全来源检查、422 原地修正、409 终态收敛、退出/卸载清零）。

### 既有约束

- **架构红线（`AGENTS.md` / `SPEC.md` / `tests/contract/test_runtime_dependency_contract.py`）**：
  - 仅 `packages/dsh-integration` 可 import `@deepseek-ai/*`，且每个引用的 `@deepseek-ai/*` 包均须声明在 `packages/dsh-integration/package.json` `dependencies` 中并仅通过精确 `exports` 键导入；禁止 runtime fork/patch（无 `patchedDependencies` / `.pnpmfile.cjs`）或 private import。
  - `apps/node` 仅经 `@nano/dsh-integration/client` 通信；PA / Channels / IM 不 import DSH。
- **多分区与共享宿主事实**：
  - PA 独占 `personal:<bindingId>:<epoch>` 分区；所有普通 Agent 共享 `'ordinary'` DSH 进程、同一份 `.credentials.yaml` 与同一份 `storageDomain`。因此凭据键空间、内存槽表、目标绑定、动态 MCP 持久化表与删除清理均强制以 `agentId` 为第一维键。
- **DSH `0.2.2-rc.5` 运行时精确语义**：
  - **`dsh-tools.restrict()` 作用域边界**：注册在 `agent.ctx` 自身层（`own.tools`）的工具不在 `restrictableNames` 内，传入 `agent.ctx.tools.restrict({ allow })` 会直接抛出 `Error: tools.restrict() names unknown global tool`。而注册在 per-`agentId` `PresetScope`（`preset.ctx`，与 `WorkspaceExtensions` 相同）的工具落在 `inherited` / `restrictableNames` 层，既支持 `ToolSelection.refresh()` 安全调用 `restrict({ allow })`，又能跨 `Session` 与 `/new` 存活且对不同 `agentId` 天然隔离。
  - **`tools/post-execute` 与 `dsh-spill-policy` 交互**：
    - `result.isError === true` 时，返回 `{ kind: 'accept', content }` 不会改写 `result.error.message`；返回 `{ kind: 'block', feedback }` 会同步重建 `result.error.message`（此时需主动有界截断防止绕过 spill）。
    - 原生调用（`exec.parent === undefined`）成功时，返回 `{ kind: 'accept', value }` 会绕过 `dsh-spill-policy`，而返回 `{ kind: 'accept', content }` 则保留未脱敏的 `result.value`（被 `tool-presentation.ts:62` 直接读取投射到聊天卡片），且 DSH 禁止同时返回 `value` 和 `content`。因此原生成功路径采用「`post-execute` 替换 `content`（保留 `spill-policy`）+ `tool-presentation.ts` 出口统一经 `SecretRedactionRegistry` 脱敏」，PTC 路径返回 `{ kind: 'accept', value }` 并同步钩住 `tools/ptc-dispatch-log`。
  - **`dsh-sandbox`**：`confine()` 仅接受 `ConfinedSandboxMode`（`read-only | workspace-write`），不接受 `danger-full-access`，调用前必须通过 `ctx.sandboxPolicy.resolve({ session })` 分流；沙箱仅限制文件写入，不限制文件读或网络出站。
  - **`dsh-mcp-client`**：`probeServer` 仅在 `expandTemplates: true` 时脱敏诊断并通过 `ctx.get('credentials').resolve(ref)` 解析凭据；正常工具结果与资源读取不脱敏。
- **IM 主人身份与旁观者边界**：
  - `agent_profiles.owner_id` 是归属 `owner_id`，不必然等于 `users.id`；必须使用 `ownerAccount(db, agentProfile.owner_id)?.id`（与 `event-source-proposals.ts:141` 一致）核验普通 Agent 1:1 私聊的真人参与者恰为 `{ ownerUserId, agentUserId }`，防止旁观者或非主人同事向主人节点写入凭据。

### 可复用能力

- **复用并去耦（`unit/feat-873-pa-ecosystem-entry` 本地分支 66 个通用文件）**：
  - `packages/channels/src/channel-credentials.ts`、`src/IM/shared/credential-handoff-vectors.json`、Web `CredentialRequestCard` + `@noble/*`、iOS `ChatMessageView.swift` + `CredentialHandoffCrypto.swift` 直接复用，**保持 AAD 键 `consumer_id` 与字段键 `fields[].key` 与现有跨语言加密向量完全一致**，仅向后兼容扩展 `delivery_mode` / `target_display` / `requester_display_name` / `privacy_notice_kind` 展示字段。
  - `packages/dsh-integration/src/credentials/{keys.ts,handoff-service.ts,guard.ts}` 原子 `modifyRecord`、watermark/clear-fence 与 Layer 1 路径守卫复用，升级为全链路 `agentId` 隔离，清除硬编码的 `AMAP_MAPS_API_KEY` / `TRIPAI_API_KEY` / `tripai-skill`。
  - `apps/im-server/src/credential-requests.ts` 状态机、422/409 收敛、PA 外部通道回链与防重放复用，改造为支持 `binding_id NULL`（普通 Agent）+ `agent_credential_wakeups` 持久唤醒 + 待验 `mount_spec_json` 持久化，删除 `pa_ecosystem_auth_sessions` 耦合段。
- **复用 DSH 原生能力**：
  - `@deepseek-ai/dsh-mcp-client`（`apply`、`probeServer`）、`@deepseek-ai/dsh-credentials`（`GrantRecord` + `modifyRecord`）、`@deepseek-ai/dsh-subprocess`、`@deepseek-ai/dsh-sandbox`、`@deepseek-ai/dsh-sandbox-policy`。
- **明确不复用**：彻底不引入旧 `feat-873` 分支的 `packages/dsh-integration/src/ecosystem/**`（`pa_ecosystem` 业务转发与 6 家硬编码 adapter）、`EcosystemAuthOutbox` 与 `pending_ecosystem_auth_resolutions`。

### 相关历史

- `feat-873-pa-ecosystem-entry`（本地未合入分支）：首版验证了跨端加密卡片与 IM 状态机，但误建 `pa_ecosystem` 业务封装且仅支持 PA。本 unit 提炼其通用凭据层、补齐普通 Agent 与原生动态 MCP/CLI；修订后的 `feat-873` 在同一 worktree 中紧随本 unit 交付纯目录 PA 生态 Skill。
- `feat-883`、`feat-885`、`feat-890`：确立 `origin/develop` 上 `ToolSelection` 固定工具、iOS 聊天体验与 `NanoApproval` 来源鉴权基线。

## 架构总览

采用「**上半段统一（采集、加密投递、按 Agent+目标隔离存储、撤销、全出口精确脱敏）+ 下半段按协议分流消费（MCP 宿主代建连接 / CLI 单命令受控交付 / SSH 契约预留）**」架构：

```mermaid
flowchart TB
  subgraph Clients["Web / Desktop / iOS（PA & 普通 Agent 1:1 私聊）"]
    Card["统一受保护凭据卡片<br/>请求方 + target_display + 分级隐私提示<br/>X25519+HKDF+AES-256-GCM 密封（AAD: consumer_id）"]
  end

  subgraph IM["apps/im-server（不持明文）"]
    CR["CredentialRequests 服务<br/>状态机 · 422/409 收敛 · mount_spec_json 持久化<br/>PA 外部通道回链 · ownerAccount 主人核验"]
    WakePA["pa_source_events（PA 持久唤醒）"]
    WakeOrd["agent_credential_wakeups（普通 Agent 持久唤醒）"]
  end

  subgraph Node["apps/node + packages/personal-assistant"]
    Relay["node.credential.handoff 解密路由<br/>channel-credentials-v1.pem"]
    Router["GlobalAgent / SingleThread（合成 RelayInput）续办"]
  end

  subgraph DSH["packages/dsh-integration（personal:* 与 ordinary 分区）"]
    Store["NanoCredentialStore<br/>按 (agentId, consumerId, slotId) 隔离<br/>原子 GrantRecord + clear-fence"]
    Guard["Layer 1 路径守卫（ctx.tools.guard）"]
    Redact["SecretRedactionRegistry<br/>post-execute（含 block 净化 error）+ PTC + tool-presentation"]
    MCP["DynamicMcpService（PresetScope: preset.ctx）<br/>内存隔离 credentials 适配器 · 无落盘 probeServer<br/>storageDomain 持久化 · 仅根 Agent 可见"]
    CLI["external_credential.run_cli<br/>target_binding 校验 + NanoApproval + sandboxPolicy<br/>单次临时 env / 0600 文件（结束即删）"]
    SSH["SSH 消费契约预留<br/>ssh_agent / askpass / ephemeral_key"]
  end

  Card -- "密文提交 / 取消" --> CR
  CR -- "node.credential.handoff" --> Relay
  Relay -- "按 agentId 路由 stdio RPC" --> Store
  CR -- "PA 终态" --> WakePA --> Router
  CR -- "普通 Agent 终态" --> WakeOrd --> Router
  Store --> MCP
  Store --> CLI
  Store -. "契约预留" .-> SSH
  Store -- "注册精确值 + URL 编码" --> Redact
  MCP --> Redact
  CLI --> Redact
  Guard -. "阻断读凭据库/私钥" .-> DSH
```

- **Before**：无聊天内受保护凭据卡片；无按需动态挂载官方 MCP；普通 Agent 与 PA 均无法在凭据不进上下文前提下消费外部 MCP/CLI。
- **After**：PA 与普通 Agent 的主人 1:1 私聊共享同一套通用凭据基础设施；模型仅通过 `external_credential` 与 `dynamic_mcp` 两个根工具管理凭据与原生连接，业务执行完全走官方原生 MCP 工具或受控 CLI，全出口精确脱敏。

## 关键决策

### 1. 仅向根会话暴露两个通用工具：`external_credential` 与 `dynamic_mcp`，全模式（`global` + `single_thread`）纳入 `fixedTools`

- **决策**：新增 `external_credential`（`status` / `request` / `clear` / `run_cli`）与 `dynamic_mcp`（`list` / `mount` / `unmount`），写入 `fixedTools()` 覆盖 `global`（`root` / `personal`）与 `single_thread`（`root`）全部根角色，加入 `MAIN_AGENT_EXCLUSIVE_TOOLS`，并在 `ToolSelection.refresh()` 对所有子 Agent 与 Worker（DSH Worker 及外部 CLI Worker）硬禁用。
- **理由**：解决 `single_thread` 默认带 `tool_allowlist_json = '[]'` 导致看不到基础设施工具的问题，同时确保子 Agent/Worker 绝不越权发起凭据卡片或修改宿主挂载。

### 2. `DynamicMcpService` 挂载在 per-`agentId` `PresetScope`（`preset.ctx`）并配合内存隔离 `credentials` 适配器，实现跨重启静默复用、无落盘探活与零冲突 `ToolSelection`

- **决策**：
  1. **挂载作用域**：所有动态 `McpClient` fiber 一律通过 `preset.ctx.plugin(McpClient, ...)` 挂载在对应 `agentId` 的 `PresetScope` 上（复用 `WorkspaceExtensions` 同款作用域，不挂在 `agent.ctx`），使 `mcp__<server>__*` 落在 `restrictableNames` 层，彻底避免 `dsh-tools.restrict({ allow })` 抛错；
  2. **跨会话与重启持久化**：在 DSH `storageDomain`（`nano_dynamic_mcp`）持久化 `(agentId, serverName)` 挂载声明（仅存不含明文的模板、`target_binding`、`consumer_id`、`slot_id`），在 `PresetScope` 初始化或重启重建时自动静默重连（若凭据槽已被清除则跳过并清理）；
  3. **子 Agent 隔离**：`ToolSelection.refresh()` 将当前 `agentId` 已挂载的 `mcp__<server>__*` 自动并入根 Agent 有效工具集（不受静态 `toolAllowlist` 遮蔽），并对 `isOrdinaryChild(agent) || Boolean(globalWorkRole(agent, state.config))`（完整覆盖普通 subagent、DSH Worker、`worker-fork` 与嵌套子 Agent）显式剔除，且不通过 `exportedPluginTools` 暴露给外部 CLI Worker；同时在 `agent-config.ts` 的 `system-prompt/assemble` 钩子中对 `isOrdinaryChild(agent) || Boolean(globalWorkRole(agent, selected))` 过滤 `section.name.startsWith('mcp:')`，防止 `dsh-mcp-client` 在 `preset.ctx` 注册的 server instructions 泄露进没有 MCP 工具的子 Agent 提示词；
  4. **无落盘探活与零全局 `refs:` 污染**：为每个挂载实例及卡片 `submit_and_verify` 探活构造按 `(agentId, targetBinding)` 隔离的局部 `credentials` 服务适配器（探活时使用仅驻内存的临时值，不写 `.credentials.yaml`；挂接时直接从 `NanoCredentialStore` 读取该 `(agentId, consumerId, slotId)`），始终以 `expandTemplates: true` 调用 `probeServer` 与 `McpClient`，彻底不往全局 `.credentials.yaml` `refs:` 双写任何凭据。
- **拒绝备选**：挂在 `agent.ctx`（触发 `tools.restrict()` 崩溃且 `/new` 丢失连接）或写入全局 `ctx.credentials.set('NANO_CRED_*')`（污染共享分区全局命名空间且探活失败前难隔离）。

### 3. 全链路 `(agentId, consumerId, slotId)` 隔离、不可变 `target_binding`（含 CLI `args_prefix`）与待验 `mount_spec_json` 持久化

- **决策**：
  - 所有 DSH 凭据键（`encodeSlotCredentialKey(agentId, consumerId, slotId)`）、`SlotGrantPayload.agent_id`、`pending_clears`、attempts 记录与 `agent.deletion.purge` 全部强制包含 `agentId`；
  - 线协议与 AAD 沿用 `feat-873` 已验证的 6 字段（`owner_id`, `node_id`, `agent_id`, `consumer_id`, `credential_slot`, `request_id`）及 `fields[].key`（新增可选 `required?: boolean`，默认 `true`），零破坏复用 `src/IM/shared/credential-handoff-vectors.json`；
  - 卡片创建时，IM 在 `credential_requests` 中持久化不可变的 `target_binding_json` 与不含明文的 `mount_spec_json`（对 MCP 包含 `server_name`、`transport`、含 `${slot:<key>}` 的 URL/headers/stdio 模板，创建前即校验与 `target_binding` 严格一致），提交时由 IM 随 `node.credential.handoff` 下发并由 Node 二次校验，保证 15 分钟有效期内节点/DSH 重启仍可完整探活与自动挂载；
  - **`target_binding` 防绕过规则**：
    - `mcp_http`：锁定规范化 `origin + path_prefix`（禁止改址或路径穿越）；
    - `mcp_stdio`：锁定可执行 `command` 与固定 `args_prefix`；
    - `cli`：锁定 `command`、`args_prefix?`、`delivery: 'env' | 'file'`、`env_names?`；**禁止裸绑定通用解释器/Shell（`bash`/`sh`/`zsh`/`fish`/`cmd`/`powershell`/`pwsh`/`python`/`python3`/`node`/`ruby`/`perl`）除非同时锁定指向具体固定脚本文件的 `args_prefix` 且不含 `-c`/`-e` 等内联代码参数**；
    - `ssh`：契约预留 `{ kind: 'ssh', host, port?, username, auth_mode: 'ssh_agent' | 'askpass' | 'ephemeral_key' }`，首版 `run` 返回明确 `unsupported_in_v1`。

### 4. PA（含飞书/微信外部通道）与普通 Agent（`global` + `single_thread`）统一鉴权、续办交付与审批闭环

- **决策**：
  1. **主人身份与会话准入**：
     - PA：沿用 `personal_agent_bindings` 主人边界；若触发自飞书/微信等外部通道，卡片固定投递至 PA 的 Crewden 主人私聊（`binding.conversation_id`），向外部通道仅返回不含秘密的 `conversation_url`，并在 `credential_requests` 记录 `target_conversation_id` 以便验通后自动续办回复原外部会话；
     - 普通 Agent：仅允许在 Crewden 本端一对一私聊（`type === 'direct'`、`!dissolved_at`、`external_source === null`）创建与提交，且必须通过 `ownerAccount(db, agentProfile.owner_id)?.id` 核验 `conversation_participants` 恰为 `{ ownerUserId, agentUserId }`（旁观者、非主人同事与多人群聊一律拒绝）。
  2. **三类会话可靠续办**：
     - PA：经 `pa_source_events` + `personal.wake`；
     - 普通 `global`：经新表 `agent_credential_wakeups` + `credential.handoff.resolved` 通知 + Node `credential.wakeups.{read,ack}` 提交至 `global:<agentId>` 主会话并带短引用指向原私聊；
     - 普通 `single_thread`：同走 `agent_credential_wakeups`，Node 侧仿照 `backgroundAdmitted`（`single-thread.ts:304-309`）构造带 `metadata.runtime_input_id`（无 `relay_task_id`、以 `dedupe_key` 幂等）的合成 `RelayInput`，经 `store.receive(sessionId, input)` + `session.submit` + `reconcile(sessionId)` 确保续办回复可靠流回原聊天窗口。
  3. **`NanoApproval` 闭环**：
     - `external_credential(status)`、`dynamic_mcp(list)` 为只读安全操作；
     - `external_credential(request)` 在真人发起的私聊轮直接允许（真人填卡提交本身即显式授权）；
     - `external_credential(clear | run_cli)`、`dynamic_mcp(mount | unmount)` 与所有动态 `mcp__*` 严格走 `NanoApproval`，**将 `external_credential` 与 `dynamic_mcp` 排除出 `alwaysAllowTools`**，且对 `external_event` / `schedule` / `heartbeat` / 无人值守来源实施**独立 fail-closed**（不受 `unattendedFallback === 'allow'` 影响）；
     - 对活态校验通过的 `single_thread` 凭据续办轮，`NanoApproval.route()` 按 `interactive` 路由并在分类器上下文保留原主人请求证据（Auto OFF 下弹交互审批而非被 `unattended` 拒杀）。
  4. **永久删除清理**：`apps/im-server/src/agent-deletion.ts`（`purgeCenterExecution`）与 `packages/dsh-integration/src/agent-deletion.ts`（`agent.deletion.purge`）同步清除该 `agentId` 的全部凭据表记录、待唤醒记录、持久化 MCP 挂载与运行中 `McpClient` fiber。

### 5. CLI 受控凭据校验与单次执行闭环（`run_cli`）

- **决策**：
  - **卡片提交校验（HTTP 422）**：`delivery_mode: 'cli'` 在 `submit_and_verify` 阶段仅执行声明式安全校验（必填非空、长度上限、可选正则 `validation_pattern`、禁止 NUL 字节），**绝不在未审批的提交接口执行任意模型提供的探针命令**；不合法返回 HTTP 422 原地修正，不保存。
  - **受控执行（`external_credential(action: "run_cli")`）**：
    - 校验 `target_binding`（`command` + `args_prefix` + 禁止内联解释器绕过）与 `cwd` 合法性；
    - 走 `NanoApproval` 审批；
    - 经 `ctx.sandboxPolicy.resolve({ session })` 分流：当模式为 `read-only` / `workspace-write` 时通过 `@deepseek-ai/dsh-sandbox` 的 `ctx.sandbox.confine` 包装执行，仅当策略显式为 `danger-full-access` 时直接调用 `ctx.subprocess.spawn`；
    - `env` 模式仅向本次子进程注入声明的 `env_names`；`file` 模式在用户私有 `0700` 临时目录（Windows 使用 `%LOCALAPPDATA%` 下用户私有目录 ACL，POSIX 使用 `0700`/`0600`）写入无尾部换行临时文件并注入 `NANO_CREDENTIAL_FILE` / 替换参数占位 `${credential_file:<slot_id>}`，**`finally` 中立即 `unlink` 并删除临时目录**；
    - 强制单次命令超时上限（默认 30s、最大 120s）与内存缓冲上限（stdout/stderr 各 64 KiB 截断，非文本二进制转安全摘要），**在内存完成 `SecretRedactionRegistry.redact()` 后再返回**，杜绝原始明文进入 subprocess spill 文件。

### 6. 全链路防回流精确脱敏（`tools/post-execute` + error `block` + PTC + `tool-presentation.ts`）

- **决策**：
  - 每个 DSH 分区维护 `SecretRedactionRegistry`：记录所有已解析或探活的密文字段原文（长度 `>= 6`）及 `encodeURIComponent(value)`，按最长子串优先替换为 `[redacted]`；凭据撤销后在当前进程剩余生命周期仍保留脱敏条目防迟到输出泄露。
  - **四处协同脱敏点**（补齐 DSH `0.2.2-rc.5` 全部旁路）：
    1. `tools/post-execute`（非 `prepend`，早于 `dsh-spill-policy`）：当 `result.isError === true` 且 `content` 或 `error.message` 命中任意已注册密文时，返回 `{ kind: 'block', feedback: boundedRedactedContent }`（同时净化 `result.error.message` 并做有界截断）；
    2. `tools/post-execute` 原生成功结果（`exec.parent === undefined`）：命中密文时返回 `{ kind: 'accept', content: redactedContent }`，保留 `dsh-spill-policy` 正常截断；
    3. `packages/dsh-integration/src/tool-presentation.ts`：向 IM 投射工具 `summary` / `detail`（含从 `result.value` 读取的结构化字段）前统一经 `SecretRedactionRegistry.redact()` 净化，封死原生 `result.value` 旁路；
    4. PTC 模式（`exec.parent !== undefined`）：非错误结果返回 `{ kind: 'accept', value: redactedValue }`，并监听 `tools/ptc-dispatch-log` 对 PTC 调度日志同步脱敏。

## 接口与数据流

### 1. 共享契约（`packages/product-contracts/src/credential-requests.ts`）

- `CredentialDeliveryMode = 'mcp' | 'cli' | 'ssh'`
- `CredentialTargetBinding`:
  - `{ kind: 'mcp_http'; origin: string; path_prefix: string }`
  - `{ kind: 'mcp_stdio'; command: string; args_prefix?: string[] }`
  - `{ kind: 'cli'; command: string; args_prefix?: string[]; delivery: 'env' | 'file'; env_names?: string[] }`
  - `{ kind: 'ssh'; host: string; port?: number; username: string; auth_mode: 'ssh_agent' | 'askpass' | 'ephemeral_key' }`（契约预留）
- `CredentialMountSpec`（不含明文，随 `credential_requests.mount_spec_json` 持久化并在提交时下发校验）：
  - MCP：`{ kind: 'mcp_http'; server_name: string; url_template: string; headers_template?: Record<string, string> }` 或 `{ kind: 'mcp_stdio'; server_name: string; command: string; args_template?: string[]; env_template?: Record<string, string>; cwd?: string }`
  - CLI：`{ kind: 'cli'; validation_patterns?: Record<string, string> }`
- `CredentialRequestCardView`（附着于 `ChatMessage.credential_requests`）：
  - 保留 `feat-873` 既有线协议核心字段：`request_id`, `agent_id`, `owner_id`, `node_id`, `consumer_id`（逻辑 `target_id`）, `credential_slot`, `title`, `description`, `official_url?`, `fields[]`（`key`, `label`, `placeholder?`, `secret: boolean`, `required?: boolean`）, `status`（`'pending' | 'verified' | 'cancelled' | 'expired'`）, `expires_at`, `credential_key_id`, `credential_public_key`, `credential_algorithm`；
  - 增量字段：`delivery_mode`, `requester_display_name`, `target_display`, `privacy_notice_kind`（`'host_only' | 'controlled_cli' | 'ssh_local'`）。
- **加密封装**：100% 沿用 `X25519 + HKDF-SHA256 ("nano-multiagent/credential-handoff-v1") + AES-256-GCM` 与 6 字段 AAD `[owner_id, node_id, agent_id, consumer_id, credential_slot, request_id]`，直接复用 `src/IM/shared/credential-handoff-vectors.json`。

### 2. 统一卡片信息层级与双端体验规范（Web / Desktop / iOS 共享语义）

本变更沿用 `feat-873` 已验证的聊天内卡片外壳，新增三项用户决策要素并统一 Web 与 iOS 信息阅读顺序（无需新建独立 HTML 原型）：
1. **顶栏身份与状态**：请求方名称（PA 或普通 Agent 名称）+ 卡片标题 + 状态徽章（待填写 / 验证中 / 已接通 / 已取消 / 已过期）。
2. **目标确认区（`target_display`）**：独立等宽/弱底色信息块展示凭据真实去向（如 `高德地图 MCP · https://mcp.amap.com/mcp` 或 `CLI · node .../ctrip-query.mjs`）；在 iPhone 窄屏（`<= 375pt`）允许完整折行展示，**严禁单行省略号截断隐藏主机名或脚本名**，保证用户先核实目标再输入。
3. **分级隐私提示区（`privacy_notice_kind`）**：使用平实用户语言（严禁出现 `L1` / `delivery_mode` / `slot` 等内部术语），并在视觉上区分纯宿主消费与受控命令消费：
   - `host_only`（MCP，中性安全盾牌样式）：「仅用于建立此服务连接，不会进入聊天记录、模型上下文或本地命令。」
   - `controlled_cli`（CLI，醒目提示条样式）：「不会进入聊天记录或模型上下文，但将仅提供给本次指定命令执行使用。」
   - `ssh_local`（SSH 预留）：「不会进入聊天记录或模型上下文，仅用于本机建立指定 SSH 连接。」
4. **输入与动作区**：密文掩码输入框（禁用自动填充与密码管理器保存）+ 422 原地安全错误提示 + 主按钮（「验证并保存」/「保存」）与次按钮（「取消」），窄屏下操作按钮保持单行或清晰堆叠可达；终态或卸载立即清空内存状态。

### 3. IM ↔ Node 协议与数据库增量

- **IM SQLite 表（`apps/im-server/src/schema.sql`）**：
  - `credential_slot_sequences (agent_id, consumer_id, credential_slot, last_seq, clear_fence_seq)`
  - `credential_requests (request_id, agent_id, binding_id NULL, owner_id, owner_user_id, node_id, conversation_id, target_conversation_id, message_id, source_message_id, consumer_id, credential_slot, delivery_mode, target_display, target_binding_json, mount_spec_json, fields_json, status, seq, lifecycle_revision, expires_at, ...)`
  - `credential_clear_operations (operation_id, agent_id, consumer_id, credential_slot, fence_seq, status, ...)`
  - `agent_credential_wakeups (wakeup_id, agent_id, node_id, conversation_id, request_id, dedupe_key UNIQUE, lifecycle_revision, payload_json, state, created_at, acked_at)`
- **IM HTTP 接口**：
  - `POST /im/v1/credential-requests/:requestId/submit`（校验 `owner_user_id === req.user.id`；校验失败返回 422 + 脱敏错误原因；终态冲突返回 409 + 权威终态）
  - `POST /im/v1/credential-requests/:requestId/cancel`（同上鉴权，推进 `cancelled` 并写入持久唤醒）
- **Gateway ↔ IM WS 帧**：
  - Node → IM：`credential.request.create`、`credential.request.clear_fence`、`credential.request.resume_check`、`credential.wakeups.read`、`credential.wakeups.ack`（均经 `requireAgent(c, agent_id)` + `requireLifecycle`；PA 同步校验 `binding_id`/`epoch`）。
  - IM → Node：`node.credential.handoff`（`action: 'submit' | 'status' | 'clear'`，含不可变 `target_binding` 与 `mount_spec`）、`credential.handoff.resolved`（轻量通知触发普通 Agent 拉取 `agent_credential_wakeups`；PA 继续使用 `pa.observations.available`）。

### 4. 主流程时序图（首次动态挂载高德 MCP + 卡片验通 + 自动续办）

```mermaid
sequenceDiagram
  actor U as 用户（Web / iOS）
  participant IM as IM Server
  participant Node as Node Gateway
  participant DSH as DSH 分区（PA 或 Ordinary）
  participant Amap as 高德官方 MCP

  U->>IM: 私聊「查上海今天天气」（或 PA 飞书来信）
  IM->>Node: relay / PA observation
  Node->>DSH: session.submit（当前未挂载高德工具）
  DSH->>DSH: Agent 调用 external_credential(request, mcp, consumer_id="amap-mcp", mount_spec)
  DSH->>Node: product.call(credential.handoff.create)
  Node->>IM: credential.request.create（持久化 target_binding + mount_spec）
  IM-->>U: Crewden 私聊渲染受保护凭据卡片（外部通道附不携密 conversation_url）

  U->>U: 核对 target_display，输入 Key，前端 X25519+AES-GCM 密封
  U->>IM: POST /credential-requests/:id/submit（仅密文）
  IM->>Node: node.credential.handoff(submit, ciphertext, target_binding, mount_spec)
  Node->>Node: channelKey 解封明文（不落 IM / 日志）
  Node->>DSH: credential.handoff.submit_and_verify(agentId, consumerId, slotId, values, targetBinding, mountSpec)
  DSH->>Amap: probeServer（仅内存临时 credentials 适配器 + expandTemplates: true）
  alt Key 无效
    Amap-->>DSH: 401 / 校验失败
    DSH-->>IM: 脱敏错误原因（不写盘、不保存）
    IM-->>U: HTTP 422，卡片原地提示修改
  else Key 有效
    Amap-->>DSH: 工具列表就绪
    DSH->>DSH: 原子存 GrantRecord(agentId) + 持久 nano_dynamic_mcp + 注册脱敏 + preset.ctx.plugin(McpClient) + 更新 ToolSelection
    DSH-->>IM: verified + mountedTools
    IM-->>U: 卡片跨端收敛「已接通」并清空输入
    IM->>Node: 持久唤醒（PA: pa_source_events / 普通: agent_credential_wakeups）
    Node->>DSH: session.submit（single_thread 经合成 RelayInput 登记；带权威 credentialResume）
    DSH->>Amap: Agent 直接调用 mcp__amap__maps_weather(city="上海")
    Amap-->>DSH: 天气结果（若含 Key 回显经 post-execute + tool-presentation 脱敏）
    DSH-->>U: 原对话自动返回上海真实天气
  end
```

### 5. 模型上下文契约与生命周期（Agent Context Engineering）

- **Consumer**：PA 根会话、普通 `global` 根会话、普通 `single_thread` 根会话；所有子 Agent 与 Worker（DSH Worker 及外部 CLI Worker）均不可见 `external_credential`、`dynamic_mcp` 及动态挂载的 `mcp__*`。
- **模型可见工具入参与返回引导**：
  - `external_credential`：
    - `status(consumer_id?)` → 返回 `{ slots: [{ consumer_id, credential_slot, delivery_mode, target_display, configured, updated_at }] }`（绝不含明文）；
    - `request(consumer_id, credential_slot, delivery_mode, target_binding, mount_spec?, title, description, official_url?, fields[], source_message_id?)` → 宿主自动派生或经 `toolReferences` 校验 `source_message_id`（`single_thread` 优先取当前可信真人轮次 `messageId`，`global`/PA 解析 `m_*` 短引用）；返回 `{ status: 'pending_user_input', request_id, conversation_url?, guidance: '受保护凭据卡片已发送到私聊，请告知用户按卡片填写并结束本轮等待系统唤醒，严禁在聊天中索要明文凭据或轮询重试。' }`；
    - `clear(consumer_id, credential_slot)` → 同步卸载关联动态 MCP、删除凭据槽并下发 IM 清理栅栏，返回 `{ status: 'cleared', unmounted_servers: [...] }`；
    - `run_cli(consumer_id, credential_slot, command, args?, cwd?, timeout_ms?)` → 校验 `target_binding`（含 `args_prefix`）并经 `NanoApproval` 审批后单次受控执行，返回 `{ exit_code, stdout, stderr, truncated }`（均已在内存精确脱敏）。
  - `dynamic_mcp`：
    - `list()` → 返回当前 Agent 已挂载/持久化动态 MCP 列表（`server_name`, `transport`, `target_display`, `status`, `tools[]`）；
    - `mount(server_name, transport, url_template | command/args_template, headers_template?, env_template?, consumer_id?, credential_slot?)` → 若需凭据且已配置，校验 `target_binding` 后在 `preset.ctx` 热挂载并返回 `{ status: 'mounted', server_name, tools }`（同一轮下一次模型请求立即可调）；若凭据缺失，返回 `{ status: 'credential_required', consumer_id, credential_slot, guidance: '请调用 external_credential(action="request", ...) 发起受保护凭据卡片。' }`；
    - `unmount(server_name)` → 销毁 fiber、移出持久化表与 `ToolSelection`，返回 `{ status: 'unmounted', server_name }`。
- **四态唤醒消息投影（Before / After）**：
  - 经 `toolReferences` 投影结构化系统唤醒（绝不含明文）：
    - `authorized`（MCP）：携带 `status: 'authorized'`、`consumer_id`、`mounted_tools[]`、`conversation_ref`、`source_message_ref`（PA 外部通道附原外部会话 `target_conversation_ref`），明确指示直接调用原生工具完成原请求；
    - `authorized`（CLI）：携带 `status: 'authorized'`、`consumer_id`、`credential_slot`、`delivery: 'env' | 'file'`、`env_names?` / `${credential_file:<slot_id>}` 用法提示及原会话引用；
    - `cancelled` / `expired`：携带终态原因与原会话引用，指示向用户如实说明并停止依赖该凭据；
    - `revoked` / `ended`：**剥离原会话引用**，仅保留 `fallback_owner_target`（PA 主人私聊或停止执行），防止停用/撤销后的迟到唤醒向已失效目标外发。
- **随包内置 Skill 同步**：
  - 明确更新 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md`：更新第 36 行固定工具说明纳入 `external_credential` / `dynamic_mcp`，并修改第 68 行删除过时的「MCP 尚未纳入当前开发入口的支持承诺」，如实说明动态 MCP 按需挂载与通用安全凭据边界。
- **Validation**：隔离测试与真实模型验证核查实际出站 LLM 请求、IM 工具卡片（`tool-presentation.ts`）、`spillStore` 与 `design.md` 上述全部脱敏点。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | `src/IM/frontend/src/features/chat/` 新增通用受保护凭据卡片（含请求方、`target_display`、分级隐私提示）、`@noble/*` 客户端密封、提交/取消 API、422 修正与 409 跨端收敛，覆盖 PA 与普通 Agent 1:1 私聊 | `pnpm --filter @nano/im-frontend test` + Playwright 隔离端到端浏览器验收（PA 与普通 Agent、窄屏折行、双端收敛、422/409） |
| `Desktop (macOS)` | `shared` | 桌面主窗口经 loopback `127.0.0.1` 或 `im_origin` 加载共享 Web 前端包渲染同一受保护凭据卡片并兼容安全来源校验，无 `apps/desktop/` 原生宿主代码变更 | 复用 Web 契约与构建检查；验证安全来源判断兼容 Desktop WebView |
| `Desktop (Windows)` | `shared` | 同 `Desktop (macOS)`，主窗口复用共享 Web 前端包，无 `apps/desktop/` 变更 | 同上 |
| `iOS` | `native-sync` | `src/IM/ios/NanoIM/` 原生 SwiftUI 同步实现受保护凭据卡片（共享请求方、`target_display` 防截断折行与分级隐私提示语义）、CryptoKit 密封（对齐 `credential-handoff-vectors.json`）、提交/取消与跨端收敛 | `swift test` / `CredentialHandoffTests.swift`（覆盖跨语言加密向量、状态收敛、422/409、PA 与普通 Agent）+ Xcode 模拟器编译验证 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node/src/` 实现 `node.credential.handoff` 解密路由、普通 Agent 持久唤醒拉取/确认、全分区路径守卫注入；`packages/dsh-integration/` 实现受控 CLI 临时文件权限（POSIX `0700`/`0600`、Windows 用户私有 `%LOCALAPPDATA%` ACL）与自动清理 | Node + DSH 单元与集成测试（覆盖同宿主双普通 Agent 隔离、`PresetScope` 重启复连、SingleThread 续办与 Auto OFF 审批、CLI 受控交付、四处协同脱敏、`agent.deletion.purge`） |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **组 1：架构、安全边界与 Context 审查** | 实现是否忠实于 `design.md` 与架构红线（`@deepseek-ai/dsh-mcp-client` 与 `@deepseek-ai/dsh-sandbox` 声明依赖、无私有 import、无 `pa_ecosystem`）；`(agentId, consumerId, slotId)` 隔离、`PresetScope` 挂载与重启复用、`target_binding` 防绕过、`ownerAccount` 普通 Agent 鉴权、`SingleThread` 合成 `RelayInput` 续办、`NanoApproval` 续办路由与独立 fail-closed、四处协同脱敏（含 `error.message` / `tool-presentation` / PTC / `spillStore`）、及 `nanoassistant-docs` 更新与动态 Context 生命周期是否全部闭环 | `change-code-review` + `agent-context-review`（合并同一独立审查者，M1 实现完成后） | 核对 diff、契约测试（`test_runtime_dependency_contract.py`）、单测/集成测试，以及组 2 隔离运行时实际出站 LLM 请求、IM 工具卡片投影与 `spillStore` 脱敏原件；共享 worktree `unit/feat-892-agent-credential-handoff-and-dynamic-mcp` |
| **组 2：真实产品端到端旅程与双端卡片体验审查** | 在隔离真实栈（IM + Node + DSH + Web + iOS 测试）上，用户能否走通：① PA 与普通 Agent（`single_thread` + `global`）私聊受保护卡片（422 修正、取消/过期、多端 409 收敛、窄屏 `target_display` 与分级隐私提示清晰度、PA 外部通道不携密回链）；② 隔离回显 HTTP MCP 与**高德官方 MCP** 动态挂载、自动续办、重启后静默复用、回显脱敏与撤销卸载；③ 隔离 CLI 受控凭据交付、无关 `bash` 不可见与回显脱敏 | `product-journey-review` + `frontend-experience-review`（合并同一独立审查者，复用同一隔离运行栈，M1 实现完成后） | `./scripts/e2e-up.sh` 隔离运行栈 + 真实模型 + 真实高德 Web 服务 Key（真人交互或已授权隔离测试）+ 隔离合成回显 MCP/CLI + 双浏览器窗口收敛与窄屏截图 + iOS 单元/编译证据 |

## 契约层增量 (delta-spec)

- **IM Gateway Relay**：[`specs/im/gateway-relay.md`](specs/im/gateway-relay.md) — 新增 PA 与普通 Agent 受保护凭据密文中继、主人 1:1 私聊与 PA 外部通道回链约束、422/409 状态机与持久唤醒契约。
- **IM Web Chat UX**：[`specs/im/web-chat-ux.md`](specs/im/web-chat-ux.md) — 新增 Web/Desktop 聊天内统一受保护凭据卡片（请求方、目标确认、分级隐私提示、安全来源、422 修正与 409 收敛）。
- **IM iOS Client**：[`specs/im/ios-client.md`](specs/im/ios-client.md) — 新增原生 SwiftUI 受保护凭据卡片、端到端密封与跨端收敛对齐契约。
- **Gateway Agent Capabilities**：[`specs/gateway/agent-capabilities.md`](specs/gateway/agent-capabilities.md) — `MODIFIED` 衔接固定基础工具与静态工具白名单既有条款，`ADDED` 通用安全凭据交接、动态按需 MCP 挂载/卸载（含重启复用与子 Agent 隔离）、受控 CLI 凭据交付与全出口防回流脱敏契约。
- **Gateway Tool Approval**：[`specs/gateway/tool-approval.md`](specs/gateway/tool-approval.md) — `ADDED` 通用凭据与动态 MCP 工具的审批边界（只读放行、真人私聊卡片直放、`alwaysAllowTools` 排除、外部事件/无人值守独立 fail-closed 与活态续办轮交互审批路由）。

## 风险与回退

- **风险 1：共享 `'ordinary'` 分区多 Agent 串用、子 Agent 越权继承或删除残留**
  - 缓释：凭据键、内存槽表、局部 `credentials` 适配器与 `PresetScope` 动态 MCP 均以 `agentId` 为第一维键；`ToolSelection` 对子 Agent/Worker 显式禁用根工具并剔除动态 `mcp__*`；`agent-deletion.ts`（IM + DSH）全表全槽清理并由集成测试覆盖。
- **风险 2：脱敏旁路（`result.error.message`、原生 `result.value`、`tool-presentation.ts`、PTC、`spillStore`）**
  - 缓释：按关键决策 6 在四处出口协同脱敏并保留撤销后进程期脱敏条目；自动化测试构造主动回显原文与 URL 编码的 MCP/CLI 正常输出、错误输出、超长输出与 PTC 调用逐一验证。
- **风险 3：真实高德 MCP 上游验证依赖个人 Web 服务 Key**
  - 缓释：先以隔离本地 HTTP MCP（含主动回显探针）跑通全部自动化与真实模型闭环，再提供隔离预览窗口由用户在受保护卡片内填入真实高德 Web 服务 Key 完成真实验收。
- **回退方案**：新增表、RPC、根工具与卡片均向后兼容，无存量破坏性迁移；回退只需 revert PR。

## 一次性部署迁移

无（IM SQLite 新表由启动 `schema.sql` 幂等建表，节点复用既有 `channel-credentials-v1.pem`，无存量数据迁移）。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM + Node + DSH + Web） | `./scripts/e2e-down.sh`（在 worktree 根执行） | `./scripts/e2e-up.sh`（在 worktree 根执行，自动隔离端口、DB、workspace 与 node_id） | `curl -sf http://127.0.0.1:<im_port>/health` 且 Web IM 登录页返回 200、节点状态 `online` |

**Review 驱动方式**：
1. 自动化门禁：依次运行 `pytest tests/contract/test_runtime_dependency_contract.py`、`packages/channels` / `packages/product-contracts` / `packages/dsh-integration` / `packages/personal-assistant` / `apps/node` / `apps/im-server` / `src/IM/frontend` 测试、`swift test`（iOS `CredentialHandoffTests`）与 `scripts/docs_check.py` / `scripts/check_platform_parity.py`。
2. 隔离产品旅程：通过 `./scripts/e2e-up.sh` 启动隔离栈，验证 PA 与普通 Agent（`single_thread` + `global`）私聊卡片提交、422 修正、取消/过期、双页 409 收敛、窄屏信息展示、PA 外部通道回链、本地回显 MCP/CLI 四处脱敏、重启后静默复连与跨 Agent 隔离；真实高德官方 MCP 验收由用户在隔离窗口受保护卡片输入个人 Web 服务 Key 完成。完成后 `./scripts/e2e-down.sh` 回收临时资源。

**验收前置**：
- 自动化与隔离回显 MCP/CLI 验收：无仓库外前置。
- 真实高德官方 MCP 验收：需用户在隔离窗口受保护卡片内提供有效高德开放平台 Web 服务 API Key（仅填卡片、不发聊天、不落仓库）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | 通用安全凭据交接、动态 MCP 挂载与受控 CLI 凭据交付 | 无 | `G1` | `packages/product-contracts/**`、`packages/channels/**`、`src/IM/shared/**`、`apps/im-server/**`、`apps/node/**`、`packages/personal-assistant/**`、`packages/dsh-integration/**`、`src/IM/frontend/**`、`src/IM/ios/**`、`tests/contract/test_runtime_dependency_contract.py` | **[reviewer]** 覆盖 `spec.md` 全部 12 条 Scenario：① PA 与普通 Agent（`global` + `single_thread`）1:1 主人私聊在 Web 与 iOS 均呈现统一受保护卡片，清晰展示请求方、`target_display`（窄屏不截断主机/脚本名）与分级隐私提示，支持 422 原地修正、取消/过期、多端 409 收敛防重复续办，PA 外部通道仅给不携密回链且验通回发原通道；② 官方 MCP（隔离 HTTP MCP + 真实高德官方 MCP）按需动态挂载并自动续办原请求，跨会话/重启静默复用，同宿主跨 Agent 与子 Agent 严格隔离，撤销后干净卸载；③ CLI 受控凭据复用同一卡片并续办，无关普通 `bash` 不可见、临时文件结束即删、裸解释器绑定被拒；④ 上游 MCP/CLI 正常输出与报错回显凭据（含 URL 编码）在模型上下文、IM 工具卡片与 `spillStore` 均已脱敏，目标绑定防改址复用，对话内撤销/更换即时生效。<br>**[worker]** ① 复用并去耦 `feat-873` 66 个通用文件（零 `pa_ecosystem` 残留），保持 AAD `consumer_id` 与跨语言向量 `credential-handoff-vectors.json` 兼容；② 显式声明 `@deepseek-ai/dsh-mcp-client: "0.2.2-rc.5"` 与 `@deepseek-ai/dsh-sandbox: "0.2.2-rc.5"` 并通过 `test_runtime_dependency_contract.py`、`docs_check.py`、`check_platform_parity.py`；③ 补全并跑绿全部单元/集成测试（覆盖同宿主双普通 Agent 隔离、`PresetScope` 跨重启复用、SingleThread 合成 `RelayInput` 续办、Auto OFF 续办审批与独立 fail-closed、四处协同脱敏含 error `block`/PTC/`tool-presentation`、`ownerAccount` 鉴权、`agent-deletion` 清理、iOS `CredentialHandoffTests` 与 `nanoassistant-docs` 同步）；④ 留存隔离真实模型旅程证据（出站 LLM 请求脱敏检查、Web 宽/窄屏卡片截图与真实高德 MCP 验收记录）到 `review.md`。 |
