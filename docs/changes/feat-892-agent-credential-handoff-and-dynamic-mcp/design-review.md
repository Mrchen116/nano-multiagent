# Design Review: feat-892-agent-credential-handoff-and-dynamic-mcp

## Round 1

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, Antigravity subagent `2d932360-3ed3-491d-8d12-dfcb7fc027d3`)
- **target**: `docs/changes/feat-892-agent-credential-handoff-and-dynamic-mcp/` @ frozen commit `ca1ff1bc0` (worktree `/Users/czj/Repos/nano-multiagent/.worktrees/feat-892-agent-credential-handoff-and-dynamic-mcp`, branch `unit/feat-892-agent-credential-handoff-and-dynamic-mcp`)
- **review_mode**: `full`
- **mode_reason**: Gate 2 Round 1 全量独立设计审查（覆盖现状断言、用户约束、核心架构与 DSH/Node/PA/IM 装配落点、安全边界、Agent Context 设计模式、前端体验与原型边界、五端对齐与审查安排、delta-spec、milestone）。
- **started_at**: `2026-12-08T14:10:20+09:00`
- **completed_at**: `2026-12-08T14:19:21+09:00`
- **duration**: `9m 1s`

### Verdict

**Issues Found** — `4 CRITICAL`, `4 WARNING`, `2 Recommendations`

本方案的顶层方向（方案 A：上半段统一卡片/加密/隔离/脱敏 + 下半段按 MCP/CLI/预留 SSH 分流、砍掉 `pa_ecosystem` 业务转发层、同时支持 PA 与普通 Agent 一对一私聊）与用户需求及 Nano 架构红线高度契合。但在对照真实工作树代码与 DSH `0.2.2-rc.5` 产物逐项核实产品组装入口后，发现 **4 处会在实施或运行时直接导致崩溃、回复丢失、脱敏漏口或契约断链的 CRITICAL 缺陷**，以及 **4 处会导致鉴权误拒、跨端解密失败、模型上下文断层或长期契约失真的 WARNING 问题**，需在进入实施前修订收口。

### Coverage & Evidence

1. **现状断言与 DSH `0.2.2-rc.5` 运行时边界核查**：
   - 核对 `tests/contract/test_runtime_dependency_contract.py`、`packages/dsh-integration/package.json`、`packages/dsh-integration/cordis.patch.yml` 及本机 pnpm store 内 `@deepseek-ai/dsh-base@0.2.2-rc.5`、`@deepseek-ai/dsh-mcp-client@0.2.2-rc.5`、`@deepseek-ai/dsh-tools@0.2.2-rc.5`、`@deepseek-ai/dsh-spill-policy@0.2.2-rc.5`、`@deepseek-ai/dsh-tool-executor-ptc@0.2.2-rc.5`、`@deepseek-ai/dsh-credentials@0.2.2-rc.5`、`@deepseek-ai/dsh-credentials-local@0.2.2-rc.5`、`@deepseek-ai/dsh-sandbox@0.2.2-rc.5`、`@deepseek-ai/dsh-subprocess@0.2.2-rc.5`、`@deepseek-ai/dsh-agent-preset-registry@0.2.2-rc.5`。
   - **已核实正确**：`@deepseek-ai/dsh-mcp-client@0.2.2-rc.5` 公开导出 `.`（含 `apply`/`probeServer`/`Config`/`connectionStatusOf`）且支持 `streamable-http` URL/headers 与 `stdio` 模板替换（`expandTemplates: true`）；`dsh-mcp-client` 确仅脱敏错误/诊断、不脱敏成功工具结果（`lib/index.js:500`）；`dsh-spill-policy` 的 `tools/post-execute` 确以 `{ prepend: true }` 注册并先 `await next()` 再保存 `spillStore`；`dsh-base` 确已挂载 `credentials-local`、`subprocess-local`、`sandbox-local`、`sandbox-policy`、`spill-policy`。
   - **已发现矛盾/缺口**：见 `R1-C1`（`agent.ctx` 挂载 vs `tools.restrict()` 必抛错）、`R1-C3`（`tools/post-execute` 保留未脱敏 `result.error.message` 与原生 `result.value`，返回 `value` 又会绕过 `dsh-spill-policy`；且 `packages/dsh-integration/package.json` 未声明 `@deepseek-ai/dsh-sandbox`）、`R1-C4`（`probeServer` 无落盘探活隔离与 `mcpConfig` 持久化断链）。
2. **核心产品装配入口核查（`apps/node`、`packages/personal-assistant`、`packages/dsh-integration`、`apps/im-server`）**：
   - 核对 `packages/dsh-integration/src/{index.ts,agent-config.ts,capabilities.ts,product-bridge.ts,agent-deletion.ts,tool-presentation.ts,policy/approval.ts}`、`packages/product-contracts/src/capabilities.ts`、`apps/node/src/{main.ts,runtime-partitions.ts}`、`packages/personal-assistant/src/{single-thread.ts,global-agent.ts,tool-references.ts}`、`apps/im-server/src/{schema.sql,conversation-access.ts,personal-agent.ts,event-source-proposals.ts,agent-deletion.ts}`。
   - **已发现阻断/缺陷**：见 `R1-C1`、`R1-C2`（`SingleThread.reconcile()` 无 `NodeStore` input 必静默丢回复；`NanoApproval.route()` 将续办轮判 `unattended` 导致 Auto OFF 误拒；`fixedTools()` 仅覆盖 `global` 不覆盖 `single_thread`）、`R1-W1`（`agentProfile.owner_id` ≠ `users.id`、`agent-deletion.ts` 清理未明确）。
3. **跨分支复用资产核查（`unit/feat-873-pa-ecosystem-entry` @ `d1f94c49d`）**：
   - 核对 `packages/product-contracts/src/credential-requests.ts`、`src/IM/shared/credential-handoff-vectors.json`、`packages/dsh-integration/src/credentials/{keys.ts,guard.ts,handoff-service.ts}`、`apps/im-server/src/credential-requests.ts`、`src/IM/frontend/src/features/chat/{credential-handoff-crypto.ts,components/credential-request-card.tsx}`、`src/IM/ios/NanoIM/Features/Chat/ChatMessageView.swift`。
   - **已发现漂移**：见 `R1-C4`（`feat-873` 有 PA 外部通道 `conversation_url` / `target_conversation_id` 闭环而 `design.md` 遗漏）与 `R1-W1`（AAD 字段名 `consumer_id` → `target_id` 及 `fields[].key` → `name` 与向量文件不一致）。
4. **架构职责与复用判断（`codebase-design`）**：
   - 肯定：坚持在 `packages/dsh-integration` 通过公开 exports 复用 `dsh-mcp-client` / `dsh-credentials` / `dsh-subprocess` / `dsh-sandbox`，不引入业务转发层；IM 侧对普通 Agent 独立 `agent_credential_wakeups` 而不耦合 `relay_tasks` 的职责划分合理。
   - 需修正：`DynamicMcpService` 应复用与 `WorkspaceExtensions` 一致的 `PresetScope`（`preset.ctx`）而非 `agent.ctx`，避免另造与 `ToolSelection` 冲突的生命周期层（`R1-C1`）；`McpClient` 凭据解析建议以受限 `credentials` 子作用域包装 `NanoCredentialStore`，避免向全局 `.credentials.yaml` `refs:` 双写凭据（`R1-C4` / `R1-R1`）。
5. **Agent Context 审查（设计模式）**：
   - 核对 `design.md` §接口与数据流-4 与 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md`。
   - **已发现缺口**：见 `R1-W2`（工具入参与等待期防索要明文返回契约、`source_message_id` 三类会话来源、唤醒载荷短引用投影及 `skills-tools-memory.md:36,68` 现存冲突条款）。
6. **前端体验、原型边界与五端对齐核查（设计模式）**：
   - 核对 `apps/desktop/src/{lib.rs,host_server.rs}`（确认 Desktop 通过本地 loopback `127.0.0.1` 或 `im_origin` 加载共享 Web 包，`shared` 分类成立，安全上下文校验兼容）、Web/iOS 既有卡片结构及 `design.md` §五端对齐矩阵。
   - **原型边界判断**：本变更在复用 `feat-873` 既有卡片基础上做局部信息增量，不因无 `prototype.html` 阻断；但新增的三大用户决策元素（请求方、`target_display`、按 `delivery_mode` 分级隐私提示）缺少信息层级与窄屏截断设计决定，记为 `R1-W3`。
7. **Delta-spec、文档完整性、审查安排与 Milestone 核查**：
   - `python3 scripts/docs_check.py` 在当前 worktree 通过（`256 maintained Markdown sources, 75 required routes`）。
   - **审查安排**：2 个合并编组（架构/安全/Context + 真实产品旅程/双端体验）覆盖目标清晰，且复用隔离运行栈，无多余 Gate；补充要求实施后实查出站 LLM 请求、IM 工具卡片（`tool-presentation.ts`）与 `spillStore` 脱敏结果。
   - **一次性部署迁移**：确认无存量数据迁移，无需 `deployment-prompt.md`。
   - **Delta-spec 缺口与过度绑定**：见 `R1-W4`（缺少 `specs/gateway/tool-approval.md`、缺少 PA 外部通道 Scenario、未用 `MODIFIED` 衔接 `agent-capabilities.md` 既有工具选择条款，且在行为契约中写死了内部钩子名与 SQLite 表名）。
   - **Milestone**：`M1` 范围与验收投影完整覆盖 `spec.md` 12 条 Scenario，但需同步纳入上述修订后的契约与测试项（如 `PresetScope` 跨重启复用、SingleThread 续办回传与 Auto OFF 审批、`dsh-sandbox` 依赖声明与 `tool-presentation` 脱敏）。

### Historical Issue Closure

N/A（Round 1 首轮全量审查，无历史遗留问题）。

### Issues

#### `R1-C1`（CRITICAL）：动态 MCP 挂载作用域与 `dsh-tools.restrict()` 冲突导致必现崩溃，且缺跨会话/重启静默复用持久化与子 Agent 继承隔离

- **位置**：`design.md` §现状分析-既有约束（L37）、§可复用能力（L48）、§接口与数据流-3/4（L206, L222, L224）
- **证据**：
  1. 实核 `@deepseek-ai/dsh-tools@0.2.2-rc.5/lib/index.js:453-508`：`view(scope)` 将注册在 `agent.ctx` 自身层（`own.tools`）的工具写入 `visible` 与 `knownNames`，**但不会写入 `restrictableNames`**；而 `restrict({ allow })`（L464-466）强制断言 `allow` 中所有名字都在 `restrictableNames` 内，否则抛出 `Error: tools.restrict() names unknown global tool "mcp__..."`。
  2. 实核 `packages/dsh-integration/src/capabilities.ts:83-88, 102, 158-162`：`ToolSelection` 监听 `tools/change` 后，从 `agent.ctx.tools.schemas(agent)`（返回 `view(agent).visible`，包含 `own.tools`）构造 `known`，并调用 `agent.ctx.tools.restrict({ allow: [...this.selection(config, [...known], agent), ...fixed].filter(...) })`（L161 注释明确写明 `// Root product tools are scope-local; DSH excludes local-only names from inherited masks.`）。
  3. 因此 `design.md` 同时指定 `agentCtx.plugin(McpClient, config)`（L48）与“动态挂载的 `mcp__<server>__*` 必须主动注册进 `ToolSelection` 才能对模型可见”（L37/L222）存在硬冲突：无论是否配置 `toolAllowlist`，一旦 `McpClient` 在 `agent.ctx` 注册工具触发 `tools/change`，`ToolSelection.refresh()` 即会向 `restrict({ allow })` 传入 `mcp__*` 并**立即抛错崩溃**。
  4. 同时，`dsh-tools` 子 Agent 会通过 `ScopedLayers.chainLayers()` 继承父 `agent.ctx` / `preset.ctx` 工具，设计未要求在 `ToolSelection.refresh()` 对 `isOrdinaryChild(agent) || workRole` 排除动态 `mcp__*`；且 `agent.ctx` 随单次 `Session` 销毁，无法兑现 `spec.md` Scenario 2“后续对话静默复用已保存的连接”（含 `/new`、新会话、DSH 重启）。实核 `@deepseek-ai/dsh-agent-preset-registry@0.2.2-rc.5/lib/index.js:512-513` 与 `packages/dsh-integration/src/agent-config.ts:188-206`，每个 `agentId` 的 `PresetScope`（`preset.ctx`）已拥有独立 `createScope`，工具落在 `agent.ctx` 的 `inherited` / `restrictableNames` 层，与 `WorkspaceExtensions` 机制完全一致。
- **未修后果**：首次挂载任何动态 MCP 即在 `tools/change` 崩溃；原生子 Agent 意外继承宿主动态 MCP 工具；进程重启或 `single_thread` 切换会话后已接通 MCP 失效。
- **修订要求**：明确将 `DynamicMcpService` 挂载作用域改为 per-`agentId` `PresetScope`（`preset.ctx`，对齐 `WorkspaceExtensions`），并在 DSH `storageDomain` 持久化 `(agentId, serverName)` 挂载声明（仅存模板与 `target_binding`，不存明文）以便进程重启或新 `PresetScope` 重建时静默重连；同步在 `ToolSelection` 中将当前 Agent 动态 MCP 工具纳入根 Agent 选择集，并显式从子 Agent / 内部子 Worker 排除（同时不经 `exportedPluginTools` 泄露给外部 CLI Worker）。

#### `R1-C2`（CRITICAL）：普通 Agent `single_thread` 续办回复静默丢失、`NanoApproval` 续办轮误判 `unattended` 拒杀工具，且 `fixedTools` 未覆盖 `single_thread`

- **位置**：`design.md` §关键决策-3（L125）、§接口与数据流-4（L219-228）
- **证据**：
  1. **`SingleThread` 静默丢回复**：`design.md` L125 写明 `single_thread` 续办为“直接 `session.submit` 到该会话 + `reconcile`”。但实核 `packages/personal-assistant/src/single-thread.ts:631-632`，`reconcileAdmitted()` 仅处理 `store.deliveryInputs(sessionId, noticeTurns)` 返回的已登记输入（为空直接 `return`）。若未仿照 `backgroundAdmitted`（L304-309）构造携带 `metadata.runtime_input_id` 的合成 `RelayInput` 经 `store.receive(sessionId, input)` 登记（使 `receipt()` L878 跳过无 `relay_task_id` 的回执请求），`reconcile()` 绝不会发送 `turn_start` / `message_completed` 到 IM。
  2. **`NanoApproval` 续办误拒与绕过缝隙**：实核 `packages/dsh-integration/src/policy/approval.ts:144-151, 174-196`，`route()` 仅将 `isHumanSource(input.source)` 或 `channel ∈ ['task-execution', 'task-change']` 判为 `interactive`，其余 `nano-system` 一律判为 `unattended`。凭据续办轮是 `nano-system` 唤醒，在 `single_thread` + Auto OFF 下会落入 `unattended` → 按默认 `unattendedFallback: 'deny'` **直接拒杀** `mcp__*` / `run_cli` 而不弹交互审批；Auto ON 下分类器也缺少与原主人指令的显式关联。同时 `approval.ts:253` 未排除 `external_credential` / `dynamic_mcp` 被 `alwaysAllowTools` 静默放行，也未明示当 `unattendedFallback === 'allow'` 时 `schedule`/`heartbeat` 来源仍须 fail-closed 拦截 `external_credential(request|clear|run_cli)` 与 `dynamic_mcp(mount|unmount)`。
  3. **`fixedTools` 漏掉 `single_thread`**：实核 `packages/product-contracts/src/capabilities.ts:127-132`，`fixedTools()` 仅在 `mode === 'global'` 时返回业务固定工具；而 `apps/im-server/src/schema.sql:75` 中所有 Agent 默认带有 `tool_allowlist_json = '[]'`。若不将 `external_credential` 与 `dynamic_mcp` 加入 `global` 和 `single_thread` 两类根角色的 `fixedTools`（并写入 `MAIN_AGENT_EXCLUSIVE_TOOLS` 及 `ToolSelection.refresh()` L156 子 Agent 禁用列表），带 `toolAllowlist` 的普通 `single_thread` Agent 将完全看不到这两个根工具。
- **未修后果**：普通 `single_thread` Agent 填卡后无回复回到聊天窗口；Auto OFF 下续办直接被拒；配置了工具白名单的 `single_thread` Agent 无法发起凭据请求或挂载 MCP。
- **修订要求**：在 `design.md` 明确：① `single_thread` 凭据唤醒经 `SingleThread` 合成 `RelayInput`（带 `metadata.runtime_input_id` 与防重入去重键）走 `store.receive` + `submit` + `reconcile` 闭环交付；② `NanoApproval` 对活态校验通过的凭据续办轮（`single_thread`）按 `interactive` 路由并在分类器中保留原主人请求证据，且将 `external_credential` / `dynamic_mcp` 排除出 `alwaysAllowTools` 并对 `external_event` / `schedule` / `heartbeat` / 无人值守来源独立 fail-closed（不受 `unattendedFallback === 'allow'` 影响）；③ 将 `external_credential` / `dynamic_mcp` 纳入 `global` 与 `single_thread` 根角色的 `fixedTools` 与 `MAIN_AGENT_EXCLUSIVE_TOOLS`，同时对所有子 Agent/Worker 禁用。

#### `R1-C3`（CRITICAL）：`tools/post-execute` 脱敏在 DSH `0.2.2-rc.5` 下漏脱敏 `result.error.message` 与原生 `result.value`（且返回 `value` 会绕过 `dsh-spill-policy`），并遗漏 `@deepseek-ai/dsh-sandbox` 依赖声明

- **位置**：`design.md` §现状分析（L21, L36, L50）、§关键决策-4/5（L130, L139-141）
- **证据**：
  1. 实核 `@deepseek-ai/dsh-tools@0.2.2-rc.5/lib/pipeline.js:667-699` 与 `@deepseek-ai/dsh-spill-policy@0.2.2-rc.5/lib/index.js`：
     - 当 `result.isError === true` 时，返回 `{ kind: 'accept', content: redacted }` 仅替换 `content`，**原样保留未脱敏的 `result.error.message`**（L694-698）；仅返回 `{ kind: 'block', feedback: redacted }` 会重建 `error.message`（L670-680），但 `block` 会跳过 `dsh-spill-policy`（`if (decision.kind !== "accept" ...) return decision`）。
     - 当原生调用（`exec.parent === undefined`）成功返回时，仅返回 `{ kind: 'accept', content: redacted }` 会**保留未脱敏的 `result.value`**，而 `packages/dsh-integration/src/tool-presentation.ts:62` 在 `tools/result` 中直接读取 `result.value` 投影到聊天工具卡片，存在明文旁路泄露；若改为返回 `{ kind: 'accept', value: redactedValue }`，则 `dsh-spill-policy` 因 `Object.hasOwn(decision, "value")` **直接跳过 spill 截断**，且 `pipeline.js:682` 禁止同时返回 `value` 与 `content`（会抛 `TypeError`）。
  2. 实核 `packages/dsh-integration/package.json` 与 `tests/contract/test_runtime_dependency_contract.py:240`：`design.md` L50、L130 要求 `run_cli` 使用 `@deepseek-ai/dsh-sandbox`（`ctx.sandbox.confine`），但 L21 仅声明新增 `@deepseek-ai/dsh-mcp-client`，`package.json` 中并无 `@deepseek-ai/dsh-sandbox`（仅有 `dsh-sandbox-policy`），任何 `@deepseek-ai/dsh-sandbox` 导入都会直接触发架构契约单测失败；且 `@deepseek-ai/dsh-sandbox/lib/types/index.d.ts` 中 `confine()` 仅接受 `ConfinedSandboxMode`（`read-only | workspace-write`），不接受 `danger-full-access`，设计未说明 `run_cli` 如何通过 `ctx.sandboxPolicy.resolve({ session })` 适配。
- **未修后果**：凭据明文可经 `result.error.message` 或原生 `result.value` → `tool-presentation.ts` 泄露到轨迹与 IM 界面；或返回 `value` 导致大结果绕过 `dsh-spill-policy`；新增 `dsh-sandbox` 引用破坏架构红线测试。
- **修订要求**：① 细化脱敏分层：在 `tools/post-execute` 中，对 `result.isError === true` 命中脱敏时返回 `{ kind: 'block', feedback: boundedRedactedContent }` 同步净化 `error.message` 并有界截断；对原生成功结果，同时在 `tool-presentation.ts` 出口对投射字段走 `SecretRedactionRegistry.redact`（或在 `run_cli` 返回前即完成内存脱敏，并对超大结果先脱敏再交由 `dsh-spill-policy`），避免触发 `value` 与 `spill-policy` 互斥；② 在 `design.md` 与 `M1` 明确新增声明依赖 `@deepseek-ai/dsh-sandbox: "0.2.2-rc.5"` 并补齐 `run_cli` 对 `ctx.sandboxPolicy.resolve({ session })`（含 `danger-full-access` 分支）与 `cwd` 的处理。

#### `R1-C4`（CRITICAL）：卡片提交验通契约未闭合（`mcpConfig` 无持久归属、`probeServer` 无落盘探活隔离与 CLI 校验缺失、遗漏 PA 外部通道回链流程）

- **位置**：`design.md` §接口与数据流-1/2/3（L153-167, L189-208）、§现状分析（L39, L49）、§关键决策-2/3（L119, L124）
- **证据**：
  1. **`mcpConfig` 断链**：时序图 L198 要求 `credential.handoff.submit_and_verify(agentId, targetId, slotId, secret, mcpConfig)` 并立即 `probeServer` + 挂载 `McpClient`，但 L153-155 的 `CredentialTargetBinding` 仅包含 `{ kind: 'mcp_http', origin, path_prefix }` / `{ kind: 'mcp_stdio', command, args_prefix? }`，不含 `serverName`、含 `${slot:api_key}` 的完整 `url` / `headers` / `args` / `env` 模板，且未定义该待验配置持久化在 IM `credential_requests` 还是 Node/DSH 持久存储中。若卡片 15 分钟有效期内节点/DSH 重启，或跨进程路由时，提交无法探活也无法自动挂载。
  2. **`probeServer` 写前隔离矛盾**：实核 `@deepseek-ai/dsh-mcp-client/lib/index.js:318,336,354,1316`，`probeServer` 仅在 `expandTemplates: true` 时对错误脱敏，且通过 `ctx.get('credentials').resolve(ref)` 读取凭据。设计未说明如何在**不先落盘到 `.credentials.yaml`** 的前提下向 `probeServer` 提供待验明文（违背 `spec.md`“校验失败不保存”），同时双写到全局 `ctx.credentials.set('NANO_CRED_<hmac>', ...)` 会在 `'ordinary'` 共享分区污染全局 `refs` 命名空间。
  3. **CLI 校验策略缺失**：`spec.md` Scenario 1 & 3 要求卡片校验失败返回 422 原地修正，但 `design.md` 仅写了 MCP 的 `probeServer`，未定义 `delivery_mode: 'cli'` 在 `submit_and_verify` 时的校验规则（如声明式字段格式/正则校验，明确禁止在未审批的提交路径上任意执行用户/模型提供的 CLI 探针命令，还是限定白名单探针）。
  4. **PA 外部通道（飞书/微信）链路缺失**：`spec.md` L78、L138-141 要求 PA 在飞书/微信触发缺凭据任务时，在 Crewden 主人私聊发卡并向外部通道返回不携密的 `conversation_url`，填卡后再自动续办回发原外部会话。`design.md` 仅写了普通 Agent 的 `c.external_source === null`，完全遗漏 PA 外部通道的 `source_message_id` / `target_conversation_id` / `conversation_url` / 卡片落点（`binding.conversation_id`）契约（对照 `unit/feat-873-pa-ecosystem-entry:apps/im-server/src/credential-requests.ts:230-310`）。
- **未修后果**：实施阶段无法闭合 `request → submit_and_verify → auto-mount` 数据流；重启后待填卡片无法验证；探活失败前提前污染凭据库或报错漏明文；CLI 422 校验无设计依据；PA 飞书/微信验收场景无法兑现。
- **修订要求**：① 明确持久化不含明文的待验挂接规格（`mount_spec_json` 或 DSH 持久待验表，绑定 `request_id` 与不可变 `target_binding`，重启可恢复）；② 明确 `probeServer` 使用内存临时 `credentials` 覆盖上下文（不写 `.credentials.yaml` 直到探活通过，且保持 `expandTemplates: true` 脱敏诊断）；③ 明确 `delivery_mode: 'cli'` 在 `submit_and_verify` 的安全校验策略（字段非空/声明式格式约束，默认不执行任意探针命令，真实业务执行在续办轮受 `NanoApproval` 管控）；④ 补全 PA 外部通道（飞书/微信）与普通 Agent（仅限 Crewden 本端私聊）在卡片落点、`conversation_url` 与续办回发目标上的完整分支设计。

---

#### `R1-W1`（WARNING）：普通 Agent 私聊主人鉴权混淆 `owner_id` 与 `user_id`、复用 `feat-873` 加密向量与字段契约漂移、`agent-deletion` IM 清理未明确

- **位置**：`design.md` §现状分析（L39）、§可复用能力（L44）、§关键决策-3（L124）、§接口与数据流-1（L158-160）、§风险与回退（L259）
- **证据**：
  1. 实核 `apps/im-server/src/event-source-proposals.ts:141`（`const owner = binding?.owner_user_id ?? ownerAccount(db, profile.owner_id)?.id;`）与 `apps/im-server/src/schema.sql:33,69`：`agent_profiles.owner_id` 是归属 `owner_id` 而非必然等于 `users.id`（`conversation_participants.user_id` 存的是 `users.id`）。`design.md` L39/L124 写“真人参与者就是 `agentProfile.owner_id`”，直接比对 `user_id === agentProfile.owner_id` 在 `users.id !== users.owner_id` 时会误拒合法主人。
  2. `design.md` L44 称 `feat-873` 的 `src/IM/shared/credential-handoff-vectors.json` 与三端加密代码“可直接复用”，但 L159-160 将 6 字段 AAD 中的 `consumer_id` 改为 `target_id`、将 `fields[].key` 改为 `fields[].name` 并新增 `required` / `aad_fields`。实核 `unit/feat-873-pa-ecosystem-entry:src/IM/shared/credential-handoff-vectors.json:21-28`，既有密文认证的是 `"consumer_id"`，若不显式定稿“沿用线协议键 `consumer_id`”还是“重生成向量并同步修改 Node/Web/iOS”，跨端解密必败。
  3. `apps/im-server/src/agent-deletion.ts:44-103` 的 `purgeCenterExecution()` 尚未定义对 `credential_requests`、`credential_slot_sequences`、`credential_clear_operations`、`agent_credential_wakeups` 的清理与旧卡片终态收敛规则。
- **未修后果**：部分账号的合法主人在普通 Agent 私聊被 403 拒绝；Node/Web/iOS 三端加密向量不兼容；永久删除 Agent 后 IM 残留可操作旧卡片或脏唤醒记录。
- **修订要求**：① 明确普通 Agent 主人判定使用 `ownerAccount(db, agentProfile.owner_id)?.id`（且核验 `conversation_participants` 恰为该真人与 `agent:<agentId>` 两人）；② 统一收口 AAD 字段名（`consumer_id` vs `target_id`）及 `fields` 字段名（`key` vs `name`/`required`），若改名则明确要求重生成 `credential-handoff-vectors.json` 并同步更新三端；③ 在 `design.md` 明确 `purgeCenterExecution()` 对 4 张新表及历史消息卡片的收敛/删除动作。

#### `R1-W2`（WARNING）：Agent Context 契约不完整（缺少工具入参与防索要明文返回引导、`source_message_id` 三类会话来源、唤醒短引用投影及 `nanoassistant-docs` 现存冲突条款）

- **位置**：`design.md` §关键决策-1（L110）、§接口与数据流-4（L217-230）
- **证据**（`agent-context-review` 设计模式）：
  1. `design.md` 未定义 `external_credential`（`status`/`request`/`clear`/`run_cli`）与 `dynamic_mcp`（`list`/`mount`/`unmount`）对模型可见的关键入参与返回语义：特别是 `source_message_id` 在 `single_thread`（DSH `user/message.source` 本身已有可信 `messageId`，但 `single-thread.ts:413-414` 仅在非话题 Web 私聊拼接 `IM message ID`）与 `global`/PA（经 `inbox` 短引用 `m_*`）如何获取/由宿主自动提取；且 `external_credential(request)` 的工具返回未明确指示模型“卡片已发出、本轮结束并等待系统唤醒、严禁在聊天中索要明文或轮询重试”。
  2. `design.md` L223 的唤醒样例 `credentialResume: { status, target_id, mounted_tools? }` 缺少 `global`/PA 续办所需、经 `toolReferences` 投影的 `conversation_ref` / `source_message_ref`（及 `revoked` 时剥离原会话引用、仅留 `fallback_owner_target` 的规则）以及 CLI 授权后的 `slot_id` / `${credential_file:<slot_id>}` 提示。
  3. 实核 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md:36,68`，L36 列举固定工具面，L68 明确断言 `MCP 尚未纳入当前开发入口的支持承诺。` `design.md` 需明确同步更新这两处，避免随包手册与新工具冲突。
- **未修后果**：模型在调用 `external_credential(request)` 时编造或漏传 `source_message_id`、等待期间向用户索要明文、续办时在 `global` 模式下不知道回复哪个会话，或读到手册“MCP 未支持”而拒绝挂载。
- **修订要求**：在 `design.md` §接口与数据流-4 补充模型可见的工具入参/返回值样例（含 `source_message_id` 宿主自动派生与短引用解析规则）、四态唤醒消息投影格式（区分 PA/`ordinary global`/`single_thread` 及 MCP/CLI/revoked），并指明同步修订 `skills-tools-memory.md:36,68`。

#### `R1-W3`（WARNING）：前端受保护卡片新增决策信息（请求方、`target_display`、分级隐私提示）的信息层级与窄屏呈现决定未收口

- **位置**：`design.md` §接口与数据流-1（L158-159）、§五端对齐矩阵（L236, L239）
- **证据**（`frontend-experience-review` 设计模式与原型边界核查）：
  - 实核 `unit/feat-873-pa-ecosystem-entry:src/IM/frontend/src/features/chat/components/credential-request-card.tsx` 与 `ChatMessageView.swift`：既有卡片仅渲染 `title`、`description`、`official_url` 与固定 MCP-only 隐私说明，**不包含** `spec.md` L74、L92 新增的三大用户决策要素：① 请求方标识（PA 或普通 Agent 名称）；② `target_display`（目标 MCP 端点 URL 或 CLI 命令，防改址钓鱼）；③ 按 `delivery_mode` 区分的隐私边界提示（尤其 `controlled_cli` 须用平实语言说明“不进聊天和模型上下文，但会交给本次指定命令使用”，不可暴露 `L1`/`delivery_mode` 等内部术语，且视觉上应与 `host_only` 可区分）。
  - 当前 `design.md` 仅列出 DTO 字段名，未说明卡片内信息阅读顺序、长 URL/命令在窄屏（iPhone）下的防截断/展开策略（确保域名与主操作按钮始终可达）以及三类 `privacy_notice_kind` 的具体用户文案边界。
- **未修后果**：Web 与 iOS 实施时信息层级与文案割裂，窄屏下长目标地址截断导致用户无法核实凭据去向，或 CLI 边界告知不清晰。
- **修订要求**：在 `design.md` 补充统一卡片的信息层级顺序（请求方 + 标题 + 状态徽章 → 目标确认区 `target_display`（单行不藏 host / 支持完整折行查看）→ 按 `privacy_notice_kind` 区分的清晰文案与视觉层级 → 密文输入字段 → 主次操作），并明确 Web 与 iOS 共享同一信息语义（不要求额外制作 `prototype.html`）。

#### `R1-W4`（WARNING）：Delta-spec 存在目标缺口（遗漏 `gateway/tool-approval.md` 与 PA 外部通道场景、未衔接既有工具白名单条款）且渗入内部实现名

- **位置**：`specs/gateway/agent-capabilities.md`（L13）、`specs/im/gateway-relay.md`（L9, L14）、`design.md` §契约层增量（L249-254）
- **证据**：
  1. `docs/specs/gateway/agent-capabilities.md:9` 明确规定“自动审批策略与审核证据见 `tool-approval.md`”，本次变更修改了 `NanoApproval` 的只读放行、卡片直放、外部事件/无人值守 fail-closed 及续办轮路由，却缺少 `specs/gateway/tool-approval.md` delta-spec。
  2. 新增 `external_credential` / `dynamic_mcp` 作为全模式根固定工具，以及动态挂载 `mcp__*` 越过静态 `tool_allowlist` 自动可见，改变了 `docs/specs/gateway/agent-capabilities.md:451`（固定基础能力）与 `L848`（工具集按工具选择兑现）的既有适用条件，需要 `MODIFIED` 或显式边界衔接。
  3. `spec.md` L138-141 的 PA 外部通道（飞书/微信不索要明文、提供不携密 Crewden 回链）未在任何 delta-spec 中出现。
  4. `specs/gateway/agent-capabilities.md:13` 写入内部 DSH 钩子名 `tools/post-execute`，`specs/im/gateway-relay.md:9,14` 写入内部表名 `pa_source_events` 与 `agent_credential_wakeups`，超出 `docs/specs/CONTRIBUTING.md`“对外可观察行为”边界，可能将等价的内部实现误判为回归。
- **未修后果**：长期行为契约缺少审批与 PA 外部通道护栏，既有工具白名单条款与新规则口径冲突，且行为 spec 过度绑定内部存储/钩子名。
- **修订要求**：补充 `specs/gateway/tool-approval.md` delta-spec；在 `specs/gateway/agent-capabilities.md` / `specs/im/gateway-relay.md` 补全 PA 外部通道安全回链 Scenario 并衔接既有固定工具/白名单条款；将内部钩子名（`tools/post-execute`）与内部表名（`pa_source_events`/`agent_credential_wakeups`）从 delta-spec 移除（保留在 `design.md`），改写为可观察的契约保证。

### Recommendations

- **`R1-R1`（可选架构简化）**：为 `DynamicMcpService` 的每个挂载实例及 `probeServer` 提供按 `(agentId, targetBinding)` 隔离的局部 `credentials` 服务适配器（直接从 `NanoCredentialStore` 解析），替代向全局 `ctx.credentials.set('NANO_CRED_<hmac>', ...)` 双写，彻底消除 `.credentials.yaml` `refs:` 污染、重复落盘与清理面，并天然解决 `probeServer` 无落盘探活（结合 `R1-C4`）。
- **`R1-R2`（可选健壮性补强）**：在 `external_credential(action: "run_cli")` 中明确单次命令超时上限、内存缓冲截断上限及非文本输出处理；并在五端说明中注明 Windows 下 `0600` 临时文件使用用户私有目录 ACL（`%LOCALAPPDATA%` + 继承限制或 `dsh-sandbox` 私有 temp）而非仅依赖 POSIX mode bits。

### Author Resolutions (Round 1)

- **`R1-C1` — `accepted`**：已将 `DynamicMcpService` 挂载作用域改为 per-`agentId` `PresetScope`（`preset.ctx`，对齐 `WorkspaceExtensions`）彻底消除 `dsh-tools.restrict()` 抛错，新增 `nano_dynamic_mcp` storageDomain 持久化实现跨会话/重启静默复用，并在 `ToolSelection` 中显式向子 Agent/Worker 排除动态 `mcp__*`（不导出给外部 CLI Worker）。修订位置：`design.md` §现状分析、§架构总览、§关键决策-2、§接口与数据流-4/5、§Milestones；`specs/gateway/agent-capabilities.md`。
- **`R1-C2` — `accepted`**：已补齐：① `SingleThread` 凭据唤醒经合成 `RelayInput`（带 `metadata.runtime_input_id`，无 `relay_task_id`）走 `store.receive` + `session.submit` + `reconcile` 闭环；② `NanoApproval` 对活态核验通过的 `single_thread` 续办轮按 `interactive` 路由并保留原主人证据，同时将 `external_credential`/`dynamic_mcp` 排除出 `alwaysAllowTools` 并对外部事件/定时/心跳/无人值守实施独立 fail-closed（不受 `unattendedFallback: 'allow'` 影响）；③ 将 `external_credential` 与 `dynamic_mcp` 纳入 `global` 与 `single_thread` 根角色 `fixedTools` 及 `MAIN_AGENT_EXCLUSIVE_TOOLS`。修订位置：`design.md` §关键决策-1/4、§Milestones；`specs/gateway/{agent-capabilities,tool-approval}.md`。
- **`R1-C3` — `accepted`**：已细化四处协同脱敏点（`tools/post-execute` error 路径用 `block` 重建并截断 `result.error.message`、原生成功路径 `accept.content` + `tool-presentation.ts` 出口统一净化 `result.value`、PTC 路径 `accept.value` + `tools/ptc-dispatch-log`、`run_cli` 内存脱敏防 spill 落盘）；并在 `design.md` 与 `M1` 显式补充 `@deepseek-ai/dsh-sandbox: "0.2.2-rc.5"` 依赖声明及 `ctx.sandboxPolicy.resolve({ session })` 分流（兼容 `danger-full-access`）。修订位置：`design.md` §现状分析、§关键决策-5/6、§Milestones。
- **`R1-C4` — `accepted`**：已闭合全部四项：① 在 IM `credential_requests` 持久化不可变非密 `mount_spec_json` 并随 `node.credential.handoff` 下发校验，支持重启后探活与自动挂载；② 结合 `R1-R1`，为 `probeServer` 与 `McpClient` 构造按 `(agentId, targetBinding)` 隔离的局部内存 `credentials` 适配器（`expandTemplates: true`），探活失败零落盘且不写全局 `.credentials.yaml` `refs:`；③ 明确 `delivery_mode: 'cli'` 的 422 校验仅做声明式字段规则校验（不执行未审批探针命令），并增加 `cli.args_prefix` 绑定且禁止裸绑定通用解释器/Shell；④ 补全 PA 外部通道（飞书/微信）卡片落点（`binding.conversation_id`）、不携密 `conversation_url` 与续办回发原外部会话闭环。修订位置：`design.md` §关键决策-2/3/4/5、§接口与数据流-1/3/4；`specs/im/gateway-relay.md`、`specs/gateway/agent-capabilities.md`。
- **`R1-W1` — `accepted`**：① 明确普通 Agent 主人判定采用 `ownerAccount(db, agentProfile.owner_id)?.id` 并核验参与者恰为 `{ ownerUserId, agentUserId }`；② 保持线协议与 AAD 键 `consumer_id`、字段键 `fields[].key`（新增可选 `required`），100% 兼容既有跨语言测试向量 `src/IM/shared/credential-handoff-vectors.json`；③ 明确 `apps/im-server/src/agent-deletion.ts`（`purgeCenterExecution`）同步清理 4 张新表。修订位置：`design.md` §现状分析、§关键决策-3/4、§接口与数据流-1/3。
- **`R1-W2` — `accepted`**：已补全 `external_credential` / `dynamic_mcp` 模型可见入参/返回值与防索要明文引导、`source_message_id` 三类会话派生规则、经 `toolReferences` 投影的四态唤醒载荷（含 `revoked` 剥离原会话引用与 CLI 提示），以及明确更新 `nanoassistant-docs/references/skills-tools-memory.md` 第 36 行与第 68 行。修订位置：`design.md` §现状分析、§接口与数据流-5。
- **`R1-W3` — `accepted`**：新增 §接口与数据流-2「统一卡片信息层级与双端体验规范」，明确请求方+状态、`target_display` 窄屏防截断完整折行、`privacy_notice_kind` 三档平实中文文案与视觉区分以及 Web/iOS 共享语义。修订位置：`design.md` §接口与数据流-2、§五端对齐矩阵、§Milestones。
- **`R1-W4` — `accepted`**：新增 `specs/gateway/tool-approval.md`；在 `specs/gateway/agent-capabilities.md` 中通过 `MODIFIED` 衔接固定工具与工具白名单既有条款并补入 PA 外部通道契约；在 `specs/im/gateway-relay.md` 补全 PA 外部通道 Scenario；并从全部 delta-spec 中移除内部钩子名（`tools/post-execute`）与内部表名（`pa_source_events` / `agent_credential_wakeups`）。修订位置：`specs/gateway/{tool-approval,agent-capabilities}.md`、`specs/im/{gateway-relay,web-chat-ux,ios-client}.md`、`design.md` §契约层增量。
- **`R1-R1` — `accepted`**：已采纳按 `(agentId, targetBinding)` 隔离的局部 `credentials` 适配器替代全局 `.credentials.yaml` `refs:` 双写（见 `design.md` §关键决策-2）。
- **`R1-R2` — `accepted`**：已在 `run_cli` 中补充超时上限（默认 30s/最大 120s）、stdout/stderr 64 KiB 截断与非文本摘要，以及 Windows `%LOCALAPPDATA%` 私有目录 ACL 说明（见 `design.md` §关键决策-5、§五端对齐矩阵）。


---

## Round 2

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, Antigravity subagent `2d932360-3ed3-491d-8d12-dfcb7fc027d3`, same reviewer as Round 1)
- **target**: `docs/changes/feat-892-agent-credential-handoff-and-dynamic-mcp/` @ frozen commit `d2f2f2508` (delta from `ca1ff1bc0`)
- **review_mode**: `delta`
- **mode_reason**: 本轮修订针对 Round 1 全部 4 CRITICAL / 4 WARNING / 2 Recommendations 做了实质设计变更（`PresetScope` 挂载作用域、共享接口 `mount_spec_json` / `consumer_id` AAD / `fixedTools` 扩展、四处脱敏协同、`SingleThread` 续办、`NanoApproval` 路由、新增 `specs/gateway/tool-approval.md` 与 `specs/gateway/agent-capabilities.md` `MODIFIED` 块）；采用 `delta` 模式核实全部 Round 1 问题闭环并复审所有改动面与波及范围，未变底层事实引用 Round 1 证据。
- **started_at**: `2026-12-08T14:26:21+09:00`
- **completed_at**: `2026-12-08T14:27:34+09:00`
- **duration**: `1m 13s`

### Verdict

**Issues Found** — `0 CRITICAL`, `2 WARNING`, `1 Recommendation`

Round 1 全部 **4 项 CRITICAL**（`R1-C1`–`R1-C4`）、**3 项 WARNING**（`R1-W1`–`R1-W3`）及 **2 项 Recommendations**（`R1-R1`–`R1-R2`）均已实质性关闭；但本轮新增修订引入/残留 **2 项有界 WARNING**（`R2-W1`：`specs/gateway/agent-capabilities.md` 的两个 `MODIFIED Requirements` 未保留 canonical 中仍适用的 7 条既有 Scenario；`R2-W2`：`design.md` L118 剔除子 Agent 动态 MCP 写为 `isOrdinaryChild(agent) || isWorkWorker`，漏覆盖 `globalWorkRole` 中的 `worker-fork` 与嵌套 `subagent`）。两处均为小范围精确修订，补齐后即可放行。

### Coverage & Evidence

- **Retained from Round 1**（`retained_from: Round 1`）：
  - `spec.md` 12 条需求场景、`dsh-base@0.2.2-rc.5` 预装插件组合（`credentials-local`/`subprocess-local`/`sandbox-local`/`sandbox-policy`/`spill-policy`）、Desktop 经 loopback/同源加载共享 Web 包（`apps/desktop/src/{lib.rs,host_server.rs}`）、`feat-873` `src/IM/shared/credential-handoff-vectors.json` 加密向量格式及“无需一次性部署迁移”结论——本轮均未发生变化，沿用 Round 1 实证。
- **Delta Verification（`ca1ff1bc0..d2f2f2508`）**：
  - 核对修订后的 `design.md`（L1-336）、全部 5 份 delta-spec（含新增 `specs/gateway/tool-approval.md`）与 `python3 scripts/docs_check.py`（通过：`259 maintained Markdown sources, 75 required routes`）。
  - 核对 `docs/specs/gateway/agent-capabilities.md:450-476, 845-895` 与 `specs/gateway/agent-capabilities.md:5-26` 的 `MODIFIED Requirements` 对应关系（发现 `R2-W1`）。
  - 核对 `packages/dsh-integration/src/capabilities.ts:146-162` 与 `packages/dsh-integration/src/agent-config.ts:237-238` 中 `isWorkWorker` vs `globalWorkRole(agent, state.config)` 的判定范围（发现 `R2-W2`）。
  - 核对 `packages/product-contracts/tests/capabilities.test.ts:76-83`（确认 `fixedTools('single_thread', 'root', false)` 现有断言为 `[]`，与本次修改 `MODIFIED` 既有 `显式空名单拒绝业务工具但保留上下文内部操作` 的同步预期一致）。

### Historical Issue Closure

| 原 Issue ID | Author Resolution | 本轮核查证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md` L23, L35, L113-120, L245 已改为 per-`agentId` `PresetScope`（`preset.ctx`）挂载、`nano_dynamic_mcp` storageDomain 持久化及子 Agent 排除；核心 `tools.restrict()` 崩溃与重启复用问题已关闭（局部谓词精度 `isWorkWorker` → `globalWorkRole` 单列为 `R2-W2`） | **closed** |
| `R1-C2` | `accepted` | `design.md` L18, L108-111, L140-148 及 `specs/gateway/tool-approval.md` 已完整收口 `SingleThread` 合成 `RelayInput` 经 `store.receive` + `reconcile` 交付、`NanoApproval` 活态续办 `interactive` 路由、`alwaysAllowTools` 排除、外部事件/无人值守独立 fail-closed 及全模式根 `fixedTools` | **closed** |
| `R1-C3` | `accepted` | `design.md` L21, L36-39, L158-160, L162-170 已补齐 `@deepseek-ai/dsh-sandbox: "0.2.2-rc.5"` 显式声明、`ctx.sandboxPolicy.resolve` 分流及四处协同脱敏（`block` 重建 `error.message`、`accept.content` 保留 spill、`tool-presentation.ts` 脱敏 `result.value`、PTC `accept.value` + `ptc-dispatch-log`） | **closed** |
| `R1-C4` | `accepted` | `design.md` L15, L119, L127-132, L138, L154, L182-184, L205, L230-241 已闭环 `mount_spec_json` 持久化、局部内存 `credentials` 适配器无落盘 `probeServer`、CLI 422 声明式校验 + `args_prefix`/禁裸解释器绑定，以及 PA 飞书/微信外部通道卡片落点与 `conversation_url` 回发链路 | **closed** |
| `R1-W1` | `accepted` | `design.md` L14-15, L42, L47, L126, L139, L149, L186-188 已修正 `ownerAccount(db, agentProfile.owner_id)?.id` 主人核验、保留 AAD `consumer_id` 与 `fields[].key` 兼容既有跨语言向量、明确 `purgeCenterExecution` 清理 4 张新表 | **closed** |
| `R1-W2` | `accepted` | `design.md` L19, L256-277 已补齐 `external_credential` / `dynamic_mcp` 模型可见入参与防索要明文返回引导、`source_message_id` 派生规则、四态 `toolReferences` 唤醒载荷（含 `revoked` 剥离与 CLI 用法）及同步修订 `skills-tools-memory.md:36,68` | **closed** |
| `R1-W3` | `accepted` | `design.md` L190-200 及 `specs/im/{web-chat-ux,ios-client}.md` 已收口统一卡片阅读顺序、请求方+状态、`target_display` 窄屏（`<= 375pt`）完整折行不截断主机/脚本名与三档平实隐私文案及视觉分层 | **closed** |
| `R1-W4` | `accepted` | 新增 `specs/gateway/tool-approval.md`、补齐 PA 外部通道 Scenario、清除了全部 delta-spec 中的内部钩子/表名；但 `specs/gateway/agent-capabilities.md` 新增的两个 `MODIFIED` 块遗漏了 canonical 中 7 条仍适用的既有 Scenario，需转入 `R2-W1` 补全 | **still-open**（收敛为 `R2-W1`） |
| `R1-R1` | `accepted` | 已采纳按 `(agentId, targetBinding)` 隔离的局部 `credentials` 适配器替代全局 `.credentials.yaml` `refs:` 双写（`design.md` L119） | **closed** |
| `R1-R2` | `accepted` | 已补充 `run_cli` 30s/120s 超时、64 KiB 截断、非文本摘要及 Windows `%LOCALAPPDATA%` 私有目录 ACL（`design.md` L159-160, L287） | **closed** |

### Issues

#### `R2-W1`（WARNING）：`specs/gateway/agent-capabilities.md` 中两个 `MODIFIED Requirements` 遗漏了 canonical 契约中仍适用的既有 Scenario 与规范正文

- **位置**：`specs/gateway/agent-capabilities.md`（L5-26）
- **证据**：
  - 按 `change-design-reviewer` 规范，delta-spec 中的 `MODIFIED Requirements` 归并时覆盖原 Requirement 块，必须**完整保留仍适用的既有 Scenario**：
    1. `### Requirement: 全局主 Agent 保留默认工具并具备固定基础能力`（canonical 见 `docs/specs/gateway/agent-capabilities.md:451-463`）原有 2 条 Scenario，delta-spec（L7-15）漏掉了仍适用的 `#### Scenario: 新建全局 Agent 时保留正常执行能力`，并将隐藏 `subagent`/`list_agents`/`interrupt_agent` 的具体条款简写为“与隐藏规则保持不变”。
    2. `### Requirement: Agent 工具集 SHALL 按工具选择兑现，Feature 保证完整依赖`（canonical 见 `docs/specs/gateway/agent-capabilities.md:848-888`）原有 3 段规范正文与 **6 条仍适用的 Scenario**（`用户禁用某默认工具后该工具不再提供`、`显式空名单拒绝业务工具但保留上下文内部操作`、`显式工具白名单不被默认集合自动扩宽`、`启用 Cron 能力提供允许的原生调度工具`、`Gateway 上报能力时标记 skill 默认开启`、`Auto 关闭不阻断会话内部上下文管理`），而 delta-spec（L17-25）删光了上述全部正文与 6 条 Scenario，仅保留了新增的 1 条动态 MCP Scenario。
    3. 此外，canonical L861-865 的 `显式空名单拒绝业务工具但保留上下文内部操作` 在本次将 `external_credential`/`dynamic_mcp` 纳入 `single_thread` 根 `fixedTools` 后，需在保留的同时明确更新为“显式空名单拒绝可选业务工具，但保留已启用的上下文四工具与根基础设施工具 `external_credential` / `dynamic_mcp`”（并同步更新 `packages/product-contracts/tests/capabilities.test.ts:81`）。
- **未修后果**：PR 归档合并 delta-spec 时会误删 canonical `docs/specs/gateway/agent-capabilities.md` 中 7 条核心工具白名单/Feature/Cron/Auto 回归契约，且 `single_thread` 空 `tool_allowlist` 行为与旧 Scenario 口径冲突。
- **修订要求**：在 `specs/gateway/agent-capabilities.md` 的两个 `MODIFIED Requirements` 中完整保留 canonical 的规范正文与全部仍适用 Scenario（并按新规则微调 `显式空名单拒绝业务工具但保留上下文内部操作` 与 `显式工具白名单不被默认集合自动扩宽` 的措辞），再叠加本次新增的动态 MCP Scenario。

#### `R2-W2`（WARNING）：`design.md` L118 动态 MCP 子 Agent 剔除谓词写为 `isWorkWorker`，窄于实际源码的 `globalWorkRole(agent, state.config)`

- **位置**：`design.md` §关键决策-2（L118）
- **证据**：
  - 实核 `packages/dsh-integration/src/capabilities.ts:146,155-156,160`：`ToolSelection.refresh()` 用 `const workRole = globalWorkRole(agent, state.config)` 统一判定 Global/PA 下所有子执行者（含 `'worker'`、`'worker-fork'`、`'subagent'`），并以 `if (isOrdinaryChild(agent) || workRole)` 禁用主 Agent 专属工具；而 `state.isWorkWorker` 仅为工作模式 Worker 的子集（`capabilities.ts:149`），不覆盖 `worker-fork` 与嵌套 `subagent`。
  - `design.md` L118 写的是“并对 `isOrdinaryChild(agent) || isWorkWorker` 显式剔除”，与同文档 L110/L258“所有子 Agent 与 Worker 均不可见”及 `capabilities.ts:156` 实际判定不一致。
- **未修后果**：若实施者按 L118 字面实现，Global/PA 的 `worker-fork` 或嵌套 DSH `subagent` 会绕过剔除并继承挂载在 `preset.ctx` 上的动态 `mcp__*` 工具。
- **修订要求**：将 `design.md` L118 修正为 `isOrdinaryChild(agent) || Boolean(globalWorkRole(agent, state.config))`（与 `capabilities.ts:156,160` 保持完全一致）。

### Recommendations

- **`R2-R1`（可选上下文纯净度优化）**：`@deepseek-ai/dsh-mcp-client@0.2.2-rc.5/lib/index.js:1165-1172` 在挂载时会向 `preset.ctx.systemPrompt` 注册 `name: "mcp:<server>"` 的 MCP Server 指令段。建议在 `packages/dsh-integration/src/agent-config.ts:207-222` 的 `system-prompt/assemble` 中，对 `isOrdinaryChild(agent) || Boolean(globalWorkRole(agent, selected))` 一并过滤 `section.name.startsWith('mcp:')`，避免没有动态 MCP 工具权限的子 Agent 在系统提示词中看到无关 MCP Server 说明。

### Author Resolutions (Round 2)

- **`R2-W1` — `accepted`**：已在 `specs/gateway/agent-capabilities.md` 的两条 `MODIFIED Requirements`（`全局主 Agent 保留默认工具并具备固定基础能力` 与 `Agent 工具集 SHALL 按工具选择兑现，Feature 保证完整依赖`）中完整保留 canonical L451–463 与 L848–888 的全部适用规范段落及 7 条既有 Scenario，并显式更新 `显式空名单拒绝业务工具但保留上下文内部操作与根基础设施工具` 与 `显式工具白名单不被默认集合自动扩宽` 以衔接全模式根固定项 `external_credential`/`dynamic_mcp` 与动态 MCP 准入。
- **`R2-W2` — `accepted`**：已将 `design.md` §关键决策-2 中的动态 MCP 子 Agent 排除条件由 `isOrdinaryChild(agent) || isWorkWorker` 修正为 `isOrdinaryChild(agent) || Boolean(globalWorkRole(agent, state.config))`，完整覆盖普通 subagent、DSH Worker、`worker-fork` 与嵌套子 Agent。
- **`R2-R1` — `accepted`**：已在 `design.md` §关键决策-2 补充在 `agent-config.ts` `system-prompt/assemble` 中对 `isOrdinaryChild(agent) || Boolean(globalWorkRole(agent, selected))` 过滤 `section.name.startsWith('mcp:')`，防止 `dsh-mcp-client` server instructions 泄露至无 MCP 工具的子 Agent 提示词。


---

## Round 3

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, Antigravity subagent `2d932360-3ed3-491d-8d12-dfcb7fc027d3`, same reviewer as Rounds 1–2)
- **target**: `docs/changes/feat-892-agent-credential-handoff-and-dynamic-mcp/` @ frozen commit `b3e284320` (closure diff from `d2f2f2508`)
- **review_mode**: `closure`
- **mode_reason**: 本轮仅针对 Round 2 遗留的 2 项有界 WARNING（`R2-W1`、`R2-W2`）及 1 项 Recommendation（`R2-R1`）做了精确修订，未改变需求、核心架构边界、共享接口或 milestone；采用 `closure` 模式核实全部历史问题闭环并确认无新引入缺陷。
- **started_at**: `2026-12-08T14:30:02+09:00`
- **completed_at**: `2026-12-08T14:30:18+09:00`
- **duration**: `16s`

### Verdict

**Approved** — `0 CRITICAL`, `0 WARNING`, `0 Recommendations`

全部历史问题（Round 1 的 4 CRITICAL / 4 WARNING / 2 Recommendations 与 Round 2 的 2 WARNING / 1 Recommendation）均已获实质闭环，无未决阻塞项，设计文档与 5 份 delta-spec 一致且通过 `scripts/docs_check.py`，可进入 Gate 2 之后的实施阶段。

### Coverage & Evidence

- **Retained from Rounds 1 & 2**（`retained_from: Round 1, Round 2`）：除 `design.md` §关键决策-2（L118）与 `specs/gateway/agent-capabilities.md`（L5-66）外，其余章节、其余 4 份 delta-spec、DSH `0.2.2-rc.5` 契约核对与代码库装配证据均无变更（`git diff --stat d2f2f2508..b3e284320 -- docs/changes/feat-892-agent-credential-handoff-and-dynamic-mcp/` 确认仅 3 个文件变动）。
- **Closure Verification（`d2f2f2508..b3e284320`）**：
  - 逐行对照 `docs/specs/gateway/agent-capabilities.md:451-463, 848-888` 与修订后 `specs/gateway/agent-capabilities.md:5-66`，确认两条 `MODIFIED Requirements` 已完整保留全部 3 段规范正文及全部 7 条既有 Scenario，并准确衔接 `external_credential`/`dynamic_mcp` 根固定项与动态 MCP 准入及子 Agent 服务端指令隔离。
  - 核对 `git diff d2f2f2508..b3e284320 -- docs/changes/feat-892-agent-credential-handoff-and-dynamic-mcp/design.md`，确认 L118 已精确对齐 `capabilities.ts:146,156,160`（`isOrdinaryChild(agent) || Boolean(globalWorkRole(agent, state.config))`）并采纳 `system-prompt/assemble` 过滤 `section.name.startsWith('mcp:')`。
  - 运行 `python3 scripts/docs_check.py` 通过（`259 maintained Markdown sources, 75 required routes`）。

### Historical Issue Closure

| 原 Issue ID | Author Resolution | 本轮核查证据 | 状态 |
|---|---|---|---|
| `R2-W1` | `accepted` | `specs/gateway/agent-capabilities.md:5-66` 已完整保留 canonical L451–463 与 L848–888 的 3 段规范正文与全部 7 条既有 Scenario（并更新白名单条款衔接全模式根固定项与动态 MCP），新增动态 MCP Scenario 语义闭合且 `docs_check.py` 通过 | **closed** |
| `R2-W2` | `accepted` | `design.md` L118 已修正为 `isOrdinaryChild(agent) || Boolean(globalWorkRole(agent, state.config))`，完整覆盖普通 subagent、DSH Worker、`worker-fork` 与嵌套子 Agent | **closed** |
| `R2-R1` | `accepted` | `design.md` L118 已补充在 `agent-config.ts` `system-prompt/assemble` 中对 `isOrdinaryChild(agent) || Boolean(globalWorkRole(agent, selected))` 过滤 `section.name.startsWith('mcp:')`，`specs/gateway/agent-capabilities.md:65` 同步覆盖 | **closed** |

### Issues

None.

### Recommendations

None.
