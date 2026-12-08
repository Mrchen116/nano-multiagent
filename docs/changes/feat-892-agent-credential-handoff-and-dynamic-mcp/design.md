# feat-892: 通用安全凭据交接、动态 MCP 挂载与受控 CLI 凭据交付 — 技术方案

> 对齐: [spec.md](spec.md) v1

## Changelog

<!-- design 阶段保持空；仅实施阶段发现 design 需变更并影响后续里程碑时追加。 -->

## 现状分析

### 涉及范围

- **共享契约层（`packages/product-contracts/`）**：聊天消息上的 `credential_requests` 投影、IM HTTP 提交/取消契约、Gateway ↔ IM 通用凭据与唤醒帧、Node ↔ DSH 控制 RPC、运行时 `session.submit` 凭据续办来源、工具固定/特性目录定义。
- **端到端加密与跨端向量（`packages/channels/src/channel-credentials.ts`、`src/IM/shared/credential-handoff-vectors.json`）**：复用节点 X25519 密钥对，以独立 HKDF info 与 6 字段 AAD 做客户端到节点端到端密封/解封，供 Node、Web、iOS 三端共享测试向量。
- **中心服务（`apps/im-server/`）**：`schema.sql`、`credential-requests.ts`、`gateway.ts`、`personal-agent.ts`、`message-records.ts`、`agent-deletion.ts`、`server.ts`、`db.ts`、`context.ts`，提供面向 **PA 与普通 Agent 一对一私聊** 的凭据请求生命周期、密文中继、多端收敛、活态鉴权、持久唤醒队列（PA 沿用 `pa_source_events`，普通 Agent 新增 `agent_credential_wakeups`）。
- **节点网关与产品层（`apps/node/`、`packages/personal-assistant/`）**：
  - `apps/node/src/main.ts`、`runtime-partitions.ts`、`capabilities.ts`：解密 `node.credential.handoff`、按 `agentId` 路由到对应运行时分区（`personal:*` 或 `ordinary`）、转发普通 Agent 凭据唤醒与回收、向所有分区传递 `nodeDshHome` 与 `channelKeyPath` 以启用文件/附件路径守卫。
  - `packages/personal-assistant/src/global-agent.ts`、`single-thread.ts`、`tool-references.ts`：在 PA、`ordinary global`、`ordinary single_thread` 三类会话上统一承接 `product.call` 凭据请求/清理与终态唤醒续办。
  - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md`：同步随包产品说明，准确描述通用安全凭据卡片、动态 MCP 按需挂载/卸载与 CLI 受控凭据交付的用法与边界。
- **DSH 集成层（`packages/dsh-integration/`）**：
  - 新增 `@deepseek-ai/dsh-mcp-client: "0.2.2-rc.5"` 声明依赖（严守 `package.json` 公开 exports 边界）。
  - `src/credentials/`：`keys.ts`、`handoff-service.ts`、`guard.ts`、`redaction.ts`、`resume.ts`、`cli-runner.ts`——按 `agentId` 严格隔离的原子凭据槽存储、目标绑定校验、Layer 1 文件/附件路径守卫、基于 `tools/post-execute`（含 PTC `value` 与 `tools/ptc-dispatch-log`）的精确值脱敏注册表、续办活态校验器、受控 CLI 一次性凭据执行器。
  - `src/mcp/dynamic-mcp.ts`：基于 `@deepseek-ai/dsh-mcp-client` 的按 Agent 作用域动态连接、验证探活（`probeServer`）、热挂载/卸载与撤销清理。
  - `src/index.ts`、`agent-config.ts`、`product-bridge.ts`、`capabilities.ts`、`policy/approval.ts`：挂载 `external_credential` 与 `dynamic_mcp` 两个通用根 Agent 工具、在 `ToolSelection` 中动态纳入已挂载的 `mcp__<server>__*` 工具、配置审批策略与 `agent.deletion.purge` 清理。
- **客户端（`src/IM/frontend/`、`src/IM/ios/`）**：Web/Desktop 与原生 iOS 均提供统一聊天内受保护凭据卡片（含按 `delivery_mode` 区分的诚实隐私提示、密文输入、安全来源检查、422 原地修正、409 终态收敛、退出/卸载清零）。

### 既有约束

- **架构红线（`AGENTS.md` / `SPEC.md` / `tests/contract/test_runtime_dependency_contract.py`）**：
  - 仅 `packages/dsh-integration` 可 import `@deepseek-ai/*`，且只能引用 `package.json` 显式声明依赖与精确 `exports` 键；禁止 runtime fork/patch（禁止 `patchedDependencies` / `.pnpmfile.cjs`）或 private import。
  - `apps/node` 仅经 `@nano/dsh-integration/client` 通信；PA / Channels / IM 不 import DSH。
- **多分区与共享宿主事实**：
  - PA 独占 `personal:<bindingId>:<epoch>` 分区与独立 `partitionHome`；所有普通 Agent（`single_thread` 与非 PA `global`）共享同一个 `'ordinary'` DSH 进程、同一份 `ctx.credentials`（`.credentials.yaml`）与同一份 `storageDomain`。因此**仅靠进程隔离无法隔离普通 Agent 之间的凭据**，必须在键空间、内存槽表、目标绑定与删除清理上全链路强制带 `agentId` 维度。
- **DSH `0.2.2-rc.5` 运行时边界**：
  - `dsh-credentials` 无内置按 Agent ACL；`dsh-mcp-client` 仅脱敏错误/诊断、**不脱敏成功的工具结果与资源读取**；`dsh-sandbox` 仅限制文件写入，不限制读取或网络出站；`dsh-shell-env` 仅允许 `DSH_*` 环境变量。
  - `dsh-tools` 提供公开 `tools/post-execute` waterfall，普通监听（非 `prepend`）执行时机早于 `dsh-spill-policy`（`prepend: true`）落盘，可同时拦截 MCP / `bash` / `read` / `job_output` 的成功结果与报错；PTC 模式下需对非错误结果返回 `{ kind: 'accept', value }` 并同步钩住 `tools/ptc-dispatch-log`。
  - `ToolSelection.selection()` 在配置了 `toolAllowlist` 时会执行 `agent.ctx.tools.restrict({ allow })`，因此动态挂载的 `mcp__<server>__*` 必须主动注册进 `ToolSelection` 才能对模型可见。
- **IM 权限与观察者边界**：
  - `directAgentOwners()` 允许 Agent 主人旁观同事与该 Agent 的一对一私聊；因此普通 Agent 的凭据卡片创建与提交**必须限制在「该 Agent 主人本人与该 Agent 的一对一私聊」**（`c.type === 'direct' && !c.dissolved_at && c.external_source === null`，且会话真人参与者就是 `agentProfile.owner_id`），禁止旁观者或非主人同事向主人节点写入凭据。

### 可复用能力

- **复用并去耦（`unit/feat-873-pa-ecosystem-entry` 本地分支 66 个通用文件）**：
  - Web `CredentialRequestCard` + `@noble/*` 客户端密封、`credential-requests-api.ts`、iOS `ChatMessageView.swift` 原生卡片 + `CredentialHandoffCrypto.swift` + `src/IM/shared/credential-handoff-vectors.json`、`packages/channels/src/channel-credentials.ts`（`sealCredentialHandoff` / `openCredentialHandoff`）可直接复用，仅增补 `delivery_mode` 隐私说明与普通 Agent 通用字段，**不带任何 `pa_ecosystem` 业务代码**。
  - `packages/dsh-integration/src/credentials/{keys.ts,handoff-service.ts,guard.ts}` 的原子 `modifyRecord`、watermark/clear-fence 与 Layer 1 路径守卫整体复用，并升级为全链路 `agentId` 隔离，移除硬编码的 `AMAP_MAPS_API_KEY` / `TRIPAI_API_KEY` / `tripai-skill`。
  - `apps/im-server/src/credential-requests.ts` 的卡片状态机、422/409 语义、跨端收敛与防重放逻辑复用，改造为支持 `binding_id NULL`（普通 Agent）+ `agent_credential_wakeups` 持久唤醒，删除其中的 `pa_ecosystem_auth_sessions` 耦合段。
- **复用 DSH 原生能力**：
  - `@deepseek-ai/dsh-mcp-client`：`agentCtx.plugin(McpClient, config)` 实现按 Agent 作用域动态挂载/卸载（支持 `streamable-http` 与 `stdio`），`probeServer` 用于卡片「验证并保存」的实连探活。
  - `@deepseek-ai/dsh-credentials`：`GrantRecord` + `modifyRecord` 原子存储槽记录，`set`/`unset` 驱动内部不透明 per-agent `CredentialRef` 桥接给 `McpClient`。
  - `@deepseek-ai/dsh-subprocess` + `@deepseek-ai/dsh-sandbox`：供受控 CLI 凭据执行器复用，在独立单次命令中注入临时 env 或 `0600` 临时文件（命令结束即 `unlink`），且内存中完成精确值脱敏后才返回，避免裸秘密落盘到 subprocess spill 文件。
- **不复用 / 明确舍弃**：
  - 彻底不引入 `feat-873` 旧分支的 `packages/dsh-integration/src/ecosystem/**`（`pa_ecosystem` 业务转发工具及 6 家硬编码 adapter）、`EcosystemAuthOutbox` 与 `pending_ecosystem_auth_resolutions`。

### 相关历史

- `feat-873-pa-ecosystem-entry`（本地未合入分支）：首版探索了 PA 聊天内统一受保护卡片与端到端密封，但错误引入 `pa_ecosystem` 业务封装且仅支持 PA。本 unit（`feat-892`）剥离并重构其通用凭据底座、扩展到普通 Agent、接入 DSH 原生动态 MCP 与 CLI 受控交付；后续 `feat-873` 在本 unit 之上仅交付纯目录分层披露的 PA 国内生活生态 Skill。
- `feat-883-computer-use-feature-and-skill`、`feat-885-prospective-waiting-and-proactive-memory`、`feat-890-ios-media-work-ux`：确立了当前主线 `origin/develop` 上的 `ToolSelection` 固定工具/特性规则、跨端 iOS 卡片交互与 `NanoApproval` 来源鉴权基线。

## 架构总览

本设计采用「**上半段统一（采集、加密投递、按 Agent+目标隔离存储、撤销、精确防回流脱敏）+ 下半段按协议分流消费（MCP 宿主代建连接 / CLI 单命令受控交付 / SSH 契约预留）**」的分层架构：

```mermaid
flowchart TB
  subgraph Clients["Web / Desktop / iOS（PA & 普通 Agent 1:1 私聊）"]
    Card["统一受保护凭据卡片<br/>按 delivery_mode 显示诚实隐私边界<br/>X25519+HKDF+AES-256-GCM 密封"]
  end

  subgraph IM["apps/im-server（不持明文）"]
    CR["CredentialRequests 服务<br/>卡片状态机 · 422/409 收敛 · 目标绑定记录"]
    WakePA["pa_source_events（PA 持久唤醒）"]
    WakeOrd["agent_credential_wakeups（普通 Agent 持久唤醒）"]
  end

  subgraph Node["apps/node + packages/personal-assistant"]
    Relay["node.credential.handoff 解密路由<br/>channel-credentials-v1.pem"]
    Router["GlobalAgent / SingleThread 续办与 product.call"]
  end

  subgraph DSH["packages/dsh-integration（personal:* 与 ordinary 分区）"]
    Store["NanoCredentialStore<br/>按 (agentId, targetId, slotId) 隔离<br/>原子 GrantRecord + clear-fence"]
    Guard["Layer 1 路径守卫（ctx.tools.guard）"]
    Redact["SecretRedactionRegistry<br/>tools/post-execute + PTC 精确值脱敏"]
    MCP["dynamic_mcp（@deepseek-ai/dsh-mcp-client）<br/>校验目标绑定 → 按 Agent 热挂/卸载"]
    CLI["external_credential.run_cli<br/>单命令临时 env / 0600 文件（结束即删）"]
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

- **Before**：聊天里无法安全填写凭据；无按需动态挂载官方 MCP 能力；仅有 PA 专属 `pa.credential.*` 草案且与 `pa_ecosystem` 业务转发强耦合。
- **After**：PA 与普通 Agent 的一对一私聊共享同一套安全凭据基础设施；模型通过 `external_credential` 与 `dynamic_mcp` 两个极简通用工具按需请求凭据、挂载/卸载官方 MCP 或执行受控 CLI，业务调用直接走官方原生工具/命令；所有输出经统一精确值脱敏层防回流。

## 关键决策

### 1. 模型侧暴露两个职责正交的通用根工具：`external_credential` 与 `dynamic_mcp`，彻底不封装第三方业务工具

- **决策**：仅向主会话（PA 与普通 Agent 根会话，不含外部/内部子 Worker）暴露 `external_credential`（`status` / `request` / `clear` / `run_cli`）与 `dynamic_mcp`（`list` / `mount` / `unmount`）两个通用基础设施工具；第三方具体业务能力由动态挂载后的原生 `mcp__<server>__*` 工具或原生 CLI 承担。
- **理由**：将「凭据与连接管理」与「具体第三方业务操作」彻底解耦，后续新增任何官方 MCP、CLI 或 SSH 能力都无需修改 Nano 代码；同时保持默认工具面极轻，平时不塞入任何第三方业务工具 schema。
- **拒绝备选**：合并成一个大杂烩工具（参数 schema 臃肿且审批策略难区分）或延续 `pa_ecosystem` 按服务封装 adapter（违背用户纠偏，且每次上游新增工具都要改 Nano 代码）。
- **风险与缓释**：模型需要知道何时先查 `status` 再 `request`/`mount`，在工具 description 与 `nanoassistant-docs` 中给出简洁无歧义的操作闭环，并通过真实模型验收验证自主调用准确性。

### 2. 所有凭据存储、槽位引用与清理均以 `(agentId, targetId, slotId)` 三元组严格隔离，并锁定用户确认的目标绑定

- **决策**：升级 `encodeSlotCredentialKey(agentId, targetId, slotId)` 与 `SlotGrantPayload.agent_id`，并在卡片创建时持久化不可变的 `target_binding`（MCP HTTP 锁定规范化 `origin + path_prefix`，MCP stdio 锁定 `command` 与固定参数前缀，CLI 锁定允许的 `command` 与交付方式 `env | file`，SSH 预留 `host + port + user + auth_mode`）。
- **理由**：所有普通 Agent 共享 `'ordinary'` DSH 进程和 `.credentials.yaml`，不带 `agentId` 会导致 Agent B 读取 Agent A 的密钥；不锁定 `target_binding` 会导致模型拿到高德凭据槽后把它指向任意第三方 URL 外传。
- **消费侧不暴露全局 DSH ref 名**：模型仅传逻辑 `slot_id`（如 `api_key`）与占位符 `${slot:api_key}`；宿主 `DynamicMcpService` 校验 `agentId` + `target_binding` 通过后，才在内部映射为只有宿主知道的不透明每 Agent `CredentialRef`（`NANO_CRED_<hmac>`）交给 `dsh-mcp-client`。
- **拒绝备选**：让模型直接传 `${credential:AMAP_KEY}`（跨 Agent 共享全局命名空间、且无法防模型把同一个 ref 改指到恶意 URL）。

### 3. 普通 Agent 1:1 私聊接入通用凭据链路，严守「仅限 Agent 主人本人私聊」与独立持久唤醒队列

- **决策**：IM 侧将 `credential_requests.binding_id` 改为可空，新增通用 `credential.request.{create,clear_fence,resume_check}` Gateway RPC（同时兼容 PA 与普通 Agent）；普通 Agent 仅允许在「`type === 'direct'`、未解散、非外部渠道、且真人参与者就是 `agentProfile.owner_id`」的私聊中发起和提交卡片；普通 Agent 终态续办使用独立持久表 `agent_credential_wakeups` + 轻量 `credential.handoff.resolved` 通知 + Node 拉取确认（`credential.wakeups.{read,ack}`），PA 继续复用 `pa_source_events` 与 `personal.wake`。
- **理由**：复用 `relay_tasks` 会强制插入可见聊天消息或受 `chatAllowed` 耦合；独立 `agent_credential_wakeups` 表与 `pa_source_events` 同构，支持断线重连恢复、幂等去重、跨端不重复续办，并兼容 `single_thread`（直接 `session.submit` 到该会话 + `reconcile`）与 `ordinary global`（提交到 `global:<agentId>` 主会话并指向原私聊回复）。
- **拒绝备选**：允许同事与主人名下 Agent 的 1:1 私聊填写凭据（同事的密钥会写入主人节点并可能被主人节点上的配置混淆，且 `node_credential_keys` 归属主人节点，不在首版多租户范围）。

### 4. CLI 受控凭据通过 `external_credential(action: "run_cli")` 单次隔离注入，不向普通 `bash` 泄露

- **决策**：当凭据槽的 `delivery_mode` 为 `cli` 时，不修改全局或会话环境，也不放进普通 `bash`；模型通过 `external_credential(action: "run_cli", target_id, command, args, ...)` 发起受控命令执行。宿主先校验 `target_binding`（命令白名单/前缀）并走 `NanoApproval` 审批，再经 `ctx.sandbox.confine` + `ctx.subprocess.spawn` 启动单次子进程：
  - `env` 交付：仅向该子进程注入卡片声明的环境变量名；
  - `file` 交付：在 `0700` 私有临时目录创建 `0600` 临时文件（POSIX 原子创建、无尾部换行），通过约定环境变量 `NANO_CREDENTIAL_FILE`（或参数占位 `${credential_file:<slot_id>}`）传入，**命令退出时在 `finally` 中立即 `unlink` 并删除目录**；
  - 命令输出在受限内存缓冲中完成精确值脱敏后再返回模型，避免未经脱敏的 >64KB 子进程 spill 文件落盘。
- **理由**：DSH `dsh-shell-env` 仅允许 `DSH_*` 变量且 `dsh-tool-bash` 无法按单次调用注入普通 env 或清理临时文件；独立 `run_cli` 既保持普通 `bash` 零秘密污染，又能完整复用 `NanoApproval` 与沙箱约束。
- **风险与缓释**：明确在卡片与文档中标示 L1 边界（命令进程本身能读到该凭据，但不会进聊天记录和 LLM 上下文）；与本机同账号恶意 Shell 的硬隔离（L2 / MITM 代理）明确列为非目标。

### 5. 统一 `SecretRedactionRegistry` + `tools/post-execute` 精确值脱敏，补齐 DSH 不脱敏成功结果与 PTC 缺口

- **决策**：在每个 DSH 分区维护内存级 `SecretRedactionRegistry`（按明文及 `encodeURIComponent(value)` 做最长子串优先替换为 `[redacted]`，忽略长度 `< 6` 的极短值防误伤普通文本，或按卡片标记的 `secret: true` 字段全部注册且对 `>= 6` 字符严格替换），所有经 `NanoCredentialStore` 解析或探活的凭据立即注册（即使撤销后在本进程剩余生命周期仍保留脱敏条目防迟到输出泄露）。
- **挂钩点**：在 DSH 根 `ctx` 上以默认顺序（非 `prepend`，从而早于 `dsh-spill-policy` 的 `prepend: true`）监听 `tools/post-execute`，覆盖 **MCP 工具、受控 CLI、普通 `bash`、`read`、`job_output` 的成功结果与报错**；对原生执行替换 `content`，对 PTC 非错误结果同步脱敏 `value` 并钩住 `tools/ptc-dispatch-log`。
- **理由**：实测 DSH `0.2.2-rc.5` 的 `dsh-mcp-client` 仅脱敏报错、放行成功工具返回；仅靠正则无法拦截不含固定前缀的个人 API Key 或密码，必须用「已注入凭据精确值注册表」（参考 `hermes-agent` `agent/redact.py`）。

### 6. 面向 SSH 的通用消费契约预留，首版保持零冗余代码

- **决策**：在 `packages/product-contracts/src/credential-requests.ts` 的 `CredentialDeliveryModeSchema` 与 `TargetBindingSchema` 中将 `delivery_mode` 定义为 `'mcp' | 'cli' | 'ssh'`，在 `TargetBindingSchema` 中预留 `ssh` 变体（`{ kind: 'ssh', host, port?, username, auth_mode: 'ssh_agent' | 'askpass' | 'ephemeral_key' }`），卡片 UI 按 `delivery_mode` 查表展示对应隐私说明文案；运行时 `external_credential` 对尚未启用的 `ssh` 执行路径返回明确 `unsupported_in_v1` 错误，不在本 unit 实现远端 SSH 执行器。
- **理由**：保证后续接入 SSH（复用 `ssh-agent` / `SSH_ASKPASS` / `0600` 临时密钥）时无需改动卡片 UI、加密协议、IM 表结构或节点 RPC 契约。

## 接口与数据流

### 1. 共享契约（`packages/product-contracts/src/credential-requests.ts`）

- `CredentialDeliveryMode = 'mcp' | 'cli' | 'ssh'`
- `CredentialTargetBinding`:
  - `{ kind: 'mcp_http'; origin: string; path_prefix: string }`
  - `{ kind: 'mcp_stdio'; command: string; args_prefix?: string[] }`
  - `{ kind: 'cli'; command: string; delivery: 'env' | 'file'; env_names?: string[] }`
  - `{ kind: 'ssh'; host: string; port?: number; username: string; auth_mode: 'ssh_agent' | 'askpass' | 'ephemeral_key' }`（契约预留）
- `CredentialRequestCardView`（附着于 `ChatMessage.credential_requests`）：
  - `request_id`, `agent_id`, `target_id`, `credential_slot`, `delivery_mode`, `target_display`（如 `高德地图 MCP · https://mcp.amap.com/mcp`）, `title`, `description`, `privacy_notice_kind`（`'host_only' | 'controlled_cli' | 'ssh_local'`）, `fields[]`（`name`, `label`, `placeholder?`, `secret: boolean`, `required: boolean`）, `status`（`'pending' | 'verified' | 'cancelled' | 'expired'`）, `expires_at`, `node_id`, `credential_key_id`, `credential_public_key`, `aad_fields`（仅非密标识，不含明文）。
- **加密封装**：沿用 `X25519 + HKDF-SHA256 ("nano-multiagent/credential-handoff-v1") + AES-256-GCM`，6 字段 AAD：`[owner_id, node_id, agent_id, target_id, credential_slot, request_id]`；跨语言向量保留在 `src/IM/shared/credential-handoff-vectors.json`。

### 2. IM ↔ Node 协议与数据库增量

- **IM SQLite 表（`apps/im-server/src/schema.sql`）**：
  - `credential_slot_sequences (agent_id, target_id, credential_slot, last_seq, clear_fence_seq)`
  - `credential_requests (request_id, agent_id, binding_id NULL, owner_id, owner_user_id, node_id, conversation_id, message_id, source_message_id, target_id, credential_slot, delivery_mode, target_binding_json, fields_json, status, seq, lifecycle_revision, expires_at, ...)`
  - `credential_clear_operations (operation_id, agent_id, target_id, credential_slot, fence_seq, status, ...)`
  - `agent_credential_wakeups (wakeup_id, agent_id, node_id, conversation_id, request_id, dedupe_key UNIQUE, lifecycle_revision, payload_json, state, created_at, acked_at)`（普通 Agent 专用持久唤醒队列，与 PA 的 `pa_source_events` 并列）
- **IM HTTP 接口**：
  - `POST /im/v1/credential-requests/:requestId/submit`（仅 `owner_user_id === req.user.id` 可提交；校验失败返回 422 + 安全错误说明；终态冲突返回 409 + 权威终态用于多端收敛）
  - `POST /im/v1/credential-requests/:requestId/cancel`（同上鉴权，推进至 `cancelled` 并触发唤醒）
- **Gateway ↔ IM WS 帧**：
  - Node → IM：`credential.request.create`、`credential.request.clear_fence`、`credential.request.resume_check`、`credential.wakeups.read`、`credential.wakeups.ack`（均经 `requireAgent(c, agent_id)` + `requireLifecycle` 校验；PA 同时校验 `binding_id`/`epoch`）。
  - IM → Node：`node.credential.handoff`（`action: 'submit' | 'status' | 'clear'`）、`credential.handoff.resolved`（轻量通知触发 Node 拉取 `agent_credential_wakeups`；PA 继续使用 `pa.observations.available`）。

### 3. 主流程时序图（首次动态挂载高德 MCP + 卡片验通 + 自动续办）

```mermaid
sequenceDiagram
  actor U as 用户（Web / iOS）
  participant IM as IM Server
  participant Node as Node Gateway
  participant DSH as DSH 分区（PA 或 Ordinary）
  participant Amap as 高德官方 MCP

  U->>IM: 私聊「查上海今天天气」
  IM->>Node: relay / PA observation
  Node->>DSH: session.submit（当前未挂载高德工具）
  DSH->>DSH: Agent 调用 external_credential(request, mcp, amap)
  DSH->>Node: product.call(credential.handoff.create)
  Node->>IM: credential.request.create
  IM-->>U: 原对话渲染受保护凭据卡片（含目标端点与隐私边界）

  U->>U: 输入高德 Key，前端 X25519+AES-GCM 密封
  U->>IM: POST /credential-requests/:id/submit（仅密文）
  IM->>Node: node.credential.handoff(submit, ciphertext)
  Node->>Node: channelKey 解封明文（不落 IM / 日志）
  Node->>DSH: credential.handoff.submit_and_verify(agentId, targetId, slotId, secret, mcpConfig)
  DSH->>Amap: probeServer（校验 Key 与官方端点）
  alt Key 无效
    Amap-->>DSH: 401 / 校验失败
    DSH-->>IM: 脱敏错误原因（不保存）
    IM-->>U: HTTP 422，卡片原地提示修改
  else Key 有效
    Amap-->>DSH: 工具列表就绪
    DSH->>DSH: 原子存 GrantRecord(agentId) + 注册精确脱敏 + agentCtx.plugin(McpClient) + 更新 ToolSelection
    DSH-->>IM: verified + mountedTools
    IM-->>U: 卡片跨端收敛「已接通」并清空输入
    IM->>Node: 持久唤醒（PA: pa_source_events / 普通: agent_credential_wakeups）
    Node->>DSH: session.submit（带 credentialResume 权威状态）
    DSH->>Amap: Agent 直接调用 mcp__amap__maps_weather(city="上海")
    Amap-->>DSH: 天气结果（若含 Key 回显经 post-execute 脱敏）
    DSH-->>U: 原对话直接返回上海真实天气
  end
```

### 4. 模型上下文影响与生命周期（Agent Context Engineering）

- **Consumer**：PA 主会话、普通 `global` 主会话、普通 `single_thread` 会话（均限于根 Agent，不向外部/内部子 Worker 暴露 `external_credential` 与 `dynamic_mcp`）。
- **Context Lifecycle**：
  - **挂载前**：Agent 工具表仅增加 2 个轻量的基础设施工具定义（`external_credential`、`dynamic_mcp`），不预挂载任何外部 MCP 工具 schema；日常对话零第三方 schema 负担。
  - **动态挂载后**：`DynamicMcpService` 在该 Agent 的 Cordis 作用域内注册 `McpClient`，`ToolSelection` 收到 `tools/change` 后将其 `mcp__<server>__*` 工具加入该 Agent 的可见集合；在**同一轮的下一次模型请求**（或续办唤醒轮）中，模型即看到官方原生工具 schema 与入参并直接调用。
  - **唤醒注入（Before / After）**：卡片提交成功/取消/过期后，宿主向原会话注入结构化系统唤醒（含权威 `credentialResume: { status: 'authorized' | 'cancelled' | 'expired' | 'revoked', target_id, mounted_tools? }`，**绝不含凭据明文**），引导模型直接续办原请求或告知取消/失效；同时在执行续办敏感调用前经 `inspectTurnCredentialResume` 复核活态归属，防止停用/撤销后的迟到唤醒生效。
  - **卸载与撤销**：调用 `dynamic_mcp(unmount)` 或 `external_credential(clear)` 时立即 `fiber.dispose()` 并从 `ToolSelection` 移除工具名，下一次模型请求工具列表不再包含该 MCP 工具（历史调用记录保留但不可再调）；已注销的凭据值在当前进程生命周期内继续保留于 `SecretRedactionRegistry`，防止迟到输出带回明文。
  - **审批交互（`NanoApproval`）**：
    - `external_credential(status)` 与 `dynamic_mcp(list)` 归为只读安全查询；
    - `external_credential(request)` 允许在真人发起的私聊轮次直接发起卡片（真人填写提交本身即显式授权），但在 `external_event` / `schedule` / `heartbeat` / 无人值守来源上 fail-closed 拒绝；
    - `external_credential(clear)`、`external_credential(run_cli)`、`dynamic_mcp(mount | unmount)` 与所有动态挂载的 `mcp__<server>__*` 均严格走既有 `NanoApproval`（Auto ON 走审核模型、Auto OFF 按模式询问或拒绝、外部事件 fail-closed）。
  - **随包内置 Skill 同步**：更新 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md`，向 PA 与普通 Agent 说明通用凭据卡片、动态 MCP 挂载与受控 CLI 凭据交付边界。
- **Validation**：隔离测试与真实模型验证须检查实际出站模型请求与工具返回负载：确认凭据明文（及 URL 编码）在请求、响应、错误、日志、IM 数据库与 spill 存储中均不存在；确认动态挂载后模型在原对话自主调用官方 `mcp__*` 工具且跨 Agent 隔离成立。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | `src/IM/frontend/src/features/chat/` 新增通用受保护凭据卡片组件（按 `delivery_mode` 展示隐私说明）、`@noble/*` 客户端 X25519+AES-GCM 密封、提交/取消 API、422 修正与 409 跨端收敛，覆盖 PA 与普通 Agent 1:1 私聊 | `pnpm --filter @nano/im-frontend test` + Playwright 隔离端到端浏览器验收（双端收敛、422/409、PA 与普通 Agent） |
| `Desktop (macOS)` | `shared` | 桌面主窗口直接加载共享 Web 前端包渲染同一受保护凭据卡片并走同源 HTTPS/loopback 安全上下文，无 `apps/desktop/` 原生宿主代码变更 | 复用 Web 契约与构建检查；验证安全来源判断兼容 Desktop WebView |
| `Desktop (Windows)` | `shared` | 同 `Desktop (macOS)`，主窗口复用共享 Web 前端包，无 `apps/desktop/` 变更 | 同上 |
| `iOS` | `native-sync` | `src/IM/ios/NanoIM/` 原生 SwiftUI 同步实现受保护凭据卡片（含 `delivery_mode` 隐私说明）、CryptoKit X25519+HKDF+AES-GCM 密封（对齐 `credential-handoff-vectors.json`）、提交/取消与跨端终态收敛 | `swift test` / `CredentialHandoffTests.swift`（覆盖跨语言加密向量、状态收敛、422/409、PA 与普通 Agent）+ Xcode 模拟器编译验证 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node/src/` 实现 `node.credential.handoff` 解密路由、普通 Agent 持久唤醒拉取/确认、全分区 `nodeDshHome`/`channelKeyPath` 路径守卫注入；`packages/dsh-integration/` 实现受控 CLI `0600` 临时文件跨三系统权限与自动清理 | Node + DSH 单元与集成测试（覆盖跨 Agent 隔离、动态 MCP、CLI 受控交付、精确值脱敏、`agent.deletion.purge`） |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **组 1：架构、安全边界与 Context 审查** | 代码实现是否忠实于 `design.md` 与架构红线（无私有 DSH import / 无 `pa_ecosystem`）；`(agentId, targetId, slotId)` 跨 Agent 隔离、目标绑定防重定向、普通 Agent 仅主人 1:1 私聊鉴权、`tools/post-execute` 精确值脱敏（含 PTC 与 spill 前拦截）、`NanoApproval` 外部事件 fail-closed 及随包 `nanoassistant-docs` 与动态工具 Context 生命周期是否全部闭环 | `change-code-review` + `agent-context-review`（合并同一独立审查者，M1 实现完成后） | 核对 diff、契约测试（`test_runtime_dependency_contract.py`）、单元/集成测试与隔离运行时实际出站 LLM 请求/工具返回脱敏日志；共享工作树 `unit/feat-892-agent-credential-handoff-and-dynamic-mcp` |
| **组 2：真实产品端到端旅程与双端卡片体验审查** | 在隔离真实栈（IM + Node + DSH + Web + iOS 测试）上，用户能否走通：① PA 与普通 Agent 私聊受保护卡片（422 修正、取消/过期、多端收敛防重入）；② 隔离 HTTP MCP 与**高德官方 MCP** 首次填 Key 动态挂载、自动续办、静默复用、回显脱敏与对话内撤销卸载；③ 隔离 CLI 受控凭据交付、无关 `bash` 不可见与回显脱敏；以及 Web 卡片信息组织与隐私提示清晰度 | `product-journey-review` + `frontend-experience-review`（合并同一独立审查者，复用同一隔离运行栈，M1 实现完成后） | `./scripts/e2e-up.sh` 隔离运行栈 + 真实模型 + 真实高德 Web 服务 Key（真人交互或已授权隔离测试）+ 隔离合成回显 MCP/CLI + 双浏览器窗口收敛实测 + 截图与 iOS 单元/编译证据 |

## 契约层增量 (delta-spec)

- **IM Gateway Relay**：[`specs/im/gateway-relay.md`](specs/im/gateway-relay.md) — 新增 `node.credential.handoff` 密文中继、通用 `credential.request.{create,clear_fence,resume_check}` 与普通 Agent `agent_credential_wakeups` 持久唤醒契约。
- **IM Web Chat UX**：[`specs/im/web-chat-ux.md`](specs/im/web-chat-ux.md) — 新增 PA 与普通 Agent 1:1 私聊聊天内统一受保护凭据卡片（含按消费模式区分的隐私边界说明、422 修正、409 跨端收敛与安全来源约束）。
- **IM iOS Client**：[`specs/im/ios-client.md`](specs/im/ios-client.md) — 新增原生 SwiftUI 受保护凭据卡片、CryptoKit 端到端密封与跨端收敛对齐契约。
- **Gateway Agent Capabilities**：[`specs/gateway/agent-capabilities.md`](specs/gateway/agent-capabilities.md) — 新增通用受保护凭据交接（MCP / 受控 CLI / 预留 SSH）、按 Agent 作用域动态挂载/卸载官方 MCP、精确值防回流脱敏与路径守卫契约。

## 风险与回退

- **风险 1：普通 Agent 共享 `'ordinary'` 分区导致的跨 Agent 串用或删除残留**
  - 缓释：所有 DSH 凭据键、内存槽表、动态 MCP fiber 注册表与 `ToolSelection` 动态工具集合均强制以 `agentId` 为第一维键；`agent.deletion.purge` 同步卸载该 Agent 全部动态 MCP 并清除其全部凭据槽与 IM 表记录；自动化测试显式覆盖「同宿主两个普通 Agent 互不可见」。
- **风险 2：上游 MCP/CLI 在长输出（>64KB）或 PTC 代码执行路径绕过脱敏**
  - 缓释：`tools/post-execute` 非 `prepend` 拦截早于 `dsh-spill-policy` 落盘，且同步脱敏 PTC `value` 与 `tools/ptc-dispatch-log`；`run_cli` 内部控制输出在内存脱敏后再返回，不让原始凭据写入 subprocess spill 文件。
- **风险 3：真实高德 MCP 上游验证依赖个人 Web 服务 Key**
  - 缓释：先以隔离本地 HTTP MCP（含主动回显合成 Key 的探针）跑通全部自动化与真实模型闭环，再提供隔离预览窗口由用户亲手在受保护卡片内填入真实高德 Web 服务 Key 完成真实验收（绝不要求用户把 Key 发进聊天）。
- **回退方案**：本变更所有新增表、RPC、工具与卡片均向后兼容，无存量数据破坏性迁移；若需回退，直接 revert PR 即可，既有聊天、PA 与普通 Agent 功能不受影响。

## 一次性部署迁移

无（IM SQLite 新表由启动 `schema.sql` 幂等建表，节点复用既有 `channel-credentials-v1.pem`，无旧数据迁移需求）。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM + Node + DSH + Web） | `./scripts/e2e-down.sh`（在 worktree 根执行） | `./scripts/e2e-up.sh`（在 worktree 根执行，自动隔离端口、DB、workspace 与 node_id） | `curl -sf http://127.0.0.1:<im_port>/health` 且 Web IM 登录页返回 200、节点状态 `online` |

**Review 驱动方式**：
1. 自动化门禁：依次运行契约测试（`pytest tests/contract/test_runtime_dependency_contract.py`）、`packages/channels` / `packages/product-contracts` / `packages/dsh-integration` / `packages/personal-assistant` / `apps/node` / `apps/im-server` / `src/IM/frontend` 测试、`swift test`（iOS `CredentialHandoffTests`）与 `scripts/docs_check.py` / `scripts/check_platform_parity.py`。
2. 隔离产品旅程：通过 `./scripts/e2e-up.sh` 启动隔离栈，用 Playwright 验证 PA 与普通 Agent 1:1 私聊的卡片提交、422 修正、取消/过期、双页 409 收敛、本地回显 MCP/CLI 脱敏与跨 Agent 隔离；真实高德官方 MCP 验收由用户或受权隔离环境在受保护卡片输入个人 Web 服务 Key 验证。完成后执行 `./scripts/e2e-down.sh` 回收全部临时进程与数据。

**验收前置**：
- 自动化与隔离回显 MCP/CLI 验收：无仓库外前置。
- 真实高德官方 MCP 验收：需用户在隔离窗口受保护卡片内提供有效高德开放平台 Web 服务 API Key（仅填卡片、不发聊天、不落仓库）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | 通用安全凭据交接、动态 MCP 挂载与受控 CLI 凭据交付 | 无 | `G1` | `packages/product-contracts/**`、`packages/channels/**`、`src/IM/shared/**`、`apps/im-server/**`、`apps/node/**`、`packages/personal-assistant/**`、`packages/dsh-integration/**`、`src/IM/frontend/**`、`src/IM/ios/**`、`tests/contract/test_runtime_dependency_contract.py` | **[reviewer]** 覆盖 `spec.md` 全部 12 条 Scenario：① PA 与普通 Agent 1:1 私聊在 Web 与 iOS 均呈现统一受保护卡片，按 MCP/CLI 清晰区分隐私说明，支持 422 修正、取消/过期、多端 409 收敛防重复续办，外部通道仅给不携密回链；② 官方 MCP（隔离 HTTP MCP + 真实高德官方 MCP）按需动态挂载并自动续办原请求，后续静默复用，跨 Agent 严格隔离且撤销后干净卸载；③ CLI 受控凭据复用同一卡片并续办，无关普通 `bash` 不可见且临时文件自动清理；④ 上游 MCP/CLI 正常输出与报错回显凭据（含 URL 编码）均被脱敏，目标绑定防改址复用，对话内撤销/更换即时生效。<br>**[worker]** ① 复用并去耦 `feat-873` 66 个通用文件，不含任何 `pa_ecosystem` 业务代码；② 新增 `@deepseek-ai/dsh-mcp-client: "0.2.2-rc.5"` 并通过 `test_runtime_dependency_contract.py`、`docs_check.py`、`check_platform_parity.py`；③ 全量受影响包单测/集成测试（含同宿主双普通 Agent 隔离、PTC 脱敏、spill 前拦截、`agent.deletion.purge`、iOS `CredentialHandoffTests` 跨语言向量）绿灯；④ 留存隔离真实模型旅程证据（含回显脱敏出站请求检查、Web 卡片截图与真实高德 MCP 验收记录）到 `review.md`。 |
