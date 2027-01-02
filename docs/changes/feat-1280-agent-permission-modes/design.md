# feat-1280: 逐 Agent 统一的引擎原生权限模式可见、可切换与无损上下文延续 — 技术方案

> 对齐: [spec.md](spec.md) v1

## Changelog

## 现状分析

### 涉及范围

- **共享契约与校验生成** (`packages/product-contracts/src/`：`worker-runtimes.ts`、`configuration.ts`、`im-control-catalog.ts`、`im-chat-http.ts`、`chat.ts`、`chat-codec.ts`、`configuration-rpc.ts`、`node-rpc.ts`、`desktop-local-wire.ts`，及 `scripts/generate-client-contracts.ts`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`)：扩展全引擎模式目录、Agent `runtime_mode` 字段、节点默认模式更新、DSH 主助手审批卡帧（支持 `runtime: 'dsh'`）与权限变更系统通知 schema。
- **节点配置、引擎目录探测与本地桥接** (`apps/node/src/`：`worker-models.ts`、`worker-catalog-service.ts`、`configuration.ts`、`capabilities.ts`、`capability-requests.ts`、`agent-configuration-service.ts`、`local-admin.ts`、`local-admin-bridge.ts`、`local-bridge.ts`)：探测本机各引擎能力与可选模式、持久化节点级引擎默认模式与单 Agent `runtime_mode`、向活跃 DSH 分区与 `CliMainRuntime` 推送热更新。
- **外部 CLI / ACP 运行时** (`packages/cli-runtime/src/`：`drivers/drivers.ts`、`drivers/acp-driver.ts`、`drivers/acp-driver-helpers.ts`、`runtime/cli-main-runtime.ts`)：当前将 Codex 写死 `workspace-write + on-request + auto_review`（`drivers.ts:517-520`），Claude Code 写死 `--permission-mode auto` + `set_permission_mode('auto')`（`drivers.ts:628,895`），Antigravity 写死 ACP `mode: 'auto'`（`drivers.ts:951`），自定义 ACP 仅读取节点级 `acpLaunch.mode`；`CliMainRuntime.registerAgent`（`cli-main-runtime.ts:449`）当前把 `prev.revision !== config.revision` 一律并入 `modelChanged` 导致热切可能误休眠活进程，挂起审批集合名为 `pendingApprovals`。
- **内置 DSH 审批与安全门禁** (`packages/dsh-integration/src/`：`policy/approval.ts`、`policy/codex.ts`、`policy/codex-context.ts`、`agent-config.ts`、`index.ts`)：
  1. `approval.ts:340` 的 `dangerouslySkipPermissions` 判断排在 `propose_event_source`、`external_credential`、`dynamic_mcp`、`mcp__*`、`thread_reply` 与非 PA `send_message` 审核之前，且未对 `bash`/`write`/`edit`/`apply_patch` 前置 `isExternalEventTurn` 拦截；
  2. `approval.ts:199` 对 `config.mode === 'global'` 一律返回 `'return_to_agent'`，且 `index.ts:756` 对 `config?.mode === 'global'` 直接返回 `'rejected'`，同时未向 `waitForApproval` 传 `isMainAgent: true`；
  3. `agent-config.ts:435`（`setConfiguration`）配置更新后未刷新 `ctx.permissionPresets`，导致活会话从 `ask` 切到 `smart`/`full-auto` 时 `downstream` 仍短路返回 `ask`；
  4. `index.ts:1404` 对非 metadata-only 配置更新执行 `await scopes.whenIdle`，运行中切模式会触发 `ConfigurationOperations`（`packages/personal-assistant/src/configuration.ts:176-188`）快返 `waiting_idle`（HTTP 503）。
- **个人助手审批中继与配置回执** (`packages/personal-assistant/src/`：`worker-approvals.ts`、`configuration.ts`、`global-agent.ts`)：`worker-approvals.ts:90` 在 `isMainAgent` 分支将 DSH 错标为 `'codex'`；`configuration.ts:116-123` 需透传 `mode_apply_timing`。
- **IM 服务端与 PA 管理** (`apps/im-server/src/`：`schema.sql`、`control.ts`、`control-routes.ts`、`node-control-helpers.ts`、`agent-creation.ts`、`agent-settings.ts`、`configuration-input.ts`、`configuration-records.ts`、`message-records.ts`、`gateway-user-events.ts`、`personal-agent-management.ts`、`pa-agent-operations.ts`、`pa-create-agent.ts`、`agent-deletion.ts`、`scripts/contract-inventory/pa-coverage.ts`)：`control.ts:855-862` 现行 `lockApproval` 硬锁 DSH `approval_mode`；`personal-agent-management.ts` + `pa-agent-operations.ts` + `pa-create-agent.ts` 负责 PA 确认卡与 `managementNeedsApproval`。
- **随包内置 Skill** (`packages/personal-assistant/assets/personal-skills/nano-agent-creation/SKILL.md`、`nano-agent-management/SKILL.md`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md`、`skills-tools-memory.md`)。
- **Web / Desktop 共享前端** (`src/IM/frontend/src/features/settings/nodes/{custom-acp-mode-controls,custom-acp-worker-modal,node-runtime-engine-row}.tsx`、`features/settings/agents/{agent-create-page,agent-detail-page,agent-behavior-fields,agent-draft-fields,agent-settings-comparison}.tsx`、`features/chat/components/{message-pane-header,permission-card,message-bubble}.tsx`、`features/chat/system-notice.ts`)。
- **iOS 原生端** (`src/IM/ios/NanoIM/Features/Agents/{AgentModels,AgentCreateView,AgentConfigView,AgentCapabilityQueueStore}.swift`、`Features/Chat/{ChatMessageView,ChatPermissionPresentation,ChatModels}.swift`)。

### 既有约束

- **架构红线 (`AGENTS.md` / `SPEC.md`)**：PA / Channels / IM 禁止 import DSH；外部 CLI / ACP 主运行引擎仅由零 DSH 依赖的 `packages/cli-runtime` 承载；`apps/node` 仅经公开 exports 与 stdio RPC 通信。
- **产品安全红线 (`docs/specs/gateway/tool-approval.md` / `personal-agent.md`)**：PA 入站防注入、出站披露审核（`guardrail-review.ts` / `personal-security.ts`）、外部事件轮次禁写、受保护凭据与动态 MCP 无人值守 fail-closed、`computer_use` 电脑控制审批、子 Agent `approval=never`、非主人 `thread_reply` 审核均必须独立生效，绝不因工具权限放宽而被跳过。
- **同引擎上下文延续**：同 Harness 内修改权限模式严禁清除 `cliSessionId`、严禁新建 session 或触发跨引擎 `handoff` 摘要。
- **多端对齐与契约登记**：所有共享 HTTP/WS 契约变动须同步重生成 `NativeHTTPValidation.js`；PA 字段权限须在 `scripts/contract-inventory/pa-coverage.ts` 登记并通过 `pnpm inventory:contracts`；关键场景命中 `scripts/ci_change_scope.py` `JOURNEYS`（`agent_creation`、`agent_settings`）须同步覆盖 Web 与 iOS 并在 `review.md` 核验。
- **向后兼容**：存量 `config.yaml` 与 IM 数据库中旧 `approval_mode`（`codex`/`cc`/`dsh`）与旧自定义 ACP 节点 `acp.mode` 升级后必须平滑加载不报错；`agentConfigurationFingerprint` 在 `runtime_mode == null` 时省略该键以保持存量指纹兼容。

### 可复用能力

- **`probeAcpV1Models()` (`apps/node/src/worker-models.ts:1015-1024`)**：**直接复用并扩展**。它已对 `antigravity` 和自定义 ACP 执行零 Token ACP v1 握手并提取 `available_modes` 与 `default_mode`；只需停止在 `probeAntigravityModels()` 第 1023 行丢弃这两个字段，并提升至 `WorkerRuntimeCatalogItem` 顶层。
- **`CustomAcpModeOption` & `custom-acp-mode-controls.tsx`**：**演进升级为全引擎通用组件**（`RuntimeModeOption` / `RuntimeModePicker`），供节点默认模式、助手创建/编辑页与聊天 Popover 统一复用。
- **既有配置同步与乐观锁通道 (`PATCH /im/v1/agents/:agent_id` → `agent.config.apply`)**：**直接复用**，不另起旁路状态源。
- **外部 CLI 活进程控制通道 (`acp-driver.ts` `session/set_mode`、`drivers.ts` Claude `control('set_permission_mode', ...)`)**：**直接复用并暴露为 controller 方法**。
- **既有用户实时事件流 (`agent.config.updated` / `node.capabilities.updated`) & `WorkerApprovals` 主人私聊审批卡中继**：**直接复用并扩展支持 `runtime: 'dsh'` 主助手**，同时经用户事件流实时刷新已打开私聊窗口的权限胶囊。

### 相关历史

- `feat-1244` / `feat-1255`（本地自定义 ACP v1 与运行模式探测）：建立了 ACP `available_modes` / `default_mode` 探针和节点侧编辑弹窗。
- `feat-1259`（设置体验连续性）与 `feat-1274`（PA 操作能力对齐）：确立了设置保存并发队列、创建页恢复与 `pa-coverage.ts` 权限清点基线。
- `bugfix-1275`（旧配置失效档位安全降级启动）：确立了旧字段失效时安全降级、不阻塞节点初始化的兼容性纪律。

## 架构总览

改动沿「全引擎能力目录与节点默认模式 → 单 Agent 权威配置与 PA 边界 → 运行时无损热切换与安全门禁 → 五端一致透明呈现」四段闭合：

```mermaid
flowchart LR
  subgraph Node["Node (apps/node)"]
    Probe["WorkerModelCatalogManager\n(ACP live probe + Codex/Claude/DSH modes + risk_tier)"]
    Cfg["NodeConfiguration\n(gateway.runtime_default_modes + per-agent runtime_mode)"]
    DshPart["DSH Partition\n(policy/approval.ts + turn-frozen snapshot)"]
    CliRt["CliMainRuntime\n(Codex / Claude / Agy / Custom ACP)"]
  end

  subgraph IM["IM Server (apps/im-server)"]
    Cat["Node Capabilities Cache\n(available_modes + default_mode)"]
    Prof["agent_profiles\n(runtime_mode + legacy approval_mode)"]
    DmNotice["Owner 1:1 DM System Notice\n(agent_permission_mode_changed, no relay/unread)"]
  end

  subgraph Clients["Clients (Web / Desktop / iOS)"]
    NodeUI["Node Engine Row & Modal\n(Engine Default Mode)"]
    AgentUI["Agent Create & Settings\n(Unified RuntimeModePicker)"]
    ChatUI["Owner DM Header Pill & Approval Card\n(Live Mode + Quick Switch + WS Sync)"]
  end

  Probe --> Cat
  Cat --> NodeUI
  Cat --> AgentUI
  Cat --> ChatUI
  NodeUI -->|"node.runtime_settings.update"| Cfg
  AgentUI -->|"PATCH /im/v1/agents/:id"| Prof
  ChatUI -->|"PATCH /im/v1/agents/:id"| Prof
  Prof -->|"agent.config.apply"| Cfg
  Cfg --> DshPart
  Cfg --> CliRt
  Prof -->|"on apply success"| DmNotice
  Prof -->|"agent.config.updated WS"| ChatUI
  DmNotice --> ChatUI
```

**Before vs After**：
- **Before**：普通 ACP 仅在节点弹窗配 `acp.mode`；内置外部 CLI（Codex/Claude/Antigravity）写死在驱动源码里不可见；DSH 单独锁定 `approval_mode`（`approval_mode_locked`）且 Global/PA 在手动确认下无审批卡通道；聊天与审批卡均无权限模式可见锚点。
- **After**：全部引擎统一在 `WorkerRuntimeCatalogItem` 暴露 `available_modes`（含 Node 统一计算的 `risk_tier`）与 `default_mode`；节点侧全引擎统一可配“默认运行模式”，每个 Agent 独立持有 `runtime_mode`；同引擎切换复用原 session/thread 热切或下一轮生效；全端共用同一套模式呈现与切换体验；产品安全红线与 PA 入站/出站审核始终独立生效。

## 关键决策

### 决策 1：将 `available_modes` / `default_mode`（含 Node 统一计算的 `risk_tier`）提升为全引擎一等公民，外部引擎直出原生名、DSH 收口为三档产品名

- **理由**：外部 CLI 用户依赖上游建立的信任心智；DSH 作为 Crewden 自研原生引擎，其原 `codex` 规则实际深度融合了多人/PA 委托/话题委派/`ROLE.md` 保护，重塑为三档清晰产品名并屏蔽 `auto-cc` 与日常 `auto-dsh`；由 Node 侧统一输出 `risk_tier`（`conservative | balanced | elevated`），避免 Web 与 iOS 各自维护启发式分类产生风险色或升权确认弹窗分歧。
- **各引擎统一模式目录与底层映射**：
  - **`dsh`**（Crewden 内置引擎）：
    - `ask`（展示名：`手动确认` / `Ask before actions`，`risk_tier: 'conservative'`）→ `enabled: false, localFullAuto: false`
    - `smart`（展示名：`智能守护（推荐）` / `Smart Guard (Recommended)`，`risk_tier: 'balanced'`，默认）→ `enabled: true, rules: 'codex', localFullAuto: false`（说明明确体现专为多助手与团队协作设计，结合真人身份、PA 委托关系与角色约定自动把关并放行工作区常规文件修改）
    - `full-auto`（展示名：`本地全自动` / `Workspace Full-Auto`，`risk_tier: 'elevated'`）→ `enabled: true, rules: 'codex', localFullAuto: true`（保持 `enabled: true` 保证 `thread_reply`/`send_message` 门禁正常，仅放行非外部事件/非无人值守禁写的常规本地工具）
  - **`antigravity` & 自定义 `acp:<slug>`**：
    - 统一由 `probeAcpV1Models()` 实时采集引擎上报的 `available_modes` 与 `default_mode`；`antigravity` 默认跟随节点配置或引擎上报的 `auto`（不存在则取 `default_mode`）。Node 按原生 ID 统一计算 `risk_tier`（`ask`/`safe`/`plan`/`read-only` → `conservative`；`turbo`/`yolo`/`bypass`/`full-auto`/`unrestricted` → `elevated`；其余 → `balanced`），并优先使用引擎上报的 `description`。
    - 未上报任何 `available_modes` 的自定义 ACP 返回空数组，UI 诚实显示沿用引擎自身默认。
  - **`claude`**（Claude Code 原生 `--permission-mode`）：
    - `default`（`conservative`）、`acceptEdits`（`balanced`）、`auto`（`balanced`，默认）、`bypassPermissions`（`elevated`）。
    - **旧版 CLI 能力校验**：`probeClaudeModels()` 同步检查本机 `claude --help`（轻量零 Token 缓存）提取支持的 `--permission-mode` 枚举，仅将当前本机实际支持的模式标记为可用；对已安装旧版不支持的模式（如不支持 `auto`）在目录中剔除并在保存校验返回 `422 unsupported_runtime_mode`，避免 `dormant`/`hibernated` 状态下假保存成功。
  - **`codex`**（Codex 原生 `approvalPolicy` × `sandbox` × `approvalsReviewer` 精确映射表，标题直写 Codex 原词）：

| `runtime_mode` ID | 展示名（直出原词） | `risk_tier` | `sandbox` | `approvalPolicy` | `approvalsReviewer` |
|---|---|---|---|---|---|
| `read-only` | `read-only · on-request` | `conservative` | `read-only` | `on-request` | *(省略 / `user`)* |
| `on-request` | `workspace-write · on-request` | `conservative` | `workspace-write` | `on-request` | *(省略 / `user`)* |
| `auto-review` *(默认)* | `workspace-write · auto_review` | `balanced` | `workspace-write` | `on-request` | `auto_review` |
| `workspace-full-auto` | `workspace-write · never` | `elevated` | `workspace-write` | `never` | *(省略)* |
| `danger-full-access` | `danger-full-access · never` | `elevated` | `danger-full-access` | `never` | *(省略)* |

    - `probeCodexModels()` 同时探测本机 Codex 版本是否支持 `auto_review`（通过初始化能力或版本特征；不支持时目录中移除 `auto-review` 并以 `on-request` 兜底默认），避免旧版假保存成功。

### 决策 2：补齐全引擎统一的节点级默认模式与 Agent 独立 `runtime_mode`，平滑解除 `approval_mode_locked` 冲突

- **节点级默认模式完整闭环**：
  - `NodeConfigurationFile.gateway` 新增可选映射 `runtime_default_modes?: Partial<Record<WorkerRuntime, string | null>>`（兼容既有自定义 ACP `acp_workers[].mode`，读写自定义 ACP 时同步镜像到 `acp.mode`）。
  - 扩展 `nodeCommands['node.runtime_settings.update']`（`node-rpc.ts:366`）、IM `PATCH /im/v1/nodes/:node_id/runtime-settings`（`node-control-helpers.ts:259`）、Desktop 本地桥接 `desktopBridgeRequests.updateRuntimeSettings`（`desktop-local-wire.ts:265`）与 `localAdminCommands.config`，支持可选 `runtime_default_modes?: Record<string, string | null>`（权威校验每个值必须属于该引擎当前 `available_modes`）。
  - **跟随默认 Agent 的热传播**：节点保存新的 `runtime_default_modes` 后，通过 `worker-catalog-service.ts` 对该引擎下所有 `runtime_mode === null`（跟随引擎默认）的活跃/休眠 Agent 重新解析有效模式并推送至 DSH 分区与 `CliMainRuntime`（走决策 3 同引擎无损热切逻辑），随后推送 `node.capabilities.updated` 实时刷新前端与 iOS 胶囊。
  - **PA 权限分类**：`node.runtime_settings.update` 中的 `runtime_default_modes` 在 `pa-coverage.ts` 归为 `owner H`（与节点全局运行策略一致，避免 PA 一次改动波及整机多个跟随默认的助手）。
- **Agent 级 `runtime_mode` 与历史 `approval_mode` 兼容**：
  - `agent_profiles` 新增可空列 `runtime_mode TEXT`（默认 `NULL`）；`agentConfigurationFingerprint`（`packages/product-contracts/src/configuration.ts:127-136` & `apps/im-server/src/control.ts:137-143`）在 `runtime_mode == null` 时省略该键，**100% 保持既有存量指纹兼容**。
  - **替换 `control.ts:855-862` 的 `lockApproval` 硬锁**：
    - 解除对 DSH `runtime_mode` 的硬锁，允许合法 `runtime_mode`（`null | 'ask' | 'smart' | 'full-auto'`）创建与修改；当用户显式写入非空 `runtime_mode` 时，同步将旧列 `approval_mode` 置为 `null`（进入新体系）。
    - 旧 `approval_mode` 参数本身继续阻止写入已屏蔽的 `'cc'` 或其他非法值；仅当请求未传 `runtime_mode` 且为旧客户端补偿/历史读时保持向后兼容。
    - 历史节点 YAML 若显式配置了 `auto_mode.rules: 'cc'` 或 `'dsh'`，且 Agent `runtime_mode === null`，节点启动沿用历史规则不报错；UI 展示为「跟随节点配置（历史兼容）」并引导一键切至「智能守护（推荐）」。
  - **跨引擎切换重置规则**：无论请求体中是否误带旧引擎的 `runtime_mode`，只要 `prev.main_runtime !== next.main_runtime`，服务端与前端一律强制将目标 `runtime_mode` 重置为 `null`（目标引擎默认安全模式），并在切换确认提示中直接展示目标引擎的默认模式名与说明（取自节点能力目录 `main_runtimes[].default_mode`）。

### 决策 3：同引擎零上下文丢失热切 + DSH 与 CLI 统一的运行中“下一轮生效”状态机

- **外部 CLI (`CliMainRuntime`) 拆分 `runtimeMode` 变更与 `revision` 误休眠解耦**：
  - 在 `packages/cli-runtime/src/runtime/cli-main-runtime.ts:449` 的 `registerAgent(config)` 中，**不再把 `prev.revision !== config.revision` 无条件当成 `modelChanged`**；改为按字段精确比较：
    - `modelOrEffortChanged`（`model` / `reasoningEffort` / `instructions` / `workspace` / `mcp` 等需重建启动参数的变更）沿用既有休眠路径；
    - `onlyModeChanged`（同 `mainRuntime` 且仅有效 `runtimeMode` 变化）：**严禁清除 `ledger.cliSessionId`**，严禁设置 `slot.rehydrated = 'reset'`。
      - `slot.state === 'idle_warm'` 且 `this.pendingApprovals` 无该 session 挂起卡：
        - Antigravity / 自定义 ACP / Claude：直接调用 `slot.controller.setMode(effectiveMode)`（ACP `session/set_mode` / Claude `control('set_permission_mode', { mode })`），零重启热生效；若第三方 ACP 返回 `-32601` 不支持活切（但 `effectiveMode` 属于其 `available_modes`），则安全 `hibernateSession(slot)`（保留 `cliSessionId`），下轮 `session/resume`/`load` 原会话 + 新 `modeId`。
        - Codex：安全 `hibernateSession(slot)`（保留原 `threadId`），下轮 `thread/resume` 携带新 `sandbox`、`approvalPolicy`、`approvalsReviewer`。
      - `slot.state === 'running'` 或 `this.pendingApprovals` 存在该 session 挂起审批卡：不中断当前 turn、不修改挂起审批卡，记录 `slot.pendingModeApply = effectiveMode`；在当前 turn 结束回到空闲瞬间自动执行上述 `setMode` / `hibernateSession`，返回 `mode_apply_timing: 'next_turn'`。
      - `slot.state === 'hibernated'`：直接返回 `mode_apply_timing: 'immediate'`，下次唤醒自动以 `ledger.cliSessionId` + 新 `effectiveMode` 恢复。
- **DSH 运行中切换与 `mode_apply_timing` 统一协议（消除 503 冲突与运行中 `scope.skills` 销毁风险）**：
  - 在 `packages/dsh-integration/src/policy/approval.ts` 中，每个 session 维护一个**每 turn 冻结的审批快照 `turnApproval`**（在 `turn/start` 时从最新 `config.approval` 抓取一份冻结快照；整个进行中的 turn 内所有 `review()` 读该冻结快照，确保**不会在轮次中途突变权限**，也不改动已发出的待决审批卡）。
  - 在 `packages/dsh-integration/src/agent-config.ts` 中新增与 `applyRevisionOnly`（第 79 行）对等的轻量 **`applyApprovalOnly(next)`** 路径：在 `index.ts:1388-1416` 对纯 `runtime_mode`（审批模式）变更豁免 `await scopes.whenIdle(next.agentId)` 时，**仅调用 `applyApprovalOnly(next)`** 原地更新 `config.approval` 与 `config.revision`（**严禁在运行中调用完整 `setConfiguration()`**，绝不销毁/重建 `scope.skills`，不重跑 `mountDelegation` 或 `setFeatures`）：
    - 若目标 Agent 当下处于空闲态：立即同步刷新 `ctx.permissionPresets` 与 `setApprovalPolicy(...)`（同时普通空闲路径调用 `setConfiguration()` 时也须同步刷新 `permissionPresets`，彻底修复 `ask → smart/full-auto` 活会话失效问题），返回 `mode_apply_timing: 'immediate'`；
    - 若目标 Agent 当下正在执行 turn：立即落盘并返回 200 成功 + `mode_apply_timing: 'next_turn'`（不触发 `waiting_idle` HTTP 503），在当前 turn 结束 / 下轮 `turn/start` 抓取新 `turnApproval` 时同步刷新 `ctx.permissionPresets` 与 `setApprovalPolicy(...)`。
  - 扩展 `ConfigurationOperations.result()`（`packages/personal-assistant/src/configuration.ts:116-123`）与 `agent.config.apply` 回执，透传可选 `mode_apply_timing: 'immediate' | 'next_turn'`。

### 决策 4：DSH `localFullAuto` 安全门禁后置 + DSH Global/PA `ask` 审批卡全链路闭合

- **DSH `localFullAuto` 精确安全门禁顺序（`packages/dsh-integration/src/policy/approval.ts`）**：
  1. PA 自主只读 / 写操作 `source_message_id` 校验与外部事件/无人值守拦截（既有第 323-339 行）；
  2. `propose_event_source`、`external_credential`、`dynamic_mcp`、`mcp__*` 的外部事件与无人值守 fail-closed 拦截（既有第 343-379 行）；
  3. `computer_use` 电脑控制审批（始终独立走审核/人工确认）；
  4. `thread_reply` 委派话题审核 & `send_message` / `send_user_message` 披露与对外审核（PA 走 `product_disclosure_gate`；非 PA Global 走非主人对外审核；因 `full-auto` 保持 `policy.enabled = true`，以上所有门禁全部正常工作）；
  5. **显式外部事件与无人值守本地工具守卫**：在进入 `localFullAuto` 前，强制检查 `if (this.isExternalEventTurn(agent))` → fail-closed 拒绝；若当前轮为 `unattended`（定时/心跳/主动筹划）且 `policy.unattendedFallback !== 'allow'` → 按既有无人值守规则交分类器/拒绝，**绝不借 `localFullAuto` 绕过外部事件禁写或无人值守保护**；
  6. 仅当以上 5 层全部通过后，对剩余常规本地工具（`bash`、`write`、`edit`、`apply_patch`、本地工作区工具）若 `policy.localFullAuto === true`，直接返回 `allow('local_full_auto')`。
  - 同步更新 `approval.attach()` 第 174 行：`if (config.approval.enabled || config.approval.localFullAuto || config.approval.dangerouslySkipPermissions) this.ctx.permissionPresets.set(agent.session, 'auto')`。
- **DSH Global / PA `ask`（手动确认）审批卡 4 段完整闭合**：
  1. **区分 PA 与非 PA Global 的精确主人直连交互判定 (`approval.ts:199`)**：仅当 `config.mode === 'global' && !policy.enabled`、非 `subagent`、非 `unattended`、非 `external_event` 时，按角色分别核验当轮宿主真实主人直连输入：
     - **PA (`config.personal`)**：通过 `this.sources.humanInputs(agent, { personal: true, participantInboxOnly: true })` 确认当轮存在 `input.sender?.is_owner === true && !input.pa_agent_id` 的实时参与输入（严格排除 `observer` 旁观与非主人消息）；
     - **非 PA Global (`!config.personal`)**：通过 `this.sources.humanInputs(agent, { personal: false })`（不传 `participantInboxOnly`，因非 PA Inbox 无 `delivery` / `is_owner` 字段），确认当轮实时 `inbox` 消费结果中存在 `input.sender?.type === 'user' && !input.pa_agent_id` 且 `input.sender.id` 匹配该 Agent 绑定主人身份（复用 `this.boundOwnerOf?.(agent)` / `binding.ownerId` / `binding.ownerRef`）的直连主人输入（严格排除非主人群聊/私聊与其他 Agent 消息）。
     - 满足上述任一主人直连条件时 `route()` 返回 `'interactive'`；纯非主人或旁观轮次仍走 `'return_to_agent'`（绝不向主人错发非主人触发的审批卡）。
  2. **放行 DSH Global/PA 主会话 `approval/request` (`dsh-integration/src/index.ts:756`)**：将第 756 行拦截条件细化为仅阻止 `subagent`、非主人交互轮次，以及 `config?.mode === 'global' && config.approval?.enabled !== false`；当 Global/PA 处于 `ask` 模式且命中上述主人直连交互判定时放行，并在调用 `waitForApproval(...)` 时显式透传 `isMainAgent: true`、`runtime: 'dsh'` 与 `runtimeDisplayName`。
  3. **扩展 `WorkerApprovals` (`packages/personal-assistant/src/worker-approvals.ts:90`)**：当 `request.isMainAgent` 为真时，读取 `agentCfg?.mainRuntime ?? 'dsh'`（不再强制回退为 `'codex'`），正确设置 `workerMeta.runtime = 'dsh'` 与 `isMainAgent: true`。
  4. **扩展共享契约与解码器 (`packages/product-contracts/src/chat.ts:81` & `chat-codec.ts:82`)**：将 `WorkerPermissionRequest.worker.runtime` 类型从 `Exclude<WorkerRuntime, 'dsh'>` 放宽为 `WorkerRuntime`（`decodeChatStream` 当 `worker.isMainAgent === true` 时允许 `runtime === 'dsh'`，仍拒绝非主会话的非法值）；Web `permission-card.tsx` 与 iOS `ChatPermissionPresentation.swift` 正确展示 DSH 主助手名称（如「Crewden 内置」或助手显示名）而非「Codex」。

### 决策 5：主人私聊时间线提示、跨端实时胶囊同步、PA 确认卡路由与前端 UX 基线

- **仅主人可见系统提示（无虚假“单人可见过滤”假设）**：
  - 写入条件：当 `PATCH /im/v1/agents/:agent_id` 或 PA 确认卡成功变更了 `effective_runtime_mode` 时，IM 仅查找主人与该助手**已存在的 1:1 私聊**（`findDirectChatId(owner, agent)`）；若尚未创建私聊则跳过写入（不凭空新建聊天，绝不写入群聊或他人私聊）。
  - 副效应隔离：写入 `messages` 时跳过 `relay_tasks` 入队（不唤醒 Agent、不进入其对话上下文/Inbox）、不递增主人未读数、不覆盖会话列表 `last_message_preview`（仅作为聊天内操作留痕分隔线）。
  - 防御性可见性门禁：在 `apps/im-server/src/message-records.ts` 与 `gateway-user-events.ts` 中对 `system_notice_json.kind === 'agent_permission_mode_changed'` 加显式 `viewerId === owner_user_id` 过滤兜底（确保历史交接或只读查看视图绝不向非主人泄露）。
  - 契约同步：在 `packages/product-contracts/src/im-chat-http.ts` 的 `chatSystemNoticeSchema` 中正式注册 `agent_permission_mode_changed` 字段并重生成 `NativeHTTPValidation.js`；前端 `system-notice.ts` / `message-bubble.tsx` 与 iOS `ChatMessageView.swift` 统一渲染为轻量灰色居中分隔提示。
- **跨端实时胶囊同步**：`PATCH /im/v1/agents/:id` 与节点 `runtime_default_modes` 生效后，经既有用户 WS 事件（`agent.config.updated` / `node.capabilities.updated`）携带最新 `runtime_mode` / `effective_runtime_mode` / `effective_runtime_mode_label` / `effective_runtime_mode_risk`，Web/Desktop 与 iOS 已打开的私聊页直接无刷新更新顶栏胶囊。
- **PA 全路径权限边界与确认卡路由（修复 `R1-C5`）**：
  - `agent_management(action="get"|"list")`、`agent_creation(action="options")`、`pa.profile`：自主只读（`D`），返回 `runtime_mode`、`effective_runtime_mode`、`effective_runtime_mode_risk` 与各引擎 `available_modes` / `default_mode`；PA 仅在主人私聊中向主人回报，不得在非主人群聊/会话中泄露主人助手的权限模式配置。
  - `agent_management(action="update")` + `crewden(action="request", operation="agent.update")`：在 `personal-agent-management.ts` 的 `managementNeedsApproval(profile, changes)` 中将 `'runtime_mode' in changes` 判定为**必须经主人确认卡批准**（`agent_management` 返回 `409 owner_approval_required` 引导改走 `crewden(action="request", operation="agent.update")`），并在 `pa-agent-operations.ts` 补齐 `runtime_mode` 字段标签、目标风险说明及共享助手（`team`/`project`）额外警示。
  - `agent_creation` / `crewden(action="request", operation="agent.create")`：若创建请求包含非空 `runtime_mode`，在 `pa-create-agent.ts` 中强制 `requiresConfirmation = true`（走主人确认卡 `C`），杜绝通过新建助手绕过升权确认。
  - `pa.update`（PA 自管）：严格沿用 `personal_permission_change_requires_owner`（`owner H`），**禁止 PA 修改自身 `runtime_mode`**（仅主人亲自在界面修改）。
  - 同步更新 `scripts/contract-inventory/pa-coverage.ts`（`commonProfile` 登记 `runtime_mode` 为 `agent.update C` / `agent.create C`，`pa.update` 与 `node.runtime_settings.update` 的 `runtime_default_modes` 登记为 `owner H`），确保 `pnpm inventory:contracts` 通过。

### 现有 UX 基线与增量布局契约（不另建独立 HTML 原型，原因：全部控件均为既有设计系统组件的增量扩展）

| 当前产品入口 | 现状画面与操作基线 | 本次增量布局与信息层级契约 | 下游验收投影 |
|---|---|---|---|
| Web/Desktop 私聊顶栏 (`message-pane-header.tsx`) | 左侧返回/头像/标题/签名/停用徽章；右侧依次为 `NodeChip`、`DirectConversationMenu`、任务/工件/配置图标按钮 | 在主人与助手 1:1 私聊中，于右侧操作区 `NodeChip` 旁置入紧凑单行 `AgentPermissionModePill`（图标 + 简短原生模式名，超宽截断 `max-width: 148px` + tooltip 全称）；移动端窄屏（`< 640px`）自动收窄为「风险图标 + 原生模式短名」置于标题副行，不挤压返回按钮与标题；非主人或群聊完全不渲染 | M1b `[reviewer]` / `[worker]` |
| Web/Desktop 权限审批卡 (`permission-card.tsx`) | 主体展示来源、动作、目标、倒计时；底部为主操作按钮组（允许一次 / 拒绝） | 仅在主人可见的待决审批卡主按钮组下方，新增一条极轻量次级分隔底栏：`当前模式：<引擎 · 模式> · 切换权限模式 ›`（低对比次级文字链接，绝不与「允许 / 拒绝」主按钮争抢视觉权重）；点击打开与顶栏共用的 `RuntimeModePicker` Popover | M1b `[reviewer]` / `[worker]` |
| 升权知情确认弹窗（新建共享组件） | 复用 `im-modal` / `settings` 既有确认对话框体系 | 仅在非 `elevated` → `elevated` 切换时弹出：标题写明目标助手名与原生模式名；正文 2 句讲清「仅作用于本助手本地工具审批」与「不绕过 PA/团队/凭据/电脑控制红线」；当助手 `collaboration_scope !== 'owner_only'` 时渲染暖琥珀色警示条提醒团队/项目成员消息风险；降权零确认 | M1b `[reviewer]` / `[worker]` |
| 节点引擎行 (`node-runtime-engine-row.tsx`) 与助手创建/编辑页 (`agent-create-page.tsx`, `agent-detail-page.tsx`) | 节点行仅对 `isCustom` 显示 ACP 模式徽标与编辑；创建/编辑页仅对 DSH 显示旧审批摘要 | 节点页全部已启用引擎行统一展示当前默认模式并支持行内选择默认模式（自定义 ACP 仍保留弹窗入口）；创建页与编辑页在模型选择下方统一呈现 `RuntimeModePicker`（「跟随引擎默认 · 当前生效: `<mode>`」+ 各原生模式项及简明说明），内置 DSH 仅呈现 3 档清晰选项 | M1b `[reviewer]` / `[worker]` |
| iOS 原生私聊与助手设置 (`ChatMessageView.swift`, `ChatPermissionPresentation.swift`, `AgentCreateView.swift`, `AgentConfigView.swift`) | 原生导航栏标题区 + `List` / `Form` 设置页 + 原生审批卡 | 遵循 iOS 原生 HIG 增量接入：私聊导航栏副标题/菜单区展示轻量模式胶囊（点击弹原生 `.sheet` 选择器）、审批卡底部次级按钮唤起同一 `.sheet`、创建/设置页统一列表项与升权原生 `.alert`（含共享助手警示） | M2 `[reviewer]` / `[worker]` |

## 接口与数据流

### 1. 共享契约结构 (`packages/product-contracts`)

```ts
export type RuntimeModeRiskTier = 'conservative' | 'balanced' | 'elevated';

export interface RuntimeModeOption {
  id: string;
  name?: string;
  description?: string;
  risk_tier?: RuntimeModeRiskTier;
}
```

- **`WorkerRuntimeCatalogItem` 扩展**：顶层新增 `available_modes?: RuntimeModeOption[]` 与 `default_mode?: string | null`（自定义 ACP 同时镜像 `acp.available_modes` / `acp.default_mode`）。
- **节点运行设置扩展**：`node.runtime_settings.update` / `PATCH /im/v1/nodes/:node_id/runtime-settings` / `desktopBridgeRequests.updateRuntimeSettings` 新增可选 `runtime_default_modes?: Record<string, string | null>`。
- **Agent Profile 与 IM HTTP 契约扩展**：
  - `agent_profiles` 新增可空列 `runtime_mode TEXT`；
  - `AgentProfile` / `GET /im/v1/agents/:id` / `GET /im/v1/agents` 返回 `runtime_mode: string | null`、`effective_runtime_mode: string | null`、`effective_runtime_mode_label?: string | null`、`effective_runtime_mode_risk?: RuntimeModeRiskTier | null`；
  - `POST /im/v1/agents` 与 `PATCH /im/v1/agents/:id` 接受 `runtime_mode?: string | null`，非法或本机版本不支持返回 `422 invalid_runtime_mode` / `422 unsupported_runtime_mode`；
  - `agent.config.apply` 回执及 `PATCH` 响应新增 `mode_apply_timing?: 'immediate' | 'next_turn'`；
  - `WorkerPermissionRequest.worker.runtime` 扩展为 `WorkerRuntime`（`isMainAgent: true` 时允许 `'dsh'`）；
  - `chatSystemNoticeSchema` 新增 `agent_permission_mode_changed` 变体，并重生成 `NativeHTTPValidation.js`。

### 2. 核心主流程时序（聊天内热切换权限模式）

```mermaid
sequenceDiagram
  autonumber
  participant Owner as Owner (Web / Desktop / iOS)
  participant IM as IM Server
  participant Node as Node (agent-configuration-service)
  participant RT as CliMainRuntime / DSH Partition
  participant CLI as Live Process (Agy / Claude / Codex / DSH)

  Owner->>IM: PATCH /im/v1/agents/:id { runtime_mode: "turbo", profile_version }
  IM->>IM: 校验 owner 身份、乐观锁与节点当前 available_modes
  IM->>Node: agent.config.apply (canonical config with runtime_mode)
  Node->>Node: 校验本机 CLI 支持并原子落盘 config.yaml（保留原 session/thread 映射）
  Node->>RT: registerAgent / applyApprovalOnly (纯 runtime_mode 变更豁免 whenIdle)
  alt 会话空闲且支持活切 (Agy / ACP / Claude / DSH)
    RT->>CLI: session/set_mode | set_permission_mode | 刷新 DSH approval+presets
    CLI-->>RT: OK (原 sessionId 完整保留)
    RT-->>Node: mode_apply_timing = "immediate"
  else 会话空闲但需 resume 生效 (Codex / 非热切 ACP)
    RT->>CLI: 优雅休眠子进程（保留 ledger.cliSessionId）
    RT-->>Node: mode_apply_timing = "immediate"
  else 会话运行中或有挂起审批卡 (pendingApprovals / activeTurn)
    RT->>RT: 冻结当前 turn 权限，标记 pendingModeApply，不中断、不放行旧卡
    RT-->>Node: mode_apply_timing = "next_turn"
  end
  Node-->>IM: apply ok + effective_runtime_mode + mode_apply_timing
  IM->>IM: 若主人 1:1 私聊已存在则写入 owner-only 系统提示（不入 relay、不增未读）
  IM-->>Owner: 200 OK + agent.config.updated WS 同步全端胶囊
```

### 3. 模型可见 Context 影响与设计（Agent Context Engineering）

- **Consumer**：主 PA（通过 `agent_management` / `agent_creation` / `crewden` 帮主人查看或按确认修改名下助手权限模式）与普通/全局 Agent（查阅随包 `nanoassistant-docs` 回答用户关于权限模式的提问）。
- **Context Lifecycle**：
  - **读取**：`agent_management(action="list"|"get")` 与 `pa.profile` 返回每个助手的 `runtime_mode`（`null` 表示继承引擎默认）、`effective_runtime_mode`（当前实际生效原生 ID）、`effective_runtime_mode_label`、`effective_runtime_mode_risk`；`agent_creation(action="options")` 返回所属节点各引擎的 `available_modes`（含 `id / name / description / risk_tier`）与 `default_mode`。
  - **修改与确认**：`agent_management(action="update")` 收到 `runtime_mode` 时由 `managementNeedsApproval` 返回 `409 owner_approval_required`，引导改走 `crewden(action="request", operation="agent.update")` 生成主人私聊确认卡；`agent_creation` 携带非空 `runtime_mode` 时强制走确认卡；`pa.update` 拒绝改 PA 自身 `runtime_mode`（`personal_permission_change_requires_owner`）。
  - **隐私隔离**：PA 仅可在主人私聊中告知主人名下助手的权限模式，不得在非主人群聊或对外回复中泄露权限模式细节。
- **模型可见输出样例（Before / After）**：
  - `agent_management(action="get", agent_id="a_refactor")` 返回片段：
    ```json
    {
      "agent_id": "a_refactor",
      "main_runtime": "antigravity",
      "runtime_mode": "turbo",
      "runtime_mode_inherited": false,
      "effective_runtime_mode": "turbo",
      "effective_runtime_mode_label": "turbo",
      "effective_runtime_mode_risk": "elevated"
    }
    ```
  - `agent_creation(action="options", node_id="n_mac")` 返回片段：
    ```json
    {
      "main_runtimes": [
        {
          "runtime": "dsh",
          "default_mode": "smart",
          "available_modes": [
            { "id": "ask", "name": "手动确认", "risk_tier": "conservative" },
            { "id": "smart", "name": "智能守护（推荐）", "risk_tier": "balanced" },
            { "id": "full-auto", "name": "本地全自动", "risk_tier": "elevated" }
          ]
        }
      ]
    }
    ```
  - 失败恢复样例：提交旧版 CLI 不支持的模式时返回 `{ "error": "unsupported_runtime_mode", "runtime": "claude", "requested_mode": "auto", "supported_modes": ["default", "acceptEdits", "bypassPermissions"] }`，使模型可直接向主人报出本机实际支持的原生选项而非盲目重试。
- **同步清单**：
  1. `packages/personal-assistant/assets/personal-skills/nano-agent-creation/SKILL.md`（修正 `action="options"` 中的 `available_modes` / `runtime_mode` 引导及非默认必确认规则）；
  2. `packages/personal-assistant/assets/personal-skills/nano-agent-management/SKILL.md`（说明查看 `effective_runtime_mode` 与修改 `runtime_mode` 须经 `crewden` 确认卡，以及不可自改 PA 权限）；
  3. `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md`（替换第 58–105 行“固定使用 Codex 审批策略且只读”与“外部 CLI 不可配权限”等过时表述）及 `skills-tools-memory.md`；
  4. `apps/im-server/src/pa-agent-operations.ts` 中的 `agentOperationGuide` 与工具 schema 描述。

## 五端对齐矩阵

| 平台 | 处置方式 | 具体落点与验证投影 |
|---|---|---|
| Web | `native-sync` | 统一 `RuntimeModePicker` 接入节点引擎行、自定义 ACP 弹窗、助手创建/编辑页；私聊顶栏 `AgentPermissionModePill`、审批卡底部快捷入口、升权确认弹窗（含共享助手警示）、仅主人可见时间线提示与 WS 实时刷新；Vitest 组件测试 + 真实浏览器验证 |
| Desktop (macOS) | `shared` | 复用 WebView 共享前端界面，并在 `desktop-local-wire.ts` / `local-admin.ts` 同步 `available_modes` / `default_mode` / `runtime_default_modes` 本地桥接透传 |
| Desktop (Windows) | `shared` | 同 Desktop (macOS)，复用 WebView 共享前端界面与 `desktop-local-wire.ts` 本地桥接透传 |
| iOS | `native-sync` | `AgentModels.swift`、`AgentCreateView.swift`、`AgentConfigView.swift`、`ChatMessageView.swift`、`ChatPermissionPresentation.swift` 与 `NativeHTTPValidation.js` 同步接入全引擎权限模式查看、创建/设置选择、私聊顶栏胶囊、审批卡快捷入口与升权确认；Swift XCTest 回归验证 |
| Node (macOS / Windows / Linux) | `native-sync` | `worker-models.ts`（含 `antigravity` 保留 ACP 模式与 Claude/Codex 能力探测）、`configuration.ts`（`runtime_default_modes` + `runtime_mode`）、`cli-main-runtime.ts`、`drivers.ts`、`acp-driver.ts`、`worker-approvals.ts` 与 `dsh-integration/src/policy/approval.ts` / `index.ts` 全三系统统一实现与验证 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Group 1：核心代码、契约与 Context 审查 | 全引擎 `available_modes`/`runtime_default_modes`/`runtime_mode` 契约闭合、同引擎零上下文丢失（ACP/Claude/Codex/DSH）、DSH `localFullAuto` 门禁顺序、DSH Global/PA `ask` 审批卡 4 段闭环、`lockApproval` 替换与指纹兼容、PA `pa-coverage.ts` 与随包内置 Skill 准确性及 canonical delta 校对 | `change-code-review`（含 `corrected-delta`）+ `agent-context-review`（实施模式） | 全量 diff 审查；Node/DSH/CLI/PA/IM 自动化测试套件、`pnpm inventory:contracts` 与 `sync-builtin-skills.test.ts`；读取实际出站 `requests.jsonl`、加载后的随包 Skill 正文及代表性真实模型 PA 问答/代管验证（若测试机无真实 LLM 凭据，按规则对真实模型部分标 `Blocked (Inconclusive)` 绝不降级） |
| Group 2：前端体验与端到端产品旅程审查 | 建助手可见性、节点全引擎默认模式统一体验、私聊顶栏胶囊（桌面+窄屏）与风险色、审批卡底部就地切换、升权确认与共享助手警示、运行中切换延后提示与不放行旧卡、非主人隐藏、跨端 WS 刷新与 iOS 原生同步 | `frontend-experience-review` + `product-journey-review` | 隔离栈（`./scripts/e2e-up.sh --profile daily`）实跑完整用户旅程并检查桌面/移动端视口真实画面；同步核对 `scripts/ci_change_scope.py` `JOURNEYS`（`agent_creation`、`agent_settings`）的 Web 与 iOS 覆盖及 CI `Mini iOS` 模拟器测试结果 |

**关键旅程录屏**: 录制 1 段紧凑关键旅程录屏（Web / Desktop 桌面视口，覆盖：新建助手看到清晰权限模式 → 私聊顶栏胶囊查看 → 审批卡底部一键切至高放行模式并确认 → 时间线留痕且继续同上下文对话 → 一键零确认降回保守模式），随最终交付交给 owner；iOS 原生端若无本机 macOS 模拟器条件，以 CI `Mini iOS` 模拟器测试与 Swift 单元测试证据替代并明确说明。

## 契约层增量 (delta-spec)

- **`docs/specs/gateway/tool-approval.md`**：
  - `MODIFIED` `Requirement: Auto默认采用Codex规则且可配置为CC或DSH规则`：声明面向产品的 DSH 三档权限模式（`ask` 手动确认 / `smart` 智能守护（推荐，底层沿用多人多助手定制审核内核）/ `full-auto` 本地全自动）；屏蔽 `cc` 选项与日常 `dsh` 选项（仅保留历史本地 YAML 兼容读取）；补充 `localFullAuto` 严守全部产品级安全门禁（外部事件禁写、无人值守、凭据/动态 MCP、`computer_use`、`thread_reply`、`send_message` 披露审核）之后才放行常规本地工具。
  - `MODIFIED` Global 主会话审批升级与熔断条款：明确 DSH Global/PA 在「手动确认（`ask`）」且有人值守主人直连交互轮次下经主人私聊审批卡单次授权（严格隔离纯非主人群聊/PA 旁观/外部事件/无人值守）；**保留不变量**：子 Agent 统一 `approval=never`、`computer_use` 独立审批边界、非主人 `thread_reply` 与 `auto` 轮次不降级。
- **`docs/specs/gateway/agent-capabilities.md`**：
  - `MODIFIED` 节点引擎目录与在线热更新条款：将 `available_modes`（含 `risk_tier`）与 `default_mode` 扩展至全部引擎（DSH / Codex / Claude Code / Antigravity / 自定义 ACP），支持节点级 `runtime_default_modes` 在线热更新并自动同步至跟随默认的 Agent。
  - `MODIFIED` 外部主运行引擎创建与热切换条款：允许全引擎配置合法 `runtime_mode`（仅拒绝已废弃/非法 `approval_mode` 与本机不支持的 `unsupported_runtime_mode`）；规定同引擎切换 `runtime_mode` 严格复用原 session/thread 保留上下文、运行中不中断不放行旧卡并下一轮生效、跨引擎切换强制重置为目标引擎默认安全模式。
- **`docs/specs/im/agents-nodes.md`**：
  - `MODIFIED` `Requirement: 产品侧锁定审批策略并保留已有配置`：替换为「节点引擎默认模式与逐 Agent 独立权限模式统一管理」——解除只读锁定，统一内置引擎、外部 CLI 与自定义 ACP 的模式选择器体验；外部引擎直出原生名，内置 DSH 展示三档产品名并屏蔽 `auto-cc` 与日常 `auto-dsh`；保留对存量配置向后兼容读取。
- **`docs/specs/im/web-chat-ux.md`**：
  - `ADDED` `Requirement: 助手私聊权限模式可见胶囊、审批卡快捷切换与时间线留痕`：定义主人私聊顶栏常驻权限胶囊（桌面与窄屏布局及风险分级视觉态）、审批卡底部次级切换入口、升权知情确认（含共享助手警示）、降权零确认、仅主人可见时间线提示、跨端 WS 实时同步及非主人完全隐藏。
- **`docs/specs/im/ios-client.md`**：
  - `ADDED` `Requirement: iOS 原生同步全引擎权限模式配置、私聊胶囊与审批卡快捷切换`：对齐助手创建/设置页、私聊顶栏胶囊/Sheet、审批卡快捷入口、升权 Alert 与非主人隐藏。
- **`docs/specs/im/personal-agent.md`**：
  - `MODIFIED` 主 PA 聊天管理名下独立 Agent 条款：允许 PA 自主只读查询名下助手生效权限模式（禁止向非主人泄露）；经 PA 创建含非默认模式或修改名下助手 `runtime_mode` 须经主人明确交办与确认卡批准（`C`）；禁止 PA 修改自身 `runtime_mode`（`H`）。

## 风险与回退

- **风险 1：第三方自定义 ACP 或旧版 CLI 不支持活切 `session/set_mode` 或某原生模式**
  - **缓解**：目录探测阶段优先过滤本机不支持的模式；保存校验拦截并返回 `422 unsupported_runtime_mode`；活切遇到 `-32601` 时安全休眠保留 `cliSessionId` 由下轮 `session/resume`/`load` 生效。
- **风险 2：DSH `localFullAuto` 误放过外部事件、无人值守或跨人消息**
  - **缓解**：严格后置在 5 层产品级安全门禁之后，并保持 `policy.enabled = true`，补齐逐项红线单测。
- **风险 3：存量节点配置与配置指纹兼容**
  - **缓解**：`runtime_mode` 默认 `NULL` 且为空时不进入指纹哈希；旧 `approval_mode` 与 `acp.mode` 平滑兼容；回退只需回滚代码，可空新增列与未识别键会被旧版本安全忽略。

## 一次性部署迁移

无。`agent_profiles.runtime_mode` 为可空新增列（IM 启动幂等补列）；节点 `gateway.runtime_default_modes` 为可选新增字段；存量 `approval_mode` 与 `acp.mode` 均原地向后兼容。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM + Node 联调栈（含 Web 前端） | `./scripts/e2e-down.sh`（在目标 worktree 根目录执行） | `./scripts/e2e-up.sh --profile daily`（隔离端口、DB、config 与 workspace） | 检查 `.e2e-daily.json` 输出的 IM HTTP `/healthz` 返回 `200` 且 Node 在线 |

**Review 驱动方式**：
- 自动化与契约检查：`pnpm build && pnpm typecheck && pnpm run check:client-contracts && pnpm inventory:contracts` + 针对性 Vitest（`packages/product-contracts`、`packages/cli-runtime`、`packages/dsh-integration`、`packages/personal-assistant`、`apps/node`、`apps/im-server`、`src/IM/frontend`）+ Pytest 架构/测试规模契约 + `check_platform_parity.py`（核验 `JOURNEYS` 中 `agent_creation`/`agent_settings` 的 Web 与 iOS 覆盖）。
- 前端与产品旅程实测：在隔离栈真实浏览器中走通建助手、节点引擎默认设置、私聊胶囊（桌面与窄屏）、审批卡切换、同上下文续聊、运行中切换与安全红线；iOS 端在 macOS / CI `Mini iOS` 跑 Swift 编译与 XCTest。
- 真实模型 Context 验证：需在具备有效 LLM API 凭据的环境（检查 `python3 scripts/dev_host.py check`）运行代表性真实模型 PA 问答与代管确认旅程；若当前执行机无真实 LLM API 凭据（如本 Windows 开发机 `configured: false`），则诚实记录为 `Blocked (Inconclusive)` 待凭据环境复核或由 owner 明确授权 `User-Waived`，绝不以单测/桩替代。

**验收前置**：
- 隔离栈与浏览器体验验证：依赖本仓 `./scripts/e2e-up.sh --profile daily` 与受控桩 CLI 驱动，无外网付费账号前置。
- 真实模型 Context 实测：需要有效 LLM API 凭据（通过 `dev_host.py check` 核实；当前开发机未配置，需在带凭据环境补验或由 owner 授权豁免）。
- iOS 真机/模拟器编译与测试：依赖 macOS Xcode 或 GitHub CI `Mini iOS`。

## Milestones

> 拆分依据：按真实可独立验证与无冲突能力边界拆分为 M1a（核心契约、Node/DSH/CLI/IM 运行时与 PA/Skill 底座）、M1b（Web/Desktop 统一前端体验与隔离栈旅程验证）与 M2（iOS 原生端同步、Canonical Spec 归并与五端闭环），避免单步跨越 8 个子系统导致回归与评审负载失控。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1a | 全引擎统一权限模式契约、Node/DSH/CLI 热切、IM 服务端与 PA/Skill 底座 | 无 | G1 | `packages/product-contracts/`、`packages/cli-runtime/`、`packages/dsh-integration/`、`packages/personal-assistant/`、`apps/node/`、`apps/im-server/`、`scripts/contract-inventory/pa-coverage.ts` | **[reviewer]** 1. 全引擎（DSH/Codex/Claude/Antigravity/自定义 ACP）均统一上报 `available_modes`（含 `risk_tier`）与 `default_mode`，支持节点级 `runtime_default_modes` 在线更新并热传播至跟随默认的助手；2. 单 Agent `runtime_mode` 独立生效且历史 `approval_mode`（`codex`/`cc`/`dsh`）与指纹平滑兼容；3. 同引擎空闲热切与运行中延后切换（含 DSH 每 turn 冻结快照）100% 保留原会话/线程上下文、不中断当前轮、不放行旧审批卡且返回正确 `mode_apply_timing`；4. 跨引擎切换强制重置为目标默认安全模式；5. DSH `localFullAuto` 严守 5 层产品安全红线，DSH Global/PA 在 `ask` 下仅对主人直连交互轮次发私聊审批卡（正确标为 DSH）；6. 主人 1:1 私聊 `agent_permission_mode_changed` 通知不入 relay、不增未读、非主人不可见；7. PA `agent_management` 只读可见、修改与带非默认模式创建强制走 `crewden` 确认卡、`pa.update` 禁改自身模式。<br>**[worker]** 覆盖上述全部契约、驱动热切（ACP/Claude/Codex）、DSH 安全红线与 Global `ask` 审批卡、节点默认热传播、IM 锁解除与 PA 权限的单测/集成测试通过；`pnpm build`、`pnpm typecheck`、`pnpm run check:client-contracts`、`pnpm inventory:contracts` 与 `sync-builtin-skills.test.ts` 全通过。 |
| M1b | Web / Desktop 全流程统一权限模式体验与隔离栈旅程验证 | M1a | G2 | `src/IM/frontend/src/features/settings/{nodes,agents}/`、`src/IM/frontend/src/features/chat/` | **[reviewer]** 1. 节点引擎页全部引擎行统一支持查看与修改默认模式；2. 建助手与设置页统一呈现 `RuntimeModePicker`（外部引擎直出原生名与说明，DSH 仅呈现「手动确认 / 智能守护（推荐）/ 本地全自动」并屏蔽 `auto-cc` 与 `auto-dsh`，跟随默认明示当前生效值）；3. 主人私聊顶栏（桌面+窄屏）常驻 `AgentPermissionModePill`（按风险分级视觉态）与跨端 WS 实时同步；4. 审批卡底部次级入口可就地切换；5. 升权弹出知情确认（共享助手附额外警示）、降权零确认、时间线留痕、非主人完全隐藏；6. 完成隔离栈关键旅程实测与 1 段桌面关键旅程录屏。<br>**[worker]** 新增/更新前端组件与集成 Vitest 全通过，前端 `tsc -b` 与构建通过，保存真实视口截图与关键旅程录屏定位。 |
| M2 | iOS 原生端同步、Canonical Spec 归并与五端验收闭环 | M1a | G2 | `src/IM/ios/`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`、`docs/specs/{gateway,im}/` | **[reviewer]** iOS 原生端在助手创建页、助手设置页、私聊顶栏权限胶囊/Sheet、审批卡快捷切换与升权 Alert 上与 Web/Desktop 保持语义与安全边界一致（非主人隐藏、共享助手警示、多端同步）；canonical specs 与实现完全对齐。<br>**[worker]** `NativeHTTPValidation.js` 与 iOS Swift 单元测试更新覆盖新字段与状态（经 macOS / CI `Mini iOS` 通过）；`docs_check.py`、`check_platform_parity.py`（覆盖 `JOURNEYS`）、`check_source_size.py` 与 `change_unit_ids.py check` 全部通过。 |
