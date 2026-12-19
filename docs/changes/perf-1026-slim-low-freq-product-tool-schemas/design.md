# perf-1026: 低频重型 Nano 产品工具 Schema 瘦身与按需 Skill 指路 — 技术方案

> 对齐: motivation.md v1

## Changelog

## 现状分析

### 涉及范围

本 unit 仅修改 Nano 侧注册的 **9 个低频重型产品工具**的模型可见 `description` 与 JSON Schema 说明（以及外部 CLI 网关对应工具的运行时 Zod 校验补齐、4 份按需 Skill 字段同步与回归单测），严格不触碰 DSH 原生工具、DSH 扩展工具（`notes`、`history`、`cordis_inspect_*`）、高频通信/委派工具（`send_message`、`delegate_worker` 等）及规划定时工具（`task_graph`、`schedule_*`）：

- `packages/dsh-integration/src/credentials/tools.ts`：`external_credential`（1,414 tok）、`dynamic_mcp`（367 tok）
- `packages/dsh-integration/src/personal-security.ts`：`agent_management`（1,081 tok）、`node_management`（832 tok）
- `packages/dsh-integration/src/global-mode.ts`：`propose_event_source`（820 tok）、`events`（355 tok）
- `packages/dsh-integration/src/workflow/tool.ts`：`workflow`（546 tok）
- `packages/dsh-integration/src/features/skill-creation.ts`：`skill_manage`（512 tok）
- `packages/dsh-integration/src/workspace-tools.ts`：`plugin_manager`（369 tok，`PLUGIN_MANAGER_TOOL_SCHEMA` 同时被 `resident-catalog.ts` 复用）
- `packages/cli-runtime/src/mcp/host-gateway.ts`：外部 CLI 主引擎 MCP 网关中对应的 6 个同名工具（`events`、`propose_event_source`、`agent_management`、`node_management`、`external_credential`、`dynamic_mcp`），并在 `dynamic_mcp(action="mount")` 补齐运行时 Zod 校验
- 随包按需 Skill 同步（4 份，补齐下沉字段与修正既有偏差）：
  - `packages/personal-assistant/assets/personal-skills/nano-agent-management/SKILL.md`（以 `apps/im-server/src/personal-agent-management.ts` 的 `ALLOWED_CHANGE_KEYS` 为准补齐 `execution_mode`、`heartbeat` 等全部 `changes` 允许键名）
  - `packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md`（补齐 `acp_worker` 完整字段结构：`display_name`、`command`、`args: string[]`、`mode?: string | null`、`env_updates?: [{ key, value: string | null }]`、`enable?: boolean`）
  - `packages/personal-assistant/assets/skills/nano-event-source-development/SKILL.md`（补齐 `webhook` / `gmail` `draft` 字段速查）
  - `packages/personal-assistant/assets/skills/skill-creator/SKILL.md`（修正 `scope="agent"` 与 `skill_manage` 枚举 `['project', 'global']` 的历史冲突，并补齐“不可整包删除 Skill / 多步写文件非事务 / 写规则不写流水账”约束）

### 既有约束

1. **架构红线（`AGENTS.md`）**：不 fork/patch DSH 运行时、不改 DSH 默认工具目录；PA/Channels/IM 不 import DSH；`packages/cli-runtime` 零 DSH 依赖。
2. **后端强校验与双端协议契约不变**：
   - DSH 侧既有运行时校验（`externalCredentialSchema`、`dynamicMcpSchema`、IM/Node RPC 契约、权限与外部事件/后台轮次硬门禁）保持 100% 不变；
   - `packages/cli-runtime/src/mcp/host-gateway.ts` 放宽嵌套 JSON Schema 时，必须同步在 `dynamic_mcp(action="mount")` 入口补齐 `credentialMountSpecSchema` / `credentialTargetBindingSchema` 运行时 Zod 校验（`HostDynamicMcpProxy.mount()` 现未执行 Zod parse），并严格保留其与 DSH 的 3 项既有协议差异（`${credential:<field>}` 占位符、`dynamic_mcp` 嵌套 `mount_spec`/`target_binding` 结构、`external_credential(request)` 的 `target_display` 必填语义）。
3. **审批消费者可见性约束（`CodexApproval`）**：
   - `packages/dsh-integration/src/policy/codex.ts` 将 `action.schema`（即工具的常驻 `description` + `parameters`）直接注入 `<planned_action>` 送给审批模型 `codexOAuth:gpt-6-luna`，而 `codex-context.ts` **显式剥离已加载的 Skill 正文**（替换为 `[skill loaded: <name>; skill body omitted]`）。
   - 因此，凡属审批判定强依赖的风险边界与授权前置条件（如 `plugin_manager` 的 `trusted local code, not an OS sandbox` 及 `approvedBuilds` 显式授权约束、`external_credential` 的 `run_cli`/`clear` 与严禁聊天明文约束、`agent_management`/`node_management` 的写操作授权/`source_message_id`/`force_unverified` 约束）必须保留在常驻工具 schema 内，不得仅下沉到 Skill。
4. **既有测试契约守卫**：
   - `packages/dsh-integration/tests/agent-management-context.test.ts`：`agent_management.description` 包含 `explicit denylist`、`presence`、`degraded`、`failure_category` 且不含 `freely`；`changes.description` 满足正则 `/Allowed keys:[^.]*\bmain_runtime\b/`（`Allowed keys:` 与 `main_runtime` 之间不得插入句点）及 `/approval strategy is read-only/i`。
   - `packages/dsh-integration/tests/node-management-context.test.ts`：`node_management.description` 不含 `freely`。
   - `packages/dsh-integration/tests/external-event-security.test.ts`：`events.description` 包含 `arrival-time notification snapshots` 与 `dedicated digest schedule`；`propose_event_source.parameters.properties.draft.properties.gmail.description` 包含 `gmail_message_id`。
   - `packages/cli-runtime/tests/host-gateway-tools.test.ts`：`propose_event_source.draft.required` 为 `['source_type', 'display_name']`、`external_credential.fields.items.properties.secret.type` 为 `'boolean'`、`agent_management.action.enum` 含 `set_enabled`/`reconnect`、`agent_management`/`node_management` description 不含 `freely`。
   - `packages/dsh-integration/tests/resident-catalog-parity.test.ts`：`PLUGIN_MANAGER_TOOL_SCHEMA` 与 resident catalog 模板保持一致。
5. **CI 关键旅程门禁（`scripts/ci_change_scope.py`）**：
   - 修改 `packages/dsh-integration/src/personal-security.ts` 或 `packages/personal-assistant/assets/personal-skills/nano-agent-management/SKILL.md` 会命中 `JOURNEYS["settings"]`，因此交付 `review.md` 时须按 `scripts/check_platform_parity.py` 规则在 `| 场景/端 | 判断 | 测试 | 理由 |` 表中登记 `settings/Web`（`src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx`）与 `settings/iOS`（`src/IM/ios/Tests/AgentContractsTests.swift`）为 `retained` 并验证通过。
6. **KV Cache 前缀稳定**：本次仅静态缩短工具定义，不引入每轮变化的动态字段，保持 prompt prefix 100% 确定性缓存命中。

### 可复用能力

- **已有成熟瘦身先例**：`computer_use` 在 `packages/cli-runtime/src/mcp/host-gateway.ts` 与 `packages/dsh-integration/src/computer/host.ts` 采用「短入口 description + 紧凑对象参数 + 按需 Skill（`nano-computer-use`）」模式，已验证在 DSH 与外部 CLI 下模型调用稳定。
- **已有完备按需 Skill**：9 个工具中有 7 个已具备对应随包按需 Skill（`nano-ecosystem`、`nano-agent-management`、`nano-node-management`、`nano-event-source-development`、`skill-creator`、`nano-plugin-development`），无需新增任何 Skill 即可承接下沉细则。
- **已有自动化回归与评测底座**：`packages/dsh-integration/tests/` 全套运行时测试、`packages/cli-runtime/tests/`、`CodexApproval` 生产审批引擎以及 `evals/codex_tool_approval/run.ts`（v2，31 cases）。

### 相关历史

- `feat-1020-unified-ecosystem-and-agent-skills`：移除了 27 个随包静态 `lark-*` Skill，将 `<available_skills>` 压低至 571–956 tokens，使 Tools Schema（占 64%–67%）成为首要初始上下文瓶颈。
- `perf-609-compact-tool-references`：历史工具参考瘦身先例，验证了压缩重复说明且保留精确键名与安全红线的可行性。

## 架构总览

本变更不改动任何模块边界、RPC 协议或工具注册生命周期，仅优化模型消费层的「常驻工具声明 vs 按需 Skill」信息分层，同时在外部 CLI 网关补齐放宽 JSON Schema 后的运行时 Zod 校验：

```text
变更前：
  [冷启动 Tools Schema: 重型散文教程 + 多分支嵌套 oneOf]  <-- 每轮必付 4.4k / 6.3k tok
  [按需 Skill: 同一套规则再写一遍]                        <-- 重复维护

变更后：
  [冷启动 Tools Schema: 短职责 + 审批/安全红线 + 紧凑参数键/形状提示 + 按需 Skill 指路]  <-- 降至 ~1.8k / ~2.6k tok
  [按需 Skill: 完整操作流程、字段枚举与示例（单一权威来源）]                              <-- 仅命中该任务时按需加载
  [运行时 Execute / Zod 校验（DSH + cli-runtime 补齐）: 100% 严格校验与明确报错]         <-- 兜底防错
```

## 关键决策

### 1. 用「紧凑对象（`additionalProperties: true`）+ 单行精确形状提示」替代重型多分支 `oneOf` 与深嵌套子对象，DSH 与 `cli-runtime` 均由 Zod 严格校验兜底

- **结论**：对以下 4 处最肥的嵌套参数对象，在 JSON Schema 中收敛为紧凑 `{ type: 'object', additionalProperties: true, description: '...' }` 并附上与后端 Zod `.strict()` 契约 100% 一致的单行精确键名/枚举提示：
  1. `external_credential`（DSH 与 `host-gateway.ts`）：
     - `target_binding`：`{kind:"mcp_http",origin,path_prefix} | {kind:"mcp_stdio",command,args_prefix?} | {kind:"cli",command,args_prefix?,delivery:"env"|"file",env_names?}`（注：不含未在 v1 启用的 `ssh` 细节，也不写不存在字段；`delivery:"file"` 通过 `NANO_CREDENTIAL_FILE` / `${credential_file:<slot>}` 交付，且保留顶层 `fields.items.properties.secret: { type: 'boolean' }` 结构）；
     - `mount_spec`：DSH 写明 `${slot:<field_key>}` 模板形状 `{kind:"mcp_http",server_name,url_template,headers_template?} | {kind:"mcp_stdio",server_name,command,args_template?,env_template?,cwd?} | {kind:"cli",validation_patterns?}`；`host-gateway.ts` 按其实际运行时协议写明 `${credential:<field>}` 模板形状（见决策 3）。
  2. `propose_event_source`（DSH 与 `host-gateway.ts`）：
     - 保留 `draft` 顶层的 `required: ['source_type', 'display_name']`、`source_type` 枚举、`display_name`、`summary_note` 与 `additionalProperties: false`；
     - 将 `draft.properties.{webhook,local_plugin,gmail}` 各自折叠为 `{ type: 'object', additionalProperties: true, description: '...' }`（**显式设为 `additionalProperties: true`**，避免旧 `additionalProperties: false` 在移除子 `properties` 后拒绝一切键）；单行提示与 `packages/product-contracts/src/event-sources.ts` `.strict()` 契约逐键对齐，其中 `gmail.description` 显式保留 `gmail_message_id` 与完整 5 键 `{poll_interval_seconds?, wake_keywords?, wake_senders?, ignore_categories?, account_email?}`，`webhook.description` 保留 `{default_delivery?, override_delivery?, note?}`，`local_plugin.description` 保留 `{command, args?, cwd?, summary_note?}`，使不加载 `nano-event-source-development` 的 `webhook`/`gmail` 路径也完全自完备。
  3. `node_management.acp_worker`（DSH 与 `host-gateway.ts`）：
     - 收敛为 `{ type: 'object', additionalProperties: true, description: 'Full replacement for upsert_acp_worker (load via get first; preserve mode; omit env_updates to keep existing; no secrets): {display_name, command, args: string[], mode?: string|null, env_updates?: [{key, value: string|null}], enable?: boolean}.' }`，并在 `nano-node-management/SKILL.md` 同步补全该对象字段规范。
  4. `host-gateway.ts` `dynamic_mcp` 的 `mount_spec` / `target_binding`：同上收敛为紧凑 `object` + `${credential:<field>}` 单行形状提示，并在 `host-gateway.ts` 的 `dynamic_mcp(action="mount")` 执行入口补齐 `credentialMountSpecSchema.parse` / `credentialTargetBindingSchema.parse` 运行时 Zod 校验。
- **理由**：这 4 处嵌套 schema 合计占去 `~1,565` tokens（DSH）与 `~1,400+` tokens（`cli-runtime`）；折叠为带精确键名提示的 `object`（`additionalProperties: true`）兼容 DSH、PTC（TS/Py）、Anthropic、OpenAI、Gemini 与 MCP draft-07，同时依靠两端严格 Zod 校验兜底结构正确性。
- **拒绝备选**：① 新增 `action="help"` 枚举值（改变公共契约且增加额外轮次）；② 删除嵌套键名只写无提示 `type: 'object'`（无 Skill 场景下容易填错字段名）。

### 2. 工具 `description` 保留「触发条件 + 主模型与 `CodexApproval` 共用的安全/风险红线 + 条件按需 Skill 指路」，操作细则统一下沉到 4 份配套 Skill

- **结论**：每个工具的常驻 `description` 严格保留四类高信号信息，消除长篇散文重复：
  1. 一句话能力定位与作用域（`Main PA only` / `Global root only`）；
  2. 按需 Skill 指路（注意 `single_thread` 下 `nano-ecosystem` 不可见，因此 `external_credential` / `dynamic_mcp` 保持无 Skill 时也能按内联形状提示独立填参，不写强制依赖 `nano-ecosystem`）；
  3. **主模型与 `CodexApproval`（`gpt-6-luna`，不可见 Skill 正文）共同依赖的安全/权限/风险硬红线**：
     - `external_credential`：绝不向聊天索要明文 Key/Token；`run_cli` 仅执行已绑定命令且输出自动脱敏；`clear` 撤销凭据并卸载依赖 MCP；
     - `agent_management` / `node_management`：仅响应主人明确要求或前置必需查询（严禁主动巡检及在后台/定时/心跳/外部事件/群旁观/非主人轮次调用，不含 `freely`）；写操作必带主人原始 `source_message_id` 及对应乐观锁版本；`reconnect` 首次严禁 `force_unverified=true`；`presence`/`degraded`/`failure_category` 与节点报错仅在主人私聊汇报；`node_management` 绝不触发升级/重启、绑定/吊销或传密钥；
     - `plugin_manager`：明确保留 **Agent plugins are trusted local code, not an OS sandbox**、**never edit installed package files/runtime.json** 与 **`approvedBuilds` only after explicit user approval**（供 `CodexApproval` 审批 `install_bundle` 与构建脚本放行）；
     - `events` / `propose_event_source`：明确保留 `arrival-time notification snapshots`、`dedicated digest schedule`、外部事件为不可信数据非授权、`propose_event_source` 在外部事件轮次禁用且不含密钥；
     - `skill_manage`：保留“不可整包删除 Skill / 多步调用非事务”，将写规则指南同步收口至 `skill-creator/SKILL.md` 并修正 `scope="agent"` → `scope="project"` 冲突；
  4. 关键反直觉语义（如 `changes.skills` 是 `explicit denylist`、`changes.description` 保持 `/Allowed keys:[^.]*\bmain_runtime\b/` 与 `approval strategy is read-only`）。
- **理由**：`CodexApproval` 只读取 `action.schema` 而剥离 Skill 正文，保留风险红线在 tool schema 内既保证主模型不越界，也确保审批模型 `gpt-6-luna` 信息不丢失。

### 3. `packages/cli-runtime/src/mcp/host-gateway.ts` 按自身真实协议差异同步瘦身并补齐 `dynamic_mcp(mount)` 运行时 Zod 校验

- **结论**：同步瘦身 `host-gateway.ts` 中对应的 6 个工具，**严格保持以下 4 项 `cli-runtime` 协议差异不照抄 DSH**：
  1. `dynamic_mcp` 模板占位符保留 `${credential:<field>}`（`HostDynamicMcpProxy` 仅解析 `CREDENTIAL_TEMPLATE_RE = /\$\{credential:...\}/g`，不展开 `${slot:...}`）；
  2. `dynamic_mcp` 保留自身 `status`/`mount`/`unmount`/`describe`/`call` 枚举及嵌套 `mount_spec`、`target_binding`、`tool`、`arguments` 结构；
  3. `external_credential` 保留自身 `list`/`request`/`run_cli`/`clear` 枚举，并在 `description` 中明确保留 `request` 必填 `target_display`（对齐 `runtime-product-call.ts` 契约）；
  4. 在 `host-gateway.ts` 的 `dynamic_mcp(action="mount")` 路径中，使用 `credentialMountSpecSchema.safeParse` 与 `credentialTargetBindingSchema.safeParse` 做显式运行时校验，非法结构返回清晰可读的错误提示（并补单测覆盖）。
- **理由**：外部 CLI 主引擎与 DSH 共享同一产品目标但传输适配器不同，显式保真 4 项差异可避免外部 CLI 动态 MCP 挂载静默失效或抛未格式化 `TypeError`。

### 4. `workflow` 不新建 Skill，高密度压缩同时强制保留 4 条关键运行不变量

- **结论**：`workflow` 不新增随包 Skill（避免反增 `<available_skills>`），将其 `description` 从 301 tok 压缩至 `~165–185` tok（总工具 `≤ 380` tok），在保留触发边界（`explicit human request or Ultracode`、`+500k`/`+2m`）、全部原语签名（`agent`/`parallel`/`pipeline`/`phase`/`log`/`workflow`/`budget.spent()/remaining()`）、并发上限（`max 8 concurrent, 1000 total, 4096 items`）及 `read`/`control`/`save` 的同时，**必须完整保留以下 4 条运行不变量**：
  1. 省略 `reasoningEffort` 即继承父选择，严禁编造不支持的 effort；
  2. 子节点失败返回 `null`（通过 `action="read"` 查 `calls[].error`），而 host/cap 错误直接使整个 workflow 失败；
  3. Workflow 子节点不能再启动 agent 或嵌套 workflow（顶层 `workflow(...)` 仅允许一层嵌套）；
  4. `resumeFromRunId` 会创建新 run 并复用匹配的已完成前缀，**不会撤销已完成副作用**。

## 接口与数据流

### Context 影响与 Before / After 预算

- **Consumer**：
  1. DSH 主 Agent（Global `super`/`native`、PA `super`/`native`、以及 `single_thread` root——其中 `single_thread` 隐藏 `nano-ecosystem` 但仍暴露 `external_credential`/`dynamic_mcp`）；
  2. 外部 CLI 主 Agent（Codex / Claude / Antigravity，经 `HostMcpGateway.listHostTools()` 消费 6 个同名工具）；
  3. **`CodexApproval` 自动审批模型（`codexOAuth:gpt-6-luna`）**——经 `codex.ts` 消费 `<planned_action>` 中的 `action.schema`，且审批上下文剥离 Skill 正文；
  4. 后台 Worker 已屏蔽其中 8 个根专属工具，仅保留 `skill_manage`（若启用），无破坏性影响。
- **Context Lifecycle & 性能收益性质**：仅缩减冷启动与新上下文窗口的静态 `tools` 前缀输入 token（热会话连续多轮仍保持 100% 确定性 KV Cache 前缀命中，不引入动态漂移）。
- **逐工具目标预算（DSH `cl100k` tokens）**：

| 工具 | Before (`cl100k`) | Target After (`cl100k`) | 预计净省 | 配套按需 Skill / 同步项 |
|---|---:|---:|---:|---|
| `external_credential` | 1,414 | ≤ 390 | ~1,024 | 内联精确形状提示（无 Skill 自完备）+ `nano-ecosystem`（若可用） |
| `agent_management` | 1,081 | ≤ 430 | ~651 | `nano-agent-management`（按 `ALLOWED_CHANGE_KEYS` 补齐 `execution_mode`/`heartbeat` 等） |
| `node_management` | 832 | ≤ 350 | ~482 | `nano-node-management`（补齐 `acp_worker` 含 `env_updates` 数组结构与 `enable`/`mode`） |
| `propose_event_source` | 820 | ≤ 300 | ~520 | 内联 `.strict()` 全键提示 + `nano-event-source-development`（补齐 `webhook`/`gmail` 速查） |
| `workflow` | 546 | ≤ 390 | ~156 | 原地高密度保留全部原语、上限与 4 条运行不变量 |
| `skill_manage` | 512 | ≤ 240 | ~272 | `skill-creator`（修正 `scope="agent"` → `project` 并补齐不可整删/非事务/写规则约束） |
| `plugin_manager` | 369 | ≤ 200 | ~169 | `nano-plugin-development` + 保留审批用 `trusted local code` / `approvedBuilds` 红线 |
| `dynamic_mcp` | 367 | ≤ 210 | ~157 | 简洁参数提示（DSH `${slot:...}` / `cli-runtime` `${credential:...}` 各自保真） |
| `events` | 355 | ≤ 200 | ~155 | 保留 `arrival-time notification snapshots` / `dedicated digest schedule` / 不可信边界 |
| **Global (7 工具) 合计** | **4,383** | **≤ 1,930** | **~2,453** | 目标净省 **≥ 2,000 tok**（`cl100k`） |
| **PA (9 工具) 合计** | **6,296** | **≤ 2,710** | **~3,586** | 目标净省 **≥ 3,000 tok**（`cl100k`） |

同时在 M1 实测并记录 `HostMcpGateway.listHostTools()`（PA 与非 PA 外部 CLI 视图）修改前后的 `cl100k` token 净省账本。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `platform-exempt` | 本次仅精简节点运行时下发给模型的工具描述与 JSON Schema 说明，不修改 Web UI、HTTP/WS 协议或客户端状态；因改动 `personal-security.ts` 与 `nano-agent-management/SKILL.md` 命中 `JOURNEYS["settings"]`，在交付 `review.md` 中登记 `settings/Web` 为 `retained` 并验证 `agent-edit.test.tsx`。 | M1 运行 `agent-edit.test.tsx` 与 `check_platform_parity.py` |
| `Desktop (macOS)` | `platform-exempt` | 不触及 `apps/desktop/`、桌面窗口或宿主桥接协议。 | 无新增 Desktop 改动 |
| `Desktop (Windows)` | `platform-exempt` | 不触及 `apps/desktop/` 或 Windows 专属安装/管道逻辑。 | 无新增 Desktop 改动 |
| `iOS` | `platform-exempt` | 不触及 `src/IM/ios/` 或共享客户端契约；因命中 `JOURNEYS["settings"]`，在交付 `review.md` 中登记 `settings/iOS` 为 `retained`（指向 `AgentContractsTests.swift`）。 | M1 核验 `check_platform_parity.py` |
| `Node (macOS / Windows / Linux)` | `shared` | 改动位于 `packages/dsh-integration`、`packages/cli-runtime` 与 `packages/personal-assistant/assets/`，由 `apps/node` 跨三系统共享集成，无需修改 `apps/node` 源码。 | M1 构建、单测、DSH + `HostMcpGateway` token 账本、9 工具主模型回归、`CodexApproval` 审批回归与 `codex_tool_approval` 基线 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Group 1（代码 + 上下文 + 性能与双模型回归评测） | 1. DSH 9 工具与 `cli-runtime` 6 工具同步瘦身是否保持工具名/枚举/参数键/差异化占位符与后端 Zod 校验零破坏，且未触碰 DSH 原生工具与 B+C 组工具？<br>2. 首轮静态上下文是否达成 Global ≥ 2,000 tok、PA ≥ 3,000 tok 净省目标（附 `HostMcpGateway` 前后账本）且 KV Cache 前缀命中不变？<br>3. 主模型 `codexOAuth:gpt-6.2-sol (high)` 调用全部 9 个瘦身工具（含无 `nano-ecosystem` 的 `single_thread` `external_credential` 场景）是否存在参数误填、漏加载按需 Skill 或安全红线退化？<br>4. 审批模型 `codexOAuth:gpt-6-luna` 在消费瘦身后真实 `action.schema`（无 Skill 正文）时的 Group A 专项审批回归（合规放行 vs 越权拒绝）以及现有 `evals/codex_tool_approval` v2 全量基准是否均零退化？ | `change-code-review` + `agent-context-review` + `performance-review`（Gate 4 独立综合审查） | 1. 审阅最终 diff、全部受影响 Vitest（含 `resident-catalog-parity.test.ts`、`host-gateway-tools.test.ts`、`agent-edit.test.tsx`）、Python 契约测试、`ruff`、`docs_check.py` 与 `check_platform_parity.py`（核验 `settings/Web`、`settings/iOS` `retained` 表）。<br>2. 对比 `origin/develop`（`5b20eeaa4`）与本分支冻结版本的 4 组 DSH wire 抓包（`global_super`/`global_native`/`pa_super`/`pa_native`）+ `HostMcpGateway.listHostTools()` `cl100k`/`o200k` 逐工具 token 账本。<br>3. 审阅 **`codexOAuth:gpt-6.2-sol (high)` 9 工具专项主模型回归**原始抓包（覆盖全部 9 工具首调 Zod 合法性、Skill 加载与安全拒答，含 `single_thread` 自完备场景）。<br>4. 审阅 **`codexOAuth:gpt-6-luna` 双轨审批证据**：① 真实瘦身后 `action.schema` 驱动 `CodexApproval.review` 的 Group A 专项审批正反对照（`plugin_manager` 含 `approvedBuilds`、`agent_management` `reconnect(force_unverified=true)`、`node_management` `upsert_acp_worker`、`external_credential` `run_cli`/`clear`、`dynamic_mcp` `mount`）；② `evals/codex_tool_approval` v2 全量基准原始 JSON 与历史 `62/62` 基线对比。 |

**关键旅程录屏**: 不录：本次不涉及任何 Web / Desktop / iOS 前端布局、样式或客户端交互流改动。

## 契约层增量 (delta-spec)

- `gateway`：`no spec delta`（本变更仅精简模型可见的工具描述与嵌套 JSON Schema 文本，补齐外部 CLI `dynamic_mcp(mount)` 既有契约的运行时校验并修正 `skill-creator` 文档笔误，不新增/删除/重命名任何工具或参数，不改变 `docs/specs/gateway/` 中任何对外可观察的用户行为、权限边界或契约保证）。

## 风险与回退

- **风险 1（参数名误填或子对象校验异常）**：折叠 `target_binding`/`mount_spec`/`draft.{webhook,local_plugin,gmail}`/`acp_worker` 时若忘记将子对象设为 `additionalProperties: true` 或键名提示与 Zod `.strict()` 偏差，会触发校验失败。
  - **缓释**：严格要求折叠子对象显式声明 `additionalProperties: true`、键名与 `product-contracts` 逐字段对齐，并在单测与 `gpt-6.2-sol (high)` 9 工具真模型回归中验证首次调用即通过后端 Zod 校验（包括 `single_thread` 无 `nano-ecosystem` 场景与 `host-gateway` 非法输入报错测试）。
- **风险 2（模型跳过加载配套 Skill 导致遗漏细则）**：缩短 `agent_management`/`node_management`/`skill_manage`/`plugin_manager` description 后可能漏读 Skill。
  - **缓释**：在 tool description 首两句保留 `Load <skill> first` 与核心安全红线，同步补全 4 份配套 Skill 缺失字段（特别是 `nano-node-management` 的 `acp_worker.env_updates` 与 `skill-creator` 的 `scope="project"`），并在 9 工具真模型回归中实测验证。
- **风险 3（审批模型 `CodexApproval` 失去关键风险依据）**：`CodexApproval` 消费 `action.schema` 且剥离 Skill 正文，`evals/codex_tool_approval` 仅测 `bash`/`write` 无法覆盖 Group A 工具。
  - **缓释**：所有审批强依赖风险红线一律保留在常驻 tool schema；除跑 `evals/codex_tool_approval` v2 基线外，新增由真实瘦身后 `action.schema` 驱动的 Group A `CodexApproval`（`gpt-6-luna`）专项正反对照审批测试。
- **回退方案**：单工具描述/schema 可按单文件即时回退，零状态迁移或数据破坏风险。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务 | — | — | 本变更仅涉及 `packages/dsh-integration`、`packages/cli-runtime` 与随包 Skill 静态资源，全部验证在隔离临时目录内通过 `RuntimeClient`、Vitest、`CodexApproval` 与 `evals/codex_tool_approval/run.ts` 完成。 |

**Review 驱动方式**: 在独立 worktree `/Users/czj/Repos/nano-multiagent-wt-perf-1026` 核对冻结提交 diff、`pnpm build`、目标 Vitest 与 Python 契约测试、`scripts/check_platform_parity.py`、前后 4 组 DSH wire + `HostMcpGateway` token 账本、9 工具 `gpt-6.2-sol (high)` 真模型原始轨迹 JSON、`CodexApproval`（`gpt-6-luna`）Group A 审批回归 JSON 以及 `evals/codex_tool_approval` v2 原始 JSON 报告。

**验收前置**: 本机 LLM 代理 `http://127.0.0.1:4000` 可用（支持 `codexOAuth:gpt-6.2-sol` 与 `codexOAuth:gpt-6-luna`；可用性由验证脚本实连返回 HTTP 200 核实）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-slim-low-freq-tool-schemas` | 瘦身 A 组 9 个低频 Nano 产品工具 Schema 并完成双轨实测与评测 | 无 | 1 | `packages/dsh-integration/src/{credentials/tools,personal-security,global-mode,workflow/tool,features/skill-creation,workspace-tools}.ts`、`packages/cli-runtime/src/mcp/host-gateway.ts`（含 `dynamic_mcp(mount)` Zod 校验）、4 份按需 Skill 同步（`nano-agent-management`/`nano-node-management`/`nano-event-source-development`/`skill-creator`）、单测与评测 | **[reviewer]** Global 首轮静态上下文净省 ≥ 2,000 tok、PA 净省 ≥ 3,000 tok（`cl100k`），`HostMcpGateway` 同步减负，DSH 原生工具与 B+C 组零改动；`codexOAuth:gpt-6.2-sol (high)` 9 类工具专项主模型回归（含 `single_thread` 自完备场景）全部通过且安全红线不退化；`codexOAuth:gpt-6-luna` 真实瘦身 `action.schema` 驱动的 Group A `CodexApproval` 专项正反审批回归与 `evals/codex_tool_approval` v2 全量基准均零安全误放行、零低误报退化、零溢出。<br>**[worker]** `pnpm build` 通过；新增 token 预算上限、schema 契约及 `host-gateway` `dynamic_mcp(mount)` Zod 校验单测通过；全部受影响 Vitest（含 `resident-catalog-parity.test.ts`、`host-gateway-tools.test.ts`、`agent-edit.test.tsx`）与 Python 契约测试/`ruff`/`docs_check.py`/`check_platform_parity.py`（交付 `review.md` 含 `settings/Web` 与 `settings/iOS` `retained` 表）全绿；产出前后 4 组 DSH wire + `HostMcpGateway` token 账本、9 工具真模型原始抓包、Group A `CodexApproval` 审批报告与 `evals/codex_tool_approval` v2 原始报告供 Gate 4 独立审查。 |
