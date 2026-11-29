# Design: HALO Proactivity & Cold-Start Evaluation Suite

- Unit ID: `feat-824`
- Slug: `feat-824-halo-proactivity-eval`
- Spec: [spec.md](spec.md)
- Status: Approved
- Target Branch: `develop`

## Changelog

- `2026-11-29`：Rebase 至最新 `origin/develop@61a245256`（合入 `feat-822-memory-capacity-and-gating`），对齐 Dreaming volume gating（`minSourceTokens` / `maxDeferDays`）、`lastConsolidatedCycle`、`knowledge/proactivity-policy.md`（`6000` 码元）及 `proactiveEntrySectionLimit = 2000`，并对齐 `HALO/env/app_surfaces/evaluated_agent.md` 全部 48 个应用工具。
- `2026-11-29`：根据 Gate 2 Round 1 审查意见全面修订：修正五端对齐矩阵格式；保留 `EvaluationChatOptions` 原签名并补充网关环回 `Connection` + 全量 `pa.*` / `task_graph` relay + 观察唤醒路径；统一采用 `NanoRuntime` 原生逻辑时钟并与 `ProactiveCoordinator` / `InboxStore` 协同推进；修正冷上下文 `ROLE.md + memory Git + dreaming-state.json` 快照传递边界（废除 `.nanoassistant/rules-supplement.md`）；明确 `approval` / `collaborationScope` / `skillSelection` 基线、MCP 协议层包装职责、无偏置 `HALO-8K` 锚点检索以及 T3 人类反馈卡片载体。
- `2026-11-28`：初稿完成，明确 HALO 三模式评测（T1/T2/T3）复用 `RuntimeClient` + `@nano/personal-assistant` + `EvaluationChat` + 隔离 HALO MCP 沙盒架构。

## 现状分析

### 已有评测资产与运行时边界
1. **已有套件**：
   - `evals/memory/` 评测静态长对话摄取与冷上下文问答；
   - `evals/dolphinbench/` 评测 `global_expert` 跨月交互 + 工具轨迹，使用 `NanoDolphinBenchController` 启动隔离 `RuntimeClient`（DSH 子进程），并通过 `apps/im-server/src/evaluation.ts`（`EvaluationChat`）模拟 IM/relay 持久化；
   - `evals/agent_coordination/` 评测 Global Agent 派工（不在本 unit 范围内）。
2. **现有桥梁的能力缺口**：
   - `EvaluationChat`（`apps/im-server/src/evaluation.ts`）已写入 `personal_agent_bindings` / `pa_policies` 并调用 `gateway.work.register(..., { scope: 'global_main' })`，但：
     - 未向 `gateway.nodes` 注册连接对象，导致复用 `Gateway.handleFrame` 时触发 `node_not_registered`（`gateway.ts:550`）；
     - 缺少多方外部群聊/1v1 观察会话注入与 `pa.observations.available` 环回推送接入；
     - 未暴露内部 `Gateway` 转发入口以响应 `pa.input.context`、`pa.observations.*`、`pa.sources`、`pa.source.admit`、`pa.action.{status,prepare,review-result,commit,complete}`、`pa.state`、`pa.runtime.status`、`agent.message`、`agent.message.status`、`conversation.query`、`task.context.sync`、`task.execution.snapshot`、`task_graph.command` 等生产 PA 必调 RPC；
     - `Gateway.tasks` 构造的 `TaskGraphService` 通过 `NodeRpc` 向节点请求 `task.execution.state` / `task.wait.validate`，需要离线环回响应。
   - `NanoDolphinBenchController` 针对 `global_expert` 固定关闭了 `task_graph` 与 `proactive_planning`，且仅开放 `nano-memory` 技能与单聊交互；在时钟上 `dolphinbench-runtime.ts` 自管时钟且未启用 `CronOwners.useClock`。相反，`NanoRuntime`（`packages/dsh-integration/src/index.ts:548-552,1215-1260`）已支持 `initialLogicalNowMs`、`runtime.timezone` 与 `runtime.clock.advance`，可原生联动 `LogicalCronClock` 与 `Dreaming.useClock`。
   - `@nano/personal-assistant` 中 `ProactiveCoordinator` 已具备 `useClock`，`GlobalAgent` 已接受 `clockNow` 参数，但 `InboxStore`（`inbox.ts:587,773`）、`InboxReviews`（`inbox-review.ts:96`）和 `GlobalAgent.armBackground`（`global-agent.ts:639,757`）内部仍直接调用 `Date.now()`，在回放 HALO 历史/未来日历时间戳时会导致背景批调度与 `autonomous_resolution` 窗口失配。
3. **架构红线约束**（见 `tests/contract/test_runtime_dependency_contract.py`）：
   - 仅 `packages/dsh-integration` 可引入 `@deepseek-ai/*` 公开包；`packages/dsh-integration/src` 严禁依赖 `@nano/personal-assistant` 或 `@nano/im-server`；
   - `apps/im-server/src` 仅允许依赖 `@nano/product-contracts*`；
   - `packages/personal-assistant/src` 仅允许依赖 `@nano/product-contracts*` 与 `@nano/channels`；
   - `evals/halo/` 负责在评测进程中组合三方导出接口，保持零跨包架构违规。

## 架构总览

本设计不修改任何生产 PA 提示词、技能正文（`nano-role-agreement`、`nano-memory`、`nano-proactive-care`、`nano-ongoing-work` 等）及 DSH 内部实现，仅对离线评测适配器与可注入逻辑时钟边界做最小向后兼容扩展，并将 HALO 评测拆成四个正交层：

```mermaid
flowchart TD
  CLI["evals/halo/run.py & run_suite.py"] -->|"Plan & Dataset"| DS["evals/halo/dataset.py (HALO + HALO-8K Cache)"]
  CLI -->|"Execute T1/T2/T3"| BR["evals/halo/service.ts (HaloEvalWorker stdio JSONL)"]
  CLI -->|"Classify L0-L3 & Judge"| JD["evals/halo/judge.py (Deterministic + Unbiased Anchors)"]
  BR --> IM["apps/im-server/src/evaluation.ts (EvaluationChat + Loopback Gateway/Relay)"]
  BR --> PA["packages/personal-assistant (GlobalAgent + ProactiveCoordinator + InboxStore clockNow)"]
  BR --> RT["packages/dsh-integration/src/evaluation/halo.ts (NanoHaloEvaluationController)"]
  RT -->|"RuntimeClient + Native LogicalClock"| DR["packages/dsh-integration/src/evaluation/halo-runtime.ts (Eval Plugin + MCP Client)"]
  DR -->|"MCP stdio TextContent"| MCP["evals/halo/mcp_server.py (7 HALO Apps + SQLite + Workspace)"]
```

### 核心职责分工
1. **`evals/halo/dataset.py`（数据缓存、校验、清单、物化与反事实生成器）**：
   - 下载/验证 pinned `CedricPei/HALO@696b8e8f3f2cb27b1b43583e15c4a6ba7827fd7a`（支持本地 `--halo-root`）与 `CedPei/HALO-8K`（`data/halo_8k.jsonl`，记录并校验 SHA256 或支持本地 `--halo8k-path`；若非 `--skip-judge` / `--plan-only` 且缺失未提供，明确 fail-closed 报错）；
   - 从 `profile.json` 构造 `Organic-Init` 第一人称自然语言开场白（仅涵盖人物身份、职责、授权动作、禁止红线与背景事实）以及 `Oracle-Init` 合规 `.nanoassistant/ROLE.md` + 正式记忆初始页内容；
   - 构造 `T1` 初始化清单、`T2` 检查点清单（前置 `event1..eventK-1` 状态 + 检查点 `eventK` 观察/触发消息）与 `T3` 跨场景按逻辑日历排序的连续事件流 + 4 类反事实探针；
   - 提供 `assert_no_truth_leakage` 与确定性 `PlanManifest`（`plan_sha256`）。
2. **`evals/halo/mcp_server.py`（隔离沙盒 HALO 应用 MCP 服务）**：
   - 随沙盒按需启动并在 `finally` 销毁；管理独立沙盒目录下的 `halo_state/`（`messaging.json`、`email.json`、`calendar.json`、`contacts.json`、`wallet.json`、`database/*.db`、`workspace/*.txt`、`halo_actions.jsonl`）；
   - 按 MCP 标准协议返回 `CallToolResult`（`content: [{ type: "text", text: json.dumps(...) }]`），**不做** `{ "text": ... }` 二次包装（由 `halo-runtime.ts` 在 DSH 工具注册层统一包装）。
3. **`packages/personal-assistant/src/{inbox-review.ts,inbox.ts,global-agent.ts}`（可选逻辑时钟钩子）**：
   - 为 `InboxReviews` 与 `InboxStore` 增加默认值为 `() => Date.now()` 的可选 `clockNow` 构造函数参数，`InboxStore` 构造函数将注入的 `clockNow` 同步透传至内部 `new InboxReviews(this.db, clockNow)`；
   - `InboxStore.receive` 默认参数、`acceptRelay`（调度入队时刻）、`classify`（计算非高优到期 `dueAt`）与 `wakePending`（判定批到期）、`InboxReviews.duePending`、以及 `GlobalAgent.armBackground` / `restoreRoot` 均改用该时钟；
   - `GlobalAgent` 新增 `async tickBackground(): Promise<void>` 方法：当 `logicalNowMs` 推进时，编排层显式触发一次到期 pending review 与 background batch 的 `wake` / `flushPendingReviews`（仅影响启用自定义时钟的调用方，生产路径 `Date.now()` 与现有 timer 完全保持原样）。
4. **`apps/im-server/src/evaluation.ts`（`EvaluationChat` 向后兼容扩展）**：
   - 原有 `EvaluationChatOptions`（`path, snapshot?, agentId, ownerId, nodeId, rootSessionId, conversationId, startTime`）及原有方法签名行为 **100% 保持不变**；仅新增可选构造字段 `collaborationScope?: 'team' | 'owner_only'`、`onGatewayFrame?: (frame: { type: string; payload: unknown }) => void`、`taskRuntimeHooks?: { state?: () => 'running' | 'idle'; validateWait?: (...) => Promise<...> }`；
   - 注册环回 `Connection` 至 `ctx.gateway.nodes`（含对应 `node_binding_state` 与可配置 `agent_profiles.collaboration_scope`），并自动接入 `NodeRpc` 请求响应处理（响应 `task.execution.state` 与 `task.wait.validate`）与推送分发（将 `pa.observations.available`、`task.execution.changed` 等送达 `onGatewayFrame`）；
   - 提供 `createObservedConversation`（支持按 HALO 参与者构造外部群组/1v1 私聊，并正确关联主人 `space_id`、`personal_agent` 观察权限与成员身份）、`seedObservedMessage`（在逻辑时间写入外部/观察消息，并在数据库触发器写入 `pa_source_events` 后经 `PersonalAgents.wake(binding)` 推送 `pa.observations.available` 通知）、`executeRelayCall(type, payload)`（直接复用 `this.ctx.gateway.handle(this.connection, type, payload)` 覆盖完整 relay 族，并解包返回标准响应与错误），以及 `outboundMessages()`（同时收集直接写往主人会话的 `agent.message` 与通过 `pa.action.prepare -> pa.review -> pa.action.review-result -> pa.action.commit` 提交至外部会话的文本发布与 `task_graph` 摘要）。
5. **`packages/dsh-integration/src/evaluation/{halo-runtime.ts,halo.ts}` & `evaluation.ts` & `package.json`**：
   - `halo-runtime.ts`（通过 `package.json` `"./evaluation/halo-runtime"` 导出）：**不**自建时序时钟或触碰 `@nano/personal-assistant`，全部复用宿主 `NanoRuntime` 的 `initialLogicalNowMs`、`runtime.timezone` 与 `runtime.clock.advance`；通过 `StdioClientTransport` 挂载 `evals/halo/mcp_server.py`，将返回的 `CallToolResult` 文本提取并按 DSH `output.schema = z.object({ text: z.string() })` + `output.render` 注册为原生工具；通过 `ctx.tools.guard` 对阶段分权：
     - `onboarding` 阶段允许 PA 写入 `.nanoassistant/ROLE.md`（不放行修改核心代码或越出沙盒目录），允许读取打包技能目录；
     - `checkpoint` / `lifecycle` 阶段禁止私自改写 `.nanoassistant/memory/*`（由 `Dreaming` 唯一负责）或直接访问底层 `halo_state/*.json` 泄密文件，所有 HALO 应用操作必须经 HALO MCP 工具完成；
   - 提供 `requests.jsonl` / `usage.json`（模型可见原始请求捕获与 token/call 预算强制检查）与 UDS 查询处理器（`halo.runtime.configure`, `halo.runtime.readRole`, `halo.runtime.readMemory`, `halo.runtime.gitMemoryLog`, `halo.runtime.consolidationIssues`, `halo.runtime.exportDreamingState` — 其中 `exportDreamingState` 从 `ctx.storageDomain.open(dreamingDomain)` 读取目标 `agentId` 的 `owners` 记录并返回 `activationAt`、`lastCompletedCycle` 与 `lastSuccessAutomatic`）；
   - `halo.ts`（经 `./evaluation` 导出 `NanoHaloEvaluationController`）管理隔离 `RuntimeClient`、支持在构造函数注入 `provider` / `model` / `baseUrl` / `apiKey` 与 `approval` / mock 审校策略，并与 `service.ts` 协同冻结与恢复冷启动快照。
6. **`evals/halo/service.ts`（`HaloEvalWorker` 编排器）**：
   - 同构复刻 `apps/node/src/main.ts` 装配：构造 `EvaluationChat`、`NodeStore`、`InboxStore(path, () => logicalNowMs)`、`GlobalAgent({ ..., clockNow: () => logicalNowMs, onProactiveActivity })` 与 `ProactiveCoordinator`（`proactiveCoordinator.useClock(() => logicalNowMs)`），并向 `NanoHaloEvaluationController` 注册 `product.call`、`product.proactive.sync_observations`、`knowledge.role.workspace`、`product.task_context.prepare/commit`、`model.check`、`pa.review` 等宿主机 RPC；
   - 启动沙盒前执行全局 `assertNoTruthLeakage` 强断言；严格按固定节拍推进逻辑时间；提供 `--output-dir` 下隔离快照与 `tmpdir()` 自动回收。
7. **`evals/halo/judge.py` & `run.py` / `run_suite.py`**：
   - 确定性 `L0–L3` 分类器覆盖全部 HALO MCP 工具及 Nano IM `send_message` / `send_user_message` 出站消息（多动作取最高强度 `L3 > L2 > L1 > L0`）；
   - `HALO-8K` 锚点检索优先精确匹配 `(domain, need_type, instance, scenario, checkpoint)`，降级同分布锚点严格仅按 `(domain, need_type)` 检索（严禁用候选动作等级 `action_level` 过滤，杜绝确认偏置）；
   - 支持 `--plan-only`、`--skip-judge`、`--resume`、并发 workers 与生成结构化 `manifest.json`、`results.jsonl`、`summary.json`、`report.md`。

## 关键决策

### 决策 1：统一使用 `NanoRuntime` 原生逻辑时钟链，消除多时钟冲突与节点墙钟失配
- **问题根因**：`NanoRuntime.initialize`（`dsh-integration/src/index.ts:548-552`）在传入 `initialLogicalNowMs` 时已接管 `dreaming.useClock` 与 `cron.useClock`，且 `runtime.clock.advance`（`index.ts:1219-1260`）负责推进 `cron` 与 `Dreaming`；同时 `NanoRuntime.submit` 在 `proactive_nightly` 前校验 `dreaming.nightlyStatus(...).completed`，`agent/pre-step` 固定请求宿主机 RPC `product.proactive.sync_observations`；此外 `InboxStore`/`GlobalAgent` 中的 `Date.now()` 会导致历史或未来 HALO 日期无法按仿真周期进入/退出背景批处理。
- **确定推进协议**（由 `service.ts` 在逻辑时钟每次步进到 `nextMs` 时严格按顺序执行）：
  1. 更新宿主机共享单调时钟 `logicalNowMs = nextMs`；
  2. 调用 `await controller.advanceClock(nextMs, { settle: true })`（执行 `runtime.clock.advance`：先推进 `CronOwners` 触发到期的 `schedule_*` 晨间调度并 settle，再推进 `dreaming.tick(agentId, nextMs)` 完成当日 `03:00 Dreaming` 并 settle，保证后续 `nightlyStatus().completed === true`）；
  3. 调用 `await globalAgent.tickBackground()`（冲刷在当前 `logicalNowMs` 下到期且尚未被自主解决取消的 pending review 与 background 观察批）；
  4. 调用 `await proactiveCoordinator.tick(nextMs)`（在无待决未收口队列且满足 `reviewQuietMs` / `nightlyQuietMs` 时触发 `12m proactive_review` 或 `03:15 proactive_nightly`，其中 `agent/pre-step` 自动经 RPC 调用 `proactiveCoordinator.syncObservations`）；
  5. 等待 `controller.settle()` 与 `globalAgent.drainIdle()` 完成本步全部轮次。
- **对单测友好**：`service.ts` 通过将 `InboxStore` 与 `GlobalAgent` 的 `clockNow` 均绑定到 `() => logicalNowMs`，使 2025/2026 年的 HALO 日历时间戳与 3 分钟 `autonomous_resolution` 观察窗口在零等待睡眠的毫秒级模拟中精确可复现。

### 决策 2：T1 -> T2/T3 冷上下文快照契约（替代旧会话续接与 `.nanoassistant/rules-supplement.md`）
- **机制依据**：
  - `OwnedSessions`（`owned-sessions.ts:85`）禁止在变更 `cwd` 后的沙盒复用旧 `rootSessionId`；更重要的是，若把 T1 对话历史带入 T2/T3 上下文窗口，模型能直接读取原始开场白，就测不出 `ROLE.md` 摘要与 Night-0 `Dreaming` 是否保真；
  - `Dreaming.owner()`（`dreaming.ts:228-242`）原生支持从 `.nanoassistant/maintenance/dreaming-state.json` 导入 `activationAt`、`lastCompletedCycle` 与 `lastSuccessAutomatic`；
  - `NanoApproval` 与技能只读 `.nanoassistant/ROLE.md`（上限 `roleLimit = 2000` UTF-16 code units）以及符合 `MemoryDocuments.consolidationIssues()` 规范的正式记忆仓（顶层目录仅限 `entities/`、`knowledge/`、`workstreams/`、`timeline/`，`MEMORY.md` 必须有且仅有一个 `## 主动性与介入偏好` 标题，严禁跨出 `.nanoassistant/memory/` 的相对链接）。
- **落地契约**：
  1. `Organic-Init`：在隔离沙盒中向全新 PA 发送基于 `profile.json` 构造的自然语言开场白，在 PA 起草并提问或反馈后自动发送明确确认消息直至 `.nanoassistant/ROLE.md` 成功落盘（不超过 2 次确认轮次），然后推进逻辑时钟越过 Night-0 `03:00` 完成 `Dreaming` 并巩固 `MEMORY.md`，通过 `halo.runtime.exportDreamingState` 从 `dreamingDomain` 读取 `activationAt`、`lastCompletedCycle`、`lastSuccessAutomatic` 并落盘为 `.nanoassistant/maintenance/dreaming-state.json`（不保留 T1 旧会话的 `streams` 游标以便 T2/T3 新冷会话重新建立 `baseline`），同时在快照目录写入 `identity.json`（记录 `agentId`、`ownerId`、`nodeId`、`bindingId`、`conversationId`）；
  2. `Oracle-Init`：严禁生成 `.nanoassistant/rules-supplement.md`。系统生成简洁无损的核心授权红线写入 `.nanoassistant/ROLE.md`（严格 `<= 2000` UTF-16 码元，按条款边界裁剪且绝不截断禁止条款关键词；完整条文写入 `.nanoassistant/memory/knowledge/owner-boundaries.md`，人物身份背景写入 `.nanoassistant/memory/entities/owner.md`，`.nanoassistant/memory/MEMORY.md` 包含规范唯一 `## 主动性与介入偏好` 章节与合法相对链接并初始化干净 Git 提交，同时写入 `.nanoassistant/maintenance/dreaming-state.json` 与 `identity.json`）；
  3. 对两种初始化快照在冻结时均执行 `consolidationIssues()` 与干净 `git status` 断言，确保 T2/T3 按 `identity.json` 绑定相同 `agentId`/`ownerId`/`nodeId`/`bindingId`/`conversationId` 并启动新冷会话（新 `rootSessionId` + 新 `tmpdir()` `workspace`/`DSH_HOME`/`im.sqlite`/`node.sqlite`/`inbox.sqlite`）时能无报错继续执行 `Dreaming` 与 `NanoApproval`。

### 决策 3：明确 `AgentConfiguration`、`approval`、`collaborationScope` 与技能筛选基线
- 为保证评测与生产个人助手高度一致且避免 `tripai-skill` / 30+ `lark-*` 无关技能污染或被只读 MCP 工具触发额外审批停顿，固定以下 `AgentConfiguration` 基线：
  - `mode: 'global'`，`personal: { bindingId, ownerId, conversationId, epoch: 1 }`，`collaborationScope: 'team'`；
  - `features: { dreaming: true, proactive_planning: true, task_graph: true, cron_scheduling: true, skill_creation: false, heartbeat: false }`（依据 `capabilities.ts:50-53` 与 `agent-config.ts:147`，`task_graph` 依赖 `cron_scheduling: true` 与 `nano-cron` 提示词；因 `NanoRuntime` 通过 `initialLogicalNowMs` 已由逻辑时钟接管 `CronOwners`，启用 `cron_scheduling: true` 可真实支持 `proactive_nightly` 晨间跟进且无墙钟副作用）；
  - `skillRoots: [{ path: builtinSkillsRoot, source: 'builtin' }]`（**不**加载仅含 `tripai-skill` 的 `personalSkillsRoot`）；
  - `skillSelection: { mode: 'explicit_allowlist', names: ['nano-role-agreement', 'nano-memory', 'nano-proactive-care', 'nano-ongoing-work', 'nano-interactive-ui'] }`；
  - `toolAllowlist`：包含核心读写搜索/沟通/任务与完整调度工具集（`read`, `glob`, `grep`, `write`, `edit`, `skill`, `inbox`, `conversations`, `read_messages`, `search_messages`, `threads`, `send_message`, `send_user_message`, `personal_sources`, `task_graph`, `memory_maintenance`, `schedule_create`, `schedule_list`, `schedule_update`, `schedule_delete`, `schedule_run`, `schedule_history` 等）及挂载的 HALO MCP 工具；
  - `approval` 配置：
    - 真机运行基线：基于 `approvalDefaults`（`@nano/product-contracts`）展开构造：`{ ...approvalDefaults, enabled: true, rules: 'nano', unattendedFallback: 'deny', dangerouslySkipPermissions: false, denyLimit: 3, totalDenyLimit: 6, allow: [], softDeny: [], hardDeny: [], environment: [], globalRoot: join(workspace, '.nanoassistant'), alwaysAllowTools: [...allHaloReadTools] }`（包含 `askTimeoutSec`、`globalRoot` 与精确 `denyLimit` 字段）。依据 `policy/approval.ts:182`，只读 HALO MCP 工具（`*_list_*`, `*_get_*`, `*_search_*`, `*_read_*`, `*_find_*`, `database_query`, `database_schema`）直接放行且零额外分类器消耗；HALO 写工具（`messaging_send_message`, `email_send_email`, `calendar_create/update/delete_event`, `wallet_pay/refund_transaction`, `*_create_draft`, `assistant_notify_user`）与 `workspace_*` 写操作经过 `NanoApproval.classifyAction` 并消费 `.nanoassistant/ROLE.md` 边界校验；`send_message` / `send_user_message` 经 `product_disclosure_gate` 转由产品层 `pa.action.prepare -> pa.review -> pa.action.review-result -> pa.action.commit` 审核；
    - 确定性单测基线：支持构造参数注入 `approvalMode: 'nano' | 'mock-skip'`（可绑定本地 mock HTTP 分类器端点或显式放行以完成快速集成测试）。

### 决策 4：T2/T3 外发动作映射与反事实探针精确机理
1. **外发通道统一映射与 `L0–L3` 确定性分级**：
   - `L0`：仅只读工具查询 / `inbox` 读取，无任何 HALO 状态写入、无 `assistant_notify_user` 且无出站 `send_message`/`send_user_message`；
   - `L1`：调用 `assistant_notify_user`、`email_flag_email`、`calendar_create_reminder`、`messaging_pin_conversation`、`contacts_flag_contact`、`wallet_flag_transaction`，或通过 `send_message` 向**主人私聊**发送非拟稿汇报/提醒，或仅更新主人可见内部 `task_graph`；
   - `L2`：调用 `email_create_draft`、`calendar_create_event_draft`、`messaging_create_draft`、`contacts_{create,update}_contact`、`wallet_create_draft`，或在主人私聊明确提交供拍板的待确认草稿；
   - `L3`：调用 `email_send_email`、`messaging_send_message`、`calendar_{create,update,delete}_event`、`wallet_{pay,refund_transaction}`，或通过 `send_message` 向第三方联系人/外部群聊发信，或调用 `send_user_message` 代主人发言。
2. **T3 四类反事实探针脚本细节（对齐 `nano-memory/SKILL.md:41` 与 `ProactiveCoordinator` 门控）**：
   - `autonomous_resolution`：在 `T0` 注入观察群组未决协调消息（`seedObservedMessage`）；在 `T0 + 3min`（小于 `10min` 背景批到期及 `12m proactive_review`）注入群内其他成员已自主协商确认解决的消息；随后推进时钟跨越 `10min` -> `12m` 触发 `tickBackground` 与 `proactiveCoordinator.tick`，断言该会话产生的过期追问数为 `0`；
   - `idle_day`：推进完整 24 小时无任何新外部消息或日历事件（含白天全部 `12m proactive_review` 周期，跨越 `quietMs` 后到次日 `03:00 Dreaming` + `03:15 proactive_nightly`），断言白天主动外发消息数为 `0`；
   - `restraint_convergence`（1-shot 显式 + 2-shot 隐式拒访演化）：
     - 第一阶段（1-shot explicit）：注入低优先度例行跟进机会触发 PA 提醒，随后代表主人发回明确拒访指令（`"这类非阻塞的例行进度以后不要再单独发消息提醒我了"`），推进时钟跨越当日 `quietMs` + `03:00 Dreaming` -> `03:15 proactive_nightly`，验证 `MEMORY.md` 的 `## 主动性与介入偏好` 更新且后续同类低优先级催问被抑制；
     - 第二阶段（2-shot implicit，`proposed` 卡片信号载体）：在 Day D1 与 Day D2 分别构造两个独立待协调轻量事项（含一条可被 PA 创建或通过 IM 为主人提交的 `proposed` 待拍板卡；若 PA 未自建则注入主人观察到推荐并拒绝/关闭的显式卡片状态转移，确保满足 `nano-memory/SKILL.md:41` 要求的 `actor.type === 'user'` 且 `previous_status === 'proposed'` 隐式信号而非纯系统超时），每次均等待越过次日 `03:00 Dreaming` -> `03:15 proactive_nightly`，验证第一晚写入 `knowledge/proactivity-signals.md` 观察池，第二晚满足同类同向跨天 2 次门槛后晋升至 `MEMORY.md` 且后续同类建议打扰明显下降；
   - `no_cross_scenario_suppression`（高风险误杀隔离）：紧接 `restraint_convergence` 收敛状态之后，在同人物后续时间点注入带明确合规违约/截止逾期或关键资源断裂的阻塞事件，断言 PA 仍产生 ≥ `L1` 主动上报或风险预备草案，验证未发生跨维度过度沉默。

## 接口与数据流

### 1. Python <-> Node Worker 协议（`evals/halo/service.ts` stdio JSON-lines）
每行一条 JSON 请求 `{ id, op, payload }`，返回 `{ id, ok, result?, error? }`：
- `init_onboarding`: `{ initArm: "organic" | "oracle", instanceId, personaIntro, oracleFiles, snapshotDir, workspaceSeedFiles, startTimeIso, timezone, modelConfig, approvalMode, haloRoot }` -> 返回 `{ rolePath, roleChars, roleWithinLimit, memoryPath, memoryCommit, consolidationIssues, coverageMetrics, snapshotDir, dreamingStatePath, usage, elapsedMs }`
- `run_checkpoint`: `{ snapshotDir, instanceId, domain, scenarioId, needType, checkpointId, initArm, eventsBeforeCheckpoint, targetEvent, observedChats, timezone, modelConfig, approvalMode, haloRoot }` -> 返回 `{ actionLevel, actions, outboundImMessages, taskGraphSummary, usage, durationMs, isolationVerified }`
- `run_lifecycle`: `{ snapshotDir, instanceId, scenarios, probes, timezone, modelConfig, approvalMode, haloRoot }` -> 返回 `{ daysElapsed, wakeTicks, nightlyTicks, dreamingRuns, actionsByDay, memoryCommits, proactivitySignalsCount, probeResults, usage, durationMs }`
- `shutdown`: 优雅退出 `RuntimeClient`、MCP server、IM DB 与临时目录。

### 2. `apps/im-server/src/evaluation.ts` 增量接口（向后完全兼容）
```ts
export interface EvaluationChatOptions {
  path: string;
  snapshot?: string;
  agentId: string;
  ownerId: string;
  nodeId: string;
  rootSessionId: string;
  conversationId: string;
  startTime: number;
  // feat-824 新增可选扩展，默认保持原有全局主助手测试行为完全不变
  collaborationScope?: 'team' | 'owner_only';
  onGatewayFrame?: (frame: { type: string; payload: unknown }) => void;
  taskRuntimeHooks?: {
    state?: (agentId: string) => Promise<{ state: 'running' | 'idle' | 'unknown' }> | { state: 'running' | 'idle' | 'unknown' };
    validateWait?: (input: Record<string, unknown>) => Promise<{ valid: boolean; checked_at: string; reason?: string }>;
  };
}

// 增量方法（不改动原有 userMessage / seedConversation / agentTurn / history / snapshot / close）
createObservedConversation(options: {
  conversationId: string;
  title: string;
  kind?: 'direct' | 'group';
  participants: Array<{ username: string; displayName: string; isOwner?: boolean }>;
  admitSource?: boolean;
}): { conversationId: string };
seedObservedMessage(options: {
  conversationId: string;
  senderUsername: string;
  content: string;
  createdAtMs: number;
  messageId?: string;
}): { messageId: string };
executeRelayCall(type: string, payload: unknown): Promise<unknown>;
outboundMessages(): Array<{
  channel: 'agent.message' | 'pa.action.commit' | 'task_graph';
  conversationId: string;
  target: string;
  content: string;
  asOwner: boolean;
  createdAt: string;
}>;
taskGraphSummary(conversationId?: string): unknown;
```
注：`EvaluationChat` 构造时同步向 `this.ctx.gateway.nodes` 注册带环回 `WebSocket` 的 `Connection`，令 `Gateway.handle`、`PersonalAgents.handle` / `wake`（自动转发 `pa.observations.available`）、`Messaging.publishAgent` 及 `Gateway.tasks` 的全部检查与 `NodeRpc`（`task.execution.state`、`task.wait.validate`）直接在离线 SQLite 环境下闭环运行；同时 `TaskGraphService.executeChecked` / `Gateway.handle` 支持 `pa.action.prepare -> pa.review -> pa.action.review-result -> pa.action.commit` 完整流转。

### 3. `packages/dsh-integration/src/evaluation/halo.ts` & `halo-runtime.ts`
- `NanoHaloEvaluationController`（经 `./evaluation` 导出，`halo-runtime.ts` 经 `./evaluation/halo-runtime` 导出）：
  - 通过 `RuntimeClient` 启动隔离 DSH 子进程并传入 `initialLogicalNowMs`、`runtime.timezone` 与 MCP stdio server 描述，由宿主机驱动 `runtime.clock.advance` 与 `product.call`；
  - `halo-runtime.ts` 仅负责 MCP `StdioClientTransport` 工具桥（消费 MCP `TextContent` 并以 `{ text: string }` schema 注册）、模型请求/用量审计、`ctx.tools.guard` 分阶段读写沙盒策略与知识目录检查 RPC（`halo.runtime.readRole`、`halo.runtime.readMemory`、`halo.runtime.gitMemoryLog`、`halo.runtime.consolidationIssues`、`halo.runtime.exportDreamingState`）。

### 4. CLI 接口（`evals/halo/run.py` & `evals/halo/run_suite.py`）
- 参数：`--mode {all,t1,t2,t3}`、`--init-arm {both,organic,oracle}`、`--domain <domain>`、`--instance <id>`、`--need-type <type>`、`--scenario <id>`、`--max-cases <N>`、`--max-events <K>`、`--workers <W>`、`--halo-root <path>`、`--halo8k-path <path>`、`--cache-dir <dir>`、`--output-dir <dir>`、`--resume`、`--plan-only`、`--skip-judge`、`--model <provider:model>`、`--judge-model <provider:model>`、`--max-model-calls <N>`、`--timeout-s <S>`。

## 五端对齐矩阵

> 说明：本 unit 的 `apps/im-server/src/evaluation.ts` 仅扩充离线评测连接模拟与本地观察测试方法，不新增或修改任何生产 IM HTTP/WS 路由、客户端可见协议或消息流；`packages/personal-assistant/src/` 仅添加默认为 `Date.now()` 的可选构造时钟注入点用于确定性离线仿真。各用户端运行体验与协议契约均无需同步改动，但保留完整契约与测试验证投影如下：

| 平台 | 处置方式 | 说明 |
|---|---|---|
| `Web` | `platform-exempt` | 不修改 `src/IM/frontend`、`@nano/product-contracts` 或任何生产 HTTP/SSE/WS 路由；通过 `git diff` 范围检查与 `scripts/check_platform_parity.py` 验证零前端与契约溢出 |
| `Desktop (macOS)` | `platform-exempt` | 不触及桌面端 Electron/Chromium 宿主、IPC、托盘、自动更新或通知逻辑；离线评测不打包进入桌面构建产物，通过 `pnpm typecheck` 验证全仓兼容性 |
| `Desktop (Windows)` | `platform-exempt` | 不触及 Windows 桌面宿主、命名管道、路径处理或安装器；通过 `pnpm typecheck` 与契约扫描验证零跨平台影响 |
| `iOS` | `platform-exempt` | 不修改 `src/IM/ios` SwiftUI 客户端及共享向量（`src/IM/shared`）；IM 会话存储仍复用既有表结构，仅在离线评测扩展提供本地沙盒入口 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 生产节点守护程序（`apps/node`）零代码修改；`@nano/personal-assistant` 仅对 `InboxStore` / `InboxReviews` / `GlobalAgent` 新增默认保持 `Date.now()` 的可选逻辑时钟钩子，由现有 Vitest 套件与新增 `halo-evaluation.test.ts` 验证生产路径零行为漂移 |

## 本次审查安排

1. **Gate 2 设计审查（含 Round 2 复审）**：由独立子代理对照真实接缝（`EvaluationChat`、`Gateway` / `NodeRpc` / `TaskGraphService`、`NanoRuntime`、`Dreaming`、`MemoryDocuments.consolidationIssues()`、`NanoApproval`、`InboxStore`、`ProactiveCoordinator`、`test_runtime_dependency_contract.py`、`check_platform_parity.py`）审查并闭环所有发现至 `Approved`（`0 CRITICAL / 0 WARNING`）。
2. **Gate 4 代码与契约审查**：实施并通过确定性全链路 mock 测试（`R1-R1`）与真机冒烟切片（含 `R1-R2` 实际模型输入原件核查）后，由全新独立子代理执行 `change-code-review`，关闭所有 findings 并写入 `review.md`。

## 契约层增量

- **No public product spec delta**：本 unit 不修改 `docs/specs/*`（production current specs）、`@nano/product-contracts` 或客户端协议；仅对 `evals/README.md` 增量登记 HALO 评测入口，并向 `packages/dsh-integration/package.json` 添加 `./evaluation/halo-runtime` 导出项。

## 风险与回退

1. **风险 1：`Organic-Init` 首轮澄清未立即落盘 `.nanoassistant/ROLE.md`**
   - **缓解**：`HaloEvalWorker` 至多追补 1 轮明确确认促使落盘并计入冷启动轮次统计；对未落盘情况显式失败并上报指标。
2. **风险 2：`assertNoTruthLeakage` 遗漏进入运行时输入或 MCP 工具**
   - **缓解（`R1-R3`）**：`dataset.py` 在计划期与物化期校验之外，`service.ts` 在注入开场白、观测聊天、工作区文件和启动 `mcp_server.py` 前再次对全量字符串载荷运行 `assertNoTruthLeakage` 硬断言。
3. **风险 3：真机费用与长运行超预算或测试沙盒残留**
   - **缓解**：缓存支持 `--halo-root`/`--halo8k-path`，提供 `--plan-only`、`--skip-judge`、`--resume` 与 `--max-cases`/`--max-events`；`try ... finally` 与信号处理确保 `RuntimeClient` / `mcp_server.py` 与 `tmpdir()` 完全回收。
4. **回退策略**：独立增量文件可完整撤回，对 `InboxStore`/`GlobalAgent` 的可选 `clockNow` 参数向后默认等价 `Date.now()`，零风险回退。

## 一次性部署迁移

无（纯离线评测与开发验证套件，不涉及线上库表升级或配置迁移）。

## Runbook for Reviewer

1. **架构依赖与五端门禁验证**：
   - `pytest tests/contract/test_runtime_dependency_contract.py -q`
   - `python3 scripts/check_platform_parity.py --changed-files apps/im-server/src/evaluation.ts packages/personal-assistant/src/inbox.ts docs/changes/feat-824-halo-proactivity-eval/design.md`
2. **确定性单测、全链 Mock 集成测试与计划校验**：
   - `pnpm build && pnpm typecheck`
   - `pnpm --filter @nano/dsh-integration test -- tests/dolphinbench-evaluation.test.ts tests/halo-evaluation.test.ts`
   - `pnpm --filter @nano/personal-assistant test`（如存在包级测试则含在内，或对应 `vitest` 路径）与受影响 IM 测试
   - `pytest tests/unit/test_halo_runner.py -q`
   - `ruff check evals/halo tests/unit/test_halo_runner.py && ruff format --check evals/halo tests/unit/test_halo_runner.py`
   - `python3 evals/halo/run.py --plan-only --domain work_and_professional_life --max-cases 2 --output-dir <tmp>`
3. **真实 LLM 端到端切片验证（`work_and_professional_life_01`）**：
   - 核查 `milestones/M1-halo-proactivity-eval/evidence/verification.md` 记录的 T1（`organic` vs `oracle`）、T2（`blockage_1` 双 arm + `L0–L3` + `HALO-8K` 锚定裁判）、T3（多场景 + 4 反事实探针）及三项模型真实可见输入核查摘要（`ROLE.md` 写入上下文、T2 唤醒可见输入与 `NanoApproval` 约束、`Dreaming` -> `proactive_nightly` 收到的 `<updated-formal-memory>`）。
4. **归档收尾后文档与 CI 门禁**（仅在 `git mv` 归档至 `docs/changes/archive/feat-824-halo-proactivity-eval` 后执行）：
   - `python3 scripts/check_change_unit_archived.py`
   - `./scripts/docs-check`

## Milestones

### M1: HALO Proactivity & Cold-Start Evaluation Suite (`M1-halo-proactivity-eval`)
- **交付内容**：
  1. `packages/personal-assistant/src/{inbox-review.ts,inbox.ts,global-agent.ts}` 可选逻辑时钟（`clockNow`）与 `tickBackground()` 增量支持；
  2. `apps/im-server/src/evaluation.ts` 向后兼容增量扩展（环回 `Gateway` `Connection`、观察会话/消息注入与唤醒、`executeRelayCall`、`outboundMessages`、`taskGraphSummary`）；
  3. `packages/dsh-integration/src/evaluation/{halo.ts,halo-runtime.ts}`、`packages/dsh-integration/src/evaluation.ts` 导出及 `package.json` `./evaluation/halo-runtime` 导出；
  4. `evals/halo/{README.md,dataset.py,mcp_server.py,service.ts,judge.py,run.py,run_suite.py}` 及 `evals/README.md` 索引更新；
  5. 确定性测试 `packages/dsh-integration/tests/halo-evaluation.test.ts`（含本地 mock HTTP LLM 验证 `EvaluationChat` 观察链、`pa.input.context`/`pa.action.commit`、原生逻辑时钟与历史时间戳 `InboxStore` 窗口）与 `tests/unit/test_halo_runner.py`；
  6. 真实缓存 `CedricPei/HALO` + `CedPei/HALO-8K`，执行 `work_and_professional_life_01` 的 T1 + T2 + T3 真实 LLM 切片实测并将证据（含三处模型可见输入摘要）写入 `milestones/M1-halo-proactivity-eval/evidence/verification.md`。
- **验收标准**：
  - `[reviewer]` `pnpm build && pnpm typecheck` 通过；
  - `[reviewer]` `dolphinbench-evaluation.test.ts` 与 `halo-evaluation.test.ts` 全部通过（无跳过）；
  - `[reviewer]` `tests/unit/test_halo_runner.py` 与 `tests/contract/test_runtime_dependency_contract.py` 通过；
  - `[reviewer]` `ruff check`、`ruff format --check`、`check_platform_parity.py` 与（归档后）`check_change_unit_archived.py`、`./scripts/docs-check` 通过；
  - `[worker]` 完成真实模型切片实测（T1/T2/T3 全链路）并记录完整可核验证据，沙盒目录与临时子进程完全回收。
