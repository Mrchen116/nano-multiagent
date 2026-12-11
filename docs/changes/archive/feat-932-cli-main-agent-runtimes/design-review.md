# Design Review: feat-932-cli-main-agent-runtimes

## Round 1

### Metadata

- **reviewer_target**: Gate 2 独立设计审查（`change-design-reviewer` + 并入 `agent-context-review` 设计模式 + `frontend-experience-review` 设计模式）
- **reviewer_identity**: Independent Design Reviewer subagent (`3e892d39-c33b-4118-8e05-00d7fbf4dcfb`)
- **baseline**: `origin/develop` (`ca838e4be5894d36a556cd9fb79efb2f6491a9dd`)，全部现状代码与 canonical spec 核查均以只读 `git show origin/develop:...` / `git grep ... origin/develop` 为准
- **review_mode**: `full`
- **mode_reason**: Round 1 首次完整独立设计审查，覆盖 `spec.md`、`design.md`、12 份 `specs/**` delta-spec 与 3 个 Milestone 骨架
- **started_at**: `2026-12-11T00:32:17+09:00`
- **completed_at**: `2026-12-11T00:41:07+09:00`
- **duration**: `8m 50s`

### Verdict

**Changes Requested (Issues Found)** — `7 CRITICAL / 5 WARNING`（另附 `2 Recommendations`）

### Coverage 与证据

1. **现状断言与真实装配入口核查（`origin/develop` `ca838e4be`）**：
   - 架构与依赖契约：核查 `SPEC.md`、`tests/contract/test_runtime_dependency_contract.py`、`tests/contract/test_evaluation_worker_wire.py`、`pnpm-workspace.yaml`、`package.json`、`scripts/build-node-release.mjs`、`scripts/desktop_archive_graph.py`、`scripts/ci_change_scope.py`、`scripts/contract-inventory/package-exports.ts`。
   - Node 与共享宿主入口：核查 `apps/node/src/main.ts`、`runtime-partitions.ts`、`configuration.ts`、`model-setup.ts`、`worker-models.ts`、`local-admin.ts`、`capabilities.ts`、`agent-deletion.ts`、`logical-clock.ts`、`local-connection.ts`。发现 `ModelSetup`（`model.setup.catalog`/`stage`/`finish`）与 `RuntimePartitions.available` 强绑 DSH `ordinary` 分区（见 `R1-C2`）；`worker-models.ts` 无任何登录态检测且 Windows 探测仍含 `shell: isWindowsBatch`（见 `R1-C3`）。
   - `packages/dsh-integration` 可复用性核查：核查 `local-workers/drivers.ts`、`report-bridge.ts`、`worker-permissions.ts`、`manager.ts`、`cron-owners.ts`、`features/cron.ts`、`credentials/guard.ts`、`credentials/tools.ts`、`credentials/handoff-service.ts`、`mcp/dynamic-mcp.ts`、`computer/host.ts`、`knowledge/dreaming.ts`、`knowledge/memory-documents.ts`。证实 `CliDrivers`/`report-bridge`/`MemoryDocuments`/`redaction`/`cli-runner` 可复用或低耦合抽离，但 **`HostScheduler`（Cron）、`CredentialVault`、`DynamicMcpProxy` 实际均强耦合 `@deepseek-ai/dsh-schedule` / `@deepseek-ai/dsh-util-time` / `@deepseek-ai/dsh-storage*` / `@deepseek-ai/dsh-credentials` / `@deepseek-ai/dsh-mcp-client`**，并不存在可直接“抽离”的纯 TS 实现（见 `R1-C1`）；`ComputerHost` 表面锁仅进程内有效（见 `R1-W5`）。
   - `packages/personal-assistant` 与 `packages/product-contracts` 核查：核查 `personal-assistant.ts`、`inbox-review.ts`、`global-agent.ts`、`single-thread.ts`、`store.ts`、`worker-approvals.ts`、`heartbeat.ts`、`proactive-coordinator.ts`、`product-contracts/src/{configuration,capabilities,worker-runtimes,agent-health,im-personal-http,runtime-rpc,runtime-product-call}.ts`。发现 `SingleThread` 多会话绑定/隐私隔离缺口（`R1-C5`）、PA 10 分钟批量暂存与 `pa.review` 直通不匹配（`R1-C7`）、`capabilities.ts` 依赖图未区分 `main_runtime`（`R1-C6`）。
   - `apps/im-server` 与五端入口核查：核查 `onboarding.ts`、`personal-agent.ts`、`agent-creation.ts`、`agent-settings.ts`、`control.ts`、`personal-agent-management.ts`、`work.ts`、`work-records.ts`、`work-summaries.ts`、`trajectory.ts`、`agent-health.ts`、`schema.sql`；前端 `onboarding-page.tsx`、`agent-create-page.tsx`、`agent-detail-page.tsx`、`agent-work-panel.tsx`、`agent-trajectory.tsx`、`personal-agent-collaboration.tsx`、`agent-health-ui.tsx`、`desktop-node-onboarding-banner.tsx`；iOS `AgentConfigView.swift`、`PersonalAssistantSetup.swift`、`PersonalAgentManagementView.swift`；Runbook 对应脚本 `scripts/e2e-up.sh` 与 `scripts/e2e-down.sh`。

2. **架构、职责与复用判断**：
   - **总体架构方向成立**：在 `RuntimePartitions` 层引入零 `@deepseek-ai/*` 依赖的 `packages/cli-runtime` 并通过既有 `RuntimePort` 接入 `packages/personal-assistant`，且保持 `main_runtime === 'dsh'` 存量路径与配置指纹不变，是兼顾“零 LLM API 启动”和“DSH 100% 零退化”的正确职责划分；避免在 DSH 内部塞入“伪 CLI Agent”也避免了 `apps/node` 承载过多执行细节。
   - **关键未闭环职责边界**：
     1. 共享宿主模块中，只有 `CliDrivers`/`CliSkills`/`WorkDetails`/`MemoryDocuments`/`RoleDocument`/`redaction`/`cli-runner` 适合直接平移复用；Cron、Credential Vault、Dynamic MCP Proxy 属于新建零 DSH 宿主能力，必须明确**谁持有存储、新旧 DSH 数据如何迁移或双轨并存**（`R1-C1`）。
     2. `HostMcpGateway` 在 CLI 自动放行 `nano-host`/`nano-computer` 后，**必须承担宿主侧来源与高危工具审批门禁职责**，不能假定 CLI `onPermission` 会拦截这些调用（`R1-C4`）。
     3. `CliMainRuntime` 是在 `apps/node` 进程内运行还是独立受管子进程、以及跨分区并发使用 `computer_use` 时的共享表面互斥锁归属，需要在设计阶段收口（`R1-W5`）。

3. **delta-spec 锚点、Scenario 保留与适用条件检查**：
   - 12 份 delta-spec 的 canonical target、Requirement 计数变化（`gateway/spec.md`: Agent Capabilities 73→75, Global Agent 28→29, Service Lifecycle 19→20；`im/spec.md`: Agents and Nodes 65→67）与全部 7 份 `MODIFIED Requirements` 锚点均准确匹配 `origin/develop`，既有 Scenario 无意外删除。
   - **发现的规范偏差与遗漏**：
     - 编造不存在的 PA `project` 协作档位，且遗漏对权威权限矩阵 `docs/specs/im/auth-tenancy.md` 的同步修订（`R1-C7`）。
     - `design.md` 与 delta-spec 间存在 3 处直接口径冲突（休眠 4 分钟 vs 15 分钟、Dreaming 隔离路径 `memory/proactivity-signals.md` 漏了 `knowledge/`、切引擎内联提示 vs 确认弹窗，`R1-W1`），以及模型探测 `unavailable`/`unprobed` 校验口径冲突（`R1-C3`）。
     - 新增健康分类 `cli_auth_required` / `cli_rate_limited` 未同步修订/锚定健康态权威 spec `docs/specs/im/gateway-relay.md` 与 `docs/specs/im/web-chat-ux.md`（`R1-W4`）。

4. **专项审查并入结论**：
   - **`agent-context-review`（设计模式）**：
     - 已核查 4 类 Consumer 的装配、动态注入与随包 Skill 链路。确认 3 项设计缺陷：① 遗漏更新 PA 独立 Agent 管理 Skill `packages/personal-assistant/assets/personal-skills/nano-agent-management/SKILL.md` 及 `nano-host` 中的 `agent_management` 工具（`R1-C4`、`R1-C6`）；② `packages/personal-assistant/src/proactive-coordinator.ts` L114-115 的夜间深筹划提示词硬编码指令模型写入 DSH 专属工具 `notes`（`[Pending Morning Brief]` / `[Pending Proactive Handoff]`），外部 CLI 主 Agent 无 `notes` 工具将导致幻觉调用失败（`R1-C6`）；③ `design.md` §6 缺少外部 CLI 首轮系统指令与 `<nano-runtime-context>` 的模型可见样例及不可信输入/短 ID 边界示例，且 Gate 4 实测仅覆盖“至少 1 家 CLI”不足以验证三家迥异协议的上下文注入与原生子代理禁令（`R1-C6`、`R1-W5`）。
     - 实现后 Gate 4 必验观察点：三家 CLI 实际落盘/传参的首轮系统指令原文、`cli-ledger.sqlite3` 记录的 `<nano-runtime-context>` 与真实模型在跨聊天发言前复核、`delegate_worker` vs 原生 Subagent、`dynamic_mcp(action="call")`、夜间筹划交接与热切换首轮交接中的实际工具调用与回复。
   - **`frontend-experience-review`（设计模式）**：
     - 审查安排已正确选中 `product-journey-review` + `frontend-experience-review` 与真实隔离浏览器验证（未降级为纯单测/桩），iOS 按 `docs/development/frontend-experience.md` 采用编译与契约单测验证属于合理范围。
     - 设计层缺口：① Onboarding Step 2 在 `ModelServicesPanel` 顶部叠加并行 CLI 卡片区，直接触及 Desktop 一屏化首次引导约束，且 Agent 编辑页同时叠加引擎选择器、折叠区、双提醒横幅与切换确认，但 `design.md` §5 既无现有入口基线画面证据/缺口声明，也未对齐布局、视觉权重与 Step 3 默认 `team` 下的 PA 风险提示（`R1-W3`、`R1-C7`）；② 切引擎提示在内联与确认弹窗间前后矛盾（`R1-W1`）；③ 文件定位错误将 `personal-agent-collaboration.tsx` 误当 PA 配置页（`R1-C7`）。

5. **Milestones 与 Runbook 核查**：
   - 3 个串行垂直 Milestone（M1 → M2 → M3）并行范围无冲突、与单 PR 交付约定一致；但 M1/M2 的工作量与验收前提严重依赖 `R1-C1`–`R1-C7` 的方案补齐（尤其是零 DSH Cron/CredentialVault/DynamicMcpProxy、零 API Onboarding/ModelSetup、登录态探测、`SingleThread` 多会话切换）。
   - `Runbook for Reviewer` 存在直接不可执行的错误命令与接口路径（`/api/health`、`e2e-down.sh --state`，见 `R1-W5`）。

### 历史问题闭环

N/A（Round 1 首次审查）。

---

### Issues

#### CRITICAL

##### `R1-C1`: `HostScheduler`（Cron）、`CredentialVault` 与 `DynamicMcpProxy` 并非可从 `dsh-integration` 抽离的纯 TS 模块，缺少零 DSH 替代设计与存量/热切换数据连续性方案
- **位置**：`design.md` L19、L44-50、L119、L129、L163-164、L395、L414-415；`specs/gateway/heartbeat-cron.md` L48-52。
- **证据（`origin/develop`）**：
  1. `packages/dsh-integration/src/cron-owners.ts`（L4-28）与 `packages/dsh-integration/src/features/cron.ts`（L1-40）完全依赖 `@deepseek-ai/cordis`、`@deepseek-ai/dsh-schedule`（`ScheduleService`）、`@deepseek-ai/dsh-util-time`（RFC 5545 `RRule` / TZID / DST）和 `@deepseek-ai/dsh-storage*`（JSON domain 持久化），不存在可下沉的纯 TS `HostScheduler`。
  2. `packages/dsh-integration/src/credentials/handoff-service.ts`（L2-27）与 `packages/dsh-integration/src/mcp/dynamic-mcp.ts`（L1-30）同样是 Cordis 服务，底层依赖 `@deepseek-ai/dsh-credentials`（`.credentials.yaml`）、`@deepseek-ai/dsh-storage-domain` 与 `@deepseek-ai/dsh-mcp-client`（`probeServer` / `McpClient`）。仅 `redaction.ts`、`cli-runner.ts`、`keys.ts`、`target-binding.ts` 为纯 TS。
- **未修后果**：
  1. `packages/cli-runtime` 严禁任何 `@deepseek-ai/*` 依赖，M1/M2 实施者按“抽离共享模块”推进将立即撞墙，且无既定的零 DSH RFC 5545 调度引擎、MCP Client 库选型与加密凭据存储格式。
  2. 若用新建 `HostScheduler` 统一接管 DSH 与 CLI 定时任务（以支持 `DSH ↔ CLI` 热切换不丢定时），却宣称“一次性部署迁移：无”且不设计旧 `@deepseek-ai/dsh-storage` 定时记录的兼容读取/自动迁移，将导致存量 DSH 用户的活跃定时提醒全部丢失；同理，若 DSH 与 CLI 的凭据 Vault / 动态 MCP 挂载表互不相通，`DSH ↔ CLI` 热切换后已授权外部凭据与动态 MCP 会静默消失。
- **修订要求**：
  1. 明确 `HostScheduler`（存储表结构、RFC 5545 `DTSTART`/`RRULE`/TZID/DST 与逻辑时钟实现方案、错过触发补发、30 天投递历史）及与现有 DSH `ScheduleService` 数据的关系（例如：节点启动时自动一次性幂等导入旧 DSH storage domain 定时记录，或明确 `HostScheduler` 作为唯一权威并在 DSH 侧用薄工具桥接）。若涉及非自动迁移，按 `docs/changes/README.md` 补齐迁移说明。
  2. 明确零 DSH `CredentialVault`（加密/文件权限 `0o600`/存储位置/与 `SecretRedactionRegistry` 及文件防护的衔接）与 `DynamicMcpProxy`（零 DSH MCP Client 传输与依赖选型），并收口 `DSH ↔ CLI` 热切换后凭据槽与已挂载动态 MCP 的共享或延续策略。

##### `R1-C2`: 零 LLM API 节点启动、首次引导与 PA 创建链存在多处 DSH `ordinary` 强依赖与契约缺口
- **位置**：`design.md` L27、L68-70、L119、L204-207、L414、L416；`specs/gateway/service-lifecycle.md` L9-19；`specs/im/agents-nodes.md` L5-20。
- **证据（`origin/develop`）**：
  1. `apps/node/src/model-setup.ts` L134 在每次 `ModelSetup.handle`（包括 Onboarding 第二步加载的 `action: 'status'`）均调用 `this.runtime.request('model.setup.catalog', {})`；`apps/node/src/runtime-partitions.ts` L179-192 将所有 `model.setup.*` 直接路由给 `this.partitions.get('ordinary')!`（DSH 分区），且 `model.setup.stage` 要求 `this.available === true`（L56 定义为 `this.partitions` 内**所有**分区均 `available`）并向全部分区广播 `stage`/`restore`/`finish`。当零 API 节点不启动 DSH `ordinary` 分区时：`model.setup.catalog` 失败导致 Onboarding 无法同时提供内置 API 服务商列表；`this.available` 恒为 `false` 导致后续补充首个 API、移除最后一个 API 或节点更新 `update.prepare` 全部阻断；向 `CliMainPartition` 广播 `model.setup.*` 也会失败。
  2. `packages/product-contracts/src/im-personal-http.ts` L15-18（`createBody`）未包含 `main_runtime`、`default_model`、`reasoning_effort`，`design.md` §1 遗漏对该契约的扩展；`apps/im-server/src/personal-agent.ts` L706-718 创建 PA 时硬编码 `default_model: null` 且强制开启包含 `plugin_management` 在内的全部 `definitionsForRole(true)`。
  3. `apps/im-server/src/onboarding.ts` L51-62 的 `GET /im/v1/onboarding` 仅同步读 IM SQLite（不发节点 RPC），`design.md` L205 未说明 IM 如何持久化或实时填充 `worker_runtimes`；同时 `src/IM/frontend/src/features/onboarding/onboarding-page.tsx` L81 硬编码 `configured = !!setup.data?.default_model && setup.data.models.some(...)` 判定第二步完成，且未说明“刷新检测”复用 `POST /im/v1/nodes/:node_id/workers/refresh` 还是新增 setup action。
- **未修后果**：零 API 新用户无法在不拉起 DSH 进程的前提下完成 Onboarding 第二步与第三步创建 PA，后续补充/移除 LLM API 也会因 `RuntimePartitions.available` 与 `model.setup.*` 路由报错。
- **修订要求**：
  1. 在 `design.md` 明确零 DSH 状态下的 `model.setup.catalog`（例如静态/纯 Node 导出内置服务商目录或仅在用户显式点击配置 API/OAuth 登录时按需启动/调用）、`model.setup.*` 仅广播至已启动的 DSH 分区，以及 `RuntimePartitions.available` / `update.prepare` 区分“未激活懒分区”与“异常不可用分区”。
  2. 补齐 `im-personal-http.ts`（`POST /im/v1/personal-agent`）与 `apps/im-server/src/personal-agent.ts` 的 `main_runtime` / `default_model` / `reasoning_effort` 创建契约与默认值规则，并闭合 `GET /im/v1/onboarding` vs `SetupStatus` 的 `worker_runtimes` 数据来源、`refresh` 接口路径与 `OnboardingPage` 免 API 推进状态机。

##### `R1-C3`: 外部 CLI“已安装且已登录”就绪态探测完全缺失设计，与现有 `worker-models.ts` 现状及模型校验规则冲突
- **位置**：`design.md` L41、L52、L124、L173-208；`spec.md` L60、L103、L109、L126；`specs/gateway/agent-capabilities.md` L12、L18；`specs/im/agents-nodes.md` L7、L18、L33；`specs/im/ios-client.md` L17。
- **证据（`origin/develop`）**：
  1. `apps/node/src/local-admin.ts`（`probeDesktopWorkers` L43-95）仅检查二进制是否在 `PATH` 存在（`available: boolean`）；`apps/node/src/worker-models.ts` 仅做模型列表探测，将所有错误吞为 `null`（标为 `unavailable`），且读到旧 `worker-models-cache.json` 时即使本机 CLI 已登出仍输出 `model_probe_status: 'cached'`。`packages/product-contracts/src/worker-runtimes.ts` 中的 `workerRuntimeCatalogItemSchema` 无任何登录态/未就绪原因字段。
  2. `design.md` L52 将 `worker-models.ts` 标为“直接复用”，§1 契约未新增登录就绪字段，未设计 Codex / Claude Code / Antigravity 三家 CLI 各自如何零 Token 区分“未安装 / 已安装未登录 / 已登录但模型探测失败 / 已就绪”及登出后缓存失效机制。
  3. 模型校验口径矛盾：`design.md` L124 写“非空须命中节点 `worker_catalog` 探测列表”，但 `specs/gateway/agent-capabilities.md` L18 写“探测状态为 `unavailable` / `unprobed` 时允许按既有规则透传给目标 CLI 校验”。
  4. `apps/node/src/worker-models.ts` L233 的 `spawnForProbe` 当前使用 `shell: isWindowsBatch`，与 `design.md` L41“所有 CLI 启动（含探测）禁用 `shell: true`”矛盾。
- **未修后果**：无法兑现所有端“标注未安装/未登录原因并禁止提交未登录 CLI”的验收标准（已登出 CLI 可能因旧模型缓存被误判就绪并在首轮发言崩溃），且 `unavailable`/`unprobed` 模型校验存在正反两套口径。
- **修订要求**：
  1. 在 `WorkerRuntimeCatalogItem` 明确扩展主引擎就绪态与原因字段（如 `auth_status: 'authenticated' | 'unauthenticated' | 'unknown'` / `ready_for_main: boolean` / `unready_reason`），并具体设计 Codex、Claude Code、Antigravity 三家零 Token 认证状态探测策略及登出时清除/覆写旧缓存的规则（若某家 CLI 无法零 Token 精确判定登录态，必须如实设计 `unknown` 语义并同步校准 spec/delta-spec，不可声称绝对可测）。
  2. 统一 `design.md` L124 与 `specs/gateway/agent-capabilities.md` L18 在 `unavailable`/`unprobed` 时的模型校验规则；并将 `worker-models.ts` 的 Windows `.cmd/.bat` 启动统一改用无 `shell: true` 的安全批处理包装。

##### `R1-C4`: `nano-host` / `nano-computer` 自动放行后缺失宿主侧来源与高危工具审批门禁，且 `nano-host` 遗漏 `agent_management`
- **位置**：`design.md` L129、L144、L213-229；`specs/gateway/global-agent.md` L12、L34-37；`docs/specs/gateway/tool-approval.md`。
- **证据（`origin/develop`）**：
  1. `design.md` L129 要求在 CLI 启动参数中对 `nano-host` 与 `nano-computer` 自动放行（对照 `packages/dsh-integration/src/local-workers/drivers.ts` L404 Codex `approval_mode: 'approve'` 与 L474 Claude `--allowedTools mcp__<server>__<tool>`）。一旦在 CLI 层自动放行，CLI **不会**就 `nano-host` 或 `nano-computer` 调用触发 `onPermission` 回调。
  2. `design.md` L144 仅设计了处理 CLI 升级上来的 `onPermission` 请求；`HostMcpGatewayOptions`（L214-228）仅提供静态 `isToolAllowed: (toolName: string) => boolean`，既未传入当前激活轮次的 `inputSource`（`user` / `schedule` / `heartbeat` / `proactive` / `external_event` / `credential_resume`），也未在 `HostMcpGateway` 内部设计高危产品工具审批与来源拦截层。
  3. 对照 `docs/specs/gateway/tool-approval.md` 与 `specs/gateway/global-agent.md` L34-37：`external_credential(request | clear | run_cli)`、`dynamic_mcp(mount | unmount)` 必须在 `external_event` / `schedule` / `heartbeat` 等无人值守轮次实施**独立 fail-closed（不受 `unattendedFallback: 'allow'` 影响）**；`clear`/`run_cli`/`mount`/`unmount`/动态代理的第三方 `mcp__*`（含 `dynamic_mcp(action="call")` 兜底入口！）以及 `computer_use` 高危动作须在有人值守下走人工审批卡或主人请求溯源（`computer.request`/`computer.claim`），在 `external_event` 下强制拒绝。此外，Claude Code `--allowedTools` 在启动时静态列举工具名，动态新增的顶层 `mcp__nano-host__<third_party>` 工具权限行为未对齐说明。
  4. `design.md` L129 的 `nano-host` 工具列表包含 `agent_creation`，但遗漏了 `packages/product-contracts/src/runtime-product-call.ts` L64 的 `agent_management`，会导致外部 CLI PA 无法执行 `specs/im/personal-agent.md` 要求的查看/修改名下其他独立 Agent 能力。
- **未修后果**：外部不可信事件或无人值守轮次可直接通过自动放行的 `nano-host` / `nano-computer` 越权调用 `computer_use`、`external_credential(run_cli)`、`dynamic_mcp(mount/call)` 等高危能力，破坏安全红线；外部 CLI PA 缺失 `agent_management` 工具。
- **修订要求**：
  1. 在 `CliMainRuntime` 与 `HostMcpGateway` 明确增加**当前轮次来源上下文（`ActiveTurnContext`：`inputSource`、`interactive`、`externalEvent`、`credentialResume`、`unattendedFallback`）**与**宿主侧确定性门禁/人工审批卡路由**：在 MCP `tools/call` 入口处强制执行 `external_credential` / `dynamic_mcp` / 代理第三方 `mcp__*`（含 `dynamic_mcp(action="call")`）与 `computer_use` 的来源隔离、fail-closed 拒绝与有人值守人工确认卡（`SingleThread` 走当前聊天、`Global/PA` 走泛化后的 `WorkerApprovals` 主人私聊）。
  2. 补齐 `nano-host` 工具清单中的 `agent_management`，并说明 `dynamic_mcp` 热挂新顶层工具在三家 CLI 权限白名单下的处理方式。

##### `R1-C5`: `SingleThread` 多会话绑定在热切换下未设计且 `handoff_state(agent_id PK)` 存在跨私聊隐私串话风险；`SingleThread` 未接线健康态上报
- **位置**：`design.md` L153、L161-163、L239-255、L293；`spec.md` L137-140、L232-236；`specs/gateway/agent-capabilities.md` L28-31。
- **证据（`origin/develop`）**：
  1. 在 `packages/personal-assistant/src/store.ts` 与 `single-thread.ts` 中，`Global` / `PA` 仅有一条根会话绑定（`conversationId = "global:<agentId>"`），而 **`SingleThread` 对每一个参与的私聊和群聊都持有独立的 `(agent_id, conversation_id) -> session_id` 绑定**。
  2. `design.md` L161/L239-255 将热交接快照定义为按 `agent_id` 主键单条存储（`handoff_state(agent_id PK, snapshot_json, created_at)`、`<agentHome>/runtime-handoff.json`），且 L163/L293 仅描述轮换单一“根 `sessionId`”。对于同时服务多个私聊/群聊的 `SingleThread` Agent：① 单一按 `agent_id` 存储的快照会把 A 私聊内容泄露给 B 私聊（跨会话隐私泄露），或丢弃其他会话交接；② 仅轮换单根 `sessionId` 会导致其余会话仍绑定旧 DSH `sessionId`，在 `RuntimePartitions` 触发 `Session runtime binding conflict`。
  3. 经 `git grep agent.health.report origin/develop` 核实，当前仅 `packages/personal-assistant/src/global-agent.ts` L389 上报健康态，`single-thread.ts` 完全没有健康态上报链路，且 `docs/specs/im/gateway-relay.md` L415 仅涵盖全局 Agent。`design.md` 未明确 `SingleThread` 外部 CLI 遇到 `cli_auth_required` / `cli_rate_limited` 时是否同步扩展 `SingleThread` 与 IM 健康态支持。
- **未修后果**：`SingleThread` 跨引擎热切换触发跨私聊隐私泄露或会话路由冲突；`SingleThread` 外部 CLI 登出/限流无健康态反馈。
- **修订要求**：
  1. 将 `handoff_state` 主键与快照文件粒度修正为 `(agent_id, conversation_id)`（Global/PA 对应 `global:<agentId>`，SingleThread 对应各自 `conversation_id`），并在 `DSH ↔ CLI` 与 `CLI ↔ CLI` 热切换流程中明确 `SingleThread` 全部活跃会话的空闲排水、按会话提取有界交接快照与批量轮换 `NodeStore` 绑定逻辑。
  2. 明确 `SingleThread` 外部 CLI 触发 `cli_auth_required` / `cli_rate_limited` 的健康态上报与 UI 呈现方案（同步接入 `agent.health.report` 并更新 `gateway-relay.md` / `web-chat-ux.md`，或明确其单聊错误反馈范围并与 `spec.md` 对齐）。

##### `R1-C6`: 能力依赖校验与 `DSH ↔ CLI` 字段切换语义未收口，且 Agent Context 遗漏 `nano-agent-management` Skill 同步与夜间筹划 `notes` 幻觉工具问题
- **位置**：`design.md` L25、L124、L163、L330-343、L416；`specs/gateway/agent-capabilities.md` L24、L32；`specs/im/personal-agent.md` L13-15。
- **证据（`origin/develop`）**：
  1. **能力依赖冲突**：`packages/product-contracts/src/capabilities.ts` L53-62 中 `plugin_management` 默认 `default_on: true`（依赖 `plugin_manager`/`cordis_inspect_*`），`intelligent_ui` 依赖 `tools: ['send_message', 'skill']`，`heartbeat` 依赖 `tools: ['read']`。`apps/node/src/configuration.ts` L241、`apps/im-server/src/agent-creation.ts` L250 与 `personal-agent.ts` L710 均直接强制校验该依赖图。`design.md` 未设计 `capabilities.ts` 如何按 `main_runtime` 排除 `plugin_management` 及适配外部 CLI 原生 `read`/`skill` 满足关系。
  2. **热切换字段语义矛盾 & 双指纹实现**：当已有 DSH Agent（携带 `model_fallbacks`、`approval_mode`、`features.plugin_management: true`、`worker_policy` 含 `dsh`）通过编辑页或 PA `agent_management(action="update", changes={ main_runtime: "codex" })` 局部 patch 切向外部 CLI 时，是 422 拒绝还是自动收敛/挂起上述字段？若破坏性清空，切回 DSH 时如何兑现“恢复既有插件与 DSH 高级能力”？另 `apps/im-server/src/control.ts` L109-120 存在独立于 `product-contracts` 的第二套 `candidateFingerprint()`，设计中未列出需同步维护。
  3. **Agent Context 审查发现（`agent-context-review` 设计模式）**：
     - 遗漏更新 `packages/personal-assistant/assets/personal-skills/nano-agent-management/SKILL.md`（PA 聊天查看/修改独立 Agent 的专用 Skill），导致 PA 模型无法获悉 `main_runtime` 字段及“切换主引擎属于高影响变更须先向主人确认”。
     - `packages/personal-assistant/src/proactive-coordinator.ts` L114-115 的夜间深筹划提示词 `<proactive-nightly-wake>` 直接指导模型调用 DSH 专属 `notes` 工具保存 `[Pending Morning Brief]` / `[Pending Proactive Handoff: <target>]`（`notes` 属 `capabilities.ts` L52 的 `contextWindowTools`，外部 CLI 主 Agent 无此工具），运行夜间主动规划将直接引发幻觉调用失败或丢失早报交接。
     - `design.md` §6 缺少外部 CLI 首轮系统指令与 `<nano-runtime-context>` 的具体模型可见样例，未阐明如何向模型无歧义传达 `is_owner`、`observer`/`participant`、`actor_risk`、`external_event` 与短 ID 边界，防止跨来源提权误判。
- **未修后果**：创建/切换外部 CLI Agent 被 `validateCapabilities` 拒绝或破坏配置可恢复性；PA 无法按文档与 Skill 正确管理其他 Agent 的 `main_runtime`；外部 CLI 夜间主动筹划稳定失败于不存在的 `notes` 工具。
- **修订要求**：
  1. 在 `design.md` 明确 `packages/product-contracts/src/capabilities.ts` 的 `main_runtime` 感知规则，补充 `apps/im-server/src/control.ts` `candidateFingerprint()` 同步点，并收口 `DSH → CLI → DSH` 切换时 `model_fallbacks`/`approval_mode`/`plugin_management`/`worker_policy` 的精确处理语义（明确拒绝还是自动收敛，及哪些工作区配置在切回 DSH 时自动恢复、哪些需重选）。
  2. 将 `packages/personal-assistant/assets/personal-skills/nano-agent-management/SKILL.md` 纳入 M3 同步范围；改造 `proactive-coordinator.ts`（或提供零 DSH 替代载体，如 `<agentHome>/memory/` 指定文件或轻量化持久化草稿机制），消除外部 CLI 夜间提示词对 DSH 专属 `notes` 工具的引用；并在 `design.md` §6 补充首轮系统指令与 `<nano-runtime-context>` 的脱敏模型可见样例。

##### `R1-C7`: 外部 CLI PA 跳过 `pa.review` 与 `personal-assistant.ts` 批量暂存不匹配，且编造不存在的 PA `project` 档位并遗漏 `im/auth-tenancy.md` 权威矩阵同步
- **位置**：`design.md` L32、L145、L318；`spec.md` L48、L66、L81、L134、L210；`specs/gateway/personal-agent.md` L37；`specs/im/agents-nodes.md` L40；`docs/specs/im/auth-tenancy.md` L185-204。
- **证据（`origin/develop`）**：
  1. **与权威权限矩阵直接冲突**：`docs/specs/im/auth-tenancy.md` L185 明确约定“**个人助手（PA，固定两档：`owner_only` / `team`）**，普通及全局 Agent 三档（`owner_only` / `project` / `team`）”；代码 `packages/product-contracts/src/im-personal-http.ts` 与 `onboarding-page.tsx` L55 均证实 PA 不存在 `project` 档位。与此同时，原权限矩阵中即使 PA 处于 `owner_only`，向同主人 `project`/`team` 普通助手转发消息也原本“强制经过独立披露审核”——外部 CLI PA 在该场景同样无独立披露审核，但当前提示口径只提不存在的 PA `project` 档，漏掉了 Onboarding Step 3（PA 默认 `scope = 'team'`！）和 `owner_only` PA 对外转发到同主人 `project`/`team` 助手的真实风险，且未为 `docs/specs/im/auth-tenancy.md` 补充 delta-spec 修订适用条件。
  2. **运行时滞留与审计失真**：在 `packages/personal-assistant/src/personal-assistant.ts`（L173-176、L250-350）与 `inbox-review.ts` 中，PA 非主人群消息会落入 `review_state = 'pending'` 暂存最长 10 分钟并在送审前发一次 `pa.input.context` IM 请求；仅靠 `CliMainRuntime` 在 `pa.review` 返回 `{ decision: 'allow' }` 无法避免 10 分钟无意义暂存与多余 IM 往返，且出站 `pa.action.verdict` 会把未审直通当作 `allow` 审结写入审计记录。
  3. **前端文件落点错误**：`design.md` L32 写修改 `src/IM/frontend/src/features/personal-agent/personal-agent-collaboration.tsx`，而该文件在 `origin/develop` 实为聊天内等待/安全事件通知条；PA 设置与协作档位界面位于 `personal-agent-settings.tsx`、`agent-behavior-fields.tsx`（`CollaborationScopeField`）与 `onboarding-page.tsx`。
- **未修后果**：权威权限矩阵与多份 delta-spec 口径冲突、编造无效档位分支、遗漏 Onboarding Step 3 与同主人跨档转发风险提示；外部 CLI PA 群消息无故延迟 10 分钟并产生失真审计记录。
- **修订要求**：
  1. 修正 `design.md`、`specs/gateway/personal-agent.md`、`specs/im/agents-nodes.md`（并标注建议与 `spec.md` 口径对齐）：移除不存在的 PA `project` 档表述，改为准确覆盖 PA `team` 档（含 Onboarding Step 3 默认选 `team` 时）及 `owner_only` PA 向同主人 `project`/`team` 助手转发时的无独立披露审核风险提示；补充 `specs/im/auth-tenancy.md` delta-spec 更新权威矩阵表的披露审核适用条件（限定于 `main_runtime = "dsh"`）。
  2. 在 `packages/personal-assistant/src/personal-assistant.ts` / `global-agent.ts` 明确：当 `config.mainRuntime !== 'dsh'` 时，在完成 `pa.source.admit` 确定性身份/排除/屏蔽校验后直接跳过 10 分钟批量暂存与 `pa.input.context` 往返立即准入 Inbox；明确外部 CLI PA 出站 `pa.action.*` 的审核跳过/审计标记语义（例如在 `pa.action.verdict` 或 `pa.action.commit` 显式区分 `external_cli_self_governed`）。
  3. 将前端修改文件清单中的 `personal-agent-collaboration.tsx` 更正为 `personal-agent-settings.tsx`、`agent-behavior-fields.tsx` 与 `onboarding-page.tsx`。

---

#### WARNING

##### `R1-W1`: `design.md` 与 delta-spec 之间存在 3 处直接口径冲突（休眠超时、Dreaming 受保护文件路径、热切换确认交互）
- **位置**：
  - 休眠阈值：`design.md` L152、L306 vs `specs/gateway/global-agent.md` L40；
  - Dreaming 路径：`design.md` L154 vs `specs/gateway/agent-capabilities.md` L39、L41；
  - 切换确认：`design.md` L318 vs `specs/im/agents-nodes.md` L45、`specs/im/ios-client.md` L17。
- **证据（`origin/develop`）**：
  1. 休眠超时：`design.md` 写默认 **4 分钟**，`specs/gateway/global-agent.md` 写默认 **15 分钟**。
  2. Dreaming 剔除路径：`packages/dsh-integration/src/knowledge/memory-documents.ts` L533 与 `dreaming.ts` L162 证实真实相对路径为 `knowledge/proactivity-signals.md`（即 `<agentHome>/memory/knowledge/proactivity-signals.md`）。`specs/gateway/agent-capabilities.md` L39 误写为 `memory/proactivity-signals.md`（漏掉 `knowledge/` 目录），直接按 delta-spec 实施会漏删该受保护文件并导致内部行为信号泄露给 Dreaming 沙箱！
  3. 热切换保存交互：`design.md` L318 写“保存区上方展示明确内联提示”，而 `specs/im/agents-nodes.md` L45 与 `specs/im/ios-client.md` L17 均要求“保存前弹出清晰确认提示，用户确认后应用切换”。
- **未修后果**：实施者与测试验收标准对立；更严重的是 `proactivity-signals.md` 路径写错会导致沙箱安全隔离失效。
- **修订要求**：统一休眠默认阈值、将 `specs/gateway/agent-capabilities.md` L39/L41 修正为 `memory/knowledge/proactivity-signals.md`（相对 `memory/` 为 `knowledge/proactivity-signals.md`），并统一 Web/Desktop/iOS 热切换确认交互形式（建议与现有 `confirmScopeWiden` 一致采用确认弹窗或明确统一为内联提示并同步修改 delta-spec）。

##### `R1-W2`: Work 与 Trajectory 契约落点缺失 `global_main` 运行时标记、历史主会话 `retired` 轮换语义与 Desktop `trajectory.authorize` 守卫
- **位置**：`design.md` L29、L163、L198-202；`specs/im/agent-work.md` L35-36。
- **证据（`origin/develop`）**：
  1. `apps/im-server/src/work-records.ts` L202 与 `work-summaries.ts` L240 仅在 `scope === 'worker'` 时落库和投影 `runtime`，`currentMainSql`（`work-records.ts` L37）靠 `COALESCE(json_extract(payload,'$.retired'),0)=0` 查当前主会话。`design.md` 未定义 `session_registered` 为 `global_main` 扩展 `runtime` 字段，也未定义 `DSH ↔ CLI` 切换时如何将旧 `global_main` 标为 `retired` 并让历史 DSH 会话继续支持原生轨迹（`specs/im/agent-work.md` L36 明确要求）。
  2. `apps/im-server/src/trajectory.ts` L153 将 `prepare()` 的所有错误压为通用 `404 '该执行不可访问或节点离线'`，未定义 `specs/im/agent-work.md` L35 要求的结构化不可用错误码/状态码；同时 L158 的 `trajectoryHttp.authorize`（Crewden Desktop 本机直读原生轨迹接口）未在 `design.md` 中列入守卫范围。
- **未修后果**：热切换后 `Work` 无法区分历史 DSH 会话与当前 CLI 会话的原生轨迹资格，`currentMainSql` 可能返回旧主会话，Desktop 本地轨迹直读可能对外部 CLI 会话越过检查或报误导性错误。
- **修订要求**：明确 `WorkEvent` `session_registered`（扩展 `global_main` 的 `runtime`）与主会话退场（`retired`）同步契约；在 `im-trajectory-http.ts` / `trajectory.ts` 明确定义外部 CLI 会话的结构化不可用响应（覆盖 `prepare` 与 Desktop `authorize` 两处入口）。

##### `R1-W3`: 前端体验与原型边界缺口：未提供现有入口基线观察，且 Onboarding Step 2 双路径一屏化布局与 Agent 编辑页多提示条层级未充分对齐
- **位置**：`design.md` §5（L311-321）。
- **证据（`origin/develop` & `prototype-and-runbook.md`）**：
  1. `docs/specs/im/desktop-client.md` 明确要求“桌面视口一屏化认证与首次引导”；现有 `onboarding-page.tsx` Step 2 已包含标题、已连电脑状态与 `ModelServicesPanel` 完整表单。`design.md` L317 计划在 `ModelServicesPanel` 顶部直接新增并行卡片区（含多个 CLI 徽章、状态、刷新检测按钮、选用入口及双无态说明），极易在 Desktop 默认视口高度与窄屏下把 API 表单整体挤出首屏、引发双路径主次混乱。
  2. Agent 创建/编辑页在模型区同时引入“主运行引擎”选择器、动态隐藏/置灰区域、权限信息条、PA 琥珀色风险条与切换确认交互，但 `design.md` §5 既未给出任何现有受影响页面的基线画面观察或明确的基线缺口声明（违反 `prototype-and-runbook.md` §继承现有产品明确增量），也未说明多条提示并存时的信息层级与精简约束（`Let the UI speak for itself`）。
- **未修后果**：M3 实施阶段才暴露 Desktop 一屏化溢出或表单提示条堆砌返工，且 Gate 4 前端体验审查缺乏清晰的设计对齐基线。
- **修订要求**：按 `prototype-and-runbook.md` 补充对受影响入口（Onboarding Step 2/3、Agent 编辑页、Work 页签、健康横幅）的基线观察或明确记录视觉基线缺口；针对 Onboarding Step 2 双路径布局（含 Desktop 默认窗口高度与双无态）与 Agent 编辑页主引擎切换区块，提供局部布局对照/结构化线框或最小局部 `prototype.html` 对齐主次层级与空间占用（注意不为此强行制造整站原型）。

##### `R1-W4`: `CliMainRuntime` 必需 `RuntimePort` RPC 清单、混合历史永久删除、CI/发包/Desktop 本地就绪契约及健康态权威 spec 同步未覆盖
- **位置**：`design.md` L11-33、L210-256、L367-381、L414-416。
- **证据（`origin/develop`）**：
  1. 核查 `apps/node/src/main.ts`（L530-750）与 `packages/product-contracts/src/runtime-rpc.ts`，`CliMainRuntime`（或 `apps/node` 针对外部 CLI 分区的路由）还必须明确处理大量被调用的 RPC：`configuration.role`（`ROLE.md` 读写）、`configuration.usage`（禁用 Feature/Cron 前占检）、`configuration.restrictChat`（撤销会话权限时同步清理 `PendingContextBuffer`）、`knowledge.usage`、`knowledge.facts`/`acknowledge`（驱动 `KnowledgeUpdates` 推送 Dreaming 回执）、`workflow.pending`/`acknowledge`、`session.cancel`、`session.command`（`/compact`/`/effort`/`/workflows` 对外部 CLI 的明确降级反馈）、`session.fork`（明确拒绝不支持）、`session.export`、`session.recovery.probe`、`worker.thread.*`（`feat-907` 话题直交 Worker）、`task.execution.*`、`update.prepare`/`release`、`credential.handoff.*`、`runtime.timezone`/`runtime.clock.advance`。
  2. 永久删除（`apps/node/src/agent-deletion.ts`）：未说明曾经历 `DSH ↔ CLI` 切换、同时留有历史 DSH 会话与 CLI 账本的 Agent 如何两路分别安全清理。
  3. 工程发包与本地桥接：新增 `packages/cli-runtime` 后，未列出 `scripts/ci_change_scope.py`、`scripts/build-node-release.mjs`、`scripts/desktop_archive_graph.py`、`scripts/contract-inventory/`、`apps/node/src/local-connection.ts`（Desktop 检查零 API 节点 `ready` 态）与 `apps/node/src/local-bridge.ts` 的具体适配项。
  4. 健康态权威 spec：新增 `cli_auth_required` / `cli_rate_limited` 分类与横幅交互改动了 `docs/specs/im/gateway-relay.md`（健康态上报）与 `docs/specs/im/web-chat-ux.md`（健康态横幅）的适用条款，当前未补充对应 delta-spec。
- **未修后果**：运行期点击编辑 `ROLE.md`、撤销会话权限、发送 `/compact`、删除切换过的 Agent 或触发节点升级时抛出未实现 RPC 异常；Desktop 打包或 CI scope 漏跑 `packages/cli-runtime`；权威 spec 出现健康态分类漂移。
- **修订要求**：补全 `CliMainRuntime` 对上述全量 `RuntimePort` 方法的处置矩阵（实现 / 委托 / 明确不支持错误码），补充混合历史 Agent 删除流程、CI/Desktop 打包/本地就绪核对项，以及 `specs/im/gateway-relay.md`、`specs/im/web-chat-ux.md` 的 delta-spec。

##### `R1-W5`: `Runbook for Reviewer` 命令与接口路径错误、`CliMainRuntime` 进程边界与跨分区 `ComputerHost` 表面锁未决、Gate 4 三协议 Context 覆盖不足
- **位置**：`design.md` L11-13、L49、L119、L364-365、L397-408。
- **证据（`origin/develop`）**：
  1. **Runbook 不可执行**：`design.md` L401 将健康检查写为 `<web_url>/api/health`（`scripts/e2e-up.sh` L352 与 `apps/im-server` 实际路径为 `/health`），L402 将停止命令写为 `./scripts/e2e-down.sh --state <isolated_state.json>`（`scripts/e2e-down.sh` L9-11 仅接受 `--wt <dir>`，传 `--state` 直接 `exit 2`），且未交代如何用 `--wt <dir> --main-config <cfg>` 启动零 API 隔离栈（并核实 `scripts/e2e-up.sh` 在 `llm.providers: []` 时可正常完成启动）。
  2. **进程边界与跨进程 `ComputerHost` 锁冲突**：`design.md` L13 允许 `apps/node` 直接导入 `@nano/cli-runtime`（隐含进程内运行），而 DSH 分区在独立子进程中运行；`packages/dsh-integration/src/computer/host.ts` L105 的 `surfaceLocks` 为纯内存队列，同节点混跑 DSH Agent 与外部 CLI Agent 并发操作浏览器/桌面时会失去互斥锁；且未说明 `CliMainRuntime` 进程内运行 vs 独立受管子进程的隔离权衡及修订后的 `SPEC.md` 精确表述。
  3. **Gate 4 三协议 Context 覆盖**：Codex（`developerInstructions` + `turn/steer`）、Claude Code（`--append-system-prompt-file` + `--disallowedTools` + `--include-partial-messages` + Coalescing Queue）与 Antigravity（ACP `_meta` + Coalescing Queue）三家协议差异极大且验收前置已确认三者本机均在位（L408）；编组 1 仅测“至少 1 条真实本机 CLI”无法覆盖另外两家协议的真实上下文注入与禁令生效情况。
- **未修后果**：Gate 4 Reviewer 照 Runbook 执行直接报错；混跑节点并发使用 Computer Use 互相抢占焦点/标签页；未实测的另外两家 CLI 协议易在真机暴露参数/注入不兼容。
- **修订要求**：修正 Runbook 准确启动/停止/健康检查命令与零 API `e2e-up.sh` 用法；明确 `CliMainRuntime` 进程模型与跨分区 `ComputerHost` 表面互斥机制（如由 `apps/node` 统一仲裁或跨进程锁）；将编组 1 真实模型取证扩展为“1 家主 CLI 全旅程 + 另外 2 家本机 CLI 各自至少 1 次真实指令注入/工具调用/原生子代理禁令烟雾验证”。

---

### Recommendations

- **`R1-R1`**: 在 `design.md` 为 `<agentHome>/downloads/inbox/` 入站图片/附件落盘补充容量上限或 TTL 定期清理策略（如按总大小/天数 LRU 回收），避免长期运行的外部 CLI 主 Agent 无限堆积本地媒体副本。
- **`R1-R2`**: 在 M1 设计中补充三家外部 CLI（Codex JSON-RPC error、Claude `result`/`is_error`、Antigravity ACP error 及非零退出 stderr）到 `cli_auth_required` / `cli_rate_limited` 的结构化分类规则表，并明确其与 `packages/product-contracts/src/agent-health.ts` 中 `classifyAgentFailure` 的脱敏与优先级衔接。


### Author Resolutions

- **`R1-C1` (`accepted`)**: 核实 `origin/develop` `cron-owners.ts`、`credentials/handoff-service.ts`、`mcp/dynamic-mcp.ts` 确实强依赖 Cordis 与 `@deepseek-ai/dsh-*`。已在 `design.md`（§现状分析、§架构总览、§关键决策 1、§一次性部署迁移、§Milestones M1/M2）、`specs/gateway/heartbeat-cron.md`、`specs/gateway/agent-capabilities.md` 明确拆分：仅抽离纯 TS 模块（`CliDrivers`/`CliSkills`/`WorkDetails`/`MemoryDocuments`/`RoleDocument`/`ComputerBackends`/`redaction`/`cli-runner`/`keys`/`target-binding`/`LocalCliWorkers`），并新建零 DSH 节点侧权威宿主服务 `HostScheduler`（SQLite + 零 DSH RFC 5545/TZID/DST + `LogicalClock` + 30 天投递历史）、`HostCredentialVault`（AES-256-GCM `0o600` + `credential-grants.sqlite3`）与 `HostDynamicMcpProxy`（复用仓内 `@modelcontextprotocol/client`）；启动时自动幂等导入既有 DSH 定时/凭据/动态 MCP 存储（保留原 DSH 文件不删以保无损回退），DSH 侧改为薄桥接走反向 host RPC 共用唯一权威存储。
- **`R1-C2` (`accepted`)**: 核实 `runtime-partitions.ts` `available` 与 `model-setup.ts` `model.setup.catalog`、`im-personal-http.ts` `createBody`、`personal-agent.ts` `plugin_management` 及 `onboarding.ts`/`onboarding-page.tsx` 断点均属实。已在 `design.md`（§现状分析、§关键决策 2、§接口与数据流 1、§Milestones M1/M3）、`specs/gateway/service-lifecycle.md`、`specs/im/agents-nodes.md` 闭环：① 引入分区生命周期 `'dormant'` 态，`RuntimePartitions.available` 仅校验活跃非 `dormant` 分区，`model.setup.*` 与 `update.prepare` 仅面向活跃 DSH/活跃分区；② 导出零 DSH 静态 `builtin-model-catalog` 供 `model.setup(action="status")` 零 DSH 直返，仅显式配置/测试/登录 API 时按需激活 DSH 探针；③ 扩展 `im-personal-http.ts`（`createBody`）与 `personal-agent.ts` 支持 `main_runtime`/`default_model`/`reasoning_effort` 且外部 CLI PA 不强开 `plugin_management`；④ 闭合 `GET /im/v1/onboarding`（纯 DB 含 `main_runtime`）+ `POST /im/v1/nodes/:node_id/setup`（`SetupStatus.main_runtimes` + `action: "refresh_cli"`）与 `OnboardingPage` Step 2 完成状态机。
- **`R1-C3` (`accepted`)**: 实机核实三家外部 CLI 均内置零 Token 认证状态子命令：`codex login status`（exit 0/非零）、`claude auth status`（JSON `loggedIn` + `loginExpiresAt`）、`agy login --status`（exit 0/1）。已在 `design.md`（§关键决策 3、§接口与数据流 1、§Milestones M1）、`specs/gateway/agent-capabilities.md`、`specs/im/agents-nodes.md` 补全：`WorkerRuntimeCatalogItem` 扩展 `auth_status`/`ready_for_main`/`unready_reason`/`auth_checked_at`；信任 `worker-models-cache.json` 前先测认证探针，登出立即清除旧缓存模型；统一 `design.md` 与 `specs/gateway/agent-capabilities.md` 在 `unavailable`/`unprobed` 时的模型透传校验口径；并将 `apps/node/src/worker-models.ts` `spawnForProbe` 纳入 M1 去除 `shell: isWindowsBatch`。
- **`R1-C4` (`accepted`)**: 核实 CLI 自动放行 `nano-host`/`nano-computer` 后不会回调 `onPermission`，且工具清单漏了 `agent_management`。已在 `design.md`（§关键决策 4、§接口与数据流 2/3、§Milestones M1）与 `specs/gateway/global-agent.md` 补全：在 `HostMcpGateway` 内引入 `ActiveTurnContext` 与强制门禁 `HostToolSecurityGate`，在 `tools/call` 入口对 `external_credential(request|clear|run_cli)`、`dynamic_mcp(mount|unmount|call)` 与代理第三方 `mcp__*`（零绕过）、`computer_use`、`propose_event_source`、`agent_creation`/`agent_management` 强制执行外部事件/无人值守独立 fail-closed 与有人值守人工审批卡；补齐 `agent_management` 工具并说明三家 CLI 动态工具权限兼容（Claude `--allowedTools mcp__nano-host__*` + 静态注册 `dynamic_mcp(action="describe"|"call")` 兜底）。
- **`R1-C5` (`accepted`)**: 核实 `SingleThread` 按 `(agent_id, conversation_id)` 持有独立 `SessionBinding` 且 `single-thread.ts` 未接入健康态上报。已在 `design.md`（§关键决策 6、§接口与数据流 2/3、§Milestones M2）、`spec.md`、`specs/gateway/agent-capabilities.md`、`specs/gateway/global-agent.md`、`specs/im/gateway-relay.md`、`specs/im/web-chat-ux.md` 修正：将 `handoff_state` 迁至 Node 持有的 `<nodeStateDir>/handoffs.sqlite3` 并以 `(agent_id, conversation_id)` 为复合主键，补齐 `SingleThread` 枚举全部绑定、按会话隔离提取快照与批量轮换 `session_id` 的完整流程；同步为外部 CLI `SingleThread` 接入 `agent.health.report` 与单聊异常横幅。
- **`R1-C6` (`accepted`)**: 核实 `capabilities.ts`、`control.ts` 第二套 `candidateFingerprint()`、`nano-agent-management/SKILL.md` 及 `proactive-coordinator.ts` L114-115 `notes` 依赖均属实。已在 `design.md`（§关键决策 5/7、§接口与数据流 1、§Agent Context Engineering 含脱敏首轮指令与 `<nano-runtime-context>` 样例、§Milestones M1–M3）与 `specs/gateway/agent-capabilities.md`、`specs/gateway/global-agent.md` 全面收口：`capabilities.ts` 引入 `dshOnly`（`plugin_management`）与外部 CLI `read`/`skill` 原生满足；同步 `control.ts` `candidateFingerprint()`；明确显式非法配置 `422` vs 热切换字段自动收敛且保留磁盘工作区插件文件；将 `nano-agent-management/SKILL.md` 纳入 M3 同步；`proactive-coordinator.ts` 对外部 CLI 改用 `<agentHome>/memory/proactive/pending-*.md`（受 Dreaming 物理保护）消除 `notes` 幻觉。
- **`R1-C7` (`accepted`)**: 核实 `docs/specs/im/auth-tenancy.md` 权威矩阵规定 PA 固定两档（`owner_only` / `team`）无 `project` 档，且 `personal-assistant.ts` 存在 10 分钟群消息暂存、`personal-agent-collaboration.tsx` 文件路径有误。已在 `spec.md`、`design.md`（§现状分析、§关键决策 5、§UX Grounding）、`specs/gateway/personal-agent.md`、`specs/im/agents-nodes.md`、`specs/im/ios-client.md` 移除 PA `project` 档表述，精准覆盖 PA `team` 档（含 Onboarding Step 3 默认选中 `team`）及 `owner_only` PA 向同主人 `project`/`team` 助手转发两类真实无审风险；新增 `specs/im/auth-tenancy.md` 同步修订权威矩阵；在 `personal-assistant.ts` 明确外部 CLI PA 经 `pa.source.admit` 后直接跳过 10 分钟暂存快速准入 Inbox，出站记录 `review_mode: "external_cli_self_governed"`；更正前端修改清单为 `personal-agent-settings.tsx`、`agent-behavior-fields.tsx` 与 `onboarding-page.tsx`。
- **`R1-W1` (`accepted`)**: 已在 `design.md`（全文 + 时序图 + 状态图）与全部相关 delta-spec 统一三处口径：① 空闲休眠默认阈值统一为 **15 分钟**（`900_000 ms`）；② Dreaming 受保护路径修正为 **`memory/knowledge/proactivity-signals.md`**（相对 `memory/` 为 `knowledge/proactivity-signals.md`）并叠加 `memory/_index.md` 与 `memory/proactive/`；③ 热切换保存交互在 Web/Desktop/iOS 统一为保存前**确认弹窗（`confirmRuntimeSwitch`，与 `confirmScopeWiden` 同范式）**。
- **`R1-W2` (`accepted`)**: 核实 `work-records.ts` L193 仅放行 PA 退场及 `trajectory.ts` 未覆盖 `authorize` 与结构化错误。已在 `design.md`（§关键决策 6、§接口与数据流 1、§Milestones M3）与 `specs/im/agent-work.md`、`specs/im/desktop-client.md` 补全：`session_registered` 为 `global_main` 记录 `runtime`，放宽合法热切换（`retired_reason: "runtime_switch"`）同时支持普通 Global Agent 与 PA 标记旧会话 `retired` 保留旧 DSH 原生轨迹；`trajectory/prepare` 与 Desktop `trajectory/authorize` 双入口对外部 CLI 会话统一返回 `409 { code: "trajectory_unsupported_for_runtime", runtime, message }`。
- **`R1-W3` (`accepted`)**: 已在 `design.md` §5 补充代码基线观察与显式 Stage 2 视觉基线缺口声明（Gate 4 编组 2 必留真实浏览器截图）；将 Onboarding Step 2 改设计为约 44px 高的**紧凑双页签切换条**（`使用本机 CLI (免 API)` | `配置 LLM API`）满足 Desktop 一屏化引导要求；收紧 Agent 编辑页提示层级（普通 CLI 仅 1 行静默说明、PA 仅 1 条紧凑琥珀色提示、切引擎统一走确认弹窗，杜绝多横幅堆叠）。
- **`R1-W4` (`accepted`)**: 已在 `design.md` §2 补全 `CliMainRuntime` & `RuntimePartitions` 覆盖全部 `runtime-rpc.ts` / `runtime-control-rpc.ts` 的处置矩阵；在 `design.md` 与 `specs/gateway/service-lifecycle.md` 补全混合历史 Agent 两路永久删除协议；在 `design.md` §现状分析与 M1/M3 补全 `scripts/ci_change_scope.py`、`scripts/build-node-release.mjs`、`scripts/desktop_archive_graph.py`、`scripts/contract-inventory/package-exports.ts`、`apps/node/src/local-admin.ts`/`local-connection.ts`/`local-bridge.ts` 适配项；新增 `specs/im/gateway-relay.md` 与 `specs/im/web-chat-ux.md` 权威健康态 delta-spec 并更新 `specs/im/spec.md`。
- **`R1-W5` (`accepted`)**: 已修正 `design.md` `Runbook for Reviewer`：健康检查路径改为 `http://127.0.0.1:$IM_PORT/health`，零 API 隔离栈启停改为 `./scripts/e2e-up.sh --wt <dir> --main-config <zero_api_cfg.yaml>` 与 `./scripts/e2e-down.sh --wt <dir>`（M1/M3 同步核验 `e2e-up.sh` 对 `llm.providers: []` 的兼容性）；明确 `CliMainRuntime` 进程内装配 + 隔离外部 CLI 子进程模型及 `apps/node` 跨分区 `NodeSurfaceLockCoordinator`（DSH 子进程经反向 host RPC `host.computer.lock.acquire`/`release` 仲裁）；将 Gate 4 编组 1 实测扩充为“1 家主 CLI 全旅程 + 另外 2 家本机 CLI 各自真实指令注入/`nano-host` 工具/原生子代理禁令烟雾验证”。
- **`R1-R1` (`accepted`)**: 已在 `design.md` §关键决策 4 与 `specs/gateway/global-agent.md` 为 `<agentHome>/downloads/inbox/` 补充 TTL 7 天 + 单 Agent 256 MiB 上限的 LRU 清理策略（跳过活跃轮次与 `PendingContextBuffer` 引用文件）。
- **`R1-R2` (`accepted`)**: 已在 `design.md` §关键决策 6 补充 Codex / Claude Code / Antigravity 三家 CLI 到 `cli_auth_required` / `cli_rate_limited` 的结构化分类规则表及与 `classifyAgentFailure` / `sanitizeFailureDetail` 的优先级衔接。


---

## Round 2

### Metadata

- **reviewer_target**: Gate 2 独立设计复审（`change-design-reviewer` + 并入 `agent-context-review` 设计模式 + `frontend-experience-review` 设计模式）
- **reviewer_identity**: Independent Design Reviewer subagent (`3e892d39-c33b-4118-8e05-00d7fbf4dcfb`)
- **baseline**: `origin/develop` (`ca838e4be5894d36a556cd9fb79efb2f6491a9dd`)
- **review_mode**: `full`
- **mode_reason**: 本轮修订触及 `spec.md`、`design.md` 全部核心架构边界与共享接口（新建零 DSH 权威宿主服务、`dormant` 分区、三家认证探针、`HostToolSecurityGate`、多会话热切换、全量 RPC 矩阵、Milestones），并新增 3 份权威 delta-spec、修订 11 份 delta-spec，按规范采用 `full` 全量复审
- **started_at**: `2026-12-11T00:54:06+09:00`
- **completed_at**: `2026-12-11T00:56:10+09:00`
- **duration**: `2m 4s`

### Verdict

**Changes Requested (Issues Found)** — `2 CRITICAL / 1 WARNING`（Round 1 全部 12 项历史问题及 2 项建议均已落实闭环；复审在 Round 2 新增设计细节中发现 2 项 `CRITICAL` 与 1 项 `WARNING` 新缺陷）

### Coverage 与证据

1. **Round 2 新增技术断言实证核查（`origin/develop` `ca838e4be` + 本机只读核验）**：
   - `@modelcontextprotocol/client` 复用核查：`git grep "@modelcontextprotocol" origin/develop` 确认 `packages/dsh-integration/package.json` L100 与 `pnpm-lock.yaml` 已锁定 `@modelcontextprotocol/client@2.2.0`，声明属实。
   - 三家 CLI 认证探测子命令核查：本机只读 `--help` / JSON key 核验确认 `codex login status`、`claude auth status --json`（含 `loggedIn`、`loginExpiresAt` 键）与 `agy login --status`（0 已登录 / 1 未登录）均真实存在。
   - Onboarding 路由核查：`origin/develop:packages/product-contracts/src/im-onboarding-http.ts` L33 确认路由为 `POST /im/v1/nodes/:node_id/setup`，声明属实。
   - `work-records.ts` 退场守卫核查：`origin/develop:apps/im-server/src/work-records.ts` L193 确认当前确实仅允许 `personal_agent_bindings` 执行旧主会话 `retired` 替换，放宽普通 Global Agent `runtime_switch` 落点准确。
   - **发现 3 处 Round 2 新增方案中的具体代码冲突**：
     1. 存量 DSH 定时存储真实路径在 `origin/develop:packages/dsh-integration/src/cron-owners.ts` L378 为 `join(partitionHome, 'schedules', sha256(agentId))`（`.credentials.yaml` 与 `nano_dynamic_mcp` 亦在 `<partitionHome>`），而非 `design.md` L138/L488 所写 `<agentHome>/storage/schedule*`；且新建 `HostCredentialVault` 密文与主密钥未移出 `<agentHome>` 也未纳入 `credentials/guard.ts` 护栏（`R2-C1`）。
     2. `origin/develop:packages/dsh-integration/src/knowledge/memory-documents.ts` L28-29、L393-403 严格限制 `<agentHome>/memory/` 顶层目录集合，把外部 CLI 夜间筹划草稿放在 `<agentHome>/memory/proactive/` 会直接破坏 `MemoryDocuments.consolidationIssues()` 校验与 Git 工作区（`R2-C2`）。
     3. `design.md` L191 对 `DSH → CLI` 切换时 `worker_policy` 剔除 `'dsh'` 错加了“若节点无 LLM API”前提且未处理剔除后空数组，另 L46 文件路径错写为 `features/agents/agent-behavior-fields.tsx`（`R2-W1`）。
2. **全部 15 份 delta-spec 锚点与 Scenario 保留核查**：
   - 脚本自动化核查全部 10 份含 `MODIFIED Requirements` 的 delta-spec（含新增的 `im/auth-tenancy.md`、`im/gateway-relay.md`、`im/web-chat-ux.md`），全部 canonical 锚点精确匹配、全部既有 Scenario 完整保留；`gateway/spec.md` 与 `im/spec.md` 索引计数与描述同步一致。
3. **专项能力设计模式复核**：
   - **`agent-context-review`（设计模式）**：Round 1 指出的 `nano-agent-management/SKILL.md` 遗漏、首轮指令/`<nano-runtime-context>` 模型可见样例及三协议 Gate 4 实测覆盖均已补齐；但夜间筹划 `notes` 替代载体路径 `<agentHome>/memory/proactive/` 与 `MemoryDocuments` 正式记忆仓库约束冲突，需按 `R2-C2` 迁至 `<agentHome>/proactive/`。
   - **`frontend-experience-review`（设计模式）**：Stage 2 视觉基线缺口已显式声明，Onboarding Step 2 改为 ~44px 紧凑双页签满足 Desktop 一屏化要求，Agent 编辑页收紧为单条精简提示 + `confirmRuntimeSwitch` 确认弹窗（与 iOS `Alert` 对齐），PA 风险口径与 `im/auth-tenancy.md` 两档权限矩阵完全一致，无遗留前端体验阻塞项。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核查证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md` L19-24/L58-70/L135-142 明确区分纯 TS 抽离与新建零 DSH 权威宿主服务，验证 `@modelcontextprotocol/client@2.2.0` 已在仓内锁定，补全 DSH 薄桥接与自动幂等导入设计。（注：新增具体落盘路径与防读取护栏缺陷单列为 `R2-C1`） | `closed` |
| `R1-C2` | `accepted` | `design.md` L144-154、L250-260、`specs/gateway/service-lifecycle.md`、`specs/im/agents-nodes.md` 完整闭合 `dormant` 懒分区、`RuntimePartitions.available`、零 DSH 静态 `builtin-model-catalog`、`SetupStatus.main_runtimes` + `refresh_cli`、`im-personal-http.ts` `createBody` 与 Onboarding Step 2/3 状态机 | `closed` |
| `R1-C3` | `accepted` | 实机验证三家零 Token 认证探针真实存在；`design.md` L156-165、L232-238 与 `specs/gateway/agent-capabilities.md` L12/L18 补齐认证就绪字段、登出清缓存、统一模型校验口径并去除 `worker-models.ts` `shell: isWindowsBatch` | `closed` |
| `R1-C4` | `accepted` | `design.md` L167-182、L275-304 与 `specs/gateway/global-agent.md` L35-39 补齐 `ActiveTurnContext` + `HostToolSecurityGate` 强制门禁矩阵（覆盖 `external_credential`/`dynamic_mcp(action="call")`/代理第三方 `mcp__*`/`computer_use`）并补回 `agent_management` | `closed` |
| `R1-C5` | `accepted` | `design.md` L198-200、L213、L312-315 与 `specs/gateway/agent-capabilities.md`、`specs/im/gateway-relay.md`、`specs/im/web-chat-ux.md` 将 `handoff_state` 修正为 `(agent_id, conversation_id)` 复合主键、补全 `SingleThread` 多会话轮换并接入 `single-thread.ts` 健康态上报 | `closed` |
| `R1-C6` | `accepted` | `design.md` L184-191、L217、L409-446 补齐 `capabilities.ts` 引擎感知、`control.ts` 双指纹同步、热切换字段语义、`nano-agent-management/SKILL.md` 同步与模型可见样例。（注：夜间筹划替代目录放在 `memory/proactive/` 的新冲突单列为 `R2-C2`） | `closed` |
| `R1-C7` | `accepted` | `spec.md`、`design.md` L192-195 及全部 delta-spec 已移除不存在的 PA `project` 档，新增 `specs/im/auth-tenancy.md` 对齐权威矩阵并覆盖 Onboarding Step 3 与 `owner_only` 跨档转发风险；`personal-assistant.ts` 跳过 10 分钟暂存并记录 `external_cli_self_governed` 审计 | `closed` |
| `R1-W1` | `accepted` | 全文与全部 delta-spec 已统一：15 分钟（`900_000 ms`）默认休眠、Dreaming 受保护路径 `memory/knowledge/proactivity-signals.md`、Web/Desktop/iOS 保存前确认弹窗（`confirmRuntimeSwitch` / `Alert`） | `closed` |
| `R1-W2` | `accepted` | `design.md` L201-204 与 `specs/im/agent-work.md`、`specs/im/desktop-client.md` 补全 `global_main` `runtime`+`retired`（覆盖普通 Global 与 PA）及 `trajectory/prepare` + Desktop `trajectory/authorize` 双入口 `409 trajectory_unsupported_for_runtime` | `closed` |
| `R1-W3` | `accepted` | `design.md` §5（L385-395）补充代码基线与 Stage 2 视觉基线缺口声明，Onboarding Step 2 改为 ~44px 紧凑双页签满足 Desktop 一屏化，Agent 编辑页收紧为单条精简提示 + 弹窗确认 | `closed` |
| `R1-W4` | `accepted` | `design.md` L14、L318-328 与 M1/M3 补全 `RuntimePort` 全量 RPC 处置矩阵、混合历史删除协议、CI/发包/归档/本地桥接适配及 `specs/im/gateway-relay.md` / `web-chat-ux.md` | `closed` |
| `R1-W5` | `accepted` | `design.md` L136、L141、L463、L499-510 修正 Runbook 为 `/health`、`.e2e-ports.env`、`--wt` 与 `--main-config`，明确进程模型与 `NodeSurfaceLockCoordinator` 跨进程表面锁，并将 Gate 4 实测扩充覆盖全部三家本机 CLI 协议 | `closed` |
| `R1-R1` / `R1-R2` | `accepted` | `design.md` L182（7 天 / 256 MiB LRU）与 L207-212（三家 CLI 错误分类表与优先级）已完整采纳 | `closed` |

---

### Issues

#### CRITICAL

##### `R2-C1`: 存量 DSH 定时/凭据/动态 MCP 导入路径与 `origin/develop` 实际落盘路径不符，且新建 `HostCredentialVault` 密文与密钥未纳入 DSH 防读取护栏
- **位置**：`design.md` L24、L138-140、L488、L497。
- **证据（`origin/develop`）**：
  1. `design.md` L138 与 L488 将存量 DSH 定时存储扫描路径写为 `<agentHome>/storage/schedule*`。核实 `origin/develop:packages/dsh-integration/src/cron-owners.ts` L378，DSH 实际把每个 Agent 的定时存储落在 `join(partitionHome, 'schedules', createHash('sha256').update(agentId).digest('hex'))`（其中普通 Agent 的 `partitionHome` 为 `<configDir>/.dsh-runtime/<node_id>`，PA 的 `partitionHome` 为 `<configDir>/.dsh-runtime/<node_id>/pa/<base64url(partition.key)>`）；同理，既有 `.credentials.yaml` 与 `nano_dynamic_mcp` 存储域均在 `<partitionHome>` 下（`credentials/guard.ts` L21/L159、`mcp/dynamic-mcp.ts` L254），`<agentHome>/storage/` 在现行代码中并不存在。
  2. `design.md` L139 将新建加密凭据文件放在 `<agentHome>/host-credentials.enc.json`（与 Agent 正常读写的 `ROLE.md`/`MEMORY.md` 同处 `<agentHome>` 目录），并将加密主密钥放在 `<nodeStateDir>/vault.key`，但设计未要求扩展 `packages/dsh-integration/src/credentials/guard.ts`（`installCredentialFileGuard`）阻止 DSH 文件/搜索/附件工具访问这两个新文件，也未将密文文件移出 `<agentHome>` 集中存放在 `<nodeStateDir>`。
- **未修后果**：
  1. 实施者按 `<agentHome>/storage/schedule*` 编写自动导入，上线后将扫不到任何既有 DSH 定时文件，导致 100% 存量 DSH 用户的活跃定时提醒在升级后静默丢失。
  2. 同节点上的 DSH Agent 可经内置 `read`/`glob`/`send_message` 附件工具读取或外发 `<agentHome>/host-credentials.enc.json` 与 `<nodeStateDir>/vault.key`，破坏既有 `feat-908` 凭据隔离防线。
- **修订要求**：
  1. 将 `design.md` 中的存量 DSH 导入源路径更正为真实路径：`<partitionHome>/schedules/<sha256(agentId)>`（覆盖 `ordinary` 与 `pa/<base64url>`）、`<partitionHome>/.credentials.yaml` 及 `<partitionHome>` 下的 `nano_dynamic_mcp` 存储域。
  2. 将 `host-credentials.enc.json` 与 `credential-grants.sqlite3` 移出 `<agentHome>` 统一置于受控 `<nodeStateDir>/credentials/`（`0o700`）下，并明确扩展 `packages/dsh-integration/src/credentials/guard.ts`（`installCredentialFileGuard`）同步拦截对 `<nodeStateDir>/vault.key` 与 `<nodeStateDir>/credentials/`（含历史 `.credentials.yaml`）的文件读写、目录搜索与附件外发。

##### `R2-C2`: 外部 CLI 夜间主动筹划交接目录放在 `<agentHome>/memory/proactive/` 直接违反 `MemoryDocuments` 正式记忆目录校验，会破坏 `CLI → DSH` 切换与 Dreaming 提交
- **位置**：`design.md` L31、L217、L422-423、L470、L517；`specs/gateway/agent-capabilities.md` L39、L41；`specs/gateway/global-agent.md` L14。
- **证据（`origin/develop`）**：
  - 核实 `origin/develop:packages/dsh-integration/src/knowledge/memory-documents.ts` L28-29 与 L393-403：`MemoryDocuments` 对 `<agentHome>/memory/`（Git 管理的正式记忆仓库）执行严格顶层目录白名单校验——PA 仅允许 `entities`/`knowledge`/`workstreams`/`timeline`，普通专家仅允许 `entities`/`knowledge`/`projects`/`work-history`，遇到任何其他顶层子目录即在 `consolidationIssues()` 报错：`Top-level directory "proactive" is outside the allowed personal/expert layout`。
  - 同时，主 Agent 在 `<agentHome>/memory/` 内部写入运行时临时交接草稿会污染正式记忆 Git 工作区，导致 `CliDreamingRunner` 乐观并发检查误判冲突放弃提交；且一旦该 Agent 日后热切换为 `CLI → DSH`，DSH 侧既有 Dreaming 会因真实 `memory/` 下存在非法 `proactive/` 目录而持续校验失败。
- **未修后果**：直接破坏 `MemoryDocuments` 正式记忆布局契约与 `CLI → DSH` 零退化恢复，引发 Dreaming 持续失败或并发放弃。
- **修订要求**：将外部 CLI 夜间主动筹划交接目录移出 `memory/`，改放在 `<agentHome>/proactive/pending-morning-brief.md` 与 `<agentHome>/proactive/pending-handoff-<target>.md`（与 `memory/`、`downloads/` 平级），同步更新 `design.md`、`specs/gateway/global-agent.md` 与 `specs/gateway/agent-capabilities.md`（Dreaming 沙箱仅复制 `memory/`，保持仅需剔除 `memory/knowledge/proactivity-signals.md` 与 `memory/_index.md`）。

---

#### WARNING

##### `R2-W1`: `DSH → CLI` 热切换对 `worker_policy` 含 `'dsh'` 的收敛条件遗漏混跑节点与空数组边界，且前端文件路径 `agent-behavior-fields.tsx` 路径有误
- **位置**：`design.md` L46、L191、L392。
- **证据（`origin/develop`）**：
  1. 外部 CLI 主 Agent 无 DSH 父会话，无论节点是否配置 LLM API 均不可派发 `'dsh'` 子 Worker（`design.md` L392 亦明确“选外部 CLI 时后台执行引擎仅列出可用外部 CLI”）。但 `design.md` L191 写为“`worker_policy` 中**若节点无 LLM API** 则剔除 `dsh`”——这会导致在混跑节点（已配置 LLM API）把 DSH Agent 切到外部 CLI 时残留非法 `'dsh'`；且若原 `worker_policy` 为 `{ allowed_runtimes: ['dsh'], default_runtime: 'dsh' }`，仅剔除 `'dsh'` 会留下空的 `allowed_runtimes: []`，违反 `packages/product-contracts/src/worker-runtimes.ts` L99 的 `min(1)` 校验。
  2. `design.md` L46 所写 `src/IM/frontend/src/features/agents/agent-behavior-fields.tsx` 不存在，`origin/develop` 真实路径为 `src/IM/frontend/src/features/settings/agents/agent-behavior-fields.tsx`。
- **未修后果**：混跑节点 `DSH → CLI` 切换可能保留不可执行的 `'dsh'` 后台 Worker 策略或触发 `Invalid worker_policy: allowed_runtimes must be a non-empty array`。
- **修订要求**：将 `design.md` L191 修正为“切向外部 CLI 时**无条件**从 `worker_policy` 剔除 `'dsh'`（不以节点是否配置 LLM API 为前提）；若 `default_runtime` 原为 `'dsh'` 则重选为剩余可用引擎（优先目标 `main_runtime`），若剔除后 `allowed_runtimes` 为空则自动收敛为 `worker_policy = null`（继承节点可用外部 CLI 默认集）”；同步更正 L46 文件路径为 `src/IM/frontend/src/features/settings/agents/agent-behavior-fields.tsx`。

### Recommendations

无新增建议（Round 1 两项建议 `R1-R1`、`R1-R2` 均已采纳落地）。


### Author Resolutions

- **`R2-C1` (`accepted`)**: 核实 `origin/develop:packages/dsh-integration/src/cron-owners.ts` L378 与 `credentials/guard.ts` 属实。已在 `design.md`（§现状分析、§关键决策 1、§风险与回退、§一次性部署迁移、§本次审查安排、§Milestones M2）更正：① 存量 DSH 自动幂等导入源路径更正为真实 `<partitionHome>/schedules/<sha256(agentId)>`（覆盖普通分区 `.dsh-runtime/<node_id>` 与 PA 分区 `pa/<base64url>`）、`<partitionHome>/.credentials.yaml` 及 `<partitionHome>` 下 `nano_dynamic_mcp` 存储域；② 将 `HostCredentialVault` 全部敏感文件移出 `<agentHome>` 集中置于受控 `<nodeStateDir>/credentials/`（`0o700` 目录，内含 `vault.key`、`<sha256(agentId)>.enc.json`、`grants.sqlite3` 均 `0o600`），并明确扩展 `packages/dsh-integration/src/credentials/guard.ts`（`installCredentialFileGuard` 增加 `nodeCredentialsDir` 守卫）拦截 DSH 全部文件读写、搜索与附件外发访问。
- **`R2-C2` (`accepted`)**: 核实 `origin/develop:packages/dsh-integration/src/knowledge/memory-documents.ts` 顶层目录白名单约束属实。已在 `design.md`（§现状分析、§关键决策 7、§Agent Context Engineering、§本次审查安排、§契约层增量、§Milestones M2）、`specs/gateway/global-agent.md` 与 `specs/gateway/agent-capabilities.md` 将外部 CLI 夜间筹划交接目录移出 `memory/`，改放与 `memory/`/`downloads/` 平级的 `<agentHome>/proactive/pending-morning-brief.md` 与 `pending-handoff-<target>.md`，保持 `memory/` 正式记忆仓库纯净且 `CliDreamingRunner` 仅需剔除 `memory/knowledge/proactivity-signals.md` 与 `memory/_index.md`。
- **`R2-W1` (`accepted`)**: 核实无前提剔除 `'dsh'` 及路径笔误属实。已在 `design.md`（§关键决策 5、§Milestones M2）明确 `DSH → CLI` 热切换时无论节点是否配置 LLM API 均**无条件**从 `worker_policy` 剔除 `'dsh'`，若 `default_runtime` 原为 `'dsh'` 则重选剩余允许引擎（优先目标 `main_runtime`），剔除后 `allowed_runtimes` 为空则自动收敛为 `worker_policy = null`；并在 `design.md` §现状分析将路径更正为 `src/IM/frontend/src/features/settings/agents/agent-behavior-fields.tsx`。


---

## Round 3

### Metadata

- **reviewer_target**: Gate 2 独立设计复审（`change-design-reviewer`，沿用 Round 2 已并入的 `agent-context-review` 与 `frontend-experience-review` 设计模式结论）
- **reviewer_identity**: Independent Design Reviewer subagent (`3e892d39-c33b-4118-8e05-00d7fbf4dcfb`)
- **baseline**: `origin/develop` (`ca838e4be5894d36a556cd9fb79efb2f6491a9dd`)
- **review_mode**: `closure`
- **mode_reason**: 本轮改动严格收敛于关闭 Round 2 的 3 项明确缺陷（`R2-C1`、`R2-C2`、`R2-W1`），仅涉及 `design.md`、`specs/gateway/agent-capabilities.md` 与 `specs/gateway/global-agent.md` 局部路径、守卫及切换收敛规则，未改变需求范围、架构边界、共享接口或 Milestone 结构；其余未受影响项沿用 `retained_from: Round 2` 证据
- **started_at**: `2026-12-11T00:59:04+09:00`
- **completed_at**: `2026-12-11T00:59:23+09:00`
- **duration**: `19s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`（Round 1 全部 12 项与 Round 2 全部 3 项问题均已核实彻底闭环，全 unit 无残留旧路径/冲突表述，可进入 Gate 3 实施阶段）

### Coverage 与证据

- **本轮闭环核查**：
  - 全 unit 检索（排除 `design-review.md`）确认 `storage/schedule`、`agentHome>/host-credentials`、`memory/proactive`、`features/agents/agent-behavior-fields`、`若节点无 LLM API` 均为 **0 残留**。
  - 逐行核对 `design.md` L24、L31、L46、L138-140、L191、L217、L422-423、L470、L488、L497、L517，以及 `specs/gateway/agent-capabilities.md` L34-42、`specs/gateway/global-agent.md` L14，确认全部修改前后一致且与 `origin/develop`（`cron-owners.ts` L378、`apps/node/src/main.ts` L182/L289、`credentials/guard.ts`、`memory-documents.ts` L28-29/L393-403、`worker-runtimes.ts` L99）精确匹配。
- **未受影响项**：`retained_from: Round 2`（涵盖 `spec.md`、其余 13 份 delta-spec 锚点与 Scenario、`@modelcontextprotocol/client@2.2.0` 与三家 CLI 认证探针实测、零 API Onboarding / `dormant` 懒分区、`HostToolSecurityGate`、`SingleThread` 多会话热切换、`RuntimePort` 全量 RPC 矩阵、UX 一屏化方案、Agent Context 样例与 Gate 4 三协议审查安排）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核查证据 | 状态 |
|---|---|---|---|
| `R2-C1` | `accepted` | `design.md` L24、L138-140、L488、L497、L517 已将存量 DSH 导入路径修正为真实 `<partitionHome>/schedules/<sha256(agentId)>`（普通分区 `.dsh-runtime/<node_id>` 及 PA 分区 `pa/<base64url>`）、`<partitionHome>/.credentials.yaml` 与 `<partitionHome>` 下 `nano_dynamic_mcp` 域；并将 `HostCredentialVault` 全部敏感文件集中迁至 `<nodeStateDir>/credentials/`（`0o700`，内含 `vault.key`、`<sha256(agentId)>.enc.json`、`grants.sqlite3` 均 `0o600`）并明确扩展 `packages/dsh-integration/src/credentials/guard.ts`（`installCredentialFileGuard`）拦截全部文件读写、搜索与附件外发 | `closed` |
| `R2-C2` | `accepted` | `design.md` L31、L217、L422-423、L470、L517、`specs/gateway/global-agent.md` L14 与 `specs/gateway/agent-capabilities.md` L36-41 已将外部 CLI 夜间筹划交接目录迁出 `memory/` 至平级独立目录 `<agentHome>/proactive/pending-morning-brief.md` / `pending-handoff-<target>.md`，彻底消除 `MemoryDocuments` 顶层目录白名单与 Git 工作区冲突；Dreaming 沙箱仅复制 `memory/` 并剔除 `memory/knowledge/proactivity-signals.md` 与 `memory/_index.md` | `closed` |
| `R2-W1` | `accepted` | `design.md` L191、L517 明确 `DSH → CLI` 热切换无条件从 `worker_policy` 剔除 `'dsh'`（不以节点是否配置 LLM API 为前提），原 `default_runtime === 'dsh'` 重选剩余允许引擎（优先目标 `main_runtime`），空集自动收敛为 `worker_policy = null`；`design.md` L46 路径已修正为 `src/IM/frontend/src/features/settings/agents/agent-behavior-fields.tsx` | `closed` |

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

无。
