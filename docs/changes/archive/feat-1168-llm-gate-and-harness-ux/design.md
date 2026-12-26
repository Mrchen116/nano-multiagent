# feat-1168: 统一第三方 Harness、LLM API 与安全审核（LLM Gate）的用户体验与边界 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

1. **共享契约层（`packages/product-contracts`）**
   - `src/im-control-catalog.ts`、`src/im-onboarding-http.ts`、`src/node-rpc.ts`、`src/runtime-rpc.ts`、`src/runtime-control-rpc.ts`、`src/desktop-local-wire.ts`：定义节点能力目录、首次设置状态、`configurationDisplay`（离线 `last_known` 持久化快照）、Desktop 本机管理桥接与运行时 RPC 契约；当前仅传输 `tool_approval_model` / `platform_default_model` / `models`，缺少权威的节点安全审核状态对象。
2. **节点配置与运行时调度（`apps/node`）**
   - `src/configuration.ts`：第 363 行对 `mainRuntime !== 'dsh'` 硬编码 `approval: { ...this.inheritedApproval(workspace), enabled: false }`；第 394-398 行仅为 DSH 装配 `approval.reviewer`；第 727 行校验 `tool_approval_model` 移除占用。
   - `src/runtime-partitions.ts` 与 `src/runtime-hosts.ts`：负责 `cli-main`、`ordinary` 与 `personal:*` 分区编排；`RuntimePartitions.route()` 当前按 `this.resolve(value)` 将 `cli-main` 下的 `pa.review` 直接路由给 `cli-main` 分区；`startOrdinary()` 已具备按需唤醒 `ordinary` DSH 能力，`reclaimDormantOrdinary()` 目前仅由 `agent-configuration-service.ts` 与 `agent-lifecycle-host.ts` 调用，**未被 `model-setup.ts` / `onModelsChanged` 调用**。
   - `src/model-setup.ts`、`src/capabilities.ts`、`src/worker-catalog-service.ts`、`src/local-admin.ts`、`src/local-node-service.ts`：返回节点模型状态、能力目录、Desktop 本机管理快照及热更新 `tool_approval_model`；当前 `onModelsChanged` 不刷新运行中 Agent 的安全审核态，也不通知 `CliMainRuntime`。
3. **DSH 集成层（`packages/dsh-integration`）**
   - `src/personal-security.ts`：`reviewPersonal(ctx, config, 'input', evidence)` 已是无 Agent、无工具、无副作用的单次 LLM 分类调用；`personalReviewAction`、`personalReviewPolicy('action')`、`materializeReviewImages` 构成披露审图流水线（其中 `personalReviewAction` 剥离 `base64` 并要求审核者调用 `read_image(file_path=attachment.review_image_path)`）。
   - `src/policy/review-session.ts` 与 `src/policy/codex.ts`：`ReviewSession` 创建挂载 `inspectionTools(ctx)`（只读 `read`/`read_image`/`glob`/`grep`）的审核 `Agent`，当前 `ReviewPlan.parent` 强依赖宿主 DSH `Agent` 实例（提供 `cwd`、`parent.id` 与 `retainInstructions(parent)`）。
   - `src/policy/approval.ts`：第 571 行 `usesHostAuto = row.runtime === 'antigravity' || isCustomAcpWorkerRuntime(row.runtime)` 仅对 DSH Worker 下的 Antigravity / 自定义 ACP 叠加第二层宿主 LLM 审批，与 Codex / Claude Code 及外部主引擎行为不一致；第 280-295 行实现 `computer_use` 的 `host_observation` 审核。
   - `src/index.ts`：第 1834-1865 行 `pa.review` RPC 目前仅服务本 DSH 进程内 `this.configurations` 持有的持久化 PA。
4. **外部 CLI 运行时（`packages/cli-runtime`）**
   - `src/mcp/security-gate.ts`：第 217-256 行对 `computer_use` 非只读动作（含 `desktop:read_clipboard`）在交互轮次一律返回 `requiresHumanApproval: true`。
   - `src/computer/host-computer-executor.ts`、`src/computer/backend.ts`、`src/computer/desktop.ts`：`ComputerBackend.prepare()` 已返回 `PreparedAction`（含 `access: 'observe' | 'review' | 'system_clipboard'` 与 `evidence: string`，其中 `desktop:read_clipboard` 返回 `access: 'system_clipboard'`）；但 `HostComputerService` 当前为全节点无上下文单例，且 `HostMcpGateway` 在调用 `computer.execute()` 之前就完成 `gate.enforce()`。
   - `src/runtime/cli-workers.ts`：第 422-434 行后台 Worker 直接调用 `this.options.computer!.execute(parsed, computerSignal)`，**绕过了 `HostToolSecurityGate` 且未携带冻结派工上下文**。
   - `src/runtime/cli-main-runtime.ts`：第 673 行忽略 `runtime.approval.reviewer.updated`，第 912 行对 `pa.review` 硬返回 `external_cli_self_governed`。
5. **产品协调层与随包资产（`packages/personal-assistant`）**
   - `src/personal-assistant.ts`：第 184、301、550、852、912 行以 `isExternalCliMainRuntime(config)` 硬短路跳过入站审核与出站披露审核。
   - `src/global-agent.ts`：第 794 行以 `isExternalCliMainRuntime(config)` 跳过 PA 非主人入站批量暂存队列（**需要改为按安全审核是否开启决定**）；第 931 行位于 `recoverInterruptedWake()` 内用于跳过 DSH 专用的冷重启 `session.lookup`（**保留不动，与安全审核无关**）；第 2691 行拦截外部 CLI 恢复非主人会话的 `thread_delegation.rebind`（因 `cli-workers.ts` 的 `thread_reply` 无独立出站 LLM 审核器，**保留该限制不解除**）。
   - 随包内置 Skills：
     - `assets/personal-skills/nano-node-management/SKILL.md`（含第 3 行 frontmatter `description` 仍写“工具审批审核模型”与 `upsert_acp_worker` 缺 `auto` 建议）；
     - `assets/skills/nanoassistant-docs/references/web-im-and-agents.md`（第 77 行等仍写外部 CLI 固定走人工审批卡、无独立审核）；
     - `assets/skills/nanoassistant-docs/references/getting-started.md`（第 52 行仍写 `llm` 必填）；
     - `assets/skills/nano-computer-use/SKILL.md`（经全文核查，未写死 LLM API 前置或人工审批卡，**无需修改正文**）。
6. **IM 服务端与多端客户端（`apps/im-server`、`src/IM/frontend`、`src/IM/ios`）**
   - `apps/im-server/src/onboarding.ts`、`src/control.ts`、`src/node-control-helpers.ts`、`src/agent-settings.ts`（`configurationDisplay` 与 `agent_settings_snapshots` 离线持久快照）、`src/personal-node-management.ts`（主 PA `node_management` 返回体）。
   - `src/IM/frontend/src/`：`features/onboarding/onboarding-page.tsx`（第 277 行 `activeStep2Tab` 在存在 API 模型时默认切向 `api`/`dsh`）、`features/personal-agent/personal-agent-privacy-note.tsx`、`personal-agent-dialog.tsx`、`features/settings/nodes/node-runtime-settings-section.tsx`、`custom-acp-worker-modal.tsx`、`desktop/desktop-local-computer-card.tsx`（独立本地 IPC 卡片）、`features/settings/models/models-page.tsx`（当前不支持 `?node=` 预选电脑）、`model-services-panel.tsx`、`features/settings/agents/agent-summary-panels.tsx`、`agent-behavior-fields.tsx`、`agent-detail-page.tsx`、`i18n/{zh,en}.json`。
   - `src/IM/ios/NanoIM/Features/`：`Agents/AgentModels.swift`、`Agents/WorkerRuntimeCatalog.swift`、`Agents/PersonalAssistantSetup.swift`、`Agents/AgentConfigView.swift`、`Agents/AgentOverview.swift`、`Agents/PersonalAgentManagementView.swift`、`Me/NodeRuntimeSettingsView.swift`、`Me/SettingsNodesView.swift`、`Me/ModelServiceModels.swift`、`Me/ModelServicesView.swift`。

### 既有约束

- **架构红线（`SPEC.md` / `AGENTS.md`）**：只有 `packages/dsh-integration` 可导入 `@deepseek-ai/*` 公开 exports；`packages/cli-runtime` 严禁导入任何 `@deepseek-ai/*`、PA、Channels、IM 或 Node；不新增第二套 Agent Loop 或第二套 LLM 协议/凭据存储。
- **零 API 节点不启动 DSH**：节点未配置任何 LLM API 且无 DSH 主 Agent 时，`ordinary` DSH 必须保持 `dormant`；移除最后一个 LLM API 且无 DSH Agent 后，在无在途审校调用时回收 `ordinary` 回 `dormant`。
- **安全与权限不变量**：不削弱确定性硬边界（`is_owner`、协作范围隔离、排除会话、黑名单、`external_event` fail-closed、`return_to_agent` 拦截、`unattendedFallback`、`desktop:read_clipboard` 系统剪贴板边界、`external_credential`/`dynamic_mcp` 挂载确认）；不把自定义 ACP 的私有密文环境变量提取为平台 LLM Gate 凭据。
- **跨包与跨端自动检查**：需通过 `tests/contract/test_runtime_dependency_contract.py`、`scripts/docs_check.py` 与 `scripts/check_platform_parity.py`。

### 可复用能力

- **复用 `RuntimePartitions.startOrdinary()` 与 `ordinary` DSH 的 `llm-pi-ai` / `dsh-credentials`**：已统一承载 4 类 API 协议、ChatGPT/Codex OAuth 订阅凭据、代理设置、上下文窗口元数据与重试策略；按需唤醒供全节点 LLM Gate 复用。
- **复用 `dsh-integration` 现有审核内核与只读审图工具**：`reviewPersonal`、`personalReviewPolicy('action')`、`personalReviewAction`、`materializeReviewImages`、`inspectionTools(ctx)`、`reviewEnvelope` / `retainedEnvelope`、`parsePersonalDecision` 与 `withStandaloneRetry`，确保外部 CLI PA 与 DSH PA 的防注入、防泄密与审图严格性完全一致。
- **复用 `CliMainRuntime` 的 `HostEventLedger`、`ComputerBackend.prepare()` 与 `computerScope()`**：分别已持有外部 CLI 会话的权威历史事件、`computer_use` 的 `PreparedAction`（含 `access` 与 `evidence`）以及剪贴板/窗口范围判断。
- **复用 `node.setup.request`、`node.capabilities`、`live_models`、`configurationDisplay`、`desktop-local-wire` 与 `personal-node-management` 通道**：扩展可选 `guardrail` 状态字段实现全端零破坏透传及离线 `last_known` 持久化。

### 相关历史

- 外部 CLI 主引擎与零 LLM API 节点（`feat-1030` 前后）：引入 `packages/cli-runtime`、`ordinary` DSH `dormant`、Onboarding CLI/API 双页签及 `PersonalAgentPrivacyNote`，当时以 `isExternalCliMainRuntime` 一刀切跳过 PA 审核并保留了 `security-gate.ts` 的 `computer_use` 逐次人工确认。
- 本地自定义 ACP v1 引擎：在 `acp-driver.ts` 复用 Antigravity 的 ACP 通道并在 `approval.ts:571` 继承了旧的 `usesHostAuto` 分支。
- `bugfix-1142`：收紧了 Codex Auto 审核中 PA 与非 PA 锚点识别，本次独立审核同样遵守 `Nano host binding` 与真实身份来源事实。

## 架构总览

将**主执行引擎选择**与**节点级独立 AI 安全审核（LLM Gate）**在节点层彻底解耦：

- **Before**：LLM Gate 强绑在 `main_runtime === 'dsh'` 路径里；外部 CLI 主 Agent 一律跳过 PA 入站/出站审核、`computer_use` 写操作（及剪贴板）一律逐次弹人工卡、后台 CLI Worker 的 `computer_use` 绕过门禁；DSH Worker 下 Antigravity/自定义 ACP 又另走一套 `usesHostAuto` 工具审核；前端用 `main_runtime !== 'dsh'` 猜测安全状态。
- **After**：节点层引入统一的 `NodeGuardrailService` 与权威 `GuardrailStatus`：
  1. 只要节点存在可用 LLM API，即自动解析出 `effectiveGuardrailReviewer`（显式指定的安全审核模型 > 节点默认模型 > 首个已注册模型）；零 LLM API 时为 `null`（`rule_only`），`ordinary` DSH 保持 `dormant`。
  2. `packages/personal-assistant` 按 `hasIndependentGuardrail(config)`（由节点注入并随 `onModelsChanged` / `applyNodeRuntimeSettings` 热刷新）决定是否走 PA 入站（含 `global-agent.ts:794` 批量暂存）与出站披露审核；`global-agent.ts:931` 与 `:2691` 保留原语义不动。
  3. `RuntimePartitions.route` 显式拦截目标在 `cli-main` 分区的 `pa.review` 请求并转交 `NodeGuardrailService`：零 API 直接返回 `external_cli_self_governed`（保持 `ordinary` 休眠）；有 API 则按需唤醒 `ordinary` DSH 调用 `guardrail.review.input` 或 `guardrail.review.disclosure`（在 `ordinary` 内以无持久化 parent 依赖的临时只读审校 `Agent` 挂载 `inspectionTools(ctx)` 完成 `read_image` 审图与预算裁剪，结束即销毁）。
  4. `packages/cli-runtime` 将主 Agent（`HostMcpGateway`）与后台 Worker（`LocalCliWorkers`）的 `computer_use` 收口到统一的上下文门禁执行器 `HostComputerGateExecutor`：确定性硬边界 → 表面锁 → `backend.prepare()` → 按 `prepared.access` 分流（`'observe'` 直通、`'system_clipboard'` 严守剪贴板硬边界、`'review'` 有 LLM Gate 走 `guardrail.review.computer_use` 而无 LLM Gate 在主人交互轮次直接放行）。
  5. 移除 `approval.ts:571` 中对 Antigravity / 自定义 ACP Worker 的 `usesHostAuto` 分支，四类第三方 Harness 无论主引擎还是 Worker 行为完全统一。

```mermaid
flowchart LR
  subgraph Client["Web / Desktop (含本机卡片) / iOS"]
    UI[Onboarding / PA 概览与设置 / 电脑详情 / 本机卡片 / 模型页 / ACP 弹窗]
  end

  subgraph IM["apps/im-server"]
    IMCtrl[Onboarding / Capabilities / configurationDisplay 快照 / PA node_management]
  end

  subgraph Node["apps/node"]
    Cfg[NodeConfiguration<br/>解析 GuardrailStatus & onModelsChanged 热刷新]
    PA[PersonalAssistant<br/>按 guardrailEnabled 决定入站/出站送审]
    Part[RuntimePartitions<br/>拦截 cli-main 的 pa.review]
    Gate[NodeGuardrailService<br/>追踪 inFlightCount / 零 API 休眠与回收]
    CLI["cli-main (@nano/cli-runtime)<br/>HostComputerGateExecutor (主+Worker统一)<br/>HostEventLedger 原话投影"]
    DSH["ordinary DSH (@nano/dsh-integration)<br/>llm-pi-ai + 凭据 + guardrail.review.*<br/>(披露审校含临时只读 inspectionTools)"]
  end

  UI <-->|HTTP / WS / Local IPC| IMCtrl
  IMCtrl <-->|Node RPC| Cfg
  Cfg -->|热刷新 guardrailEnabled| PA
  Cfg -->|runtime.guardrail.updated| CLI
  Cfg -->|零 API 且无在途审校时| Gate
  PA -->|pa.review| Part
  Part -->|cli-main 拦截转交| Gate
  CLI -->|computer_use review 回调| Gate
  Gate -->|采集 HostEventLedger + ROLE| CLI
  Gate -.->|仅当有 LLM API 且触发待审时按需调用| DSH
```

*该图说明：`packages/cli-runtime` 保持零 `@deepseek-ai/*` 依赖；`RuntimePartitions` 与 `NodeGuardrailService` 负责跨分区拦截、证据组装、在途审校计数及空载回收；零 LLM API 节点绝不启动 `ordinary` DSH。*

## 关键决策

### 1. 节点级 LLM Gate 按需复用 `ordinary` DSH 的 `llm-pi-ai` 与凭据；披露审核在 `ordinary` 内以临时只读审校 `Agent` 闭合审图与预算裁剪

- **理由**：节点所有 4 类 API 协议、ChatGPT/Codex OAuth 订阅凭据、代理设置与模型元数据均由 `ordinary` DSH 权威托管；零 LLM API 节点仍保持 `ordinary` 为 `dormant`。对于 **PA 出站披露审核**（`guardrail.review.disclosure`），现有 `personalReviewAction()` 会剥离 `base64` 仅暴露 `review_image_path` 并依赖 `personalReviewPolicy('action')` 指示模型按需调用只读 `read_image`。因此在 `dsh-integration` 中为 `guardrail.review.disclosure` 提供**无持久化 `parent: Agent` 依赖的临时只读审校执行器**：复用 `materializeReviewImages()`、`personalReviewAction()`、`personalReviewPolicy('action')`、`requireImageCapability` 校验、`reviewEnvelope`/`retainedEnvelope`（3k/8k 预算裁剪与超窗收缩）及仅含只读 `inspectionTools(ctx)`（`read`/`read_image`/`glob`/`grep`，`approval=never`，无 bash/写/网络/委派，`cwd` 锚定到传入的 `agentHome`/workspace）的临时审核 `Agent`，裁决完成即销毁临时会话与临时审图文件。
- **拒绝备选**：（1）在 `apps/node` 或 `packages/cli-runtime` 另写第二套 HTTP LLM 客户端并另存凭据——无法支持 OAuth 订阅且违背单一协议栈原则；（2）用无工具单次 `ctx.llm.stream` 硬套 `personalReviewPolicy('action')`——模型无法调用 `read_image` 核实外发图片，会导致审图失效。
- **风险与缓解**：纯 CLI 节点首次补配 API 后第一次触发审核有数秒冷启动；补配 API 且节点存在外部 CLI PA 时后台异步轻预热 `ordinary`（不阻塞保存响应）。移除最后一个 LLM API 时，在 `onModelsChanged` 提交后触发 `reclaimDormantOrdinary()`，并在 `reclaimDormantOrdinary()` 内额外检查 `NodeGuardrailService.inFlightCount === 0`（防止中途打断在途审校）；若当时有在途审校，在最后一个审校结束的 `finally` 中触发延迟回收。

### 2. 有可用 LLM API 即自动启用独立 AI 安全审核（零额外一步），保留显式指定专用模型的覆盖权

- **理由**：契合“低阻力”原则，用户补配任意轻量 API 后无需再去另一页面二次开启或选模型，全节点立即受保护。
- **解析优先级**：
  1. `llm.tool_approval_model` 显式非空且已注册 → `source = 'explicit'`，全节点（内置工具审批 + 外部 CLI PA 协作审核 + 外部 CLI `computer_use` 审核）统一使用该模型；
  2. `llm.tool_approval_model` 未设置，且 `llm.providers` 非空 → 外部 CLI 独立安全审核自动使用 `llm.default_model`（失效时回退首个已注册模型），`source = 'default_model'`；内置引擎（DSH）助手继续保持既有“默认跟随各自模型”行为；
  3. `llm.providers` 为空 → `enabled = false, source = 'none', model = null`（基础规则保护）。
- **热同步闭环**：`configuration.onModelsChanged`（涵盖新增/编辑/移除服务）与 `applyNodeRuntimeSettings`（修改 `tool_approval_model`）统一执行：（a）重算 `GuardrailStatus` 与 `effectiveGuardrailReviewer`；（b）就地更新 `projectedAgents()` 上的 `guardrailEnabled`；（c）向 `CliMainRuntime` 推送 `runtime.guardrail.updated`（更新内存 `guardrailEnabled`）；（d）向 IM 触发能力变更通知，使在线打开的页面即时刷新。

### 3. 统一所有第三方 Harness 的工具权限，拉平 `computer_use`（严守 `system_clipboard` 独立硬边界）并闭合后台 Worker 电脑门禁

- **理由**：践行两条产品公理——（1）所有第三方 Harness（Codex / Claude Code / Antigravity / 自定义 ACP）同等对待，单机常规工具权限归引擎自身管控，移除 `approval.ts:571` 中对 Antigravity / 自定义 ACP Worker 的 `usesHostAuto` 分支，主动升级请求统一走人工审批卡 / 无人值守策略 / 外部事件硬拒绝；（2）`computer_use` 在有 LLM Gate 时审，无 LLM Gate 时与普通工具拉平（主人交互轮次直通），**但 `desktop:read_clipboard`（`access: 'system_clipboard'`）属于系统剪贴板敏感边界，绝不随普通写操作拉平**——在无 LLM Gate 时继续要求主人当轮明确剪贴板意图校验或人工确认，在外部事件、无人值守或后台 Worker 轮次一律 fail-closed 拒绝。
- **统一调用链**：新增上下文绑定的 `HostComputerGateExecutor`，由 `HostMcpGateway`（主 CLI Agent）与 `LocalCliWorkers`（`cli-workers.ts` 后台 Worker，携带派工瞬间冻结的 `ActiveTurnContext` 与 `isWorker: true`）**共同经此入口**执行 `computer_use`，杜绝 Worker 绕过门禁。
- **保留非护栏代码边界**：`global-agent.ts:931`（DSH 专用 `recoverInterruptedWake`）保持 `isExternalCliMainRuntime` 判断不动；`global-agent.ts:2691`（外部 CLI 禁止非主人会话 `thread_delegation.rebind`）保持拦截不动，因为 `cli-workers.ts` 的 `thread_reply` 不具备独立出站 LLM 审核器，保留该限制避免群聊直交回复绕过出站审核。

### 4. 权威 `guardrail` 状态覆盖全部在线、离线 `last_known`、Desktop 本机与主 PA 管理接口

- **理由**：消除任何一端用 `main_runtime !== 'dsh'` 猜安全态的逻辑，且避免电脑离线时丢失上次已知安全态或误报“未配置”。
- **覆盖面**：
  1. 在线：`node.setup.request`、`node.capabilities`、`live_models`、`PATCH /im/v1/nodes/:nodeId/runtime-settings`；
  2. 离线 `last_known`：`apps/im-server/src/agent-settings.ts` 的 `configurationDisplay(profile, live)` 将 `guardrail` 写入持久化 `agent_settings_snapshots`，离线读 `GET /im/v1/agents/:id/settings` 时返回带 `source: 'last_known'` 的真实历史安全态；
  3. Desktop 本机：`packages/product-contracts/src/desktop-local-wire.ts`、`apps/node/src/local-admin.ts` 与 `src/IM/frontend/src/desktop/desktop-local-computer-card.tsx` 同步透传与渲染 `guardrail`；
  4. 主 PA 工具：`apps/im-server/src/personal-node-management.ts` 的 `get` / `update_runtime_settings` 同步返回权威 `guardrail`，使主 PA 能如实回答主人关于当前安全审核状态的提问。
- **字段兼容**：写字段保留 `tool_approval_model`（零破坏兼容旧配置与旧线缆），UI 正名为「安全审核模型」。

### 5. 跨页“配置轻量 LLM API（保留当前外部引擎）”的路由、返回与防覆写契约

- **理由**：修复 `onboarding-page.tsx:277` 在添加 API 后自动将 `activeStep2Tab` 劫持回 `api`（进而把主引擎改成 `dsh`）的缺陷，以及 `models-page.tsx` 缺少目标电脑预选与回跳闭环的问题。
- **明确交互契约**：
  1. **Onboarding Step 3 补配 API**：点击“配置轻量 LLM API 开启审核（保留当前外部引擎）”进入局部 `addingGuardrailApi = true` 状态，快照锁定当前 `preservedCli = { runtime, model, effort }`，展示 Step 2 的 API 表单并附顶栏提示“正在为外部引擎补配轻量安全审核 API（完成后保留 `<引擎名>` 为主引擎）”；API 验证保存回调 `modelConnected()` 检测到 `addingGuardrailApi === true` 时，**显式锁定 `step2Tab = 'cli'` 并恢复 `preservedCli`**，立即返回 Step 3 并刷新 `setup.data.guardrail.enabled === true`；取消则直接回 Step 3 保留原草稿。
  2. **PA 概览 / 设置页与电脑详情抽屉补配 API**：跳转 `/settings/models?node=<encodedNodeId>&returnTo=<encodedInAppPath>&purpose=guardrail`（校验 `returnTo` 必须以 `/` 开头且非 `//` 防开放跳转）。`ModelsPage` 读取 `node` 查询参数预选对应电脑（覆盖默认首台选择）；当存在 `returnTo` 且 `purpose === 'guardrail'` 时，顶部显示上下文引导条（说明“添加轻量 LLM API 即可为该电脑开启独立 AI 安全审核，不改变助手原有外部引擎”），保存成功或用户点击返回均可一步回到 `returnTo` 并自动刷新原页安全状态。

## 接口与数据流

### 1. 共享契约增量（`packages/product-contracts`）

在 `src/im-control-catalog.ts` 新增并导出 `guardrailStatusSchema`：

```ts
export const guardrailStatusSchema = z.object({
  enabled: z.boolean(),
  source: z.enum(['explicit', 'default_model', 'none']),
  model: z.string().nullable(),
  model_display_name: z.string().nullable().optional(),
});
export type GuardrailStatus = z.output<typeof guardrailStatusSchema>;
```

透传落点（全部为可选向后兼容字段）：
- `nodeCommands['node.setup.request'].result` & `onboardingHttp.setup.response`：`guardrail?: GuardrailStatus`
- `catalog`、`liveModels`、`display`（`configurationDisplay` / `agent_settings_snapshots`）：`guardrail?: GuardrailStatus`
- `PATCH /im/v1/nodes/:nodeId/runtime-settings` 响应：`guardrail?: GuardrailStatus`
- `desktop-local-wire.ts`（本机 `inspect` & `local.runtime_settings.update` 响应）：`guardrail?: GuardrailStatus`（同步更新 Rust 生成契约或结构体可选反序列化）
- `personal-node-management.ts`（`node_management` `get` / `update_runtime_settings` 返回）：`guardrail?: GuardrailStatus`
- `AgentConfiguration`（`packages/product-contracts/src/configuration.ts`）：新增可选运行态字段 `guardrailEnabled?: boolean`。

### 2. 新增 `ordinary` DSH 审校 RPC（`packages/dsh-integration`）

| RPC 方法 | 输入核心字段 | 返回结构 | 内部执行与复用机制 |
|---|---|---|---|
| `guardrail.review.input` | `{ reviewer: { provider, model }, agentId, ownerId, displayName, evidence }` | `PersonalReview` (`allow \| deny \| needs_owner \| unavailable`, `decisions?`, `error_code?`, `incident?`) | 无 Agent 单次调用，直接复用 `reviewPersonal()`（`personal-security.ts`） |
| `guardrail.review.disclosure` | `{ reviewer: { provider, model }, agentId, agentHome, workspace, ownerId, displayName, roleAgreement?, historyRows, retainedInstructions, evidence }` | `PersonalReview` (`allow \| deny \| needs_owner \| unavailable`) | 在 `ordinary` 内创建**临时只读审校 `Agent`**（挂载 `inspectionTools(ctx)`、`approval=never`、`cwd` 锚定到 `agentHome`/workspace，无持久化会话留存，结束即销毁）；复用 `materializeReviewImages`、`personalReviewAction`、`personalReviewPolicy('action')`、`requireImageCapability` 校验、`reviewEnvelope`/`retainedEnvelope` 3k/8k 预算裁剪与超窗收缩、`parsePersonalDecision(..., { allowUnavailable: false })` |
| `guardrail.review.computer_use` | `{ reviewer: { provider, model }, agentId, ownerId, personal: boolean, roleAgreement?, retainedInstructions, action: { surface, action, input, host_observation } }` | `{ decision: 'allow' \| 'deny' \| 'unavailable', reason: string }` | 无 Agent 单次结构化调用（`ctx.llm.stream`，遵循审核模型低推理档位规则与 `withStandaloneRetry`），复用 Codex/CC 电脑操作审核策略与 `Nano host binding` 锚点 |

### 3. 主流程时序图（跨分区 `pa.review` 拦截、统一 `computer_use` 门禁与空载回收）

```mermaid
sequenceDiagram
  autonumber
  actor User as 主人 / 同事
  participant UI as Web / Desktop / iOS
  participant Node as apps/node (NodeGuardrailService + RuntimePartitions)
  participant PA as PersonalAssistant
  participant CLI as CliMainRuntime + HostComputerGateExecutor
  participant DSH as ordinary DSH (懒启动/空载回收)

  User->>UI: 添加轻量 LLM API（如从 Onboarding Step 3 补配）
  UI->>Node: node.setup.request (verify_save)
  Node->>Node: onModelsChanged -> 更新 GuardrailStatus(enabled=true)
  Node->>PA: 刷新外部 CLI Agent 的 guardrailEnabled=true
  Node->>CLI: runtime.guardrail.updated (enabled=true)
  Node-->>UI: 返回含 guardrail.enabled=true（Onboarding 锁回原外部引擎）

  Note over User,DSH: 场景 A：外部 CLI PA 入站防注入 / 出站防泄密（含图片）
  User->>PA: 同事消息抵达 / PA 调用 send_message 外发
  PA->>Node: runtime.request('pa.review', {agentId, kind, evidence, sessionId})
  Node->>Node: RuntimePartitions 拦截 cli-main 的 pa.review，inFlightCount++
  Node->>CLI: (仅 action) 读取 HostEventLedger 有界原话 + ROLE.md
  Node->>DSH: startOrdinary() (若 dormant) + guardrail.review.input / disclosure
  DSH-->>Node: PersonalReview (disclosure 临时只读 Agent 可调 read_image 审图后销毁)
  Node->>Node: inFlightCount--
  Node-->>PA: 返回裁决（unavailable 绝不静默放行）

  Note over User,DSH: 场景 B：主 CLI 或后台 CLI Worker 调用 computer_use
  CLI->>CLI: 确定性检查 -> 表面锁 -> backend.prepare()
  alt prepared.access === 'observe'
    CLI->>CLI: 直接 prepared.run()
  else prepared.access === 'system_clipboard'
    CLI->>CLI: 严守剪贴板硬边界（非主人明确剪贴板请求/非交互/Worker 一律拦截或弹卡）
  else prepared.access === 'review' && guardrail.enabled
    CLI->>Node: guardrailReviewComputerUse(host_observation, retainedInstructions)
    Node->>DSH: guardrail.review.computer_use (inFlightCount++/--)
    DSH-->>CLI: allow 执行；deny/unavailable 按 single_thread 弹卡、global/Worker 拒回
  else prepared.access === 'review' && !guardrail.enabled
    CLI->>CLI: 零 API 且主人交互轮次 -> 直接 prepared.run()（与普通工具拉平）
  end

  Note over User,DSH: 场景 C：移除最后一个 LLM API（纯 CLI 节点）
  User->>UI: 确认降级并移除最后一个 LLM API
  UI->>Node: node.setup.request (remove)
  Node->>Node: onModelsChanged -> guardrailEnabled=false，等 inFlightCount===0 调 reclaimDormantOrdinary()
  Node->>DSH: suspend/shutdown -> ordinary 回到 dormant
```

### 4. 模型可见上下文与随包内置 Skill 影响（Context Lifecycle）

- **Consumer**：
  1. 主 PA：调用 `node_management` 及加载 `nano-node-management`、`nanoassistant-docs` 回答“外部引擎现在有没有独立安全审核、怎么配轻量 API、为什么自定义 ACP 一直弹确认”等问题；
  2. 外部 CLI 主 Agent（`cli-runtime`）：消费 `prompt-builder.ts` 生成的系统指令，判断当前是否处于无独立平台审校的基础保护态，不误导已开启 LLM Gate 的助手以为平台不审校，也不在零 API 时错误建议主人换引擎。
- **具体变更清单**：
  - `packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md`：更新第 3 行 frontmatter `description` 及正文——将“工具审批审核模型”正名为“安全审核模型”（覆盖 PA 协作防注入/防泄密、电脑操作审核与内置引擎工具审批）；更新 `action="get"` / `update_runtime_settings` 说明消费权威 `guardrail` 字段；更新 `upsert_acp_worker` 说明建议按引擎文档配置 `auto` 类权限模式且自定义 env 不作平台审核 API。
  - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md`（含第 77 行）与 `getting-started.md`（含第 52 行）：移除“外部 CLI 固定不含独立审核、建议换内置引擎”及“`llm` 必填”的过时表述，改为外部引擎与 LLM API 并存、补配轻量 LLM API 即可为全节点所有外部引擎开启独立 AI 安全审核、`computer_use` 在有/无安全审核时的统一规则。
  - `packages/personal-assistant/assets/skills/nano-computer-use/SKILL.md`：经全文核查，该文件仅说明 browser/desktop 表面选择、动作参考与剪贴板边界，未涉及 LLM API 前置或逐次人工审批卡，**明确无需修改**。
  - `packages/cli-runtime/src/runtime/prompt-builder.ts`：依据 `config.guardrailEnabled` 准确呈现边界提示（主人唯一委托与隐私纪律常驻保留；仅在 `guardrailEnabled === false` 时补充基础保护态说明，开启后不再出现“平台不复查”的过时表述）。
- **Validation**：见 §"本次审查安排" 组 1，须在隔离运行现场使用代表性真实模型验证端到端请求正文与实际模型行为。

## 前端原型

- **要通过原型判断的设计决定**：
  1. 首次设置 Step 2 如何消除“外部引擎 vs LLM API 互斥”误解，Step 3 如何在「团队公开零 API」时做到风险显著且不阻断创建、在「Solo 单人模式」零无关警告；
  2. PA 概览页（基于真实 `WorkPulse` + 折叠「助手资料与技术详情」结构）如何在「团队公开零 API」时在 `WorkPulse` 下方醒目提示风险，并在「已开启独立 AI 安全审核」时收敛为紧凑单行绿条不制造日常视觉噪音；
  3. 电脑详情页的「安全审核模型」零 API 空态如何替代空下拉框并与「模型」页双用途空态、安全审核标签及删除最后一个 API 的降级确认形成闭环；
  4. 自定义 ACP 弹窗（含 `acp:<slug>` 与环境变量输入行，覆盖新增与编辑态）中，“建议配置 `auto` / 帮我审批模式”与“密文 env 边界说明”的就近落位与可读性。
- **原型入口**：[prototype.html](prototype.html)
- **用户目标与体验方案**：沿用 Crewden 暖黄 Onboarding 侧栏、品牌紫主按钮、琥珀色风险提示与翠绿已保护状态；风险未覆盖时默认展开且不卡创建，已保护时退居紧凑状态条不喧宾夺主；iOS 原生界面遵循“跳过 HTML 原型”原则，在五端对齐矩阵和 M2 退出标准中明确原生 SwiftUI 对应入口。
- **呈现方式与覆盖范围**：还原现有容器背景（Onboarding 分栏、PA 概览 `WorkPulse` + 折叠详情、电脑详情/模型页双栏、自定义 ACP 完整表单）+ 4 场景可交互状态切换（含新增/编辑态与在线/离线态）。
- **交互边界**：顶栏与条件切换芯片仅用于演示状态切换；真实产品中“配置轻量 LLM API”按 §"关键决策 #5" 的跨页路由/局部状态锁实现保主引擎回跳。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| 首次设置 Step 2/3 (`onboarding-page.tsx`) | 左右分栏向导；Step 2 双 Tab；Step 3 用折叠 `<details>` 放 `PersonalAgentPrivacyNote` 且 Solo 模式也渲染；配完 API 后 `activeStep2Tab` 默认切回 `dsh` | 沿用分栏与进度结构；**改善**：消除互斥感、Solo 去团队警告、Team 公开 PA 零 API 升级为默认展开醒目风险卡、补配 API 锁定保留原外部引擎 | Step 2 增并存说明；Step 3 按 Solo / Team 私有 / Team 公开 / 已开启审核 四态渲染；新增 `addingGuardrailApi` 防主引擎覆写 |
| PA 概览与协作设置 (`agent-summary-panels.tsx`、`agent-behavior-fields.tsx`、`personal-agent-dialog.tsx`) | 概览顶部为 `WorkPulse`、下方为折叠 `agent-technical`（无安全审核状态）；设置页折叠小字诱导“换回内置引擎” | 沿用 `WorkPulse` 优先与技术详情折叠节奏；**改善**：在 `WorkPulse` 下方按需呈现安全护栏（零 API 团队公开醒目卡 / 已开启紧凑绿条），技术详情新增权威安全审核事实；离线展示 `last_known` 不误报 | 统一复用 `GuardrailStatusCard`（支持概览紧凑已开启态与设置完整态）并带 `node`/`returnTo` 跳模型页 |
| 电脑详情抽屉 & Desktop 本机卡片 (`node-runtime-settings-section.tsx`、`desktop-local-computer-card.tsx`) | 标题「后台执行引擎与审批模型」，底部恒显示「工具审批模型」下拉框（零 API 时为空跟随项） | 沿用免重启热保存；**改善**：正名「安全审核模型」并写清全节点覆盖范围，零 API 时不放空下拉框 | 两者同步升级为「安全审核模型」；零 API 显示未启用提示卡 + 直达模型页按钮；有 API 下拉首项标明默认自动模型 |
| 模型服务页 (`models-page.tsx`、`model-services-panel.tsx`) | 空态仅引导添加模型；无 `?node=` 预选；模型卡无审核标识；删最后 API 不提示安全降级 | 沿用四协议编辑与依赖保护；**改善**：支持 `?node=` / `returnTo`，纯外部引擎零 API 展示双用途空态，审核模型打标签，删最后服务商前二次确认降级 | 零 API 双用途空态 + `✓ 安全审核` 标签 + 删最后 API 降级确认 + 补配完成一步返回原页 |
| 自定义 ACP 弹窗 (`custom-acp-worker-modal.tsx`) | 含显示名、`acp:<slug>`、命令、参数、可选 `mode` 与三态环境变量列表，无权限模式与 env 边界提示 | 沿用现有字段与三态密文校验；**改善**：就近补权限建议与 env 边界，降低上手阻力 | `mode` 下方置轻量蓝色 `auto`/帮我审批建议；环境变量区内底部置灰色密文边界说明 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| 首次设置 Step 2 非互斥说明 + Step 3 Solo 零警告 / Team 公开默认展开醒目风险卡（含保主引擎补配 CTA） | `must-match` | `/onboarding` | 1280×860 & 390×844；Solo 零 API、Team 公开零 API、补配 API 返回后保留外部引擎 | M2 `[reviewer]` R3 / `[worker]` W3 |
| PA 概览（`WorkPulse` 下方零 API 醒目卡 / 已开启紧凑绿条 + 技术详情事实）与设置页持续安全状态及离线 `last_known` | `must-match` | `/settings/agents/:id`（概览、设置） | 1280×860 & 390×844；零 API 团队公开、零 API 私有、已开启审核、电脑离线 | M2 `[reviewer]` R4 / `[worker]` W3 |
| 电脑详情 & Desktop 本机卡片「安全审核模型」零 API 引导 + 模型页双用途空态、审核标签、删最后 API 降级确认与 `returnTo` 回跳 | `must-match` | `/settings/nodes` 详情抽屉、Desktop 本机卡片、`/settings/models` | 1280×860；零 API、自动审核、显式指定审核、移除最后服务确认 | M2 `[reviewer]` R5 / `[worker]` W3 |
| 自定义 ACP 弹窗（含 `acp:<slug>` 与环境变量区）轻量 `auto` 建议与密文 env 边界说明 | `must-match` | `/onboarding` 与 `/settings/nodes` 的 ACP 弹窗 | 1280×860 & 390×844；新增态与编辑态（含已存掩码 env） | M2 `[reviewer]` R5 / `[worker]` W3 |
| 外层演示顶栏、变更虚线标注与模拟切换条 | `out-of-scope` | 仅原型文件 | N/A | N/A |

### 原型走查

- **实际渲染与走查范围**：已使用本仓 Playwright Chromium 在桌面（`1280×860`）与移动窄屏（`390×844`）完整渲染并走查全部 4 个场景（含 R1 修订后的真实 `WorkPulse` + 折叠技术详情、`acp:<slug>` + 环境变量区、新增/编辑态及零残留 Toast 状态）。
- **代表性截图证据**（位于本会话 scratch 目录）：
  - `scratch/proto-1-onboarding-team-warn.png`（1280×860，Team 公开 PA 零 API 醒目风险卡与主引擎摘要）
  - `scratch/proto-2-pa-overview-clean.png`（1280×860，PA 概览 `WorkPulse` 下方零 API 醒目风险卡 + 折叠技术详情）
  - `scratch/proto-2b-pa-overview-enabled.png`（1280×860，已开启独立 AI 安全审核时概览收敛为紧凑绿色状态条）
  - `scratch/proto-3-node-models-zero-api.png`（1280×860，电脑详情零 API 引导与模型页双用途空态，无任何残留 Toast）
  - `scratch/proto-4-acp-modal.png`（1280×860，完整自定义 ACP 弹窗含 `acp:<slug>`、环境变量行、轻量 `auto` 建议与就近密文说明）
  - `scratch/proto-5-mobile-onboarding.png`（390×844，移动端 Onboarding 纵向排布与折行核对）
- **体验判断与修正**：
  1. R1 审查与复查后，场景 2 还原了 `WorkPulse` 与折叠技术详情容器，明确了“风险未覆盖时默认展开醒目卡片、已开启独立审核时概览收敛为紧凑绿条”的注意力分级；
  2. 场景 4 补齐了 `acp:<slug>` 与环境变量输入区，将密文边界说明直接置于环境变量区块内，阅读因果关系显著更直接；
  3. 修正了切换条件/场景时残留 Toast 问题并全部重新截图核验，1280px 与 390px 均无重叠、截断或遮挡。
- **未验证项**：无（Web 原型全部场景与视口均已完成真实渲染目视检查；iOS 原生页面按约定不制作 HTML 原型，在 M2 以 SwiftUI 编译与单元测试核验）。

## 五端对齐矩阵

| 平台名称 | 处置方式 | 变更摘要与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 同步改造 Onboarding（含 `addingGuardrailApi` 保主引擎回跳）、PA 概览/设置/弹窗、`NodeRuntimeSettingsSection`、`ModelsPage`（含 `?node=` / `returnTo` / 双用途空态 / 审核标识 / 删最后 API 降级确认）、`CustomAcpWorkerModal` 及中英文 i18n；以 Playwright 真实浏览器在 1280×860 与 390×844 走查并验收全部旅程（M2） |
| `Desktop (macOS)` | `native-sync` | 除共享主窗口 WebView 页面外，本机电脑卡片（`src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`）经 `desktop-local-wire.ts`（及 `apps/desktop/src/generated_desktop_local.rs` 可选 `guardrail` 字段）同步升级「安全审核模型」与零 API 直达引导；不涉及原生拖放/剪贴板/文件收件等系统交互，以本机卡片单测、Rust 生成契约构建检查及共享浏览器旅程覆盖（M1/M2） |
| `Desktop (Windows)` | `native-sync` | 同 Desktop (macOS)：共享主窗口 WebView 及 `desktop-local-computer-card.tsx` / `desktop-local-wire.ts` 契约同步；不改 Windows 原生宿主交互（M1/M2） |
| `iOS` | `native-sync` | 同步更新 `src/IM/ios/NanoIM/Features/Agents/{AgentModels.swift,WorkerRuntimeCatalog.swift,PersonalAssistantSetup.swift,AgentConfigView.swift,AgentOverview.swift,PersonalAgentManagementView.swift}` 与 `src/IM/ios/NanoIM/Features/Me/{NodeRuntimeSettingsView.swift,SettingsNodesView.swift,ModelServiceModels.swift,ModelServicesView.swift}`：解码权威 `guardrail`（含离线 `last_known`）、升级「安全审核模型」与零 API 直达模型页引导、PA 概览与管理页按权威状态呈现显著知情提示与不换引擎补配入口、模型页补双用途空态/审核标识/删最后 API 降级提示；以 Swift 编译与契约/管理测试核验（M2） |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node` 新增 `NodeGuardrailService`、跨分区拦截 `cli-main` 的 `pa.review`、解析 `GuardrailStatus`、`onModelsChanged` 热同步与 `inFlightCount` 保护下的空载回收、更新 `local-admin.ts`；`packages/cli-runtime` 新增上下文绑定的 `HostComputerGateExecutor` 统一主 Agent 与后台 Worker 电脑门禁（严守 `system_clipboard`、拉平无 Gate 写操作）；`packages/dsh-integration` 新增 `guardrail.review.{input,disclosure,computer_use}`（披露审校含临时只读审图 `Agent`）并移除 `approval.ts:571` 的 `usesHostAuto`；`packages/personal-assistant` 解除 `personal-assistant.ts` 与 `global-agent.ts:794` 的 `isExternalCliMainRuntime` 硬短路；跨三系统路径沿用既有抽象，以真实 Node + IM 隔离栈端到端验收（M1） |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **组 1：代码正确性、架构边界与 Agent Context 审查** | 1. 节点级 LLM Gate 是否真正解耦 `main_runtime === 'dsh'`，零 API 是否保持零 DSH 进程，移除最后一个 API 时 `reclaimDormantOrdinary()` 与 `inFlightCount` 是否可靠回收；<br>2. `guardrail.review.disclosure` 审图与预算裁剪是否完整闭合，`usesHostAuto` 移除后四类外部引擎权限是否完全一致，主/Worker `computer_use` 与 `system_clipboard` 硬边界是否无绕过；<br>3. `guardrail` 契约（含离线 `configurationDisplay`、Desktop 本地桥与 PA `node_management`）及随包内置 Skill（`nano-node-management`、`nanoassistant-docs`）和 `prompt-builder.ts` 在真实模型消费下是否语义一致、模型回答与行为是否符合预期。 | `change-code-review` + `agent-context-review`（M1 与 M2 合并终审，与组 2 共享隔离运行现场） | 审全量 diff、各包单测/集成测试、`test_runtime_dependency_contract.py`、`scripts/check_platform_parity.py`、iOS 编译与单测、5 份 delta-spec 归并核对；**真实模型 Agent Context 端到端实测**：在同一隔离运行现场，用代表性真实模型实际触发（a）主 PA 通过 `node_management` + `nano-node-management`/`nanoassistant-docs` 回答外部引擎安全审核状态、补配方式与自定义 ACP `auto` 建议，（b）外部 CLI PA 在零 API 与补配 API 两种状态下实际加载的 system prompt 及模型行为，核查原始请求正文与轨迹原件。 |
| **组 2：真实产品旅程与前端体验验收** | 1. 零 API 外部 CLI 节点在真实 IM + Node 栈中：Solo 开箱零警告、`computer_use` 交互直通（且 `read_clipboard` 不放空）、Team 公开 PA 默认展开醒目风险提示卡且不阻断创建；<br>2. 点击补配轻量 LLM API（真实上游）后保留外部 CLI 主引擎，自动激活 PA 入站防注入拦截、出站防泄密（含图片）审核与 `computer_use` 审核；<br>3. PA 概览/设置（含离线 `last_known`）、电脑详情/Desktop 本机卡片、模型页（含删最后 API 降级确认与 `returnTo` 回跳）及自定义 ACP 弹窗在 1280×860 与 390×844 下清晰、低阻力、无误报。 | `product-journey-review` + `frontend-experience-review`（M2 终审，共享同一隔离运行现场） | 使用 `./scripts/e2e-up.sh --profile daily` 隔离起真实 IM + Node + Web 前端，经真实浏览器操作完整旅程（使用真实轻量 LLM API 触发真实 LLM Gate 入站防注入、出站防泄密与 `computer_use` 审核），采集 1280×860 与 390×844 截图对照 `prototype.html` 独立评判视觉层级、文案与交互，并录制关键旅程录屏。 |

**关键旅程录屏**：**需要录制**——覆盖“零 API 外部引擎 Team 公开 PA 创建（默认展开醒目风险卡）→ 点击补配轻量 API 保留外部引擎并返回 → PA 概览与电脑安全设置自动显示独立 AI 安全审核已开启”跨页连续体验旅程。在 M2 隔离验收现场使用 Web 桌面视口（`1280×860`）录制一次完整旅程录屏（不需前后双录），按 `docs/development/journey-recording.md` 保存。

## 契约层增量 (delta-spec)

- `gateway/personal-agent`: [specs/gateway/personal-agent.md](specs/gateway/personal-agent.md) — 保留全部仍适用 Scenario 并解除 `main_runtime = "dsh"` 绑定，改为取决于节点是否具备可用独立 AI 安全审核模型；零 API 时保留确定性硬边界并记录 `external_cli_self_governed`。
- `gateway/tool-approval`: [specs/gateway/tool-approval.md](specs/gateway/tool-approval.md) — 保留全部仍适用 Scenario 并移除“重启才生效”冲突条文，统一节点安全审核模型自动启用与热生效语义；移除 Antigravity / 自定义 ACP Worker 叠加宿主 LLM 工具审批的特例；明确外部引擎 `computer_use` 有安全审核时走独立审核、无时与普通工具拉平且严守 `system_clipboard` 硬边界。
- `gateway/global-agent`: [specs/gateway/global-agent.md](specs/gateway/global-agent.md) — 保留同 Requirement 下全部仍适用 Scenario，同步外部 CLI / 自定义 ACP 主 Agent 与后台 Worker 的统一电脑门禁与 `computer_use` 规则。
- `im/agents-nodes`: [specs/im/agents-nodes.md](specs/im/agents-nodes.md) — 按正确 canonical Requirement 锚点保留全部仍适用 Scenario：同步首次设置双路径并存引导（含 Solo 零警告）、PA 隐私提示升级为权威 `guardrail` 状态与保主引擎补配入口、电脑详情与 Desktop 本机卡片「安全审核模型」/自定义 ACP 权限提示与密文边界、以及模型页零 API 双用途空态/安全审核标签/删最后 API 降级确认。
- `im/personal-agent`: [specs/im/personal-agent.md](specs/im/personal-agent.md) — 保留全部仍适用 Scenario，补充 PA 概览与设置页持续安全审核状态呈现、离线 `last_known` 只读保护及放宽公开时的显著知情与不换引擎补配体验。

## 风险与回退

1. **懒启动 `ordinary` DSH 失败、超时或审核模型不支持审图**：PA 入站/出站审核严格返回 `unavailable`（沿用自动退避重试与不放行外发策略），`computer_use` 审核在 `single_thread` 交互轮次降级为人工审批卡、在 `global`/Worker 拒回调用方，绝不静默当成 `allow`。
2. **移除最后一个 LLM API 与在途审校并发竞争**：`reclaimDormantOrdinary()` 守卫 `guardrailService.inFlightCount === 0`，若仍有在途审校则在终结 `finally` 延后回收，避免中途杀进程导致审校异常中断。
3. **回退方案**：全部契约新增字段（`guardrail`）与 `guardrailEnabled` 均为可选向后兼容；如需回退，恢复 `apps/node` 审校路由、还原 `security-gate.ts` 与前端展示即可，无数据库破坏性变更。

## 一次性部署迁移

无。原因：节点既有 `llm.providers`、`llm.default_model`、`llm.tool_approval_model` 原样兼容；升级后节点自动派生 `guardrail` 状态，离线快照在下一次在线同步时自然写入，无需一次性数据迁移脚本。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM + Node 全栈（含 Web 前端构建） | `./scripts/e2e-down.sh` | `pnpm --filter "@nano/im-server..." -r --if-present build && pnpm --filter "@nano/node..." -r --if-present build && pnpm --dir src/IM/frontend build && ./scripts/e2e-up.sh --profile daily` | 读取 `.e2e-daily.json` 中的 `im_url`，执行 `curl -fsS "$IM_URL/health"` 返回 200 且节点在线 |

**Review 驱动方式**：
- **M1（运行时与契约闭环）**：执行受影响包单测与契约检查（`pnpm --filter @nano/product-contracts test`、`pnpm --filter @nano/cli-runtime test`、`pnpm --filter @nano/personal-assistant test`、`pnpm --filter @nano/dsh-integration test`、`pnpm --filter @nano/node test`、`pnpm --filter @nano/im-server test`、`python3 -m pytest tests/contract/test_runtime_dependency_contract.py`），并在隔离栈上通过真实 IM + Node 验证零 API 外部 CLI PA 零 DSH 进程、补配真实 LLM API 后自动启用入站防注入与出站防泄密（含审图）、`computer_use` 有/无 Gate 及 `read_clipboard` 边界，以及移除最后一个 API 后 `ordinary` 回收回 `dormant`。
- **M2（多端体验、真实模型 Context 与 Skill 同步）**：前端单测（`pnpm --dir src/IM/frontend test`）、Desktop Rust 契约检查（`cargo check --manifest-path apps/desktop/Cargo.toml` 若触及生成契约）、iOS 编译与相关单测、`python3 scripts/check_platform_parity.py` 与 `python3 scripts/docs_check.py`；在隔离 Web 入口经真实浏览器完成全旅程验收与 1280×860 录屏，并在同一现场通过真实模型实测 `node_management` + 随包内置 Skill 与外部 CLI PA 提示词决策行为。

**验收前置**：
- 本机需具备至少一个已登录的受支持外部 CLI（Codex CLI / Claude Code）或本地 ACP 测试桩，以及一个可用的轻量 LLM API（按 `python3 scripts/dev_host.py check` 定位本机可用模型入口）以执行真实 LLM Gate 与真实模型 Agent Context 端到端验收；iOS 编译/测试需本机 Xcode 环境可用。

## Milestones

> **拆分依据**：本 unit 横跨运行时安全架构解耦（6 个后端/运行时包 + Desktop 本地桥契约）与多端产品旅程重塑（Web/Desktop/iOS + 随包 Skill）。按**分阶段验证与实施容量**拆分为 M1 与 M2：M1 独立完成并验证全部运行时安全边界、零 DSH 进程/回收与权威契约闭环；M2 在权威契约就绪后集中交付跨端低阻力用户旅程、随包 Skill 同步与端到端可视化/真实模型验收。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 节点级 LLM Gate 解耦、第三方 Harness 统一与契约闭环 | 无 | A | `packages/product-contracts`、`packages/dsh-integration`、`packages/cli-runtime`、`packages/personal-assistant`、`apps/node`、`apps/im-server`（含 `agent-settings.ts`、`personal-node-management.ts`、`local-admin.ts`、必要时同步 `apps/desktop/src/generated_desktop_local.rs` 及单测/集成测试） | **[reviewer]** R1: 零 API 外部 CLI 节点保持零 DSH 进程；为该电脑添加可用 LLM API 后，不换外部 CLI 主引擎，PA 自动启用入站防注入（含越界拦截与累计五次自动屏蔽）与出站防泄密审核（含外发图片只读审图）；显式指定安全审核模型免重启生效；移除最后一个 LLM API 后平稳退回基础规则保护、`ordinary` DSH 在无在途审校时回收回 `dormant` 且外部 CLI 助手在线不中断；审核不可用时不静默放行。<br>**[reviewer]** R2: 所有第三方外部引擎（Codex / Claude Code / Antigravity / 自定义 ACP）无论做主引擎还是做 Worker 均不再叠加第二层工具 LLM 审批，主动升级统一走人工审批卡 / 无人值守策略 / 外部事件硬拒绝；主 CLI 与后台 CLI Worker 的 `computer_use` 统一走上下文门禁：有 LLM Gate 时结合真实页面/窗口证据自动审核，无 LLM Gate 时主人交互写操作直通（保留确定性硬边界），且 `desktop:read_clipboard` 始终严守系统剪贴板硬边界不放空。<br>**[worker]** W1: `guardrailStatusSchema` 贯通 `setup`、`capabilities`、`live_models`、`runtime-settings`、`configurationDisplay`（离线 `last_known` 快照）、`desktop-local-wire` 与 `personal-node-management`；全部包单测与 `test_runtime_dependency_contract.py` 绿灯。<br>**[worker]** W2: `guardrail.review.{input,disclosure,computer_use}`（含临时只读审图 `Agent` 与销毁）、`RuntimePartitions` 拦截 `cli-main` `pa.review`、`onModelsChanged` 热同步与 `inFlightCount` 保护下的 `reclaimDormantOrdinary()`、`HostComputerGateExecutor`（覆盖主与 Worker）、`usesHostAuto` 移除及 `global-agent.ts:794` 精准改造均有定向单测与集成测试绿灯（同时验证 `global-agent.ts:931` 与 `:2691` 未被误改）。 |
| M2 | 多端低阻力用户旅程收口、显著知情提示与随包 Skill 同步 | M1 | B | `src/IM/frontend`（含 `desktop-local-computer-card.tsx`）、`src/IM/ios/NanoIM`、`packages/personal-assistant/assets/`（内置 Skill）、`docs/specs/`（归并 5 份 delta-spec） | **[reviewer]** R3（投影原型 must-match #1）: Web/Desktop 首次设置清晰呈现外部引擎与 LLM API 可并存；Solo 单人模式零 API 开箱无团队隐私警告；Team 公开 PA 零 API 默认展开醒目风险提示卡且点击补配轻量 API 后保留原外部引擎返回 Step 3 并自动转绿；Team 私有 PA 为轻量提醒；非 PA 普通数字员工无 PA 隐私警告。<br>**[reviewer]** R4（投影原型 must-match #2）: PA 概览（`WorkPulse` 下方零 API 醒目卡 / 已开启紧凑绿条 + 折叠技术详情）与设置页持续呈现权威安全状态，补配 API 后经 `returnTo` 一键返回且不改主引擎；电脑离线时通过 `last_known` 快照只读保留上次状态、不误报未配置。<br>**[reviewer]** R5（投影原型 must-match #3 & #4）: 电脑详情抽屉与 Desktop 本机卡片「安全审核模型」写清全节点范围，零 API 展示直达「模型」页引导；「模型」页支持 `?node=`/`returnTo`，零 API 外部引擎空态说明双用途、审核模型带标识、移除最后 API 前明示降级确认；自定义 ACP 弹窗（新增与编辑态）在模式旁提供轻量 `auto`/帮我审批建议、在环境变量区内提供密文边界说明；iOS 对应视图（含 `AgentOverview.swift` 与 `PersonalAgentManagementView.swift`）同步更新；1280×860 关键旅程录屏交付。<br>**[reviewer]** R6（真实模型 Agent Context）: 在隔离现场以代表性真实模型验证主 PA 消费新版 `node_management`、`nano-node-management`、`nanoassistant-docs` 及外部 CLI PA 消费新版 system prompt 的实际请求正文与回答行为准确一致。<br>**[worker]** W3: Web 单测与 Desktop 本地卡片单测全绿，保存 1280×860 与 390×844 真实页面截图与原型对照结论；iOS 编译与相关测试通过；`python3 scripts/check_platform_parity.py` 与 `python3 scripts/docs_check.py` 通过。<br>**[worker]** W4: 同步 `nano-node-management`、`nanoassistant-docs`（`web-im-and-agents.md`、`getting-started.md`）与 `prompt-builder.ts`（并确认 `nano-computer-use` 无需改动），归并全部 5 份 delta-spec 并更新对应 `> 对齐: feat-1168`。 |
