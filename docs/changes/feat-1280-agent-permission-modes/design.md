# feat-1280: 逐 Agent 统一的引擎原生权限模式可见、可切换与无损上下文延续 — 技术方案

> 对齐: [spec.md](spec.md) v1

## Changelog

## 现状分析

### 涉及范围

- **共享契约与校验生成** (`packages/product-contracts/src/`、`scripts/generate-client-contracts.ts`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`)：定义引擎能力目录 (`worker-runtimes.ts`)、Agent 配置规范化与摘要 (`configuration.ts`)、IM HTTP 控制目录 (`im-control-catalog.ts`)、节点配置 RPC (`configuration-rpc.ts` / `node-rpc.ts`) 与系统提示类型。
- **节点配置与引擎目录探测** (`apps/node/src/`：`worker-models.ts`、`worker-catalog-service.ts`、`configuration.ts`、`capabilities.ts`、`capability-requests.ts`、`agent-configuration-service.ts`、`local-admin.ts`)：探测本机外部 CLI / 自定义 ACP 能力与可选模式、校验并持久化 Agent 与节点配置、将更新推送到 DSH 分区与 `CliMainRuntime`。
- **外部 CLI / ACP 运行时** (`packages/cli-runtime/src/`：`drivers/drivers.ts`、`drivers/acp-driver.ts`、`drivers/acp-driver-helpers.ts`、`runtime/cli-main-runtime.ts`)：当前将 Codex 写死 `workspace-write + on-request + auto_review`，Claude Code 写死 `--permission-mode auto` + `set_permission_mode('auto')`，Antigravity 写死 ACP `mode: 'auto'`，自定义 ACP 仅读取节点级 `acpLaunch.mode`；`CliMainRuntime.registerAgent` 仅检查 `model`/`reasoningEffort`/`revision` 变化且尚未对 `runtimeMode` 提供同会话热切。
- **内置 DSH 审批与安全门禁** (`packages/dsh-integration/src/`：`policy/approval.ts`、`policy/codex.ts`、`policy/codex-context.ts`、`index.ts`)：当前 `dangerouslySkipPermissions` 判断排在 `propose_event_source`、`external_credential`、`dynamic_mcp`、`mcp__*`、`thread_reply` 与非 PA `send_message` 审核之前；且 `route()` 对 `config.mode === 'global'` 一律返回 `'return_to_agent'`，导致 Global / PA 关闭自动审批后无法向主人发私聊审批卡。
- **IM 服务端与 PA 管理** (`apps/im-server/src/`：`schema.sql`、`control.ts`、`control-routes.ts`、`agent-creation.ts`、`agent-settings.ts`、`configuration-input.ts`、`configuration-records.ts`、`pa-agent-management.ts`、`agent-deletion.ts`、`scripts/contract-inventory/pa-coverage.ts`)：持久化 Agent 配置、处理跨引擎重置、输出仅主人可见系统通知、约束 PA 代管边界。
- **随包内置 Skill** (`packages/personal-assistant/assets/personal-skills/nano-agent-creation/SKILL.md`、`nano-agent-management/SKILL.md`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/`)：同步说明全引擎权限模式含义与 PA 代管边界。
- **Web / Desktop 共享前端** (`src/IM/frontend/src/features/settings/nodes/custom-acp-mode-controls.tsx`、`custom-acp-worker-modal.tsx`、`features/settings/agents/{agent-create-page,agent-detail-page,agent-behavior-fields,agent-draft-fields,agent-settings-comparison}.tsx`、`features/chat/components/{message-pane-header,permission-card,system-notice}.tsx`、`features/chat/chat-api.ts`)。
- **iOS 原生端** (`src/IM/ios/NanoIM/Features/Agents/{AgentModels,AgentCreateView,AgentConfigView,AgentCapabilityQueueStore}.swift`、`Features/Chat/{ChatMessageView,ChatPermissionPresentation,ChatModels}.swift`)。

### 既有约束

- **架构红线 (`AGENTS.md` / `SPEC.md`)**：PA / Channels / IM 禁止 import DSH；外部 CLI / ACP 主运行引擎仅由零 DSH 依赖的 `packages/cli-runtime` 承载；`apps/node` 仅经公开 exports 与 stdio RPC 通信。
- **产品安全红线 (`docs/specs/gateway/tool-approval.md` / `personal-agent.md`)**：PA 入站防注入、出站披露审核（`guardrail-review.ts` / `personal-security.ts`）、外部事件轮次禁写、受保护凭据与动态 MCP 无人值守 fail-closed、`computer_use` 电脑控制审批均必须独立生效，绝不因工具权限放宽而被跳过。
- **同引擎上下文延续**：同 Harness 内修改权限模式严禁清除 `cliSessionId`、严禁新建 session 或触发跨引擎 `handoff` 摘要。
- **多端对齐与契约登记**：所有共享 HTTP/WS 契约变动须同步重生成 `NativeHTTPValidation.js`；PA 字段权限须在 `scripts/contract-inventory/pa-coverage.ts` 登记并通过 `pnpm inventory:contracts`；生产源码新文件不超过 800 行，新测试文件不超过 400 行。
- **向后兼容**：存量 `config.yaml` 与 IM 数据库中旧 `approval_mode`（`codex`/`cc`/`dsh`）与旧自定义 ACP 节点 `acp.mode` 升级后必须平滑加载不报错。

### 可复用能力

- **`probeAcpV1Models()` (`apps/node/src/worker-models.ts`)**：**直接复用并扩展**。它已经对 `antigravity` 和自定义 ACP 执行零 Token ACP v1 握手并提取 `available_modes` 与 `default_mode`；当前仅因 `probeAntigravityModels()` 第 1023 行丢弃了这两个字段导致 `antigravity` 看不到模式列表，只需停止丢弃并提升到 `WorkerRuntimeCatalogItem` 顶层即可。
- **`CustomAcpModeOption` & `custom-acp-mode-controls.tsx`**：**演进升级为全引擎通用组件**。已有 `id / name / description` 结构、实时上报标注、`当前默认: ...` 徽标与未上报模式降级态，直接抽象为 `RuntimeModeOption` 与 `RuntimeModePicker` 供节点弹窗、助手创建/编辑页与聊天 Popover 共享。
- **既有配置同步与乐观锁通道 (`PATCH /im/v1/agents/:agent_id` → `agent.config.apply`)**：**直接复用**。聊天内权限胶囊与设置页均走同一条权威配置写入链（带 `profile_version` 乐观锁与节点应用回执），不另起旁路状态源。
- **外部 CLI 活进程控制通道 (`acp-driver.ts` 的 `session/set_mode`、`drivers.ts` Claude 的 `control('set_permission_mode', ...)`)**：**直接复用并暴露为 controller 方法**，实现零重启、零上下文损失的空闲热切换。
- **既有系统通知投影 (`messages.system_notice_json`) 与单人可见过滤**：复用既有聊天时间线轻量系统消息渲染机制，呈现仅主人可见的「权限模式已切换（上下文已保留）」提示。

### 相关历史

- `feat-1244` / `feat-1255`（本地自定义 ACP v1 与运行模式探测）：建立了 ACP `available_modes` / `default_mode` 探针和节点侧编辑弹窗，本单将其提升为全引擎一等公民并下沉到单 Agent 覆盖。
- `feat-1259`（设置体验连续性）与 `feat-1274`（PA 操作能力对齐）：确立了设置保存并发队列、创建页无缝恢复与 `pa-coverage.ts` 字段级权限清点基线。
- `bugfix-1275`（旧配置失效档位安全降级启动）：确立了旧字段失效时安全降级、不阻塞节点初始化的兼容性纪律。

## 架构总览

改动沿「引擎能力目录 → 单 Agent 权威配置 → 运行时无损热切换 → 五端一致透明呈现」四段闭合：

```mermaid
flowchart LR
  subgraph Node["Node (apps/node)"]
    Probe["WorkerModelCatalogManager\n(ACP live probe + Codex/Claude/DSH modes)"]
    Cfg["NodeConfiguration\n(node default + per-agent runtime_mode)"]
    DshPart["DSH Partition\n(policy/approval.ts)"]
    CliRt["CliMainRuntime\n(Codex / Claude / Agy / Custom ACP)"]
  end

  subgraph IM["IM Server (apps/im-server)"]
    Cat["Node Capabilities Cache\n(available_modes + default_mode)"]
    Prof["agent_profiles\n(runtime_mode + legacy approval_mode)"]
    ChatNotice["Owner-only System Notice\n(agent_permission_mode_changed)"]
  end

  subgraph Clients["Clients (Web / Desktop / iOS)"]
    NodeUI["Node Engine Modal\n(Engine Default Mode)"]
    AgentUI["Agent Create & Settings\n(RuntimeModePicker)"]
    ChatUI["Owner DM Pill & Approval Card\n(Live Mode + Quick Switch)"]
  end

  Probe --> Cat
  Cat --> NodeUI
  Cat --> AgentUI
  Cat --> ChatUI
  AgentUI -->|"PATCH /im/v1/agents/:id"| Prof
  ChatUI -->|"PATCH /im/v1/agents/:id"| Prof
  Prof -->|"agent.config.apply"| Cfg
  Cfg --> DshPart
  Cfg --> CliRt
  Prof -->|"on apply success"| ChatNotice
  ChatNotice --> ChatUI
```

**Before vs After**：
- **Before**：普通 ACP 仅在节点弹窗配 `acp.mode`；内置 CLI（Codex/Claude/Antigravity）写死在驱动源码里且不可见；DSH 单独使用 `approval_mode`（暴露 `codex`/`cc` 研发代号）且 Global/PA 无法在手动确认下发审批卡；聊天界面无任何权限可见锚点。
- **After**：全部引擎统一在 `WorkerRuntimeCatalogItem` 暴露 `available_modes` / `default_mode`；节点侧管理“引擎默认模式”，每个 Agent 独立持有 `runtime_mode`；同引擎切换复用原 session/thread 热切或下一轮生效；全端（创建页、设置页、私聊顶栏胶囊、审批卡底部）共用同一套模式呈现与切换体验；产品安全红线始终独立于工具权限模式生效。

## 关键决策

### 决策 1：将 `available_modes` / `default_mode` 提升为全引擎一等公民，外部引擎直出原生名、DSH 收口为三档产品名

- **理由**：外部 CLI 用户依赖上游建立的信任心智（如 `agy` 的 `ask`/`auto`/`turbo`，Claude Code 的 `default`/`acceptEdits`/`auto`/`bypassPermissions`，Codex 的原生 `approvalPolicy` + `sandbox` 组合，自定义 ACP 的实时上报模式）；而 DSH 是 Crewden 自研原生引擎，其原 `codex` 规则实际深度融合了 Crewden 多人/PA 委托/话题委派/`ROLE.md` 保护，重塑为「手动确认 (`ask`) / 智能守护（推荐）(`smart`) / 本地全自动 (`full-auto`)」并屏蔽已停止维护的 `cc` 与弱单 Agent 规则 `dsh`，既消除了内部代号困惑又防止用户误切降级。
- **各引擎统一模式目录定义**：
  - **`dsh`**（Crewden 内置引擎）：
    - `ask`（展示名：`手动确认` / `Ask before actions`，`risk_tier: 'conservative'`）
    - `smart`（展示名：`智能守护（推荐）` / `Smart Guard (Recommended)`，`risk_tier: 'balanced'`，默认）——说明明确体现专为多助手与团队协作设计，结合真人身份、PA 委托关系与角色约定自动把关并放行工作区常规文件修改
    - `full-auto`（展示名：`本地全自动` / `Workspace Full-Auto`，`risk_tier: 'elevated'`）——仅放行常规本地工具，明示 PA 入站/出站审核、团队边界、凭据与电脑控制保护独立生效
  - **`antigravity` & 自定义 `acp:<slug>`**：
    - 统一由 `probeAcpV1Models()` 实时采集引擎上报的 `available_modes` 与 `default_mode`；对 `antigravity` 默认选中引擎上报的 `auto`（若不存在则跟随 `default_mode`），并对常见原生 ID 附加保守/常规/高放行 `risk_tier` 推断（如 `ask`/`safe`/`plan`/`read-only` → `conservative`，`turbo`/`yolo`/`bypass`/`full-auto`/`unrestricted` → `elevated`，其余 → `balanced`）及内置中文人话兜底说明（优先使用引擎上报的 `description`）。
    - 自定义 ACP 节点配置 `acp.mode` 继续有效，语义明确为该引擎的 `default_mode` 覆盖；未上报任何 `available_modes` 的自定义 ACP 返回空数组，UI 诚实显示沿用引擎自身默认。
  - **`claude`**（Claude Code 原生 `--permission-mode`）：
    - `default`（`conservative`：写入文件与执行命令前均需你确认）
    - `acceptEdits`（`balanced`：工作区内文件编辑自动放行，执行命令前仍需确认）
    - `auto`（`balanced`，默认：由 Claude Code 原生 Auto 模式智能判断，高风险操作再确认）
    - `bypassPermissions`（`elevated`：跳过 Claude Code 内部工具权限审批，高权限直通）
  - **`codex`**（Codex 原生 `approvalPolicy` × `sandbox` 清晰组合，标题直写 Codex 原词）：
    - `read-only`（展示名：`read-only · on-request`，`conservative`：`sandbox=read-only, approvalPolicy=on-request`）
    - `on-request`（展示名：`workspace-write · on-request`，`conservative`：`sandbox=workspace-write, approvalPolicy=on-request`，关 `auto_review`）
    - `auto-review`（展示名：`workspace-write · auto_review`，`balanced`，默认：`sandbox=workspace-write, approvalPolicy=on-request, approvalsReviewer=auto_review`，完全兼容现状）
    - `workspace-full-auto`（展示名：`workspace-write · never`，`elevated`：`sandbox=workspace-write, approvalPolicy=never`）
    - `danger-full-access`（展示名：`danger-full-access · never`，`elevated`：`sandbox=danger-full-access, approvalPolicy=never`）
- **拒绝备选**：把所有外部 CLI 抽象成 Crewden 自造三档名称（会被熟悉 CLI 的用户质疑黑箱不透明，且无法兼容自定义 ACP 任意模式）；为 Codex 单独在设置页和聊天胶囊里做两套双下拉交互（破坏跨引擎和 iOS 端交互统一性）。
- **风险**：旧版 Claude/Codex CLI 若不支持某个新增模式（如旧版 Claude 不支持 `auto`），由节点 `agent.config.apply` 或活切探测返回结构化错误 `unsupported_runtime_mode`，前端诚实提示不假装成功。

### 决策 2：Agent Profile 新增统一字段 `runtime_mode: string | null`，节点级仅保留“引擎默认模式”语义，平滑兼容历史 `approval_mode`

- **理由**：每个 Agent 独立持有 `runtime_mode`（`null` 表示跟随所属电脑该引擎的 `default_mode`），天然支持同一电脑上同引擎多助手各自不同模式，且与 `default_model` / `reasoning_effort` 的继承模型完全同构。
- **向后兼容映射规则**：
  - 存量数据库行与 `config.yaml` 中旧 `approval_mode` 字段保持可读不删列；对 `main_runtime === 'dsh'` 且 `runtime_mode == null` 的旧 Agent：
    - 若节点/Agent 显式有旧 `approval_mode: 'cc'` 或节点 YAML 有 `auto_mode.rules: 'dsh'` / `'cc'`：节点启动时平滑承接原有规则运行不报错，UI 侧将其呈现为「跟随节点配置（当前生效：历史兼容模式）」并提示切换至推荐的「智能守护」，一旦用户在 UI 显式保存 `runtime_mode`（`ask` / `smart` / `full-auto`），即切入新体系并清空旧 `approval_mode`。
    - 历史 `approval_mode: 'codex'` 或 `null`（且节点默认 `codex`）无缝对应 `smart`（「智能守护（推荐）」）。
  - 跨引擎切换（`prev.main_runtime !== next.main_runtime`）时，服务端与前端自动将 `runtime_mode` 归零为 `null`（重置为目标引擎默认安全模式），拒绝把原引擎的高放行 `runtime_mode` 隐式透传到目标引擎。
- **拒绝备选**：复用旧字段名 `approval_mode` 承载所有引擎模式（`approval_mode` 在既有测试、PA 契约和历史哈希中强绑定 `'cc' | 'codex' | null` 且外部引擎提交非空会返回 `422 unsupported_for_main_runtime`，强复用会污染历史兼容逻辑）。

### 决策 3：同引擎切换严守“零上下文重建”，区分空闲热切与运行中延后生效

- **理由**：用户核心诉求是获得“像自己在 CLI 终端原生切模式一样”的丝滑体验，切换权限模式绝不能丢掉聊了几十轮的上下文，也不能强杀正在执行的任务或黑箱自动放行旧审批卡。
- **各引擎热切换机制**：
  - **ACP (`antigravity` & 自定义 `acp:<slug>`)**：`runAcpV1Worker()` 返回的 controller 新增 `setMode(modeId: string): Promise<void>`，直接发送 JSON-RPC `session/set_mode({ sessionId, modeId })`。若某第三方 ACP 不支持热切（返回 `-32601` 或模式错误），且在已知支持列表中，则在空闲态安全关闭子进程（**保留 `ledger.cliSessionId`**）让下一轮以 `session/resume` / `session/load` + 新 `modeId` 恢复原上下文。
  - **Claude Code**：`claude()` driver 返回的 controller 新增 `setMode(modeId: string): Promise<void>`，直接发送 `control('set_permission_mode', { mode: modeId })`；休眠或重启恢复时以 `--resume <sessionId> --permission-mode <modeId>` 启动。
  - **Codex (`app-server`)**：空闲态热切时关闭旧子进程但**严格保留 `ledger.cliSessionId`（即原 `threadId`）**，下一轮以 `thread/resume` 传入新的 `sandbox`、`approvalPolicy` 与 `approvalsReviewer`，完整延续原线程上下文（若上游 `codex app-server` 支持 `turn/start` 覆写则同步支持，不依赖实验私有字段）。
  - **DSH**：`NanoApproval` 每次 `review()` 实时读取最新 `config.approval`，`attach()` 同步刷新 `permissionPresets` / `setApprovalPolicy`，零 session 重建。
- **运行中并发处理**：
  - 若 `CliMainRuntime` 某 session 处于 `running`（或存在挂起审批卡）：仅更新内存 `config` 并标记 `slot.pendingModeApply = effectiveMode`（不调用 `stop()`、不修改 `pendingPermissions`、不清空 `cliSessionId`），在当前 turn 结束进入 `idle_warm` 时自动执行 `setMode()` / 下一轮生效；`agent.config.apply` 回执返回 `mode_apply_timing: 'immediate' | 'next_turn'`，供前端精确提示用户。
- **拒绝备选**：复用 `modelChanged` 清除 `cliSessionId` 或触发跨引擎 `handoff`（直接违反用户“不重建上下文”核心底线）。

### 决策 4：收紧 DSH `full-auto` 安全门禁顺序，并补齐 Global / PA 在 `ask` 模式下的主人私聊审批卡闭环

- **理由**：实查 `packages/dsh-integration/src/policy/approval.ts` 发现两个阻断商用落地的缺陷：
  1. 原第 340 行 `if (policy.dangerouslySkipPermissions && exec.name !== 'computer_use') return allow('explicit_skip')` 排在产品级安全门禁之前，会误绕过外部事件禁写、受保护凭据/动态 MCP 无人值守拦截、`thread_reply` 审核与非 PA `send_message` 审核；
  2. 原第 199 行 `route()` 对 `config.mode === 'global'` 一律返回 `'return_to_agent'`，导致 DSH Global / PA 切到「手动确认」后所有写工具直接拒绝卡死而非弹审批卡。
- **方案**：
  1. 在 `approval.ts` 中新增显式字段 `policy.localFullAuto`（当 DSH `runtime_mode === 'full-auto'` 时开启），**严格置于全部产品级安全门禁之后**（PA 授权/外部事件拦截 → `propose_event_source` / `external_credential` / `dynamic_mcp` / `mcp__*` 边界 → `computer_use` 审批 → `thread_reply` 审核 → `send_message` 披露/对外审核 全部走完之后，仅对剩余常规本地工具如 `bash` / `write` / `edit` / `apply_patch` 放行），保留历史内部评测专用 `dangerouslySkipPermissions` 行为不变以防破坏既有评测套件。
  2. 当 `config.mode === 'global' && !policy.enabled`（DSH Global / PA 处于 `ask` 手动确认模式）且当前轮为有人值守交互（非 `unattended`、非 `external_event`、非 `subagent`，即主人直接私聊或主人参与的实时互动）时，`route()` 返回 `'interactive'`，经既有人类审批卡通道将单次审批卡投递至主人与该 Agent 的私聊，答卡后执行，超时按 `askTimeoutSec` 自动拒绝收尾；无人值守与外部事件轮次依然严格 fail-closed。
- **拒绝备选**：禁止 Global / PA 选择「手动确认」（会直接破坏“每个 Agent 独立可选保守模式”的产品承诺）。

### 决策 5：全端统一透明体验与 PA 代管边界

- **理由**：让新用户一眼安心、老手 2 步解脱、非主人零泄露、PA 代管不越权。
- **前端与 iOS 统一落点**：
  - **聊天顶栏常驻轻量胶囊**（Web/Desktop 落在 `message-pane-header.tsx` 助手名称旁/右侧操作区，iOS 落在 `ChatMessageView.swift` 顶栏副标题/操作区；**仅当 `currentUser === agent.owner` 且为与该助手的私聊时渲染**）：显示 `引擎简称 · 原生模式` + 风险视觉态（`conservative`: 柔和盾牌；`balanced`: 极淡中性态；`elevated`: 暖琥珀色边框/底色警示）。点击弹出统一 `RuntimeModePicker`（iOS 为原生 Sheet）。
  - **权限审批卡底部快捷入口**（Web/Desktop `permission-card.tsx`、iOS `ChatPermissionPresentation.swift`，仅主人可见）：在待决审批卡底部增加一行次级文字按钮「当前模式：`<mode>` · 切换权限模式 ›」，点击直接唤起同一切换浮层，不打断审批卡本身。
  - **升权确认与时间线留痕**：从非 `elevated` 切到 `elevated` 时弹轻确认弹窗（若 `collaboration_scope` 为 `team` 或 `project`，额外渲染琥珀色风险提示框说明群内其他成员消息可能间接触发免审本地命令）；切向更保守档零确认直接提交。保存成功后，IM 在该主人私聊写入一条 `system_notice_json.kind = 'agent_permission_mode_changed'` 且 `owner_only` 可见的轻量时间线分隔提示（注明新模式、上下文保留，以及若是运行中切换则注明「当前操作完成后生效」）。
- **PA 代管边界（按 `change-workflow.md#用户操作与主-pa`）**：
  - **查看（`D` / 自主只读）**：`agent_management(action="get"|"list")` 与 `agent_creation(action="inspect")` 返回每个 Agent 的 `runtime_mode`、`effective_runtime_mode` 及所属节点各引擎 `available_modes`，主人问 PA“我的 agy 助手现在是什么权限模式”时 PA 可直接准确回答。
  - **修改（`C` / 须主人明确交办并经本人确认卡批准）**：PA `agent_management(action="update")` 支持 `runtime_mode`，但**每次经 PA 修改 `runtime_mode`（无论升权或降权，均须经过主人明确交办且在私聊生成确认卡由主人亲自确认后才提交）**，后台定时、外部事件、非主人消息一律硬拦截；同步登记在 `scripts/contract-inventory/pa-coverage.ts`。

## 接口与数据流

### 1. 共享契约结构 (`packages/product-contracts`)

```ts
export type RuntimeModeRiskTier = 'conservative' | 'balanced' | 'elevated';

export interface RuntimeModeOption {
  id: string;                 // 引擎原生模式 ID（如 'ask' | 'smart' | 'full-auto' | 'auto' | 'turbo' | 'bypassPermissions' | 'workspace-full-auto'）
  name?: string;              // 可读名称（外部引擎默认直出原生词；DSH 展示中文/英文产品名）
  description?: string;       // 简明人话说明（<= 240 字）
  risk_tier?: RuntimeModeRiskTier;
}
```

- **`WorkerRuntimeCatalogItem` 扩展**：
  - 顶层新增 `available_modes?: RuntimeModeOption[]` 与 `default_mode?: string | null`（全部引擎统一填充；自定义 ACP 同时保留 `acp.available_modes` / `acp.default_mode` 镜像兼容旧端）。
- **Agent 配置与 IM HTTP 契约扩展**：
  - `agent_profiles` 新增列 `runtime_mode TEXT`（默认 `NULL`，支持幂等 `ALTER TABLE` 升级）；
  - `AgentProfile` / `GET /im/v1/agents/:agent_id` / `GET /im/v1/agents` 返回：
    - `runtime_mode: string | null`（显式配置值，`null` = 跟随引擎默认）
    - `effective_runtime_mode: string | null`（结合当前节点能力解析出的实际生效原生模式 ID）
    - `effective_runtime_mode_label?: string | null`、`effective_runtime_mode_risk?: RuntimeModeRiskTier | null`（供聊天列表/顶栏胶囊 0 额外请求直出，节点离线时基于最近缓存兜底）
  - `POST /im/v1/agents` 与 `PATCH /im/v1/agents/:agent_id` 接受 `runtime_mode?: string | null`（以及升至 `elevated` 时的前端确认已由 UI 承载，IM 与 Node 按当前引擎 `available_modes` 执行白名单校验，非法值返回 `422 invalid_runtime_mode` 或 `422 unsupported_runtime_mode`）；
  - `agent.config.apply` 回执扩展可选字段 `mode_apply_timing?: 'immediate' | 'next_turn'`；
  - 聊天私聊时间线新增系统通知类型 `system_notice.kind = 'agent_permission_mode_changed'`：`{ kind: 'agent_permission_mode_changed', agent_id, main_runtime, mode_id, mode_label, risk_tier, apply_timing: 'immediate' | 'next_turn', context_preserved: true }`，仅对 `owner_user_id` 投影可见。

### 2. 核心主流程时序（聊天内热切换权限模式）

```mermaid
sequenceDiagram
  autonumber
  participant Owner as Owner (Web / Desktop / iOS)
  participant IM as IM Server
  participant Node as Node (agent-configuration-service)
  participant RT as CliMainRuntime / DSH Partition
  participant CLI as Live CLI Process (Agy / Claude / Codex)

  Owner->>IM: PATCH /im/v1/agents/:id { runtime_mode: "turbo", profile_version }
  IM->>IM: 校验 owner 身份、乐观锁与目标引擎支持列表
  IM->>Node: agent.config.apply (canonical config with runtime_mode)
  Node->>Node: 原子落盘 config.yaml（保持原 session/thread 映射不变）
  Node->>RT: registerAgent(updatedConfig)
  alt 会话空闲 (idle_warm) 且支持活切 (Agy / Custom ACP / Claude)
    RT->>CLI: session/set_mode 或 control(set_permission_mode)
    CLI-->>RT: OK (原 sessionId 完整保留)
    RT-->>Node: mode_apply_timing = "immediate"
  else 会话空闲但需 resume 生效 (Codex / 非热切 ACP)
    RT->>CLI: 优雅休眠子进程（保留 ledger.cliSessionId）
    RT-->>Node: mode_apply_timing = "immediate" (下轮自动 resume 原会话)
  else 会话运行中或有挂起审批卡
    RT->>RT: 标记 pendingModeApply，不中断当前轮、不放行旧卡
    RT-->>Node: mode_apply_timing = "next_turn"
  end
  Node-->>IM: apply ok + effective_runtime_mode + mode_apply_timing
  IM->>IM: 写入 owner-only 系统提示 (agent_permission_mode_changed)
  IM-->>Owner: 200 OK (更新胶囊 + 时间线提示)
```

### 3. 模型可见 Context 影响与设计（Agent Context Engineering）

- **Consumer**：主 PA（通过 `agent_management` / `agent_creation` 帮主人查询或按确认修改名下助手的权限模式）与普通/全局 Agent（阅读随包产品手册回答用户关于权限模式的提问）。
- **Context Lifecycle**：
  - **获取**：`agent_management(action="get"|"list")` 返回每助手的 `runtime_mode` 与 `effective_runtime_mode`；`agent_creation(action="inspect")` 返回节点各引擎的 `available_modes` 与 `default_mode`。
  - **更新**：通过 PA 发起 `agent_management(action="update", runtime_mode=...)` 时必须经过主人确认卡（`C` 级授权）；确认成功后再次查询立即可见最新值。
  - **清理/隔离**：跨引擎切换时自动清空旧 `runtime_mode`，避免上下文中残留无效模式名。
- **Before / After 关键差异**：
  - Before：`nano-agent-management/SKILL.md` 与 `nanoassistant-docs` 仍引导 DSH 使用 `approval_mode`（`codex`/`cc`），且声称外部 CLI 不可配置权限模式。
  - After：同步更新 `nano-agent-creation/SKILL.md`、`nano-agent-management/SKILL.md` 与 `nanoassistant-docs/references/skills-tools-memory.md`（及相关配置参考页），明确全引擎统一的 `runtime_mode`、DSH 三档产品名（不再提及废弃 `auto-cc` 与 `auto-codex`）、外部引擎直出原生模式名、以及工具权限模式不绕过 PA 入站/出站审核的红线。
- **Validation**：经 `sync-builtin-skills.test.ts`、实际工具 Schema 与 PA 工具返回检查，以及代表性真实模型（或独立 Context 审查）验证 PA 正确回答“某助手当前权限模式”和“修改权限模式须经主人确认”。

## 五端对齐矩阵

| 平台 | 处置方式 | 具体落点与验证投影 |
|---|---|---|
| Web | `native-sync` | 统一 `RuntimeModePicker` 接入节点引擎默认模式、助手创建/编辑页；私聊顶栏 `AgentPermissionModePill`、审批卡底部快捷入口、升权确认弹窗（含共享助手警示）与仅主人可见时间线提示；Vitest 组件测试 + 真实浏览器联调验证 |
| Desktop (macOS) | `shared` | 复用 WebView 共享前端界面与桌面本地桥接能力目录透传（`desktop-local-wire.ts` 同步 `available_modes` / `default_mode`）；桌面壳无独立原生弹窗改动 |
| Desktop (Windows) | `shared` | 同 Desktop (macOS)，复用 WebView 共享前端界面与 `desktop-local-wire.ts` 本地桥接能力透传 |
| iOS | `native-sync` | `AgentModels.swift`、`AgentCreateView.swift`、`AgentConfigView.swift`、`ChatMessageView.swift`、`ChatPermissionPresentation.swift` 与 `NativeHTTPValidation.js` 同步接入全引擎权限模式查看、创建/设置选择、私聊顶栏胶囊、审批卡快捷入口与升权确认；Swift XCTest 回归验证 |
| Node (macOS / Windows / Linux) | `native-sync` | `worker-models.ts`（含 `antigravity` 保留 ACP 模式）、`configuration.ts`、`cli-main-runtime.ts`、`drivers.ts`、`acp-driver.ts` 与 `dsh-integration/src/policy/approval.ts` 全三系统统一实现与单测/集成验证 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Group 1：核心代码、契约与 Context 审查 | 全引擎 `available_modes`/`runtime_mode` 契约一致性、同引擎零上下文丢失（ACP/Claude/Codex/DSH）、DSH `localFullAuto` 安全红线顺序、Global/PA `ask` 审批卡闭环、历史配置兼容、PA `pa-coverage.ts` 与随包内置 Skill 准确性及 canonical delta 校对 | `change-code-review`（含 `corrected-delta`）+ `agent-context-review`（实施模式） | 全量 diff 审查；Node/DSH/CLI/IM 自动化测试套件与 `pnpm inventory:contracts`；读取真实出站 `requests.jsonl` 与加载后的随包 Skill 正文及代表性真实模型 PA 问答/代管交互验证（缺真实模型凭据时按规则标 `Blocked (Inconclusive)` 不降级） |
| Group 2：前端体验与端到端产品旅程审查 | 建助手可见性、私聊胶囊心理感知与风险配色、审批卡底部就地切换、升权确认与共享助手警示、运行中切换延后提示、非主人隐藏、跨端（Web/Desktop/iOS）一致体验 | `frontend-experience-review` + `product-journey-review` | 隔离栈（`./scripts/e2e-up.sh`）实跑完整用户旅程：新建保守助手 → 聊天看胶囊 → 模拟频繁审批卡就地切高放行模式 → 多轮对话验证上下文未丢失 → 运行中切换不误放行旧卡 → 降回保守模式 → 验证 PA 入站/出站与安全红线仍生效；检查桌面与移动端视口真实画面及 iOS Swift 测试 |

**关键旅程录屏**: 需要录制 1 段紧凑关键旅程录屏（Web / Desktop 桌面视口，覆盖：新建助手看到清晰权限模式 → 私聊顶栏胶囊查看 → 审批卡底部一键切至高放行模式并确认 → 时间线留痕且继续同上下文对话 → 一键零确认降回保守模式），随最终交付交给 owner；iOS 原生端若无本机 macOS 模拟器条件，则以 CI `Mini iOS` 真模拟器构建与单元测试证据替代并明确说明。

## 契约层增量 (delta-spec)

- **`docs/specs/gateway/tool-approval.md`**：新增「内置引擎（DSH）三档权限模式（手动确认 / 智能守护 / 本地全自动）与产品安全红线不可绕过边界」及「Global / PA 在手动确认下经主人私聊审批卡交互」条款；明确 `cc` 对用户屏蔽、历史配置仅向后兼容。
- **`docs/specs/gateway/agent-capabilities.md`**：将 `available_modes` / `default_mode` 扩展至全部引擎（DSH / Codex / Claude Code / Antigravity / 自定义 ACP）；定义 Agent 级 `runtime_mode` 与同引擎切换保留原会话/线程上下文、运行中延后生效及跨引擎安全重置契约；放宽外部引擎仅拒绝废弃 `approval_mode` 而支持合法 `runtime_mode`。
- **`docs/specs/im/agents-nodes.md`**：统一节点侧“引擎默认模式”与助手创建/编辑页“权限模式”选择器体验；明确外部引擎直出原生模式名、DSH 呈现「手动确认 / 智能守护（推荐）/ 本地全自动」并屏蔽 `auto-cc` 与日常 `auto-dsh`。
- **`docs/specs/im/web-chat-ux.md`**：新增主人私聊顶栏常驻权限模式胶囊（按风险分级视觉态）、审批卡底部快捷切换入口、升权知情确认（含共享助手警示）与仅主人可见时间线切换提示。
- **`docs/specs/im/ios-client.md`**：同步 iOS 原生助手创建/设置页权限模式选择器、私聊顶栏胶囊、审批卡快捷切换与升权确认。
- **`docs/specs/im/personal-agent.md`**：补充 PA 自主查看名下助手当前权限模式、以及修改权限模式须经主人明确交办与确认卡批准的边界。

## 风险与回退

- **风险 1：第三方自定义 ACP 或旧版 CLI 不支持活切 `session/set_mode` / 某个原生模式**
  - **缓解**：活切失败且属已知支持模式时，安全休眠子进程（保留 `cliSessionId`）由下一轮 `session/resume`/`load` 生效；若引擎明确拒绝该模式 ID，返回 `unsupported_runtime_mode` 并保留原模式不变，不静默降级。
- **风险 2：DSH `full-auto` 误放过跨人/外部事件高危操作**
  - **缓解**：将 `localFullAuto` 严格后置在 PA 授权、外部事件禁写、凭据/动态 MCP、`computer_use`、`thread_reply` 与非主人 `send_message` 门禁之后，并补充逐项回归单测。
- **风险 3：存量节点配置或旧版客户端兼容**
  - **缓解**：`runtime_mode` 默认 `NULL`，旧字段 `approval_mode` 与 `acp.mode` 均向后兼容；若需回退本变更，只需回滚代码，新增可空列 `agent_profiles.runtime_mode` 与未识别字段会被旧版本安全忽略。

## 一次性部署迁移

无。`agent_profiles.runtime_mode` 为可空新增列，通过既有机理在 IM 启动时幂等补列；存量 `config.yaml` 的旧 `approval_mode` 与 `acp.mode` 均原地平滑兼容，无需离线停机或一次性数据脚本迁移。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM + Node 联调栈（含 Web 前端） | `./scripts/e2e-down.sh`（在目标 worktree 根目录执行） | `./scripts/e2e-up.sh --profile daily`（隔离端口、DB、config 与 workspace） | 检查 `.e2e-daily.json` 输出的 IM HTTP `/healthz` 返回 `200` 且 Node 在线 |

**Review 驱动方式**：
- 单元测试与契约检查：`pnpm build && pnpm typecheck && pnpm run check:client-contracts && pnpm inventory:contracts` + 针对性 Vitest（`packages/product-contracts`、`packages/cli-runtime`、`packages/dsh-integration`、`apps/node`、`apps/im-server`、`src/IM/frontend`）+ Pytest 架构与命名契约测试。
- 真实体验与旅程验收：在隔离栈通过真实浏览器验证建助手、设置页、私聊胶囊、审批卡切换、同上下文续聊、运行中切换与安全红线；iOS 端在 macOS / CI `Mini iOS` 跑 Swift 编译与 XCTest。
- 真实模型 Context 验收：配置有效 LLM API 凭据后验证 PA 查询/代管助手权限模式与 DSH 三档审核行为；若执行机无真实 LLM 凭据须如实记录 `Blocked (Inconclusive)`。

**验收前置**：真实浏览器与隔离栈验证无需外网付费账号（使用受控测试模型/桩 CLI 驱动即可覆盖同引擎上下文延续与审批卡流）；真实模型 PA Context 交互验证需具备有效 LLM API 凭据的测试机，iOS 编译与 XCTest 需 macOS / CI `Mini iOS` 环境。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 全引擎统一权限模式核心链路、Web/Desktop 体验与 PA/Skill 同步 | 无 | G1 | `packages/product-contracts/`、`packages/cli-runtime/`、`packages/dsh-integration/`、`apps/node/`、`apps/im-server/`、`src/IM/frontend/`、`scripts/contract-inventory/pa-coverage.ts`、`packages/personal-assistant/assets/` | **[reviewer]** 1. DSH 仅展示「手动确认 / 智能守护（推荐）/ 本地全自动」并屏蔽 `auto-cc` 与日常 `auto-dsh`，历史配置平滑启动；2. Codex / Claude / Antigravity / 自定义 ACP 统一展示原生模式名与说明，单 Agent 独立覆盖不影响节点默认与其他助手；3. 聊天顶栏胶囊与审批卡底部均可就地切换，升权轻确认（共享助手额外警示）、降权零确认、非主人不可见、时间线仅主人可见留痕；4. 同引擎空闲切换与运行中延后切换均完整保留原上下文且不黑箱放行旧审批卡；5. `full-auto` / 高放行模式不绕过 PA 入站/出站、外部事件、凭据与电脑控制红线，DSH Global/PA 在「手动确认」下可正常走私聊审批卡。<br>**[worker]** 覆盖全部新契约/驱动热切/DSH 门禁顺序/IM API/Web 组件与 PA 覆盖测试；`pnpm build`、`pnpm typecheck`、`pnpm run check:client-contracts`、`pnpm inventory:contracts`、前端 `tsc -b`/Vitest 与 `sync-builtin-skills.test.ts` 全通过。 |
| M2 | iOS 原生端同步、Canonical Spec 归并与五端验收闭环 | M1 | G2 | `src/IM/ios/`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`、`docs/specs/{gateway,im}/` | **[reviewer]** iOS 原生端在助手创建页、助手设置页、私聊顶栏权限胶囊与审批卡快捷入口与 Web/Desktop 保持语义与安全边界一致（非主人隐藏、升权确认、共享助手警示、多端状态实时同步）；canonical specs 与实现完全对齐。<br>**[worker]** `NativeHTTPValidation.js` 校验通过，iOS Swift 单元测试更新覆盖新字段与交互状态（经 macOS / CI `Mini iOS` 通过）；`docs_check.py`、`check_platform_parity.py`、`check_source_size.py` 与 `change_unit_ids.py check` 全部通过。 |
